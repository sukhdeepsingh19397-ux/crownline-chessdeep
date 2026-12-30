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
const TOPIC_PREFIX = 'crownline-chess/v2/';

// Public, free, zero-login WSS (port 443) MQTT brokers.
// Works on Vercel, Netlify, APK, Android TV, iPhone Safari, mobile 4G/5G & restrictive Wi-Fi
// with NO WebRTC, NO UDP, NO STUN/TURN, NO API key, and NO backend server needed.
const RELAY_BROKERS = [
  'wss://broker.emqx.io:8084/mqtt',
  'wss://broker.hivemq.com:8884/mqtt',
];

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

// ---------------------------------------------------------------------------
// Minimal, zero-dependency MQTT 3.1.1 over WebSocket client (QoS 0, UTF-8)
// ---------------------------------------------------------------------------
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function encodeRemainingLength(len: number): number[] {
  const out: number[] = [];
  let x = len;
  do {
    let encodedByte = x % 128;
    x = Math.floor(x / 128);
    if (x > 0) encodedByte |= 128;
    out.push(encodedByte);
  } while (x > 0);
  return out;
}

function encodeUtf8String(str: string): Uint8Array {
  const bytes = textEncoder.encode(str);
  const out = new Uint8Array(2 + bytes.length);
  out[0] = (bytes.length >> 8) & 0xff;
  out[1] = bytes.length & 0xff;
  out.set(bytes, 2);
  return out;
}

