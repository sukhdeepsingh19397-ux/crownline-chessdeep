import { randomBytes } from 'node:crypto';
import { Chess } from 'chess.js';
import type {
  GameEndReason,
  GameStatus,
  MoveRecord,
  PlayerColor,
  PromotionPiece,
  PublicRoomState,
  TimeControlOption,
} from '../shared/types.ts';
import { TIME_CONTROLS } from '../shared/types.ts';
import { HintBlockedError, isHintAllowed } from '../shared/hintPolicy.ts';
import { requestGuardedHint } from '../shared/engine.ts';

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const ROOM_TTL_MS = 1000 * 60 * 60 * 6; // 6 hours

interface SeatData {
  token: string;
  name: string;
  connected: boolean;
  lastSeenAt: number;
}

interface InternalRoom {
  code: string;
  chess: Chess;
  status: GameStatus;
  moves: MoveRecord[];
  lastMove: { from: string; to: string } | null;
  result: { winner: PlayerColor | 'draw'; reason: GameEndReason } | null;
  seats: {
    w: SeatData | null;
    b: SeatData | null;
  };
  timeControl: TimeControlOption;
  clocksMs: { w: number; b: number } | null;
  lastTickAt: number | null;
  drawOfferBy: PlayerColor | null;
  rematchVotes: { w: boolean; b: boolean };
  createdAt: number;
  updatedAt: number;
}

function generateRoomCode(): string {
  const bytes = randomBytes(6);
  let out = '';
  for (let i = 0; i < 6; i++) {
    out += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  }
  return out;
}

function generateToken(): string {
  return randomBytes(18).toString('base64url');
}

function normalizeCode(raw: string): string {
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
}

function sanitizeName(name?: string, fallback = 'Player'): string {
  const cleaned = (name ?? '').trim().slice(0, 24);
  return cleaned.length > 0 ? cleaned : fallback;
}

export class RoomManager {
  private rooms = new Map<string, InternalRoom>();

  public createRoom(options?: {
    timeControlId?: string;
    hostColor?: PlayerColor | 'random';
    hostName?: string;
  }): { room: PublicRoomState; role: PlayerColor; playerToken: string } {
    this.pruneStaleRooms();

    let code = generateRoomCode();
    while (this.rooms.has(code)) {
      code = generateRoomCode();
    }

    const tc =
      TIME_CONTROLS.find((t) => t.id === options?.timeControlId) ?? TIME_CONTROLS[0];

    const preferred = options?.hostColor ?? 'w';
    const role: PlayerColor =
      preferred === 'random' ? (randomBytes(1)[0] % 2 === 0 ? 'w' : 'b') : preferred;

    const token = generateToken();
    const now = Date.now();
    const seat: SeatData = {
      token,
      name: sanitizeName(options?.hostName, role === 'w' ? 'White' : 'Black'),
      connected: false,
      lastSeenAt: now,
    };

    const room: InternalRoom = {
      code,
      chess: new Chess(),
      status: 'waiting',
      moves: [],
      lastMove: null,
      result: null,
      seats: {
        w: role === 'w' ? seat : null,
        b: role === 'b' ? seat : null,
      },
      timeControl: tc,
      clocksMs: tc.initialSeconds
        ? { w: tc.initialSeconds * 1000, b: tc.initialSeconds * 1000 }
        : null,
      lastTickAt: null,
      drawOfferBy: null,
      rematchVotes: { w: false, b: false },
      createdAt: now,
      updatedAt: now,
    };

    this.rooms.set(code, room);
    return { room: this.toPublicState(room), role, playerToken: token };
  }

  public getPublicRoom(rawCode: string): PublicRoomState | null {
    const room = this.rooms.get(normalizeCode(rawCode));
    if (!room) return null;
    this.tickClock(room);
    return this.toPublicState(room);
  }

