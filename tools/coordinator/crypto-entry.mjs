// Built into coordinator/crypto.js by: npx esbuild crypto-entry.mjs --bundle --format=esm --outfile=coordinator/crypto.js
import * as secp from '@noble/secp256k1';
import { sha256 } from '@noble/hashes/sha256';
import { ripemd160 } from '@noble/hashes/ripemd160';
const hex = u8 => Array.from(u8, b => b.toString(16).padStart(2, '0')).join('');
// private key (BigInt) -> hash160 of its compressed public key, as hex
export function keyToHash160Hex(k) { return hex(ripemd160(sha256(secp.ProjectivePoint.BASE.multiply(k).toRawBytes(true)))); }

// any bytes -> RIPEMD160(SHA256(bytes)) as hex, for checking whose wallet a transaction spends from
export function h160Hex(bytes) { return hex(ripemd160(sha256(bytes))); }
