import { create, globals } from 'webgpu';
import * as secp from '@noble/secp256k1';
import { sha256 } from '@noble/hashes/sha256';
import { ripemd160 } from '@noble/hashes/ripemd160';
import { randomBytes } from 'crypto';
import fs from 'fs';
import { gTable, BATCHES } from './gen.mjs';
Object.assign(globalThis, globals);

const P = secp.CURVE.p, N = secp.CURVE.n;
const mod = (a) => ((a % P) + P) % P;
const toLimbs = bi => Array.from({ length: 8 }, (_, i) => Number((bi >> BigInt(32 * i)) & 0xffffffffn));
const fromLimbs = (arr, off) => { let v = 0n; for (let i = 7; i >= 0; i--) v = (v << 32n) | BigInt(arr[off + i]); return v; };
const hex = u8 => Buffer.from(u8).toString('hex');
const rnd = bits => { const b = randomBytes(Math.ceil(bits / 8)); let v = BigInt('0x' + b.toString('hex')); return v & ((1n << BigInt(bits)) - 1n); };
const modpow = (b, e) => { let r = 1n; b = mod(b); while (e > 0n) { if (e & 1n) r = r * b % P; b = b * b % P; e >>= 1n; } return r; };
let failures = 0;
const fail = (msg) => { failures++; if (failures <= 10) console.log('   FAIL:', msg); };

const gpu = create([]);
const adapter = await gpu.requestAdapter();
const device = await adapter.requestDevice();
const src = fs.readFileSync('shader.wgsl', 'utf8');
const module = device.createShaderModule({ code: src });
const info = await module.getCompilationInfo();
const errs = info.messages.filter(m => m.type === 'error');
if (errs.length) { for (const m of errs.slice(0, 8)) console.log(`shader error line ${m.lineNum}: ${m.message}`); process.exit(1); }
console.log('shader compiles on', adapter.info?.description || 'software GPU');

