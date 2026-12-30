// STUN finds a direct route. TURN relays the video when there is none.
const STUN = [{ urls: 'stun:stun.l.google.com:19302' }];

/** Reads the TURN server list from the TURN_ICE_SERVERS env var (a JSON
 * array, copied straight from the Metered dashboard's credential snippet).
 * Falls back to STUN-only if it's missing or malformed. */
function getIceServers() {
  const json = process.env.TURN_ICE_SERVERS;
  if (!json) return STUN;
  try {
    const servers = JSON.parse(json);
    if (!Array.isArray(servers) || servers.length === 0) {
      throw new Error('TURN_ICE_SERVERS is not a non-empty array');
    }
    return servers;
  } catch (error) {
    console.error('TURN_ICE_SERVERS is set but invalid:', error.message);
    return STUN;
  }
}

module.exports = getIceServers;
