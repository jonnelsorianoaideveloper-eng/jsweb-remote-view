// STUN finds a direct route. TURN relays the video when there is none.
const STUN = [{ urls: 'stun:stun.l.google.com:19302' }];
let cache = { servers: STUN, expires: 0 };

async function getIceServers() {
  const url = process.env.TURN_API_URL;
  if (!url || cache.expires > Date.now()) return cache.servers;
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(5000) });
    const servers = await response.json();
    if (!response.ok || !Array.isArray(servers)) throw new Error(`HTTP ${response.status}`);
    cache = { servers, expires: Date.now() + 10 * 60 * 1000 };
    return servers;
  } catch (error) {
    console.error('TURN request failed:', error.name); // never log the URL, it holds the key
    return STUN;
  }
}

module.exports = getIceServers;
