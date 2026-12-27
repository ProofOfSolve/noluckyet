// Tests the wallet watcher with pretend explorers and a pretend Telegram.
import fs from 'fs'; import os from 'os'; import path from 'path';
import { checkOnce, dir } from './watch-wallet.mjs';
let fails = 0; const check = (ok, m) => { console.log(`   ${ok ? 'ok  ' : 'FAIL'} ${m}`); if (!ok) fails++; };

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'nly-watch-'));
const H = 3600e3;
const answer = (spent, pendingSpent = 0, balance = 712500000) => ({ chain_stats: { funded_txo_count: 40, funded_txo_sum: balance + spent * 1000, spent_txo_count: spent, spent_txo_sum: spent * 1000, tx_count: 40 + spent },
  mempool_stats: { funded_txo_count: 0, funded_txo_sum: 0, spent_txo_count: pendingSpent, spent_txo_sum: 0, tx_count: pendingSpent } });
let explorers = { mempool: answer(0), blockstream: answer(0) }, telegramUp = true; const sent = [];
const fetchFn = async (url, init) => {
  if (url.startsWith('https://api.telegram.org/')) { if (!telegramUp) return new Response('', { status: 502 }); sent.push(JSON.parse(init.body).text); return Response.json({ ok: true }); }
  const which = url.includes('mempool.space') ? 'mempool' : 'blockstream';
  const a = explorers[which]; return a ? Response.json(a) : new Response('', { status: 503 });
};
const run = now => checkOnce({ home, now, fetchFn });
let t = Date.parse('2026-12-27T00:00:00Z'), r;

console.log('1. before it is set up');
r = await run(t); check(r.did === 'not set up' && sent.length === 0, 'does nothing without the Telegram settings');
fs.mkdirSync(dir(home), { recursive: true });
fs.writeFileSync(path.join(dir(home), 'telegram.json'), JSON.stringify({ token: '1:x', chat: '5' }));

console.log('2. first run and quiet runs');
r = await run(t); check(r.did === 'started' && sent.length === 1 && /watcher is on/.test(sent[0]) && /7\.12500000 BTC/.test(sent[0]), 'says it has started, with the balance');
r = await run(t += 5 * 60e3); check(r.did === 'nothing moved' && sent.length === 1, 'nothing moved: silent');
explorers.mempool = answer(0, 0, 712600000);
r = await run(t += 5 * 60e3); check(r.did === 'nothing moved' && sent.length === 1, 'money coming in is ignored');

console.log('3. money leaves the wallet');
explorers.mempool = answer(0, 1);           // seen waiting in the mempool, by one explorer only
r = await run(t += 5 * 60e3);
check(r.did === 'alerted' && sent.length === 2 && /MONEY IS MOVING OUT/.test(sent[1]) && /mempool\.space/.test(sent[1]), 'alerts the moment one explorer sees a spend, and says which');
explorers = { mempool: answer(1), blockstream: answer(1) };
r = await run(t += 5 * 60e3); check(r.did === 'nothing moved' && sent.length === 2, 'the same spend, now mined, is not repeated');
telegramUp = false; explorers = { mempool: answer(2), blockstream: answer(2) };
r = await run(t += 5 * 60e3); check(/alert failed/.test(r.did), 'if Telegram fails, it says so');
telegramUp = true;
r = await run(t += 5 * 60e3); check(r.did === 'alerted' && sent.length === 3, '...and tries again next time');

console.log('4. when it cannot see');
explorers = { mempool: null, blockstream: answer(2) };
r = await run(t += 5 * 60e3); check(r.did === 'nothing moved', 'one explorer down: carries on with the other');
explorers = { mempool: null, blockstream: null };
r = await run(t += 3 * H); check(r.did === 'could not check' && sent.length === 3, '3 hours blind: no alarm yet');
r = await run(t += 4 * H); check(sent.length === 4 && /not been able to check/.test(sent[3]), 'over 6 hours blind: tells you');
r = await run(t += 1 * H); check(sent.length === 4, '...once a day, not every 5 minutes');

console.log('5. the weekly "still watching" note');
explorers = { mempool: answer(2), blockstream: answer(2) };
r = await run(t += 8 * 24 * H); check(sent.length === 5 && /still watching/.test(sent[4]), 'a short note after a quiet week');
r = await run(t += 5 * 60e3); check(sent.length === 5, 'and not again straight away');

check(!sent.some(s => /\b[0-9a-f]{64}\b/i.test(s)), 'no message ever carries a key-sized number');
fs.rmSync(home, { recursive: true });
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
