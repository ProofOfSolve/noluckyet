// No Luck Yet — the payout. Built into public/lib/payout.js (global NoLuckPayout) by:
//   npx esbuild payout-entry.mjs --bundle --format=iife --global-name=NoLuckPayout --minify --outfile=../../public/lib/payout.js
//
// Runs only on the finder's own machine, after their graphics card has found the key.
// It builds the one transaction that empties the puzzle wallet:
//     exactly 1.00000000 BTC to the site (a fixed address, below)
//     everything else, less the miner's fee, to the finder's own address
// signs it with the found key, and then checks every byte of the result before it is shown or
// sent. If any check fails it refuses, rather than produce something half right.

import * as secp from '@noble/secp256k1';
import { sha256 } from '@noble/hashes/sha256';
import { ripemd160 } from '@noble/hashes/ripemd160';
import { hmac } from '@noble/hashes/hmac';

secp.etc.hmacSha256Sync = (k, ...m) => hmac(sha256, k, secp.etc.concatBytes(...m));   // lets signing run without waiting

// ------------------------------------------------------------------ fixed facts
export const PUZZLE_ADDRESS = '1PWo3JeB9jrGwfHDNpdGK54CRas7fsVzXU';
export const PUZZLE_H160 = 'f6f5431d25bbf7b12e8add9af5e3475c44a0a5b8';
export const SITE_ADDRESS = 'bc1qvmet27fvwrpeafzd85zz7e4gzj0u6yp9n826m0';
export const SITE_SCRIPT = '001466f2b5792c70c39ea44d3d042f66a8149fcd1025';     // checked 20 Dec 2026, see PAYOUT - the split.md
export const SITE_SATS = 100000000n;                                             // exactly 1.00000000 BTC
export const MAX_FEE_SATS = 2000000n;                                            // never more than 0.02 BTC in fees
export const MIN_FINDER_SATS = 100000000n;                                       // refuse if the finder would get less than 1 BTC: something is wrong
export const DUST = 546n;

// ------------------------------------------------------------------ bytes
const hex = u8 => Array.from(u8, b => b.toString(16).padStart(2, '0')).join('');
function unhex(h) {
  if (typeof h !== 'string' || h.length % 2 || /[^0-9a-f]/i.test(h)) throw new Error('not hex');
  const u = new Uint8Array(h.length / 2);
  for (let i = 0; i < u.length; i++) u[i] = parseInt(h.substr(i * 2, 2), 16);
  return u;
}
const cat = (...a) => { const n = a.reduce((s, x) => s + x.length, 0), o = new Uint8Array(n); let p = 0; for (const x of a) { o.set(x, p); p += x.length; } return o; };
const u32le = n => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, n, true); return b; };
const u64le = n => { const b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0, BigInt(n), true); return b; };
function varint(n) {
  if (n < 0xfd) return Uint8Array.of(n);
  if (n <= 0xffff) return Uint8Array.of(0xfd, n & 0xff, n >> 8);
  return cat(Uint8Array.of(0xfe), u32le(n));
}
const dsha = b => sha256(sha256(b));
const h160 = b => ripemd160(sha256(b));
const reversed = u8 => Uint8Array.from(u8).reverse();

// ------------------------------------------------------------------ keys and scripts
export function keyBytes(keyHex) {
  const k = BigInt('0x' + String(keyHex).replace(/^0x/, ''));
  if (k <= 0n || k >= secp.CURVE.n) throw new Error('not a valid private key');
  return unhex(k.toString(16).padStart(64, '0'));
}
export function pubOf(keyHex) { return secp.getPublicKey(keyBytes(keyHex), true); }
export const p2pkhScript = hash => cat(Uint8Array.of(0x76, 0xa9, 0x14), hash, Uint8Array.of(0x88, 0xac));

// DER encoding of a signature (r, s), minimal integers, as Bitcoin requires (BIP 66)
function derInt(x) {
  let b = unhex(x.toString(16).padStart(64, '0'));
  let i = 0; while (i < b.length - 1 && b[i] === 0) i++;
  b = b.slice(i);
  if (b[0] & 0x80) b = cat(Uint8Array.of(0), b);
  return cat(Uint8Array.of(0x02, b.length), b);
}
export function der(sig) { const body = cat(derInt(sig.r), derInt(sig.s)); return cat(Uint8Array.of(0x30, body.length), body); }

