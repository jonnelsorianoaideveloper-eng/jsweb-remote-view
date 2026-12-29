const socket = io();
const $ = (id) => document.getElementById(id);
const ID_KEY = 'jsweb_device_id';
let countdown;
let pc = null;
let stream = null;
let attempt = 0;

function deviceId() {
  let id = localStorage.getItem(ID_KEY);
  if (!id) {
    id = randomId();
    localStorage.setItem(ID_KEY, id);
  }
  return id;
}

// crypto.randomUUID() only works in a secure context (HTTPS or localhost).
// LAN testing over plain http:// needs a fallback that works everywhere.
function randomId() {
  if (crypto.randomUUID) {
    try { return crypto.randomUUID(); } catch { /* not a secure context, fall through */ }
  }
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function stopCapture() {
  attempt += 1;
  if (pc) pc.close();
  pc = null;
  if (stream) stream.getTracks().forEach((t) => t.stop());
  stream = null;
}

function reset(message) {
  stopCapture();
  $('status').textContent = message;
  $('timer').textContent = '';
  $('request').hidden = true;
  $('stopBtn').hidden = true;
  $('codeBtn').hidden = false;
}

socket.on('connect', () => {
  socket.emit('target:hello', { deviceId: deviceId() });
  reset('Ready. Waiting for a viewer.');
});
socket.on('disconnect', () => reset('Server disconnected.'));

// The pairing code is never shown here - it's sent straight to the owner's Telegram.
$('codeBtn').addEventListener('click', () => {
  $('codeBtn').disabled = true;
  socket.emit('target:createCode', ({ expiresAt, sent }) => {
    $('codeBtn').disabled = false;
    if (!sent) {
      alert("Couldn't send the code. Ask the owner to check the server's Telegram setup.");
      return;
    }
    alert('Code sent - check Telegram.');
    clearInterval(countdown);
    const tick = () => {
      const left = Math.max(0, Math.round((expiresAt - Date.now()) / 1000));
      $('timer').textContent = `Expires in ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
    };
    tick();
    countdown = setInterval(tick, 1000);
  });
});

socket.on('target:request', () => {
  $('status').textContent = 'Incoming request';
  $('request').hidden = false;
  $('codeBtn').hidden = true;
});

const respond = (accept) => socket.emit('target:respond', { accept });
$('acceptBtn').addEventListener('click', async () => {
  const myAttempt = attempt;
  let picked;
  try { picked = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false }); }
  catch { $('status').textContent = 'Screen sharing was not allowed.'; return; }
  if (myAttempt !== attempt) return picked.getTracks().forEach((t) => t.stop());
  stream = picked;
  stream.getVideoTracks()[0].onended = () => socket.emit('session:stop');
  respond(true);
});
$('rejectBtn').addEventListener('click', () => respond(false));
$('stopBtn').addEventListener('click', () => socket.emit('session:stop'));

socket.on('session:started', async ({ iceServers }) => {
  clearInterval(countdown);
  $('status').textContent = 'A viewer is connected.';
  $('request').hidden = true;
  $('stopBtn').hidden = false;

  const peer = new RTCPeerConnection({ iceServers });
  pc = peer;
  peer.onicecandidate = ({ candidate }) => { if (candidate) socket.emit('rtc:signal', { candidate }); };
  stream.getTracks().forEach((track) => peer.addTrack(track, stream));
  await peer.setLocalDescription(await peer.createOffer());
  socket.emit('rtc:signal', { description: peer.localDescription });
});

socket.on('rtc:signal', async ({ description, candidate }) => {
  if (!pc) return;
  try {
    if (description) await pc.setRemoteDescription(description);
    else if (candidate) await pc.addIceCandidate(candidate);
  } catch (error) { console.error(error); }
});

socket.on('session:ended', ({ reason }) => reset(reason));
