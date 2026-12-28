import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { WebSocketServer, WebSocket } from 'ws';
import { RoomManager } from './src/server/roomManager.ts';
import type { ClientWsMessage, PlayerColor, PromotionPiece, PublicRoomState, ServerWsMessage } from './src/shared/types.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';

const app = express();
app.use(express.json({ limit: '64kb' }));

const roomManager = new RoomManager();

interface SocketMeta {
  roomCode?: string;
  playerToken?: string;
  role?: PlayerColor | 'spectator';
}

const socketMetaMap = new WeakMap<WebSocket, SocketMeta>();
const roomSockets = new Map<string, Set<WebSocket>>();

function addSocketToRoom(code: string, ws: WebSocket): void {
  let set = roomSockets.get(code);
  if (!set) {
    set = new Set();
    roomSockets.set(code, set);
  }
  set.add(ws);
}

function removeSocketFromRoom(code: string, ws: WebSocket): void {
  const set = roomSockets.get(code);
  if (!set) return;
  set.delete(ws);
  if (set.size === 0) roomSockets.delete(code);
}

function send(ws: WebSocket, msg: ServerWsMessage): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(msg));
  }
}

function broadcastRoom(room: PublicRoomState): void {
  const set = roomSockets.get(room.code);
  if (!set) return;
  const payload = JSON.stringify({ type: 'room:state', room } satisfies ServerWsMessage);
  for (const client of set) {
    if (client.readyState === WebSocket.OPEN) {
      client.send(payload);
    }
  }
}

// REST API
app.get('/api/health', (_req, res) => {
  res.json({ ok: true, service: 'crownline-chess' });
});

app.get('/manifest.webmanifest', (_req, res) => {
  const candidates = [
    path.resolve(__dirname, 'dist', 'manifest.webmanifest'),
    path.resolve(__dirname, 'public', 'manifest.webmanifest'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
      res.sendFile(candidate);
      return;
    }
  }
  res.status(404).end();
});

app.post('/api/rooms', (req, res) => {
  const { timeControlId, hostColor, hostName } = req.body ?? {};
  const created = roomManager.createRoom({
    timeControlId: typeof timeControlId === 'string' ? timeControlId : undefined,
    hostColor: hostColor === 'w' || hostColor === 'b' || hostColor === 'random' ? hostColor : 'w',
    hostName: typeof hostName === 'string' ? hostName : undefined,
  });
  res.status(201).json(created);
});

app.get('/api/rooms/:code', (req, res) => {
  const room = roomManager.getPublicRoom(req.params.code);
  if (!room) {
    res.status(404).json({ error: 'ROOM_NOT_FOUND', message: 'Room not found.' });
    return;
  }
  res.json({ room });
});

app.post('/api/rooms/:code/move', (req, res) => {
  const { playerToken, from, to, promotion } = req.body ?? {};
  if (typeof playerToken !== 'string' || typeof from !== 'string' || typeof to !== 'string') {
    res.status(400).json({ error: 'INVALID_PAYLOAD', message: 'playerToken, from, and to are required.' });
    return;
  }
  const result = roomManager.submitMove(req.params.code, playerToken, {
    from,
    to,
    promotion: promotion as PromotionPiece | undefined,
  });
  if (!result.ok) {
    res.status(400).json(result);
    return;
  }
  broadcastRoom(result.room);
  res.json(result);
});

// Strict Fair-Play Endpoint: physically returns 403 while Friend match is active
app.post('/api/rooms/:code/hint', (req, res) => {
  const result = roomManager.requestHint(req.params.code);
  if (!result.ok) {
    res.status(result.status).json({ error: result.code, message: result.message });
    return;
  }
  res.json({ suggestion: result.suggestion });
});

const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true });

server.on('upgrade', (request, socket, head) => {
  try {
    const pathname = new URL(request.url ?? '/', `http://${request.headers.host ?? 'localhost'}`).pathname;
    if (pathname === '/ws') {
      wss.handleUpgrade(request, socket, head, (ws) => {
        wss.emit('connection', ws, request);
      });
    }
    // Non-/ws upgrade requests are intentionally left untouched so Vite or other handlers can respond
  } catch {
    socket.destroy();
  }
});

