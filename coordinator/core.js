// No Luck Yet — the coordinator. Runs on Cloudflare (Pages Functions + D1).
//
// It lends out pieces of puzzle 71's range so that no two people sweep the same keys, keeps a
// public register of what has been swept, and refuses to count a piece as swept unless the
// player hands back the three check keys hidden in it, which can only be found by sweeping.
//
// It never sees a private key that matters, a payout address, an email or an IP address.

import { keyToHash160Hex } from './crypto.js';
import { handlePayout } from './relay.js';
import { alertLater, PUZZLE_ADDRESS, utc } from './alerts.js';

export const R0 = 1n << 70n;                 // puzzle 71's range starts here ...
export const STRETCH_BITS = 44n;             // p71.site's stretches: 2^44 keys
export const PIECE_BITS = 36n;               // ours: 2^36 keys, 256 to a stretch
export const PIECES_PER_STRETCH = 256;
export const STRETCHES = 1 << 26;            // stretches numbered 1 .. 2^26, as p71.site does
export const PIECE_SIZE = 1n << PIECE_BITS;
export const CHECKS_PER_PIECE = 3;
export const LEASE_MS = 10 * 60 * 1000;      // a loan lapses 10 minutes after the last check-in
export const MAX_RATE = 20e9;                // keys a second no single machine can beat; quicker hand-ins are refused
export const STRIKES_TO_BAN = 3;
export const SYNC_EVERY_MS = 60 * 60 * 1000; // look at p71.site's cleared count about once an hour
// p71.site, read gently: one small request for its totals each hour, and only when that changes, its
// full list in one download (about 25 KB). Found 26 Dec 2026: its paged list (/cleared?page=) repeats
// entries across pages, because most of its entries share one clearing time, so reading it page by
// page reached only 1,732 of its 2,793 blocks. The download has every one. The download is throttled,
// so when it says no, the newest page is read instead (new clears always show there) and the download
// is tried again the next hour.
const P71_DEFAULT = 'https://p71.site/ranges/puzzle71';
const P71_PAGE = 100;                         // their page size, for the newest page
const P71_COUNT_SLACK = 5;
const P71_AGENT = 'NoLuckYet-coordinator/1.0 (+https://noluckyet.com; reads the cleared list so nobody sweeps it twice)';

// Settings. The defaults are the real ones. Only when DEV=1 (set in .dev.vars, which is never
// published) can a test shorten the loan, read p71.site more often, accept quicker hand-ins, or put
// the check keys near the start of a piece so a slow test machine can find them.
function config(env) {
  const dev = env.DEV === '1';
  const num = (k, d) => (dev && env[k] != null && env[k] !== '' ? Number(env[k]) : d);
  return {
    leaseMs: num('LEASE_MS', LEASE_MS),
    maxRate: num('MAX_RATE', MAX_RATE),
    syncEveryMs: num('SYNC_EVERY_MS', SYNC_EVERY_MS),
    checkSpanBits: BigInt(num('CHECK_SPAN_BITS', Number(PIECE_BITS))),
    p71Url: (dev && env.P71_URL) || P71_DEFAULT
  };
}

// Warm the elliptic-curve code once when the server starts, so the first visitor's request
// does not pay for it (start-up time has a much larger allowance than a request).
keyToHash160Hex(R0 + 1n);

