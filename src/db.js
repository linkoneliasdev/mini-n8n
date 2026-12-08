const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');
const config = require('./config');

const pool = new Pool(config.db);
const MIGRATIONS_DIR = path.join(__dirname, 'migrations');

/**
 * Aplica as migrations de src/migrations em ordem (001_..., 002_..., ...).
 * Cada arquivo roda uma única vez, dentro de uma transação: se der erro, nada daquele
 * arquivo é aplicado e o servidor não sobe (o update.sh então faz o rollback do código).
 * Regra: NUNCA edite uma migration já publicada; crie um arquivo novo.
 */
async function migrate() {
  const client = await pool.connect();
  try {
    // trava para duas instâncias não migrarem ao mesmo tempo
    await client.query('SELECT pg_advisory_lock(727274)');
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      name       TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`);
    const { rows } = await client.query('SELECT name FROM schema_migrations');
    const done = new Set(rows.map((r) => r.name));
    const files = fs.readdirSync(MIGRATIONS_DIR).filter((f) => /^\d+_.+\.sql$/.test(f)).sort();

    for (const file of files) {
      if (done.has(file)) continue;
      const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
      try {
        await client.query('BEGIN');
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations(name) VALUES ($1)', [file]);
        await client.query('COMMIT');
        console.log(`Migration aplicada: ${file}`);
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        err.message = `Falha na migration ${file}: ${err.message}`;
        err.fatal = true;
        throw err;
      }
    }
  } finally {
    await client.query('SELECT pg_advisory_unlock(727274)').catch(() => {});
    client.release();
  }
}

module.exports = { pool, query: (text, params) => pool.query(text, params), migrate };
