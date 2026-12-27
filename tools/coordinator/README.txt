THE COORDINATOR — what it is and how it was tested

It runs on Cloudflare, next to the site: the code is coordinator/core.js, reached at
noluckyet.com/api/... through functions/api/[[route]].js, and it keeps its records in a
Cloudflare D1 database laid out by schema.sql.

What it does
  claim    lend a player a piece of 2^36 keys nobody has had, inside the same grid of
           stretches p71.site uses (stretch n from 1; 256 pieces to a stretch), with the
           hash160s of three check keys hidden at random spots in it
  checkin  keep the loan alive (every minute or so); also says if p71.site has since
           published that stretch as cleared, so the page can move on
  handin   count the piece as swept only if all three check keys come back exactly, and
           not faster than any machine could sweep it. If not, the piece goes back, and so
           does EVERY piece that player was ever credited with. Three strikes and they are
           refused more work.
  release  hand a piece back on purpose (Stop, then leave)
  stats, register   the public figures and the list of swept pieces
  It reads p71.site's cleared list about once an hour and never lends ground they cleared.

What it never stores: payout addresses, emails, IP addresses. A player is a random id
their own browser keeps, and a nickname.

How it was tested (attack.mjs, 33 checks, all passing): honest players sweeping real
pieces with the graphics card engine; check keys proved to be inside their piece and
never sent; hand-ins faster than possible refused; a cheat's earlier work all put back;
three strikes; an abandoned loan going back out with new check keys and the old holder
locked out; check-ins keeping a loan; reloading getting the same piece back; release;
forty players asking at once getting forty different pieces; a stretch cleared by
p71.site part way through; junk requests; the register adding up.

To run it locally: npm i wrangler@4 webgpu @noble/secp256k1@2 @noble/hashes@1; copy
dev.vars.example to .dev.vars in the project folder (it shortens loans and the hourly
read, and is NEVER published; the live site ignores those settings unless DEV=1);
serve a test cleared list on port 8790; then
  npx wrangler d1 execute noluckyet --local --file schema.sql
  npx wrangler pages dev public --d1 DB=00000000-0000-4000-8000-000000000000 --port 8788
  node tools/coordinator/attack.mjs

READING P71.SITE'S CLEARED LIST (changed 20 Dec 2026)

The bulk download link (cleared-download?duration=all) answered "429 Too Many Requests" to
our connection again and again, even in an ordinary browser, while the rest of
p71.site answered normally in that same browser. Their robots.txt allows everyone. So this is not a
block on bots or AI: that one link is throttled. It is also not in the list of endpoints p71.site
documents (the "API info" box on their site).

The coordinator now uses only the documented endpoints, gently:
  - once an hour, one small request for their totals (/ranges/puzzle71/meta);
  - only if their cleared count changed, it reads /ranges/puzzle71/cleared, newest first, 100 at a
    time, a second apart, and stops as soon as it reaches stretches it already has;
  - the first full read (28 pages on 20 Dec 2026) is spread over about three hourly visits;
  - every entry's start must be exactly where our numbering puts that stretch, or the whole page is
    refused, so a change in their numbering can never cross off the wrong ground;
  - it introduces itself as NoLuckYet-coordinator with our web address.
On 20 Dec 2026 they listed 2,794 cleared stretches, the newest cleared in March 2026.

sync-test.mjs tests all of this against a stand-in p71.site (counts every request). fake-p71.py
is the same stand-in as a little web server, for the full local tests (attack.mjs, sweeper-test.mjs):
run it with the folder holding cleared.txt, and set P71_URL=http://127.0.0.1:8790/ranges/puzzle71.
