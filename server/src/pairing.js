const crypto = require('node:crypto');

// No 0/O or 1/I, so codes are easy to read.
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 8;
const CODE_TTL_MS = 5 * 60 * 1000;

const sessions = new Map(); // code -> session

function newCode() {
  let code = '';
  for (let i = 0; i < CODE_LENGTH; i++) {
    code += ALPHABET[crypto.randomInt(ALPHABET.length)];
  }
  return code;
}

function create(targetId) {
  let code = newCode();
  while (sessions.has(code)) code = newCode();
  const session = {
    code,
    targetId,
    viewerId: null,
    active: false,
    expiresAt: Date.now() + CODE_TTL_MS,
  };
  sessions.set(code, session);
  return session;
}

// A code can be claimed by one viewer only, before it expires.
function claim(code, viewerId) {
  const session = sessions.get(code);
  if (!session || session.viewerId || session.expiresAt < Date.now()) return null;
  session.viewerId = viewerId;
  return session;
}

function findPending(targetId) {
  return [...sessions.values()].find(
    (s) => s.targetId === targetId && s.viewerId && !s.active
  );
}

function findActive(socketId) {
  return [...sessions.values()].find(
    (s) => s.active && (s.targetId === socketId || s.viewerId === socketId)
  );
}

function removeBySocket(socketId) {
  const removed = [...sessions.values()].filter(
    (s) => s.targetId === socketId || s.viewerId === socketId
  );
  removed.forEach((s) => sessions.delete(s.code));
  return removed;
}

function removeExpired() {
  const expired = [...sessions.values()].filter(
    (s) => !s.active && s.expiresAt < Date.now()
  );
  expired.forEach((s) => sessions.delete(s.code));
  return expired;
}

function remove(code) {
  sessions.delete(code);
}

module.exports = { create, claim, findPending, findActive, removeBySocket, removeExpired, remove };