// ------------------------------------------------------------------ choosing what to spend
// Every legacy input costs about 149 bytes to spend. An output smaller than that costs at the
// fee rate is left behind: collecting it would cost more than it holds. The big outputs that
// hold the prize are always taken.
export const INPUT_BYTES = 149;               // 32 txid + 4 index + 1 + 108 scriptSig (73 sig + 33 key + 2) + 4 sequence, upper bound
export function sizeOf(nIn, outScripts) {
  return 4 + varint(nIn).length + nIn * INPUT_BYTES + varint(outScripts.length).length +
         outScripts.reduce((s, sc) => s + 8 + varint(sc.length).length + sc.length, 0) + 4;
}

export function plan(opts) {
  const feeRate = Number(opts.feeRate);
  if (!(feeRate >= 1 && feeRate <= 1000)) throw new Error('fee rate must be between 1 and 1,000 sat/vB');
  const A = opts.BtcAddress || globalThis.BtcAddress;
  const finder = A.check(opts.finderAddress);
  if (!finder.ok) throw new Error('the finder address will not work: ' + finder.reason);
  // A rehearsal (with a few dollars, before the real thing) may pay a smaller amount to the site and
  // the finder. It has to be asked for by name; without it, only the real split is possible.
  const R = opts.rehearsal || null;
  if (R && !(R.siteSats > 0n && R.minFinderSats >= 0n)) throw new Error('a rehearsal needs its amounts');
  const siteAddress = R && R.siteAddress ? R.siteAddress : SITE_ADDRESS;
  const siteSats = R ? BigInt(R.siteSats) : SITE_SATS, minFinder = R ? BigInt(R.minFinderSats) : MIN_FINDER_SATS;
  const site = A.check(siteAddress);
  if (!site.ok) throw new Error('the site address will not work');
  if (!R && site.script !== SITE_SCRIPT) throw new Error('the site address does not match its recorded check');
  if (finder.script === site.script) throw new Error('the finder address is the same as the site address');

  const pub = pubOf(opts.keyHex);
  const want = opts.rehearsal && opts.rehearsal.walletH160 ? opts.rehearsal.walletH160 : PUZZLE_H160;   // only a rehearsal can pay out another wallet
  if (hex(h160(pub)) !== want) throw new Error('that key does not belong to the wallet being paid out');

  const utxos = (opts.utxos || []).map(u => ({ txid: String(u.txid).toLowerCase(), vout: Number(u.vout), value: BigInt(u.value) }));
  for (const u of utxos) {
    if (!/^[0-9a-f]{64}$/.test(u.txid) || !Number.isInteger(u.vout) || u.vout < 0 || u.value <= 0n) throw new Error('a wallet output is malformed');
  }
  if (new Set(utxos.map(u => u.txid + ':' + u.vout)).size !== utxos.length) throw new Error('the wallet outputs list the same one twice');
  const keepAbove = BigInt(Math.ceil(INPUT_BYTES * feeRate));
  const chosen = utxos.filter(u => u.value > keepAbove).sort((a, b) => (b.value > a.value ? 1 : b.value < a.value ? -1 : 0));
  if (!chosen.length) throw new Error('the wallet has nothing worth spending');
  const scripts = [unhex(site.script), unhex(finder.script)];
  const vsize = sizeOf(chosen.length, scripts);
  const fee = BigInt(Math.ceil(vsize * feeRate));
  if (fee > MAX_FEE_SATS) throw new Error('the fee would be more than 0.02 BTC; refusing');
  const total = chosen.reduce((s, u) => s + u.value, 0n);
  const toFinder = total - siteSats - fee;
  if (toFinder < minFinder || toFinder < DUST) throw new Error('the wallet holds too little for this split; refusing');
  return {
    keyHex: opts.keyHex, pub: hex(pub), inputs: chosen, leftBehind: utxos.length - chosen.length,
    outputs: [{ to: siteAddress, script: site.script, sats: siteSats, who: 'site' },
              { to: opts.finderAddress.trim(), script: finder.script, sats: toFinder, who: 'finder' }],
    fee, feeRate, estimatedSize: vsize, total, siteSats, expectH160: want, rehearsal: !!R
  };
}