// ---------------------------------------------------------------- small helpers
const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
const fail = (status, message) => json({ ok: false, error: message }, status);
const hex = big => big.toString(16);
const randomHex = bytes => Array.from(crypto.getRandomValues(new Uint8Array(bytes)), b => b.toString(16).padStart(2, '0')).join('');
function randomBelow(n) {                    // uniform integer in [0, n) for n up to 2^53
  const lim = Math.floor(2 ** 53 / n) * n;
  for (;;) {
    const w = crypto.getRandomValues(new Uint32Array(2));
    const v = (w[0] & 0x1fffff) * 2 ** 32 + w[1];
    if (v < lim) return v % n;
  }
}
function randomBigBelow(bits) {              // uniform BigInt in [0, 2^bits)
  let v = 0n;
  for (const w of crypto.getRandomValues(new Uint32Array(Math.ceil(Number(bits) / 32)))) v = (v << 32n) | BigInt(w);
  return v & ((1n << bits) - 1n);
}
export const pieceStart = id => R0 + BigInt(id) * PIECE_SIZE;
export const stretchOfPiece = id => Math.floor(id / PIECES_PER_STRETCH) + 1;
const PLAYER_RE = /^[0-9a-f]{32}$/;
function cleanName(raw) {
  const n = String(raw || '').normalize('NFKC').replace(/[^\p{L}\p{N} _.\-]/gu, '').replace(/\s+/g, ' ').trim().slice(0, 24);
  return n || 'anonymous';
}
const normKey = k => {                       // a hex key as sent by a player -> canonical BigInt, or null
  if (typeof k !== 'string' || !/^(0x)?[0-9a-fA-F]{1,64}$/.test(k)) return null;
  return BigInt(k.startsWith('0x') ? k : '0x' + k);
};
async function body(request) {
  const len = Number(request.headers.get('content-length') || 0);
  if (len > 4096) throw new Error('request too large');
  const text = await request.text();
  if (text.length > 4096) throw new Error('request too large');
  return text ? JSON.parse(text) : {};
}

// ---------------------------------------------------------------- p71.site's cleared list
// Gentle by design. Each hour: one small request for their totals. Only when their cleared count
// has changed do we read the list itself, newest first, 100 at a time, a second apart, and stop as
// soon as a whole page holds nothing new. A first read of the full list (28 pages today) is spread
// over a few hours, at most 10 pages at a time, carrying on where it left off.
// Every entry is checked: its number must be a real stretch AND its start must be exactly where
// that number's stretch starts, so a change in their numbering can never cross off the wrong ground.
export function parseClearedPage(json) {
  if (!Array.isArray(json)) throw new Error('p71.site sent something other than a list');
  const out = [];
  for (const e of json) {
    const n = Number(e && e.rangeNumber);
    if (!Number.isSafeInteger(n) || n < 1 || n > STRETCHES) throw new Error('stretch number out of range: ' + String(e && e.rangeNumber).slice(0, 20));
    const start = R0 + BigInt(n - 1) * (1n << STRETCH_BITS);
    if (typeof e.startHex !== 'string' || !/^[0-9a-fA-F]{1,20}$/.test(e.startHex) || BigInt('0x' + e.startHex) !== start)
      throw new Error('stretch ' + n + ' does not start where our numbering says; not using the list');
    out.push(n);
  }
  return out;
}

async function metaGet(db, k) { const r = await db.prepare('SELECT v FROM meta WHERE k = ?').bind(k).first(); return r ? r.v : null; }
const metaSet = (db, k, v) => db.prepare('INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').bind(k, String(v));

async function p71Get(base, path) {
  let res;
  try { res = await fetch(base + path, { headers: { 'user-agent': P71_AGENT, accept: 'application/json' } }); }
  catch (e) { throw new Error('could not reach p71.site'); }
  if (!res.ok) throw new Error('p71.site answered ' + res.status);
  try { return await res.json(); } catch (e) { throw new Error('p71.site sent something that is not JSON'); }
}

async function p71Text(base, path) {
  let res;
  try { res = await fetch(base + path, { headers: { 'user-agent': P71_AGENT, accept: 'text/plain' } }); }
  catch (e) { throw new Error('could not reach p71.site'); }
  if (!res.ok) { const e = new Error('p71.site answered ' + res.status); e.status = res.status; throw e; }
  return res.text();
}

