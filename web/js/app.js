const socket = io();
const $ = (id) => document.getElementById(id);
let ice = {};
let pc = null;
let waitingCandidates = [];

function setState(message, busy) {
  $('status').textContent = message;
  $('joinForm').hidden = busy;
  $('stopBtn').hidden = !busy;
}

function closeVideo() {
  if (pc) pc.close();
  pc = null;
  waitingCandidates = [];
  $('video').srcObject = null;
  $('video').hidden = true;
  $('fullBtn').hidden = true;
  $('screenText').hidden = false;
  $('screenText').textContent = 'No screen yet';
}

function createPeer() {
  const peer = new RTCPeerConnection(ice);
  peer.onicecandidate = ({ candidate }) => {
    if (candidate) socket.emit('rtc:signal', { candidate });
  };
  peer.ontrack = ({ streams }) => {
    $('video').srcObject = streams[0];
    $('video').hidden = false;
    $('fullBtn').hidden = false;
    $('screenText').hidden = true;
  };
  peer.onconnectionstatechange = () => {
    if (peer.connectionState === 'connected') setState('Live.', true);
    if (peer.connectionState === 'failed') {
      $('status').textContent = 'Video connection failed. Press Stop and try again.';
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
  } catch (error) {
    console.error(error);
  }
});

socket.on('connect', () => {
  $('connectBtn').disabled = false;
  setState('Ready. Enter the code from the phone.', false);
});

socket.on('disconnect', () => {
  $('connectBtn').disabled = true;
  closeVideo();
  setState('Server disconnected.', false);
});

$('joinForm').addEventListener('submit', (event) => {
  event.preventDefault();
  const code = $('code').value.trim();
  setState('Sending request...', true);
  socket.emit('viewer:join', { code, password: $('password').value }, (res) => {
    if (res.error) return setState(res.error, false);
    // The phone may already have answered; do not overwrite that.
    if ($('status').textContent === 'Sending request...') {
      setState('Waiting for the phone owner to accept...', true);
    }
  });
});

$('stopBtn').addEventListener('click', () => socket.emit('session:stop'));
$('fullBtn').addEventListener('click', () => $('video').requestFullscreen());

socket.on('session:started', ({ iceServers }) => {
  ice = { iceServers };
  setState('Connected. Starting video...', true);
  $('screenText').textContent = 'Waiting for video...';
});

socket.on('session:ended', ({ reason }) => {
  $('code').value = '';
  closeVideo();
  setState(reason, false);
});
