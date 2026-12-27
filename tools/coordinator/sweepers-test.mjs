// Tests the "sweeping now" list: grouped by name, speeds measured from proved pieces, running totals.
import { DatabaseSync } from 'node:sqlite';
import fs from 'fs';
const { sweepersNow, PIECE_SIZE } = await import(process.argv[2] || new URL('../../coordinator/core.js', import.meta.url).href);
let failures = 0; const check = (ok, msg) => { console.log(`   ${ok ? 'ok  ' : 'FAIL'} ${msg}`); if (!ok) failures++; };

const raw = new DatabaseSync(':memory:');
raw.exec(fs.readFileSync(new URL('../../schema.sql', import.meta.url), 'utf8'));
const stmt = (sql, args = []) => ({ sql, args, bind: (...a) => stmt(sql, a),
  first: async () => raw.prepare(sql).get(...args) ?? null, all: async () => ({ results: raw.prepare(sql).all(...args) }),
  run: async () => ({ meta: { changes: raw.prepare(sql).run(...args).changes } }) });
const db = { prepare: sql => stmt(sql), batch: async l => Promise.all(l.map(s => /^\s*SELECT/i.test(s.sql) ? s.all() : s.run())) };

const now = 1_800_000_000_000, MIN = 60_000;
let pid = 1;
function player(id, name, seenAgo, pieces, banned = 0) {
  raw.prepare('INSERT INTO players (id, name, created_at, last_seen, pieces, banned) VALUES (?, ?, 0, ?, ?, ?)').run(id, name, now - seenAgo, pieces, banned);
}
function swept(player, secs, doneAgo) {
  raw.prepare("INSERT INTO pieces (id, stretch, status, player, issued_at, done_at) VALUES (?, 1, 'swept', ?, ?, ?)")
    .run(pid++, player, now - doneAgo - secs * 1000, now - doneAgo);
}
const rateOf = secs => Number(PIECE_SIZE) / secs;

player('a1', 'alice', 1 * MIN, 10); swept('a1', 900, 20 * MIN); swept('a1', 500, 2 * MIN);   // newest piece: 500 s
player('a2', 'Alice ', 2 * MIN, 3);  swept('a2', 1000, 3 * MIN);                                  // same person, second machine
player('a3', 'alice', 3 * 60 * MIN, 50);                                                          // their old laptop, not running now
player('b1', 'bob', 30 * 1000, 0);                                                                     // just started, nothing proved yet
player('c1', 'carol', 10 * MIN, 7); swept('c1', 400, 12 * MIN);                                        // stopped 10 minutes ago
player('d1', 'cheat', 1 * MIN, 0, 1); swept('d1', 1, 1 * MIN);                                         // banned

const { list, totalRate } = await sweepersNow(db, now);
const alice = list.find(e => e.name.toLowerCase() === 'alice');
check(list.length === 2, `two names sweeping now (${list.map(e => e.name).join(', ')})`);
check(alice && alice.machines === 2, 'one person on two machines shows once, with 2 machines');
check(alice && Math.abs(alice.rate - (rateOf(500) + rateOf(1000))) < 2, `their speed is both machines added up: ${alice && (alice.rate / 1e6).toFixed(1)} million keys a second`);
check(alice && alice.pieces === 63, 'their running total counts every machine of theirs, including the one not running now (10 + 3 + 50)');
check(alice && alice.keys === (63n * PIECE_SIZE).toString(), 'and in keys');
const bob = list.find(e => e.name === 'bob');
check(bob && bob.rate === null, 'a machine that has not proved a piece yet shows no speed, not a guess');
check(!list.some(e => e.name === 'carol'), 'someone who stopped more than five minutes ago is not listed');
check(!list.some(e => e.name === 'cheat'), 'a banned player is never listed');
check(list[0] === alice, 'fastest first');
check(Math.abs(totalRate - alice.rate) < 2, 'the total speed is everyone listed added up');
const empty = await sweepersNow(db, now + 24 * 60 * MIN);
check(empty.list.length === 0 && empty.totalRate === 0, 'nobody running: an empty list and 0');
console.log(failures ? `\n${failures} FAILED` : '\nALL PASSED');
process.exit(failures ? 1 : 0);
