const crypto = require('node:crypto');

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O or 1/I
const CODE_LENGTH = 6;
const CODE_TTL_MS = 5 * 60 * 1000;

const devices = new Map();        // deviceId -> socketId (connected targets)
const pairingCodes = new Map();   // code -> { deviceId, expiresAt }
const pendingRequests = new Map();// deviceId -> viewerSocketId (awaiting Accept/Reject)
const activeSessions = new Map(); // deviceId <-> viewerSocketId (both directions)
const deviceInfo = new Map();     // deviceId -> { model, osVersion, ip, isp, city, region, country, connectedAt, lastSeenAt }

function newCode() {
  let code = '';
  for (let i = 0; i < CODE_LENGTH; i++) code += ALPHABET[crypto.randomInt(ALPHABET.length)];
  return code;
}

function createCode(deviceId) {
  let code = newCode();
  while (pairingCodes.has(code)) code = newCode();
  pairingCodes.set(code, { deviceId, expiresAt: Date.now() + CODE_TTL_MS });
  return { code, expiresAt: Date.now() + CODE_TTL_MS };
}

// One code, one use: claiming it immediately retires it.
function claimCode(code) {
  const entry = pairingCodes.get(String(code || '').toUpperCase());
  if (!entry || entry.expiresAt < Date.now()) return null;
  pairingCodes.delete(String(code).toUpperCase());
  return entry.deviceId;
}

function registerDevice(deviceId, socketId) {
  devices.set(deviceId, socketId);
}

function socketForDevice(deviceId) {
  return devices.get(deviceId) || null;
}

function isOnline(deviceId) {
  return devices.has(deviceId);
}

// A device may reconnect with a new socket id; only react if this was its current one.
function removeDeviceSocket(socketId) {
  for (const [deviceId, sid] of devices) {
    if (sid === socketId) {
      devices.delete(deviceId);
      return deviceId;
    }
  }
  return null;
}

function setPendingRequest(deviceId, viewerSocketId) {
  pendingRequests.set(deviceId, viewerSocketId);
}

function takePendingRequest(deviceId) {
  const viewerSocketId = pendingRequests.get(deviceId) || null;
  pendingRequests.delete(deviceId);
  return viewerSocketId;
}

function deviceForPendingViewer(socketId) {
  for (const [deviceId, viewerSocketId] of pendingRequests) {
    if (viewerSocketId === socketId) return deviceId;
  }
  return null;
}

function startSession(deviceId, viewerSocketId) {
  activeSessions.set(deviceId, viewerSocketId);
  activeSessions.set(viewerSocketId, deviceId);
}

// Looks up the active session by either side's id (device id or viewer socket id).
function peerInSession(id) {
  return activeSessions.get(id) || null;
}

function endSession(id) {
  const peer = activeSessions.get(id);
  if (peer === undefined) return [];
  activeSessions.delete(id);
  activeSessions.delete(peer);
  return [id, peer];
}

function removeExpiredCodes() {
  const now = Date.now();
  for (const [code, entry] of pairingCodes) {
    if (entry.expiresAt < now) pairingCodes.delete(code);
  }
}

// --- Device info (model, OS, IP, ISP/location, timestamps) -----------------

function setDeviceInfo(deviceId, info) {
  deviceInfo.set(deviceId, info);
}

function getDeviceInfo(deviceId) {
  return deviceInfo.get(deviceId) || null;
}

function touchLastSeen(deviceId) {
  const info = deviceInfo.get(deviceId);
  if (info) info.lastSeenAt = Date.now();
}

module.exports = {
  createCode, claimCode, registerDevice, socketForDevice, isOnline, removeDeviceSocket,
  setPendingRequest, takePendingRequest, deviceForPendingViewer,
  startSession, peerInSession, endSession, removeExpiredCodes,
  setDeviceInfo, getDeviceInfo, touchLastSeen,
};