function buildPacket(headerByte: number, payloadParts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  let totalLen = 0;
  for (const p of payloadParts) totalLen += p.length;
  const remLen = encodeRemainingLength(totalLen);
  const buffer = new ArrayBuffer(1 + remLen.length + totalLen);
  const out = new Uint8Array(buffer);
  out[0] = headerByte;
  out.set(remLen, 1);
  let offset = 1 + remLen.length;
  for (const p of payloadParts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

function buildConnectPacket(clientId: string): Uint8Array<ArrayBuffer> {
  const protoName = encodeUtf8String('MQTT');
  const variableHeader = new Uint8Array(protoName.length + 4);
  variableHeader.set(protoName, 0);
  variableHeader[protoName.length] = 4; // Protocol Level 4 (MQTT 3.1.1)
  variableHeader[protoName.length + 1] = 0x02; // Clean session
  variableHeader[protoName.length + 2] = 0x00; // Keep alive MSB
  variableHeader[protoName.length + 3] = 0x3c; // Keep alive 60s
  return buildPacket(0x10, [variableHeader, encodeUtf8String(clientId)]);
}

function buildSubscribePacket(packetId: number, topic: string): Uint8Array<ArrayBuffer> {
  const idBytes = new Uint8Array([(packetId >> 8) & 0xff, packetId & 0xff]);
  const topicBytes = encodeUtf8String(topic);
  const qos = new Uint8Array([0]);
  return buildPacket(0x82, [idBytes, topicBytes, qos]);
}

function buildPublishPacket(topic: string, message: string): Uint8Array<ArrayBuffer> {
  const topicBytes = encodeUtf8String(topic);
  const msgBytes = textEncoder.encode(message);
  return buildPacket(0x30, [topicBytes, msgBytes]);
}

function buildPingPacket(): Uint8Array<ArrayBuffer> {
  const buf = new ArrayBuffer(2);
  const out = new Uint8Array(buf);
  out[0] = 0xc0;
  out[1] = 0x00;
  return out;
}

interface ParsedPublish {
  topic: string;
  payload: string;
}

function parseMqttBuffer(buf: Uint8Array): { packets: Array<{ type: number; publish?: ParsedPublish }>; rest: Uint8Array } {
  const packets: Array<{ type: number; publish?: ParsedPublish }> = [];
  let offset = 0;

  while (offset < buf.length) {
    if (offset + 2 > buf.length) break;
    const header = buf[offset];
    const type = header >> 4;

    let multiplier = 1;
    let remainingLength = 0;
    let lenBytes = 0;
    let complete = false;
    while (offset + 1 + lenBytes < buf.length) {
      const encodedByte = buf[offset + 1 + lenBytes];
      remainingLength += (encodedByte & 127) * multiplier;
      multiplier *= 128;
      lenBytes++;
      if ((encodedByte & 128) === 0) {
        complete = true;
        break;
      }
      if (lenBytes > 4) {
        return { packets, rest: new Uint8Array(0) };
      }
    }
    if (!complete) break;

    const packetStart = offset + 1 + lenBytes;
    const packetEnd = packetStart + remainingLength;
    if (packetEnd > buf.length) break;

    if (type === 3) {
      // PUBLISH
      if (packetStart + 2 <= packetEnd) {
        const topicLen = (buf[packetStart] << 8) | buf[packetStart + 1];
        const topicStart = packetStart + 2;
        const topicEnd = topicStart + topicLen;
        if (topicEnd <= packetEnd) {
          const qos = (header >> 1) & 0x03;
          const payloadStart = topicEnd + (qos > 0 ? 2 : 0);
          if (payloadStart <= packetEnd) {
            const topic = textDecoder.decode(buf.subarray(topicStart, topicEnd));
            const payload = textDecoder.decode(buf.subarray(payloadStart, packetEnd));
            packets.push({ type, publish: { topic, payload } });
          }
        }
      }
    } else {
      packets.push({ type });
    }

    offset = packetEnd;
  }

  return { packets, rest: buf.subarray(offset) };
}

class MqttWsClient {
  public readonly brokerUrl: string;
  private ws: WebSocket | null = null;
  private buf: Uint8Array = new Uint8Array(0);
  private pingTimer: number | null = null;
  private packetId = 1;
  private closed = false;
  private onPublish: (topic: string, payload: string) => void;
  private onDisconnect?: () => void;

  constructor(opts: {
    brokerUrl: string;
    onPublish: (topic: string, payload: string) => void;
    onDisconnect?: () => void;
  }) {
    this.brokerUrl = opts.brokerUrl;
    this.onPublish = opts.onPublish;
    this.onDisconnect = opts.onDisconnect;
  }

  public connect(subscribeTopics: string[], timeoutMs = 6500): Promise<void> {
    return new Promise((resolve, reject) => {
      if (this.closed) {
        reject(new Error('Cancelled'));
        return;
      }

      let settled = false;
      let ws: WebSocket;
      try {
        ws = new WebSocket(this.brokerUrl, ['mqtt']);
      } catch (err) {
        reject(err instanceof Error ? err : new Error('WebSocket unavailable'));
        return;
      }
      ws.binaryType = 'arraybuffer';
      this.ws = ws;

      const timer = window.setTimeout(() => {
        if (!settled) {
          settled = true;
          this.close();
          reject(new Error('Relay connection timed out.'));
        }
      }, timeoutMs);

      ws.onopen = () => {
        if (this.closed) {
          ws.close();
          return;
        }
        const clientId = `crw_${makeToken().replace(/[^a-zA-Z0-9]/g, '').slice(0, 18)}`;
        ws.send(buildConnectPacket(clientId));
      };

      ws.onmessage = (event) => {
        const chunk =
          event.data instanceof ArrayBuffer
            ? new Uint8Array(event.data)
            : new Uint8Array(0);
        if (chunk.length === 0) return;

        const merged = new Uint8Array(this.buf.length + chunk.length);
        merged.set(this.buf, 0);
        merged.set(chunk, this.buf.length);
        const parsed = parseMqttBuffer(merged);
        this.buf = parsed.rest;

        let pendingSubs = 0;
        for (const pkt of parsed.packets) {
          if (pkt.type === 2) {
            // CONNACK -> subscribe to all topics and wait for SUBACK
            pendingSubs = subscribeTopics.length;
            if (pendingSubs === 0) {
              if (!settled) {
                settled = true;
                window.clearTimeout(timer);
                this.startKeepAlive();
                resolve();
              }
            } else {
              for (const topic of subscribeTopics) {
                this.ws?.send(buildSubscribePacket(this.packetId++, topic));
              }
              window.setTimeout(() => {
                if (!settled) {
                  settled = true;
                  window.clearTimeout(timer);
                  this.startKeepAlive();
                  resolve();
                }
              }, 600);
            }
          } else if (pkt.type === 9) {
            // SUBACK
            if (!settled) {
              pendingSubs = Math.max(0, pendingSubs - 1);
              if (pendingSubs === 0) {
                settled = true;
                window.clearTimeout(timer);
                this.startKeepAlive();
                resolve();
              }
            }
          } else if (pkt.type === 3 && pkt.publish) {
            this.onPublish(pkt.publish.topic, pkt.publish.payload);
          }
        }
      };

      ws.onerror = () => {
        if (!settled) {
          settled = true;
          window.clearTimeout(timer);
          this.close();
          reject(new Error('Could not reach live room relay.'));
        }
      };

      ws.onclose = () => {
        if (this.pingTimer) {
          window.clearInterval(this.pingTimer);
          this.pingTimer = null;
        }
        if (!settled) {
          settled = true;
          window.clearTimeout(timer);
          reject(new Error('Live room connection closed.'));
        } else if (!this.closed && this.onDisconnect) {
          this.onDisconnect();
        }
      };
    });
  }

  private startKeepAlive() {
    if (this.pingTimer) window.clearInterval(this.pingTimer);
    this.pingTimer = window.setInterval(() => {
      if (this.ws?.readyState === WebSocket.OPEN) {
        try {
          this.ws.send(buildPingPacket());
        } catch {
          // ignore
        }
      }
    }, 25000);
  }

  public publish(topic: string, data: unknown) {
    if (this.ws?.readyState === WebSocket.OPEN) {
      try {
        const str = JSON.stringify(data);
        this.ws.send(buildPublishPacket(topic, str));
      } catch {
        // ignore transient send error
      }
    }
  }

  public close() {
    this.closed = true;
    if (this.pingTimer) {
      window.clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.ws) {
      const s = this.ws;
      this.ws = null;
      s.onopen = null;
      s.onmessage = null;
      s.onerror = null;
      s.onclose = null;
      try {
        s.close();
      } catch {
        // ignore
      }
    }
  }
}

type RelayEnvelope =
  | { kind: 'client'; target?: string; sender: string; msg: ClientWsMessage }
  | { kind: 'server'; target?: string; msg: ServerWsMessage };

/**
 * Serverless Host Engine (runs right inside the creator's browser / APK).
 * Uses dual free WSS MQTT relays (port 443 HTTPS/WebSocket) so ANYONE on
 * Vercel, Netlify, mobile 4G/5G, PC browser, or Android TV APK can create
 * and play private rooms with ZERO email, login, WebRTC, or backend needed.
 */
export class P2PRoomHost {
  public code: string;
  public readonly hostColor: PlayerColor;
  public readonly hostToken: string;

  private relay: MqttWsClient | null = null;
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

  private get c2sTopic(): string {
    return `${TOPIC_PREFIX}${this.code}/c2s`;
  }

  private get s2cTopic(): string {
    return `${TOPIC_PREFIX}${this.code}/s2c`;
  }

  public async start(): Promise<PublicRoomState> {
    if (this.destroyed) throw new Error('Room cancelled.');

    let lastErr: unknown = null;
    for (const brokerUrl of RELAY_BROKERS) {
      if (this.destroyed) throw new Error('Room cancelled.');
      const client = new MqttWsClient({
        brokerUrl,
        onPublish: (_topic, payload) => {
          this.onRelayPayload(payload);
        },
        onDisconnect: () => {
          if (!this.destroyed) {
            void this.reconnect(brokerUrl);
          }
        },
      });
      try {
        await client.connect([this.c2sTopic], 6500);
        if (this.destroyed) {
          client.close();
          throw new Error('Room cancelled.');
        }
        this.relay = client;
        this.startClockLoop();
        return this.toPublicState();
      } catch (err) {
        lastErr = err;
        client.close();
      }
    }

    throw new Error(
      lastErr instanceof Error
        ? `Could not open private room: ${lastErr.message}`
        : 'Could not open private room. Please check your internet connection.',
    );
  }

  private async reconnect(preferredBroker: string) {
    if (this.destroyed) return;
    const order = [preferredBroker, ...RELAY_BROKERS.filter((b) => b !== preferredBroker)];
    for (const brokerUrl of order) {
      if (this.destroyed) return;
      const client = new MqttWsClient({
        brokerUrl,
        onPublish: (_topic, payload) => this.onRelayPayload(payload),
        onDisconnect: () => {
          if (!this.destroyed) void this.reconnect(brokerUrl);
        },
      });
      try {
        await client.connect([this.c2sTopic], 6500);
        if (this.destroyed) {
          client.close();
          return;
        }
        this.relay?.close();
        this.relay = client;
        this.broadcastState();
        return;
      } catch {
        client.close();
      }
    }
  }

  private onRelayPayload(raw: string) {
    let env: RelayEnvelope;
    try {
      env = JSON.parse(raw) as RelayEnvelope;
    } catch {
      return;
    }
    if (env.kind !== 'client' || !env.msg) return;
    this.handleClientMessage(env.msg, env.sender);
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

  private sendToSender(senderId: string, msg: ServerWsMessage) {
    if (!this.relay) return;
    const env: RelayEnvelope = { kind: 'server', target: senderId, msg };
    this.relay.publish(this.s2cTopic, env);
  }

  private broadcast(msg: ServerWsMessage) {
    this.onServerMessage(msg);
    if (this.relay) {
      const env: RelayEnvelope = { kind: 'server', msg };
      this.relay.publish(this.s2cTopic, env);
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

  private handleClientMessage(msg: ClientWsMessage, senderId: string | null) {
    const reply = (payload: ServerWsMessage) => {
      if (senderId) this.sendToSender(senderId, payload);
      else this.onServerMessage(payload);
    };

    switch (msg.type) {
      case 'ping': {
        reply({ type: 'pong' });
        break;
      }

      case 'hint:request': {
        if (this.status !== 'ended') {
          reply({
            type: 'hint:blocked',
            code: 'HINT_BLOCKED_IN_FRIEND_GAME',
            message: 'Fair play: Hints are strictly blocked while a Friend match is active.',
          });
        }
        break;
      }

      case 'room:join': {
        if (!senderId) return; // host is already seated
        const guestColor: PlayerColor = this.hostColor === 'w' ? 'b' : 'w';
        let role: PlayerColor | 'spectator' = 'spectator';
        let tokenToReturn: string | undefined;

        if (msg.playerToken && this.seatTokens[guestColor] === msg.playerToken) {
          role = guestColor;
          this.seatConnected[guestColor] = true;
          tokenToReturn = msg.playerToken;
        } else if (!this.seatTokens[guestColor]) {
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

        reply({
          type: 'room:joined',
          room: this.toPublicState(),
          role,
          playerToken: tokenToReturn,
        });
        this.broadcastState();
        break;
      }

      case 'move:submit': {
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
    this.relay?.close();
    this.relay = null;
  }
}

/**
 * Serverless Guest / Spectator client.
 * Checks ALL relay brokers simultaneously so the friend automatically finds
 * whichever relay the host opened the room on — zero login, zero backend needed.
 */
export class P2PRoomClient {
  private readonly senderId = makeToken();
  private relay: MqttWsClient | null = null;
  private code = '';
  private onMessage: (msg: ServerWsMessage) => void;
  private onClose: () => void;
  private destroyed = false;

  constructor(opts: { onMessage: (msg: ServerWsMessage) => void; onClose: () => void }) {
    this.onMessage = opts.onMessage;
    this.onClose = opts.onClose;
  }

  private get c2sTopic(): string {
    return `${TOPIC_PREFIX}${this.code}/c2s`;
  }

  private get s2cTopic(): string {
    return `${TOPIC_PREFIX}${this.code}/s2c`;
  }

  public connect(code: string, playerToken: string | undefined, displayName: string): Promise<void> {
    this.code = code.toUpperCase();
    return new Promise((resolve, reject) => {
      if (this.destroyed) {
        reject(new Error('Cancelled'));
        return;
      }

      let settled = false;
      const candidates: MqttWsClient[] = [];

      const timeout = window.setTimeout(() => {
        if (!settled) {
          settled = true;
          for (const c of candidates) c.close();
          reject(new Error(`Room ${this.code} was not found or the host is offline.`));
        }
      }, 9500);

      for (const brokerUrl of RELAY_BROKERS) {
        const client = new MqttWsClient({
          brokerUrl,
          onPublish: (_topic, payload) => {
            let env: RelayEnvelope;
            try {
              env = JSON.parse(payload) as RelayEnvelope;
            } catch {
              return;
            }
            if (env.kind !== 'server' || !env.msg) return;
            if (env.target && env.target !== this.senderId) return;

            // First broker that delivers a host reply wins!
            if (!settled) {
              settled = true;
              window.clearTimeout(timeout);
              this.relay = client;
              for (const other of candidates) {
                if (other !== client) other.close();
              }
              resolve();
            }

            if (this.relay === client) {
              this.onMessage(env.msg);
            }
          },
          onDisconnect: () => {
            if (this.relay === client && !this.destroyed) {
              this.onClose();
            }
          },
        });
        candidates.push(client);

        client
          .connect([this.s2cTopic], 6500)
          .then(() => {
            if (this.destroyed || (settled && this.relay !== client)) {
              client.close();
              return;
            }
            const env: RelayEnvelope = {
              kind: 'client',
              sender: this.senderId,
              msg: {
                type: 'room:join',
                code: this.code,
                playerToken,
                name: displayName,
              },
            };
            client.publish(this.c2sTopic, env);
            // Retry once shortly after subscribe finishes in case broker subscribe lags 100ms
            window.setTimeout(() => {
              if (!settled && !this.destroyed) {
                client.publish(this.c2sTopic, env);
              }
            }, 900);
          })
          .catch(() => {
            client.close();
          });
      }
    });
  }

  public send(msg: ClientWsMessage) {
    if (this.relay) {
      const env: RelayEnvelope = { kind: 'client', sender: this.senderId, msg };
      this.relay.publish(this.c2sTopic, env);
    }
  }

  public destroy() {
    this.destroyed = true;
    this.relay?.close();
    this.relay = null;
  }
}
