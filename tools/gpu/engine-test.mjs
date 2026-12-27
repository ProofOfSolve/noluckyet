// Drives public/lib/engine.js exactly as the site will, on whatever WebGPU device is here,
// and checks every key against the @noble reference library directly.
import { create, globals } from 'webgpu';
import * as secp from '@noble/secp256k1';
import { sha256 } from '@noble/hashes/sha256';
import { ripemd160 } from '@noble/hashes/ripemd160';
import { randomBytes } from 'crypto';
import fs from 'fs'; import vm from 'vm';
Object.assign(globalThis, globals);
const DIR = process.argv[2] || 'site';
const mode = process.argv[3] || 'normal';
if (mode === 'dropped') GPUQueue.prototype.submit = function () {};          // the card silently skips work
const ctx = { navigator: { gpu: create([]) }, performance, console, setTimeout, Promise, BigInt, Math, Number, String, Array, Uint8Array, Uint32Array, Error,
  GPUBufferUsage, GPUMapMode, GPUShaderStage };
ctx.window = ctx; vm.createContext(ctx);
for (const f of ['sweep-core.js', 'gpu-shader.js', 'engine.js']) vm.runInContext(fs.readFileSync(`${DIR}/lib/${f}`, 'utf8'), ctx);
const S = ctx.Sweep, E = ctx.NoLuckEngine;
const R0 = 1n << 70n, R1 = (1n << 71n) - 1n;
const h160 = k => Buffer.from(ripemd160(sha256(secp.getPublicKey(k.toString(16).padStart(64, '0'), true))));
const rnd = bits => BigInt('0x' + randomBytes(Math.ceil(bits / 8)).toString('hex')) & ((1n << BigInt(bits)) - 1n);
let failures = 0; const fail = m => { failures++; console.log('   FAIL:', m); };
const check = (ok, msg) => { if (!ok) fail(msg); return ok; };

const adapter = await ctx.navigator.gpu.requestAdapter(); const device = await adapter.requestDevice();
const module = device.createShaderModule({ code: ctx.GPU_SHADER });

if (mode === 'dropped') {
  try {
    const e = await E.create({ batch: 64, threads: 64, device, module });
    await e.load(R0, 256);
    fail('engine accepted a card that did no work');
  } catch (err) { console.log('dropped work: engine refused to continue —', String(err.message).slice(0, 80)); }
  process.exit(failures ? 1 : 0);
}

