// Runs SQL files (or one query) against the Neon database.
// The connection string comes from the DATABASE_URL environment variable and is never printed.
//   node tools/run-sql.mjs neon/A.sql neon/B.sql      run files in order; each file is all-or-nothing
//   node tools/run-sql.mjs --query "select 1"          run one query and print rows as JSON
import fs from 'node:fs';
import pg from 'pg';

const url = process.env.DATABASE_URL;
if (!url) { console.error('DATABASE_URL is not set'); process.exit(2); }
const client = new pg.Client({ connectionString: url, ssl: { rejectUnauthorized: true } });
await client.connect();
const args = process.argv.slice(2);
let failed = false;
try {
  if (args[0] === '--query') {
    const r = await client.query(args.slice(1).join(' '));
    const sets = Array.isArray(r) ? r : [r];
    for (const s of sets) console.log(JSON.stringify(s.rows ?? s.command, null, 1));
  } else {
    for (const f of args) {
      const sql = fs.readFileSync(f, 'utf8');
      const t0 = Date.now();
      try {
        await client.query('begin');
        await client.query(sql);
        await client.query('commit');
        console.log(`OK   ${f}  (${Date.now() - t0} ms)`);
      } catch (e) {
        await client.query('rollback').catch(() => {});
        failed = true;
        const pos = Number(e.position || 0);
        const line = pos ? sql.slice(0, pos).split('\n').length : '?';
        const near = pos ? sql.slice(Math.max(0, pos - 120), pos + 80).replace(/\s+/g, ' ') : '';
        const file = pos ? (sql.slice(0, pos).match(/-- ===== (.+?) =====/g) || []).pop() : '';
        console.log(`FAIL ${f}  line ${line} ${file || ''}\n     ${e.code || ''} ${e.message}\n     near: ${near}`);
        break;
      }
    }
  }
} finally { await client.end(); }
process.exit(failed ? 1 : 0);
