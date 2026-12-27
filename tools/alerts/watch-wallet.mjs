// No Luck Yet — the wallet watcher. Runs on the Mac mini every 5 minutes (a launchd job set up by
// "Set up Telegram alerts.command") and sends a Telegram alert the moment any money moves OUT of
// the puzzle 71 wallet, whoever moved it and however. That catches a find even if the finder
// never used our page. Money coming IN (people send small amounts to puzzle addresses) is ignored.
//
// It reads the address's totals from two independent public block explorers and alerts only when
// one of them shows spending. It also says if it has been unable to check for 6 hours, and sends a
// short "still watching" note once a week, so silence never hides a broken watcher.
//
// Settings and state live in ~/Library/Application Support/NoLuckYet (telegram.json, watch-state.json).
import fs from 'fs';
import os from 'os';
import path from 'path';

export const ADDRESS = '1PWo3JeB9jrGwfHDNpdGK54CRas7fsVzXU';
export const SOURCES = [
  { name: 'mempool.space', url: 'https://mempool.space/api/address/' + ADDRESS },
  { name: 'blockstream.info', url: 'https://blockstream.info/api/address/' + ADDRESS }
];
const HOUR = 3600 * 1000;

export function dir(home = os.homedir()) { return path.join(home, 'Library', 'Application Support', 'NoLuckYet'); }
const readJson = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return null; } };

// The figures that matter, from either explorer's answer (they share a format).
export function figures(a) {
  const c = a && a.chain_stats, m = a && a.mempool_stats;
  if (!c || !m || typeof c.spent_txo_count !== 'number') throw new Error('unexpected answer');
  return { spentConfirmed: c.spent_txo_count, spentPending: m.spent_txo_count, txs: c.tx_count + m.tx_count,
           balance: c.funded_txo_sum - c.spent_txo_sum };
}

async function telegram(cfg, text, fetchFn) {
  const r = await fetchFn('https://api.telegram.org/bot' + cfg.token + '/sendMessage', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ chat_id: cfg.chat, text, disable_web_page_preview: true }) });
  if (!r.ok) throw new Error('Telegram answered ' + r.status);
}

const btc = sats => (sats / 1e8).toFixed(8) + ' BTC';

// One check. Returns what it did, for the log and the tests.
export async function checkOnce({ home = os.homedir(), now = Date.now(), fetchFn = fetch } = {}) {
  const d = dir(home), cfg = readJson(path.join(d, 'telegram.json'));
  if (!cfg || !cfg.token || !cfg.chat) return { did: 'not set up' };
  const stateFile = path.join(d, 'watch-state.json');
  const st = readJson(stateFile) || {};
  const save = () => { fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(stateFile, JSON.stringify(st, null, 1)); };
  const say = text => telegram(cfg, text, fetchFn);

  const seen = [];
  for (const s of SOURCES) {
    try {
      const r = await fetchFn(s.url, { headers: { 'user-agent': 'NoLuckYet-watcher/1.0' } });
      if (r.ok) seen.push({ source: s.name, ...figures(await r.json()) });
    } catch (e) {}
  }
  if (!seen.length) {
    if (!st.lastOk) st.lastOk = now;
    if (now - st.lastOk > 6 * HOUR && now - (st.lastBlindAlert || 0) > 24 * HOUR) {
      try { await say('No Luck Yet watcher: I have not been able to check the puzzle 71 wallet for over 6 hours (neither mempool.space nor blockstream.info answered). Is the Mac mini online?'); st.lastBlindAlert = now; } catch (e) {}
    }
    save();
    return { did: 'could not check' };
  }
  st.lastOk = now;
  const spentNow = Math.max(...seen.map(x => x.spentConfirmed + x.spentPending));
  const balance = Math.max(...seen.map(x => x.balance));

  if (st.spent === undefined) {                       // first run: remember where things stand
    st.spent = spentNow; st.lastWeekly = now;
    try { await say('No Luck Yet watcher is on. It checks the puzzle 71 wallet every 5 minutes and will tell you here the moment any money leaves it. Balance now: ' + btc(balance) + '.'); } catch (e) {}
    save();
    return { did: 'started', spent: spentNow };
  }
  if (spentNow > st.spent) {
    const was = st.spent;
    try {
      await say('No Luck Yet: MONEY IS MOVING OUT OF THE PUZZLE 71 WALLET.\n\n' +
        'Outputs spent: ' + was + ' before, ' + spentNow + ' now (seen by ' + seen.filter(x => x.spentConfirmed + x.spentPending > was).map(x => x.source).join(' and ') + ').\n' +
        'Balance left: ' + btc(balance) + '.\n\nSomeone has the key. If it was found here, the payout alert from the relay comes separately.\n' +
        'https://mempool.space/address/' + ADDRESS);
      st.spent = spentNow;                            // only once the alert has gone, so a failed alert is retried
    } catch (e) { save(); return { did: 'spend seen, alert failed, will retry' }; }
    save();
    return { did: 'alerted', from: was, to: spentNow };
  }
  if (now - (st.lastWeekly || 0) > 7 * 24 * HOUR) {
    try { await say('No Luck Yet watcher: still watching. The puzzle 71 wallet is untouched (' + btc(balance) + ').'); st.lastWeekly = now; } catch (e) {}
  }
  save();
  return { did: 'nothing moved', spent: spentNow };
}

if (import.meta.url === 'file://' + process.argv[1] || process.argv[1] && import.meta.url.endsWith(encodeURI(path.basename(process.argv[1])))) {
  checkOnce().then(r => console.log(new Date().toISOString(), JSON.stringify(r))).catch(e => { console.error(new Date().toISOString(), e.message); process.exit(1); });
}
