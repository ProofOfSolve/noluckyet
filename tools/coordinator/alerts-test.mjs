// Tests the find alerts: the page's early report and the relay's payout alert. Runs the real
// coordinator against SQLite, with stand-ins for Telegram and MARA's Slipstream. Checks above all
// that no alert ever carries the key or the signed payout.
import { DatabaseSync } from 'node:sqlite';
import * as bitcoin from 'bitcoinjs-lib';
import * as ecc from '@bitcoinerlab/secp256k1';
import { randomBytes } from 'crypto';
import vm from 'vm'; import fs from 'fs'; import path from 'path';
bitcoin.initEccLib(ecc);
const ROOT = process.argv[2] || new URL('../../', import.meta.url).pathname;
const { handle } = await import(path.join(ROOT, 'coordinator/core.js'));

let fails = 0; const check = (ok, m) => { console.log(`   ${ok ? 'ok  ' : 'FAIL'} ${m}`); if (!ok) fails++; };

// ---- D1 on SQLite
const raw = new DatabaseSync(':memory:');
raw.exec(fs.readFileSync(path.join(ROOT, 'schema.sql'), 'utf8'));
const stmt = (sql, args = []) => ({ sql, args, bind: (...a) => stmt(sql, a),
  first: async () => raw.prepare(sql).get(...args) ?? null, all: async () => ({ results: raw.prepare(sql).all(...args) }),
  run: async () => ({ meta: { changes: raw.prepare(sql).run(...args).changes } }) });
const DB = { prepare: sql => stmt(sql), batch: async l => { const o = []; for (const s of l) o.push(/^\s*SELECT/i.test(s.sql) ? await s.all() : await s.run()); return o; } };

// ---- stand-ins for Telegram and Slipstream
const sent = []; let telegramUp = true, slipstream = 'ok';
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init = {}) => {
  url = String(url);
  if (url.startsWith('https://api.telegram.org/bot')) {
    if (!telegramUp) throw new Error('down');
    sent.push({ url, body: JSON.parse(init.body) });
    return Response.json({ ok: true });
  }
  if (url.startsWith('https://slipstream.mara.com/api/transactions')) {
    if (slipstream === 'unreachable') throw new Error('down');
    if (slipstream === 'refuses') return Response.json({ status: 'error' }, { status: 500 });
    return Response.json({ status: 'success' });
  }
  return new Response('not here', { status: 404 });
};

const TOKEN = '123456789:AAFakeTokenForTestsOnly_abcdefghij';
const envOff = { DB }, envOn = { DB, TELEGRAM_BOT_TOKEN: TOKEN, TELEGRAM_CHAT_ID: '987654321' };
async function call(env, route, body) {
  const pending = []; const ctx = { waitUntil: p => pending.push(p) };
  const r = await handle(new Request('https://noluckyet.com/api/' + route, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }), env, ctx);
  await Promise.all(pending);
  let j = null; try { j = await r.json(); } catch (e) {}
  return { status: r.status, ...(j || {}) };
}

// a sweeper with a piece lent to them, and a banned one
const P1 = 'a'.repeat(32), P2 = 'b'.repeat(32), P3 = 'c'.repeat(32);
raw.prepare("INSERT INTO players (id, name, created_at, last_seen, pieces) VALUES (?, ?, 0, 0, 3)").run(P1, '*bold* <b>x</b> [link](http://evil)');
raw.prepare("INSERT INTO players (id, name, created_at, last_seen, pieces) VALUES (?, 'someone else', 0, 0, 0)").run(P2);
raw.prepare("INSERT INTO players (id, name, created_at, last_seen, pieces, banned) VALUES (?, 'cheat', 0, 0, 0, 1)").run(P3);
raw.prepare("INSERT INTO pieces (id, stretch, status, player, issued_at, expires_at) VALUES (1163579396, 4545233, 'out', ?, 0, 0)").run(P1);
raw.prepare("INSERT INTO pieces (id, stretch, status, player, issued_at, expires_at) VALUES (1163579397, 4545233, 'out', ?, 0, 0)").run(P3);
const hex64 = /\b[0-9a-f]{64}\b/i;

console.log('1. a machine reports a find, before Telegram is set up');
let r = await call(envOff, 'found', { player: P1, piece: 1163579396 });
check(r.status === 200 && r.ok && sent.length === 0, 'accepted quietly; nothing sent, nothing broken');
raw.prepare("DELETE FROM meta").run();

