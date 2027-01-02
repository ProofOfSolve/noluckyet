/* No Luck Yet — the sweeper.
 *
 * The loop the sweep page runs (inside a background worker): ask the coordinator for a piece,
 * sweep it on the graphics card with the engine, check in every minute so the loan stays
 * alive, hand it in with the check keys as proof, and take the next. It also tunes itself to
 * the visitor's graphics card, and remembers where it was so a reloaded page carries on.
 *
 * It never sends the puzzle key anywhere. If the engine finds it, the sweeper stops, keeps
 * quiet, and hands the key to the page.
 *
 * Everything outside itself is passed in (fetch, the engine, storage, timers), so the same
 * code runs in a browser worker and in the tests.
 */
(function (global) {
  'use strict';

  var PIECE_BITS = 36;
  var PAUSE_HOLD_MS = 60 * 60 * 1000;       // a stopped page keeps its piece for an hour, then gives it back
  var BURST_TARGET = 0.25;                  // a burst of one batch per thread should take about this long

  function create(o) {
    var S = o.Sweep || global.Sweep, E = o.NoLuckEngine || global.NoLuckEngine;
    var api = o.api || '/api/';
    var fetchFn = o.fetch || global.fetch.bind(global);
    var emit = o.emit || function () {};
    var save = o.save || function () {};               // save(state) / save(null) to forget
    var setT = o.setTimeout || global.setTimeout.bind(global), clearT = o.clearTimeout || global.clearTimeout.bind(global);
    var now = o.now || function () { return Date.now(); };
    var PUZZLE = o.testPuzzle || S.addressToHash160(S.TARGET_ADDRESS);   // testPuzzle: tests only, never set by the page

    var me = { player: o.player, name: o.name || '' };
    // o.gpu(fresh) -> { device, module }: the worker's one connection to the card, renewed when lost
    var gpu = o.gpu || async function () { return { device: o.device, module: o.module }; };
    var retries = 0;
    var engine = null, threads = o.threads || 0, batch = o.batch || 0;
    var piece = null;            // { piece, stretch, start (BigInt), token, checks, kpt }
    var proofs = {};             // check-key number -> hex key, kept across reloads
    var state = 'idle', duty = 1, stopping = false, checkInTimer = null, pausedAt = 0;
    var session = { keys: 0n, pieces: 0, startedAt: 0 };
    var saved = o.resume || null;

    function setState(s, extra) { state = s; var m = { state: s }; for (var k in extra || {}) m[k] = extra[k]; emit('state', m); }

    async function call(route, body) {
      var opts = body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) };
      var lastErr;
      for (var attempt = 0; attempt < 5; attempt++) {
        try {
          var r = await fetchFn(api + route, opts);
          var j = null; try { j = await r.json(); } catch (e) {}
          if (r.status >= 500 || !j) throw new Error('the coordinator answered ' + r.status);
          j.status = r.status;
          return j;
        } catch (e) { lastErr = e; await wait(1000 * Math.pow(2, attempt)); }
      }
      throw new Error('cannot reach the coordinator (' + (lastErr && lastErr.message) + ')');
    }
    function wait(ms) { return new Promise(function (r) { setT(r, ms); }); }

    // ---- fit the work to this card: how many threads so one batch per thread takes ~0.25 s
    // Cards differ in how much room they give one routine, and the bigger batches need more of it.
    // Try the sizes in order and keep the first this card accepts; `batch` is left set to it.
    async function makeEngine(sizes, t, g) {
      var refused = [];
      for (var i = 0; i < sizes.length; i++) {
        try {
          var e = await E.create({ batch: sizes[i], threads: t, device: g.device, module: g.module });
          batch = sizes[i];
          return e;
        } catch (err) { refused.push(String(err && err.message || err)); }
      }
      throw new Error(refused[refused.length - 1] || 'the card accepted no batch size');
    }

    async function calibrate() {
      if (threads && batch) return;
      setState('tuning');
      var g = await gpu(false);
      var rate;
      var trial = await makeEngine([256, 128, 64], 4096, g);
      try {
        await trial.load((1n << 70n) + 123456789n * 4096n, batch * 4);
        trial.setTarget(new Uint8Array(20));
        await trial.burst(batch, false);                        // the first burst also warms up the card
        var r = await trial.burst(batch * 2, false);
        if (r.error) throw new Error(r.error);
        rate = 4096 * batch * 2 / r.secs;
      } finally { trial.destroy(); }
      if (rate > 50e6 && batch < 512) {                         // a fast card: use the bigger batch if it fits
        try { (await makeEngine([512], 1024, g)).destroy(); } catch (e) {}
      }
      var want = rate * BURST_TARGET / batch, t = 1024;
      while (t * 2 <= want && t < 65536) t *= 2;
      threads = t;
      emit('tuned', { rate: rate, threads: threads, batch: batch });
    }

    async function ensureEngine(fresh) {
      if (engine) return;
      var g = await gpu(!!fresh);
      var sizes = [batch];
      [256, 128, 64].forEach(function (b) { if (b < batch) sizes.push(b); });
      engine = await makeEngine(sizes, threads, g);
      engine.setDuty(duty);
    }

    function remember() {
      if (!piece || !engine) return;
      save({ player: me.player, piece: piece.piece, token: piece.token, threads: threads, batch: batch,
             done: engine.doneEachThread(), proofs: proofs, at: now() });
    }

    // ---- loans
    async function claim() {
      setState('asking');
      var c = await call('claim', { player: me.player, name: me.name });
      if (!c.ok) throw new Error(c.error || 'the coordinator would not lend a piece');
      var size = BigInt('0x' + c.size);
      if (size !== (1n << BigInt(PIECE_BITS))) throw new Error('unexpected piece size');
      piece = { piece: c.piece, stretch: c.stretch, start: BigInt('0x' + c.start), token: c.token,
                checks: c.checks, kpt: Number(size / BigInt(threads)) };
      if (o.testSpanBits) piece.kpt = Math.pow(2, o.testSpanBits) / threads;      // tests only: sweep the start of the piece
      // the same loan as before a reload? carry on from where it got to
      var from = 0;
      if (saved && saved.piece === c.piece && saved.token === c.token && saved.threads === threads && saved.batch === batch &&
          saved.player === me.player && saved.done > 0 && saved.done <= piece.kpt) {
        from = saved.done; proofs = saved.proofs || {};
        emit('resumed', { piece: c.piece, done: (BigInt(from) * BigInt(threads)).toString() });
      } else proofs = {};
      saved = null;
      await ensureEngine();
      await engine.load(piece.start, piece.kpt, from);
      engine.setTargets(PUZZLE, piece.checks.map(function (h) { return hexBytes(h); }));
      remember();
      startCheckIns();
    }

    function startCheckIns() {
      stopCheckIns();
      checkInTimer = setT(async function tick() {
        checkInTimer = null;
        if (!piece) return;
        if (state === 'paused' && now() - pausedAt > PAUSE_HOLD_MS) { await giveBack(); return; }
        try {
          var r = await call('checkin', { player: me.player, piece: piece.piece, token: piece.token });
          remember();
          if (r.status === 409) { lost('the piece was given to someone else'); return; }
          if (r.clearedElsewhere) { emit('note', { text: 'Someone else has published this stretch as swept, so this piece was dropped for a fresh one.' });
            var wasRunning = state === 'running'; await dropPiece(true); if (wasRunning) loop(); else setState('idle'); return; }
        } catch (e) { /* the loan lasts ten minutes; the next check-in will try again */ }
        if (piece) checkInTimer = setT(tick, o.checkInMs || 60000);
      }, o.checkInMs || 60000);
    }
    function stopCheckIns() { if (checkInTimer) { clearT(checkInTimer); checkInTimer = null; } }

    async function dropPiece(release) {
      stopCheckIns();
      if (engine && engine.isRunning()) await engine.stop();
      var p = piece; piece = null; proofs = {}; save(null);
      if (release && p) { try { await call('release', { player: me.player, piece: p.piece, token: p.token }); } catch (e) {} }
    }
    function lost(why) {
      emit('note', { text: 'This piece was lost (' + why + '). Taking another.' });
      var wasRunning = state === 'running';
      dropPiece(false).then(function () { if (wasRunning) loop(); else setState('idle'); });
    }

    // ---- the main loop: sweep, hand in, take the next, until stopped
    async function loop() {
      if (stopping) return;
      try {
        while (!stopping) {
          if (!piece) await claim();
          if (stopping) break;
          setState('running', { piece: piece.piece, stretch: piece.stretch });
          var outcome, foundKey = null, err = null;
          var t0 = now(), before = engine.keysDone();
          outcome = await engine.run({
            onProgress: function (p) {
              var doneNow = engine.keysDone();
              emit('progress', { piece: piece.piece, stretch: piece.stretch, done: doneNow.toString(), of: engine.keysTotal().toString(),
                                 rate: p.rate, session: (session.keys + doneNow - before).toString(), pieces: session.pieces });
            },
            onProof: function (n, k) { proofs[n] = k.toString(16); remember(); },
            onFound: function (k) { foundKey = k; },
            onError: function (m) { err = m; }
          });
          session.keys += engine.keysDone() - before;

          if (outcome === 'found') {                 // the puzzle key: stop everything, tell nobody but the page
            stopCheckIns(); save(null);
            setState('found', { key: foundKey.toString(16) });
            emit('found', { key: foundKey.toString(16) });
            return;
          }
          if (outcome === 'error') throw new Error(err || 'the engine stopped with an error');
          if (outcome === 'stopped') { remember(); return; }
          // outcome === 'done': the whole piece is swept
          var n = piece.checks.length, got = Object.keys(proofs).length;
          if (got !== n) {
            // never hand in without the proof: that would count as cheating. Something is wrong.
            await dropPiece(true);
            throw new Error('the whole piece was swept but only ' + got + ' of ' + n + ' check keys turned up, so it was not handed in');
          }
          setState('handing-in', { piece: piece.piece });
          var h = await call('handin', { player: me.player, piece: piece.piece, token: piece.token, found: proofs });
          if (h.status === 409) { lost('the loan had lapsed'); return; }
          if (!h.ok || !h.counted) { var why = h.error || 'refused'; await dropPiece(false); throw new Error('the coordinator did not count the piece: ' + why); }
          session.pieces++; retries = 0;
          emit('counted', { piece: piece.piece, stretch: piece.stretch, pieces: session.pieces, session: session.keys.toString() });
          stopCheckIns(); piece = null; proofs = {}; save(null);
          if (o.maxPieces && session.pieces >= o.maxPieces) { stopping = true; setState('idle'); return; }
        }
      } catch (e) {
        var msg = String(e && e.message || e);
        stopCheckIns();
        try { if (engine && engine.isRunning()) await engine.stop(); } catch (x) {}
        try { if (engine) engine.destroy(); } catch (x) {}
        engine = null;
        await dropPiece(true);                     // give the piece straight back so nobody waits on it
        // Problems that mean something is seriously wrong are not retried: they stop and say so.
        var serious = /did not count|check keys turned up|does not confirm|would not lend|unexpected piece/.test(msg);
        if (!serious && !stopping && retries < 3) {
          retries++;
          emit('note', { text: 'The graphics card or the connection dropped (' + msg + '). Trying again in a few seconds.' });
          await wait(5000);
          try { await gpu(true); } catch (x) {}
          if (!stopping) return loop();
        }
        setState('error', { message: msg });
      }
    }

    async function giveBack() {
      stopping = true;
      await dropPiece(true);
      setState('idle');
    }

    function hexBytes(h) { var a = new Uint8Array(h.length / 2); for (var i = 0; i < a.length; i++) a[i] = parseInt(h.substr(i * 2, 2), 16); return a; }

    return {
      start: async function (opts) {
        opts = opts || {};
        if (opts.name != null) me.name = opts.name;
        if (state === 'running' || state === 'tuning' || state === 'asking') return;
        stopping = false;
        if (!session.startedAt) session.startedAt = now();
        try { await calibrate(); } catch (e) { setState('error', { message: 'this graphics card could not be set up: ' + (e && e.message || e) }); return; }
        loop();
      },
      // Stop at once (within one burst). The piece is kept, with check-ins, for an hour.
      stop: async function () {
        stopping = true;
        if (engine && engine.isRunning()) await engine.stop();
        if (piece) { pausedAt = now(); remember(); setState('paused', { piece: piece.piece, stretch: piece.stretch }); }
        else setState('idle');
      },
      resume: function () { return this.start({}); },
      giveBack: giveBack,
      setDuty: function (d) { duty = d; if (engine) engine.setDuty(d); },
      state: function () { return state; },
      sessionKeys: function () { return session.keys; },
      _engine: function () { return engine; },
      _tuning: function () { return { batch: batch, threads: threads }; }
    };
  }

  global.NoLuckSweeper = { create: create };
})(typeof window !== 'undefined' ? window : (typeof self !== 'undefined' ? self : globalThis));
