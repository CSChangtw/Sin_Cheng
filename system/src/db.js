const { Pool, types } = require('pg');
const config = require('./config');

// NUMERIC 以數字回傳；DATE 保留字串
types.setTypeParser(1700, (v) => (v === null ? null : Number(v)));
types.setTypeParser(1082, (v) => v);
types.setTypeParser(20, (v) => (v === null ? null : Number(v))); // BIGINT id

const pool = new Pool({ connectionString: config.databaseUrl, max: 10 });
pool.on('connect', (c) => c.query(`SET TIME ZONE '${config.tz}'`));

async function query(text, params) {
  return pool.query(text, params);
}
async function one(text, params) {
  const r = await pool.query(text, params);
  return r.rows[0] || null;
}
async function many(text, params) {
  return (await pool.query(text, params)).rows;
}
async function tx(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const out = await fn(client);
    await client.query('COMMIT');
    return out;
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
}
module.exports = { pool, query, one, many, tx };
