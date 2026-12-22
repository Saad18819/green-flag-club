// Tiny DB facade so production (pg) and tests (real Postgres engine via PGlite) share one code path.
// query(sql, params) -> { rows };  tx(async (q) => ...) runs BEGIN/COMMIT with ROLLBACK on any throw.
import pg from 'pg';

export function pgDb(connectionString) {
  const pool = new pg.Pool({ connectionString, max: 3, statement_timeout: 8000, idle_in_transaction_session_timeout: 15000, ssl: connectionString.includes('localhost') ? false : { rejectUnauthorized: true } });
  return {
    query: (t, p) => pool.query(t, p),
    end: () => pool.end(),
    async tx(fn) {
      const c = await pool.connect();
      try { await c.query('BEGIN'); const r = await fn((t, p) => c.query(t, p)); await c.query('COMMIT'); return r; }
      catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; }
      finally { c.release(); }
    },
  };
}
export function pgliteDb(lite) {
  return { query: (t, p) => lite.query(t, p), tx: (fn) => lite.transaction((t) => fn((s, p) => t.query(s, p))) };
}
