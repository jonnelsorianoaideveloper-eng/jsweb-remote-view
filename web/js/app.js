const socket = io();
const $ = (id) => document.getElementById(id);
const STORE_KEY = 'jsweb_devices'; // [{ id, name }]
let ice = {};
let pc = null;
let waitingCandidates = [];
let currentDeviceId = null;
let viewingStartedAt = null;
let statsInterval = null;
let wakeLock = null;
let reconnectAttempts = 0;
const MAX_RECONNECT = 3;

function loadDevices() {
  try { return JSON.parse(localStorage.getItem(STORE_KEY)) || []; }
  catch { return []; }
}
function saveDevices(list) {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(list)); } catch { /* storage may be unavailable */ }
}

// ---------- PWA install (offline shell + home-screen icon) ----------
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js').catch(() => { /* fine without it */ });
  });
}

// ---------- Theme switcher ----------
const THEMES = ['cyan', 'matrix', 'amber'];
const THEME_KEY = 'jsweb_theme';
function applyTheme(theme) {
  if (theme === 'cyan') document.documentElement.removeAttribute('data-theme');
  else document.documentElement.setAttribute('data-theme', theme);
  try { localStorage.setItem(THEME_KEY, theme); } catch { /* storage may be unavailable */ }
}
$('themeButton').addEventListener('click', () => {
  const current = document.documentElement.getAttribute('data-theme') || 'cyan';
  const next = THEMES[(THEMES.indexOf(current) + 1) % THEMES.length];
  applyTheme(next);
});

// ---------- Keep the screen awake while actively viewing ----------
async function acquireWakeLock() {
  try {
    if ('wakeLock' in navigator) wakeLock = await navigator.wakeLock.request('screen');
  } catch { /* not supported, or the browser refused it — fine either way */ }
}
function releaseWakeLock() {
  if (wakeLock) { wakeLock.release().catch(() => {}); wakeLock = null; }
}
// A wake lock is auto-released when the tab is hidden, so re-acquire it if
// the person comes back to the tab while still viewing.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && currentDeviceId) acquireWakeLock();
});

// ---------- Login ----------
socket.on('connect', () => {
  $('loginButton').disabled = false;
  $('loginStatus').textContent = 'Ready.';
});
socket.on('disconnect', () => {
  $('loginButton').disabled = true;
  $('loginStatus').textContent = 'Server disconnected.';
  $('dashboardView').hidden = true;
  $('loginView').hidden = false;
});

$('loginForm').addEventListener('submit', (event) => {
  event.preventDefault();
  $('loginStatus').textContent = 'Checking...';
  socket.emit('viewer:login', { password: $('password').value }, (res) => {
    if (res.error) return ($('loginStatus').textContent = res.error);
    $('password').value = '';
    $('loginView').hidden = true;
    $('dashboardView').hidden = false;
    refreshStatuses();
    renderHistory();
  });
});

// ---------- Device list ----------
const PHONE_ICON = '<svg class="phone" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="7" y="2" width="10" height="20" rx="2"/><path d="M11 18h2"/></svg>';
const EYE_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7-11-7-11-7z"/><circle cx="12" cy="12" r="3"/></svg>';
const TRASH_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2m3 0-1 14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2L4 6"/></svg>';
const RENAME_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>';

// Short beep through the Web Audio API (no sound file needed) played when a
// phone comes online while the dashboard is open.
let audioCtx = null;
function beep() {
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = 'sine';
    osc.frequency.value = 880;
    gain.gain.setValueAtTime(0.0001, audioCtx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.18, audioCtx.currentTime + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, audioCtx.currentTime + 0.35);
    osc.connect(gain).connect(audioCtx.destination);
    osc.start();
    osc.stop(audioCtx.currentTime + 0.35);
    osc.frequency.setValueAtTime(1180, audioCtx.currentTime + 0.12);
  } catch { /* audio unavailable in this browser */ }
}

let searchQuery = '';