// ------------------------------------------------------------------ building and signing
const SEQUENCE = 0xfffffffd, VERSION = 2, LOCKTIME = 0, SIGHASH_ALL = 1;

function serialize(inputs, scriptSigs, outputs) {
  const parts = [u32le(VERSION), varint(inputs.length)];
  inputs.forEach((u, i) => parts.push(reversed(unhex(u.txid)), u32le(u.vout), varint(scriptSigs[i].length), scriptSigs[i], u32le(SEQUENCE)));
  parts.push(varint(outputs.length));
  for (const o of outputs) { const sc = unhex(o.script); parts.push(u64le(o.sats), varint(sc.length), sc); }
  parts.push(u32le(LOCKTIME));
  return cat(...parts);
}
function sighash(inputs, outputs, i, prevScript) {
  const sigs = inputs.map((_, j) => (j === i ? prevScript : new Uint8Array(0)));
  return dsha(cat(serialize(inputs, sigs, outputs), u32le(SIGHASH_ALL)));
}

export function build(p) {
  const key = keyBytes(p.keyHex), pub = unhex(p.pub), prev = p2pkhScript(h160(pub));
  const sigs = p.inputs.map((_, i) => {
    const sig = secp.sign(sighash(p.inputs, p.outputs, i, prev), key);     // RFC 6979, low S
    const sigBytes = cat(der(sig), Uint8Array.of(SIGHASH_ALL));
    return cat(Uint8Array.of(sigBytes.length), sigBytes, Uint8Array.of(pub.length), pub);
  });
  const raw = serialize(p.inputs, sigs, p.outputs);
  return { hex: hex(raw), txid: hex(reversed(dsha(raw))), size: raw.length };
}

// ------------------------------------------------------------------ checking what was built
// Reads the transaction back from its bytes, independently of how it was built, and checks it
// against the plan. Returns the list of checks; throws if any fails.
export function parse(txHex) {
  const b = unhex(txHex); let p = 0;
  const take = n => { if (p + n > b.length) throw new Error('transaction is cut short'); const s = b.slice(p, p + n); p += n; return s; };
  const vi = () => { const f = take(1)[0]; if (f < 0xfd) return f; if (f === 0xfd) { const s = take(2); return s[0] | (s[1] << 8); } const s = take(4); return new DataView(s.buffer, s.byteOffset).getUint32(0, true); };
  const u32 = () => { const s = take(4); return new DataView(s.buffer, s.byteOffset).getUint32(0, true); };
  const tx = { version: u32(), inputs: [], outputs: [] };
  const nIn = vi(); if (nIn === 0) throw new Error('no inputs (or a segwit marker, which this never makes)');
  for (let i = 0; i < nIn; i++) tx.inputs.push({ txid: hex(reversed(take(32))), vout: u32(), scriptSig: take(vi()), sequence: u32() });
  const nOut = vi();
  for (let i = 0; i < nOut; i++) { const v = take(8); tx.outputs.push({ sats: new DataView(v.buffer, v.byteOffset).getBigUint64(0, true), script: hex(take(vi())) }); }
  tx.locktime = u32();
  if (p !== b.length) throw new Error('extra bytes after the transaction');
  return tx;
}

