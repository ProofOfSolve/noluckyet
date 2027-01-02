/* No Luck Yet — the sweeping engine.
 *
 * Runs a stretch of keys on this machine's graphics card in short bursts, keeping each
 * thread's place on the card between bursts, so it can stop within one burst and resume
 * from the exact key where it stopped. Needs lib/gpu-shader.js (the tested shader and the
 * table of G..512G) and lib/sweep-core.js (the plain reference code).
 *
 * Rules it keeps:
 *  - Every burst, the card reports how many keys it really did. If that is short, the
 *    engine stops and reports an error. Ground is only counted as swept if it was swept.
 *  - A match from the card is never announced on the card's word. The reference code
 *    turns the reported key into an address first, and only a confirmed match counts.
 *  - The key is reported to the page that started the engine, and goes nowhere else.
 *
 * Targets: target 0 is the puzzle. A piece of work from the coordinator also comes with up to
 * three check keys hidden at random spots in it; the engine looks for those as well, without
 * stopping, and hands back the keys it found as proof the whole piece was swept.
 */
(function (global) {
  'use strict';

  function toLimbs(v) { var a = []; for (var i = 0; i < 8; i++) a.push(Number((v >> BigInt(32 * i)) & 0xffffffffn)); return a; }
  function fromLimbs(arr, o) { var v = 0n; for (var i = 7; i >= 0; i--) v = (v << 32n) | BigInt(arr[o + i]); return v; }
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function now() { return (global.performance || performance).now(); }

  var BURST_SECONDS = 0.15;   // each burst aims for about this long, so Stop takes effect quickly

  // The shader carries one sweep routine per batch size, and the bigger ones need a lot of room
  // for their working values. Some cards allow less room than others and refuse the whole shader
  // because of a routine we are not even using. So hand the card only the routine we asked for.
  function trimSteps(code, keep) {
    var lines = code.split('\n'), out = [], i = 0;
    while (i < lines.length) {
      var m = /^fn step(\d+)\(/.exec(lines[i]);
      if (m && Number(m[1]) !== keep) {
        var cut = out.length;                                  // drop its heading and comment too
        while (cut > 0 && /^(@compute|@workgroup_size|\/\/|\s*$)/.test(out[cut - 1])) cut--;
        out.length = cut;
        while (i < lines.length && lines[i] !== '}') i++;
        i++;
        continue;
      }
      out.push(lines[i++]);
    }
    return out.join('\n');
  }
  var modules = new WeakMap();                                 // one shader per card per batch size
  function shaderFor(device, batch) {
    var byBatch = modules.get(device);
    if (!byBatch) { byBatch = {}; modules.set(device, byBatch); }
    if (!byBatch[batch]) byBatch[batch] = device.createShaderModule({ code: trimSteps(global.GPU_SHADER, batch) });
    return byBatch[batch];
  }

  async function create(opts) {
    opts = opts || {};
    var S = global.Sweep;
    if (!S) throw new Error('lib/sweep-core.js must be loaded first');
    if (!global.GPU_SHADER) throw new Error('lib/gpu-shader.js must be loaded first');
    var batch = opts.batch || 256, threads = opts.threads || 16384;
    if (global.GPU_BATCHES.indexOf(batch) < 0) throw new Error('no batch size ' + batch);

    var gpu = (global.navigator || navigator).gpu;
    if (!gpu) throw new Error('this browser has no WebGPU');
    var device = opts.device;
    if (!device) {
      var adapter = await gpu.requestAdapter({ powerPreference: 'high-performance' });
      if (!adapter) throw new Error('the browser would not hand over the graphics card');
      device = await adapter.requestDevice();
    }
    var gpuErrors = [];
    if (!opts.device) device.onuncapturederror = function (ev) { gpuErrors.push(ev.error && ev.error.message || String(ev)); };

    var module = opts.module || device.createShaderModule({ code: global.GPU_SHADER });
    var RO = 'read-only-storage', RW = 'storage';
    var bgl = device.createBindGroupLayout({ entries: [RO, RO, RW, RW, RO, RW].map(function (t, b) {
      return { binding: b, visibility: GPUShaderStage.COMPUTE, buffer: { type: t } }; }) });
    var layout = device.createPipelineLayout({ bindGroupLayouts: [bgl] });

    // Ask for 64 threads side by side, drop to smaller groups if the card refuses.
    var wg = 0, initPipe = null, stepPipe = null, refusals = [];
    for (var size of [64, 32, 16, 8, 4, 2, 1]) {
      try {
        initPipe = await device.createComputePipelineAsync({ layout: layout, compute: { module: module, entryPoint: 'init', constants: { WG: size } } });
        stepPipe = await device.createComputePipelineAsync({ layout: layout, compute: { module: module, entryPoint: 'step' + batch, constants: { WG: size } } });
        wg = size; break;
      } catch (e) {
        var msg = String(e && e.message || e).split(' - While')[0];
        refusals.push(size + ': ' + msg);
        if (/XPC|interrupted|timed out/i.test(msg)) break;
      }
    }
    if (!wg) throw new Error('the graphics card refused the engine: ' + refusals.join(' | '));

    var U = GPUBufferUsage;
    function buf(bytes, usage) { return device.createBuffer({ size: Math.max(16, bytes), usage: usage }); }
    var recordWords = opts.recordWords || 0;
    var MAXT = 8, FOUND_WORDS = 4 + 8 * 10;
    var paramsB = buf((4 + 5 * MAXT) * 4, U.STORAGE | U.COPY_DST);
    var startsB = buf(threads * 8 * 4, U.STORAGE | U.COPY_DST);
    var outB = buf(recordWords * 4, U.STORAGE | U.COPY_SRC);
    var foundB = buf(FOUND_WORDS * 4, U.STORAGE | U.COPY_SRC | U.COPY_DST);
    var foundR = buf(FOUND_WORDS * 4, U.MAP_READ | U.COPY_DST);
    var stateB = buf(threads * 24 * 4, U.STORAGE | U.COPY_SRC);
    var table = new Uint32Array(global.GPU_G_TABLE);
    var tableB = buf(table.byteLength, U.STORAGE | U.COPY_DST);
    device.queue.writeBuffer(tableB, 0, table);
    var bindGroup = device.createBindGroup({ layout: bgl, entries: [paramsB, startsB, outB, foundB, tableB, stateB].map(function (b, i) {
      return { binding: i, resource: { buffer: b } }; }) });
    var ZERO = new Uint32Array(FOUND_WORDS);

    var targets = [], targetHexes = [], targetWords = [];   // [0] the puzzle, then check keys
    var proofs = {};                                          // check-key number -> key found
    var start = 0n, perThread = 0, doneThread = 0, loaded = false;
    var running = false, stopWanted = false, idleWaiters = [], duty = 1, burstCount = batch;
    var busySeconds = 0, lastBurst = 0;

    async function dispatch(pipe, count, record) {
      device.queue.writeBuffer(paramsB, 0, new Uint32Array([count, record ? 1 : 0, threads, targets.length].concat(targetWords)));
      device.queue.writeBuffer(foundB, 0, ZERO);
      var enc = device.createCommandEncoder(); var pass = enc.beginComputePass();
      pass.setPipeline(pipe); pass.setBindGroup(0, bindGroup); pass.dispatchWorkgroups(Math.ceil(threads / wg)); pass.end();
      enc.copyBufferToBuffer(foundB, 0, foundR, 0, FOUND_WORDS * 4);
      var outR = null;
      if (record) { outR = buf(recordWords * 4, U.MAP_READ | U.COPY_DST); enc.copyBufferToBuffer(outB, 0, outR, 0, Math.max(16, recordWords * 4)); }
      device.pushErrorScope('out-of-memory'); device.pushErrorScope('internal'); device.pushErrorScope('validation');
      var t0 = now();
      device.queue.submit([enc.finish()]);
      await foundR.mapAsync(GPUMapMode.READ);
      var secs = (now() - t0) / 1000;
      for (var q = 0; q < 3; q++) { var er = await device.popErrorScope(); if (er) gpuErrors.push(er.message); }
      var f = new Uint32Array(foundR.getMappedRange().slice(0)); foundR.unmap();
      var hits = [];
      for (var h = 0; h < Math.min(f[0], 8); h++) hits.push({ target: f[4 + h * 10], offset: f[5 + h * 10], key: fromLimbs(f, 6 + h * 10) });
      var res = { secs: secs, ran: f[3], hits: hits, hitCount: f[0] };
      if (pipe === stepPipe) {           // the first version's old layout is not used by the engine
        var p0 = hits.filter(function (x) { return x.target === 0; })[0];
        res.hit = !!p0; if (p0) { res.key = p0.key; res.offset = p0.offset; }
      }
      if (outR) { await outR.mapAsync(GPUMapMode.READ); res.out = new Uint32Array(outR.getMappedRange().slice(0)); outR.destroy(); }
      return res;
    }

    // The reference code has the last word on any match: it turns the key into an address itself.
    function confirmTarget(key, t) { return t < targetHexes.length && S.hex(S.keyToHash160(key)) === targetHexes[t]; }
    function confirm(key) { return confirmTarget(key, 0); }
    function words(h160) {
      if (!h160 || h160.length !== 20) throw new Error('a target must be 20 bytes');
      var copy = new Uint8Array(20); for (var i = 0; i < 20; i++) copy[i] = h160[i];
      return copy;
    }

    var engine = {
      batch: batch, threads: threads, groupSize: wg, refusals: refusals, errors: gpuErrors,

      // The puzzle's hash160, then any check keys' hash160s (at most 7). Takes its own copies,
      // whatever kind of array it is handed. Forgets any check keys found for earlier targets.
      setTargets: function (puzzle, checks) {
        var list = [puzzle].concat(checks || []);
        if (list.length > MAXT) throw new Error('at most ' + (MAXT - 1) + ' check keys');
        targets = list.map(words); targetHexes = targets.map(function (c) { return S.hex(c); });
        targetWords = []; targets.forEach(function (c) { targetWords = targetWords.concat(Array.from(new Uint32Array(c.buffer))); });
        proofs = {};
      },
      setTarget: function (h160) { engine.setTargets(h160, []); },
      // Check keys found so far, by number (1, 2, 3 ...), each already confirmed by the reference.
      proofs: function () { var o = {}; for (var k in proofs) o[k] = proofs[k]; return o; },

      // Give the engine a stretch: thread t sweeps startKey + t*perThread ... + perThread - 1.
      // alreadyDone (a multiple of the batch size) resumes a stretch part way: every thread
      // skips that many keys it is known to have swept already.
      load: async function (startKey, keysPerThread, alreadyDone) {
        alreadyDone = alreadyDone || 0;
        if (running) throw new Error('stop the engine before loading a new stretch');
        if (!(keysPerThread > 0) || keysPerThread % batch) throw new Error('keys per thread must be a positive multiple of ' + batch);
        if (alreadyDone < 0 || alreadyDone % batch || alreadyDone > keysPerThread) throw new Error('bad resume point ' + alreadyDone);
        var st = new Uint32Array(threads * 8);
        for (var t = 0; t < threads; t++) st.set(toLimbs(startKey + BigInt(t) * BigInt(keysPerThread) + BigInt(alreadyDone)), t * 8);
        device.queue.writeBuffer(startsB, 0, st);
        var r = await dispatch(initPipe, 0, false);
        if (r.ran !== threads) throw new Error('the card only set up ' + r.ran + ' of ' + threads + ' threads' + (gpuErrors.length ? ': ' + gpuErrors.slice(-1)[0] : ''));
        start = startKey; perThread = keysPerThread; doneThread = alreadyDone; loaded = true; burstCount = batch;
      },

      // One burst of count keys per thread. Used by the run loop, and directly by the tests.
      burst: async function (count, record) {
        if (!loaded) throw new Error('nothing loaded');
        if (count % batch || count <= 0 || doneThread + count > perThread) throw new Error('bad burst size ' + count);
        var r = await dispatch(stepPipe, count, record);
        r.expected = threads * count;
        if (r.ran !== r.expected) { r.error = 'the card only did ' + r.ran + ' of ' + r.expected + ' keys' + (gpuErrors.length ? ': ' + gpuErrors.slice(-1)[0] : ''); return r; }
        r.firstKey = start + BigInt(doneThread);   // thread 0's first key in this burst
        doneThread += count; busySeconds += r.secs; lastBurst = r.secs;
        r.unconfirmed = [];
        r.hits.forEach(function (x) {
          var ok = confirmTarget(x.key, x.target);
          x.confirmed = ok;
          if (!ok) r.unconfirmed.push(x);
          else if (x.target > 0) proofs[x.target] = x.key;
        });
        if (r.hit) r.confirmed = confirm(r.key);
        if (r.hitCount > 8) r.unconfirmed.push({ note: 'more hits than the card can report in one burst' });
        return r;
      },

      // Run to the end of the stretch, a match, an error, or stop(). Calls back as it goes.
      run: async function (cb) {
        cb = cb || {};
        if (running) return;
        if (!loaded) throw new Error('nothing loaded');
        if (!targets.length) throw new Error('no target set');
        running = true; stopWanted = false;
        var outcome = 'stopped', t0 = now(), keysAtStart = doneThread;
        try {
          while (!stopWanted && doneThread < perThread) {
            var count = Math.min(burstCount, perThread - doneThread);
            var r = await engine.burst(count, false);
            if (r.error) { outcome = 'error'; cb.onError && cb.onError(r.error); break; }
            if (r.unconfirmed.length) {
              outcome = 'error';
              cb.onError && cb.onError('the card reported a match that the reference code does not confirm' + (r.unconfirmed[0].key != null ? ' (key 0x' + r.unconfirmed[0].key.toString(16) + ')' : ''));
              break;
            }
            r.hits.forEach(function (x) { if (x.target > 0 && cb.onProof) cb.onProof(x.target, x.key); });
            if (r.hit) {
              if (r.confirmed) { outcome = 'found'; cb.onFound && cb.onFound(r.key); break; }
              outcome = 'error'; cb.onError && cb.onError('the card reported the puzzle key at 0x' + r.key.toString(16) + ' but the reference code does not confirm it'); break;
            }
            if (r.secs < BURST_SECONDS * 0.6 && burstCount * 2 <= perThread) burstCount *= 2;
            else if (r.secs > BURST_SECONDS * 1.6 && burstCount > batch) burstCount /= 2;
            var wall = (now() - t0) / 1000;
            cb.onProgress && cb.onProgress({ done: engine.keysDone(), of: engine.keysTotal(), rate: (doneThread - keysAtStart) * threads / wall, burstSeconds: r.secs });
            // At full speed no timer is touched at all, so a hidden window's timer throttling
            // cannot slow the sweep; the wait for the card itself already lets the page breathe.
            var gap = duty < 1 ? r.secs * 1000 * (1 / duty - 1) : 0;
            if (gap > 0) await sleep(gap);
          }
          if (outcome === 'stopped' && doneThread >= perThread) { outcome = 'done'; cb.onDone && cb.onDone(); }
        } finally {
          running = false;
          var w = idleWaiters; idleWaiters = []; w.forEach(function (f) { f(outcome); });
        }
        return outcome;
      },

      // Ask to stop. Resolves once the card has finished its current burst and is idle.
      stop: function () {
        stopWanted = true;
        if (!running) return Promise.resolve('idle');
        return new Promise(function (r) { idleWaiters.push(r); });
      },

      setDuty: function (d) { duty = Math.min(1, Math.max(0.05, d)); },
      isRunning: function () { return running; },
      keysDone: function () { return BigInt(doneThread) * BigInt(threads); },
      doneEachThread: function () { return doneThread; },
      keysTotal: function () { return BigInt(perThread) * BigInt(threads); },
      busySeconds: function () { return busySeconds; },
      lastBurstSeconds: function () { return lastBurst; },
      confirm: confirm,

      // Test hook: the key a thread will start from next, as stored on the card.
      storedKey: async function (t) {
        var rb = buf(32, U.MAP_READ | U.COPY_DST);
        var enc = device.createCommandEncoder(); enc.copyBufferToBuffer(stateB, (t * 24 + 16) * 4, rb, 0, 32);
        device.queue.submit([enc.finish()]); await rb.mapAsync(GPUMapMode.READ);
        var k = fromLimbs(new Uint32Array(rb.getMappedRange().slice(0)), 0); rb.destroy(); return k;
      },

      destroy: function () {
        [paramsB, startsB, outB, foundB, foundR, stateB, tableB].forEach(function (b) { b.destroy(); });
        if (!opts.device) device.destroy();
      }
    };
    return engine;
  }

  global.NoLuckEngine = { create: create };
})(typeof window !== 'undefined' ? window : globalThis);
