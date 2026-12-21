// Flex Message 卡片
const { hhmm, mdhm, liffUrl, ROLE_NAMES } = require('./util');

const C = { red: '#D93025', green: '#06C755', orange: '#E37400', blue: '#1A73E8', gray: '#888888', dark: '#333333' };

const txt = (text, o = {}) => ({ type: 'text', text: String(text ?? '—'), wrap: true, size: 'sm', color: C.dark, ...o });
const row = (k, v, color) => ({
  type: 'box', layout: 'baseline', spacing: 'sm',
  contents: [txt(k, { color: C.gray, flex: 3 }), txt(v, { flex: 7, ...(color ? { color, weight: 'bold' } : {}) })],
});
const postBtn = (label, data, style = 'secondary', color) => ({
  type: 'button', style, height: 'sm', ...(color ? { color } : {}),
  action: { type: 'postback', label, data, displayText: label },
});
const uriBtn = (label, path, style = 'secondary', color) => ({
  type: 'button', style, height: 'sm', ...(color ? { color } : {}),
  action: { type: 'uri', label, uri: liffUrl(path) },
});

function bubble({ title, color = C.blue, sub, rows = [], buttons = [], footerNote }) {
  const b = {
    type: 'bubble', size: 'mega',
    header: {
      type: 'box', layout: 'vertical', backgroundColor: color, paddingAll: '12px',
      contents: [txt(title, { color: '#FFFFFF', weight: 'bold', size: 'md' }),
        ...(sub ? [txt(sub, { color: '#FFFFFFCC', size: 'xs' })] : [])],
    },
    body: { type: 'box', layout: 'vertical', spacing: 'sm', contents: rows.length ? rows : [txt('—')] },
  };
  const foot = [...buttons];
  if (footerNote) foot.push(txt(footerNote, { size: 'xxs', color: C.gray, align: 'center' }));
  if (foot.length) b.footer = { type: 'box', layout: 'vertical', spacing: 'sm', contents: foot };
  return b;
}
const flex = (altText, contents) => ({ type: 'flex', altText: altText.slice(0, 400), contents });

const judgeRows = (detail) => (detail?.items || []).map((i) =>
  row(i.label, `${isNaN(i.value) || i.value == null ? '—' : i.value} ${i.unit}（${i.limit}）${i.pass ? '' : ' ✕'}`,
    i.pass ? undefined : C.red));

const shipRows = (s) => [
  row('出貨單號', s.ship_no), row('車號', s.truck_no), row('配比', s.mix_code),
  row('客戶', s.customer_name), row('工地', s.site_name),
];

// ── 出廠檢測 ──
function inspectionFail(insp, ship, inspectorName) {
  return flex(`出廠檢測不合格 ${insp.ship_no}`, bubble({
    title: '⚠ 出廠檢測不合格，待決定', color: C.red,
    sub: `${hhmm(insp.created_at)} · 檢測：${inspectorName}${insp.retest_of ? ' · 重新檢測' : ''}`,
    rows: [...shipRows(ship), { type: 'separator', margin: 'md' }, ...judgeRows(insp.judge_detail)],
    buttons: [
      { type: 'box', layout: 'horizontal', spacing: 'sm', contents: [
        postBtn('放行', `a=decide&id=${insp.id}&v=放行`, 'primary', C.green),
        postBtn('退回', `a=decide&id=${insp.id}&v=退回`, 'primary', C.red),
      ] },
    ],
    footerNote: '僅品管主管可決定；決定前該車不得出車',
  }));
}

