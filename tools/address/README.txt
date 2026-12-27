THE ADDRESS CHECKER (public/lib/address.js)

Decides whether a payout address is safe to send to. Accepts Bitcoin mainnet addresses of the
four kinds in use: starting 1 (P2PKH), 3 (P2SH), bc1q (P2WPKH / P2WSH) and bc1p (taproot).
Refuses test-network addresses, kinds not in use yet (bc1z and so on), mixed capitals, and bc1p
addresses whose inside is not a real curve point (those can never be spent from).
For each accepted address it also gives the exact output script a payout would use.

Built from address-entry.mjs with:
  npx esbuild address-entry.mjs --bundle --format=iife --global-name=BtcAddress --minify --outfile=../../public/lib/address.js

test.mjs checks it against the official BIP 350 lists (8 valid, 15 invalid), against bitcoinjs on
4,000 real addresses of every kind (identical output scripts), on about 55,000 deliberately
mistyped versions (none wrongly accepted), and on random bc1p addresses (unspendable ones refused).
Needs: npm i @noble/hashes@1 bitcoinjs-lib@6 @bitcoinerlab/secp256k1@1 esbuild