wss.on('connection', (ws) => {
  socketMetaMap.set(ws, {});

  ws.on('message', (raw) => {
    let msg: ClientWsMessage;
    try {
      msg = JSON.parse(raw.toString()) as ClientWsMessage;
    } catch {
      send(ws, { type: 'error', code: 'BAD_JSON', message: 'Malformed JSON payload.' });
      return;
    }

    const meta = socketMetaMap.get(ws) ?? {};

    switch (msg.type) {
      case 'ping': {
        send(ws, { type: 'pong' });
        return;
      }

      case 'room:join': {
        const res = roomManager.joinRoom(msg.code, {
          playerToken: msg.playerToken,
          name: msg.name,
        });
        if (!res.ok) {
          send(ws, { type: 'error', code: res.code, message: res.message });
          return;
        }
        if (meta.roomCode && meta.roomCode !== res.room.code) {
          removeSocketFromRoom(meta.roomCode, ws);
        }
        meta.roomCode = res.room.code;
        meta.playerToken = res.playerToken;
        meta.role = res.role;
        socketMetaMap.set(ws, meta);
        addSocketToRoom(res.room.code, ws);

        send(ws, {
          type: 'room:joined',
          room: res.room,
          role: res.role,
          playerToken: res.playerToken,
        });
        broadcastRoom(res.room);
        return;
      }

      case 'move:submit': {
        const res = roomManager.submitMove(msg.code, msg.playerToken, {
          from: msg.from,
          to: msg.to,
          promotion: msg.promotion,
        });
        if (!res.ok) {
          send(ws, {
            type: 'move:rejected',
            reason: res.reason,
            code: res.code,
            fen: res.fen,
            clientSeq: msg.clientSeq,
          });
          return;
        }
        broadcastRoom(res.room);
        return;
      }

      case 'game:resign': {
        const res = roomManager.resign(msg.code, msg.playerToken);
        if (!res.ok) {
          send(ws, { type: 'error', code: 'RESIGN_FAILED', message: res.message });
          return;
        }
        broadcastRoom(res.room);
        return;
      }

      case 'draw:offer': {
        const res = roomManager.offerDraw(msg.code, msg.playerToken);
        if (!res.ok) {
          send(ws, { type: 'error', code: 'DRAW_OFFER_FAILED', message: res.message });
          return;
        }
        broadcastRoom(res.room);
        return;
      }

      case 'draw:respond': {
        const res = roomManager.respondDraw(msg.code, msg.playerToken, msg.accept);
        if (!res.ok) {
          send(ws, { type: 'error', code: 'DRAW_RESPONSE_FAILED', message: res.message });
          return;
        }
        broadcastRoom(res.room);
        return;
      }

      case 'rematch:vote': {
        const res = roomManager.voteRematch(msg.code, msg.playerToken, msg.accept);
        if (!res.ok) {
          send(ws, { type: 'error', code: 'REMATCH_FAILED', message: res.message });
          return;
        }
        broadcastRoom(res.room);
        return;
      }

      case 'hint:request': {
        const res = roomManager.requestHint(msg.code);
        if (!res.ok) {
          if (res.code === 'HINT_BLOCKED_IN_FRIEND_GAME') {
            send(ws, {
              type: 'hint:blocked',
              code: 'HINT_BLOCKED_IN_FRIEND_GAME',
              message: res.message,
            });
          } else {
            send(ws, { type: 'error', code: res.code, message: res.message });
          }
          return;
        }
        send(ws, { type: 'error', code: 'USE_POST_GAME_REVIEW', message: 'Post-game review is available locally.' });
        return;
      }
    }
  });

  ws.on('close', () => {
    const meta = socketMetaMap.get(ws);
    if (!meta?.roomCode) return;
    removeSocketFromRoom(meta.roomCode, ws);
    const updated = roomManager.setDisconnected(meta.roomCode, meta.playerToken);
    if (updated) {
      broadcastRoom(updated);
    }
  });
});

// Check timeouts and emit clock syncs every second for active timed rooms
setInterval(() => {
  const ended = roomManager.tickActiveClocks();
  for (const room of ended) {
    broadcastRoom(room);
  }
  const timed = roomManager.listActiveTimedRooms();
  for (const room of timed) {
    if (!room.clocksMs) continue;
    const set = roomSockets.get(room.code);
    if (!set) continue;
    const payload = JSON.stringify({
      type: 'clock:sync',
      clocksMs: room.clocksMs,
      turn: room.turn,
      serverTime: Date.now(),
    } satisfies ServerWsMessage);
    for (const client of set) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(payload);
      }
    }
  }
}, 1000);

async function mountFrontend() {
  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const hmrConfig = process.env.DISABLE_HMR === 'true' ? false : { server };
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: hmrConfig },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Crownline Chess server running on http://localhost:${PORT}`);
  });
}

mountFrontend().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
