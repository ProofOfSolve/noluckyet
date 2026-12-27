// The map on the sweep page: where your stretch sits in puzzle 71's range, at three zoom levels.
//   1. The whole range: 4,096 regions of 16,384 stretches each (64 by 64).
//   2. Your region: its 16,384 stretches, one square each (128 by 128).
//   3. Your stretch: its 256 pieces (16 by 16), with the one your card is on filling as it goes.
// Everything drawn comes from the coordinator's /api/map, which reads only real records:
// p71.site's cleared list and pieces swept and proved here. Nothing is invented to fill it out.
(function () {
  'use strict';
  var STRETCHES = 67108864, REGION = 16384, PIECES = 256;
  var C = { paper: '#eef1f4', ink: '#0c1326', blue: '#1b3cf5', orange: '#f7931a', rule: '#c3ccd6', grey: '#8d9bb0' };
  var el = {}, data = null, you = null, doneHere = {}, ro = null;

  function fmt(n) { return Number(n).toLocaleString('en-US'); }

  function setup(canvas) {
    var dpr = Math.min(window.devicePixelRatio || 1, 3), w = canvas.clientWidth || 280;
    var px = Math.round(w * dpr);
    if (canvas.width !== px) { canvas.width = px; canvas.height = px; }
    var g = canvas.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, w);
    return { g: g, s: w };
  }

  function cross(g, s, x, y) {               // thin lines through a point, to find it at a glance
    g.save(); g.strokeStyle = C.ink; g.globalAlpha = 0.22; g.lineWidth = 1;
    g.beginPath(); g.moveTo(0, y); g.lineTo(s, y); g.moveTo(x, 0); g.lineTo(x, s); g.stroke(); g.restore();
  }

  // ---- 1. the whole range
  function drawRange() {
    var d = setup(el.range), g = d.g, s = d.s, c = s / 64, touched = {};
    (data && data.regions || []).forEach(function (r) { touched[r[0]] = r; });
    for (var i = 0; i < 4096; i++) {
      var x = (i % 64 + 0.5) * c, y = (Math.floor(i / 64) + 0.5) * c, t = touched[i];
      g.beginPath();
      if (t) { g.fillStyle = C.orange; g.arc(x, y, c * 0.27, 0, 7); }
      else { g.fillStyle = C.blue; g.globalAlpha = 0.5; g.arc(x, y, c * 0.17, 0, 7); }
      g.fill(); g.globalAlpha = 1;
    }
    if (you) {
      var ri = Math.floor((you.stretch - 1) / REGION), cx = (ri % 64 + 0.5) * c, cy = (Math.floor(ri / 64) + 0.5) * c;
      cross(g, s, cx, cy);
      g.strokeStyle = C.ink; g.lineWidth = 2; g.strokeRect(cx - c * 1.1, cy - c * 1.1, c * 2.2, c * 2.2);
    }
    var nTouched = Object.keys(touched).length;
    el.rangeNote.textContent = data ? fmt(nTouched) + ' of 4,096 regions have had any block cleared, by anyone.' : 'Reading the register…';
  }

  // ---- 2. your region
  function drawRegion() {
    var d = setup(el.region), g = d.g, s = d.s, c = s / 128;
    g.fillStyle = C.blue; g.globalAlpha = 0.07; g.fillRect(0, 0, s, s); g.globalAlpha = 1;
    if (!you || !data || !data.region) {
      el.regionNote.textContent = you ? 'Reading the register…' : 'Start sweeping and the 16,384 blocks around yours show here, one square each.';
      return;
    }
    var first = data.region.first, cells = 0;
    function at(n) { var k = n - first; return [(k % 128) * c, Math.floor(k / 128) * c]; }
    g.fillStyle = C.grey;
    data.region.outside.forEach(function (n) { var p = at(n); g.fillRect(p[0], p[1], Math.max(c, 1), Math.max(c, 1)); });
    data.region.ours.forEach(function (r) {
      var p = at(r[0]); g.fillStyle = C.blue; g.globalAlpha = 0.55 + 0.45 * Math.min(1, r[1] / PIECES);
      g.fillRect(p[0], p[1], Math.max(c, 1), Math.max(c, 1)); g.globalAlpha = 1;
    });
    var seen = {}; data.region.outside.forEach(function (n) { seen[n] = 1; }); data.region.ours.forEach(function (r) { seen[r[0]] = 1; });
    cells = Object.keys(seen).length;
    var q = at(you.stretch), mx = q[0] + c / 2, my = q[1] + c / 2;
    cross(g, s, mx, my);
    g.fillStyle = C.orange; g.fillRect(mx - c * 1.5, my - c * 1.5, c * 3, c * 3);
    g.strokeStyle = C.ink; g.lineWidth = 1.5; g.strokeRect(mx - c * 1.5 - 2, my - c * 1.5 - 2, c * 3 + 4, c * 3 + 4);
    el.regionNote.textContent = 'Blocks ' + fmt(first) + ' to ' + fmt(first + REGION - 1) + '. ' +
      (cells ? fmt(cells) + (cells === 1 ? ' has' : ' have') + ' been touched so far.' : 'Nobody has cleared any of them yet.');
  }

  // ---- 3. your stretch
  function drawStretch() {
    var d = setup(el.stretch), g = d.g, s = d.s, gap = Math.max(2, s * 0.012), c = (s - 15 * gap) / 16;
    var status = {};
    if (you && data && data.stretch && data.stretch.n === you.stretch) data.stretch.pieces.forEach(function (p) { status[p[0]] = p[1]; });
    if (you) Object.keys(doneHere).forEach(function (p) { if (doneHere[p] === you.stretch) status[p % PIECES] = 's'; });
    var mine = you ? you.piece - (you.stretch - 1) * PIECES : -1, swept = 0;
    for (var p = 0; p < PIECES; p++) {
      var x = (p % 16) * (c + gap), y = Math.floor(p / 16) * (c + gap), st = status[p];
      if (p === mine) {
        var f = Math.max(0, Math.min(1, you.frac || 0));
        g.fillStyle = C.orange; g.fillRect(x, y + c * (1 - f), c, c * f);
        g.strokeStyle = C.ink; g.lineWidth = 2; g.strokeRect(x + 1, y + 1, c - 2, c - 2);
      } else if (st === 's') { g.fillStyle = C.blue; g.fillRect(x, y, c, c); swept++; }
      else if (st === 'o') { g.fillStyle = C.blue; g.globalAlpha = 0.18; g.fillRect(x, y, c, c); g.globalAlpha = 1;
        g.strokeStyle = C.blue; g.lineWidth = 1.5; g.strokeRect(x + 0.75, y + 0.75, c - 1.5, c - 1.5); }
      else { g.strokeStyle = C.rule; g.lineWidth = 1; g.strokeRect(x + 0.5, y + 0.5, c - 1, c - 1); }
    }
    el.stretchTitle.textContent = you ? 'Block ' + fmt(you.stretch) : 'Your block';
    el.stretchNote.textContent = you
      ? 'Piece ' + (mine + 1) + ' of 256 is yours' + (you.frac ? ', ' + Math.floor(you.frac * 100) + '% swept' : '') + '. ' + swept + ' swept here so far.'
      : 'Its 256 pieces show here, with yours filling in as your card sweeps it.';
  }

  function drawAll() { if (!el.range) return; drawRange(); drawRegion(); drawStretch(); }

  var RangeMap = {
    mount: function (root) {
      ['range', 'region', 'stretch', 'rangeNote', 'regionNote', 'stretchNote', 'stretchTitle'].forEach(function (k) {
        el[k] = root.querySelector('[data-map="' + k + '"]');
      });
      if (window.ResizeObserver) { ro = new ResizeObserver(drawAll); ro.observe(el.range); }
      else window.addEventListener('resize', drawAll);
      drawAll();
    },
    setData: function (d) { if (d && d.ok) { data = d; drawAll(); } },
    // where your card is: stretch number, piece id (as the coordinator numbers them), share done
    setYou: function (y) {
      var moved = !you || you.stretch !== y.stretch;
      var pieceChanged = !you || you.piece !== y.piece;
      you = { stretch: Number(y.stretch), piece: Number(y.piece), frac: y.frac || 0 };
      if (moved) { drawAll(); return; }
      if (pieceChanged) drawRegion();
      drawStretch();
    },
    pieceDone: function (pieceId) { if (you) { doneHere[pieceId] = you.stretch; drawStretch(); } },
    wantsStretch: function () { return you ? you.stretch : 0; },
    redraw: drawAll
  };
  globalThis.RangeMap = RangeMap;
})();
