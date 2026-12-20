// 啟動時建立／更新資料表（db/schema.sql 可重複執行）。AUTO_MIGRATE=1 時由 server.js 呼叫。
const fs = require('fs');
const path = require('path');
const db = require('./db');

async function migrate() {
  const sql = fs.readFileSync(path.join(__dirname, '..', 'db', 'schema.sql'), 'utf8');
  const client = await db.pool.connect();
  try {
    await client.query('SELECT pg_advisory_lock(7300101)'); // 多個執行個體同時啟動時只跑一次
    await client.query(sql);
    console.log('[migrate] 資料表已就緒');
  } finally {
    await client.query('SELECT pg_advisory_unlock(7300101)').catch(() => {});
    client.release();
  }
}
module.exports = migrate;
