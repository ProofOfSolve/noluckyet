THE PAYOUT

public/lib/payout.js (built from payout-entry.mjs) runs only on the finder's machine. It builds
the transaction that empties the puzzle 71 wallet: exactly 1.00000000 BTC to the site's fixed
address (bc1qvmet27fvwrpeafzd85zz7e4gzj0u6yp9n826m0, checked 20 Dec 2026) and the rest, less the
fee, to the finder. It leaves behind donation dust that costs more to collect than it holds,
signs with the found key (RFC 6979, low S) and re-reads every byte before anything is shown.
Outside a rehearsal it refuses any wallet but puzzle 71's and any split but the real one.

public/lib/payout-flow.js is what the page does after a find: read the wallet, choose a fee well
above Slipstream's minimum, build and sign, SAVE it, then send it through our relay
(coordinator/relay.js, /api/payout/send) straight to MARA's Slipstream, and watch until mined.
If the relay cannot be reached it hands the finder the copy-and-paste route to slipstream.mara.com.
A reloaded page picks up the same payout and never sends a second one.

The relay only passes on transactions whose every input spends from the puzzle 71 wallet (or,
during a rehearsal, the wallet named in the REHEARSAL_H160 setting on Cloudflare), stores
nothing and logs nothing.

public/rehearse.html runs the same code on a test wallet holding a few dollars.

Tests (all passing 20 Dec 2026):
  test.mjs        300 payouts identical byte for byte to bitcoinjs, every signature valid by
                  bitcoinjs's own check, the real wallet's 75 outputs at four fee levels, ten
                  things it must refuse, tampering caught, WIF matches bitcoinjs.
  relay-test.mjs  needs the local coordinator and fake-slipstream.py running (FAKE_DIR set):
                  a real signed payout reaches Slipstream unchanged; another wallet's, mixed
                  wallets, junk, segwit format and oversized requests are refused; nothing logged.
  flow-test.mjs   the found-it flow: built, saved, sent, mined, in that order; a reload sends
                  nothing twice; with the relay down, the copy-and-paste route and nothing sent.
Needs: npm i @noble/secp256k1@2 @noble/hashes@1 bitcoinjs-lib@6 ecpair@2 @bitcoinerlab/secp256k1@1 esbuild
