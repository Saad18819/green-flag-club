import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import EmbeddedPostgres from 'embedded-postgres';
import { pgDb } from '../lib/db.mjs';

export async function pgDbFor() {
  const dir = mkdtempSync(join(tmpdir(), 'gfc-pg-')), port = 54000 + Math.floor(Math.random() * 1000);
  const server = new EmbeddedPostgres({ databaseDir: dir, user: 'gfc', password: 'gfc', port, persistent: false, onLog: () => {}, onError: () => {} });
  await server.initialise(); await server.start();
  const url = `postgres://gfc:gfc@localhost:${port}/postgres`;
  const db = pgDb(url);
  const sql = ['001_payments.sql', '002_accounts.sql'].map((f) => readFileSync(new URL(`../db/migrations/${f}`, import.meta.url), 'utf8')).join('\n');
  return {
    db,
    async reset() { await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;'); await db.query(sql); },
    async stop() { await db.end().catch(() => {}); await server.stop().catch(() => {}); rmSync(dir, { recursive: true, force: true }); },
  };
}