console.log('2. with Telegram set up');
r = await call(envOn, 'found', { player: P1, piece: 1163579396 });
check(r.status === 200 && r.alerted && sent.length === 1, 'one alert sent');
const m = sent[0] && sent[0].body;
check(m && m.chat_id === '987654321' && !m.parse_mode, 'to the right chat, as plain text (a name cannot change how it reads)');
check(m && /FINDING the puzzle 71 key/.test(m.text) && /Piece 1,163,579,396, block 4,545,233/.test(m.text) && /Not verified yet/.test(m.text), 'says which piece and block, and that it is not verified');
check(m && m.text.includes('*bold* <b>x</b> [link](http://evil)'), 'the sweeper\'s name appears exactly as typed, as harmless text');
check(m && !hex64.test(m.text), 'no key-sized number anywhere in it');

console.log('3. repeats and wrong callers');
r = await call(envOn, 'found', { player: P1, piece: 1163579396 });
check(r.status === 200 && r.alerted === false && sent.length === 1, 'a second report within 30 minutes sends nothing more');
r = await call(envOn, 'found', { player: P2, piece: 1163579396 });
check(r.status === 403 && sent.length === 1, 'someone the piece was not lent to is refused');
r = await call(envOn, 'found', { player: P3, piece: 1163579397 });
check(r.status === 403 && sent.length === 1, 'a banned player is refused');
r = await call(envOn, 'found', { player: 'nothex', piece: 'x' });
check(r.status === 400 && sent.length === 1, 'nonsense is refused');
raw.prepare("DELETE FROM meta").run(); telegramUp = false;
r = await call(envOn, 'found', { player: P1, piece: 1163579396 });
check(r.status === 200 && r.ok, 'Telegram down: the page still gets its answer');
telegramUp = true;

console.log('4. the relay passes on a payout');
const ctx = { console, BigInt, Uint8Array, DataView, Math, Number, String, Array, Object, Error, TextEncoder, crypto: globalThis.crypto };
ctx.globalThis = ctx; vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(ROOT, 'public/lib/address.js'), 'utf8'), ctx);
vm.runInContext(fs.readFileSync(path.join(ROOT, 'public/lib/payout.js'), 'utf8'), ctx);
const NP = ctx.NoLuckPayout, A = ctx.BtcAddress;
const key = randomBytes(32).toString('hex');
const h160 = Buffer.from(bitcoin.crypto.hash160(Buffer.from(ecc.pointFromScalar(Buffer.from(key, 'hex'), true)))).toString('hex');
const finder = bitcoin.payments.p2wpkh({ hash: randomBytes(20) }).address;
const tx = NP.makePayout({ keyHex: key, utxos: [{ txid: randomBytes(32).toString('hex'), vout: 0, value: 300000 }], finderAddress: finder, feeRate: 5, BtcAddress: A,
  rehearsal: { siteSats: 100000n, minFinderSats: 1000n, siteAddress: NP.SITE_ADDRESS, walletH160: h160 } });
const envR = { ...envOn, REHEARSAL_H160: h160 };
const n0 = sent.length;
r = await call(envR, 'payout/send', { tx_hex: tx.hex });
const a = sent[n0] && sent[n0].body.text;
check(r.status === 200 && r.ok && sent.length === n0 + 1, 'passed on, and one alert sent');
check(a && /REHEARSAL payout/.test(a) && /Slipstream accepted it/.test(a), 'says it is a rehearsal, and that MARA took it');
check(a && a.includes(tx.txid), `carries the transaction id, worked out exactly as bitcoinjs does (${tx.txid.slice(0, 12)}…)`);
check(a && !a.includes(tx.hex.slice(0, 80)) && !a.includes(key), 'never the signed payout, never the key');
slipstream = 'refuses';
r = await call(envR, 'payout/send', { tx_hex: tx.hex });
check(sent[n0 + 1] && /answered 500/.test(sent[n0 + 1].body.text), 'if MARA says no, the alert says so');
slipstream = 'unreachable';
r = await call(envR, 'payout/send', { tx_hex: tx.hex });
check(sent[n0 + 2] && /could not reach MARA Slipstream/.test(sent[n0 + 2].body.text), 'if MARA cannot be reached, the alert says so');
slipstream = 'ok';
const n1 = sent.length;
r = await call(envR, 'payout/send', { tx_hex: 'deadbeef' });
check(r.status === 422 && sent.length === n1, 'a refused request sends no alert');

globalThis.fetch = realFetch;
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
