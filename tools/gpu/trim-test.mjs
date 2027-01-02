// Proves the trimmed shader (one sweep routine only) still compiles and sweeps correctly.
import { create, globals } from 'webgpu';
import * as secp from '@noble/secp256k1';
import { sha256 } from '@noble/hashes/sha256';
import { ripemd160 } from '@noble/hashes/ripemd160';
import fs from 'fs'; import vm from 'vm';
Object.assign(globalThis, globals);
const DIR = process.argv[2] || new URL('../../public', import.meta.url).pathname;
const ctx = { navigator: { gpu: create([]) }, performance, console, setTimeout, Promise, BigInt, Math, Number, String, Array, Uint8Array, Uint32Array, Error, WeakMap,
  GPUBufferUsage, GPUMapMode, GPUShaderStage };
ctx.window = ctx; vm.createContext(ctx);
for (const f of ['sweep-core.js', 'gpu-shader.js', 'engine.js']) vm.runInContext(fs.readFileSync(`${DIR}/lib/${f}`, 'utf8'), ctx);
const E = ctx.NoLuckEngine;
const h160 = k => Buffer.from(ripemd160(sha256(secp.getPublicKey(k.toString(16).padStart(64, '0'), true))));
const adapter = await ctx.navigator.gpu.requestAdapter(); const device = await adapter.requestDevice();
let bad = 0;
for (const batch of [64, 128, 256, 512]) {
  const threads = 64, start = (1n << 70n) + 777777n;
  // NOTE: no module passed in, so the engine builds its own trimmed one
  const e = await E.create({ batch, threads, device });
  const kpt = batch * 2;
  const hidden = start + BigInt(3 * kpt + batch + 1);               // awkward spot: just past a batch edge
  await e.load(start, kpt);
  e.setTarget(h160(hidden));
  let hit = null;
  for (let b = 0; b < 2 && !hit; b++) { const r = await e.burst(batch, false); if (r.hit) hit = r; }
  const ok = hit && hit.key === hidden && hit.confirmed;
  console.log(`batch ${String(batch).padStart(3)}: compiled, swept ${threads * batch * 2} keys, planted key found: ${ok ? 'yes' : 'NO'}`);
  if (!ok) bad++;
  e.destroy();
}
console.log(bad ? `\n${bad} FAILED` : '\nALL PASSED');
process.exit(bad ? 1 : 0);
