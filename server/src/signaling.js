const crypto = require('node:crypto');
const pairing = require('./pairing');
const getIceServers = require('./ice');
const telegram = require('./telegram');
const geoip = require('./geoip');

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
  return entry.count;
}

// How long a phone can stay unreachable before we tell the owner about it.
const OFFLINE_ALERT_MS = 30 * 60 * 1000;

// A short, safe slice of whatever the phone reports about itself.
function safeText(value, max) {
  return typeof value === 'string' ? value.slice(0, max) : '';
}

module.exports = function registerSignaling(io) {
  // deviceId -> timeout that fires a Telegram alert if the phone is still
  // offline when it goes off. Cleared whenever the phone reconnects.
  const offlineTimers = new Map();

  const endSessionFor = (id, reason) => {
    const [a, b] = pairing.endSession(id);
    if (a === undefined) return;
    for (const target of [a, b]) {
      if (target) io.to(target).emit('session:ended', { reason });
    }
  };

  setInterval(() => pairing.removeExpiredCodes(), 30000);

  io.on('connection', (socket) => {
    // Behind Render's proxy the visitor's address is in x-forwarded-for.
    const forwarded = process.env.RENDER && socket.handshake.headers['x-forwarded-for'];
    const ip = forwarded ? forwarded.split(',')[0].trim() : socket.handshake.address;
    let deviceId = null; // set once this socket identifies itself as a target

    // --- Target phone ---------------------------------------------------
    socket.on('target:hello', async (data) => {
      if (typeof data?.deviceId !== 'string' || data.deviceId.length < 8) return;
      deviceId = data.deviceId;
      pairing.registerDevice(deviceId, socket.id);
      clearTimeout(offlineTimers.get(deviceId));
      offlineTimers.delete(deviceId);

      const geo = await geoip.lookup(ip);
      const info = {
        model: safeText(data.model, 80),
        osVersion: safeText(data.osVersion, 20),
        ip,
        isp: geo.isp,
        city: geo.city,
        region: geo.region,
        country: geo.country,
        connectedAt: Date.now(),
        lastSeenAt: null,
      };
      pairing.setDeviceInfo(deviceId, info);
      io.to('owners').emit('device:status', { deviceId, online: true, info });
    });

    // The code itself never goes back to the phone — only whether it was sent, and when it expires.
    socket.on('target:createCode', async (reply) => {
      if (typeof reply !== 'function' || !deviceId) return;
      const { code, expiresAt } = pairing.createCode(deviceId);
      const sent = await telegram.sendCode(code, deviceId, expiresAt);
      reply({ expiresAt, sent });
    });

    socket.on('target:respond', (data) => {
      if (!deviceId) return;
      const viewerSocketId = pairing.takePendingRequest(deviceId);
      if (!viewerSocketId) return;
      if (data?.accept !== true) {
        return io.to(viewerSocketId).emit('session:ended', { reason: 'Request was rejected.' });
      }
      // getIceServers() is synchronous (reads from env), not a Promise.
      const iceServers = getIceServers();
      // Sessions are matched by actual socket id, on both sides, not by device id.
      pairing.startSession(socket.id, viewerSocketId);
      io.to(socket.id).to(viewerSocketId).emit('session:started', { iceServers });
    });

    // --- Viewer dashboard --------------------------------------------------
    socket.on('viewer:login', (data, reply) => {
      if (typeof reply !== 'function') return;
      if (isBlocked(ip)) return reply({ error: 'Too many attempts. Wait 5 minutes.' });
      if (!passwordOk(data?.password)) {
        const count = addFail(ip);
        if (count === MAX_FAILS) telegram.sendLoginAlert(ip, count);
        return reply({ error: 'Wrong password.' });
      }
      socket.join('owners');
      reply({ ok: true });
    });

    // Snapshot of online/offline (and known info) for the phones this dashboard already knows.
    socket.on('viewer:list', (data, reply) => {
      if (typeof reply !== 'function' || !socket.rooms.has('owners')) return;
      const ids = Array.isArray(data?.deviceIds) ? data.deviceIds : [];
      const statuses = {};
      const info = {};
      for (const id of ids) {
        statuses[id] = pairing.isOnline(id);
        info[id] = pairing.getDeviceInfo(id);
      }
      reply({ statuses, info });
    });

    socket.on('viewer:pair', (data, reply) => {
      if (typeof reply !== 'function' || !socket.rooms.has('owners')) return;
      const deviceId = pairing.claimCode(data?.code);
      if (!deviceId) return reply({ error: 'Invalid or expired code.' });
      reply({ deviceId, online: pairing.isOnline(deviceId) });
    });

    socket.on('viewer:request', (data, reply) => {
      if (typeof reply !== 'function' || !socket.rooms.has('owners')) return;
      const targetDeviceId = data?.deviceId;
      const targetSocketId = pairing.socketForDevice(targetDeviceId);
      if (!targetSocketId) return reply({ error: 'That phone is offline.' });
      pairing.setPendingRequest(targetDeviceId, socket.id);
      io.to(targetSocketId).emit('target:request');
      reply({ ok: true });
    });

    // --- Shared: live video session -----------------------------------
    socket.on('rtc:signal', (data) => {
      const peer = pairing.peerInSession(socket.id);
      if (peer) io.to(peer).emit('rtc:signal', { description: data?.description, candidate: data?.candidate });
    });

    socket.on('session:stop', () => endSessionFor(socket.id, 'Session stopped.'));

    socket.on('disconnect', () => {
      endSessionFor(socket.id, 'The other device disconnected.');
      if (!deviceId) return;
      const removed = pairing.removeDeviceSocket(socket.id);
      if (removed) {
        pairing.touchLastSeen(removed);
        io.to('owners').emit('device:status', { deviceId: removed, online: false, info: pairing.getDeviceInfo(removed) });

        clearTimeout(offlineTimers.get(removed));
        offlineTimers.set(removed, setTimeout(() => {
          offlineTimers.delete(removed);
          if (!pairing.isOnline(removed)) telegram.sendOfflineAlert(removed, pairing.getDeviceInfo(removed));
        }, OFFLINE_ALERT_MS));
      }
    });
  });
};