for (const B of ctx.GPU_BATCHES) {
  const t0 = Date.now();
  const threads = 16, kpt = 4 * B;
  // 1. every key, across two bursts, at both ends of the range
  let bad = 0, total = 0;
  for (const startKey of [R0, R1 + 1n - BigInt(threads * kpt)]) {
    const e = await E.create({ batch: B, threads, device, module, recordWords: threads * 2 * B * 22 });
    await e.load(startKey, kpt);
    e.setTarget(new Uint8Array(20));
    for (let b = 0; b < 2; b++) {
      const r = await e.burst(2 * B, true);
      check(!r.error, `B${B} burst ${b}: ${r.error}`);
      for (let t = 0; t < threads; t++) for (let j = 0; j < 2 * B; j++) {
        const key = startKey + BigInt(t * kpt + b * 2 * B + j);
        const o = (t * 2 * B + j) * 22 + 17;
        const got = Buffer.from(new Uint32Array(r.out.slice(o, o + 5)).buffer).toString('hex');
        total++; if (got !== h160(key).toString('hex')) bad++;
      }
    }
    check(await e.storedKey(0) === startKey + BigInt(4 * B), `B${B}: thread 0 not where it should be after two bursts`);
    check(await e.storedKey(threads - 1) === startKey + BigInt((threads - 1) * kpt + 4 * B), `B${B}: last thread not where it should be`);
    e.destroy();
  }
  check(bad === 0, `B${B}: ${bad} of ${total} keys disagree across bursts`);

  // 2. hidden keys at awkward spots: batch edges, the hand-over between bursts, a thread's last key, the stretch's last key
  const spots = [[0, 0], [0, 1], [0, B - 1], [0, B], [0, 2 * B - 1], [3, 2 * B], [3, 2 * B + 1], [5, kpt - 1], [threads - 1, kpt - 1]];
  let spotBad = [];
  const base = R0 + rnd(69);
  const e = await E.create({ batch: B, threads, device, module });
  for (const [t, j] of spots) {
    const key = base + BigInt(t * kpt + j);
    await e.load(base, kpt); e.setTarget(h160(key));
    let hit = null;
    for (let b = 0; b < 4 && !hit; b++) { const r = await e.burst(B, false); if (r.hit) hit = r; }
    if (!hit || hit.key !== key || !hit.confirmed) spotBad.push(`${t}:${j}`);
  }
  // 3. the run loop, with its own burst sizes, finds the stretch's very last key and confirms it
  const lastKey = base + BigInt(threads * kpt - 1);
  await e.load(base, kpt); e.setTarget(h160(lastKey));
  let foundKey = null;
  let runErr = '';
  const outcome = await e.run({ onFound: k => { foundKey = k; }, onError: m => { runErr = m; } });
  check(outcome === 'found' && foundKey === lastKey, `B${B}: run loop ${outcome}, key ${foundKey} ${runErr}`);
  // 4. a match is never announced on the card's word alone
  check(e.confirm(lastKey) === true && e.confirm(lastKey - 1n) === false, `B${B}: confirm() wrong`);
  e.destroy();
  check(spotBad.length === 0, `B${B}: hidden keys missed at ${spotBad.join(' ')}`);
  console.log(`batches of ${String(B).padStart(3)}: ${total.toLocaleString('en-US')} keys across bursts at both ends of the range ${bad ? 'FAILED' : 'all match'}; ` +
    `${spots.length} hidden keys ${spotBad.length ? 'MISSED ' + spotBad.join(' ') : 'all found exactly'}; run loop found the last key: ${foundKey === lastKey ? 'yes' : 'NO'}  [${((Date.now() - t0) / 1000).toFixed(1)}s]`);
}

// 6. check keys: found without stopping, handed back exactly; the puzzle still stops it;
//    and a match the reference code does not confirm stops everything
{
  const B = 256, threads = 64, kpt = 4096, base = R0 + rnd(69), total = threads * kpt;
  const e = await E.create({ batch: B, threads, device, module });
  const spots = [Number(rnd(17)) % total, Number(rnd(17)) % total, total - 1];
  const checkKeys = spots.map(o => base + BigInt(o));
  await e.load(base, kpt); e.setTargets(new Uint8Array(20), checkKeys.map(h160));
  const seen = [];
  let out = await e.run({ onProof: (n, k) => seen.push([n, k]) });
  const pf = e.proofs();
  const allBack = [1, 2, 3].every(n => pf[n] === checkKeys[n - 1]);
  check(out === 'done' && allBack && seen.length === 3, `check keys: outcome ${out}, got ${JSON.stringify(Object.keys(pf))}`);
  console.log(`check keys: ran to the end of the piece (${out}), all three handed back exactly: ${allBack ? 'yes' : 'NO'}`);

  const puzzleKey = base + BigInt(Number(rnd(17)) % total);
  await e.load(base, kpt); e.setTargets(h160(puzzleKey), checkKeys.map(h160));
  let got = null; out = await e.run({ onFound: k => { got = k; } });
  check(out === 'found' && got === puzzleKey, `puzzle among check keys: ${out}`);
  console.log(`puzzle key among check keys: stopped on it exactly: ${got === puzzleKey ? 'yes' : 'NO'}`);

  // a card that "finds" something the reference code disagrees with
  const realS = ctx.Sweep;
  ctx.Sweep = Object.assign({}, Object.fromEntries(Object.keys(realS).map(k => [k, realS[k]])), {
    keyToHash160: k => { const h = realS.keyToHash160(k); if (k === checkKeys[0]) { const c = new Uint8Array(h); c[0] ^= 1; return c; } return h; } });
  const liar = await E.create({ batch: B, threads, device, module });
  ctx.Sweep = realS;
  await liar.load(base, kpt); liar.setTargets(new Uint8Array(20), checkKeys.map(h160));
  let msg = ''; out = await liar.run({ onError: m => { msg = m; } });
  liar.destroy();
  check(out === 'error' && /does not confirm/.test(msg), `unconfirmed match: ${out} ${msg}`);
  console.log(`a match the reference code does not confirm: engine stops and says so: ${out === 'error' ? 'yes' : 'NO'}`);
  e.destroy();
}

