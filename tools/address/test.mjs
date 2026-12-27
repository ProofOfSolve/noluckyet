import * as A from './address-entry.mjs';
import * as bitcoin from 'bitcoinjs-lib';
import { randomBytes } from 'crypto';
import vm from 'vm'; import fs from 'fs';
import * as ecc from '@bitcoinerlab/secp256k1';
bitcoin.initEccLib(ecc);   // lets bitcoinjs judge bc1p addresses fully
let fails = 0; const check = (ok, m) => { console.log(`   ${ok ? 'ok  ' : 'FAIL'} ${m}`); if (!ok) fails++; };

console.log('1. the official BIP 350 lists');
const valid = ['BC1QW508D6QEJXTDG4Y5R3ZARVARY0C5XW7KV8F3T4','tb1qrp33g0q5c5txsp9arysrx4k6zdkfs4nce4xj0gdcccefvpysxf3q0sl5k7',
 'bc1pw508d6qejxtdg4y5r3zarvary0c5xw7kw508d6qejxtdg4y5r3zarvary0c5xw7kt5nd6y','BC1SW50QGDZ25J','bc1zw508d6qejxtdg4y5r3zarvaryvaxxpcs',
 'tb1qqqqqp399et2xygdj5xreqhjjvcmzhxw4aywxecjdzew6hylgvsesrxh6hy','tb1pqqqqp399et2xygdj5xreqhjjvcmzhxw4aywxecjdzew6hylgvsesf3hn0c',
 'bc1p0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vqzk5jj0'];
const invalid = ['tc1p0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vq5zuyut','bc1p0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vqh2y7hd',
 'tb1z0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vqglt7rf','BC1S0XLXVLHEMJA6C4DQV22UAPCTQUPFHLXM9H8Z3K2E72Q4K9HCZ7VQ54WELL',
 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kemeawh','tb1q0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vq24jc47',
 'bc1p38j9r5y49hruaue7wxjce0updqjuyyx0kh56v8s25huc6995vvpql3jow4','BC130XLXVLHEMJA6C4DQV22UAPCTQUPFHLXM9H8Z3K2E72Q4K9HCZ7VQ7ZWS8R',
 'bc1pw5dgrnzv','bc1p0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7v8n0nx0muaewav253zgeav','BC1QR508D6QEJXTDG4Y5R3ZARVARYV98GJ9P',
 'tb1p0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vq47Zagq','bc1p0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7v07qwwzcrf',
 'tb1p0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vpggkg4j','bc1gmk9yu'];
const vOk = valid.filter(a => A.decodeSegwit(a)); check(vOk.length === 8, `all 8 valid examples decode (${vOk.length})`);
const iBad = invalid.filter(a => A.decodeSegwit(a)); check(iBad.length === 0, `all 15 invalid examples are refused${iBad.length ? ': accepted ' + iBad : ''}`);
const payable = valid.filter(a => A.check(a).ok);
check(payable.length === 2 && payable.includes('BC1QW508D6QEJXTDG4Y5R3ZARVARY0C5XW7KV8F3T4') && payable.includes('bc1p0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vqzk5jj0'),
  'of those, only the two real-network kinds in use are accepted for a payout; test-network and future kinds are refused');

console.log('2. The site\'s own address');
const j = A.check('bc1qvmet27fvwrpeafzd85zz7e4gzj0u6yp9n826m0');
check(j.ok && j.type === 'P2WPKH' && j.script === '001466f2b5792c70c39ea44d3d042f66a8149fcd1025', `accepted as ${j.type}, paying to the same hash160 checked this morning`);
check(A.check('  bc1qvmet27fvwrpeafzd85zz7e4gzj0u6yp9n826m0 ').ok, 'spaces around it are ignored');
check(!A.check('bc1qvmet27fvwrpeafzd85zz7e4gzj0u6yp9n826m1').ok && !A.check('bc1qvmet27fvwrpeafzd85zz7e4gzj0u6yp9n826m').ok, 'a changed or missing last letter is refused');

