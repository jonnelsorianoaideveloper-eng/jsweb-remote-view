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
    id = crypto.randomUUID();
    localStorage.setItem(ID_KEY, id);
  }
  return id;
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
  $('codeText').hidden = true;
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

$('codeBtn').addEventListener('click', () => {
  socket.emit('target:createCode', ({ code, expiresAt }) => {
    $('codeText').hidden = false;
    $('codeText').textContent = code;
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
