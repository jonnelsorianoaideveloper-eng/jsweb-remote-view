const crypto = require('node:crypto');
const pairing = require('./pairing');
const getIceServers = require('./ice');

// Online (Render sets RENDER) a password is mandatory.
function passwordOk(given) {
  const expected = process.env.VIEWER_PASSWORD;
  if (!expected) return !process.env.RENDER;
  const hash = (text) => crypto.createHash('sha256').update(text).digest();
  return crypto.timingSafeEqual(hash(String(given || '')), hash(expected));
}

const MAX_FAILS = 5;
const FAIL_WINDOW_MS = 5 * 60 * 1000;
const fails = new Map(); // ip -> { count, resetAt }

function isBlocked(ip) {
  const entry = fails.get(ip);
  if (!entry) return false;
  if (entry.resetAt < Date.now()) {
    fails.delete(ip);
    return false;
  }
  return entry.count >= MAX_FAILS;
}

function addFail(ip) {
  const entry = fails.get(ip) || { count: 0, resetAt: Date.now() + FAIL_WINDOW_MS };
  entry.count += 1;
  fails.set(ip, entry);
}

module.exports = function registerSignaling(io) {
  const notifyEnd = (session, reason) => {
    for (const id of [session.targetId, session.viewerId]) {
      if (id) io.to(id).emit('session:ended', { reason });
    }
  };

  const endFor = (socketId, reason) => {
    pairing.removeBySocket(socketId).forEach((s) => notifyEnd(s, reason));
  };

  setInterval(() => {
    pairing.removeExpired().forEach((s) => notifyEnd(s, 'Code expired.'));
  }, 10000);

  io.on('connection', (socket) => {
    // Behind Render's proxy the visitor's address is in x-forwarded-for.
    const forwarded = process.env.RENDER && socket.handshake.headers['x-forwarded-for'];
    const ip = forwarded ? forwarded.split(',')[0].trim() : socket.handshake.address;

    socket.on('target:create', (reply) => {
      if (typeof reply !== 'function') return;
      endFor(socket.id, 'A new code was created.');
      const { code, expiresAt } = pairing.create(socket.id);
      reply({ code, expiresAt });
    });

    socket.on('viewer:join', (data, reply) => {
      if (typeof reply !== 'function') return;
      if (isBlocked(ip)) {
        return reply({ error: 'Too many wrong codes. Wait 5 minutes.' });
      }
      if (!passwordOk(data?.password)) {
        addFail(ip);
        return reply({ error: 'Wrong password.' });
      }
      const code = String(data?.code || '').toUpperCase();
      endFor(socket.id, 'Viewer started a new request.');
      const session = pairing.claim(code, socket.id);
      if (!session) {
        addFail(ip);
        return reply({ error: 'Invalid or expired code.' });
      }
      io.to(session.targetId).emit('target:request');
      reply({ ok: true });
    });

    // Only the target that owns the code can accept or reject.
    socket.on('target:respond', async (data) => {
      const iceServers = await getIceServers();
      const session = pairing.findPending(socket.id);
      if (!session) return;
      if (data?.accept !== true) {
        pairing.remove(session.code);
        return notifyEnd(session, 'Request was rejected.');
      }
      session.active = true;
      io.to(session.targetId).to(session.viewerId).emit('session:started', { iceServers });
    });

    // Relay WebRTC setup messages, only between the two accepted devices.
    socket.on('rtc:signal', (data) => {
      const session = pairing.findActive(socket.id);
      if (!session) return;
      const peer = socket.id === session.targetId ? session.viewerId : session.targetId;
      io.to(peer).emit('rtc:signal', {
        description: data?.description,
        candidate: data?.candidate,
      });
    });

    socket.on('session:stop', () => endFor(socket.id, 'Session stopped.'));
    socket.on('disconnect', () => endFor(socket.id, 'The other device disconnected.'));
  });
};
