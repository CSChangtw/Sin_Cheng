// LINE Messaging API 精簡用戶端（不依賴 SDK）
const crypto = require('crypto');
const config = require('./config');
const db = require('./db');

const API = 'https://api.line.me/v2/bot';
const DATA_API = 'https://api-data.line.me/v2/bot';

/** 驗證 X-Line-Signature（HMAC-SHA256, base64） */
function verifySignature(rawBody, signature) {
  if (!config.channelSecret || !signature) return false;
  const mac = crypto.createHmac('sha256', config.channelSecret).update(rawBody).digest();
  const sig = Buffer.from(String(signature), 'base64');
  return sig.length === mac.length && crypto.timingSafeEqual(mac, sig);
}

// 測試或乾跑時，送出的訊息存在這裡
const sent = [];

async function call(method, url, body, { raw = false } = {}) {
  if (config.dryRunPush) {
    sent.push({ method, url, body });
    return {};
  }
  const res = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${config.channelAccessToken}`,
      ...(body && !raw ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body == null ? undefined : raw ? body : JSON.stringify(body),
  });
  if (!res.ok) {
    const text = await res.text();
    const err = new Error(`LINE API ${res.status}: ${text}`);
    err.status = res.status;
    throw err;
  }
  const ct = res.headers.get('content-type') || '';
  return ct.includes('json') ? res.json() : {};
}

const asArray = (m) => (Array.isArray(m) ? m : [m]);

/** 回覆訊息（不計費） */
function reply(replyToken, messages) {
  return call('POST', `${API}/message/reply`, { replyToken, messages: asArray(messages).slice(0, 5) });
}

/**
 * 推播訊息（計費）。count 為計費則數估算：個人 1，群組依人數。
 * 失敗不丟出例外，只記錄，避免影響主流程。
 */
async function push(to, messages, { event = 'push', count = 1 } = {}) {
  if (!to) return false;
  let ok = true;
  try {
    await call('POST', `${API}/message/push`, { to, messages: asArray(messages).slice(0, 5) });
  } catch (e) {
    ok = false;
    console.error('[push]', event, to, e.message);
  }
  await db.query('INSERT INTO push_log(target, event, msg_count, ok) VALUES ($1,$2,$3,$4)',
    [to, event, count, ok]).catch(() => {});
  return ok;
}

async function getProfile(userId) {
  if (config.dryRunPush) return { userId, displayName: '' };
  try { return await call('GET', `${API}/profile/${userId}`); } catch { return { userId }; }
}

async function getGroupMemberCount(groupId) {
  if (config.dryRunPush) return null;
  try { return (await call('GET', `${API}/group/${groupId}/members/count`)).count; } catch { return null; }
}

// ── 圖文選單 ──
const richMenu = {
  create: (def) => call('POST', `${API}/richmenu`, def),
  list: () => call('GET', `${API}/richmenu/list`),
  remove: (id) => call('DELETE', `${API}/richmenu/${id}`),
  uploadImage: (id, buf, type = 'image/png') =>
    config.dryRunPush ? Promise.resolve({}) :
    fetch(`${DATA_API}/richmenu/${id}/content`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${config.channelAccessToken}`, 'Content-Type': type },
      body: buf,
    }).then(async (r) => { if (!r.ok) throw new Error(`upload ${r.status} ${await r.text()}`); }),
  createAlias: (richMenuAliasId, richMenuId) => call('POST', `${API}/richmenu/alias`, { richMenuAliasId, richMenuId }),
  deleteAlias: (alias) => call('DELETE', `${API}/richmenu/alias/${alias}`),
  getAlias: (alias) => call('GET', `${API}/richmenu/alias/${alias}`),
  link: (userId, richMenuId) => call('POST', `${API}/user/${userId}/richmenu/${richMenuId}`),
  unlink: (userId) => call('DELETE', `${API}/user/${userId}/richmenu`),
  setDefault: (id) => call('POST', `${API}/user/all/richmenu/${id}`),
};

/** 依身分連結圖文選單（選單 ID 以 alias「role-<身分>」查得） */
async function linkRoleMenu(userId, role) {
  try {
    const a = await richMenu.getAlias(`role-${role.replace('_', '-')}`);
    if (a && a.richMenuId) await richMenu.link(userId, a.richMenuId);
  } catch (e) {
    console.error('[richmenu link]', role, e.message);
  }
}

module.exports = { verifySignature, reply, push, getProfile, getGroupMemberCount, richMenu, linkRoleMenu, sent };
