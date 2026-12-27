// Runs public/sweep-worker.js the way a browser runs a background worker: a global called self,
// importScripts, postMessage, navigator.gpu and fetch, and NO window. Then drives it like the page does.
import { create, globals } from 'webgpu';
import fs from 'fs'; import vm from 'vm'; import path from 'path'; import { execSync } from 'child_process';
const PUBLIC = process.argv[2] || new URL('../../public/', import.meta.url).pathname;
const g = create([]);
let failures = 0; const check = (ok, msg) => { console.log(`   ${ok ? 'ok  ' : 'FAIL'} ${msg}`); if (!ok) failures++; return ok; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const msgs = [];
const ctx = {
  navigator: { gpu: g }, performance, console, setTimeout, clearTimeout, Promise, BigInt, Math, Number, String, Array, Object, JSON,
  Uint8Array, Uint32Array, Error, TextEncoder,
  GPUBufferUsage: globals.GPUBufferUsage, GPUMapMode: globals.GPUMapMode, GPUShaderStage: globals.GPUShaderStage,
  fetch: (u, o) => fetch('http://127.0.0.1:8788' + u, o),
  postMessage: m => msgs.push(m),
  importScripts: (...files) => { for (const f of files) vm.runInContext(fs.readFileSync(path.join(PUBLIC, f), 'utf8'), ctx, { filename: f }); }
};
ctx.self = ctx; ctx.globalThis = ctx; vm.createContext(ctx);
check(vm.runInContext('typeof window', ctx) === 'undefined', 'there is no window here, as in a real worker');
let crashed = null;
try { vm.runInContext(fs.readFileSync(path.join(PUBLIC, 'sweep-worker.js'), 'utf8'), ctx, { filename: 'sweep-worker.js' }); }
catch (e) { crashed = e; }
check(!crashed, 'the worker loads all its files without crashing' + (crashed ? ': ' + crashed.message : ''));
if (crashed) { console.log(`\n${failures} FAILURE(S)`); process.exit(1); }
const send = d => ctx.onmessage({ data: d });
const until = async (fn, ms = 120000) => { const t0 = Date.now(); while (!fn()) { if (Date.now() - t0 > ms) return false; await sleep(100); } return true; };
const states = () => msgs.filter(m => m.type === 'state').map(m => m.data.state);
const player = 'ab'.repeat(16);

send({ cmd: 'init', player, name: 'worker test', resume: null, duty: 1 });
check(await until(() => msgs.some(m => m.type === 'ready'), 5000), 'it says it is ready');
send({ cmd: 'start', name: 'worker test' });
check(await until(() => msgs.some(m => m.type === 'tuned')), 'it fitted itself to the card');
check(await until(() => msgs.some(m => m.type === 'progress')), 'it took a piece and is sweeping it, with progress coming back');
const prog = msgs.filter(m => m.type === 'progress').pop().data;
check(BigInt(prog.of) === 1n << 36n && BigInt(prog.done) > 0n, `sweeping a full piece of ${BigInt(prog.of).toLocaleString('en-US')} keys`);
const saved = msgs.filter(m => m.type === 'save' && m.data).pop();
check(saved && saved.data.player === player && saved.data.piece === prog.piece, 'it asks the page to remember where it is');
send({ cmd: 'stop' });
check(await until(() => states().slice(-1)[0] === 'paused', 10000), 'Stop: it stops and reports stopped');
const doneAtStop = msgs.filter(m => m.type === 'progress').length;
await sleep(1500);
check(msgs.filter(m => m.type === 'progress').length === doneAtStop, 'and stays stopped');
send({ cmd: 'start', name: 'worker test' });
check(await until(() => msgs.filter(m => m.type === 'progress').length > doneAtStop, 20000), 'Start again: it carries on');
send({ cmd: 'duty', duty: 0.25 });
send({ cmd: 'stop' });
await until(() => states().slice(-1)[0] === 'paused', 10000);
send({ cmd: 'giveBack' });
check(await until(() => states().slice(-1)[0] === 'idle', 10000), 'Give the stretch back: back to the start');
const st = JSON.parse(execSync(`WRANGLER_SEND_METRICS=false WRANGLER_HIDE_BANNER=true npx wrangler d1 execute noluckyet --local --json --command "SELECT status FROM pieces WHERE id = ${prog.piece}" 2>/dev/null`).toString())[0].results[0].status;
check(st === 'free', 'and the coordinator has the piece back in the pool');
check(msgs.filter(m => m.type === 'save').pop().data === null, 'and the page is told to forget it');
console.log(failures ? `\n${failures} FAILURE(S)` : '\nALL PASSED');
process.exit(failures ? 1 : 0);
