const db = require('./db');

/** 寫入操作紀錄。client 可傳交易中的連線。 */
async function log(client, { table, id, action, actor, before = null, after = null }) {
  const q = client || db;
  await q.query(
    `INSERT INTO audit_log(table_name, record_id, action, actor, before_data, after_data)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [table, String(id), action, actor, before && JSON.stringify(before), after && JSON.stringify(after)]
  );
}
module.exports = { log };
