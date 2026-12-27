-- No Luck Yet coordinator database (Cloudflare D1, which is SQLite).
-- Numbering follows p71.site so the two registers line up: stretch n (from 1) covers
--   2^70 + (n-1)*2^44  up to  2^70 + n*2^44 - 1,
-- and each stretch is cut into 256 pieces of 2^36 keys. Piece id = (n-1)*256 + p, so
--   piece id starts at 2^70 + id*2^36.
-- Nothing here is a payout address, an email or an IP address. A player is a random id
-- their browser keeps, and a nickname.

CREATE TABLE IF NOT EXISTS players (
  id         TEXT PRIMARY KEY,           -- random, kept secret by the player's browser
  name       TEXT NOT NULL,              -- shown on the leaderboard
  created_at INTEGER NOT NULL,
  last_seen  INTEGER NOT NULL,
  pieces     INTEGER NOT NULL DEFAULT 0, -- pieces swept and proved
  strikes    INTEGER NOT NULL DEFAULT 0, -- pieces handed in without the proof
  banned     INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS players_by_pieces ON players (pieces DESC);
CREATE INDEX IF NOT EXISTS players_by_seen ON players (last_seen);

CREATE TABLE IF NOT EXISTS stretches (
  n          INTEGER PRIMARY KEY,        -- p71.site's numbering, from 1
  opened_at  INTEGER NOT NULL,
  next_piece INTEGER NOT NULL DEFAULT 0, -- how many of its 256 pieces have been handed out for the first time
  swept      INTEGER NOT NULL DEFAULT 0  -- how many are swept and proved
);
CREATE INDEX IF NOT EXISTS stretches_open ON stretches (next_piece, opened_at);

CREATE TABLE IF NOT EXISTS pieces (
  id         INTEGER PRIMARY KEY,
  stretch    INTEGER NOT NULL,
  status     TEXT NOT NULL,              -- 'out' (lent to a player), 'swept' (proved), 'free' (back in the pool)
  player     TEXT,
  token      TEXT,                       -- proves a check-in or hand-in comes from whoever holds the loan
  check_keys TEXT,                       -- the three hidden check keys, as JSON hex. Never sent to anyone.
  check_h160 TEXT,                       -- their hash160s, as JSON hex. Sent with the piece.
  issued_at  INTEGER,
  expires_at INTEGER,
  done_at    INTEGER
);
CREATE INDEX IF NOT EXISTS pieces_reusable ON pieces (status, expires_at);
CREATE INDEX IF NOT EXISTS pieces_by_player ON pieces (player, status);
CREATE INDEX IF NOT EXISTS pieces_by_done ON pieces (status, done_at);

CREATE TABLE IF NOT EXISTS outside_cleared (
  n INTEGER PRIMARY KEY                  -- stretches p71.site lists as cleared
);

CREATE TABLE IF NOT EXISTS meta (
  k TEXT PRIMARY KEY,
  v TEXT
);