const bgl = device.createBindGroupLayout({ entries: [
  { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
  { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
  { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
  { binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
  { binding: 4, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
  { binding: 5, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } } ] });
const TABLE = new Uint32Array(gTable());
const tableBuf = device.createBuffer({ size: TABLE.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
device.queue.writeBuffer(tableBuf, 0, TABLE);
const stateBuf = device.createBuffer({ size: 16, usage: GPUBufferUsage.STORAGE });
const layout = device.createPipelineLayout({ bindGroupLayouts: [bgl] });
const pipe = ep => device.createComputePipeline({ layout, compute: { module, entryPoint: ep, constants: { WG: 64 } } });
const sweepPipe = pipe('sweep'), fieldPipe = pipe('fieldtest'), hashPipe = pipe('hashtest'), helloPipe = pipe('hello');

async function run(pipeline, params, starts, outWords, nthreads) {
  const mk = (data, usage) => { const b = device.createBuffer({ size: Math.max(16, data.byteLength), usage: usage | GPUBufferUsage.COPY_DST }); device.queue.writeBuffer(b, 0, data); return b; };
  const pB = mk(new Uint32Array(params), GPUBufferUsage.STORAGE);
  const sB = mk(new Uint32Array(starts), GPUBufferUsage.STORAGE);
  const oB = device.createBuffer({ size: Math.max(16, outWords * 4), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
  const fB = mk(new Uint32Array(16), GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC);
  const rO = device.createBuffer({ size: Math.max(16, outWords * 4), usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
  const rF = device.createBuffer({ size: 16, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
  const bg = device.createBindGroup({ layout: bgl, entries: [pB, sB, oB, fB, tableBuf, stateBuf].map((buffer, binding) => ({ binding, resource: { buffer } })) });
  const enc = device.createCommandEncoder(); const pass = enc.beginComputePass();
  pass.setPipeline(pipeline); pass.setBindGroup(0, bg); pass.dispatchWorkgroups(Math.ceil(nthreads / 64)); pass.end();
  enc.copyBufferToBuffer(oB, 0, rO, 0, Math.max(16, outWords * 4)); enc.copyBufferToBuffer(fB, 0, rF, 0, 16);
  device.queue.submit([enc.finish()]);
  await rO.mapAsync(GPUMapMode.READ); await rF.mapAsync(GPUMapMode.READ);
  const out = new Uint32Array(rO.getMappedRange().slice(0)); const found = new Uint32Array(rF.getMappedRange().slice(0));
  return { out, found };
}

const which = process.argv[2] || 'all';

// ---------- 1. field arithmetic ----------
if (which === 'all' || which === 'field') {
  const edge = [0n, 1n, 2n, 3n, 977n, 0x3d1n, 0x1000003d1n, (1n << 32n) - 1n, 1n << 32n, (1n << 128n) - 1n, 1n << 255n,
    P - 1n, P - 2n, P - 0x1000003d1n, (P - 1n) / 2n, (1n << 256n) - 0x1000003d1n - 1n, 0xffffffffn << 224n];
  const pairs = [];
  for (const a of edge) for (const b of edge) pairs.push([a, b]);
  while (pairs.length < 2048) pairs.push([rnd(256) % P, rnd(256) % P]);
  const starts = []; for (const [a, b] of pairs) starts.push(...toLimbs(a), ...toLimbs(b));
  const t0 = Date.now();
  const { out, found: ff } = await run(fieldPipe, [0, 0, pairs.length, 0, 0, 0, 0, 0, 0], starts, pairs.length * 32, pairs.length);
  if (ff[3] !== pairs.length) fail(`field: card did ${ff[3]} of ${pairs.length}`);
  let checked = 0;
  pairs.forEach(([a, b], i) => {
    const m = fromLimbs(out, i * 32), s = fromLimbs(out, i * 32 + 8), d = fromLimbs(out, i * 32 + 16), v = fromLimbs(out, i * 32 + 24);
    if (m !== a * b % P) fail(`mul ${a.toString(16)} * ${b.toString(16)}`);
    if (s !== mod(a + b)) fail(`add ${a.toString(16)} + ${b.toString(16)}`);
    if (d !== mod(a - b)) fail(`sub ${a.toString(16)} - ${b.toString(16)}`);
    const inv = a === 0n ? 0n : modpow(a, P - 2n);
    if (v !== inv) fail(`inv ${a.toString(16)}`);
    checked += 4;
  });
  console.log(`1. field arithmetic: ${checked} results (${edge.length * edge.length} edge-case pairs + random), ${failures ? failures + ' FAILED' : 'all match'}  [${((Date.now() - t0) / 1000).toFixed(1)}s]`);
}

// ---------- 0. the card runs anything at all, and the hashes on their own ----------
if (which === 'all' || which === 'hash') {
  const { found: hf } = await run(helloPipe, [0, 0, 1000, 0, 0, 0, 0, 0, 0], [0], 4, 1000);
  console.log(`0. hello: ${hf[3]} of 1000 threads ran  ${hf[3] === 1000 ? 'OK' : 'WRONG'}`); if (hf[3] !== 1000) failures++;
  const items = [];
  for (let i = 0; i < 1024; i++) items.push({ x: i < 4 ? [0n, 1n, P - 1n, (1n << 256n) - 1n][i] : rnd(256), prefix: 2 + (i & 1) });
  const st = []; items.forEach(it => st.push(...toLimbs(it.x), it.prefix));
  const { out, found } = await run(hashPipe, [0, 0, items.length, 0, 0, 0, 0, 0, 0], st, items.length * 13, items.length);
  let bad = 0;
  items.forEach((it, i) => {
    const msg = new Uint8Array(33); msg[0] = it.prefix; msg.set(Buffer.from(it.x.toString(16).padStart(64, '0'), 'hex'), 1);
    const sh = sha256(msg), rp = ripemd160(sh);
    const gsh = Array.from(out.slice(i * 13, i * 13 + 8)).map(w => w.toString(16).padStart(8, '0')).join('');
    const grp = Buffer.from(new Uint32Array(out.slice(i * 13 + 8, i * 13 + 13)).buffer).toString('hex');
    if (gsh !== hex(sh) || grp !== hex(rp)) { bad++; fail(`hash of x=${it.x.toString(16)}`); }
  });
  console.log(`0. sha256 + ripemd160 alone: ${items.length} inputs incl. all-zero and all-ones, ${bad ? bad + ' FAILED' : 'all match'}, card did ${found[3]} of ${items.length}`);
  if (found[3] !== items.length) failures++;
}

// ---------- reference derivation ----------
function ref(k) {
  const pub = secp.getPublicKey(k.toString(16).padStart(64, '0'), true);
  const sh = sha256(pub); const rp = ripemd160(sh);
  return { x: BigInt('0x' + hex(pub.slice(1))), prefix: pub[0], sha: hex(sh), h160: hex(rp) };
}
function gpuRecord(out, idx) {
  const o = idx * 22;
  const x = fromLimbs(out, o);
  const prefix = out[o + 8];
  const sha = Array.from(out.slice(o + 9, o + 17)).map(w => w.toString(16).padStart(8, '0')).join('');
  const h160 = Buffer.from(new Uint32Array(out.slice(o + 17, o + 22)).buffer).toString('hex'); // little-endian words
  return { x, prefix, sha, h160 };
}
function compare(label, keys, out) {
  let bad = 0;
  keys.forEach((k, i) => {
    const r = ref(k), g = gpuRecord(out, i);
    if (g.x !== r.x) { bad++; fail(`${label} key ${k.toString(16)}: pubkey x differs`); return; }
    if (g.prefix !== r.prefix) { bad++; fail(`${label} key ${k.toString(16)}: prefix ${g.prefix} vs ${r.prefix}`); return; }
    if (g.sha !== r.sha) { bad++; fail(`${label} key ${k.toString(16)}: sha256 differs`); return; }
    if (g.h160 !== r.h160) { bad++; fail(`${label} key ${k.toString(16)}: hash160 ${g.h160} vs ${r.h160}`); return; }
  });
  return bad;
}

// ---------- 2. one key per thread: solved puzzles, edges, random ----------
if (which === 'all' || which === 'keys') {
  const solved = { 1: 0x1n, 2: 0x3n, 3: 0x7n, 4: 0x8n, 5: 0x15n }; // puzzles 1-5, as already checked in check.html
  const keys = [...Object.values(solved), 1n << 70n, (1n << 71n) - 1n, (1n << 70n) + 1n, 0xffffffffn, 1n << 32n, N - 1n, N - 2n, (N - 1n) / 2n];
  while (keys.length < 512) keys.push((1n << 70n) + rnd(70));   // inside puzzle 71's range
  while (keys.length < 768) { const k = rnd(256); if (k > 0n && k < N) keys.push(k); } // anywhere on the curve
  const starts = keys.flatMap(toLimbs);
  const t0 = Date.now();
  const { out, found: kf } = await run(sweepPipe, [1, 1, keys.length, 0, 0, 0, 0, 0, 0], starts, keys.length * 22, keys.length);
  if (kf[3] !== keys.length) fail(`keys: card did ${kf[3]} of ${keys.length}`);
  const bad = compare('single', keys, out);
  // puzzle 1's real, well-known address, as an anchor to the outside world
  const p1 = gpuRecord(out, 0).h160;
  console.log(`2. keys -> hash160: ${keys.length} keys (5 solved puzzles, ${8} edge cases, 504 inside the #71 range, 256 anywhere), ${bad ? bad + ' FAILED' : 'all match'}  [${((Date.now() - t0) / 1000).toFixed(1)}s]`);
  console.log(`   puzzle 1 hash160 from GPU: ${p1}  (1BgGZ9tcN4rm9KBzDn7KprQz87SZ26SAMH is 751e76e8199196d454941c45d1b3a323f1433bd6)  ${p1 === '751e76e8199196d454941c45d1b3a323f1433bd6' ? 'MATCH' : 'MISMATCH'}`);
  if (p1 !== '751e76e8199196d454941c45d1b3a323f1433bd6') failures++;
}

// ---------- 3. walking: start + G, start + 2G, ... with a planted target ----------
if (which === 'all' || which === 'walk') {
  const threads = 64, count = 32;
  const base = (1n << 70n) + rnd(69);
  const keys = []; const starts = [];
  for (let t = 0; t < threads; t++) { starts.push(...toLimbs(base + BigInt(t * count))); for (let j = 0; j < count; j++) keys.push(base + BigInt(t * count + j)); }
  const plantedOffset = 1234; // = thread 38, step 18
  const target = Buffer.from(ref(base + BigInt(plantedOffset)).h160, 'hex');
  const tw = Array.from(new Uint32Array(target.buffer, target.byteOffset, 5));
  const t0 = Date.now();
  const { out, found } = await run(sweepPipe, [count, 1, threads, 0, ...tw], starts, threads * count * 22, threads);
  if (found[3] !== threads * count) fail(`walk: card did ${found[3]} of ${threads * count}`);
  const bad = compare('walk', keys, out);
  const hitOk = found[0] === 1 && found[1] * count + found[2] === plantedOffset;
  console.log(`3. walking ${threads} threads x ${count} steps = ${keys.length} consecutive keys, ${bad ? bad + ' FAILED' : 'all match'}  [${((Date.now() - t0) / 1000).toFixed(1)}s]`);
  console.log(`   planted key at offset ${plantedOffset}: ${found[0] ? `found at thread ${found[1]}, step ${found[2]} = offset ${found[1] * count + found[2]}` : 'NOT FOUND'}  ${hitOk ? 'CORRECT' : 'WRONG'}`);
  if (!hitOk) failures++;
  // and a run where the target is absent must report nothing
  const { found: f2 } = await run(sweepPipe, [count, 0, threads, 0, 1, 2, 3, 4, 5], starts, 4, threads);
  console.log(`   same walk, target not in it: ${f2[0] === 0 ? 'correctly reports nothing' : 'FALSE ALARM'}`);
  if (f2[0] !== 0 || f2[3] !== threads * count) failures++;
}

// (the batched sweep is now tested through the engine: see engine-test.mjs)

// ---------- 5. rough speed on whatever device this is ----------
if (which === 'speed') {
  const threads = 256, count = 256, st = [];
  for (let i = 0; i < threads; i++) st.push(...toLimbs((1n << 70n) + rnd(69)));
  for (const ep of ['sweep']) {
    const r = await run(pipe(ep), [count, 0, threads, 0, 1, 2, 3, 4, 5], st, 4, threads);
    const t0 = Date.now();
    const r2 = await run(pipe(ep), [count, 0, threads, 0, 1, 2, 3, 4, 5], st, 4, threads);
    const secs = (Date.now() - t0) / 1000;
    console.log(ep.padEnd(8), r2.found[3] === threads * count ? 'did all' : 'SHORT', Math.round(threads * count / secs).toLocaleString('en-US').padStart(10), 'keys a second');
  }
}

console.log(failures ? `\n${failures} FAILURE(S)` : '\nALL PASSED');
process.exit(failures ? 1 : 0);
