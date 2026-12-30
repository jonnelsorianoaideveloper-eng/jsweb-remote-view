// STUN finds a direct route. TURN relays the video when there is none.
const STUN = [{ urls: 'stun:stun.l.google.com:19302' }];
let cache = { servers: STUN, expires: 0 };

async function getIceServers() {
  const url = process.env.TURN_API_URL;
  if (!url || cache.expires > Date.now()) return cache.servers;
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(5000) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const servers = await response.json();
    if (!Array.isArray(servers)) throw new Error(`Unexpected response shape: ${typeof servers}`);
    cache = { servers, expires: Date.now() + 10 * 60 * 1000 };
    return servers;
  } catch (error) {
    // Diagnostic detail only — never the URL itself, which holds the key.
    // error.cause (when present) is the underlying network error, e.g.
    // "getaddrinfo ENOTFOUND ..." or a TLS failure; it does not include the
    // request URL or query string.
    console.error(
      'TURN request failed:',
      error.name,
      '-',
      error.message,
      error.cause ? `(cause: ${error.cause.message || error.cause})` : ''
    );
    return STUN;
  }
}

module.exports = getIceServers;
