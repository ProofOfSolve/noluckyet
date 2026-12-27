/* No Luck Yet — what happens after the key is found (or in a rehearsal, after a test key is given).
 *
 *   1. read the wallet's unspent outputs
 *   2. choose a fee comfortably above Slipstream's minimum
 *   3. build and sign the payout on this machine (lib/payout.js), checking every byte
 *   4. save it and show it BEFORE sending anything, so the finder never depends on us
 *   5. send it through our relay straight to MARA's Slipstream, which keeps it private until mined
 *   6. if the relay cannot be reached, hand the finder the copy-and-paste route instead
 *   7. watch until it is mined
 *
 * Needs lib/address.js and lib/payout.js. The page supplies `store` (remembers across reloads)
 * and `on` (what to show).
 */
(function (global) {
  'use strict';
  var PUZZLE_ADDRESS = '1PWo3JeB9jrGwfHDNpdGK54CRas7fsVzXU';

  function wait(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  async function getJSON(url, init) {
    var r = await fetch(url, init); var j = null; try { j = await r.json(); } catch (e) {}
    return { status: r.status, body: j };
  }

  async function run(o) {
    var P = global.NoLuckPayout, api = o.api || '/api/', on = o.on || {}, store = o.store;
    var say = function (t) { on.step && on.step(t); };
    var R = o.rehearsal || null;
    var walletAddress = R ? R.walletAddress : PUZZLE_ADDRESS;
    var saved = null; try { saved = JSON.parse(store.get('nly.payoutTx') || 'null'); } catch (e) {}
    var tx;

    if (saved && saved.key === o.keyHex && saved.walletAddress === walletAddress) {
      tx = saved;                                   // a reload: never build a second, different transaction
      say('Picking up the payout already built');
    } else {
      say('Reading the wallet');
      var utxos = null;
      for (var a = 0; a < 3 && !utxos; a++) {
        try {
          var w = await getJSON(api + 'payout/wallet?address=' + walletAddress);
          if (w.body && w.body.ok) utxos = w.body.utxos;
        } catch (e) {}
        if (!utxos) {
          try { var m = await getJSON('https://mempool.space/api/address/' + walletAddress + '/utxo'); if (Array.isArray(m.body)) utxos = m.body; } catch (e) {}
        }
        if (!utxos) await wait(2000 * (a + 1));
      }
      if (!utxos) throw new Error('could not read the wallet from the network. Nothing has been sent. Try again in a minute.');
      utxos = utxos.filter(function (u) { return !u.status || u.status.confirmed; });

      say('Checking the going fee');
      var floor = 2, market = 10;
      try { var r = await getJSON(api + 'payout/rates'); if (r.body && r.body.slipstream) floor = Number(r.body.slipstream.submit_fee_rate) || floor; if (r.body && r.body.market) market = Number(r.body.market.fastestFee) || market; } catch (e) {}
      // well above Slipstream's own minimum, so it is never refused for being too cheap
      var feeRate = Math.min(300, Math.max(20, 3 * floor, 2 * market));

      say('Building and signing the payout on this computer');
      var built = P.makePayout({ keyHex: o.keyHex, utxos: utxos, finderAddress: o.finderAddress, feeRate: feeRate,
        rehearsal: R ? { siteSats: BigInt(R.siteSats), minFinderSats: BigInt(R.minFinderSats || 1000), siteAddress: R.siteAddress, walletH160: R.walletH160 } : undefined });
      tx = { key: o.keyHex, walletAddress: walletAddress, hex: built.hex, txid: built.txid, fee: String(built.fee), feeRate: built.feeRate,
             outputs: built.outputs, checks: built.checks.length, sent: false, builtAt: Date.now() };
      store.set('nly.payoutTx', JSON.stringify(tx));
    }
    on.built && on.built(tx);

    if (!tx.sent) {
      say('Sending it privately to MARA');
      var ok = false, last = '';
      for (var t = 0; t < 4 && !ok; t++) {
        try {
          var s = await getJSON(api + 'payout/send', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tx_hex: tx.hex }) });
          if (s.body && s.body.ok) { ok = true; tx.slipstream = s.body.slipstream; }
          else last = (s.body && (s.body.error || JSON.stringify(s.body.slipstream))) || ('answer ' + s.status);
        } catch (e) { last = String(e && e.message || e); }
        if (!ok) await wait(3000 * (t + 1));
      }
      if (ok) { tx.sent = true; tx.sentAt = Date.now(); store.set('nly.payoutTx', JSON.stringify(tx)); on.sent && on.sent(tx); }
      else on.manual && on.manual(tx, last);
    } else on.sent && on.sent(tx);

    // watch for it to be mined, whichever way it was sent
    say('Waiting for MARA to mine it');
    for (;;) {
      try {
        var st = await getJSON(api + 'payout/status?txid=' + tx.txid);
        var c = st.body && st.body.chain;
        if (c && c.confirmed) { tx.minedIn = c.block_height; store.set('nly.payoutTx', JSON.stringify(tx)); on.mined && on.mined(tx); return tx; }
        on.waiting && on.waiting(tx, st.body && st.body.slipstream);
      } catch (e) {}
      await wait(o.pollMs || 60000);
    }
  }

  global.NoLuckPayoutFlow = { run: run };
})(typeof window !== 'undefined' ? window : globalThis);
