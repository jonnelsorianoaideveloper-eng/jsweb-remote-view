const socket = io();
const $ = (id) => document.getElementById(id);
const STORE_KEY = 'jsweb_devices'; // [{ id, name }]
let ice = {};
let pc = null;
let waitingCandidates = [];
let currentDeviceId = null;

function loadDevices() {
  try { return JSON.parse(localStorage.getItem(STORE_KEY)) || []; }
  catch { return []; }
}
function saveDevices(list) {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(list)); } catch { /* storage may be unavailable */ }
}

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
  document.body.classList.add('is-viewing');
  $('phonesCard').hidden = true;
  $('addCard').hidden = true;
  $('addButton').hidden = false;
  $('viewCard').hidden = false;
  $('screenText').hidden = false;
  $('screenText').textContent = 'Waiting for the phone owner to accept...';
  $('liveBadge').hidden = true;
  socket.emit('viewer:request', { deviceId }, (res) => {
    if (res.error) {
      $('screenText').textContent = res.error;
      setTimeout(() => closeView(), 1500);
    }
  });
}
function closeView() {
  if (pc) pc.close();
  pc = null;
  waitingCandidates = [];
  currentDeviceId = null;
  $('video').srcObject = null;
  $('video').hidden = true;
  $('fullBtn').hidden = true;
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

function createPeer() {
  const peer = new RTCPeerConnection(ice);
  peer.onicecandidate = ({ candidate }) => { if (candidate) socket.emit('rtc:signal', { candidate }); };
  peer.ontrack = ({ streams }) => {
    $('video').srcObject = streams[0];
    $('video').hidden = false;
    $('fullBtn').hidden = false;
    $('liveBadge').hidden = false;
    $('screenText').hidden = true;
  };
  peer.onconnectionstatechange = () => {
    if (peer.connectionState === 'failed') {
      $('screenText').hidden = false;
      $('screenText').textContent = 'Video connection failed. Press Stop and try again.';
      $('liveBadge').hidden = true;
    }
  };
  return peer;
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
