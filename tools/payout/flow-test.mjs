// The found-it flow, as the page runs it, against the local coordinator and the stand-in Slipstream.
import * as bitcoin from 'bitcoinjs-lib';
import * as ecc from '@bitcoinerlab/secp256k1';
import { randomBytes } from 'crypto';
import vm from 'vm'; import fs from 'fs';
bitcoin.initEccLib(ecc);
const R = JSON.parse(fs.readFileSync(process.env.FAKE_DIR + '/rehearsal.json'));
const SUB = process.env.FAKE_DIR + '/submitted.jsonl';
const walletAddress = bitcoin.payments.p2pkh({ pubkey: Buffer.from(ecc.pointFromScalar(Buffer.from(R.key.padStart(64, '0'), 'hex'), true)) }).address;
fs.writeFileSync(process.env.FAKE_DIR + '/utxos.json', JSON.stringify([
  { txid: randomBytes(32).toString('hex'), vout: 0, value: 250000, status: { confirmed: true } },
  { txid: randomBytes(32).toString('hex'), vout: 3, value: 120000, status: { confirmed: true } },
  { txid: randomBytes(32).toString('hex'), vout: 1, value: 700, status: { confirmed: true } },
  { txid: randomBytes(32).toString('hex'), vout: 2, value: 90000, status: { confirmed: false } }]));
let fails = 0; const check = (ok, m) => { console.log(`   ${ok ? 'ok  ' : 'FAIL'} ${m}`); if (!ok) fails++; };
function page(apiBase) {
  const ctx = { console, BigInt, Uint8Array, DataView, Math, Number, String, Array, Object, JSON, Error, Promise, setTimeout, TextEncoder, crypto: globalThis.crypto,
    fetch: (u, o) => fetch(u.startsWith('http') ? u.replace('https://mempool.space', 'http://127.0.0.1:8791') : apiBase + u, o) };
  ctx.globalThis = ctx; ctx.window = ctx; vm.createContext(ctx);
  for (const f of ['address.js', 'payout.js', 'payout-flow.js']) vm.runInContext(fs.readFileSync(new URL('../../public/lib/' + f, import.meta.url).pathname, 'utf8'), ctx);
  return ctx;
}
const mem = {}; const store = { get: k => (k in mem ? mem[k] : null), set: (k, v) => { mem[k] = v; } };
const finder = bitcoin.payments.p2wpkh({ hash: randomBytes(20) }).address;
const opts = (log, extra) => Object.assign({ keyHex: R.key, finderAddress: finder, store, pollMs: 200,
  rehearsal: { walletAddress, walletH160: R.h160, siteAddress: 'bc1qvmet27fvwrpeafzd85zz7e4gzj0u6yp9n826m0', siteSats: 100000, minFinderSats: 1000 },
  on: { step: t => log.push(['step', t]), built: tx => log.push(['built', JSON.parse(store.get('nly.payoutTx')).sent]), sent: tx => log.push(['sent', tx.txid]),
        manual: (tx, why) => log.push(['manual', why]), mined: tx => log.push(['mined', tx.minedIn]), waiting: () => {} } }, extra || {});
const subs = () => fs.existsSync(SUB) ? fs.readFileSync(SUB, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : [];

console.log('1. found: build, save, send privately, wait until mined');
fs.writeFileSync(SUB, '');
let log = [];
const p1 = page('http://127.0.0.1:8788');
const tx = await p1.NoLuckPayoutFlow.run(opts(log));
const order = log.filter(e => e[0] !== 'step').map(e => e[0]).join(' > ');
check(order === 'built > sent > mined', `in that order: ${order}`);
check(log.find(e => e[0] === 'built')[1] === false, 'it was saved on this computer before anything was sent');
const s = subs().filter(x => x.tx_hex === tx.hex);
check(s.length === 1 && s[0].tx_hex === tx.hex, 'Slipstream received exactly the signed payout');
const t = bitcoin.Transaction.fromHex(tx.hex);
check(t.ins.length === 2 && t.outs.length === 2, 'spent the two confirmed outputs worth spending; left the dust and the unconfirmed one');
check(bitcoin.address.fromOutputScript(t.outs[0].script) === 'bc1qvmet27fvwrpeafzd85zz7e4gzj0u6yp9n826m0' && t.outs[0].value === 100000 && bitcoin.address.fromOutputScript(t.outs[1].script) === finder,
  'paid the site\'s amount to the site\'s address and the rest to the finder');
check(tx.feeRate >= 20, `fee ${tx.fee} sats (${tx.feeRate.toFixed(1)} sat/vB): above both Slipstream's floor and the market`);
check(tx.minedIn === 981234, 'and it saw it mined, in block 981,234');

console.log('2. the page is reloaded afterwards');
log = [];
const before = subs().length;
const tx2 = await page('http://127.0.0.1:8788').NoLuckPayoutFlow.run(opts(log));
check(tx2.hex === tx.hex && tx2.txid === tx.txid, 'it picked up the same payout, not a new one');
check(subs().length === before && !log.some(e => e[0] === 'manual'), 'and did not send it a second time');

console.log('3. the relay cannot be reached');
for (const k in mem) delete mem[k];
fs.writeFileSync(SUB, '');
log = [];
const p3 = page('http://127.0.0.1:9');                  // nothing listens there
const run3 = p3.NoLuckPayoutFlow.run(opts(log, { rehearsal: { walletAddress, walletH160: R.h160, siteAddress: 'bc1qvmet27fvwrpeafzd85zz7e4gzj0u6yp9n826m0', siteSats: 100000, minFinderSats: 1000 } }));
const t0 = Date.now(); while (!log.some(e => e[0] === 'manual') && Date.now() - t0 < 60000) await new Promise(r => setTimeout(r, 100));
const man = log.find(e => e[0] === 'manual');
check(!!man, 'after trying a few times, it hands over the copy-and-paste route');
check(log.find(e => e[0] === 'built') && JSON.parse(mem['nly.payoutTx']).hex.length > 100, 'with the signed payout saved and shown for copying');
check(subs().length === 0, 'and nothing was sent anywhere');
console.log(fails ? `\n${fails} FAILURE(S)` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