function inspectionDecided(insp, deciderName) {
  const back = insp.result === '退回';
  return flex(`${insp.ship_no} 已${insp.result}`, bubble({
    title: `${back ? '↩ 退回' : '✔ 放行'}：${insp.ship_no}`, color: back ? C.orange : C.green,
    sub: `${deciderName} · ${hhmm(insp.decided_at)}`,
    rows: [row('車號', insp.truck_no), row('配比', insp.mix_code),
      ...(back ? [txt('已通知拌合人員登錄調整內容；調度請安排補車或改派。', { size: 'xs', color: C.gray })] : [])],
    buttons: back ? [postBtn('已安排補車', `a=resupply&id=${insp.id}`, 'secondary')] : [],
  }));
}

function inspectionResultToInspector(insp, deciderName) {
  const back = insp.result === '退回';
  return flex(`${insp.ship_no} ${insp.result}`, bubble({
    title: `品管主管決定：${insp.result}`, color: back ? C.orange : C.green,
    sub: `${insp.ship_no} · ${deciderName} ${hhmm(insp.decided_at)}`,
    rows: [row('車號', insp.truck_no),
      txt(back ? '請待拌合人員調整後重新檢測。' : '此車可出車。', { size: 'sm' })],
    buttons: back ? [uriBtn('重新檢測', `inspection?retest=${insp.id}`, 'primary', C.blue)] : [],
  }));
}

// ── 主管電話決定（事後補登） ──
const phoneRows = (insp, managerName, recorderName) => [
  row('主管決定', `${insp.result}（電話）`, insp.result === '退回' ? C.orange : C.green),
  row('決定者', managerName), row('決定時間', mdhm(insp.decided_at)),
  row('改用電話原因', insp.phone_reason), row('補登人', recorderName),
  ...(insp.late_entry ? [row('實際檢測', mdhm(insp.created_at)), txt('※ 出廠檢測為事後補登', { size: 'xs', color: C.gray })] : []),
];
function phoneDecided(insp, ship, managerName, recorderName) {
  return flex(`電話決定補登 ${insp.ship_no}`, bubble({
    title: `📞 電話決定補登：${insp.result}`, color: insp.result === '退回' ? C.orange : C.green,
    sub: `${insp.ship_no} · ${insp.phone_confirmed_at ? '主管已確認' : '待主管確認'}`,
    rows: [...shipRows(ship), { type: 'separator', margin: 'md' }, ...judgeRows(insp.judge_detail),
      { type: 'separator', margin: 'md' }, ...phoneRows(insp, managerName, recorderName)],
  }));
}
function phoneConfirmRequest(insp, ship, recorderName) {
  return flex(`請確認電話決定 ${insp.ship_no}`, bubble({
    title: '📞 請確認您的電話決定', color: C.blue, sub: `${insp.ship_no} · 車號 ${insp.truck_no}`,
    rows: [row('客戶', ship.customer_name), row('工地', ship.site_name), ...judgeRows(insp.judge_detail),
      { type: 'separator', margin: 'md' },
      row('補登內容', `${insp.result}（${mdhm(insp.decided_at)}）`, C.blue), row('改用電話原因', insp.phone_reason),
      row('補登人', recorderName)],
    buttons: [postBtn('內容正確，確認', `a=phoneok&id=${insp.id}`, 'primary', C.green),
      uriBtn('查看紀錄', `decide?id=${insp.id}`)],
    footerNote: '內容不符時請在網頁後台作廢該筆，再請品管人員重新補登',
  }));
}

function mixerAdjustRequest(insp) {
  return flex(`退回調整 ${insp.ship_no}`, bubble({
    title: '↩ 退回調整', color: C.orange, sub: `${insp.ship_no} · 車號 ${insp.truck_no}`,
    rows: [row('配比', insp.mix_code), ...judgeRows(insp.judge_detail)],
    buttons: [uriBtn('登錄調整', `mixer?insp=${insp.id}`, 'primary', C.orange)],
  }));
}

function resupplyNotice(insp, dispatcherName, note) {
  return flex(`已安排補車 ${insp.ship_no}`, bubble({
    title: '🚚 調度已安排補車', color: C.blue, sub: `${insp.ship_no} · ${dispatcherName}`,
    rows: [row('原車號', insp.truck_no), row('說明', note || '已安排補車')],
  }));
}