// The download: one stretch number a line. Every line must be a real stretch number, and every entry
// on the newest page (whose starts are checked against our numbering) must be in it, or none of it is used.
export function parseClearedDownload(text, checked) {
  const lines = String(text).split(/\s+/).filter(Boolean), out = [];
  for (const l of lines) {
    if (!/^\d{1,9}$/.test(l)) throw new Error('p71.site\'s download has a line that is not a block number');
    const n = Number(l);
    if (n < 1 || n > STRETCHES) throw new Error('block number out of range in p71.site\'s download: ' + n);
    out.push(n);
  }
  if (!out.length) throw new Error('p71.site\'s download was empty');
  const have = new Set(out);
  for (const n of checked) if (!have.has(n)) throw new Error('p71.site\'s download is missing block ' + n + ' from its own newest page; not using it');
  return out;
}

async function insertCleared(db, list) {
  let fresh = 0;
  for (let i = 0; i < list.length; i += 200) {
    const res = await db.batch(list.slice(i, i + 200).map(n => db.prepare('INSERT OR IGNORE INTO outside_cleared (n) VALUES (?)').bind(n)));
    fresh += res.reduce((t, r) => t + ((r && r.meta && r.meta.changes) || 0), 0);
  }
  return fresh;
}

export async function syncOutside(env, now = Date.now()) {
  const db = env.DB, base = config(env).p71Url;
  await metaSet(db, 'sync_tried', now).run();           // set first, so a failure does not cause a stampede of retries
  try {
    const meta = await p71Get(base, '/meta');
    const theirs = Number(meta && meta.clearedCountDecimal);
    if (!Number.isSafeInteger(theirs) || theirs < 0) throw new Error('p71.site\'s totals were not readable');
    const seen = Number(await metaGet(db, 'outside_seen') || -1);
    const have = (await db.prepare('SELECT COUNT(*) AS c FROM outside_cleared').first()).c;
    // Nothing new, and we hold their whole list: one request and done. (Their count has run one
    // above the entries they actually list, so a small gap is allowed.)
    if (theirs === seen && have >= theirs - P71_COUNT_SLACK) {
      await db.batch([metaSet(db, 'sync_ok', now), metaSet(db, 'sync_error', '')]);
      return { ok: true, unchanged: true, requests: 1 };
    }
    // the newest page, checked entry by entry against our numbering
    const newest = parseClearedPage(await p71Get(base, '/cleared?page=1&limit=' + P71_PAGE));
    let requests = 2, added = 0, complete = false, note = '';
    try {
      const all = parseClearedDownload(await p71Text(base, '/cleared-download?duration=all'), newest);
      requests++;
      added = await insertCleared(db, all.concat(newest));
      complete = true;
    } catch (e) {
      requests++;
      if (!/^p71\.site answered|^could not reach/.test(e.message)) throw e;   // a bad list: use none of it
      added = await insertCleared(db, newest);                                  // throttled: newest page only, try the whole list next hour
      note = 'full list not available this hour (' + e.message + '); read its newest ' + newest.length;
    }
    // p71.site only ever adds to its list; we never take a block off ours because it went missing there
    const count = (await db.prepare('SELECT COUNT(*) AS c FROM outside_cleared').first()).c;
    const sets = [metaSet(db, 'outside_count', count), metaSet(db, 'sync_error', note)];
    if (complete) sets.push(metaSet(db, 'outside_seen', theirs), metaSet(db, 'sync_ok', now));
    await db.batch(sets);
    return { ok: true, finished: complete, added, count, requests, note };
  } catch (e) {
    await metaSet(db, 'sync_error', String(e.message || e)).run();
    return { ok: false, error: String(e.message || e) };
  }
}

async function maybeSync(env, ctx) {
  const tried = Number(await metaGet(env.DB, 'sync_tried') || 0);
  if (Date.now() - tried > config(env).syncEveryMs) {
    const p = syncOutside(env).catch(() => {});
    if (ctx && ctx.waitUntil) ctx.waitUntil(p); else await p;
  }
}

// ---------------------------------------------------------------- handing out pieces
function makeChecks(id, cfg) {
  const start = pieceStart(id);
  const keys = new Set();
  while (keys.size < CHECKS_PER_PIECE) keys.add(start + randomBigBelow(cfg.checkSpanBits));
  const list = [...keys];
  return { keys: list.map(hex), h160: list.map(keyToHash160Hex) };
}