  public joinRoom(
    rawCode: string,
    opts?: { playerToken?: string; name?: string },
  ):
    | { ok: true; room: PublicRoomState; role: PlayerColor | 'spectator'; playerToken?: string }
    | { ok: false; code: string; message: string } {
    const code = normalizeCode(rawCode);
    const room = this.rooms.get(code);
    if (!room) {
      return { ok: false, code: 'ROOM_NOT_FOUND', message: `Room ${code} was not found.` };
    }

    const now = Date.now();
    this.tickClock(room, now);

    // 1. Reclaim existing seat via token (handles reconnect / refresh cleanly)
    if (opts?.playerToken) {
      if (room.seats.w && room.seats.w.token === opts.playerToken) {
        room.seats.w.connected = true;
        room.seats.w.lastSeenAt = now;
        if (opts.name) room.seats.w.name = sanitizeName(opts.name, room.seats.w.name);
        room.updatedAt = now;
        return { ok: true, room: this.toPublicState(room), role: 'w', playerToken: room.seats.w.token };
      }
      if (room.seats.b && room.seats.b.token === opts.playerToken) {
        room.seats.b.connected = true;
        room.seats.b.lastSeenAt = now;
        if (opts.name) room.seats.b.name = sanitizeName(opts.name, room.seats.b.name);
        room.updatedAt = now;
        return { ok: true, room: this.toPublicState(room), role: 'b', playerToken: room.seats.b.token };
      }
    }

    // 2. Claim open seat if available
    const openColor: PlayerColor | null = !room.seats.w ? 'w' : !room.seats.b ? 'b' : null;
    if (openColor) {
      const token = generateToken();
      room.seats[openColor] = {
        token,
        name: sanitizeName(opts?.name, openColor === 'w' ? 'White' : 'Black'),
        connected: true,
        lastSeenAt: now,
      };
      if (room.seats.w && room.seats.b && room.status === 'waiting') {
        room.status = 'active';
        room.lastTickAt = room.clocksMs ? now : null;
      }
      room.updatedAt = now;
      return { ok: true, room: this.toPublicState(room), role: openColor, playerToken: token };
    }

    // 3. Room full -> spectator (still strictly blocked from hints during active play!)
    return { ok: true, room: this.toPublicState(room), role: 'spectator' };
  }

  public setDisconnected(rawCode: string, playerToken?: string): PublicRoomState | null {
    if (!playerToken) return null;
    const room = this.rooms.get(normalizeCode(rawCode));
    if (!room) return null;

    const now = Date.now();
    if (room.seats.w?.token === playerToken) {
      room.seats.w.connected = false;
      room.seats.w.lastSeenAt = now;
      room.updatedAt = now;
    } else if (room.seats.b?.token === playerToken) {
      room.seats.b.connected = false;
      room.seats.b.lastSeenAt = now;
      room.updatedAt = now;
    }
    return this.toPublicState(room);
  }

  public submitMove(
    rawCode: string,
    playerToken: string,
    moveInput: { from: string; to: string; promotion?: PromotionPiece },
  ):
    | { ok: true; room: PublicRoomState; move: MoveRecord }
    | { ok: false; code: string; reason: string; fen: string } {
    const room = this.rooms.get(normalizeCode(rawCode));
    if (!room) {
      return { ok: false, code: 'ROOM_NOT_FOUND', reason: 'Room does not exist.', fen: '' };
    }

    const now = Date.now();
    this.tickClock(room, now);

    if (room.status !== 'active') {
      return {
        ok: false,
        code: 'GAME_NOT_ACTIVE',
        reason: room.status === 'waiting' ? 'Waiting for opponent to join.' : 'Game has already ended.',
        fen: room.chess.fen(),
      };
    }

    const role = this.resolveRole(room, playerToken);
    if (!role) {
      return {
        ok: false,
        code: 'UNAUTHORIZED',
        reason: 'Invalid player token for this room.',
        fen: room.chess.fen(),
      };
    }

    if (room.chess.turn() !== role) {
      return {
        ok: false,
        code: 'NOT_YOUR_TURN',
        reason: 'It is not your turn to move.',
        fen: room.chess.fen(),
      };
    }

    let executed;
    try {
      executed = room.chess.move({
        from: moveInput.from,
        to: moveInput.to,
        promotion: moveInput.promotion,
      });
    } catch {
      executed = null;
    }

    if (!executed) {
      return {
        ok: false,
        code: 'ILLEGAL_MOVE',
        reason: `Illegal move rejected by server (${moveInput.from}-${moveInput.to}).`,
        fen: room.chess.fen(),
      };
    }

    // Apply increment to the player who just moved
    if (room.clocksMs && room.timeControl.incrementSeconds > 0) {
      room.clocksMs[role] += room.timeControl.incrementSeconds * 1000;
    }
    room.lastTickAt = room.clocksMs ? now : null;
    room.drawOfferBy = null;

    const record: MoveRecord = {
      ply: room.moves.length + 1,
      san: executed.san,
      from: executed.from,
      to: executed.to,
      color: executed.color as PlayerColor,
      fenAfter: room.chess.fen(),
      promotion: executed.promotion as PromotionPiece | undefined,
      captured: executed.captured,
    };
    room.moves.push(record);
    room.lastMove = { from: executed.from, to: executed.to };

    this.evaluateEndCondition(room);
    room.updatedAt = now;

    return { ok: true, room: this.toPublicState(room), move: record };
  }

