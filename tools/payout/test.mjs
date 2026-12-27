import * as bitcoin from 'bitcoinjs-lib';
import * as ecc from '@bitcoinerlab/secp256k1';
import { ECPairFactory } from 'ecpair';
import { randomBytes } from 'crypto';
import vm from 'vm'; import fs from 'fs';
bitcoin.initEccLib(ecc);
const ECPair = ECPairFactory(ecc);
// load the BUILT files, the way the page loads them
const ctx = { console, BigInt, Uint8Array, DataView, Math, Number, String, Array, Object, Error, TextEncoder, crypto: globalThis.crypto };
ctx.globalThis = ctx; vm.createContext(ctx);
vm.runInContext(fs.readFileSync('address.js', 'utf8'), ctx);
vm.runInContext(fs.readFileSync('payout.js', 'utf8'), ctx);
const P = ctx.NoLuckPayout, A = ctx.BtcAddress;
let fails = 0; const check = (ok, m) => { console.log(`   ${ok ? 'ok  ' : 'FAIL'} ${m}`); if (!ok) fails++; return ok; };
const net = bitcoin.networks.bitcoin;
const rndKey = () => (1n << 70n) + (BigInt('0x' + randomBytes(9).toString('hex')) & ((1n << 70n) - 1n));
const h160 = pub => bitcoin.crypto.hash160(Buffer.from(pub)).toString('hex');
const REAL = [546,726,1000,666,1938,773,3298,704,2,713,666,3770,853,1551,600,817,1000,16608,711,1033,1000,666,773,710,63900000,46230,710,898,546,1000,555,710,1,702,555,1000,3290,555,555,1,666,1000,686,710,702,555,555,1000,1678,666,4200,1938,1767,555,1000,555,1000,639000000,1000,555,808,2727,1941,5000,7354,8880,1000,1000,1000,1500,42119,868,4427,7100000,272];
const fakeUtxos = vals => vals.map(v => ({ txid: randomBytes(32).toString('hex'), vout: Math.floor(Math.random() * 4), value: v }));
const finders = [
  () => bitcoin.payments.p2pkh({ hash: randomBytes(20), network: net }).address,
  () => bitcoin.payments.p2sh({ hash: randomBytes(20), network: net }).address,
  () => bitcoin.payments.p2wpkh({ hash: randomBytes(20), network: net }).address,
  () => bitcoin.payments.p2wsh({ hash: randomBytes(32), network: net }).address,
  () => bitcoin.payments.p2tr({ internalPubkey: Buffer.from(ecc.xOnlyPointFromScalar(randomBytes(32))), network: net }).address,
];
const keyHex = k => k.toString(16).padStart(64, '0');
const rehearsal = (key, extra) => Object.assign({ siteSats: 100000000n, minFinderSats: 100000000n, siteAddress: P.SITE_ADDRESS,
  walletH160: h160(ecc.pointFromScalar(Buffer.from(keyHex(key), 'hex'), true)) }, extra || {});

function oracle(key, res, plannedInputs, outputs) {
  const kp = ECPair.fromPrivateKey(Buffer.from(keyHex(key), 'hex'), { compressed: true });
  const prev = bitcoin.payments.p2pkh({ pubkey: kp.publicKey, network: net }).output;
  const tx = new bitcoin.Transaction(); tx.version = 2; tx.locktime = 0;
  for (const u of plannedInputs) tx.addInput(Buffer.from(u.txid, 'hex').reverse(), u.vout, 0xfffffffd);
  for (const o of outputs) tx.addOutput(bitcoin.address.toOutputScript(o.to, net), Number(o.sats));
  for (let i = 0; i < plannedInputs.length; i++) {
    const h = tx.hashForSignature(i, prev, bitcoin.Transaction.SIGHASH_ALL);
    tx.setInputScript(i, bitcoin.script.compile([bitcoin.script.signature.encode(kp.sign(h), bitcoin.Transaction.SIGHASH_ALL), kp.publicKey]));
  }
  return tx.toHex();
}
function independentlyValid(hexTx, key, values) {
  const tx = bitcoin.Transaction.fromHex(hexTx);
  const kp = ECPair.fromPrivateKey(Buffer.from(keyHex(key), 'hex'), { compressed: true });
  const prev = bitcoin.payments.p2pkh({ pubkey: kp.publicKey, network: net }).output;
  return tx.ins.every((inp, i) => {
    const [sigEnc, pub] = bitcoin.script.decompile(inp.script);
    const sig = bitcoin.script.signature.decode(sigEnc);
    return Buffer.compare(pub, kp.publicKey) === 0 && ecc.verify(tx.hashForSignature(i, prev, sig.hashType), pub, sig.signature, true);
  });
}

