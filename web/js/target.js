const socket = io();
const $ = (id) => document.getElementById(id);
const ICE = { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] };
let countdown;
let pc = null;
let stream = null;
let attempt = 0; // changes every time a session is reset

function stopCapture() {
  attempt += 1;
  if (pc) pc.close();
  pc = null;
  if (stream) stream.getTracks().forEach((track) => track.stop());
  stream = null;
}

function reset(message) {
  stopCapture();
  $('acceptBtn').disabled = false;
  clearInterval(countdown);
  $('status').textContent = message;
  $('codeText').textContent = '--------';
  $('timer').textContent = '';
  $('request').hidden = true;
  $('stopBtn').hidden = true;
  $('newBtn').hidden = false;
}

socket.on('connect', () => {
  $('newBtn').disabled = false;
  reset('Ready.');
});

socket.on('disconnect', () => {
  reset('Server disconnected.');
  $('newBtn').disabled = true;
});

$('newBtn').addEventListener('click', () => {
  socket.emit('target:create', ({ code, expiresAt }) => {
    reset('Give this code to the viewer.');
    $('codeText').textContent = code;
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
  $('newBtn').hidden = true;
});

const respond = (accept) => socket.emit('target:respond', { accept });

// Accept first opens the browser's own screen picker. No pick, no sharing.
$('acceptBtn').addEventListener('click', async () => {
  const myAttempt = attempt;
  $('acceptBtn').disabled = true;
  let picked;
  try {
    picked = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
  } catch {
    $('acceptBtn').disabled = false;
    $('status').textContent = 'Screen sharing was not allowed. Accept again or Reject.';
    return;
  }
  // The request may have ended while the picker was open.
  if (myAttempt !== attempt) return picked.getTracks().forEach((t) => t.stop());
  stream = picked;
  stream.getVideoTracks()[0].onended = () => socket.emit('session:stop');
  respond(true);
});
$('rejectBtn').addEventListener('click', () => respond(false));
$('stopBtn').addEventListener('click', () => socket.emit('session:stop'));

socket.on('session:started', async () => {
  clearInterval(countdown);
  $('status').textContent = 'A viewer is connected.';
  $('codeText').textContent = 'SHARING';
  $('timer').textContent = '';
  $('request').hidden = true;
  $('stopBtn').hidden = false;

  const peer = new RTCPeerConnection(ICE);
  pc = peer;
  peer.onicecandidate = ({ candidate }) => {
    if (candidate) socket.emit('rtc:signal', { candidate });
  };
  stream.getTracks().forEach((track) => peer.addTrack(track, stream));
  await peer.setLocalDescription(await peer.createOffer());
  socket.emit('rtc:signal', { description: peer.localDescription });
});

socket.on('rtc:signal', async ({ description, candidate }) => {
  if (!pc) return;
  try {
    if (description) await pc.setRemoteDescription(description);
    else if (candidate) await pc.addIceCandidate(candidate);
  } catch (error) {
    console.error(error);
  }
});

socket.on('session:ended', ({ reason }) => reset(reason));
