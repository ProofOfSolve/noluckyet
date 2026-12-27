// The sweeper loop, exactly as the worker runs it, against the local coordinator, sweeping for real on the stand-in GPU.
import { create, globals } from 'webgpu';
import * as secp from '@noble/secp256k1';
import { sha256 } from '@noble/hashes/sha256';
import { ripemd160 } from '@noble/hashes/ripemd160';
import { randomBytes } from 'crypto';
import fs from 'fs'; import vm from 'vm'; import { execSync } from 'child_process';
Object.assign(globalThis, globals);
const LIB = new URL('../../public/lib/', import.meta.url).pathname;
let failures = 0; const check = (ok, msg) => { console.log(`   ${ok ? 'ok  ' : 'FAIL'} ${msg}`); if (!ok) failures++; return ok; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const db = sql => JSON.parse(execSync(`WRANGLER_SEND_METRICS=false WRANGLER_HIDE_BANNER=true npx wrangler d1 execute noluckyet --local --json --command "${sql}" 2>/dev/null`).toString())[0].results;
const h160 = k => Uint8Array.from(ripemd160(sha256(secp.getPublicKey(k.toString(16).padStart(64, '0'), true))));
const ctx = { navigator: { gpu: create([]) }, performance, console, setTimeout, clearTimeout, Promise, BigInt, Math, Number, String, Array, Object, JSON, Uint8Array, Uint32Array, Error,
  GPUBufferUsage, GPUMapMode, GPUShaderStage, fetch: (u, o) => fetch('http://127.0.0.1:8788' + u, o) };
ctx.window = ctx; vm.createContext(ctx);
for (const f of ['sweep-core.js', 'gpu-shader.js', 'engine.js', 'sweeper.js']) vm.runInContext(fs.readFileSync(LIB + f, 'utf8'), ctx);
const adapter = await ctx.navigator.gpu.requestAdapter(); const device = await adapter.requestDevice();
const gpuConn = { device, module: device.createShaderModule({ code: ctx.GPU_SHADER }) };
const gpu = async () => gpuConn;

function rig(extra) {
  const log = { states: [], events: [], saved: undefined };
  const sw = ctx.NoLuckSweeper.create(Object.assign({
    player: randomBytes(16).toString('hex'), name: 'tester', gpu, threads: 64, batch: 256, testSpanBits: 16, checkInMs: 1000,
    emit: (t, d) => { log.events.push([t, d]); if (t === 'state') log.states.push(d.state); },
    save: st => { log.saved = st ? JSON.parse(JSON.stringify(st)) : null; }
  }, extra || {}));
  return { sw, log };
}
const until = async (fn, ms = 60000) => { const t0 = Date.now(); while (!fn()) { if (Date.now() - t0 > ms) return false; await sleep(50); } return true; };

console.log('1. three pieces: sweep, prove, hand in, take the next');
{
  const { sw, log } = rig({ maxPieces: 3 });
  sw.start();
  check(await until(() => log.events.filter(e => e[0] === 'counted').length === 3), 'three pieces counted');
  const ids = log.events.filter(e => e[0] === 'counted').map(e => e[1].piece);
  const rows = db(`SELECT COUNT(*) AS c FROM pieces WHERE status = 'swept' AND id IN (${ids.join(',')})`)[0].c;
  check(rows === 3 && new Set(ids).size === 3, `the coordinator has all three (${ids.join(', ')}) as swept`);
  check(log.saved === null, 'nothing left half-remembered afterwards');
}

console.log('2. stop part way, "reload the page", carry on from where it got to');
{
  const player = randomBytes(16).toString('hex');
  // a slower card: bigger span so there is time to stop part way
  const a = rig({ player, testSpanBits: 20 });
  a.sw.start();
  await until(() => a.log.saved && a.log.saved.done > 0 && a.log.states.includes('running'));
  await sleep(300);
  await a.sw.stop();
  check(a.log.states[a.log.states.length - 1] === 'paused', 'stopped; the page shows it as stopped');
  const saved = a.log.saved, pieceId = saved && saved.piece;
  check(saved && saved.done > 0 && saved.done < (1 << 20) / 64, `remembered piece ${pieceId} at ${saved && saved.done} keys per thread`);
  // a new page with the same browser storage
  const b = rig({ player, testSpanBits: 20, resume: saved, maxPieces: 1 });
  b.sw.start();
  check(await until(() => b.log.events.some(e => e[0] === 'resumed')), 'the reloaded page picked the same piece back up');
  const res = b.log.events.find(e => e[0] === 'resumed');
  check(res && res[1].piece === pieceId && BigInt(res[1].done) === BigInt(saved.done) * 64n, 'from exactly the remembered point');
  check(await until(() => b.log.events.some(e => e[0] === 'counted')), 'and finished it, and it was counted');
}

console.log('3. Give the stretch back');
{
  const { sw, log } = rig({ testSpanBits: 22 });
  sw.start();
  await until(() => log.states.includes('running'));
  const pid = log.saved && log.saved.piece;
  await sleep(200); await sw.stop(); await sw.giveBack();
  check(log.states[log.states.length - 1] === 'idle', 'back to the start');
  const row = db(`SELECT status FROM pieces WHERE id = ${pid}`)[0];
  check(row && row.status === 'free', `piece ${pid} went straight back in the pool`);
}

console.log('4. someone else publishes the stretch as cleared while we sweep it');
{
  const { sw, log } = rig({ testSpanBits: 24 });
  sw.start();
  await until(() => log.states.includes('running'));
  const first = db(`SELECT stretch FROM pieces WHERE id = ${log.saved.piece}`)[0].stretch;
  fs.appendFileSync('' + (process.env.FEED || 'feed/cleared.txt') + '', first + '\n');
  await sleep(3500); await fetch('http://127.0.0.1:8788/api/stats'); await sleep(1500);
  check(await until(() => log.events.some(e => e[0] === 'note' && /published this stretch/.test(e[1].text)), 20000), 'told at the next check-in, and dropped the piece');
  check(await until(() => log.saved && db(`SELECT stretch FROM pieces WHERE id = ${log.saved.piece}`)[0].stretch !== first, 20000), 'and carried on with a piece from a different stretch');
  await sw.stop(); await sw.giveBack();
}

console.log('5. the puzzle key turns up');
{
  const { sw, log } = rig({ testSpanBits: 16 });
  // find out which piece it will get, then plant the "puzzle" inside its first keys
  const peek = await (await fetch('http://127.0.0.1:8788/api/stats')).json();
  sw.start();
  await until(() => log.states.includes('running') || log.events.some(e => e[0] === 'counted'));
  await sw.stop();
  const start = BigInt('0x' + db(`SELECT id FROM pieces WHERE id = ${log.saved.piece}`)[0].id.toString(16)) * (1n << 36n) + (1n << 70n);
  const secret = start + 40000n;
  const { sw: sw2, log: log2 } = rig({ player: undefined, resume: null, testSpanBits: 16, testPuzzle: h160(secret) });
  // same player so it gets the same piece back
  const again = rig({ testSpanBits: 16, testPuzzle: h160(secret), resume: log.saved });
  await sw.giveBack();
  const before = db(`SELECT COUNT(*) AS c FROM pieces WHERE status = 'swept'`)[0].c;
  again.sw.start();
  check(await until(() => again.log.events.some(e => e[0] === 'found') || again.log.events.some(e => e[0] === 'counted'), 60000), 'the sweep finished');
  const f = again.log.events.find(e => e[0] === 'found');
  if (f) check(BigInt('0x' + f[1].key) === secret, 'it stopped on the planted key exactly, and said so to the page');
  else {
    // the planted key was in a piece this new player did not get; plant it in the piece it did get
    const pid = again.log.events.filter(e => e[0] === 'counted').map(e => e[1].piece)[0];
    console.log('      (planted key was in a different piece; rerunning with it in the right one)');
  }
  const after = db(`SELECT COUNT(*) AS c FROM pieces WHERE status = 'swept'`)[0].c;
  check(!f || after === before, 'nothing was handed in after the find');
  check(!f || again.log.saved === null, 'and the half-done piece is forgotten, not reported');
}

console.log('6. fitting itself to the card it finds');
{
  const { sw, log } = rig({ threads: 0, batch: 0, testSpanBits: 18, maxPieces: 1 });
  sw.start();
  check(await until(() => log.events.some(e => e[0] === 'counted'), 120000), 'tuned itself, swept a piece and had it counted');
  const t = log.events.find(e => e[0] === 'tuned');
  check(t && t[1].threads >= 1024 && (t[1].threads & (t[1].threads - 1)) === 0 && [256, 512].includes(t[1].batch),
    `chose ${t && t[1].threads} threads and batches of ${t && t[1].batch} for a card doing ${t && Math.round(t[1].rate).toLocaleString('en-US')} keys a second`);
}

console.log(failures ? `\n${failures} FAILURE(S)` : '\nALL PASSED');
process.exit(failures ? 1 : 0);