console.log('1. 300 payouts: random keys in puzzle 71\'s range, wallets shaped like the real one, every kind of finder address');
let same = 0, valid = 0, n = 300;
for (let t = 0; t < n; t++) {
  const key = rndKey();
  const vals = t % 3 ? REAL : [639000000, 63900000, 7100000, ...Array.from({ length: Math.floor(Math.random() * 30) }, () => 1 + Math.floor(Math.random() * 60000))];
  const utxos = fakeUtxos(vals);
  const finder = finders[t % finders.length]();
  const feeRate = [2, 5, 20, 50, 100, 300][t % 6];
  const res = P.makePayout({ keyHex: keyHex(key), utxos, finderAddress: finder, feeRate, BtcAddress: A, rehearsal: rehearsal(key) });
  const planned = P.plan({ keyHex: keyHex(key), utxos, finderAddress: finder, feeRate, BtcAddress: A, rehearsal: rehearsal(key) });
  if (oracle(key, res, planned.inputs, planned.outputs) === res.hex) same++;
  if (independentlyValid(res.hex, key)) valid++;
}
check(same === n, `${same} of ${n} identical, byte for byte, to bitcoinjs building the same transaction its own way`);
check(valid === n, `${valid} of ${n}: every signature passes bitcoinjs's separate check`);

console.log('2. the real wallet\'s 75 outputs');
for (const rate of [2, 20, 50, 100]) {
  const key = rndKey();
  const r = P.makePayout({ keyHex: keyHex(key), utxos: fakeUtxos(REAL), finderAddress: finders[2](), feeRate: rate, BtcAddress: A, rehearsal: rehearsal(key) });
  const site = r.outputs[0], finder = r.outputs[1];
  console.log(`      at ${String(rate).padStart(3)} sat/vB: spends ${r.inputs} outputs, leaves ${r.leftBehind} dust behind, fee ${r.fee} sats (${r.feeRate.toFixed(1)} sat/vB), site ${(Number(site.sats) / 1e8).toFixed(8)}, finder ${(Number(finder.sats) / 1e8).toFixed(8)} BTC`);
  check(site.sats === '100000000' && BigInt(finder.sats) + 100000000n + BigInt(r.fee) <= 710198116n && r.checks.every(c => c.ok), `site gets exactly 1.00000000 and every self-check passed (${r.checks.length} checks)`);
}

