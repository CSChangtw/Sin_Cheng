// 身分驗證：LIFF 表單與網頁後台都以 LINE ID Token（liff.getIDToken()）呼叫 API。
// 伺服器向 LINE 驗證 Token 取得 userId，再查綁定表得到員工身分。
const config = require('./config');
const db = require('./db');

const tokenCache = new Map(); // idToken -> { sub, name, exp }

async function verifyIdToken(idToken) {
  const hit = tokenCache.get(idToken);
  if (hit && hit.exp * 1000 > Date.now()) return hit;
  const res = await fetch('https://api.line.me/oauth2/v2.1/verify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ id_token: idToken, client_id: config.loginChannelId }),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    const why = String(body.error_description || body.error || res.status);
    console.warn('[auth] LINE ID Token 驗證失敗：', why);
    if (/expired/i.test(why)) throw httpError(401, 'LINE 登入已過期，請關閉後重新開啟', 'token_expired');
    if (/audience|client_id|channel/i.test(why) || !/^\d+$/.test(config.loginChannelId)) {
      throw httpError(500, '系統設定錯誤：LINE Login 頻道 ID 與 LIFF 所屬頻道不符，請管理者檢查部署設定（LINE_LOGIN_CHANNEL_ID）', 'login_channel_mismatch');
    }
    throw httpError(401, 'LINE 登入驗證失敗，請關閉後重新開啟', 'token_invalid');
  }
  const p = await res.json();
  const info = { sub: p.sub, name: p.name, exp: p.exp };
  tokenCache.set(idToken, info);
  if (tokenCache.size > 5000) tokenCache.clear();
  return info;
}

function httpError(status, message, code) {
  return Object.assign(new Error(message), { status, expose: true, ...(code ? { appCode: code } : {}) });
}

async function userByLineId(lineUserId) {
  return db.one(
    `SELECT e.emp_no, e.name, e.role, e.is_admin, e.phone, b.line_user_id
       FROM line_binding b JOIN employee e ON e.emp_no = b.emp_no
      WHERE b.line_user_id = $1 AND b.status = 'active' AND e.active`,
    [lineUserId]
  );
}

async function userByEmpNo(empNo) {
  return db.one(
    `SELECT e.emp_no, e.name, e.role, e.is_admin, e.phone, b.line_user_id
       FROM employee e LEFT JOIN line_binding b ON b.emp_no = e.emp_no AND b.status = 'active'
      WHERE e.emp_no = $1 AND e.active`,
    [empNo]
  );
}

/** 解析請求者；未綁定時 req.user = null，req.lineUserId 仍可用 */
async function identify(req) {
  if (req.user !== undefined) return req.user;
  const auth = req.get('authorization') || '';
  if (config.devMode && req.get('x-dev-user')) {
    req.user = await userByEmpNo(req.get('x-dev-user'));
    req.lineUserId = req.user && req.user.line_user_id;
    return req.user;
  }
  const m = auth.match(/^Bearer (.+)$/);
  if (!m) throw httpError(401, '請由 LINE 官方帳號開啟');
  const info = await verifyIdToken(m[1]);
  req.lineUserId = info.sub;
  req.lineName = info.name;
  req.user = await userByLineId(info.sub);
  return req.user;
}

/** 必須已綁定；可限定身分。is_admin 員工可使用 'admin' 權限。 */
function requireUser(...roles) {
  return async (req, res, next) => {
    try {
      const u = await identify(req);
      if (!u) throw httpError(403, '尚未完成身分綁定，請在官方帳號輸入員工編號並等候核准');
      if (roles.length && !roles.includes(u.role) && !(roles.includes('admin') && u.is_admin)) {
        throw httpError(403, '您的身分沒有這項權限');
      }
      next();
    } catch (e) { next(e); }
  };
}

module.exports = { identify, requireUser, httpError, userByLineId, userByEmpNo };
