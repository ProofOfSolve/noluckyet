// The relay: builds real signed payouts with the payout library and throws them at the local coordinator.
import * as bitcoin from 'bitcoinjs-lib';
import * as ecc from '@bitcoinerlab/secp256k1';
import { randomBytes } from 'crypto';
import vm from 'vm'; import fs from 'fs';
bitcoin.initEccLib(ecc);
const ctx = { console, BigInt, Uint8Array, DataView, Math, Number, String, Array, Object, Error, TextEncoder, crypto: globalThis.crypto };
ctx.globalThis = ctx; vm.createContext(ctx);
vm.runInContext(fs.readFileSync('address.js', 'utf8'), ctx); vm.runInContext(fs.readFileSync('payout.js', 'utf8'), ctx);
const P = ctx.NoLuckPayout, A = ctx.BtcAddress;
const API = 'http://127.0.0.1:8788/api/';
const R = JSON.parse(fs.readFileSync(process.env.FAKE_DIR + '/rehearsal.json'));
const SUB = process.env.FAKE_DIR + '/submitted.jsonl';
let fails = 0; const check = (ok, m) => { console.log(`   ${ok ? 'ok  ' : 'FAIL'} ${m}`); if (!ok) fails++; };
const post = async (route, body) => { const r = await fetch(API + route, { method: 'POST', headers: { 'content-type': 'application/json' }, body: typeof body === 'string' ? body : JSON.stringify(body) }); let j = null; try { j = await r.json(); } catch (e) {} return { status: r.status, ...(j || {}) }; };
const utxos = vals => vals.map(v => ({ txid: randomBytes(32).toString('hex'), vout: 0, value: v }));
const finder = bitcoin.payments.p2wpkh({ hash: randomBytes(20) }).address;
const pay = (keyHex, walletH160) => P.makePayout({ keyHex, utxos: utxos([200000, 150000, 3000]), finderAddress: finder, feeRate: 5, BtcAddress: A,
  rehearsal: { siteSats: 100000n, minFinderSats: 1000n, siteAddress: P.SITE_ADDRESS, walletH160 } });
const subs = () => fs.existsSync(SUB) ? fs.readFileSync(SUB, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : [];

console.log('1. a signed payout from the rehearsal wallet is passed on, byte for byte');
const good = pay(R.key, R.h160);
const before = subs().length;
const r1 = await post('payout/send', { tx_hex: good.hex });
const got = subs().slice(before);
check(r1.status === 200 && r1.ok && r1.slipstream && r1.slipstream.status === 'success', `relayed, and Slipstream's answer came back: ${JSON.stringify(r1.slipstream)}`);
check(got.length === 1 && got[0].tx_hex === good.hex && Object.keys(got[0]).join() === 'tx_hex', 'Slipstream received exactly the same bytes, and nothing else');

console.log('2. everything else is refused, and nothing reaches Slipstream');
const otherKey = ((1n << 70n) + 5n).toString(16);
const otherH = Buffer.from(bitcoin.crypto.hash160(Buffer.from(ecc.pointFromScalar(Buffer.from(otherKey.padStart(64, '0'), 'hex'), true)))).toString('hex');
const n0 = subs().length;
const cases = [
  ['a payout from some other wallet', { tx_hex: pay(otherKey, otherH).hex }, 422],
  ['junk', { tx_hex: 'deadbeef' }, 422],
  ['not hex at all', { tx_hex: 'hello' }, 422],
  ['broken JSON', '{nope', 400],
  ['a huge request', { tx_hex: 'ab'.repeat(150000) }, 400],
];
// a transaction mixing a rehearsal-wallet input with another wallet's input
{
  const a = bitcoin.Transaction.fromHex(good.hex), b = bitcoin.Transaction.fromHex(pay(otherKey, otherH).hex);
  a.ins.push(b.ins[0]); cases.push(['inputs from two different wallets', { tx_hex: a.toHex() }, 422]);
}
// a segwit-format transaction
{ const x = bitcoin.Transaction.fromHex(good.hex); x.ins[0].witness = [Buffer.from('00', 'hex')]; cases.push(['a segwit-format transaction', { tx_hex: x.toHex() }, 422]); }
for (const [what, body, code] of cases) { const r = await post('payout/send', body); check(r.status === code && !r.ok, `${what}: refused (${r.status}) ${r.error ? '— ' + r.error.slice(0, 80) : ''}`); }
check(subs().length === n0, 'none of those reached Slipstream');

console.log('3. the other relay services');
const rates = await (await fetch(API + 'payout/rates')).json();
check(rates.ok && rates.slipstream.submit_fee_rate === 2 && rates.market.fastestFee === 12, 'fee rates from Slipstream and the market');
const st = await (await fetch(API + 'payout/status?txid=' + good.txid)).json();
check(st.ok && st.slipstream && st.chain && typeof st.chain.confirmed === 'boolean', 'progress of a submitted transaction');
check((await fetch(API + 'payout/status?txid=nothex')).status === 400, 'a bad transaction id is refused');
fs.writeFileSync(process.env.FAKE_DIR + '/utxos.json', JSON.stringify([{ txid: 'aa'.repeat(32), vout: 1, value: 639000000, status: { confirmed: true } }]));
const w = await (await fetch(API + 'payout/wallet')).json();
check(w.ok && w.utxos.length === 1 && w.utxos[0].value === 639000000, 'the wallet\'s unspent outputs');
check((await fetch(API + 'payout/wallet?address=bc1qnot')).status === 400, 'a malformed address is refused');

console.log('4. nothing about the transaction in the coordinator\'s log');
const log = fs.readFileSync('/tmp/dev.log', 'utf8');
check(!log.includes(good.hex.slice(20, 80)) && !log.includes(good.txid), 'the log has neither the transaction nor its id');
console.log(fails ? `\n${fails} FAILURE(S)` : '\nALL PASSED');
