// Used by "Set up Telegram alerts.command". Gets the bot token from the environment (never from
// the command line, so it does not show in the list of running programs), checks it, finds your
// chat with the bot, sends a test message and saves both privately.
import fs from 'fs'; import path from 'path'; import os from 'os';

const token = (process.env.NLY_TOKEN || '').trim();
const out = path.join(os.homedir(), 'Library', 'Application Support', 'NoLuckYet');
const api = (m, body) => fetch('https://api.telegram.org/bot' + token + '/' + m, body
  ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}).then(r => r.json());
const wait = ms => new Promise(r => setTimeout(r, ms));

if (!/^\d+:[\w-]{20,}$/.test(token)) { console.log('\n  That does not look like a bot token. It looks like 123456789:ABCdef... — copy it again from BotFather.'); process.exit(2); }
const me = await api('getMe').catch(() => null);
if (!me || !me.ok) { console.log('\n  Telegram did not accept that token. Copy it again from BotFather.'); process.exit(2); }
console.log('\n  Token works: your bot is @' + me.result.username + '.');

let chat = null;
for (let i = 0; i < 60 && !chat; i++) {
  const u = await api('getUpdates').catch(() => null);
  const msgs = (u && u.ok ? u.result : []).map(x => x.message).filter(m => m && m.chat && m.chat.type === 'private');
  if (msgs.length) chat = String(msgs[msgs.length - 1].chat.id);
  else { if (i === 0) console.log('  Now open Telegram, find @' + me.result.username + ', and send it any message (like "hi"). Waiting...'); await wait(5000); }
}
if (!chat) { console.log('\n  I did not see a message to the bot within 5 minutes. Send it "hi" and run this again.'); process.exit(3); }

const t = await api('sendMessage', { chat_id: chat, text: 'No Luck Yet: test alert. If you can read this, find alerts will reach you here.' });
if (!t.ok) { console.log('\n  Found your chat but could not send to it: ' + (t.description || 'unknown error')); process.exit(3); }

fs.mkdirSync(out, { recursive: true, mode: 0o700 });
const f = path.join(out, 'telegram.json');
fs.writeFileSync(f, JSON.stringify({ token, chat }), { mode: 0o600 });
fs.chmodSync(f, 0o600);
console.log('  Test message sent. Check Telegram.');
console.log('CHAT=' + chat);
