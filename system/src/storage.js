// 照片儲存：正式環境用 Cloud Storage（不公開值區，以限時 Signed URL 開啟）；
// 未設定 GCS_BUCKET 時存本機，並以 HMAC 簽章的限時網址提供（行為與 Signed URL 相同）。
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('./config');

let bucket = null;
if (config.gcsBucket) {
  const { Storage } = require('@google-cloud/storage');
  bucket = new Storage().bucket(config.gcsBucket);
}
const localKey = config.channelSecret || config.cronSecret || 'dev-local-key';

const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/heic': 'heic' };

async function save(buffer, mime, recordType) {
  const d = new Date();
  const ym = `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, '0')}`;
  const name = `${recordType}/${ym}/${crypto.randomUUID()}.${EXT[mime] || 'jpg'}`;
  if (bucket) {
    await bucket.file(name).save(buffer, { contentType: mime, resumable: false });
  } else {
    const p = path.join(config.uploadDir, name);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, buffer);
  }
  return name;
}

function localSig(name, exp) {
  return crypto.createHmac('sha256', localKey).update(`${name}:${exp}`).digest('hex').slice(0, 32);
}

async function signedUrl(name) {
  const exp = Date.now() + config.signedUrlMinutes * 60_000;
  if (bucket) {
    const [url] = await bucket.file(name).getSignedUrl({ version: 'v4', action: 'read', expires: exp });
    return url;
  }
  return `${config.baseUrl}/files/${encodeURI(name)}?exp=${exp}&sig=${localSig(name, exp)}`;
}

/** 本機模式的檔案路由 */
function localHandler(req, res) {
  const name = [].concat(req.params.path).join('/');
  const exp = Number(req.query.exp);
  if (!exp || exp < Date.now() || req.query.sig !== localSig(name, exp) || name.includes('..')) {
    return res.status(403).send('網址已失效');
  }
  res.sendFile(path.join(config.uploadDir, name));
}

async function read(name) {
  if (bucket) return (await bucket.file(name).download())[0];
  return fs.readFileSync(path.join(config.uploadDir, name));
}

module.exports = { save, signedUrl, localHandler, read };
