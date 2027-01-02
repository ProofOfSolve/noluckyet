// Proves the sweeper steps down to a smaller batch when the card refuses the bigger ones,
// the way a laptop card does, and that it still sweeps.
import { create, globals } from 'webgpu';
import fs from 'fs'; import vm from 'vm';
Object.assign(globalThis, globals);
const DIR = process.argv[2] || new URL('../../public', import.meta.url).pathname;
const ctx = { navigator: { gpu: create([]) }, performance, console, setTimeout, clearTimeout, Promise, BigInt, Math, Number, String, Array, Object, JSON,
  Uint8Array, Uint32Array, Error, WeakMap, Date, fetch: async () => ({ status: 200, json: async () => ({}) }),
  GPUBufferUsage, GPUMapMode, GPUShaderStage };
ctx.window = ctx; vm.createContext(ctx);
for (const f of ['sweep-core.js', 'gpu-shader.js', 'engine.js', 'sweeper.js']) vm.runInContext(fs.readFileSync(`${DIR}/lib/${f}`, 'utf8'), ctx);
const E = ctx.NoLuckEngine;
const adapter = await ctx.navigator.gpu.requestAdapter(); const device = await adapter.requestDevice();

// Stand in for a card that refuses any routine needing more than `limit` bytes, as the laptop's does.
let tried = [];
const real = E.create;
function pretendLimit(limit) {
  E.create = async function (opts) {
    tried.push(opts.batch);
    const bytes = opts.batch * 32 + 192;                       // what that routine's working values need
    if (bytes > limit) throw new Error('the graphics card refused the engine: 64: The combined byte size of all variables in this function exceeds ' + limit + ' bytes');
    return real(opts);
  };
}
let bad = 0;
for (const [limit, want] of [[8192, 128], [4096, 64], [99999, 256]]) {
  tried = []; pretendLimit(limit);
  const sw = ctx.NoLuckSweeper.create({ player: 'a'.repeat(32), name: 'test', gpu: async () => ({ device }), emit: () => {}, save: () => {} });
  let got = null, err = null;
  try { await sw.start({}); got = sw._tuning().batch; } catch (e) { err = e.message; }
  try { await sw.stop(); } catch (e) {}
  const ok = got === want;
  console.log(`card limit ${String(limit).padStart(5)} bytes: tried ${tried.join(', ')} -> settled on ${got || 'nothing (' + err + ')'} ${ok ? '' : '  EXPECTED ' + want}`);
  if (!ok) bad++;
}
E.create = real;
console.log(bad ? `\n${bad} FAILED` : '\nALL PASSED');
process.exit(bad ? 1 : 0);
