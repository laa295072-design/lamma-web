'use strict';

const http = require('http');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const express = require('express');
const { WebSocketServer } = require('ws');

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const DATA_DIR = path.join(__dirname, 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');

fs.mkdirSync(DATA_DIR, { recursive: true });

// ==================== PERSISTENT JSON STORE ====================
function makeInitialDb() {
  return {
    messages: {
      group: [
        {
          id: 'welcome-1',
          roomId: 'group',
          fromId: 'system',
          fromName: 'لَمّة',
          fromShort: 'ل',
          fromColor: '#0f766e',
          type: 'text',
          text: 'أهلاً بكم في غرفة الشلة العامة! افتح الرابط من جهازين وجرّب الشات الفوري والمكالمات والألعاب 🎉',
          ts: Date.now()
        }
      ]
    },
    posts: [
      {
        id: 'p-welcome-1',
        authorId: 'system',
        authorName: 'فريق لَمّة',
        authorShort: 'ل',
        authorColor: '#0f766e',
        tag: '🎉 إطلاق النسخة',
        text: 'أول نسخة ويب حقيقية من تطبيق لَمّة! تقدر تتواصل برسائل فورية، تعمل مكالمات صوت وفيديو عبر WebRTC، تنشر صور، وتلعب مع صحابك X-O وأسئلة ولودو وبصرة.',
        posterType: 'welcome',
        likes: [],
        comments: [
          {
            id: 'cm-1',
            authorId: 'system',
            authorName: 'لَمّة',
            text: 'جرّب انشر أول منشور ليك أو ابدأ مكالمة مع صديق متصل الآن!',
            ts: Date.now()
          }
        ],
        ts: Date.now()
      }
    ],
    stories: [
      {
        id: 'st-welcome',
        authorId: 'system',
        authorName: 'لَمّة',
        authorShort: 'ل',
        authorColor: '#0f766e',
        emoji: '📞',
        text: 'شارك الرابط مع صديقك عشان تجربوا مكالمات الصوت والفيديو والألعاب مع بعض!',
        bg: 'linear-gradient(135deg,#0f766e,#0d9488)',
        ts: Date.now()
      }
    ],
    calls: []
  };
}

let db = loadDb();
let saveTimeout = null;

function loadDb() {
  try {
    if (fs.existsSync(DB_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
      if (parsed && parsed.messages && Array.isArray(parsed.posts)) {
        return {
          messages: parsed.messages,
          posts: parsed.posts,
          stories: Array.isArray(parsed.stories) ? parsed.stories : [],
          calls: Array.isArray(parsed.calls) ? parsed.calls : []
        };
      }
    }
  } catch (err) {
    console.error('Failed to load db.json, using defaults:', err.message);
  }
  return makeInitialDb();
}

function scheduleSave() {
  if (saveTimeout) return;
  saveTimeout = setTimeout(() => {
    saveTimeout = null;
    try {
      const tmp = DB_FILE + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(db, null, 2), 'utf8');
      fs.renameSync(tmp, DB_FILE);
    } catch (err) {
      console.error('Failed to save db.json:', err.message);
    }
  }, 200);
}

// ==================== HELPERS ====================
function uid(prefix = 'id') {
  return `${prefix}-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
}

function dmRoomId(a, b) {
  return 'dm:' + [String(a), String(b)].sort().join('__');
}

function safeText(str, max = 1000) {
  return String(str || '').trim().slice(0, max);
}

function safeColor(color) {
  return /^#[0-9a-fA-F]{6}$/.test(String(color || '')) ? color : '#0f766e';
}

function isValidImageDataUrl(src) {
  return typeof src === 'string' &&
    src.length <= 2_500_000 &&
    /^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(src);
}

function isValidAudioDataUrl(src) {
  return typeof src === 'string' &&
    src.length <= 2_500_000 &&
    /^data:audio\/(webm|ogg|mp4|mpeg|wav)(;codecs=[a-zA-Z0-9._-]+)?;base64,[A-Za-z0-9+/=]+$/.test(src);
}

// Optional ICE servers configuration (STUN defaults + optional TURN via env vars)
function getIceServers() {
  const iceServers = [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' }
  ];
  if (process.env.TURN_URL) {
    const turn = { urls: process.env.TURN_URL };
    if (process.env.TURN_USER) turn.username = process.env.TURN_USER;
    if (process.env.TURN_PASS) turn.credential = process.env.TURN_PASS;
    iceServers.push(turn);
  }
  return iceServers;
}

// ==================== EXPRESS APP ====================
const app = express();
app.use(express.json({ limit: '4mb' }));
app.use(express.static(path.join(__dirname, 'public')));

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, online: clients.size, uptime: Math.round(process.uptime()) });
});

app.get('/api/config', (_req, res) => {
  res.json({ iceServers: getIceServers() });
});

app.get('/api/state', (req, res) => {
  const userId = String(req.query.userId || '');
  const visibleMessages = { group: (db.messages.group || []).slice(-100) };
  if (userId) {
    for (const [room, msgs] of Object.entries(db.messages)) {
      if (room.startsWith('dm:') && room.slice(3).split('__').includes(userId)) {
        visibleMessages[room] = msgs.slice(-100);
      }
    }
  }
  const userCalls = userId
    ? db.calls.filter(c => c.fromId === userId || c.toId === userId).slice(0, 40)
    : db.calls.slice(0, 40);

  // Prune stories older than 24h (keep welcome story)
  const cutoff = Date.now() - 24 * 60 * 60 * 1000;
  db.stories = db.stories.filter(s => s.id === 'st-welcome' || s.ts > cutoff);

  res.json({
    onlineUsers: listOnlineUsers(),
    messages: visibleMessages,
    posts: db.posts.slice(0, 60),
    stories: db.stories.slice(0, 20),
    calls: userCalls
  });
});

app.use((_req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// ==================== WEBSOCKET REAL-TIME LAYER ====================
const server = http.createServer(app);
const wss = new WebSocketServer({ server, maxPayload: 4 * 1024 * 1024 });

// userId -> { ws, user: { id, name, short, color }, inCallWith: null | string }
const clients = new Map();
// roomId -> { id, game, players: [userId, userId], state, createdAt }
const gameRooms = new Map();

function listOnlineUsers() {
  return Array.from(clients.values()).map(c => ({
    id: c.user.id,
    name: c.user.name,
    short: c.user.short,
    color: c.user.color,
    inCall: Boolean(c.inCallWith)
  }));
}

function sendJson(ws, payload) {
  if (ws && ws.readyState === 1) {
    try { ws.send(JSON.stringify(payload)); } catch (_) {}
  }
}

function sendToUser(userId, payload) {
  const entry = clients.get(userId);
  if (entry) sendJson(entry.ws, payload);
}

function broadcast(payload, excludeUserId = null) {
  for (const [uidKey, entry] of clients.entries()) {
    if (uidKey !== excludeUserId) sendJson(entry.ws, payload);
  }
}

function broadcastPresence() {
  broadcast({ type: 'presence', users: listOnlineUsers() });
}

function logCallRecord({ fromId, fromName, toId, toName, callType, status, durationSec }) {
  const rec = {
    id: uid('call'),
    fromId,
    fromName,
    toId,
    toName,
    callType: callType === 'video' ? 'video' : 'audio',
    status, // 'completed' | 'missed' | 'rejected'
    durationSec: Number(durationSec) || 0,
    ts: Date.now()
  };
  db.calls.unshift(rec);
  if (db.calls.length > 200) db.calls.length = 200;
  scheduleSave();
  sendToUser(fromId, { type: 'call:logged', record: rec });
  sendToUser(toId, { type: 'call:logged', record: rec });
}

// Active call start timestamps for accurate duration logging
const activeCalls = new Map(); // sorted pair key -> { fromId, fromName, toId, toName, callType, answeredAt, ts }
function callPairKey(a, b) {
  return [a, b].sort().join('__');
}

// Heartbeat
const pingInterval = setInterval(() => {
  for (const [uidKey, entry] of clients.entries()) {
    if (!entry.ws.isAlive) {
      entry.ws.terminate();
      clients.delete(uidKey);
      continue;
    }
    entry.ws.isAlive = false;
    try { entry.ws.ping(); } catch (_) {}
  }
}, 25000);

wss.on('close', () => clearInterval(pingInterval));

wss.on('connection', (ws) => {
  ws.isAlive = true;
  ws.userId = null;

  ws.on('pong', () => { ws.isAlive = true; });

  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString('utf8'));
    } catch (_) {
      return;
    }
    if (!msg || typeof msg.type !== 'string') return;

    // 1. Register / Auth
    if (msg.type === 'auth') {
      const userId = safeText(msg.userId, 64) || uid('u');
      const name = safeText(msg.name, 40) || 'ضيف لَمّة';
      const color = safeColor(msg.color);
      const short = Array.from(name)[0] || 'ض';

      // Replace previous socket for same userId if still open
      const existing = clients.get(userId);
      if (existing && existing.ws !== ws) {
        try { existing.ws.close(4000, 'replaced'); } catch (_) {}
      }

      ws.userId = userId;
      clients.set(userId, {
        ws,
        user: { id: userId, name, short, color },
        inCallWith: null
      });

      sendJson(ws, {
        type: 'auth:ok',
        user: { id: userId, name, short, color },
        iceServers: getIceServers()
      });
      broadcastPresence();
      return;
    }

    // Require auth for remaining events
    const me = clients.get(ws.userId);
    if (!me) {
      sendJson(ws, { type: 'error', message: 'يرجى تسجيل الاسم أولاً' });
      return;
    }

    // 2. Chat messages
    if (msg.type === 'chat:send') {
      const isGroup = msg.targetId === 'group';
      const targetId = isGroup ? 'group' : safeText(msg.targetId, 64);
      const roomId = isGroup ? 'group' : dmRoomId(me.user.id, targetId);
      const kind = ['text', 'image', 'voice', 'game'].includes(msg.kind) ? msg.kind : 'text';

      const entry = {
        id: uid('m'),
        roomId,
        fromId: me.user.id,
        fromName: me.user.name,
        fromShort: me.user.short,
        fromColor: me.user.color,
        toId: targetId,
        type: kind,
        ts: Date.now()
      };

      if (kind === 'text') {
        entry.text = safeText(msg.text, 1500);
        if (!entry.text) return;
      } else if (kind === 'image') {
        if (!isValidImageDataUrl(msg.src)) return;
        entry.src = msg.src;
        entry.text = safeText(msg.text, 200);
      } else if (kind === 'voice') {
        if (!isValidAudioDataUrl(msg.src)) return;
        entry.src = msg.src;
        entry.duration = Number(msg.duration) || 0;
      } else if (kind === 'game') {
        const game = ['xo', 'trivia', 'ludo', 'cards'].includes(msg.game) ? msg.game : 'xo';
        entry.game = game;
        entry.gameRoomId = safeText(msg.gameRoomId, 64);
        entry.text = safeText(msg.text, 200);
      }

      if (!db.messages[roomId]) db.messages[roomId] = [];
      db.messages[roomId].push(entry);
      if (db.messages[roomId].length > 150) db.messages[roomId].shift();
      scheduleSave();

      if (isGroup) {
        broadcast({ type: 'chat:message', message: entry });
      } else {
        sendToUser(me.user.id, { type: 'chat:message', message: entry });
        sendToUser(targetId, { type: 'chat:message', message: entry });
      }
      return;
    }

    if (msg.type === 'chat:typing') {
      const targetId = safeText(msg.targetId, 64);
      if (targetId === 'group') {
        broadcast({ type: 'chat:typing', roomId: 'group', fromId: me.user.id, fromName: me.user.name, active: Boolean(msg.active) }, me.user.id);
      } else {
        sendToUser(targetId, { type: 'chat:typing', roomId: dmRoomId(me.user.id, targetId), fromId: me.user.id, fromName: me.user.name, active: Boolean(msg.active) });
      }
      return;
    }

    // 3. Posts & Stories
    if (msg.type === 'post:create') {
      const text = safeText(msg.text, 1500);
      const image = msg.image && isValidImageDataUrl(msg.image) ? msg.image : null;
      if (!text && !image) return;
      const post = {
        id: uid('p'),
        authorId: me.user.id,
        authorName: me.user.name,
        authorShort: me.user.short,
        authorColor: me.user.color,
        tag: safeText(msg.tag, 40),
        text,
        image,
        likes: [],
        comments: [],
        ts: Date.now()
      };
      db.posts.unshift(post);
      if (db.posts.length > 80) db.posts.length = 80;
      scheduleSave();
      broadcast({ type: 'post:new', post });
      return;
    }

    if (msg.type === 'post:like') {
      const post = db.posts.find(p => p.id === msg.postId);
      if (!post) return;
      const idx = post.likes.indexOf(me.user.id);
      if (idx >= 0) post.likes.splice(idx, 1);
      else post.likes.push(me.user.id);
      scheduleSave();
      broadcast({ type: 'post:updated', post });
      return;
    }

    if (msg.type === 'post:comment') {
      const post = db.posts.find(p => p.id === msg.postId);
      const text = safeText(msg.text, 500);
      if (!post || !text) return;
      post.comments.push({
        id: uid('cm'),
        authorId: me.user.id,
        authorName: me.user.name,
        text,
        ts: Date.now()
      });
      scheduleSave();
      broadcast({ type: 'post:updated', post });
      return;
    }

    if (msg.type === 'story:create') {
      const text = safeText(msg.text, 220);
      if (!text) return;
      const story = {
        id: uid('st'),
        authorId: me.user.id,
        authorName: me.user.name,
        authorShort: me.user.short,
        authorColor: me.user.color,
        emoji: safeText(msg.emoji, 8) || '✨',
        text,
        bg: `linear-gradient(135deg,${me.user.color},#111827)`,
        ts: Date.now()
      };
      db.stories.unshift(story);
      if (db.stories.length > 25) db.stories.length = 25;
      scheduleSave();
      broadcast({ type: 'story:new', story });
      return;
    }

    // 4. WebRTC Signaling
    if (msg.type === 'call:offer') {
      const toId = safeText(msg.toId, 64);
      const target = clients.get(toId);
      if (!target) {
        sendJson(ws, { type: 'call:unavailable', toId, reason: 'المستخدم غير متصل حالياً' });
        return;
      }
      if (target.inCallWith && target.inCallWith !== me.user.id) {
        sendJson(ws, { type: 'call:busy', toId, name: target.user.name });
        return;
      }
      me.inCallWith = toId;
      target.inCallWith = me.user.id;
      const key = callPairKey(me.user.id, toId);
      activeCalls.set(key, {
        fromId: me.user.id,
        fromName: me.user.name,
        toId,
        toName: target.user.name,
        callType: msg.callType === 'video' ? 'video' : 'audio',
        answeredAt: null,
        ts: Date.now()
      });
      broadcastPresence();
      sendToUser(toId, {
        type: 'call:offer',
        fromId: me.user.id,
        fromName: me.user.name,
        fromShort: me.user.short,
        fromColor: me.user.color,
        callType: msg.callType === 'video' ? 'video' : 'audio',
        sdp: msg.sdp
      });
      return;
    }

    if (msg.type === 'call:answer') {
      const toId = safeText(msg.toId, 64);
      const key = callPairKey(me.user.id, toId);
      const ac = activeCalls.get(key);
      if (ac) ac.answeredAt = Date.now();
      sendToUser(toId, { type: 'call:answer', fromId: me.user.id, sdp: msg.sdp });
      return;
    }

    if (msg.type === 'call:ice') {
      const toId = safeText(msg.toId, 64);
      sendToUser(toId, { type: 'call:ice', fromId: me.user.id, candidate: msg.candidate });
      return;
    }

    if (msg.type === 'call:reject' || msg.type === 'call:hangup') {
      const toId = safeText(msg.toId, 64);
      const key = callPairKey(me.user.id, toId);
      const ac = activeCalls.get(key);
      if (ac) {
        activeCalls.delete(key);
        const durationSec = ac.answeredAt ? Math.max(1, Math.round((Date.now() - ac.answeredAt) / 1000)) : 0;
        const status = ac.answeredAt ? 'completed' : (msg.type === 'call:reject' ? 'rejected' : 'missed');
        logCallRecord({ ...ac, status, durationSec });
      }
      if (me.inCallWith === toId) me.inCallWith = null;
      const target = clients.get(toId);
      if (target && target.inCallWith === me.user.id) target.inCallWith = null;
      broadcastPresence();
      sendToUser(toId, { type: msg.type, fromId: me.user.id });
      return;
    }

    // 5. Real-Time Multiplayer Game Rooms (X-O, Ludo, Trivia)
    if (msg.type === 'game:create') {
      const game = ['xo', 'ludo', 'trivia'].includes(msg.game) ? msg.game : 'xo';
      const targetId = safeText(msg.targetId, 64);
      const target = clients.get(targetId);
      const roomId = uid('g');
      const room = {
        id: roomId,
        game,
        players: [
          { id: me.user.id, name: me.user.name, short: me.user.short, color: me.user.color }
        ],
        targetId: targetId || null,
        data: msg.initialData || {},
        createdAt: Date.now()
      };
      gameRooms.set(roomId, room);
      sendJson(ws, { type: 'game:room', room });

      if (target) {
        const dmId = dmRoomId(me.user.id, targetId);
        const inviteMsg = {
          id: uid('m'),
          roomId: dmId,
          fromId: me.user.id,
          fromName: me.user.name,
          fromShort: me.user.short,
          fromColor: me.user.color,
          toId: targetId,
          type: 'game',
          game,
          gameRoomId: roomId,
          text: `دعوة أونلاين مباشرة! اضغط للانضمام`,
          ts: Date.now()
        };
        if (!db.messages[dmId]) db.messages[dmId] = [];
        db.messages[dmId].push(inviteMsg);
        scheduleSave();
        sendToUser(me.user.id, { type: 'chat:message', message: inviteMsg });
        sendToUser(targetId, { type: 'chat:message', message: inviteMsg });
      }
      return;
    }

    if (msg.type === 'game:join') {
      const room = gameRooms.get(safeText(msg.roomId, 64));
      if (!room) {
        sendJson(ws, { type: 'error', message: 'غرفة اللعب غير متاحة أو انتهت' });
        return;
      }
      if (!room.players.some(p => p.id === me.user.id) && room.players.length < 2) {
        room.players.push({ id: me.user.id, name: me.user.name, short: me.user.short, color: me.user.color });
      }
      room.players.forEach(p => sendToUser(p.id, { type: 'game:room', room }));
      return;
    }

    if (msg.type === 'game:event') {
      const room = gameRooms.get(safeText(msg.roomId, 64));
      if (!room) return;
      if (!room.players.some(p => p.id === me.user.id)) return;
      room.players.forEach(p => {
        if (p.id !== me.user.id) {
          sendToUser(p.id, { type: 'game:event', roomId: room.id, fromId: me.user.id, event: msg.event });
        }
      });
      return;
    }
  });

  ws.on('close', () => {
    const userId = ws.userId;
    if (!userId) return;
    const entry = clients.get(userId);
    if (!entry || entry.ws !== ws) return;

    // Clean up active call if user drops
    if (entry.inCallWith) {
      const peerId = entry.inCallWith;
      const key = callPairKey(userId, peerId);
      const ac = activeCalls.get(key);
      if (ac) {
        activeCalls.delete(key);
        const durationSec = ac.answeredAt ? Math.max(1, Math.round((Date.now() - ac.answeredAt) / 1000)) : 0;
        logCallRecord({ ...ac, status: ac.answeredAt ? 'completed' : 'missed', durationSec });
      }
      const peer = clients.get(peerId);
      if (peer && peer.inCallWith === userId) {
        peer.inCallWith = null;
        sendToUser(peerId, { type: 'call:hangup', fromId: userId });
      }
    }

    clients.delete(userId);
    broadcastPresence();
  });
});

server.listen(PORT, HOST, () => {
  console.log(`Lamma web server listening on http://${HOST}:${PORT}`);
});
