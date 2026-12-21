// RMC品管 LINE 系統：後端伺服器（Cloud Run）
const path = require('path');
const express = require('express');
const config = require('./config');
const storage = require('./storage');

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', true);

// Webhook 必須取得原始內容以驗證簽章，放在 JSON 解析之前
app.use(require('./routes/webhook'));
app.use(express.json({ limit: '1mb' }));

// Cloud Run 保留以 z 結尾的路徑（/healthz 會被 Google 前端回 404），雲端檢查請用 /health
app.get(['/health', '/healthz'], (req, res) => res.send('ok'));

const pub = path.join(__dirname, '..', 'public');
const noCache = { setHeaders: (res) => res.setHeader('Cache-Control', 'no-cache') };
app.use('/shared', express.static(path.join(pub, 'shared'), noCache));
app.use('/app', express.static(path.join(pub, 'app'), { ...noCache, index: false }));
app.use('/admin', express.static(path.join(pub, 'admin'), { ...noCache, index: false }));
// LIFF 單頁程式：https://liff.line.me/{LIFF_ID}/inspection → /app/inspection
// 網頁後台也放在 LIFF 端點之下（/app/admin），才能以同一個 LIFF 登入
app.get(['/app/admin', '/app/admin/*path'], (req, res) => res.sendFile(path.join(pub, 'admin', 'index.html')));
app.get(['/app', '/app/*path'], (req, res) => res.sendFile(path.join(pub, 'app', 'index.html')));
app.get(['/', '/admin'], (req, res) => res.redirect('/app/admin'));
app.get('/files/*path', storage.localHandler);

app.use(require('./routes/api'));
app.use(require('./routes/admin'));
app.use(require('./routes/cron'));

app.use('/api', (req, res) => res.status(404).json({ error: '找不到 API' }));
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  const status = err.status || (err.code === '23514' ? 400 : 500);
  if (status >= 500) console.error(err);
  const message = status >= 500 && !config.devMode && !err.expose ? '系統錯誤，請稍後再試' : err.message;
  res.status(status).json({ error: message, ...(err.appCode ? { code: err.appCode } : {}) });
});

if (require.main === module) {
  (async () => {
    if (process.env.AUTO_MIGRATE === '1') await require('./migrate')();
    app.listen(config.port, () => console.log(`品管系統啟動 :${config.port}${config.devMode ? '（開發模式）' : ''}`));
  })().catch((e) => { console.error('啟動失敗', e); process.exit(1); });
}
module.exports = app;
