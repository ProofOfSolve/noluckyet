/* No Luck Yet — the sweep page. Shows what the background worker reports and passes on the
 * buttons. Everything it remembers stays in this browser: the random player id, the name,
 * the payout address, the speed, and where the current piece got to. */
(function () {
  'use strict';
  var S = window.Sweep;
  var $ = function (id) { return document.getElementById(id); };
  var MAP = window.RangeMap || null;
  var VIEWS = ['unsupported', 'idle', 'running', 'paused', 'error', 'found'];
  var SPEEDS = [
    { duty: 0.25, note: 'Works your card a quarter of the time. You will barely notice it.' },
    { duty: 0.6, note: 'A bit over half the time. Fine while you browse or write.' },
    { duty: 1, note: 'Flat out. Best when you are not using the computer.' }
  ];
  var store = {
    get: function (k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set: function (k, v) { try { localStorage.setItem(k, v); } catch (e) {} },
    del: function (k) { try { localStorage.removeItem(k); } catch (e) {} }
  };
  var hexOf = function (u8) { return Array.from(u8, function (b) { return b.toString(16).padStart(2, '0'); }).join(''); };

  function show(v) { VIEWS.forEach(function (n) { $('v-' + n).classList.toggle('hide', n !== v); }); }
  function fmtKeys(s) { try { return BigInt(s).toLocaleString('en-US'); } catch (e) { return String(s); } }
  function fmtRate(r) {
    if (!(r > 0)) return '';
    if (r >= 1e9) return (r / 1e9).toFixed(1) + ' billion a second';
    if (r >= 1e6) return Math.round(r / 1e6) + ' million a second';
    return Math.round(r).toLocaleString('en-US') + ' a second';
  }
  function fmtTime(sec) {
    if (!(sec > 0) || !isFinite(sec)) return '';
    if (sec < 90) return 'under two minutes';
    if (sec < 5400) return 'about ' + Math.round(sec / 60) + ' minutes';
    return 'about ' + (sec / 3600).toFixed(1) + ' hours';
  }

  // ---- a found key outlives everything, including a reload
  async function showFound(keyHex) {
    store.set('nly.found', keyHex);
    $('f-hex').textContent = keyHex.padStart(64, '0');
    try { $('f-wif').textContent = window.NoLuckPayout.wif(keyHex); } catch (e) { $('f-wif').textContent = '(could not be shown)'; }
    show('found');
    document.title = 'Found — No Luck Yet';
    payOut(keyHex);
  }
  var btc = function (s) { var n = BigInt(s); return (n / 100000000n).toString() + '.' + (n % 100000000n).toString().padStart(8, '0') + ' BTC'; };
  function payOut(keyHex) {
    var finder = store.get('nly.payout');
    if (!finder) { $('pay-step').textContent = 'There is no payout address saved in this browser.'; $('pay-detail').textContent = 'Keep the key safe on paper and do nothing else with it yet.'; return; }
    window.NoLuckPayoutFlow.run({
      keyHex: keyHex, finderAddress: finder, store: store,
      on: {
        step: function (t) { $('pay-step').textContent = t; },
        built: function (tx) {
          var rows = $('pay-rows'); rows.innerHTML = '';
          tx.outputs.forEach(function (o) {
            var tr = document.createElement('tr'); tr.innerHTML = '<td></td><td class="mono" style="overflow-wrap:anywhere"></td><td style="text-align:right;white-space:nowrap"></td>';
            tr.children[0].textContent = o.who === 'finder' ? 'To you' : 'To the site';
            tr.children[1].textContent = o.to; tr.children[2].textContent = btc(o.sats); rows.appendChild(tr);
          });
          var tr = document.createElement('tr'); tr.innerHTML = '<td>Miner\'s fee</td><td></td><td style="text-align:right"></td>'; tr.children[2].textContent = btc(tx.fee); rows.appendChild(tr);
          $('pay-split').classList.remove('hide');
          $('f-tx').textContent = tx.hex; $('pay-tx').classList.remove('hide');
          $('pay-detail').textContent = 'Built and signed on this computer, and checked line by line (' + tx.checks + ' checks).';
        },
        sent: function (tx) {
          $('pay-step').textContent = 'Sent privately to MARA. Waiting for it to be mined.';
          $('pay-detail').textContent = 'MARA mines about one block in seventeen, so this takes about three hours on average and usually under twelve. Until then, only MARA has seen it. You can leave this page open or come back to it. Transaction ' + tx.txid;
        },
        manual: function (tx, why) { $('pay-manual').classList.remove('hide'); $('pay-why').textContent = 'What the relay said: ' + why; $('pay-step').textContent = 'Send it to MARA yourself, as below.'; },
        waiting: function () {},
        mined: function (tx) {
          $('pay-step').textContent = 'Mined in block ' + Number(tx.minedIn).toLocaleString('en-US') + '. It is done.';
          $('pay-detail').textContent = 'Your share is in your own wallet. Transaction ' + tx.txid;
          $('pay-manual').classList.add('hide');
        }
      }
    }).catch(function (e) {
      $('pay-step').textContent = 'The payout stopped: ' + (e && e.message || e);
      $('pay-detail').textContent = 'Nothing has been sent. The key is safe on this page and on paper. Reload the page to try again.';
    });
  }

  document.querySelectorAll('[data-copy]').forEach(function (b) {
    b.addEventListener('click', function () {
      navigator.clipboard && navigator.clipboard.writeText($(b.getAttribute('data-copy')).textContent).then(function () { b.textContent = 'Copied'; });
    });
  });

  var found = store.get('nly.found');
  if (found && /^[0-9a-f]+$/.test(found)) { showFound(found); }
  else if (!navigator.gpu) { show('unsupported'); }
  else start();

  function start() {
    // ---- who this is (a random id this browser keeps; nothing else identifies them)
    var player = store.get('nly.player');
    if (!/^[0-9a-f]{32}$/.test(player || '')) { player = hexOf(crypto.getRandomValues(new Uint8Array(16))); store.set('nly.player', player); }
    $('addr').value = store.get('nly.payout') || '';
    $('nick').value = store.get('nly.name') || '';
    var speed = Number(store.get('nly.speed')); if (!(speed >= 0 && speed <= 2)) speed = 1;
    var resume = null; try { resume = JSON.parse(store.get('nly.piece') || 'null'); } catch (e) {}
    if (MAP && resume && Number.isSafeInteger(resume.piece)) { MAP.setYou({ stretch: Math.floor(resume.piece / 256) + 1, piece: resume.piece, frac: 0 }); refreshMap(); }

    var worker = new Worker('sweep-worker.js?v=79d5561c');
    worker.postMessage({ cmd: 'init', player: player, name: $('nick').value.trim(), resume: resume, duty: SPEEDS[speed].duty });

    function setSpeed(i) {
      speed = i; store.set('nly.speed', String(i));
      document.querySelectorAll('.speeds button').forEach(function (b) { b.setAttribute('aria-pressed', String(Number(b.dataset.speed) === i)); });
      $('speed-note').textContent = SPEEDS[i].note;
      worker.postMessage({ cmd: 'duty', duty: SPEEDS[i].duty });
    }
    document.querySelectorAll('.speeds button').forEach(function (b) { b.addEventListener('click', function () { setSpeed(Number(b.dataset.speed)); }); });
    setSpeed(speed);

    // ---- the form
    $('v-idle').addEventListener('submit', function (ev) {
      ev.preventDefault();
      var a = $('addr').value.trim(), res = { ok: false, reason: 'empty' };
      try { res = window.BtcAddress.check(a); } catch (e) { res = { ok: false, reason: 'it could not be read' }; }
      var err = $('addr-err');
      if (!res.ok) {
        err.textContent = !a ? 'Put in the address your share would be paid to.' :
          'That address will not work: ' + res.reason + (/check does not add up/.test(res.reason) ? ', so there is probably a typing mistake.' : '.');
        err.classList.remove('hide'); $('addr').focus(); return;
      }
      err.classList.add('hide');
      store.set('nly.payout', a); store.set('nly.name', $('nick').value.trim());
      worker.postMessage({ cmd: 'start', name: $('nick').value.trim() });
      show('running'); $('r-status').textContent = 'Starting';
    });
    $('b-stop').addEventListener('click', function () { $('b-stop').disabled = true; worker.postMessage({ cmd: 'stop' }); });
    $('b-resume').addEventListener('click', function () { worker.postMessage({ cmd: 'start', name: $('nick').value.trim() }); show('running'); });
    $('b-giveback').addEventListener('click', function () { worker.postMessage({ cmd: 'giveBack' }); });
    $('b-retry').addEventListener('click', function () { worker.postMessage({ cmd: 'start', name: $('nick').value.trim() }); show('running'); });

    // ---- what the worker reports
    var who = function () { return $('nick').value.trim() || 'You'; };
    var sessionKeys = '0', pieces = 0, lastDraw = 0, stretch = null, lastPiece = null;
    var STATUS = { tuning: 'Fitting the work to your graphics card', asking: 'Asking for a piece nobody has had', 'handing-in': 'Handing in the finished piece' };
    worker.onmessage = function (ev) {
      var m = ev.data || {}, d = m.data || {};
      if (m.type === 'ready') { show('idle'); return; }
      if (m.type === 'save') { if (d) store.set('nly.piece', JSON.stringify(d)); else store.del('nly.piece'); return; }
      if (m.type === 'found') {
        // Tell the site a find happened: which piece and who, never the key. It only raises an alert.
        try {
          fetch('/api/found', { method: 'POST', keepalive: true, headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ player: store.get('nly.player'), piece: lastPiece }) }).catch(function () {});
        } catch (e) {}
        showFound(d.key); worker.terminate(); return;
      }
      if (m.type === 'tuned') return;
      if (m.type === 'note') { $('r-piece').textContent = d.text; return; }
      if (m.type === 'counted') {
        pieces = d.pieces; sessionKeys = d.session;
        if (MAP && lastPiece !== null) { MAP.pieceDone(lastPiece); refreshMap(); }
        $('r-count').textContent = pieces + (pieces === 1 ? ' piece' : ' pieces') + ' handed in and counted on this visit.';
        refreshEveryone();
        return;
      }
      if (m.type === 'progress') {
        var newStretch = d.stretch !== stretch;
        sessionKeys = d.session; stretch = d.stretch; lastPiece = d.piece;
        var t = Date.now(); if (t - lastDraw < 250 && !newStretch) return; lastDraw = t;
        if (MAP) {
          MAP.setYou({ stretch: d.stretch, piece: d.piece, frac: Number(BigInt(d.of)) ? Number(BigInt(d.done)) / Number(BigInt(d.of)) : 0 });
          if (newStretch) refreshMap();
        }
        $('r-keys').textContent = fmtKeys(d.session);
        $('r-rate').textContent = 'keys ruled out on this visit' + (d.rate ? ', ' + fmtRate(d.rate) : '');
        var done = Number(BigInt(d.done)), of = Number(BigInt(d.of)), pct = of ? done / of : 0;
        $('r-bar').style.width = (pct * 100).toFixed(1) + '%';
        $('r-piece').textContent = 'This piece is ' + Math.floor(pct * 100) + '% swept' + (d.rate ? ', ' + fmtTime((of - done) / d.rate) + ' to go.' : '.');
        $('r-status').textContent = who() + ', sweeping block ' + Number(d.stretch).toLocaleString('en-US');
        document.title = Math.floor(pct * 100) + '% — No Luck Yet';
        return;
      }
      if (m.type === 'state') {
        var s = d.state;
        if (s === 'idle') { show('idle'); document.title = 'Start sweeping — No Luck Yet'; return; }
        if (s === 'paused') { $('b-stop').disabled = false; $('p-keys').textContent = fmtKeys(sessionKeys); show('paused'); document.title = 'Stopped — No Luck Yet'; return; }
        if (s === 'error') { $('e-msg').textContent = d.message; show('error'); document.title = 'Stopped — No Luck Yet'; return; }
        if (s === 'found') return;
        $('b-stop').disabled = false;
        show('running');
        if (STATUS[s]) $('r-status').textContent = STATUS[s];
        else if (s === 'running' && d.stretch) $('r-status').textContent = who() + ', sweeping block ' + Number(d.stretch).toLocaleString('en-US');
      }
    };
    worker.onerror = function (e) { $('e-msg').textContent = 'The background worker failed: ' + (e.message || 'unknown error'); show('error'); };
  }

  // ---- the map: where this machine's stretch sits in the range, read from the coordinator each minute
  function refreshMap() {
    if (!MAP) return;
    fetch('/api/map?stretch=' + MAP.wantsStretch()).then(function (r) { return r.json(); }).then(MAP.setData).catch(function () {});
  }
  if (MAP) { MAP.mount($('map')); refreshMap(); setInterval(refreshMap, 60000); }

  // ---- everyone's figures, straight from the coordinator, every half minute
  function refreshEveryone() {
    fetch('/api/stats').then(function (r) { return r.json(); }).then(function (st) {
      if (!st || !st.ok) throw new Error();
      var box = $('everyone'); box.innerHTML = '';
      function line(n, label) { var d = document.createElement('div'); d.innerHTML = '<span class="anton" style="font-size:30px;color:var(--blue)"></span> <span></span>'; d.children[0].textContent = n; d.children[1].textContent = label; box.appendChild(d); }
      line(fmtKeys(st.keysSwept), 'keys swept here and proved');
      line(st.piecesSwept.toLocaleString('en-US'), st.piecesSwept === 1 ? 'piece handed in' : 'pieces handed in');
      line(st.online.toLocaleString('en-US'), 'machines sweeping in the last five minutes');
      if (st.top && st.top.length) {
        var t = document.createElement('table'); t.id = 'board';
        t.innerHTML = '<thead><tr><th>Name</th><th style="text-align:right">Pieces</th></tr></thead><tbody></tbody>';
        st.top.slice(0, 10).forEach(function (p) {
          var tr = document.createElement('tr'); tr.innerHTML = '<td></td><td style="text-align:right"></td>';
          tr.children[0].textContent = p.name; tr.children[1].textContent = p.pieces.toLocaleString('en-US');
          t.tBodies[0].appendChild(tr);
        });
        box.appendChild(t);
      }
    }).catch(function () {
      $('everyone').innerHTML = '<p style="margin:0">The coordinator isn\'t reachable right now, so there are no figures to show.</p>';
    });
  }
  refreshEveryone();
  setInterval(refreshEveryone, 30000);

  // ---- installing as an app (Chrome and Edge offer this; Safari has its own menu item)
  var deferred = null;
  window.addEventListener('beforeinstallprompt', function (e) { e.preventDefault(); deferred = e; $('b-install').classList.remove('hide'); });
  $('b-install').addEventListener('click', function () { if (deferred) { deferred.prompt(); deferred = null; $('b-install').classList.add('hide'); } });
})();
