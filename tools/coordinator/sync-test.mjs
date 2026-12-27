// Tests reading p71.site's cleared list: complete (every block, by its download), gentle (counts every
// request), careful (refuses a list that does not match our numbering). Runs the real syncOutside
// against a real SQLite database and a stand-in p71.site that answers like the real one, including
// its paged list that repeats entries and its throttled download.
import { DatabaseSync } from 'node:sqlite';
import fs from 'fs';
const { syncOutside, R0, STRETCH_BITS } = await import(process.argv[2] || new URL('../../coordinator/core.js', import.meta.url).href);

let failures = 0; const check = (ok, msg) => { console.log(`   ${ok ? 'ok  ' : 'FAIL'} ${msg}`); if (!ok) failures++; return ok; };

function makeD1() {
  const raw = new DatabaseSync(':memory:');
  raw.exec(fs.readFileSync(new URL('../../schema.sql', import.meta.url), 'utf8'));
  const stmt = (sql, args = []) => ({
    sql, args, bind: (...a) => stmt(sql, a),
    first: async () => raw.prepare(sql).get(...args) ?? null,
    all: async () => ({ results: raw.prepare(sql).all(...args) }),
    run: async () => { const r = raw.prepare(sql).run(...args); return { meta: { changes: r.changes } }; }
  });
  return {
    raw, prepare: sql => stmt(sql),
    batch: async list => { raw.exec('BEGIN'); try { const out = []; for (const s of list) out.push(/^\s*SELECT/i.test(s.sql) ? await s.all() : await s.run()); raw.exec('COMMIT'); return out; } catch (e) { raw.exec('ROLLBACK'); throw e; } }
  };
}

// ---- stand-in p71.site
const fake = { list: [], extraCount: 1, requests: [], download: 200, meta: 200, badHex: null, dropFromDownload: null, junk: false };
const startHex = n => (R0 + BigInt(n - 1) * (1n << STRETCH_BITS)).toString(16);
globalThis.fetch = async (url, opts) => {
  const u = new URL(url); fake.requests.push(u.pathname.replace('/ranges/puzzle71', '') + u.search); fake.agent = opts && opts.headers && opts.headers['user-agent'];
  if (u.pathname.endsWith('/meta')) return fake.meta !== 200 ? new Response('no', { status: fake.meta })
    : Response.json({ clearedCountDecimal: String(fake.list.length + fake.extraCount) });   // theirs runs one high, as the real one does
  if (u.pathname.endsWith('/cleared')) {
    const page = Number(u.searchParams.get('page')), limit = Number(u.searchParams.get('limit'));
    const newest = [...fake.list].reverse().slice((page - 1) * limit, page * limit);
    return Response.json(newest.map(n => ({ rangeNumber: String(n), startHex: n === fake.badHex ? startHex(n + 1) : startHex(n), endHex: startHex(n + 1), clearedAt: '20/12/2026 - 12:00' })));
  }
  if (u.pathname.endsWith('/cleared-download')) {
    if (fake.download !== 200) return new Response('Too Many Requests', { status: fake.download });
    const lines = fake.list.filter(n => n !== fake.dropFromDownload).map(String);
    if (fake.junk) lines.splice(5, 0, 'abc');
    return new Response(lines.join('\n') + '\n', { headers: { 'content-type': 'text/plain' } });
  }
  return new Response('not found', { status: 404 });
};

const env = { DB: makeD1(), DEV: '1', P71_URL: 'https://p71.example/ranges/puzzle71' };
const ours = () => env.DB.raw.prepare('SELECT n FROM outside_cleared ORDER BY n').all().map(r => r.n);
const meta = k => (env.DB.raw.prepare('SELECT v FROM meta WHERE k = ?').get(k) || {}).v;
const sorted = l => [...new Set(l)].sort((a, b) => a - b);
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
let rnd = 777; const rand = () => (rnd = (rnd * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
const some = k => Array.from({ length: k }, () => 1 + Math.floor(rand() * 2 ** 26));
async function sync() { fake.requests = []; return syncOutside(env, Date.now()); }

console.log('1. the first read: all 2,793 of p71.site\'s blocks');
fake.list = sorted(some(2793));
let r = await sync();
check(r.ok && r.finished, 'finished in one go');
check(same(ours(), sorted(fake.list)), `every one recorded, exactly (${ours().length})`);
check(r.requests === 3 && fake.requests.length === 3, `three requests: totals, newest page, the download (${fake.requests.join(' ')})`);
check(/NoLuckYet/.test(fake.agent || ''), 'introduces itself honestly');

console.log('2. nothing new an hour later');
r = await sync();
check(r.ok && r.unchanged && fake.requests.length === 1, 'one small request and done');

console.log('3. three new blocks cleared');
fake.list.push(...some(3));
r = await sync();
check(r.ok && r.finished && r.added === 3 && fake.requests.length === 3, 'the three are added, in three requests');
check(same(ours(), sorted(fake.list)), 'still an exact match');

console.log('4. the download is throttled (429)');
fake.list.push(...some(4)); fake.download = 429;
r = await sync();
check(r.ok && !r.finished && r.added === 4, 'the 4 new ones still come in from the newest page');
check(/not available this hour/.test(meta('sync_error')), 'the page says the full list was not available this hour');
fake.download = 200;
r = await sync();
check(r.ok && r.finished && same(ours(), sorted(fake.list)), 'the next hour the download works and it is exact again');
r = await sync(); check(r.unchanged, 'then quiet');

console.log('5. a download that is missing a block from p71.site\'s own newest page');
fake.list.push(...some(2)); fake.dropFromDownload = fake.list[fake.list.length - 1];
let before = ours();
r = await sync();
check(!r.ok && /missing block/.test(r.error), 'refused: ' + r.error);
check(same(ours(), before), 'not one block from it crossed off');
fake.dropFromDownload = null;

console.log('6. a download with a line that is not a block number');
fake.junk = true; before = ours();
r = await sync();
check(!r.ok && same(ours(), before), 'refused, nothing crossed off');
fake.junk = false;

console.log('7. a newest page whose numbering does not match ours');
fake.badHex = fake.list[fake.list.length - 1]; before = ours();
r = await sync();
check(!r.ok && /does not start where/.test(r.error) && same(ours(), before), 'refused before anything is read');
fake.badHex = null;
r = await sync();
check(r.ok && r.finished && same(ours(), sorted(fake.list)), 'once it is right again, it catches up exactly');

console.log('8. the live site today: 1,732 held, and the old reader marked the list as done');
env.DB = makeD1(); fake.list = sorted(some(2793));
const partial = fake.list.slice(0, 1732);
for (const n of partial) env.DB.raw.prepare('INSERT INTO outside_cleared (n) VALUES (?)').run(n);
env.DB.raw.prepare("INSERT INTO meta (k, v) VALUES ('outside_seen', ?)").run(String(fake.list.length + 1));
r = await sync();
check(r.ok && r.finished && r.added === 2793 - 1732, `it sees the gap and fills it (${r.added} added)`);
check(same(ours(), sorted(fake.list)), 'and holds all 2,793');

console.log('9. p71.site not answering at all');
fake.meta = 503; before = ours();
r = await sync();
check(!r.ok && fake.requests.length === 1 && same(ours(), before), 'one try, nothing changed, the error recorded');
fake.meta = 200;

console.log(failures ? `\n${failures} FAILED` : '\nALL PASSED');
process.exit(failures ? 1 : 0);
