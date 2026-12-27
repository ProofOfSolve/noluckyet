// Runs gpu-test.html's own inline script in Node, with the software GPU standing in for the browser's.
import { create, globals } from 'webgpu';
import fs from 'fs'; import vm from 'vm';
Object.assign(globalThis, globals);
const mode = process.argv[2] || 'normal';
if (mode === 'refuse64') {        // a card that will not take 64 per group
  const orig = GPUDevice.prototype.createComputePipelineAsync;
  GPUDevice.prototype.createComputePipelineAsync = function (d) {
    if ((d.compute.constants || {}).WG >= 64) return Promise.reject(new Error('simulated: too many threads for this pipeline'));
    return orig.call(this, d);
  };
}
if (mode === 'compilercrash') {   // what happened on the Mac the second time, but only for the full sweep
  const orig = GPUDevice.prototype.createComputePipelineAsync;
  GPUDevice.prototype.createComputePipelineAsync = function (d) {
    if (d.compute.entryPoint === 'sweep') return Promise.reject(new Error('Error creating pipeline state Compilation failed due to an interrupted connection: XPC_ERROR_CONNECTION_INTERRUPTED. - While initializing'));
    return orig.call(this, d);
  };
}
if (mode === 'dropped') {         // what happened on the Mac: the work silently never runs
  GPUQueue.prototype.submit = function () {};
}
console.log('=== simulation:', mode);
const lines = {};
const doc = { getElementById: id => ({ appendChild: d => (lines[id] ||= []).push(d.innerHTML.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()),
  style: {}, set textContent(t) { lines.verdict = [t]; } }), createElement: () => ({}) };
const ctx = { window: {}, document: doc, setTimeout, navigator: { gpu: create([]) }, crypto: globalThis.crypto, performance, console,
  GPUBufferUsage, GPUMapMode, GPUShaderStage, Error, Uint8Array, Uint32Array, BigInt, Math, Number, String, Array, Promise, setTimeout };
ctx.window = ctx; vm.createContext(ctx);
vm.runInContext(fs.readFileSync('site/lib/sweep-core.js', 'utf8'), ctx);
vm.runInContext(fs.readFileSync('site/lib/gpu-shader.js', 'utf8'), ctx);
vm.runInContext(fs.readFileSync('site/lib/engine.js', 'utf8'), ctx);
let page = fs.readFileSync('site/gpu-test.html', 'utf8');
let script = page.split('<script>')[1].split('</script>')[0];
script = script.split('cThreads = 16384').join('cThreads = 8192').split('var TH0 = 16384').join('var TH0 = 256').split('[32768, 65536]').join('[512, 1024]');   // software GPU is slow; the page logic is the same
await vm.runInContext(script, ctx);
await new Promise(r => setTimeout(r, 200));
for (const [k, v] of Object.entries(lines)) { console.log(`[${k}]`); v.forEach(x => console.log('   ' + x)); }
process.exit(0);