// ── 現場回報 ──
const HANDLERS = {
  等候過久: '調度', 要求加水: '品管主管、業務', 坍度不符: '品管主管、調度',
  泵送問題: '調度', 其他: '調度、業務',
};
function siteReport(r, ship, reporterName) {
  const rows = [row('主要處理', HANDLERS[r.category] || '—', C.red), ...shipRows(ship),
    row('澆置位置', r.pour_location)];
  if (r.field_slump != null) rows.push(row('現場坍度', `${r.field_slump}`));
  if (r.water_requester) rows.push(row('要求加水者', r.water_requester, C.red));
  rows.push(row('簡述', r.description || '—'));
  if (r.late_entry) rows.push(txt('※ 事後補登', { size: 'xs', color: C.gray }));
  const buttons = [uriBtn('轉成客訴（業務）', `complaint?from_report=${r.id}`)];
  if (r.category === '坍度不符') buttons.unshift(uriBtn('提出坍度調整申請', `adjust?report=${r.id}`, 'primary', C.blue));
  return flex(`現場回報：${r.category} ${r.ship_no}`, bubble({
    title: `📍 現場回報：${r.category}`, color: C.orange,
    sub: `${hhmm(r.created_at)} · ${reporterName}`, rows, buttons,
  }));
}

// ── 坍度調整 ──
function adjustRequest(a, ship, applicantName) {
  return flex(`坍度調整申請 ${a.ship_no}`, bubble({
    title: '🧪 坍度調整申請，待認可', color: C.blue, sub: `${hhmm(a.created_at)} · 申請：${applicantName}`,
    rows: [...shipRows(ship), row('設計坍度', ship.slump_design ?? ship.flow_design),
      row('現場實測', a.field_slump), row('調整原因', a.reason), row('目標坍度', a.target_slump, C.blue),
      row('要求來源', a.source), row('建議方式', a.suggest_method || '—'), row('說明', a.note)],
    buttons: [{ type: 'box', layout: 'horizontal', spacing: 'sm', contents: [
      postBtn('認可', `a=adjust&id=${a.id}&v=認可`, 'primary', C.green),
      postBtn('駁回', `a=adjust&id=${a.id}&v=駁回`, 'primary', C.red),
    ] }],
    footerNote: '僅品管主管或指定代理人可認可；未經認可不得調整',
  }));
}
function adjustDecided(a, approverName) {
  const ok = a.status === '已認可';
  return flex(`坍度調整${ok ? '已認可' : '駁回'} ${a.ship_no}`, bubble({
    title: ok ? '✔ 坍度調整已認可' : '✕ 坍度調整駁回', color: ok ? C.green : C.red,
    sub: `${a.ship_no} · ${approverName} ${hhmm(a.approved_at)}`,
    rows: [row('目標坍度', a.target_slump), row('調整原因', a.reason),
      txt(ok ? '已通知拌合人員執行。' : '不得進行調整。', { size: 'sm' })],
  }));
}
function adjustExecRequest(a) {
  return flex(`執行坍度調整 ${a.ship_no}`, bubble({
    title: '🧪 請執行坍度調整', color: C.blue, sub: `${a.ship_no}`,
    rows: [row('現場實測', a.field_slump), row('目標坍度', a.target_slump, C.blue),
      row('建議方式', a.suggest_method || '—'), row('說明', a.note)],
    buttons: [uriBtn('登錄執行結果', `adjust-exec?id=${a.id}`, 'primary', C.blue)],
  }));
}
function adjustExecuted(a, operatorName) {
  return flex(`坍度調整已執行 ${a.ship_no}`, bubble({
    title: '✔ 坍度調整執行結果', color: C.green, sub: `${a.ship_no} · ${operatorName} ${hhmm(a.executed_at)}`,
    rows: [row('調整方式', a.method), row('藥劑添加量', a.dose_l != null ? `${a.dose_l} L` : '—'),
      row('目標坍度', a.target_slump), row('調整後坍度', a.after_slump ?? '（附照片）', C.blue),
      ...(a.exec_note ? [row('說明', a.exec_note)] : [])],
  }));
}

