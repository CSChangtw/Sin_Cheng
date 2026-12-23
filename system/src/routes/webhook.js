// POST /webhook/line：接收 LINE 事件（以 X-Line-Signature 驗證）
const express = require('express');
const db = require('../db');
const line = require('../line');
const settings = require('../settings');
const flex = require('../flex');
const { userByLineId } = require('../auth');
const inspection = require('../services/inspection');
const adjust = require('../services/adjust');
const reports = require('../services/reports');
const { ROLE_NAMES, liffUrl, truckLabel } = require('../util');

const router = express.Router();

router.post('/webhook/line', express.raw({ type: '*/*', limit: '1mb' }), async (req, res) => {
  const raw = req.body;
  if (!line.verifySignature(raw, req.get('x-line-signature'))) return res.status(401).send('bad signature');
  res.sendStatus(200); // 先回應，避免 LINE 逾時重送
  let body;
  try { body = JSON.parse(raw.toString('utf8')); } catch { return; }
  for (const ev of body.events || []) {
    try { await handleEvent(ev); } catch (e) {
      console.error('[webhook]', ev.type, e);
      if (ev.replyToken) await line.reply(ev.replyToken, text(`⚠ ${e.status ? e.message : '系統錯誤，請稍後再試'}`)).catch(() => {});
    }
  }
});

const text = (t, extra = {}) => ({ type: 'text', text: t, ...extra });

async function handleEvent(ev) {
  const src = ev.source || {};
  switch (ev.type) {
    case 'follow': return onFollow(ev);
    case 'join':
      return line.reply(ev.replyToken, text(
        '「RMC品管系統」已加入群組。\n請品管主管在此群組輸入「設定為品管異常通知群組」，系統的不合格與現場異常通知就會送到這裡。'));
    case 'unfollow':
      return db.query(`UPDATE line_binding SET status = 'revoked' WHERE line_user_id = $1 AND status = 'pending'`, [src.userId]);
    case 'message':
      if (ev.message.type !== 'text') return;
      return src.type === 'user' ? onUserText(ev) : onGroupText(ev);
    case 'postback': return onPostback(ev);
    default: return;
  }
}

async function onFollow(ev) {
  const userId = ev.source.userId;
  const u = await userByLineId(userId);
  if (u) {
    await line.linkRoleMenu(userId, u.role);
    return line.reply(ev.replyToken, text(`${u.name} 您好，您的身分是「${ROLE_NAMES[u.role]}」。請點下方選單開始作業。`));
  }
  return line.reply(ev.replyToken, text('歡迎使用「RMC品管系統」。\n請輸入您的員工編號（例如 A1023）完成身分綁定，經後台核准後即可使用。'));
}

