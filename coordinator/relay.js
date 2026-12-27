// No Luck Yet — the payout relay.
//
// When a finder's page has built and signed the winning transaction, it sends it here, and this
// passes it straight on to MARA's Slipstream, which keeps it private until it is mined. The page
// cannot reach Slipstream itself (Slipstream does not accept submissions from other websites).
//
// Rules: it only passes on a transaction whose every input spends from the puzzle 71 wallet, so
// nobody can use it for anything else. It stores nothing and logs nothing about the transaction.
// It never changes a byte: the signatures would break if it did.

import { h160Hex } from './crypto.js';
import { alertLater, PUZZLE_ADDRESS, utc } from './alerts.js';

export const PUZZLE_H160 = 'f6f5431d25bbf7b12e8add9af5e3475c44a0a5b8';
const SLIPSTREAM = 'https://slipstream.mara.com';
const MEMPOOL = 'https://mempool.space';
const MAX_TX_HEX = 200000;

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });

function cfg(env) {
  const dev = env.DEV === '1';
  // A rehearsal with a few dollars uses a test wallet. Its hash160 is set on Cloudflare only for the
  // rehearsal, and removed afterwards; when set, that wallet is accepted as well as puzzle 71's.
  const rehearsal = /^[0-9a-f]{40}$/.test(env.REHEARSAL_H160 || '') ? env.REHEARSAL_H160 : null;
  return { slipstream: (dev && env.SLIPSTREAM_URL) || SLIPSTREAM, mempool: (dev && env.MEMPOOL_URL) || MEMPOOL, rehearsal };
}

// Read a legacy (non-segwit) transaction far enough to see whose wallet each input spends from.
export function spenders(txHex) {
  if (typeof txHex !== 'string' || txHex.length > MAX_TX_HEX || txHex.length % 2 || /[^0-9a-f]/i.test(txHex)) throw new Error('not a transaction');
  const b = new Uint8Array(txHex.length / 2);
  for (let i = 0; i < b.length; i++) b[i] = parseInt(txHex.substr(i * 2, 2), 16);
  let p = 0;
  const take = n => { if (p + n > b.length) throw new Error('cut short'); const s = b.subarray(p, p + n); p += n; return s; };
  const vi = () => { const f = take(1)[0]; if (f < 0xfd) return f; if (f === 0xfd) { const s = take(2); return s[0] | (s[1] << 8); } throw new Error('too big'); };
  take(4);                                                  // version
  const nIn = vi();
  if (nIn === 0 || nIn > 200) throw new Error('unexpected number of inputs');
  const out = [];
  for (let i = 0; i < nIn; i++) {
    take(36);                                               // which output it spends
    const ss = take(vi());
    take(4);                                                // sequence
    // a P2PKH spend: <push signature> <push 33-byte compressed public key>
    const sl = ss[0]; if (!(sl >= 9 && sl <= 73) || ss.length !== 1 + sl + 1 + 33 || ss[1 + sl] !== 33) throw new Error('an input is not a plain key spend');
    out.push(h160Hex(ss.subarray(2 + sl, 2 + sl + 33)));
  }
  const nOut = vi();
  if (nOut < 1 || nOut > 10) throw new Error('unexpected number of payments');
  for (let i = 0; i < nOut; i++) { take(8); take(vi()); }
  take(4);                                                  // lock time
  if (p !== b.length) throw new Error('extra bytes');
  return out;
}

async function passOn(url, init) {
  const r = await fetch(url, init);
  const text = await r.text();
  let body; try { body = JSON.parse(text); } catch (e) { body = { raw: text.slice(0, 500) }; }
  return { status: r.status, body };
}

// The transaction id, worked out from the bytes (double SHA-256, shown backwards, as Bitcoin does).
export async function txidOf(txHex) {
  const b = new Uint8Array(txHex.length / 2);
  for (let i = 0; i < b.length; i++) b[i] = parseInt(txHex.substr(i * 2, 2), 16);
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', await crypto.subtle.digest('SHA-256', b)));
  return Array.from(h.reverse(), x => x.toString(16).padStart(2, '0')).join('');
}

