// Looks up roughly where an IP address connects from, and which ISP it
// belongs to. Uses a free, keyless service (ip-api.com) and caches results
// for an hour so repeat connections from the same network don't re-query it.

const CACHE_TTL_MS = 60 * 60 * 1000;
const cache = new Map(); // ip -> { data, expiresAt }

const EMPTY = { isp: '', city: '', region: '', country: '' };

function isPrivate(ip) {
  if (!ip) return true;
  const clean = ip.replace('::ffff:', '');
  return (
    clean === '127.0.0.1' ||
    clean === '::1' ||
    clean.startsWith('10.') ||
    clean.startsWith('192.168.') ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(clean)
  );
}

async function lookup(ip) {
  if (isPrivate(ip)) return { ...EMPTY, isp: 'Local network' };

  const cached = cache.get(ip);
  if (cached && cached.expiresAt > Date.now()) return cached.data;

  try {
    const res = await fetch(
      `http://ip-api.com/json/${encodeURIComponent(ip)}?fields=status,country,regionName,city,isp,query`
    );
    const json = await res.json();
    if (json.status !== 'success') throw new Error('lookup failed');
    const data = {
      isp: json.isp || '',
      city: json.city || '',
      region: json.regionName || '',
      country: json.country || '',
    };
    cache.set(ip, { data, expiresAt: Date.now() + CACHE_TTL_MS });
    return data;
  } catch {
    return EMPTY;
  }
}

module.exports = { lookup };
