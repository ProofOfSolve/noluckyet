/* No Luck Yet — behaviour for the home page and the register.
   Every number shown comes from the coordinator (/api/stats, /api/register), which counts only
   pieces that were swept and proved, and p71.site's published list. If it cannot be read, the
   page says so instead of showing a number. */
(function () {
  'use strict';

  var RANGE = Math.pow(2, 70);          // keys in puzzle 71's range
  var STRETCHES = 67108864;
  var STRETCH_KEYS = Math.pow(2, 44);
  var POWERBALL = 292201338;            // odds of one jackpot ticket

  function big(n) {
    var u = [[1e21, 'sextillion'], [1e18, 'quintillion'], [1e15, 'quadrillion'], [1e12, 'trillion'],
             [1e9, 'billion'], [1e6, 'million']];
    for (var i = 0; i < u.length; i++) {
      if (n >= u[i][0]) {
        var x = n / u[i][0];
        return (x >= 100 ? Math.round(x) : x.toFixed(1).replace(/\.0$/, '')) + ' ' + u[i][1];
      }
    }
    return Math.round(n).toLocaleString('en-US');
  }
  var fmt = function (n) { return Number(n).toLocaleString('en-US'); };
  var $ = function (id) { return document.getElementById(id); };
  function setAll(name, text) {
    document.querySelectorAll('[data-stat="' + name + '"]').forEach(function (el) { el.textContent = text; });
  }
  function ago(ms) {
    var m = Math.round((Date.now() - ms) / 60000);
    if (m < 1) return 'just now';
    if (m < 60) return m + (m === 1 ? ' minute ago' : ' minutes ago');
    var h = Math.round(m / 60);
    if (h < 48) return h + (h === 1 ? ' hour ago' : ' hours ago');
    return Math.round(h / 24) + ' days ago';
  }

  /* ---------- the odds calculator (home page) ---------- */
  var card = $('card'), hours = $('hours'), hoursOut = $('hoursOut'),
      oddsOut = $('oddsOut'), ticketsOut = $('ticketsOut');
  function drawOdds() {
    if (!card || !hours) return;
    var done = Number(card.value) * 1e6 * Number(hours.value) * 3600;
    var t = done / RANGE * POWERBALL;
    hoursOut.textContent = hours.value;
    oddsOut.textContent = '1 in ' + big(RANGE / done);
    ticketsOut.textContent = t < 0.95
      ? 'Worse than a single Powerball ticket, at the jackpot.'
      : t < 1.5
        ? 'About the same as one Powerball ticket, at the jackpot.'
        : 'About the same as ' + Math.round(t) + ' Powerball tickets, at the jackpot.';
  }
  if (card) card.addEventListener('change', drawOdds);
  if (hours) { hours.addEventListener('input', drawOdds); hours.addEventListener('change', drawOdds); }
  drawOdds();

  /* ---------- live figures ---------- */
  function stats() {
    fetch('/api/stats', { cache: 'no-store' }).then(function (r) { return r.json(); }).then(function (st) {
      if (!st || !st.ok) throw new Error();
      setAll('pieces', fmt(st.piecesSwept));
      setAll('keys', Number(st.keysSwept) ? big(Number(st.keysSwept)) : '0');
      setAll('players', fmt(st.players));
      setAll('online', fmt(st.online));
      var out = st.outside || {}, cleared = out.stretchesCleared || 0;
      setAll('outside', fmt(cleared));
      var keys = cleared * STRETCH_KEYS;
      setAll('outsidekeys', (keys ? big(keys) : '0') + ' keys, which is ' + (keys / RANGE * 100).toFixed(4) + '%');
      var bar = $('out-bar'); if (bar) bar.style.width = Math.min(100, cleared / STRETCHES * 100 * 100) + '%';
      setAll('lastread', out.lastError && /not available this hour/.test(out.lastError) ? 'Newest blocks read; whole list again next hour'
        : out.lastError ? 'Last try failed (' + out.lastError + ')' + (out.lastRead ? '. Last read ' + ago(out.lastRead) : '')
        : out.lastRead ? 'Read ' + ago(out.lastRead) : 'Not read yet');
      setAll('outsidepct', (cleared / STRETCHES * 100).toFixed(4) + '%');
      setAll('totalrate', st.totalRate ? big(st.totalRate) : '0');
      var empty = $('reg-empty'); if (empty) empty.classList.toggle('hide', st.piecesSwept > 0);
      drawNow(st.sweepers || []);
    }).catch(function () {
      ['pieces', 'keys', 'players', 'online', 'outside', 'outsidekeys', 'outsidepct', 'totalrate'].forEach(function (k) { setAll(k, '–'); });
      var nr = $('now-rows'); if (nr) nr.innerHTML = '<tr><td colspan="4">Could not reach our server just now.</td></tr>';
      setAll('lastread', 'Could not reach our server just now');
    });
  }
  if (document.querySelector('[data-stat]')) { stats(); setInterval(stats, 30000); }

  /* ---------- who is sweeping now (home page) ---------- */
  function drawNow(list) {
    var rows = $('now-rows'); if (!rows) return;
    rows.textContent = '';
    if (!list.length) {
      var tr = document.createElement('tr'), td = document.createElement('td');
      td.colSpan = 4; td.textContent = 'Nobody is sweeping this minute. Start sweeping and you will be first on this list.';
      tr.appendChild(td); rows.appendChild(tr); return;
    }
    list.forEach(function (s) {
      var tr = document.createElement('tr');
      [s.name, String(s.machines), s.rate ? big(s.rate) + ' keys a second' : 'measuring its first piece', big(Number(s.keys)) === '0' ? '0 keys' : big(Number(s.keys)) + ' keys']
        .forEach(function (t, i) { var td = document.createElement(i ? 'td' : 'th'); if (!i) td.scope = 'row'; td.textContent = t; tr.appendChild(td); });
      rows.appendChild(tr);
    });
  }

  /* ---------- the register ---------- */
  var rows = $('reg-rows');
  if (rows) {
    var next = null, shown = 0;
    var when = function (ms) { return new Date(ms).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }); };
    var cell = function (tr, text, mono) { var td = document.createElement('td'); td.textContent = text; if (mono) td.className = 'mono'; tr.appendChild(td); };
    var page = function (before) {
      return fetch('/api/register' + (before ? '?before=' + before : ''), { cache: 'no-store' }).then(function (r) { return r.json(); })
        .then(function (j) { if (!j || !j.ok) throw new Error(); return j; });
    };
    var load = function () {
      $('reg-more').disabled = true;
      page(next).then(function (j) {
        if (!shown) rows.textContent = '';
        j.pieces.forEach(function (p) {
          var tr = document.createElement('tr');
          cell(tr, when(p.at)); cell(tr, fmt(p.piece)); cell(tr, fmt(p.stretch));
          cell(tr, p.start, true); cell(tr, p.end, true); cell(tr, p.by || 'someone who left no name');
          rows.appendChild(tr); shown++;
        });
        next = j.next;
        $('reg-none').classList.toggle('hide', shown > 0);
        $('reg-wrap').classList.toggle('hide', shown === 0);
        $('reg-more').classList.toggle('hide', !next);
        $('reg-more').disabled = false;
      }).catch(function () {
        if (!shown) rows.innerHTML = '<tr><td colspan="6">Could not reach our server just now. Try again in a minute.</td></tr>';
        $('reg-more').disabled = false;
      });
    };
    $('reg-more').addEventListener('click', load);
    load();

    // the whole list as a plain text file, one piece a line, built from the same public pages
    $('reg-download').addEventListener('click', function () {
      var b = $('reg-download'), before = null, pages = 0, lines = [
        '# No Luck Yet register: pieces of Bitcoin puzzle 71 swept and proved',
        '# piece, stretch (p71.site numbering), first key, last key, swept by, swept at (UTC)'];
      b.disabled = true; b.textContent = 'Gathering…';
      var step = function () {
        page(before).then(function (j) {
          j.pieces.forEach(function (p) { lines.push([p.piece, p.stretch, p.start, p.end, (p.by || '').replace(/,/g, ' '), new Date(p.at).toISOString()].join(', ')); });
          before = j.next; pages++;
          if (before && pages < 1000) { b.textContent = 'Gathering… ' + fmt(lines.length - 2); return step(); }
          var a = document.createElement('a');
          a.href = URL.createObjectURL(new Blob([lines.join('\n') + '\n'], { type: 'text/plain' }));
          a.download = 'noluckyet-register.txt'; document.body.appendChild(a); a.click(); a.remove();
          b.disabled = false; b.textContent = 'Download the whole list';
        }).catch(function () { b.disabled = false; b.textContent = 'Download failed. Try again'; });
      };
      step();
    });
  }
})();