  public resign(rawCode: string, playerToken: string): { ok: true; room: PublicRoomState } | { ok: false; message: string } {
    const room = this.rooms.get(normalizeCode(rawCode));
    if (!room) return { ok: false, message: 'Room not found.' };
    if (room.status !== 'active') return { ok: false, message: 'Game is not active.' };

    const role = this.resolveRole(room, playerToken);
    if (!role) return { ok: false, message: 'Only seated players can resign.' };

    room.status = 'ended';
    room.result = { winner: role === 'w' ? 'b' : 'w', reason: 'resignation' };
    room.lastTickAt = null;
    room.drawOfferBy = null;
    room.updatedAt = Date.now();
    return { ok: true, room: this.toPublicState(room) };
  }

  public offerDraw(rawCode: string, playerToken: string): { ok: true; room: PublicRoomState } | { ok: false; message: string } {
    const room = this.rooms.get(normalizeCode(rawCode));
    if (!room) return { ok: false, message: 'Room not found.' };
    if (room.status !== 'active') return { ok: false, message: 'Game is not active.' };

    const role = this.resolveRole(room, playerToken);
    if (!role) return { ok: false, message: 'Only seated players can offer a draw.' };

    room.drawOfferBy = role;
    room.updatedAt = Date.now();
    return { ok: true, room: this.toPublicState(room) };
  }

  public respondDraw(
    rawCode: string,
    playerToken: string,
    accept: boolean,
  ): { ok: true; room: PublicRoomState } | { ok: false; message: string } {
    const room = this.rooms.get(normalizeCode(rawCode));
    if (!room) return { ok: false, message: 'Room not found.' };
    if (room.status !== 'active') return { ok: false, message: 'Game is not active.' };

    const role = this.resolveRole(room, playerToken);
    if (!role) return { ok: false, message: 'Only seated players can respond to a draw offer.' };
    if (!room.drawOfferBy || room.drawOfferBy === role) {
      return { ok: false, message: 'No pending draw offer from opponent.' };
    }

    if (accept) {
      room.status = 'ended';
      room.result = { winner: 'draw', reason: 'draw_agreement' };
      room.lastTickAt = null;
    }
    room.drawOfferBy = null;
    room.updatedAt = Date.now();
    return { ok: true, room: this.toPublicState(room) };
  }

  public voteRematch(
    rawCode: string,
    playerToken: string,
    accept: boolean,
  ): { ok: true; room: PublicRoomState; restarted: boolean } | { ok: false; message: string } {
    const room = this.rooms.get(normalizeCode(rawCode));
    if (!room) return { ok: false, message: 'Room not found.' };
    if (room.status !== 'ended') return { ok: false, message: 'Game must end before starting a rematch.' };

    const role = this.resolveRole(room, playerToken);
    if (!role) return { ok: false, message: 'Only seated players can vote for a rematch.' };

    room.rematchVotes[role] = accept;
    let restarted = false;

    if (room.rematchVotes.w && room.rematchVotes.b && room.seats.w && room.seats.b) {
      // Swap sides cleanly for fair rematch
      const prevWhite = room.seats.w;
      const prevBlack = room.seats.b;
      room.seats.w = prevBlack;
      room.seats.b = prevWhite;
      room.chess = new Chess();
      room.moves = [];
      room.lastMove = null;
      room.result = null;
      room.drawOfferBy = null;
      room.rematchVotes = { w: false, b: false };
      room.status = 'active';
      room.clocksMs = room.timeControl.initialSeconds
        ? { w: room.timeControl.initialSeconds * 1000, b: room.timeControl.initialSeconds * 1000 }
        : null;
      room.lastTickAt = room.clocksMs ? Date.now() : null;
      restarted = true;
    }

    room.updatedAt = Date.now();
    return { ok: true, room: this.toPublicState(room), restarted };
  }

  /**
   * HARD ANTI-CHEAT / FAIR-PLAY GUARDED HINT ENDPOINT.
   * Refuses unconditionally during active or waiting Friend games.
   */
  public requestHint(rawCode: string) {
    const room = this.rooms.get(normalizeCode(rawCode));
    if (!room) {
      return { ok: false as const, status: 404, code: 'ROOM_NOT_FOUND', message: 'Room not found.' };
    }

    try {
      const suggestion = requestGuardedHint(
        room.chess.fen(),
        {
          mode: 'friend',
          status: room.status,
          isPostGameReview: room.status === 'ended',
        },
        'advanced',
      );
      return { ok: true as const, suggestion };
    } catch (err) {
      if (err instanceof HintBlockedError) {
        return { ok: false as const, status: 403, code: err.code, message: err.message };
      }
      throw err;
    }
  }

