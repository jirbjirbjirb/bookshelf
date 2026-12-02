import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

const g = globalThis as unknown as { __bookshelfDb?: Database.Database };

// open the db wit
export function getDb(): Database.Database {
  if (g.__bookshelfDb) return g.__bookshelfDb;
  const file = process.env.DB_FILE ?? "./data/app.db";
  mkdirSync(dirname(file), { recursive: true }); // open file, create if not existing
  const db = new Database(file); // create db from file

  // config Database
  db.pragma("journal_mode = WAL"); // write ahead so failure does not corrupt file
  db.pragma("busy_timeout = 5000"); // wait time during write if write is busy
  // auth_state table is temporary, saving state, PKCE material when logging in, these are read at /callback to verify requesting browser and returning browser are the same
  // auth_session row per logged-in user key:DID value: OAuth sesison data
  db.exec(`
    CREATE TABLE IF NOT EXISTS auth_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, expires_at INTEGER NOT NULL); 
    CREATE TABLE IF NOT EXISTS auth_session (did TEXT PRIMARY KEY, value TEXT NOT NULL);
  `);

  // The review index (Sprint 5) is a derived copy of records in users' repos, filled by the Jetstream
  // consumer and by write-through after this app's own writes. Keyed on (did, rkey): delivery is
  // at-least-once, so every write is an upsert. authors is a JSON array.
  // book holds Open Library's details per work key, looked up once by a queue (status pending, found
  // or unknown). jetstream_cursor holds the last processed seq per Jetstream host, since seqs are
  // specific to one instance.
  db.exec(`
    CREATE TABLE IF NOT EXISTS review (
      did TEXT NOT NULL,
      rkey TEXT NOT NULL,
      cid TEXT NOT NULL,
      book_id TEXT NOT NULL,
      title TEXT NOT NULL,
      authors TEXT NOT NULL,
      cover_id INTEGER,
      text TEXT NOT NULL,
      rating INTEGER,
      created_at TEXT NOT NULL,
      PRIMARY KEY (did, rkey)
    );
    CREATE INDEX IF NOT EXISTS review_book_id ON review (book_id);
    CREATE TABLE IF NOT EXISTS book (
      book_id TEXT PRIMARY KEY,
      status TEXT NOT NULL,
      title TEXT,
      authors TEXT,
      cover_id INTEGER,
      year INTEGER,
      next_try_at INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS jetstream_cursor (service TEXT PRIMARY KEY, seq INTEGER NOT NULL);
  `);

  // review_rev holds the repo revision of the last change applied to each (did, rkey), deletes
  // included, so it doubles as a tombstone. Jetstream and write-through can deliver changes out of
  // order; a change with a rev at or below the stored one is older and is ignored. Revs are TIDs,
  // which sort as text in time order.
  db.exec(`
    CREATE TABLE IF NOT EXISTS review_rev (
      did TEXT NOT NULL,
      rkey TEXT NOT NULL,
      rev TEXT NOT NULL,
      PRIMARY KEY (did, rkey)
    );
  `);

  return (g.__bookshelfDb = db);
}