function pieceReply(row, now) {
  return {
    ok: true,
    piece: row.id,
    stretch: row.stretch,
    start: hex(pieceStart(row.id)),
    size: hex(PIECE_SIZE),
    checks: JSON.parse(row.check_h160),
    token: row.token,
    expiresAt: row.expires_at,
    checkInEvery: 60 * 1000,
    serverTime: now
  };
}

async function openNewStretch(db, now) {
  for (let tries = 0; tries < 20; tries++) {
    const n = 1 + randomBelow(STRETCHES);
    const r = await db.prepare(
      'INSERT INTO stretches (n, opened_at, next_piece, swept) SELECT ?, ?, 1, 0 ' +
      'WHERE NOT EXISTS (SELECT 1 FROM outside_cleared WHERE n = ?) AND NOT EXISTS (SELECT 1 FROM stretches WHERE n = ?)'
    ).bind(n, now, n, n).run();
    if (r.meta.changes === 1) return { n, p: 0 };
  }
  throw new Error('could not find an unopened stretch');
}

async function freshPiece(db, now) {
  // take the next untouched piece of the oldest open stretch that nobody else has cleared
  const r = await db.prepare(
    'UPDATE stretches SET next_piece = next_piece + 1 WHERE n = (' +
    '  SELECT n FROM stretches WHERE next_piece < ? AND n NOT IN (SELECT n FROM outside_cleared) ORDER BY opened_at, n LIMIT 1' +
    ') AND next_piece < ? RETURNING n, next_piece - 1 AS p'
  ).bind(PIECES_PER_STRETCH, PIECES_PER_STRETCH).first();
  return r ? { n: r.n, p: r.p } : await openNewStretch(db, now);
}

export async function claim(env, ctx, input) {
  const db = env.DB, now = Date.now(), cfg = config(env), LEASE_MS = cfg.leaseMs;
  const player = String(input.player || '');
  if (!PLAYER_RE.test(player)) return fail(400, 'player must be 32 hexadecimal characters');
  const name = cleanName(input.name);
  await db.prepare('INSERT INTO players (id, name, created_at, last_seen) VALUES (?, ?, ?, ?) ' +
    'ON CONFLICT(id) DO UPDATE SET name = excluded.name, last_seen = excluded.last_seen').bind(player, name, now, now).run();
  const me = await db.prepare('SELECT banned FROM players WHERE id = ?').bind(player).first();
  if (me.banned) return fail(403, 'this player handed in too many pieces without the proof');
  await maybeSync(env, ctx);

  // already holding a live loan? give the same piece back (a reloaded page carries on)
  const held = await db.prepare("SELECT * FROM pieces WHERE player = ? AND status = 'out' AND expires_at > ? LIMIT 1").bind(player, now).first();
  if (held) {
    await db.prepare('UPDATE pieces SET expires_at = ? WHERE id = ?').bind(now + LEASE_MS, held.id).run();
    held.expires_at = now + LEASE_MS;
    return json(pieceReply(held, now));
  }

  const token = randomHex(16);
  // first, any piece that came back to the pool, or whose loan has lapsed
  for (let tries = 0; tries < 5; tries++) {
    const back = await db.prepare(
      "SELECT id FROM pieces WHERE (status = 'free' OR (status = 'out' AND expires_at < ?)) " +
      'AND stretch NOT IN (SELECT n FROM outside_cleared) ORDER BY id LIMIT 1').bind(now).first();
    if (!back) break;
    const chk = makeChecks(back.id, cfg);
    const r = await db.prepare(
      "UPDATE pieces SET status = 'out', player = ?, token = ?, check_keys = ?, check_h160 = ?, issued_at = ?, expires_at = ?, done_at = NULL " +
      "WHERE id = ? AND (status = 'free' OR (status = 'out' AND expires_at < ?))"
    ).bind(player, token, JSON.stringify(chk.keys), JSON.stringify(chk.h160), now, now + LEASE_MS, back.id, now).run();
    if (r.meta.changes === 1) return json(pieceReply(await db.prepare('SELECT * FROM pieces WHERE id = ?').bind(back.id).first(), now));
  }
  // otherwise a piece nobody has had
  const { n, p } = await freshPiece(db, now);
  const id = (n - 1) * PIECES_PER_STRETCH + p;
  const chk = makeChecks(id, cfg);
  await db.prepare(
    "INSERT INTO pieces (id, stretch, status, player, token, check_keys, check_h160, issued_at, expires_at) VALUES (?, ?, 'out', ?, ?, ?, ?, ?, ?)"
  ).bind(id, n, player, token, JSON.stringify(chk.keys), JSON.stringify(chk.h160), now, now + LEASE_MS).run();
  return json(pieceReply(await db.prepare('SELECT * FROM pieces WHERE id = ?').bind(id).first(), now));
}