  public tickActiveClocks(): PublicRoomState[] {
    const now = Date.now();
    const endedRooms: PublicRoomState[] = [];
    for (const room of this.rooms.values()) {
      const wasActive = room.status === 'active';
      this.tickClock(room, now);
      if (wasActive && room.status === 'ended') {
        endedRooms.push(this.toPublicState(room));
      }
    }
    return endedRooms;
  }

  public listActiveTimedRooms(): PublicRoomState[] {
    const now = Date.now();
    const list: PublicRoomState[] = [];
    for (const room of this.rooms.values()) {
      if (room.status === 'active' && room.clocksMs) {
        this.tickClock(room, now);
        list.push(this.toPublicState(room));
      }
    }
    return list;
  }

  private resolveRole(room: InternalRoom, token: string): PlayerColor | null {
    if (room.seats.w?.token === token) return 'w';
    if (room.seats.b?.token === token) return 'b';
    return null;
  }

  private tickClock(room: InternalRoom, now = Date.now()): void {
    if (room.status !== 'active' || !room.clocksMs || room.lastTickAt === null) return;
    const elapsed = Math.max(0, now - room.lastTickAt);
    if (elapsed === 0) return;

    const side = room.chess.turn() as PlayerColor;
    room.clocksMs[side] = Math.max(0, room.clocksMs[side] - elapsed);
    room.lastTickAt = now;

    if (room.clocksMs[side] <= 0) {
      room.status = 'ended';
      room.result = { winner: side === 'w' ? 'b' : 'w', reason: 'timeout' };
      room.lastTickAt = null;
      room.drawOfferBy = null;
      room.updatedAt = now;
    }
  }

  private evaluateEndCondition(room: InternalRoom): void {
    if (room.chess.isCheckmate()) {
      room.status = 'ended';
      const loser = room.chess.turn() as PlayerColor;
      room.result = { winner: loser === 'w' ? 'b' : 'w', reason: 'checkmate' };
      room.lastTickAt = null;
      return;
    }
    if (room.chess.isStalemate()) {
      room.status = 'ended';
      room.result = { winner: 'draw', reason: 'stalemate' };
      room.lastTickAt = null;
      return;
    }
    if (room.chess.isInsufficientMaterial()) {
      room.status = 'ended';
      room.result = { winner: 'draw', reason: 'insufficient_material' };
      room.lastTickAt = null;
      return;
    }
    if (room.chess.isThreefoldRepetition()) {
      room.status = 'ended';
      room.result = { winner: 'draw', reason: 'threefold_repetition' };
      room.lastTickAt = null;
      return;
    }
    if (room.chess.isDrawByFiftyMoves()) {
      room.status = 'ended';
      room.result = { winner: 'draw', reason: 'fifty_move_rule' };
      room.lastTickAt = null;
    }
  }

  private toPublicState(room: InternalRoom): PublicRoomState {
    return {
      code: room.code,
      status: room.status,
      fen: room.chess.fen(),
      pgn: room.chess.pgn(),
      turn: room.chess.turn() as PlayerColor,
      moves: room.moves,
      lastMove: room.lastMove,
      inCheck: room.chess.inCheck(),
      result: room.result,
      players: {
        w: room.seats.w
          ? {
              connected: room.seats.w.connected,
              name: room.seats.w.name,
              lastSeenAt: room.seats.w.lastSeenAt,
            }
          : null,
        b: room.seats.b
          ? {
              connected: room.seats.b.connected,
              name: room.seats.b.name,
              lastSeenAt: room.seats.b.lastSeenAt,
            }
          : null,
      },
      timeControl: room.timeControl,
      clocksMs: room.clocksMs ? { ...room.clocksMs } : null,
      lastTickAt: room.lastTickAt,
      drawOfferBy: room.drawOfferBy,
      rematchVotes: { ...room.rematchVotes },
      hintsAllowed: isHintAllowed({
        mode: 'friend',
        status: room.status,
        isPostGameReview: room.status === 'ended',
      }),
      updatedAt: room.updatedAt,
    };
  }

  private pruneStaleRooms(): void {
    const now = Date.now();
    for (const [code, room] of this.rooms.entries()) {
      if (now - room.updatedAt > ROOM_TTL_MS) {
        this.rooms.delete(code);
      }
    }
  }
}