// One readable line of whatever we know about a device: model, OS, rough
// location/ISP (from its IP), and when it connected or was last seen.
function metaLine(device) {
  const info = device.info;
  if (!info) return device.online ? 'Gathering device info...' : '';
  const parts = [];
  if (info.model) parts.push(info.model);
  if (info.osVersion) parts.push(`Android ${info.osVersion}`);
  const loc = [info.city, info.region, info.country].filter(Boolean).join(', ');
  if (loc) parts.push(loc);
  if (info.isp) parts.push(info.isp);
  if (info.ip) parts.push(info.ip);
  const ts = device.online ? info.connectedAt : info.lastSeenAt;
  if (ts) parts.push((device.online ? 'since ' : 'last seen ') + new Date(ts).toLocaleString());
  return parts.join(' \u2022 ');
}

function renderList() {
  const list = loadDevices();
  const ul = $('deviceList');
  ul.innerHTML = '';

  // Stats bar: total phones + how many are online right now.
  const onlineCount = list.filter((d) => d.online).length;
  $('deviceStats').textContent = list.length
    ? `${list.length} phone${list.length === 1 ? '' : 's'} \u2022 ${onlineCount} online`
    : '';

  // Search box only makes sense once there's something to search.
  $('searchField').hidden = list.length === 0;

  const filtered = searchQuery
    ? list.filter((d) => d.name.toLowerCase().includes(searchQuery))
    : list;

  if (list.length === 0) {
    $('dashStatus').textContent = 'No phones added yet.';
  } else if (filtered.length === 0) {
    $('dashStatus').textContent = 'No phones match your search.';
  } else {
    $('dashStatus').textContent = '';
  }

  for (const device of filtered) {
    const li = document.createElement('li');
    li.className = 'device';
    const meta = metaLine(device);
    li.innerHTML = `
      <div class="device-row">
        ${PHONE_ICON}
        <span class="dot ${device.online ? 'on' : 'off'}"></span>
        <span class="name">${escapeHtml(device.name)}</span>
        <span class="state">${device.online ? 'Active' : 'Offline'}</span>
        <button class="rename" title="Rename">${RENAME_ICON}</button>
        <button class="view" title="View" ${device.online ? '' : 'disabled'}>${EYE_ICON}</button>
        <button class="remove danger" title="Remove">${TRASH_ICON}</button>
      </div>
      ${meta ? `<div class="device-meta">${escapeHtml(meta)}</div>` : ''}
    `;
    li.querySelector('.view').addEventListener('click', () => requestView(device.id));
    li.querySelector('.rename').addEventListener('click', () => {
      const next = prompt('Bagong pangalan para sa phone na ito:', device.name);
      if (next === null) return;
      const trimmed = next.trim().slice(0, 30);
      if (!trimmed) return;
      saveDevices(loadDevices().map((d) => (d.id === device.id ? { ...d, name: trimmed } : d)));
      renderList();
    });
    li.querySelector('.remove').addEventListener('click', () => {
      saveDevices(loadDevices().filter((d) => d.id !== device.id));
      renderList();
    });
    ul.appendChild(li);
  }
}