async function loan(db, input) {
  const player = String(input.player || ''), token = String(input.token || ''), id = Number(input.piece);
  if (!PLAYER_RE.test(player) || !/^[0-9a-f]{32}$/.test(token) || !Number.isSafeInteger(id) || id < 0) return { error: fail(400, 'bad request') };
  const row = await db.prepare('SELECT * FROM pieces WHERE id = ?').bind(id).first();
  if (!row || row.status !== 'out' || row.player !== player || row.token !== token)
    return { error: fail(409, 'this piece is no longer lent to you') };
  return { row, player };
}

export async function checkIn(env, ctx, input) {
  const db = env.DB, now = Date.now(), LEASE_MS = config(env).leaseMs;
  const { row, player, error } = await loan(db, input);
  if (error) return error;
  await db.batch([
    db.prepare("UPDATE pieces SET expires_at = ? WHERE id = ? AND status = 'out' AND token = ?").bind(now + LEASE_MS, row.id, row.token),
    db.prepare('UPDATE players SET last_seen = ? WHERE id = ?').bind(now, player)
  ]);
  // if someone else has published this stretch as cleared since the piece was lent, say so:
  // the page can let it go and take a piece that still needs sweeping
  const elsewhere = await db.prepare('SELECT 1 AS x FROM outside_cleared WHERE n = ?').bind(row.stretch).first();
  return json({ ok: true, expiresAt: now + LEASE_MS, serverTime: now, clearedElsewhere: !!elsewhere });
}

export async function handIn(env, ctx, input) {
  const db = env.DB, now = Date.now();
  const { row, player, error } = await loan(db, input);
  if (error) return error;

  const want = JSON.parse(row.check_keys).map(k => BigInt('0x' + k));
  const given = input.found && typeof input.found === 'object' ? input.found : {};
  const ok = want.every((k, i) => normKey(given[i + 1]) === k);
  const tooFast = (now - row.issued_at) / 1000 < Number(PIECE_SIZE) / config(env).maxRate;

  if (ok && !tooFast) {
    const r = await db.prepare(
      "UPDATE pieces SET status = 'swept', done_at = ?, token = NULL, check_keys = NULL, check_h160 = NULL, expires_at = NULL " +
      "WHERE id = ? AND status = 'out' AND token = ?").bind(now, row.id, row.token).run();
    if (r.meta.changes !== 1) return fail(409, 'this piece is no longer lent to you');
    await db.batch([
      db.prepare('UPDATE players SET pieces = pieces + 1, last_seen = ? WHERE id = ?').bind(now, player),
      db.prepare('UPDATE stretches SET swept = swept + 1 WHERE n = ?').bind(row.stretch)
    ]);
    return json({ ok: true, counted: true, piece: row.id });
  }

  // Not proved. Put this piece back, and put back everything this player has ever been
  // credited with, because ground a cheat claims to have swept cannot be trusted.
  const theirs = await db.prepare("SELECT stretch, COUNT(*) AS c FROM pieces WHERE player = ? AND status = 'swept' GROUP BY stretch").bind(player).all();
  const stmts = [
    db.prepare("UPDATE pieces SET status = 'free', player = NULL, token = NULL, check_keys = NULL, check_h160 = NULL, expires_at = NULL WHERE id = ?").bind(row.id),
    db.prepare("UPDATE pieces SET status = 'free', player = NULL, done_at = NULL WHERE player = ? AND status = 'swept'").bind(player),
    db.prepare('UPDATE players SET pieces = 0, strikes = strikes + 1, banned = CASE WHEN strikes + 1 >= ? THEN 1 ELSE banned END WHERE id = ?').bind(STRIKES_TO_BAN, player)
  ];
  for (const s of theirs.results) stmts.push(db.prepare('UPDATE stretches SET swept = swept - ? WHERE n = ?').bind(s.c, s.stretch));
  await db.batch(stmts);
  return json({ ok: false, counted: false, error: tooFast ? 'handed in faster than any machine could sweep it' : 'the check keys were missing or wrong',
                piecesPutBack: 1 + theirs.results.reduce((a, s) => a + s.c, 0) }, 422);
}

