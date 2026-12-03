const express = require('express');
const http = require('http');
const path = require('path');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  pingInterval: 25000,
  pingTimeout: 20000,
  maxHttpBufferSize: 1e5
});

const PORT = process.env.PORT || 3000;
const MAX_PLAYERS = 10;
const rooms = new Map();
const validIds = {
  color: new Set(['tennis', 'chick', 'ice', 'clay', 'cosmic', 'pink']),
  hat: new Set(['none', 'cap', 'crown', 'tophat', 'wizard', 'halo']),
  acc: new Set(['none', 'shades', 'monocle', 'bandana', 'bowtie', 'visor']),
  face: new Set(['chick', 'happy', 'angry', 'troll', 'sleepy', 'star']),
  trail: new Set(['feathers', 'fire', 'ice', 'sparkle', 'toxic', 'void'])
};

app.use(express.static(path.join(__dirname, 'public')));
app.get('/health', (_req, res) => res.json({ ok: true, rooms: rooms.size }));

function cleanNick(value) {
  const nick = String(value || 'PintinhoPro').replace(/[<>\u0000-\u001f]/g, '').trim();
  return (nick || 'PintinhoPro').slice(0, 14);
}
function cleanCustom(input = {}) {
  const out = {};
  for (const key of Object.keys(validIds)) {
    const candidate = String(input[key] || '');
    out[key] = validIds[key].has(candidate) ? candidate : ({ color: 'tennis', hat: 'none', acc: 'none', face: 'chick', trail: 'feathers' })[key];
  }
  return out;
}
function cleanPlayerUpdate(input = {}, old = {}) {
  const x = Number(input.x), z = Number(input.z), rotation = Number(input.rotation);
  return {
    ...old,
    nick: cleanNick(input.nick || old.nick),
    x: Number.isFinite(x) ? Math.max(-44, Math.min(44, x)) : (old.x || 0),
    z: Number.isFinite(z) ? Math.max(-44, Math.min(44, z)) : (old.z || 0),
    rotation: Number.isFinite(rotation) ? rotation : (old.rotation || 0),
    custom: cleanCustom(input.custom || old.custom)
  };
}
function makeCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code;
  do {
    code = Array.from({ length: 6 }, () => chars[Math.floor(Math.random() * chars.length)]).join('');
  } while (rooms.has(code));
  return code;
}
function roomSnapshot(room) {
  return {
    code: room.code,
    hostId: room.hostId,
    mode: room.mode,
    started: room.started,
    players: Array.from(room.players.values())
  };
}
function broadcastRoom(room) {
  const snapshot = roomSnapshot(room);
  io.to(room.code).emit('room:update', snapshot);
  io.to(room.code).emit('players:update', snapshot.players);
}
function leaveRoom(socket) {
  const code = socket.data.roomCode;
  if (!code) return;
  const room = rooms.get(code);
  socket.data.roomCode = null;
  socket.leave(code);
  if (!room) return;
  room.players.delete(socket.id);
  if (room.players.size === 0) {
    rooms.delete(code);
    return;
  }
  if (room.hostId === socket.id) room.hostId = room.players.keys().next().value;
  broadcastRoom(room);
}

io.on('connection', socket => {
  socket.data.roomCode = null;
  socket.data.lastUpdate = 0;

  socket.on('room:create', (payload = {}, ack = () => {}) => {
    if (socket.data.roomCode) leaveRoom(socket);
    const code = makeCode();
    const room = {
      code,
      hostId: socket.id,
      mode: payload.mode === 'pvp' ? 'pvp' : 'coop',
      started: false,
      players: new Map()
    };
    const player = cleanPlayerUpdate({ nick: payload.nick, custom: payload.custom, x: 0, z: 0, rotation: 0 });
    room.players.set(socket.id, { id: socket.id, ...player });
    rooms.set(code, room);
    socket.data.roomCode = code;
    socket.join(code);
    ack({ ok: true, room: roomSnapshot(room) });
    broadcastRoom(room);
  });

  socket.on('room:join', (payload = {}, ack = () => {}) => {
    const code = String(payload.code || '').trim().toUpperCase();
    const room = rooms.get(code);
    if (!room) return ack({ ok: false, error: 'Sala não encontrada. Confira o código.' });
    if (room.started) return ack({ ok: false, error: 'Essa partida já começou.' });
    if (room.players.size >= MAX_PLAYERS) return ack({ ok: false, error: 'Sala cheia (máximo de 10 jogadores).' });
    if (socket.data.roomCode) leaveRoom(socket);
    const player = cleanPlayerUpdate({ nick: payload.nick, custom: payload.custom, x: 0, z: 0, rotation: 0 });
    room.players.set(socket.id, { id: socket.id, ...player });
    socket.data.roomCode = code;
    socket.join(code);
    ack({ ok: true, room: roomSnapshot(room) });
    broadcastRoom(room);
  });

  socket.on('player:update', (payload = {}) => {
    const now = Date.now();
    if (now - socket.data.lastUpdate < 80) return;
    socket.data.lastUpdate = now;
    const code = socket.data.roomCode;
    const room = code && rooms.get(code);
    if (!room || !room.players.has(socket.id)) return;
    const previous = room.players.get(socket.id);
    room.players.set(socket.id, { id: socket.id, ...cleanPlayerUpdate(payload, previous) });
    const snapshot = Array.from(room.players.values());
    socket.to(code).emit('players:update', snapshot);
  });

  socket.on('room:start', (_payload = {}, ack = () => {}) => {
    const code = socket.data.roomCode;
    const room = code && rooms.get(code);
    if (!room) return ack({ ok: false, error: 'Você não está em uma sala.' });
    if (room.hostId !== socket.id) return ack({ ok: false, error: 'Somente o anfitrião pode iniciar.' });
    room.started = true;
    io.to(code).emit('game:start', { mode: room.mode });
    ack({ ok: true });
  });

  socket.on('room:leave', () => leaveRoom(socket));
  socket.on('disconnect', () => leaveRoom(socket));
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`ChickBollar multiplayer listening on port ${PORT}`);
});
