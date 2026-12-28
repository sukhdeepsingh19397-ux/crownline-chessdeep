import { Peer, type DataConnection } from 'peerjs';
import { Chess } from 'chess.js';
import type {
  ClientWsMessage,
  GameEndReason,
  GameStatus,
  MoveRecord,
  PlayerColor,
  PromotionPiece,
  PublicRoomState,
  ServerWsMessage,
  TimeControlOption,
} from '../shared/types.ts';
import { TIME_CONTROLS } from '../shared/types.ts';

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const PEER_PREFIX = 'crownline-chess-v1-';

const ICE_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun2.l.google.com:19302' },
  { urls: 'stun:stun.cloudflare.com:3478' },
  {
    urls: ['turn:eu-0.turn.peerjs.com:3478', 'turn:us-0.turn.peerjs.com:3478'],
    username: 'peerjs',
    credential: 'peerjsp',
  },
];

const PEER_OPTIONS = {
  host: '0.peerjs.com',
  port: 443,
  secure: true,
  path: '/',
  debug: 0,
  config: { iceServers: ICE_SERVERS },
};

export function generateRoomCode(): string {
  const bytes = new Uint8Array(6);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 6; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  let code = '';
  for (let i = 0; i < 6; i++) code += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  return code;
}

function makeToken(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

function sanitizeName(raw: string | undefined, fallback: string): string {
  const cleaned = (raw ?? '').trim().slice(0, 24);
  return cleaned || fallback;
}

function resolveEndResult(chess: Chess): { winner: PlayerColor | 'draw'; reason: GameEndReason } | null {
  if (chess.isCheckmate()) {
    return { winner: chess.turn() === 'w' ? 'b' : 'w', reason: 'checkmate' };
  }
  if (chess.isStalemate()) return { winner: 'draw', reason: 'stalemate' };
  if (chess.isInsufficientMaterial()) return { winner: 'draw', reason: 'insufficient_material' };
  if (chess.isThreefoldRepetition()) return { winner: 'draw', reason: 'threefold_repetition' };
  if (chess.isDraw()) return { winner: 'draw', reason: 'fifty_move_rule' };
  return null;
}

/**
 * Serverless Host Engine (runs right inside the creator's browser / APK).
 * Works on Vercel, Netlify, mobile browsers, PC, and Android TV with ZERO login or backend.
 */
export class P2PRoomHost {
  public code: string;
  public readonly hostColor: PlayerColor;
  public readonly hostToken: string;

  private peer: Peer | null = null;
  private chess = new Chess();
  private status: GameStatus = 'waiting';
  private moves: MoveRecord[] = [];
  private lastMove: { from: string; to: string } | null = null;
  private result: { winner: PlayerColor | 'draw'; reason: GameEndReason } | null = null;
  private timeControl: TimeControlOption;
  private clocksMs: { w: number; b: number } | null;
  private lastTickAt: number | null = null;
  private drawOfferBy: PlayerColor | null = null;
  private rematchVotes: { w: boolean; b: boolean } = { w: false, b: false };
  private seatTokens: { w: string | null; b: string | null } = { w: null, b: null };
  private seatNames: { w: string; b: string } = { w: 'White', b: 'Black' };
  private seatConnected: { w: boolean; b: boolean } = { w: false, b: false };
  private conns = new Map<DataConnection, { role: PlayerColor | 'spectator'; token?: string }>();
  private clockInterval: number | null = null;
  private tickCounter = 0;
  private onServerMessage: (msg: ServerWsMessage) => void;
  private destroyed = false;

  constructor(opts: {
    hostColor: PlayerColor | 'random';
    timeControl: TimeControlOption;
    hostName: string;
    onMessage: (msg: ServerWsMessage) => void;
  }) {
    this.code = generateRoomCode();
    this.hostColor = opts.hostColor === 'random' ? (Math.random() < 0.5 ? 'w' : 'b') : opts.hostColor;
    this.hostToken = makeToken();
    this.timeControl = TIME_CONTROLS.find((t) => t.id === opts.timeControl.id) ?? TIME_CONTROLS[3];
    this.clocksMs = this.timeControl.initialSeconds
      ? { w: this.timeControl.initialSeconds * 1000, b: this.timeControl.initialSeconds * 1000 }
      : null;
    this.seatTokens[this.hostColor] = this.hostToken;
    this.seatNames[this.hostColor] = sanitizeName(opts.hostName, 'Host');
    this.seatConnected[this.hostColor] = true;
    this.onServerMessage = opts.onMessage;
  }

  public start(attempt = 0): Promise<PublicRoomState> {
    return new Promise((resolve, reject) => {
      if (this.destroyed) {
        reject(new Error('Room cancelled.'));
        return;
      }

      const peerId = `${PEER_PREFIX}${this.code}`;
      let peer: Peer;
      try {
        peer = new Peer(peerId, PEER_OPTIONS);
      } catch (err) {
        reject(new Error(`Unable to start multiplayer room (${err instanceof Error ? err.message : 'browser error'}).`));
        return;
      }
      this.peer = peer;
      let settled = false;

      const timeout = window.setTimeout(() => {
        if (!settled) {
          settled = true;
          try {
            peer.destroy();
          } catch {
            // ignore
          }
          reject(new Error('Connection timed out. Please check internet and try again.'));
        }
      }, 15000);

      peer.on('open', () => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timeout);
        this.startClockLoop();
        resolve(this.toPublicState());
      });

      peer.on('connection', (conn) => {
        this.attachConnection(conn);
      });

      peer.on('disconnected', () => {
        if (!this.destroyed && peer && !peer.destroyed) {
          try {
            peer.reconnect();
          } catch {
            // ignore
          }
        }
      });

      peer.on('error', (err) => {
        if (!settled) {
          window.clearTimeout(timeout);
          if (err.type === 'unavailable-id' && attempt < 4) {
            settled = true;
            try {
              peer.destroy();
            } catch {
              // ignore
            }
            this.code = generateRoomCode();
            this.start(attempt + 1).then(resolve, reject);
            return;
          }
          settled = true;
          reject(
            new Error(
              err.type === 'browser-incompatible'
                ? 'This browser does not support live room connections. Please update your browser or Chrome.'
                : `Could not open private room (${err.type || 'network'}). Check your internet and try again.`,
            ),
          );
        }
      });
    });
  }

  private attachConnection(conn: DataConnection) {
    conn.on('data', (raw) => {
      let msg: ClientWsMessage;
      try {
        msg = typeof raw === 'string' ? (JSON.parse(raw) as ClientWsMessage) : (raw as ClientWsMessage);
      } catch {
        return;
      }
      this.handleClientMessage(msg, conn);
    });

    conn.on('close', () => {
      const meta = this.conns.get(conn);
      this.conns.delete(conn);
      if (meta && (meta.role === 'w' || meta.role === 'b')) {
        const stillOpen = Array.from(this.conns.values()).some((m) => m.role === meta.role);
        if (!stillOpen && meta.role !== this.hostColor) {
          this.seatConnected[meta.role] = false;
          this.broadcastState();
        }
      }
    });
  }

  private startClockLoop() {
    if (this.clockInterval) window.clearInterval(this.clockInterval);
    this.clockInterval = window.setInterval(() => {
      if (this.status !== 'active' || !this.clocksMs) return;
      const now = Date.now();
      if (this.lastTickAt === null) {
        this.lastTickAt = now;
        return;
      }
      const elapsed = now - this.lastTickAt;
      this.lastTickAt = now;

      const turn = this.chess.turn() as PlayerColor;
      this.clocksMs[turn] = Math.max(0, this.clocksMs[turn] - elapsed);
      if (this.clocksMs[turn] <= 0) {
        this.status = 'ended';
        this.result = { winner: turn === 'w' ? 'b' : 'w', reason: 'timeout' };
        this.lastTickAt = null;
        this.broadcastState();
        return;
      }

      this.tickCounter++;
      if (this.tickCounter % 2 === 0) {
        this.broadcast({
          type: 'clock:sync',
          clocksMs: { ...this.clocksMs },
          turn,
          serverTime: now,
        });
      }
    }, 500);
  }

  public toPublicState(): PublicRoomState {
    return {
      code: this.code,
      status: this.status,
      fen: this.chess.fen(),
      pgn: this.chess.pgn(),
      turn: this.chess.turn() as PlayerColor,
      moves: this.moves.map((m) => ({ ...m })),
      lastMove: this.lastMove ? { ...this.lastMove } : null,
      inCheck: this.chess.isCheck(),
      result: this.result ? { ...this.result } : null,
      players: {
        w: this.seatTokens.w
          ? { connected: this.seatConnected.w, name: this.seatNames.w, lastSeenAt: Date.now() }
          : null,
        b: this.seatTokens.b
          ? { connected: this.seatConnected.b, name: this.seatNames.b, lastSeenAt: Date.now() }
          : null,
      },
      timeControl: this.timeControl,
      clocksMs: this.clocksMs ? { ...this.clocksMs } : null,
      lastTickAt: this.lastTickAt,
      drawOfferBy: this.drawOfferBy,
      rematchVotes: { ...this.rematchVotes },
      // Strict fair-play: NEVER allow hints during waiting or active Friend play
      hintsAllowed: this.status === 'ended',
      updatedAt: Date.now(),
    };
  }

  private sendTo(conn: DataConnection, msg: ServerWsMessage) {
    if (conn.open) {
      try {
        conn.send(msg);
      } catch {
        // ignore dropped peer
      }
    }
  }

  private broadcast(msg: ServerWsMessage) {
    this.onServerMessage(msg);
    for (const conn of this.conns.keys()) {
      this.sendTo(conn, msg);
    }
  }

  private broadcastState() {
    this.broadcast({ type: 'room:state', room: this.toPublicState() });
  }

  private getColorByToken(token: string): PlayerColor | null {
    if (this.seatTokens.w === token) return 'w';
    if (this.seatTokens.b === token) return 'b';
    return null;
  }

  public handleLocalHostMessage(msg: ClientWsMessage) {
    this.handleClientMessage(msg, null);
  }

  private handleClientMessage(msg: ClientWsMessage, conn: DataConnection | null) {
    switch (msg.type) {
      case 'ping': {
        if (conn) this.sendTo(conn, { type: 'pong' });
        else this.onServerMessage({ type: 'pong' });
        break;
      }

      case 'hint:request': {
        if (this.status !== 'ended') {
          const blocked: ServerWsMessage = {
            type: 'hint:blocked',
            code: 'HINT_BLOCKED_IN_FRIEND_GAME',
            message: 'Fair play: Hints are strictly blocked while a Friend match is active.',
          };
          if (conn) this.sendTo(conn, blocked);
          else this.onServerMessage(blocked);
        }
        break;
      }

      case 'room:join': {
        if (!conn) return; // host is already seated
        const guestColor: PlayerColor = this.hostColor === 'w' ? 'b' : 'w';
        let role: PlayerColor | 'spectator' = 'spectator';
        let tokenToReturn: string | undefined;

        if (msg.playerToken && this.seatTokens[guestColor] === msg.playerToken) {
          // Reconnecting guest
          role = guestColor;
          this.seatConnected[guestColor] = true;
          tokenToReturn = msg.playerToken;
        } else if (!this.seatTokens[guestColor]) {
          // Open guest seat -> start the game!
          const newToken = makeToken();
          this.seatTokens[guestColor] = newToken;
          this.seatNames[guestColor] = sanitizeName(msg.name, 'Friend');
          this.seatConnected[guestColor] = true;
          role = guestColor;
          tokenToReturn = newToken;
          if (this.status === 'waiting') {
            this.status = 'active';
            this.lastTickAt = this.clocksMs ? Date.now() : null;
          }
        }

        this.conns.set(conn, { role, token: tokenToReturn });
        this.sendTo(conn, {
          type: 'room:joined',
          room: this.toPublicState(),
          role,
          playerToken: tokenToReturn,
        });
        this.broadcastState();
        break;
      }

      case 'move:submit': {
        const reply = (payload: ServerWsMessage) => {
          if (conn) this.sendTo(conn, payload);
          else this.onServerMessage(payload);
        };

        const seat = this.getColorByToken(msg.playerToken);
        if (!seat) {
          reply({
            type: 'move:rejected',
            code: 'UNAUTHORIZED',
            reason: 'Seat verification failed.',
            fen: this.chess.fen(),
            clientSeq: msg.clientSeq,
          });
          return;
        }
        if (this.status !== 'active') {
          reply({
            type: 'move:rejected',
            code: 'GAME_NOT_ACTIVE',
            reason: 'Game is not currently active.',
            fen: this.chess.fen(),
            clientSeq: msg.clientSeq,
          });
          return;
        }
        if (this.chess.turn() !== seat) {
          reply({
            type: 'move:rejected',
            code: 'NOT_YOUR_TURN',
            reason: 'Wait for your opponent to move.',
            fen: this.chess.fen(),
            clientSeq: msg.clientSeq,
          });
          return;
        }

        try {
          const played = this.chess.move({
            from: msg.from,
            to: msg.to,
            promotion: msg.promotion,
          });
          if (!played) throw new Error('Illegal move');

          if (this.clocksMs && this.timeControl.incrementSeconds > 0) {
            this.clocksMs[seat] += this.timeControl.incrementSeconds * 1000;
          }
          if (this.clocksMs) {
            this.lastTickAt = Date.now();
          }

          this.drawOfferBy = null;
          this.lastMove = { from: played.from, to: played.to };
          this.moves.push({
            ply: this.moves.length + 1,
            san: played.san,
            from: played.from,
            to: played.to,
            color: played.color as PlayerColor,
            fenAfter: this.chess.fen(),
            promotion: played.promotion as PromotionPiece | undefined,
            captured: played.captured,
          });

          const endRes = resolveEndResult(this.chess);
          if (endRes) {
            this.status = 'ended';
            this.result = endRes;
            this.lastTickAt = null;
          }
          this.broadcastState();
        } catch {
          reply({
            type: 'move:rejected',
            code: 'ILLEGAL_MOVE',
            reason: 'That move is not legal.',
            fen: this.chess.fen(),
            clientSeq: msg.clientSeq,
          });
        }
        break;
      }

      case 'game:resign': {
        const seat = this.getColorByToken(msg.playerToken);
        if (!seat || this.status !== 'active') return;
        this.status = 'ended';
        this.result = { winner: seat === 'w' ? 'b' : 'w', reason: 'resignation' };
        this.lastTickAt = null;
        this.broadcastState();
        break;
      }

      case 'draw:offer': {
        const seat = this.getColorByToken(msg.playerToken);
        if (!seat || this.status !== 'active') return;
        this.drawOfferBy = seat;
        this.broadcastState();
        break;
      }

      case 'draw:respond': {
        const seat = this.getColorByToken(msg.playerToken);
        if (!seat || this.status !== 'active' || !this.drawOfferBy || this.drawOfferBy === seat) return;
        if (msg.accept) {
          this.status = 'ended';
          this.result = { winner: 'draw', reason: 'draw_agreement' };
          this.lastTickAt = null;
        }
        this.drawOfferBy = null;
        this.broadcastState();
        break;
      }

      case 'rematch:vote': {
        const seat = this.getColorByToken(msg.playerToken);
        if (!seat || this.status !== 'ended') return;
        this.rematchVotes[seat] = msg.accept;

        if (this.rematchVotes.w && this.rematchVotes.b) {
          // Reset board for a fresh rematch & swap seats fairly
          this.chess = new Chess();
          this.moves = [];
          this.lastMove = null;
          this.result = null;
          this.drawOfferBy = null;
          this.rematchVotes = { w: false, b: false };
          this.status = 'active';
          this.clocksMs = this.timeControl.initialSeconds
            ? { w: this.timeControl.initialSeconds * 1000, b: this.timeControl.initialSeconds * 1000 }
            : null;
          this.lastTickAt = this.clocksMs ? Date.now() : null;
        }
        this.broadcastState();
        break;
      }
    }
  }

  public destroy() {
    this.destroyed = true;
    if (this.clockInterval) {
      window.clearInterval(this.clockInterval);
      this.clockInterval = null;
    }
    for (const conn of this.conns.keys()) {
      try {
        conn.close();
      } catch {
        // ignore
      }
    }
    this.conns.clear();
    if (this.peer) {
      this.peer.destroy();
      this.peer = null;
    }
  }
}