// Letting a piece go on purpose (the player pressed Stop and left): it goes straight back.
export async function release(env, ctx, input) {
  const db = env.DB;
  const { row, error } = await loan(db, input);
  if (error) return error;
  await db.prepare("UPDATE pieces SET status = 'free', player = NULL, token = NULL, check_keys = NULL, check_h160 = NULL, expires_at = NULL WHERE id = ? AND token = ?")
    .bind(row.id, row.token).run();
  return json({ ok: true });
}

// ---------------------------------------------------------------- public figures
export async function stats(env, ctx) {
  const db = env.DB, now = Date.now();
  await maybeSync(env, ctx);
  const [swept, players, online, top, stretchCount] = await db.batch([
    db.prepare("SELECT COUNT(*) AS c FROM pieces WHERE status = 'swept'"),
    db.prepare('SELECT COUNT(*) AS c FROM players WHERE pieces > 0'),
    db.prepare('SELECT COUNT(*) AS c FROM players WHERE last_seen > ?').bind(now - 5 * 60 * 1000),
    db.prepare('SELECT name, pieces FROM players WHERE pieces > 0 AND banned = 0 ORDER BY pieces DESC, created_at LIMIT 20'),
    db.prepare('SELECT COUNT(*) AS c FROM stretches')
  ]);
  const piecesSwept = swept.results[0].c;
  const sweeping = await sweepersNow(db, now);
  return json({
    ok: true,
    piecesSwept,
    keysSwept: (BigInt(piecesSwept) * PIECE_SIZE).toString(),
    pieceSize: PIECE_SIZE.toString(),
    stretchesStarted: stretchCount.results[0].c,
    players: players.results[0].c,
    online: online.results[0].c,
    top: top.results.map(r => ({ name: r.name, pieces: r.pieces, keys: (BigInt(r.pieces) * PIECE_SIZE).toString() })),
    sweepers: sweeping.list,
    totalRate: sweeping.totalRate,
    outside: {
      source: 'p71.site',
      stretchesCleared: Number(await metaGet(db, 'outside_count') || 0),
      stretchSize: (1n << STRETCH_BITS).toString(),
      lastRead: Number(await metaGet(db, 'sync_ok') || 0) || null,
      lastError: (await metaGet(db, 'sync_error')) || null
    },
    serverTime: now
  });
}

