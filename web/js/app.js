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
function renderList() {
  const list = loadDevices();
  const ul = $('deviceList');
  ul.innerHTML = '';
  if (list.length === 0) {
    $('dashStatus').textContent = 'No phones added yet.';
  } else {
    $('dashStatus').textContent = '';
  }
  for (const device of list) {
    const li = document.createElement('li');
    li.className = 'device';
    li.innerHTML = `
      <span class="dot ${device.online ? 'on' : 'off'}"></span>
      <span class="name">${escapeHtml(device.name)}</span>
      <span class="state">${device.online ? 'Active' : 'Offline'}</span>
      <button class="view" ${device.online ? '' : 'disabled'}>View</button>
      <button class="remove danger">Remove</button>
    `;
    li.querySelector('.view').addEventListener('click', () => requestView(device.id));
    li.querySelector('.remove').addEventListener('click', () => {
      saveDevices(loadDevices().filter((d) => d.id !== device.id));
      renderList();
    });
    ul.appendChild(li);
  }
}
function escapeHtml(text) {
  return text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function refreshStatuses() {
  const list = loadDevices();
  if (list.length === 0) return renderList();
  socket.emit('viewer:list', { deviceIds: list.map((d) => d.id) }, (res) => {
    const updated = list.map((d) => ({ ...d, online: !!res?.statuses?.[d.id] }));
    saveDevices(updated);
    renderList();
  });
}

socket.on('device:status', ({ deviceId, online }) => {
  const list = loadDevices();
  if (!list.some((d) => d.id === deviceId)) return; // not one of mine
  saveDevices(list.map((d) => (d.id === deviceId ? { ...d, online } : d)));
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
  $('viewCard').hidden = false;
  $('screenText').hidden = false;
  $('screenText').textContent = 'Waiting for the phone owner to accept...';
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
  $('viewCard').hidden = true;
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
    $('screenText').hidden = true;
  };
  peer.onconnectionstatechange = () => {
    if (peer.connectionState === 'failed') $('screenText').hidden = false, $('screenText').textContent = 'Video connection failed. Press Stop and try again.';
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
  setTimeout(() => closeView(), 1200);
});
