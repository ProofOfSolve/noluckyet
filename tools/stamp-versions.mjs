// Run by "Publish site.command" just before publishing. Visitors' browsers keep scripts for up to four
// hours (a Cloudflare setting), so after a change some would carry on with old code. This puts a short
// fingerprint of each file's contents after every script and stylesheet it loads (app.js?v=1a2b3c4d),
// so a changed file has a new address and every browser fetches it fresh. Unchanged files keep theirs.
// Safe to run any number of times: running it twice in a row changes nothing the second time.
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';

const pub = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');   // the folder name has spaces
const read = f => fs.readFileSync(path.join(pub, f), 'utf8');
const write = (f, s) => { const before = read(f); if (before !== s) { fs.writeFileSync(path.join(pub, f), s); changed.push(f); } };
const hash = f => crypto.createHash('sha256').update(fs.readFileSync(path.join(pub, f))).digest('hex').slice(0, 8);
const exists = f => fs.existsSync(path.join(pub, f));
const changed = [];

// a local file name inside quotes, with or without an old fingerprint: 'lib/engine.js?v=1234abcd'
function stamp(text, re) {
  return text.replace(re, (all, q, file) => exists(file) ? q + file + '?v=' + hash(file) + q : all);
}
const SCRIPT_IN_JS = /(['"])((?:lib\/)?[\w.-]+\.js)(?:\?v=[0-9a-f]{8})?\1/g;

// 1. the worker loads the libraries
write('sweep-worker.js', stamp(read('sweep-worker.js'), SCRIPT_IN_JS));
// 2. the sweep page script starts the worker (its fingerprint now includes the libraries' fingerprints)
write('sweep.js', read('sweep.js').replace(/new Worker\((['"])sweep-worker\.js(?:\?v=[0-9a-f]{8})?\1\)/,
  (m, q) => 'new Worker(' + q + 'sweep-worker.js?v=' + hash('sweep-worker.js') + q + ')'));
// 3. every page, for every local script and stylesheet
for (const f of fs.readdirSync(pub).filter(f => f.endsWith('.html'))) {
  let s = read(f);
  s = s.replace(/(<script[^>]*\ssrc=)(["'])((?!https?:|\/\/)[^"'?]+\.js)(?:\?v=[0-9a-f]{8})?\2/g,
    (all, pre, q, file) => exists(file) ? pre + q + file + '?v=' + hash(file) + q : all);
  s = s.replace(/(<link[^>]*\shref=)(["'])((?!https?:|\/\/)[^"'?]+\.css)(?:\?v=[0-9a-f]{8})?\2/g,
    (all, pre, q, file) => exists(file) ? pre + q + file + '?v=' + hash(file) + q : all);
  write(f, s);
}
console.log(changed.length ? 'Fingerprinted: ' + changed.join(', ') : 'Fingerprints already up to date.');