// Who is sweeping right now (seen in the last five minutes), one line per name: a person with two
// machines shows once, with both machines' speeds added up. A machine's speed is measured, not
// reported by it: the size of the last piece it proved, over the time between lending and hand-in.
// A machine that has not proved a piece yet shows no speed until it has.
export const SWEEPING_WINDOW_MS = 5 * 60 * 1000;
export async function sweepersNow(db, now = Date.now()) {
  const since = now - SWEEPING_WINDOW_MS;
  const [machines, totals] = await db.batch([
    db.prepare(
      "SELECT pl.name, (SELECT p.done_at - p.issued_at FROM pieces p WHERE p.player = pl.id AND p.status = 'swept' " +
      "ORDER BY p.done_at DESC LIMIT 1) AS ms FROM players pl WHERE pl.last_seen > ? AND pl.banned = 0").bind(since),
    db.prepare(
      "SELECT lower(trim(name)) AS k, SUM(pieces) AS pieces FROM players WHERE banned = 0 AND lower(trim(name)) IN " +
      "(SELECT lower(trim(name)) FROM players WHERE last_seen > ? AND banned = 0) GROUP BY k").bind(since)
  ]);
  const allTime = new Map(totals.results.map(r => [r.k, r.pieces]));
  const byName = new Map();
  for (const m of machines.results) {
    const k = String(m.name).trim().toLowerCase();
    const e = byName.get(k) || { name: String(m.name).trim(), machines: 0, measured: 0, rate: 0 };
    e.machines++;
    if (m.ms > 0) { e.measured++; e.rate += Number(PIECE_SIZE) * 1000 / m.ms; }
    byName.set(k, e);
  }
  const list = [...byName.entries()].map(([k, e]) => {
    const pieces = allTime.get(k) || 0;
    return { name: e.name, machines: e.machines, rate: e.measured ? Math.round(e.rate) : null,
             pieces, keys: (BigInt(pieces) * PIECE_SIZE).toString() };
  }).sort((a, b) => (b.rate || 0) - (a.rate || 0) || b.pieces - a.pieces);
  return { list, totalRate: Math.round(list.reduce((t, e) => t + (e.rate || 0), 0)) };
}

export async function register(env, ctx, url) {
  const db = env.DB;
  const before = Number(url.searchParams.get('before') || Number.MAX_SAFE_INTEGER);
  const rows = await db.prepare(
    "SELECT p.id, p.done_at, pl.name FROM pieces p LEFT JOIN players pl ON pl.id = p.player " +
    "WHERE p.status = 'swept' AND p.done_at < ? ORDER BY p.done_at DESC LIMIT 100").bind(before).all();
  return json({
    ok: true,
    pieces: rows.results.map(r => ({ piece: r.id, stretch: stretchOfPiece(r.id), start: hex(pieceStart(r.id)),
      end: hex(pieceStart(r.id) + PIECE_SIZE - 1n), by: r.name || null, at: r.done_at })),
    next: rows.results.length === 100 ? rows.results[rows.results.length - 1].done_at : null
  });
}

// ---------------------------------------------------------------- routing
// ---------------------------------------------------------------- the map on the sweep page
// Three zoom levels: the whole range as 4,096 regions of 16,384 stretches; one region stretch
// by stretch; one stretch piece by piece. Only real records: p71.site's cleared list and ours.
export const REGION_STRETCHES = 16384;
export async function map(env, ctx, url) {
  const db = env.DB, now = Date.now(), R = REGION_STRETCHES;
  const n = Number(url.searchParams.get('stretch') || 0);
  if (!Number.isSafeInteger(n) || n < 0 || n > STRETCHES) return fail(400, 'bad stretch');
  const qs = [
    // R is written into the SQL as a whole number: a bound JavaScript number arrives as a real, and
    // SQLite would then divide with fractions instead of grouping.
    db.prepare(`SELECT (n - 1) / ${R} AS r, COUNT(*) AS c FROM outside_cleared GROUP BY r`),
    db.prepare(`SELECT (n - 1) / ${R} AS r, SUM(swept) AS s FROM stretches WHERE swept > 0 GROUP BY r`)
  ];
  const r0 = n ? Math.floor((n - 1) / R) * R + 1 : 0;
  if (n) qs.push(
    db.prepare('SELECT n FROM outside_cleared WHERE n BETWEEN ? AND ?').bind(r0, r0 + R - 1),
    db.prepare('SELECT n, swept FROM stretches WHERE swept > 0 AND n BETWEEN ? AND ?').bind(r0, r0 + R - 1),
    db.prepare("SELECT id, status FROM pieces WHERE stretch = ? AND (status = 'swept' OR (status = 'out' AND expires_at >= ?))").bind(n, now));
  const res = await db.batch(qs);
  const regions = new Map();
  for (const row of res[0].results) regions.set(row.r, [row.r, row.c, 0]);
  for (const row of res[1].results) (regions.get(row.r) || regions.set(row.r, [row.r, 0, 0]).get(row.r))[2] = row.s;
  const out = { ok: true, regionStretches: R, regions: [...regions.values()] };
  if (n) {
    out.region = { first: r0, outside: res[2].results.map(r => r.n), ours: res[3].results.map(r => [r.n, r.swept]) };
    out.stretch = { n, pieces: res[4].results.map(r => [r.id - (n - 1) * PIECES_PER_STRETCH, r.status === 'swept' ? 's' : 'o']) };
  }
  return json(out);
}

