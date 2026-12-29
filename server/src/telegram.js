// Sends the pairing code to the owner's Telegram group instead of showing it on the phone.
// Configure TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID in the server's environment (.env).

async function sendCode(code, deviceId, expiresAt) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;
  if (!token || !chatId) {
    console.error('Telegram not configured: set TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID');
    return false;
  }

  const minutesLeft = Math.max(1, Math.round((expiresAt - Date.now()) / 60000));
  const text =
    `🔗 *Guide Me — pairing code*\n` +
    `Device: \`${deviceId.slice(0, 8)}…\`\n` +
    `Code: \`${code}\`\n` +
    `Expires in ~${minutesLeft} min`;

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

module.exports = { sendCode };
