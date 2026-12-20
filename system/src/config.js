// 環境變數設定（Cloud Run 以「變數與密鑰」設定；本機開發用 .env）
const fs = require('fs');
const path = require('path');

// 簡易 .env 讀取（不覆寫已存在的環境變數）
const envFile = path.join(__dirname, '..', '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

const env = Object.fromEntries(Object.entries(process.env).map(([k, v]) => [k, v === 'PENDING' ? '' : v])); // 部署時尚未取得的值以 PENDING 代表
// 安全：在 Cloud Run（K_SERVICE）上禁止開發模式，避免以 X-Dev-User 冒用身分
if (env.K_SERVICE && env.DEV_MODE === '1') {
  console.error('Cloud Run 上不可設定 DEV_MODE=1');
  process.exit(1);
}
module.exports = {
  port: Number(env.PORT || 8080),
  baseUrl: (env.BASE_URL || 'http://localhost:8080').replace(/\/$/, ''),
  databaseUrl: env.DATABASE_URL || 'postgres://localhost/sincheng_qc',
  tz: env.TZ_NAME || 'Asia/Taipei',

  // LINE Messaging API 頻道
  channelSecret: env.LINE_CHANNEL_SECRET || '',
  channelAccessToken: env.LINE_CHANNEL_ACCESS_TOKEN || '',
  // LINE Login 頻道（與 Messaging API 同一個 Provider）
  loginChannelId: env.LINE_LOGIN_CHANNEL_ID || '',
  liffId: env.LIFF_ID || '',

  // 照片：設定 GCS_BUCKET 時存 Cloud Storage（不公開值區 + Signed URL），否則存本機 uploads/
  gcsBucket: env.GCS_BUCKET || '',
  uploadDir: env.UPLOAD_DIR || path.join(__dirname, '..', 'uploads'),
  signedUrlMinutes: Number(env.SIGNED_URL_MINUTES || 15),

  // Cloud Scheduler 呼叫 /cron/* 時帶的 X-Cron-Secret
  cronSecret: env.CRON_SECRET || '',

  // 開發模式：允許以 X-Dev-User 標頭（員工編號）模擬登入、不實際呼叫 LINE API
  devMode: env.DEV_MODE === '1',
  // 推播不實際送出（只記錄），用於測試環境
  dryRunPush: env.LINE_DRY_RUN === '1' || !env.LINE_CHANNEL_ACCESS_TOKEN,
};
