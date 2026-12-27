// No Luck Yet — alerts to the site owner's Telegram.
//
// Two settings on Cloudflare (as encrypted secrets): TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID.
// Without them nothing is sent and nothing fails.
//
// What an alert may contain: a sweeper's chosen name, piece and block numbers, times, a
// transaction id, links. What it must never contain: the key, or the signed payout. Either one,
// seen before the payout is mined, would let someone race the finder for the prize.

const TELEGRAM = 'https://api.telegram.org';

export function alertsOn(env) {
  return /^\d+:[\w-]{20,}$/.test(env.TELEGRAM_BOT_TOKEN || '') && /^-?\d{1,20}$/.test(env.TELEGRAM_CHAT_ID || '');
}

// Plain text only (no Markdown or HTML parsing), so nothing a sweeper types in their name can
// change how the message reads or where its links go.
export async function sendAlert(env, text) {
  if (!alertsOn(env)) return { sent: false, reason: 'not set up' };
  if (/\b[0-9a-f]{64}\b/i.test(text) && !/transaction|txid/i.test(text)) return { sent: false, reason: 'refused: looks like a key' };
  const base = (env.DEV === '1' && env.TELEGRAM_API_URL) || TELEGRAM;
  try {
    const r = await fetch(base + '/bot' + env.TELEGRAM_BOT_TOKEN + '/sendMessage', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_id: env.TELEGRAM_CHAT_ID, text: String(text).slice(0, 3500), disable_web_page_preview: true })
    });
    return { sent: r.ok, status: r.status };
  } catch (e) {
    return { sent: false, reason: 'could not reach Telegram' };
  }
}

// Run an alert after the answer has gone back, so a slow Telegram never holds anyone up.
export function alertLater(env, ctx, text) {
  const p = sendAlert(env, text).catch(() => {});
  if (ctx && ctx.waitUntil) ctx.waitUntil(p); else return p;
}

export const PUZZLE_ADDRESS = '1PWo3JeB9jrGwfHDNpdGK54CRas7fsVzXU';
export const utc = ms => new Date(ms).toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
