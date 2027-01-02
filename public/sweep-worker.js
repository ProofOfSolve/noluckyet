/* No Luck Yet — the sweep runs here, in a background worker, so a hidden or minimised window
 * cannot slow it down. The page only sends commands and shows what this reports. */
importScripts('lib/sweep-core.js?v=8d02be62', 'lib/gpu-shader.js?v=c530d3bd', 'lib/engine.js?v=fd152963', 'lib/sweeper.js?v=59178794');

// One connection to the graphics card, renewed if the card is lost (it usually is after sleep).
var gpuState = null;
async function gpu(fresh) {
  if (gpuState && !gpuState.lost && !fresh) return gpuState;
  if (gpuState && !gpuState.lost) { try { gpuState.device.destroy(); } catch (e) {} }
  if (!self.navigator || !navigator.gpu) throw new Error('this browser has no WebGPU');
  var adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) throw new Error('the browser would not hand over the graphics card');
  var device = await adapter.requestDevice();
  // No shader is built here: the engine builds one per batch size, carrying only the routine it uses.
  var st = { device: device, lost: false };
  device.lost.then(function () { st.lost = true; });
  gpuState = st;
  return st;
}

var sweeper = null;
function send(type, data) { postMessage({ type: type, data: data }); }

self.onmessage = function (ev) {
  var m = ev.data || {};
  if (m.cmd === 'init') {
    sweeper = NoLuckSweeper.create({
      player: m.player, name: m.name, resume: m.resume, gpu: gpu,
      emit: send, save: function (st) { send('save', st); }
    });
    sweeper.setDuty(m.duty || 1);
    send('ready', {});
    return;
  }
  if (!sweeper) return;
  if (m.cmd === 'start') sweeper.start({ name: m.name });
  else if (m.cmd === 'stop') sweeper.stop();
  else if (m.cmd === 'giveBack') sweeper.giveBack();
  else if (m.cmd === 'duty') sweeper.setDuty(m.duty);
};
