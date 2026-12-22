// Applies db/migrations/*.sql in order, once each. Forward-only: fix mistakes with a new migration, never by editing an applied one.
import { readdirSync, readFileSync } from 'node:fs';
import pg from 'pg';
const url = process.env.DATABASE_URL;
if (!url) { console.error('DATABASE_URL is required'); process.exit(1); }
const c = new pg.Client({ connectionString: url }); await c.connect();
await c.query('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
for (const f of readdirSync(new URL('../db/migrations/', import.meta.url)).filter((x) => x.endsWith('.sql')).sort()) {
  if ((await c.query('SELECT 1 FROM schema_migrations WHERE name=$1', [f])).rowCount) continue;
  await c.query('BEGIN'); try { await c.query(readFileSync(new URL(`../db/migrations/${f}`, import.meta.url), 'utf8')); await c.query('INSERT INTO schema_migrations(name) VALUES($1)', [f]); await c.query('COMMIT'); console.log('applied', f); } catch (e) { await c.query('ROLLBACK'); throw e; }
}
await c.end();
