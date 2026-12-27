// Attacks the local coordinator. Honest players really sweep with the GPU engine.
import { create, globals } from 'webgpu';
import * as secp from '@noble/secp256k1';
import { sha256 } from '@noble/hashes/sha256';
import { ripemd160 } from '@noble/hashes/ripemd160';
import { randomBytes } from 'crypto';
import fs from 'fs'; import vm from 'vm'; import { execSync } from 'child_process';
Object.assign(globalThis, globals);
const API = 'http://127.0.0.1:8788/api/';
const LIB = new URL('../../public/lib/', import.meta.url).pathname;
let failures = 0; const check = (ok, msg) => { console.log(`   ${ok ? 'ok  ' : 'FAIL'} ${msg}`); if (!ok) failures++; return ok; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const newId = () => randomBytes(16).toString('hex');
async function call(route, body, method = 'POST') {
  const r = await fetch(API + route, method === 'GET' ? {} : { method, headers: { 'content-type': 'application/json' }, body: typeof body === 'string' ? body : JSON.stringify(body) });
  let j = null; try { j = await r.json(); } catch (e) {}
  return { status: r.status, ...(j || {}) };
}
const h160hex = k => Buffer.from(ripemd160(sha256(secp.getPublicKey(k.toString(16).padStart(64, '0'), true)))).toString('hex');
const db = sql => JSON.parse(execSync(`WRANGLER_SEND_METRICS=false WRANGLER_HIDE_BANNER=true npx wrangler d1 execute noluckyet --local --json --command "${sql}" 2>/dev/null`).toString())[0].results;

// the engine, exactly as the site loads it
const ctx = { navigator: { gpu: create([]) }, performance, console, setTimeout, Promise, BigInt, Math, Number, String, Array, Uint8Array, Uint32Array, Error, GPUBufferUsage, GPUMapMode, GPUShaderStage };
ctx.window = ctx; vm.createContext(ctx);
for (const f of ['sweep-core.js', 'gpu-shader.js', 'engine.js']) vm.runInContext(fs.readFileSync(LIB + f, 'utf8'), ctx);
const device = await (await ctx.navigator.gpu.requestAdapter()).requestDevice();
const module = device.createShaderModule({ code: ctx.GPU_SHADER });
const engine = await ctx.NoLuckEngine.create({ batch: 256, threads: 64, device, module });
const PUZZLE = ctx.Sweep.addressToHash160(ctx.Sweep.TARGET_ADDRESS);

// sweep the first 2^16 keys of a piece (where the dev settings put the check keys) and hand in
async function honest(player, name, { wait = 1000 } = {}) {
  const c = await call('claim', { player, name });
  if (!c.ok) return { claim: c };
  await engine.load(BigInt('0x' + c.start), 1024);           // 64 threads x 1024 = 65,536 keys
  engine.setTargets(PUZZLE, c.checks.map(h => Uint8Array.from(Buffer.from(h, 'hex'))));
  const outcome = await engine.run({});
  const found = {}; for (const [n, k] of Object.entries(engine.proofs())) found[n] = k.toString(16);
  await sleep(wait);
  const h = await call('handin', { player, piece: c.piece, token: c.token, found });
  return { claim: c, outcome, found, handin: h };
}

console.log('1. honest player, three pieces, really swept on the GPU');
const alice = newId();
for (let i = 0; i < 3; i++) {
  const r = await honest(alice, 'alice');
  check(r.outcome === 'done' && Object.keys(r.found).length === 3 && r.handin.counted === true,
    `piece ${r.claim.piece} (stretch ${r.claim.stretch}): engine found ${Object.keys(r.found).length} check keys, coordinator counted it: ${r.handin.counted}`);
  check(BigInt('0x' + r.claim.start) === (1n << 70n) + BigInt(r.claim.piece) * (1n << 36n), `   piece start matches its number`);
}
let st = await call('stats', null, 'GET');
check(st.piecesSwept === 3 && st.top[0].name === 'alice' && st.top[0].pieces === 3, `stats: ${st.piecesSwept} pieces swept, leader alice with ${st.top[0] && st.top[0].pieces}`);

console.log('2. the check keys sent out really are the hash160s of keys inside the piece (read from the database)');
{
  const p = newId(); const c = await call('claim', { player: p, name: 'peek' });
  const row = db(`SELECT check_keys FROM pieces WHERE id = ${c.piece}`)[0];
  const keys = JSON.parse(row.check_keys).map(k => BigInt('0x' + k));
  const start = BigInt('0x' + c.start), size = 1n << 36n;
  check(keys.every(k => k >= start && k < start + size), 'all three check keys lie inside the piece');
  check(keys.every((k, i) => h160hex(k) === c.checks[i]), 'the hash160s sent out match those keys exactly');
  check(!JSON.stringify(c).includes(keys[0].toString(16)), 'the keys themselves were not sent');
  await call('release', { player: p, piece: c.piece, token: c.token });
}

console.log('3. a player who hands in correct keys faster than any machine could sweep the piece');
{
  const p = newId(); const r = await honest(p, 'speedy', { wait: 0 });
  check(r.handin.status === 422 && /faster/.test(r.handin.error), `refused: ${r.handin.error}`);
}

console.log('4. a cheat: two honest pieces, then one handed in without the proof');
{
  const bob = newId();
  await honest(bob, 'bob'); await honest(bob, 'bob');
  const before = (await call('stats', null, 'GET')).piecesSwept;
  const c = await call('claim', { player: bob, name: 'bob' });
  const h = await call('handin', { player: bob, piece: c.piece, token: c.token, found: { 1: 'abc', 2: 'def', 3: '123' } });
  check(h.status === 422 && h.piecesPutBack === 3, `refused, and ${h.piecesPutBack} pieces put back in the pool (this one and his two earlier)`);
  const after = await call('stats', null, 'GET');
  check(after.piecesSwept === before - 2, `swept total went from ${before} to ${after.piecesSwept}`);
  check(!after.top.some(t => t.name === 'bob'), 'bob is off the leaderboard');
  const rows = db(`SELECT COUNT(*) AS c FROM pieces WHERE player = '${bob}' AND status = 'swept'`)[0].c;
  check(rows === 0, 'none of his pieces still count as swept');
  const sumStretch = db(`SELECT SUM(swept) AS s FROM stretches`)[0].s;
  check(sumStretch === after.piecesSwept, `per-stretch counts still add up (${sumStretch})`);
  // two more strikes and he is shut out
  for (let i = 0; i < 2; i++) { const c2 = await call('claim', { player: bob, name: 'bob' }); await call('handin', { player: bob, piece: c2.piece, token: c2.token, found: {} }); }
  const c3 = await call('claim', { player: bob, name: 'bob' });
  check(c3.status === 403, 'after three strikes he cannot get more work');
}

console.log('5. an abandoned loan goes back to the pool, and the old holder cannot hand it in');
{
  const carol = newId();
  const c = await call('claim', { player: carol, name: 'carol' });
  await sleep(4500);                                           // dev loan is 4 seconds
  let got = null; const takers = [];
  for (let i = 0; i < 12 && !got; i++) { const p = newId(); const d = await call('claim', { player: p, name: 'dave' }); takers.push([p, d]); if (d.piece === c.piece) got = d; }
  check(got && got.token !== c.token && JSON.stringify(got.checks) !== JSON.stringify(c.checks),
    `carol's lapsed piece ${c.piece} went back out (after ${takers.length} asks), with a new token and new check keys`);
  const h = await call('handin', { player: carol, piece: c.piece, token: c.token, found: {} });
  check(h.status === 409, 'carol can no longer hand it in or check in');
  for (const [p, d] of takers) await call('release', { player: p, piece: d.piece, token: d.token });
}

console.log('6. checking in keeps the loan; pressing Stop and leaving gives it straight back');
{
  const erin = newId(), fred = newId();
  const e = await call('claim', { player: erin, name: 'erin' });
  for (let i = 0; i < 4; i++) { await sleep(1500); const ci = await call('checkin', { player: erin, piece: e.piece, token: e.token }); if (!ci.ok) check(false, 'check-in refused'); }
  const f = await call('claim', { player: fred, name: 'fred' });
  check(f.piece !== e.piece, `after 6 seconds of check-ins erin still holds ${e.piece}; fred got a different piece`);
  const again = await call('claim', { player: erin, name: 'erin' });
  check(again.piece === e.piece && again.token === e.token, 'a reloaded page gets the same piece back');
  await call('release', { player: erin, piece: e.piece, token: e.token });
  const g = await call('claim', { player: newId(), name: 'gina' });
  check(g.piece === e.piece, 'once released, the next player gets that piece straight away');
  await call('release', { player: fred, piece: f.piece, token: f.token });
}

console.log('7. forty players asking at the same moment');
{
  const ps = Array.from({ length: 40 }, newId);
  const rs = await Promise.all(ps.map(p => call('claim', { player: p, name: 'crowd' })));
  const ids = rs.map(r => r.piece);
  check(rs.every(r => r.ok) && new Set(ids).size === 40, `${new Set(ids).size} different pieces for 40 players`);
  await Promise.all(rs.map((r, i) => call('release', { player: ps[i], piece: r.piece, token: r.token })));
}

console.log('8. a stretch that p71.site clears while we are part way through it');
{
  const open = db(`SELECT n FROM stretches WHERE next_piece < 256 ORDER BY opened_at LIMIT 1`)[0].n;
  fs.appendFileSync('' + (process.env.FEED || 'feed/cleared.txt') + '', `${open}\n`);
  await sleep(3500); await call('stats', null, 'GET'); await sleep(1500);   // lets the coordinator read the list again
  const st2 = await call('stats', null, 'GET');
  const rs = [];
  for (let i = 0; i < 6; i++) { const p = newId(); rs.push([p, await call('claim', { player: p, name: 'after' })]); }
  check(st2.outside.stretchesCleared >= 4 && rs.every(([, r]) => r.stretch !== open),
    `coordinator now knows ${st2.outside.stretchesCleared} cleared stretches; none of 6 new pieces came from stretch ${open}`);
  for (const [p, r] of rs) await call('release', { player: p, piece: r.piece, token: r.token });
  const syncedAt = st2.outside.lastRead;
  const overlap = db(`SELECT COUNT(*) AS c FROM pieces WHERE status = 'out' AND issued_at > ${syncedAt} AND stretch IN (SELECT n FROM outside_cleared)`)[0].c;
  check(overlap === 0, 'nothing has been lent inside that stretch since the list was read');
  // a player already holding a piece there is told when they next check in
  const holder = db(`SELECT id, player, token FROM pieces WHERE status = 'out' AND stretch = ${open} AND expires_at > ${Date.now()} LIMIT 1`)[0];
  if (holder) { const ci = await call('checkin', { player: holder.player, piece: holder.id, token: holder.token }); check(ci.clearedElsewhere === true, 'a player already sweeping there is told it was cleared elsewhere'); }
  else {
    const p = newId(); const c = await call('claim', { player: p, name: 'late' });
    const other = c.stretch;
    fs.appendFileSync('' + (process.env.FEED || 'feed/cleared.txt') + '', `${other}\n`);
    await sleep(3500); await call('stats', null, 'GET'); await sleep(1500);
    const ci = await call('checkin', { player: p, piece: c.piece, token: c.token });
    check(ci.clearedElsewhere === true, 'a player already sweeping a stretch that gets cleared elsewhere is told at the next check-in');
    await call('release', { player: p, piece: c.piece, token: c.token });
  }
}

console.log('9. junk');
{
  check((await call('claim', '{not json')).status === 400, 'broken JSON: 400');
  check((await call('claim', { player: 'nope' })).status === 400, 'bad player id: 400');
  check((await call('claim', JSON.stringify({ player: newId(), name: 'x'.repeat(5000) }))).status === 400, 'oversized request: 400');
  check((await call('nothing', {})).status === 404, 'unknown route: 404');
  check((await call('claim', null, 'GET')).status === 404, 'GET on claim: 404');
  check((await call('handin', { player: newId(), piece: 5, token: 'f'.repeat(32), found: {} })).status === 409, "handing in someone else's piece: 409");
  const weird = newId(); await call('claim', { player: weird, name: '<script>alert(1)</script>   ' + 'z'.repeat(40) });
  const nm = db(`SELECT name FROM players WHERE id = '${weird}'`)[0].name;
  check(!/[<>]/.test(nm) && nm.length <= 24, `a nasty name is cleaned to "${nm}"`);
}

console.log('10. the public register');
{
  const reg = await call('register', null, 'GET');
  const st3 = await call('stats', null, 'GET');
  check(reg.pieces.length === st3.piecesSwept, `${reg.pieces.length} pieces listed, ${st3.piecesSwept} counted`);
  check(reg.pieces.every(p => BigInt('0x' + p.end) - BigInt('0x' + p.start) + 1n === 1n << 36n && p.by === 'alice'), 'each is 2^36 keys long and credited to the right player');
}
engine.destroy();
console.log(failures ? `\n${failures} FAILURE(S)` : '\nALL PASSED');
process.exit(failures ? 1 : 0);