export function verify(txHex, p) {
  const checks = [];
  const ok = (cond, what) => { checks.push({ ok: !!cond, what }); if (!cond) throw Object.assign(new Error('check failed: ' + what), { checks }); };
  const tx = parse(txHex);
  ok(tx.version === VERSION && tx.locktime === LOCKTIME, 'version 2, no lock time');
  ok(tx.inputs.length === p.inputs.length, `spends exactly the ${p.inputs.length} chosen outputs`);
  const pub = unhex(p.pub), prev = p2pkhScript(h160(pub));
  ok(hex(h160(pub)) === p.expectH160, 'the key belongs to the wallet being paid out');
  ok(p.rehearsal || p.expectH160 === PUZZLE_H160, 'outside a rehearsal, that wallet is puzzle 71');
  const outs = p.outputs.map(o => ({ sats: o.sats, script: o.script }));
  tx.inputs.forEach((inp, i) => {
    ok(inp.txid === p.inputs[i].txid && inp.vout === p.inputs[i].vout, `input ${i + 1} is the planned output`);
    ok(inp.sequence === SEQUENCE, `input ${i + 1} sequence`);
    const s = inp.scriptSig; const L = s[0]; const sigDer = s.slice(1, L); const ht = s[L]; const kl = s[L + 1]; const k = s.slice(L + 2, L + 2 + kl);
    ok(L + 2 + kl === s.length && ht === SIGHASH_ALL && hex(k) === p.pub, `input ${i + 1} carries a signature and the right public key`);
    const digest = sighash(p.inputs, outs, i, prev);
    ok(secp.verify(secp.Signature.fromCompact(fromDer(sigDer)), digest, pub, { lowS: true }), `input ${i + 1}'s signature is valid`);
  });
  ok(tx.outputs.length === 2, 'exactly two payments, nothing else');
  ok(tx.outputs[0].script === p.outputs[0].script && tx.outputs[0].sats === p.siteSats, 'the site\'s payment is exactly as planned');
  if (!p.rehearsal) ok(p.siteSats === SITE_SATS && p.outputs[0].script === SITE_SCRIPT, 'exactly 1.00000000 BTC, to the recorded site address');
  ok(tx.outputs[1].script === p.outputs[1].script && tx.outputs[1].sats === p.outputs[1].sats, 'the rest to the finder\'s own address');
  const fee = p.total - tx.outputs[0].sats - tx.outputs[1].sats;
  ok(fee === p.fee && fee > 0n && fee <= MAX_FEE_SATS, `the fee is ${fee} sats, as planned, and under the 0.02 BTC limit`);
  const vsize = unhex(txHex).length;
  ok(Number(fee) / vsize >= p.feeRate * 0.99, `fee rate at least ${p.feeRate} sat/vB`);
  ok(tx.outputs.every(o => o.sats >= DUST), 'no output too small to spend');
  return { checks, txid: hex(reversed(dsha(unhex(txHex)))), vsize, fee, feeRate: Number(fee) / vsize };
}
function fromDer(d) {   // DER signature -> 64 bytes r||s, strict
  if (d[0] !== 0x30 || d[1] !== d.length - 2) throw new Error('bad DER');
  let p = 2; const read = () => { if (d[p] !== 0x02) throw new Error('bad DER'); const n = d[p + 1]; const v = d.slice(p + 2, p + 2 + n); p += 2 + n; return v; };
  const r = read(), s = read(); if (p !== d.length) throw new Error('bad DER');
  const pad = v => { const x = v[0] === 0 ? v.slice(1) : v; const o = new Uint8Array(32); o.set(x, 32 - x.length); return o; };
  return cat(pad(r), pad(s));
}

// One call that does it all and refuses unless every check passes.
export function makePayout(opts) {
  const p = plan(opts);
  const t = build(p);
  const v = verify(t.hex, p);
  return { hex: t.hex, txid: v.txid, vsize: v.vsize, fee: v.fee, feeRate: v.feeRate, checks: v.checks,
           outputs: p.outputs.map(o => ({ who: o.who, to: o.to, sats: o.sats.toString() })), inputs: p.inputs.length, leftBehind: p.leftBehind };
}

// Wallet import format for the found key (compressed), so any wallet could take it.
export function wif(keyHex) {
  const body = cat(Uint8Array.of(0x80), keyBytes(keyHex), Uint8Array.of(0x01));
  const all = cat(body, dsha(body).slice(0, 4));
  const A = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  let n = BigInt('0x' + hex(all)), out = '';
  while (n > 0n) { out = A[Number(n % 58n)] + out; n /= 58n; }
  for (const x of all) { if (x !== 0) break; out = '1' + out; }
  return out;
}

// The ordinary (P2PKH) address and hash160 of a key, compressed: what a rehearsal wallet is.
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function b58check(payload) {
  const all = cat(payload, dsha(payload).slice(0, 4));
  let n = BigInt('0x' + hex(all)), out = '';
  while (n > 0n) { out = B58[Number(n % 58n)] + out; n /= 58n; }
  for (const x of all) { if (x !== 0) break; out = '1' + out; }
  return out;
}
export function walletOf(keyHex) {
  const h = h160(pubOf(keyHex));
  return { address: b58check(cat(Uint8Array.of(0x00), h)), h160: hex(h) };
}