/**
 * Serverless Guest / Spectator client that connects directly to a Host's room code.
 */
export class P2PRoomClient {
  private peer: Peer | null = null;
  private conn: DataConnection | null = null;
  private onMessage: (msg: ServerWsMessage) => void;
  private onClose: () => void;
  private destroyed = false;

  constructor(opts: { onMessage: (msg: ServerWsMessage) => void; onClose: () => void }) {
    this.onMessage = opts.onMessage;
    this.onClose = opts.onClose;
  }

  public connect(code: string, playerToken: string | undefined, displayName: string): Promise<void> {
    return new Promise((resolve, reject) => {
      if (this.destroyed) {
        reject(new Error('Cancelled'));
        return;
      }

      let peer: Peer;
      try {
        peer = new Peer(PEER_OPTIONS);
      } catch (err) {
        reject(new Error(`Unable to join room (${err instanceof Error ? err.message : 'browser error'}).`));
        return;
      }
      this.peer = peer;
      let settled = false;

      const timeout = window.setTimeout(() => {
        if (!settled) {
          settled = true;
          this.destroy();
          reject(new Error(`Room ${code} was not found or the host closed the game.`));
        }
      }, 15000);

      peer.on('open', () => {
        const conn = peer.connect(`${PEER_PREFIX}${code}`, { reliable: true });
        this.conn = conn;

        conn.on('open', () => {
          if (settled) return;
          settled = true;
          window.clearTimeout(timeout);
          this.send({
            type: 'room:join',
            code,
            playerToken,
            name: displayName,
          });
          resolve();
        });

        conn.on('data', (raw) => {
          try {
            const msg = typeof raw === 'string' ? (JSON.parse(raw) as ServerWsMessage) : (raw as ServerWsMessage);
            this.onMessage(msg);
          } catch {
            // ignore malformed
          }
        });

        conn.on('close', () => {
          if (!this.destroyed) this.onClose();
        });

        conn.on('error', () => {
          if (!settled) {
            settled = true;
            window.clearTimeout(timeout);
            reject(new Error(`Could not connect to room ${code}.`));
          }
        });
      });

      peer.on('error', (err) => {
        if (!settled) {
          settled = true;
          window.clearTimeout(timeout);
          if (err.type === 'peer-unavailable') {
            reject(new Error(`Room ${code} was not found or the host is offline.`));
          } else {
            reject(new Error(`Could not join room ${code}. Please check your internet.`));
          }
        }
      });
    });
  }

  public send(msg: ClientWsMessage) {
    if (this.conn && this.conn.open) {
      try {
        this.conn.send(msg);
      } catch {
        // ignore
      }
    }
  }

  public destroy() {
    this.destroyed = true;
    if (this.conn) {
      try {
        this.conn.close();
      } catch {
        // ignore
      }
      this.conn = null;
    }
    if (this.peer) {
      this.peer.destroy();
      this.peer = null;
    }
  }
}