console.log('3. thousands of real addresses of every kind, compared with bitcoinjs');
const net = bitcoin.networks.bitcoin, oracle = a => { try { return bitcoin.address.toOutputScript(a, net).toString('hex'); } catch (e) { return null; } };
const make = [
  () => bitcoin.payments.p2pkh({ hash: randomBytes(20), network: net }).address,
  () => bitcoin.payments.p2sh({ hash: randomBytes(20), network: net }).address,
  () => bitcoin.payments.p2wpkh({ hash: randomBytes(20), network: net }).address,
  () => bitcoin.payments.p2wsh({ hash: randomBytes(32), network: net }).address,
  () => bitcoin.payments.p2tr({ internalPubkey: Buffer.from(ecc.xOnlyPointFromScalar(randomBytes(32))), network: net }).address,
];
let agreeValid = 0, disagree = [];
const addrs = [];
for (let i = 0; i < 4000; i++) addrs.push(make[i % make.length]());
for (const a of addrs) { const o = oracle(a), m = A.check(a); if (o && m.ok && m.script === o) agreeValid++; else disagree.push(a); }
check(agreeValid === addrs.length, `${agreeValid} of ${addrs.length} accepted with the identical output script`);
console.log('4. every one-letter mistake in 300 of them, and swapped neighbours');
const CH = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz0qpzry9x8gf2tvdw0s3jn54khce6mua7l';
let tried = 0, wrongAccept = 0, overStrict = 0;
for (const a of addrs.slice(0, 300)) {
  const variants = [];
  for (let p = 0; p < a.length; p++) { for (let k = 0; k < 3; k++) { const c = CH[Math.floor(Math.random() * CH.length)]; if (c !== a[p]) variants.push(a.slice(0, p) + c + a.slice(p + 1)); } }
  for (let p = 0; p + 1 < a.length; p++) if (a[p] !== a[p + 1]) variants.push(a.slice(0, p) + a[p + 1] + a[p] + a.slice(p + 2));
  for (const v of variants) {
    tried++;
    const o = oracle(v), m = A.check(v);
    const futureKind = o && /^(5[2-9a-f]|60)/.test(o);              // bitcoinjs allows future segwit versions; we refuse on purpose
    if (m.ok && (!o || m.script !== o)) wrongAccept++;
    if (!m.ok && o && !futureKind) overStrict++;
  }
}
check(wrongAccept === 0, `${tried.toLocaleString('en-US')} mistaken versions: none accepted that bitcoinjs refuses, or with a different script`);
check(overStrict === 0, `none refused that bitcoinjs accepts (apart from not-yet-used kinds, refused on purpose)`);
console.log('4b. bc1p addresses whose inside is not a real curve point');
{ let both = 0, n = 0;
  for (let i = 0; i < 400; i++) { const a = bitcoin.address.toBech32(randomBytes(32), 1, 'bc'); const o = oracle(a), m = A.check(a); n++; if ((o !== null) === m.ok && (!m.ok || m.script === o)) both++; }
  check(both === n, `${both} of ${n} random bc1p addresses judged the same as bitcoinjs (about half are not real points and must be refused)`); }
console.log('5. odds and ends');
check(!A.check('').ok && !A.check(null).ok && !A.check('hello').ok && !A.check('bc1').ok, 'empty and nonsense refused');
const up = 'BC1QVMET27FVWRPEAFZD85ZZ7E4GZJ0U6YP9N826M0', mixed = 'bc1QVMET27FVWRPEAFZD85ZZ7E4GZJ0U6YP9N826M0';
check(A.check(up).ok && !A.check(mixed).ok, 'all capitals accepted (it is allowed), mixed capitals refused (it is not)');
check(!A.check(bitcoin.payments.p2wpkh({ hash: randomBytes(20), network: bitcoin.networks.testnet }).address).ok && !A.check(bitcoin.payments.p2pkh({ hash: randomBytes(20), network: bitcoin.networks.testnet }).address).ok, 'test-network addresses refused');
check(A.check('1PWo3JeB9jrGwfHDNpdGK54CRas7fsVzXU').ok && A.check('3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy').ok, 'the puzzle address and a well-known 3-address accepted');
console.log('6. the built file, loaded the way the page loads it');
const ctx = {}; vm.createContext(ctx); vm.runInContext(fs.readFileSync('address.js', 'utf8'), ctx);
check(ctx.BtcAddress && ctx.BtcAddress.check('bc1qvmet27fvwrpeafzd85zz7e4gzj0u6yp9n826m0').ok && !ctx.BtcAddress.check('bc1qvmet27fvwrpeafzd85zz7e4gzj0u6yp9n826m1').ok, 'the built file gives the same answers');
console.log(fails ? `\n${fails} FAILURE(S)` : '\nALL PASSED');