export async function handlePayout(request, env, route, url, ctx) {
  const c = cfg(env);
  if (request.method === 'POST' && route === 'payout/send') {
    let input;
    try { const t = await request.text(); if (t.length > MAX_TX_HEX + 200) throw new Error(); input = JSON.parse(t); } catch (e) { return json({ ok: false, error: 'bad request' }, 400); }
    let who;
    try { who = spenders(String(input.tx_hex || '')); } catch (e) { return json({ ok: false, error: 'not a transaction this relay will pass on (' + e.message + ')' }, 422); }
    const allowed = new Set([PUZZLE_H160].concat(c.rehearsal ? [c.rehearsal] : []));
    if (!who.every(h => allowed.has(h))) return json({ ok: false, error: 'this relay only passes on transactions that spend from the puzzle 71 wallet' }, 422);
    try {
      const r = await passOn(c.slipstream + '/api/transactions', {
        method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify({ tx_hex: input.tx_hex }) });
      // Tell the owner: only the transaction id (never the transaction itself), and whether MARA took it.
      const txid = await txidOf(String(input.tx_hex));
      const which = who.every(h => h === PUZZLE_H160) ? 'the puzzle 71 payout' : 'a REHEARSAL payout (test wallet)';
      const took = r.status >= 200 && r.status < 300;
      alertLater(env, ctx, (took
        ? 'No Luck Yet: ' + which + ' has passed through the relay and MARA Slipstream accepted it.\n\n'
        : 'No Luck Yet: ' + which + ' reached the relay, but MARA Slipstream answered ' + r.status + '. The finder\'s page now shows them how to send it by hand.\n\n') +
        'Transaction: ' + txid + '\n' + utc(Date.now()) + '\n\n' +
        'It appears at https://mempool.space/tx/' + txid + ' once it is mined (private until then). The wallet: https://mempool.space/address/' + PUZZLE_ADDRESS);
      return json({ ok: r.status >= 200 && r.status < 300, slipstreamStatus: r.status, slipstream: r.body }, r.status >= 200 && r.status < 300 ? 200 : 502);
    } catch (e) {
      alertLater(env, ctx, 'No Luck Yet: a puzzle 71 payout reached the relay, but the relay could not reach MARA Slipstream. The finder\'s page now shows them how to send it by hand. ' + utc(Date.now()));
      return json({ ok: false, error: 'could not reach Slipstream' }, 502);
    }
  }
  if (request.method === 'GET' && route === 'payout/rates') {
    const out = { ok: true };
    try { out.slipstream = (await passOn(c.slipstream + '/api/rates', {})).body; } catch (e) { out.slipstream = null; }
    try { out.market = (await passOn(c.mempool + '/api/v1/fees/recommended', {})).body; } catch (e) { out.market = null; }
    return json(out);
  }
  if (request.method === 'GET' && route === 'payout/status') {
    const txid = String(url.searchParams.get('txid') || '');
    if (!/^[0-9a-f]{64}$/.test(txid)) return json({ ok: false, error: 'bad txid' }, 400);
    const out = { ok: true };
    try { out.slipstream = (await passOn(c.slipstream + '/api/transactions/status?tx_id=' + txid, {})).body; } catch (e) { out.slipstream = null; }
    try { const m = await passOn(c.mempool + '/api/tx/' + txid + '/status', {}); out.chain = m.status === 200 ? m.body : null; } catch (e) { out.chain = null; }
    return json(out);
  }
  if (request.method === 'GET' && route === 'payout/wallet') {
    // the puzzle wallet's unspent outputs (or the rehearsal wallet's), for building the payout
    const addr = url.searchParams.get('address') || '1PWo3JeB9jrGwfHDNpdGK54CRas7fsVzXU';
    if (!/^[13][1-9A-HJ-NP-Za-km-z]{25,34}$/.test(addr)) return json({ ok: false, error: 'bad address' }, 400);
    try { const r = await passOn(c.mempool + '/api/address/' + addr + '/utxo', {}); return json({ ok: r.status === 200, utxos: r.body }, r.status === 200 ? 200 : 502); }
    catch (e) { return json({ ok: false, error: 'could not reach mempool.space' }, 502); }
  }
  return null;
}