// ---------------------------------------------------------------- a machine reports a find
// The sweep page calls this the moment its graphics card finds the puzzle key and the page has
// checked it a second way. It sends no key, only which piece, so this cannot be verified here:
// it is an early warning, and the alert says so. It must come from the player the piece was lent
// to, and each player can raise it at most once every 30 minutes.
export const FOUND_ALERT_EVERY_MS = 30 * 60 * 1000;
export async function reportFound(env, ctx, input) {
  const db = env.DB, now = Date.now();
  const player = String(input.player || ''), piece = Number(input.piece);
  if (!/^[0-9a-f]{32}$/.test(player) || !Number.isSafeInteger(piece) || piece < 0) return fail(400, 'bad request');
  const row = await db.prepare('SELECT p.id, p.stretch, pl.name, pl.banned FROM pieces p JOIN players pl ON pl.id = p.player WHERE p.id = ? AND p.player = ?').bind(piece, player).first();
  if (!row || row.banned) return fail(403, 'that piece is not yours');
  const k = 'found_alert_' + player;
  const last = Number(await metaGet(db, k) || 0);
  if (now - last < FOUND_ALERT_EVERY_MS) return json({ ok: true, alerted: false, note: 'already reported' });
  await metaSet(db, k, now).run();
  alertLater(env, ctx,
    'No Luck Yet: a machine reports FINDING the puzzle 71 key.\n\n' +
    'Sweeper: ' + String(row.name).slice(0, 40) + '\n' +
    'Piece ' + row.id.toLocaleString('en-US') + ', block ' + row.stretch.toLocaleString('en-US') + '\n' +
    'Reported: ' + utc(now) + '\n\n' +
    'Not verified yet. Its page now builds the payout and sends it privately to MARA; you will get a second alert when that passes through the relay. ' +
    'The wallet: https://mempool.space/address/' + PUZZLE_ADDRESS);
  return json({ ok: true, alerted: true });
}

export async function handle(request, env, ctx) {
  const url = new URL(request.url);
  const route = url.pathname.replace(/^\/api\/?/, '').replace(/\/$/, '');
  try {
    if (route.startsWith('payout/')) { const r = await handlePayout(request, env, route, url, ctx); if (r) return r; }
    if (request.method === 'GET' && route === 'stats') return await stats(env, ctx);
    if (request.method === 'GET' && route === 'register') return await register(env, ctx, url);
    if (request.method === 'GET' && route === 'map') return await map(env, ctx, url);
    if (request.method === 'POST') {
      const input = await body(request);
      if (route === 'claim') return await claim(env, ctx, input);
      if (route === 'checkin') return await checkIn(env, ctx, input);
      if (route === 'handin') return await handIn(env, ctx, input);
      if (route === 'release') return await release(env, ctx, input);
      if (route === 'found') return await reportFound(env, ctx, input);
    }
    return fail(404, 'no such thing');
  } catch (e) {
    if (e instanceof SyntaxError || /too large/.test(e.message)) return fail(400, 'bad request');
    console.error('coordinator error on ' + request.method + ' ' + url.pathname + ': ' + (e && e.stack || e));
    return fail(500, 'something went wrong on our side');
  }
}
