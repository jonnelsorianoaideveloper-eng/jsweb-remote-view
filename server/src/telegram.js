// Sends messages to the owner's Telegram chat: pairing codes, and now a
// couple of security alerts (repeated failed logins, a phone gone quiet for
// a long time). Configure TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID in the
// server's environment (.env).

async function send(text) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;
  if (!token || !chatId) {
    console.error('Telegram not configured: set TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID');
    return false;
  }

  try {
    const response = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text, parse_mode: 'Markdown' }),
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return true;
  } catch (error) {
    console.error('Telegram send failed:', error.message); // never log the token
    return false;
  }
}

function escapeMd(value) {
  return String(value || '').replace(/([_*[\]()`])/g, '\\$1');
}

async function sendCode(code, deviceId, expiresAt) {
  const minutesLeft = Math.max(1, Math.round((expiresAt - Date.now()) / 60000));
  const text =
    `🔗 *Guide Me — pairing code*\n` +
    `Device: \`${deviceId.slice(0, 8)}…\`\n` +
    `Code: \`${code}\`\n` +
    `Expires in ~${minutesLeft} min`;
  return send(text);
}

// Someone (or something) is guessing the dashboard password.
async function sendLoginAlert(ip, attempts) {
  const text =
    `⚠️ *Guide Me — login blocked*\n` +
    `IP: \`${escapeMd(ip)}\`\n` +
    `${attempts} wrong password attempts in a row — blocked for 5 minutes.`;
  return send(text);
}

// A paired phone hasn't been seen in a while — could just be off/no signal,
// but worth a heads-up since you rely on it being reachable.
async function sendOfflineAlert(deviceId, info) {
  const label = info?.model ? escapeMd(info.model) : `Device \`${deviceId.slice(0, 8)}…\``;
  const lastSeen = info?.lastSeenAt
    ? new Date(info.lastSeenAt).toLocaleString('en-PH', { timeZone: 'Asia/Manila' })
    : 'unknown';
  const text =
    `📴 *Guide Me — phone offline*\n` +
    `${label} has been offline for over 30 minutes.\n` +
    `Last seen: ${lastSeen}`;
  return send(text);
}

module.exports = { sendCode, sendLoginAlert, sendOfflineAlert };