// ── 客訴 ──
function complaintCard(c, title, color = C.orange, withOpen = true) {
  return flex(`${title} ${c.complaint_no}`, bubble({
    title, color, sub: `${c.complaint_no} · ${c.status}`,
    rows: [row('類別', c.category), row('提訴人', c.complainant), row('客戶', c.customer_name || '—'),
      row('簡述', c.description), ...(c.handler_name ? [row('處理人', c.handler_name)] : [])],
    buttons: withOpen ? [uriBtn('開啟客訴單', `complaint?id=${c.id}`, 'primary', C.blue)] : [],
  }));
}

// ── 彙總與報告 ──
function dailySummary(s) {
  return flex(`今日品管彙總 ${s.date}`, bubble({
    title: `📊 今日品管彙總 · ${s.date.slice(5).replace('-', '/')}`, color: C.blue,
    rows: [row('出車', `${s.trucks} 車`), row('檢測紀錄', `${s.inspections} 筆`),
      row('不合格', `${s.fails} 車（放行 ${s.released}、退回 ${s.rejected}、待決定 ${s.pending}）`, s.fails ? C.red : undefined),
      row('現場異常', `${s.siteIssues} 件`), row('坍度調整', `${s.adjusts} 件`),
      row('客訴待處理', `${s.openComplaints} 件`)],
    buttons: [uriBtn('查看明細', 'records')],
  }));
}
function majorAlert(title, lines) {
  return flex(`重大異常：${title}`, bubble({
    title: `🚨 重大異常：${title}`, color: C.red,
    rows: lines.map(([k, v]) => row(k, v)),
  }));
}
// 綁定申請：通知系統管理者，附姓名、身分，可直接開後台核准
function bindRequest(emp, displayName) {
  const role = (ROLE_NAMES[emp.role] || emp.role) + (emp.is_admin ? '（系統管理者）' : '');
  return flex(`綁定申請：${emp.emp_no} ${emp.name}（${ROLE_NAMES[emp.role] || emp.role}）`, bubble({
    title: '綁定申請', color: C.blue, sub: '請核對 LINE 名稱是否為本人',
    rows: [row('員工編號', emp.emp_no), row('姓名', emp.name), row('身分', role),
      row('LINE 名稱', displayName || '—')],
    buttons: [uriBtn('前往核准', 'admin?tab=bindings', 'primary', C.blue)],
    footerNote: '若不是本人，請在後台按「拒絕」',
  }));
}
function weeklyReport(w) {
  return flex(`每週品質報告 ${w.from}～${w.to}`, bubble({
    title: '📈 每週品質報告', color: C.blue, sub: `${w.from} ～ ${w.to}`,
    rows: [row('出車', `${w.trucks} 車`), row('出廠合格率', `${w.passRate}%`),
      row('不合格', `${w.fails} 車`), row('現場異常', `${w.siteIssues} 件`),
      row('新客訴', `${w.newComplaints} 件`), row('結案', `${w.closed} 件`),
      row('未結案', `${w.openComplaints} 件`), row('平均結案天數', w.avgCloseDays ?? '—')],
    buttons: [uriBtn('經營彙總', 'summary')],
  }));
}

module.exports = {
  inspectionFail, inspectionDecided, inspectionResultToInspector, mixerAdjustRequest, resupplyNotice,
  phoneDecided, phoneConfirmRequest,
  siteReport, adjustRequest, adjustDecided, adjustExecRequest, adjustExecuted,
  complaintCard, dailySummary, majorAlert, weeklyReport, bindRequest, HANDLERS, C,
};