async function onUserText(ev) {
  const userId = ev.source.userId;
  const msg = ev.message.text.trim();
  const u = await userByLineId(userId);

  if (!u) {
    if (!/^[A-Za-z0-9-]{2,20}$/.test(msg)) {
      return line.reply(ev.replyToken, text('請輸入員工編號以完成身分綁定。'));
    }
    const emp = await db.one('SELECT emp_no, name FROM employee WHERE upper(emp_no) = upper($1) AND active', [msg]);
    if (!emp) return line.reply(ev.replyToken, text(`查無員工編號「${msg}」，請確認後重新輸入，或洽品管課。`));
    const profile = await line.getProfile(userId);
    await db.query(
      `INSERT INTO line_binding(line_user_id, emp_no, display_name, status, requested_at)
       VALUES ($1,$2,$3,'pending',now())
       ON CONFLICT (line_user_id) DO UPDATE SET emp_no = EXCLUDED.emp_no, display_name = EXCLUDED.display_name,
         status = 'pending', requested_at = now(), approved_by = NULL, approved_at = NULL`,
      [userId, emp.emp_no, profile.displayName || null]);
    const admins = await db.many(
      `SELECT b.line_user_id FROM employee e JOIN line_binding b ON b.emp_no = e.emp_no AND b.status = 'active'
        WHERE e.is_admin AND e.active`);
    for (const a of admins) {
      await line.push(a.line_user_id, text(`綁定申請：${emp.emp_no}（LINE：${profile.displayName || '—'}），請至後台核准。`),
        { event: 'bind_request' });
    }
    return line.reply(ev.replyToken, text(`已送出綁定申請（員工編號 ${emp.emp_no}），待後台核准後會通知您。`));
  }

  // 表單送出確認：由 liff.sendMessages() 送出「已送出…（#id）」，以不計費的回覆訊息回應
  const m = msg.match(/^已(?:送出|登錄)(出廠檢測|現場回報|坍度調整申請|調整內容|執行結果|客訴)[^#]*#(\d+)/);
  if (m) return line.reply(ev.replyToken, await confirmReply(m[1], Number(m[2]), u));

  if (/^(今日彙總|彙總)$/.test(msg)) return line.reply(ev.replyToken, await summaryFor(u));
  return line.reply(ev.replyToken, text('請點下方選單開始作業。', {
    quickReply: { items: [{ type: 'action', action: { type: 'uri', label: '今日紀錄', uri: liffUrl('records') } }] },
  }));
}

async function confirmReply(kind, id, u) {
  if (kind === '出廠檢測') {
    const r = await db.one('SELECT * FROM qc_inspection WHERE id = $1', [id]);
    // 只回覆自己送出的紀錄，避免任何人輸入「已送出出廠檢測 #編號」就能查到別人的判定數據
    if (!r || r.inspector !== u.emp_no) return text('查無紀錄');
    const lines = r.judge_detail.items.map((i) => `${i.pass ? '○' : '✕'} ${i.label} ${i.value} ${i.unit}（${i.limit}）`);
    return text(r.result === '合格'
      ? `✔ ${r.ship_no} 車號 ${truckLabel(r)} 判定合格，可出車。\n${lines.join('\n')}`
      : `✕ ${r.ship_no} 車號 ${truckLabel(r)} 判定不合格，已通知品管主管決定放行或退回。\n決定前此車不得出車。\n${lines.join('\n')}`);
  }
  const map = {
    現場回報: '已收到現場回報，相關主管已收到通知。',
    坍度調整申請: '已送出坍度調整申請，待品管主管認可。未經認可不得調整。',
    調整內容: '已登錄調整內容，已通知品管人員重新檢測。',
    執行結果: '已登錄坍度調整執行結果，已通知申請人、司機與群組。',
    客訴: '已登錄客訴，已通知品管主管指派處理人。',
  };
  return text(`✔ ${map[kind]}（#${id}）`);
}

async function summaryFor(u) {
  if (['qc_manager', 'executive', 'dispatch'].includes(u.role)) return flex.dailySummary(await reports.daily());
  return text('彙總僅提供品管主管、調度與高層主管查詢。');
}

async function onGroupText(ev) {
  const msg = ev.message.text.trim();
  if (msg !== '設定為品管異常通知群組' || ev.source.type !== 'group') return;
  const u = ev.source.userId && (await userByLineId(ev.source.userId));
  if (!u || !(u.role === 'qc_manager' || u.is_admin)) {
    return line.reply(ev.replyToken, text('只有品管主管或系統管理者可以設定通知群組。'));
  }
  await settings.set('alertGroupId', ev.source.groupId, u.emp_no);
  const n = await line.getGroupMemberCount(ev.source.groupId);
  if (n) await settings.set('alertGroupSize', n, u.emp_no);
  return line.reply(ev.replyToken, text('✔ 已將本群組設定為「品管異常通知」群組。'));
}

async function onPostback(ev) {
  const p = new URLSearchParams(ev.postback.data);
  const u = ev.source.userId && (await userByLineId(ev.source.userId));
  if (!u) return line.reply(ev.replyToken, text('您尚未完成身分綁定，無法操作。請先加入官方帳號並輸入員工編號。'));
  const id = Number(p.get('id'));
  switch (p.get('a')) {
    case 'decide': {
      const r = await inspection.decide(u, id, p.get('v'));
      return line.reply(ev.replyToken, flex.inspectionDecided(r, u.name));
    }
    case 'phoneok': {
      const r = await inspection.confirmPhone(u, id);
      return line.reply(ev.replyToken, text(`✔ 已確認 ${r.ship_no} 的電話決定「${r.result}」。`));
    }
    case 'resupply': {
      const r = await inspection.resupply(u, id);
      return line.reply(ev.replyToken, flex.resupplyNotice(r, u.name, r.dispatch_note));
    }
    case 'adjust': {
      const r = await adjust.decide(u, id, p.get('v'));
      return line.reply(ev.replyToken, flex.adjustDecided(r, u.name));
    }
    case 'menu':
      if (p.get('v') === 'summary') return line.reply(ev.replyToken, await summaryFor(u));
      return;
    default: return;
  }
}

module.exports = router;
module.exports.handleEvent = handleEvent;