$('searchInput').addEventListener('input', () => {
  searchQuery = $('searchInput').value.trim().toLowerCase();
  renderList();
});
function escapeHtml(text) {
  return text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// ---------- Session history (local only — a log of when you actually watched) ----------
const HISTORY_KEY = 'jsweb_history';
const HISTORY_MAX = 20;
function loadHistory() {
  try { return JSON.parse(localStorage.getItem(HISTORY_KEY)) || []; } catch { return []; }
}
function saveHistory(list) {
  try { localStorage.setItem(HISTORY_KEY, JSON.stringify(list.slice(0, HISTORY_MAX))); } catch { /* storage may be unavailable */ }
}
function logSession(deviceId, startedAt) {
  const device = loadDevices().find((d) => d.id === deviceId);
  const list = loadHistory();
  list.unshift({ name: device ? device.name : 'Unknown phone', startedAt, endedAt: Date.now() });
  saveHistory(list);
  renderHistory();
}
function renderHistory() {
  const list = loadHistory();
  $('historyCard').hidden = list.length === 0;
  $('historyList').innerHTML = list.map((item) => {
    const seconds = Math.max(1, Math.round((item.endedAt - item.startedAt) / 1000));
    const duration = seconds >= 60 ? `${Math.floor(seconds / 60)}m ${seconds % 60}s` : `${seconds}s`;
    return `<li><span class="h-name">${escapeHtml(item.name)}</span><span class="h-when">${new Date(item.startedAt).toLocaleString()} \u2022 ${duration}</span></li>`;
  }).join('');
}

function refreshStatuses() {
  const list = loadDevices();
  if (list.length === 0) return renderList();
  socket.emit('viewer:list', { deviceIds: list.map((d) => d.id) }, (res) => {
    const updated = list.map((d) => ({
      ...d,
      online: !!res?.statuses?.[d.id],
      info: res?.info?.[d.id] || d.info || null,
    }));
    saveDevices(updated);
    renderList();
  });
}

socket.on('device:status', ({ deviceId, online, info }) => {
  const list = loadDevices();
  const existing = list.find((d) => d.id === deviceId);
  if (!existing) return; // not one of mine
  if (online && !existing.online) beep();
  saveDevices(list.map((d) => (d.id === deviceId ? { ...d, online, info: info || d.info } : d)));
  renderList();
});

// ---------- Add a phone ----------
$('addButton').addEventListener('click', () => {
  $('addCard').hidden = false;
  $('addButton').hidden = true;
});
$('cancelAdd').addEventListener('click', () => {
  $('addForm').reset();
  $('addCard').hidden = true;
  $('addButton').hidden = false;
});
$('addForm').addEventListener('submit', (event) => {
  event.preventDefault();
  const code = $('addCode').value.trim();
  const name = $('addName').value.trim();
  socket.emit('viewer:pair', { code }, (res) => {
    if (res.error) return alert(res.error);
    const list = loadDevices();
    list.push({ id: res.deviceId, name, online: res.online });
    saveDevices(list);
    $('addForm').reset();
    $('addCard').hidden = true;
    $('addButton').hidden = false;
    renderList();
  });
});

// ---------- Viewing ----------
function requestView(deviceId) {
  currentDeviceId = deviceId;
  reconnectAttempts = 0;
  document.body.classList.add('is-viewing');
  $('phonesCard').hidden = true;
  $('addCard').hidden = true;
  $('addButton').hidden = false;
  $('viewCard').hidden = false;
  $('screenText').hidden = false;
  $('screenText').textContent = 'Waiting for the phone owner to accept...';
  $('liveBadge').hidden = true;
  acquireWakeLock();
  socket.emit('viewer:request', { deviceId }, (res) => {
    if (res.error) {
      $('screenText').textContent = res.error;
      setTimeout(() => closeView(), 1500);
    }
  });
}
function closeView() {
  if (viewingStartedAt && currentDeviceId) logSession(currentDeviceId, viewingStartedAt);
  viewingStartedAt = null;
  reconnectAttempts = 0;
  stopStatsLoop();
  releaseWakeLock();
  if (pc) pc.close();
  pc = null;
  waitingCandidates = [];
  currentDeviceId = null;
  $('video').srcObject = null;
  $('video').hidden = true;
  $('fullBtn').hidden = true;
  $('pipBtn').hidden = true;
  $('liveBadge').hidden = true;
  $('viewCard').hidden = true;
  document.body.classList.remove('is-viewing');
  $('phonesCard').hidden = false;
}
$('backBtn').addEventListener('click', () => {
  socket.emit('session:stop');
  closeView();
});
$('fullBtn').addEventListener('click', () => $('video').requestFullscreen());
$('pipBtn').addEventListener('click', async () => {
  try {
    if (document.pictureInPictureElement) await document.exitPictureInPicture();
    else await $('video').requestPictureInPicture();
  } catch { /* not supported, or blocked this time — no harm either way */ }
});

// Retries a dropped connection a few times before giving up and asking the
// person to press Stop and try again themselves.
function attemptReconnect() {
  const deviceId = currentDeviceId;
  if (!deviceId || reconnectAttempts >= MAX_RECONNECT) {
    if (deviceId) {
      $('screenText').hidden = false;
      $('screenText').textContent = 'Video connection failed. Press Stop and try again.';
    }
    return;
  }
  reconnectAttempts += 1;
  stopStatsLoop();
  if (pc) pc.close();
  pc = null;
  waitingCandidates = [];
  $('video').hidden = true;
  $('liveBadge').hidden = true;
  $('pipBtn').hidden = true;
  $('screenText').hidden = false;
  $('screenText').textContent = `Connection lost. Reconnecting... (${reconnectAttempts}/${MAX_RECONNECT})`;
  setTimeout(() => {
    if (currentDeviceId !== deviceId) return; // the person already stopped viewing
    socket.emit('viewer:request', { deviceId }, (res) => {
      if (res.error) {
        $('screenText').textContent = res.error;
        attemptReconnect();
      }
    });
  }, 1500 * reconnectAttempts);
}

function createPeer() {
  const peer = new RTCPeerConnection(ice);
  peer.onicecandidate = ({ candidate }) => { if (candidate) socket.emit('rtc:signal', { candidate }); };
  peer.ontrack = ({ streams }) => {
    $('video').srcObject = streams[0];
    $('video').hidden = false;
    $('fullBtn').hidden = false;
    $('pipBtn').hidden = !document.pictureInPictureEnabled;
    $('liveBadge').hidden = false;
    $('screenText').hidden = true;
    viewingStartedAt = viewingStartedAt || Date.now();
    reconnectAttempts = 0; // connected fine — reset the retry counter
    startStatsLoop();
  };
  peer.onconnectionstatechange = () => {
    if (peer.connectionState === 'failed') {
      attemptReconnect();
    }
  };
  return peer;
}

// ---------- Connection quality (latency/fps while actively viewing) ----------
function startStatsLoop() {
  stopStatsLoop();
  statsInterval = setInterval(async () => {
    if (!pc) return;
    try {
      const report = await pc.getStats();
      let rtt = null;
      let fps = null;
      report.forEach((entry) => {
        if (entry.type === 'candidate-pair' && entry.state === 'succeeded' && typeof entry.currentRoundTripTime === 'number') {
          rtt = entry.currentRoundTripTime * 1000;
        }
        if (entry.type === 'inbound-rtp' && entry.kind === 'video' && typeof entry.framesPerSecond === 'number') {
          fps = entry.framesPerSecond;
        }
      });
      updateQualityBadge(rtt, fps);
    } catch { /* stats not available this round */ }
  }, 2000);
}
function stopStatsLoop() {
  if (statsInterval) clearInterval(statsInterval);
  statsInterval = null;
  $('qualityBadge').hidden = true;
}
function updateQualityBadge(rtt, fps) {
  const badge = $('qualityBadge');
  if (rtt === null) { badge.hidden = true; return; }
  badge.hidden = false;
  badge.classList.remove('q-ok', 'q-bad');
  if (rtt >= 300) badge.classList.add('q-bad');
  else if (rtt >= 100) badge.classList.add('q-ok');
  const parts = [`${Math.round(rtt)}ms`];
  if (fps) parts.push(`${Math.round(fps)}fps`);
  $('qualityText').textContent = parts.join(' \u2022 ');
}

socket.on('rtc:signal', async ({ description, candidate }) => {
  try {
    if (description) {
      pc = createPeer();
      await pc.setRemoteDescription(description);
      await pc.setLocalDescription(await pc.createAnswer());
      socket.emit('rtc:signal', { description: pc.localDescription });
      for (const c of waitingCandidates) await pc.addIceCandidate(c);
      waitingCandidates = [];
    } else if (candidate) {
      if (pc?.remoteDescription) await pc.addIceCandidate(candidate);
      else waitingCandidates.push(candidate);
    }
  } catch (error) { console.error(error); }
});

socket.on('session:started', ({ iceServers }) => { ice = { iceServers }; });
socket.on('session:ended', ({ reason }) => {
  if (!currentDeviceId) return;
  $('screenText').hidden = false;
  $('screenText').textContent = reason;
  $('liveBadge').hidden = true;
  setTimeout(() => closeView(), 1200);
});
