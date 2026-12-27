// Built into public/lib/address.js (global BtcAddress) by:
//   npx esbuild address-entry.mjs --bundle --format=iife --global-name=BtcAddress --outfile=../public/lib/address.js
// Decides whether a string is a Bitcoin address a payout can safely be sent to.
import { sha256 } from '@noble/hashes/sha256';

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const B32 = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const BECH32 = 1, BECH32M = 0x2bc830a3;

function base58check(s) {
  if (!/^[1-9A-HJ-NP-Za-km-z]+$/.test(s)) return null;
  let n = 0n;
  for (const c of s) n = n * 58n + BigInt(B58.indexOf(c));
  const bytes = [];
  while (n > 0n) { bytes.unshift(Number(n & 0xffn)); n >>= 8n; }
  for (const c of s) { if (c !== '1') break; bytes.unshift(0); }
  if (bytes.length !== 25) return null;
  const body = Uint8Array.from(bytes.slice(0, 21)), sum = bytes.slice(21);
  const h = sha256(sha256(body));
  for (let i = 0; i < 4; i++) if (h[i] !== sum[i]) return null;
  return { version: body[0], hash: body.slice(1) };
}

function polymod(values) {
  const G = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let chk = 1;
  for (const v of values) {
    const b = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) if ((b >>> i) & 1) chk ^= G[i];
  }
  return chk >>> 0;
}
const hrpExpand = h => [...[...h].map(c => c.charCodeAt(0) >> 5), 0, ...[...h].map(c => c.charCodeAt(0) & 31)];
function convertBits(data, from, to) {        // 5-bit groups to bytes, strict about padding
  let acc = 0, bits = 0; const out = [], max = (1 << to) - 1;
  for (const v of data) { acc = (acc << from) | v; bits += from; while (bits >= to) { bits -= to; out.push((acc >> bits) & max); } }
  if (bits >= from || ((acc << (to - bits)) & max)) return null;
  return out;
}

// The bech32 / bech32m rules of BIP 173 and BIP 350, for any network. Returns null if malformed.
export function decodeSegwit(addr) {
  if (typeof addr !== 'string' || addr.length > 90) return null;
  if ([...addr].some(c => c.charCodeAt(0) < 33 || c.charCodeAt(0) > 126)) return null;
  if (addr !== addr.toLowerCase() && addr !== addr.toUpperCase()) return null;
  const a = addr.toLowerCase(), pos = a.lastIndexOf('1');
  if (pos < 1 || pos + 7 > a.length) return null;
  const hrp = a.slice(0, pos), data = [];
  if (hrp !== 'bc' && hrp !== 'tb' && hrp !== 'bcrt') return null;      // only Bitcoin's own networks
  for (const c of a.slice(pos + 1)) { const v = B32.indexOf(c); if (v < 0) return null; data.push(v); }
  const pm = polymod([...hrpExpand(hrp), ...data]);
  const enc = pm === BECH32 ? 'bech32' : pm === BECH32M ? 'bech32m' : null;
  if (!enc) return null;
  const payload = data.slice(0, -6);
  if (payload.length < 1) return null;
  const version = payload[0];
  if (version > 16) return null;
  const program = convertBits(payload.slice(1), 5, 8);
  if (!program || program.length < 2 || program.length > 40) return null;
  if (version === 0 && program.length !== 20 && program.length !== 32) return null;
  if ((version === 0) !== (enc === 'bech32')) return null;    // v0 uses bech32; v1 and later use bech32m
  return { hrp, version, program: Uint8Array.from(program) };
}

const hex = u8 => Array.from(u8, b => b.toString(16).padStart(2, '0')).join('');

// A bc1p (taproot) address carries a public key's x coordinate. If that number is not the x of a
// real point on Bitcoin's curve, the address checks out letter for letter but bitcoin sent to it
// can never be spent by anyone. So it is checked: x < p and x^3 + 7 must have a square root mod p.
const P = 0xfffffffffffffffffffffffffffffffffffffffffffffffffffffffefffffc2fn;
function modpow(b, e) { let r = 1n; b %= P; while (e > 0n) { if (e & 1n) r = r * b % P; b = b * b % P; e >>= 1n; } return r; }
export function onCurveX(bytes) {
  const x = BigInt('0x' + hex(bytes));
  if (x >= P) return false;
  const rhs = (x * x % P * x + 7n) % P;
  const y = modpow(rhs, (P + 1n) / 4n);
  return y * y % P === rhs;
}

// A Bitcoin MAINNET address that a payout can safely go to. Returns { ok, type, script } or { ok: false, reason }.
// script is the output script (hex) the payout transaction would use.
export function check(raw) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s) return { ok: false, reason: 'empty' };
  if (/^(bc|tb|bcrt)1/i.test(s)) {
    if (s !== s.toLowerCase() && s !== s.toUpperCase()) return { ok: false, reason: 'it mixes capital and small letters, which a real address of this kind never does' };
    const d = decodeSegwit(s);
    if (!d) return { ok: false, reason: 'its built-in check does not add up' };
    if (d.hrp !== 'bc') return { ok: false, reason: 'that is a test-network address, not a real one' };
    if (d.version === 0 && d.program.length === 20) return { ok: true, type: 'P2WPKH', script: '0014' + hex(d.program) };
    if (d.version === 0 && d.program.length === 32) return { ok: true, type: 'P2WSH', script: '0020' + hex(d.program) };
    if (d.version === 1 && d.program.length === 32) {
      if (!onCurveX(d.program)) return { ok: false, reason: 'that address can never be spent from, so bitcoin sent to it would be lost' };
      return { ok: true, type: 'P2TR', script: '5120' + hex(d.program) };
    }
    return { ok: false, reason: 'that kind of address is not in use yet, so bitcoin sent to it would not be safe' };
  }
  const b = base58check(s);
  if (!b) return { ok: false, reason: 'its built-in check does not add up' };
  if (b.version === 0x00) return { ok: true, type: 'P2PKH', script: '76a914' + hex(b.hash) + '88ac' };
  if (b.version === 0x05) return { ok: true, type: 'P2SH', script: 'a914' + hex(b.hash) + '87' };
  if (b.version === 0x6f || b.version === 0xc4) return { ok: false, reason: 'that is a test-network address, not a real one' };
  return { ok: false, reason: 'that is not a bitcoin address' };
}
export const isValid = s => check(s).ok;