console.log('3. things it must refuse');
const key = rndKey(), base = { keyHex: keyHex(key), utxos: fakeUtxos(REAL), finderAddress: finders[2](), feeRate: 20, BtcAddress: A };
const refuses = (label, o) => { let msg = null; try { P.makePayout(o); } catch (e) { msg = e.message; } check(msg !== null, `${label}${msg ? ': "' + msg + '"' : ' — NOT REFUSED'}`); };
refuses('a key that is not puzzle 71\'s, outside a rehearsal', base);
refuses('a key that does not match the rehearsal wallet', { ...base, rehearsal: rehearsal(rndKey()) });
refuses('a mistyped finder address', { ...base, rehearsal: rehearsal(key), finderAddress: base.finderAddress.slice(0, -1) + (base.finderAddress.endsWith('q') ? 'p' : 'q') });
refuses('a test-network finder address', { ...base, rehearsal: rehearsal(key), finderAddress: 'tb1qqurswpc8qurswpc8qurswpc8qurswpc800zzll' });
refuses('the finder\'s address set to the site\'s own', { ...base, rehearsal: rehearsal(key), finderAddress: P.SITE_ADDRESS });
refuses('a wallet holding too little', { ...base, rehearsal: rehearsal(key), utxos: fakeUtxos([150000000]) });
refuses('a fee rate of zero', { ...base, rehearsal: rehearsal(key), feeRate: 0 });
refuses('a fee that would pass 0.02 BTC', { ...base, rehearsal: rehearsal(key), feeRate: 1000, utxos: fakeUtxos([...REAL, ...Array(60).fill(300000)]) });
const dup = fakeUtxos([639000000, 63900000]); dup.push({ ...dup[0] });
refuses('the same wallet output listed twice', { ...base, rehearsal: rehearsal(key), utxos: dup });
refuses('a malformed output id', { ...base, rehearsal: rehearsal(key), utxos: [{ txid: 'xyz', vout: 0, value: 710000000 }] });

console.log('4. tampering after signing is caught');
{
  const k = rndKey(), opts = { ...base, keyHex: keyHex(k), rehearsal: rehearsal(k) };
  const p = P.plan(opts), t = P.build(p);
  const flips = [];
  const raw = t.hex;
  // change the site amount, the finder script, a signature byte, the input order
  const tx = bitcoin.Transaction.fromHex(raw);
  const mut = [];
  { const x = bitcoin.Transaction.fromHex(raw); x.outs[0].value -= 1; mut.push(['the site amount, by one satoshi', x.toHex()]); }
  { const x = bitcoin.Transaction.fromHex(raw); x.outs[1].script = bitcoin.address.toOutputScript(finders[2](), net); mut.push(['the finder\'s address', x.toHex()]); }
  { const x = bitcoin.Transaction.fromHex(raw); x.outs[1].value += 1000; mut.push(['the finder amount', x.toHex()]); }
  { const b = Buffer.from(raw, 'hex'); const i = raw.indexOf('3044') / 2 + 10; b[i] ^= 1; mut.push(['one byte of a signature', b.toString('hex')]); }
  { const x = bitcoin.Transaction.fromHex(raw); x.addOutput(bitcoin.address.toOutputScript(finders[0](), net), 600); mut.push(['an extra payment added', x.toHex()]); }
  for (const [what, h] of mut) { let caught = false; try { P.verify(h, p); } catch (e) { caught = true; } check(caught, `changing ${what} is caught`); }
  check((() => { try { return P.verify(raw, p).checks.length > 0; } catch (e) { return false; } })(), 'and the untouched one passes');
}

console.log('5. the found key, in the form wallets take');
check(P.wif('1') === ECPair.fromPrivateKey(Buffer.from(keyHex(1n), 'hex'), { compressed: true }).toWIF() && P.wif('1') === 'KwDiBf89QgGbjEhKnhXJuH7LrciVrZi3qYjgd9M7rFU73sVHnoWn', 'key 1 gives the well-known KwDiBf89… form, same as bitcoinjs');
{ let all = true; for (let i = 0; i < 100; i++) { const k = rndKey(); if (P.wif(keyHex(k)) !== ECPair.fromPrivateKey(Buffer.from(keyHex(k), 'hex'), { compressed: true }).toWIF()) all = false; } check(all, '100 random keys: the same as bitcoinjs'); }
check(P.SITE_ADDRESS === 'bc1qvmet27fvwrpeafzd85zz7e4gzj0u6yp9n826m0' && A.check(P.SITE_ADDRESS).script === P.SITE_SCRIPT, 'the site address in the code is the site\'s own, and matches its recorded check');
console.log(fails ? `\n${fails} FAILURE(S)` : '\nALL PASSED');