// 7. resuming a stretch part way (a reloaded page): exactly the remaining keys, and a hidden key in them
{
  const B = 256, threads = 32, kpt = 8 * B, base = R0 + rnd(69), done = 3 * B;
  const e = await E.create({ batch: B, threads, device, module, recordWords: threads * (kpt - done) * 22 });
  await e.load(base, kpt, done); e.setTarget(new Uint8Array(20));
  const r = await e.burst(kpt - done, true);
  let bad = 0;
  for (let t = 0; t < threads; t++) for (let j = 0; j < kpt - done; j++) {
    const key = base + BigInt(t * kpt + done + j), o = (t * (kpt - done) + j) * 22 + 17;
    if (Buffer.from(new Uint32Array(r.out.slice(o, o + 5)).buffer).toString('hex') !== h160(key).toString('hex')) bad++;
  }
  check(!r.error && bad === 0 && await e.storedKey(5) === base + BigInt(5 * kpt + kpt), `resume part way: ${bad} keys wrong`);
  const inSkipped = base + BigInt(7 * kpt + 10), inRest = base + BigInt(7 * kpt + done + 10);
  await e.load(base, kpt, done); e.setTarget(h160(inSkipped));
  check(await e.run({}) === 'done', 'a key in the part already swept is not looked for again');
  await e.load(base, kpt, done); e.setTarget(h160(inRest)); let k = null;
  check(await e.run({ onFound: x => { k = x; } }) === 'found' && k === inRest, 'a key in the remaining part is found exactly');
  console.log(`resuming part way: sweeps exactly the remaining keys (${bad ? 'FAILED' : 'all match'}), skips the swept part, finds a key in the rest`);
  e.destroy();
}

// 5. stop, stay stopped, resume, and the speed setting
{
  const B = ctx.GPU_BATCHES[ctx.GPU_BATCHES.length - 2], threads = 256, kpt = 1 << 24;
  const e = await E.create({ batch: B, threads, device, module });
  const startKey = R0 + rnd(60);
  await e.load(startKey, kpt); e.setTarget(new Uint8Array(20));
  const p = e.run({});
  await new Promise(r => setTimeout(r, 1500));
  const t0 = performance.now(); await e.stop(); const idleMs = performance.now() - t0;
  const done1 = e.keysDone();
  await new Promise(r => setTimeout(r, 500));
  check(e.keysDone() === done1 && !e.isRunning(), 'kept going after stop');
  const perThreadDone = done1 / BigInt(threads);
  check(await e.storedKey(0) === startKey + perThreadDone, 'thread 0 is not exactly where it stopped');
  check(await e.storedKey(threads - 1) === startKey + BigInt((threads - 1) * kpt) + perThreadDone, 'last thread is not exactly where it stopped');
  e.run({}); await new Promise(r => setTimeout(r, 800)); await e.stop();
  check(e.keysDone() > done1, 'did not resume');
  check(await e.storedKey(0) === startKey + e.keysDone() / BigInt(threads), 'resume did not carry on from the right key');
  console.log(`stop: idle ${idleMs.toFixed(0)} ms after asking; stayed stopped; every thread exactly where it left off; resumed from there`);
  // speed setting: half duty should leave the card idle about half the time
  e.setDuty(0.5); const b0 = e.busySeconds(), w0 = performance.now();
  e.run({}); await new Promise(r => setTimeout(r, 2000)); await e.stop();
  const frac = (e.busySeconds() - b0) / ((performance.now() - w0) / 1000);
  check(frac > 0.3 && frac < 0.65, `half speed setting kept the card busy ${(frac * 100).toFixed(0)}% of the time`);
  console.log(`speed setting at half: card busy ${(frac * 100).toFixed(0)}% of the time`);
  e.destroy();
}
console.log(failures ? `\n${failures} FAILURE(S)` : '\nALL PASSED');
process.exit(failures ? 1 : 0);
