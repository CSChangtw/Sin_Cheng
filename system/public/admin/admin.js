/* 品管系統 網頁後台：查詢、統計、出貨清單匯入、主檔、綁定核准、設定、操作紀錄、推播用量、單車紀錄列印 */
'use strict';
const S = { me: null, token: null, dev: null, cfg: null };
const $ = (s, el = document) => el.querySelector(s);
const main = $('#main');

function h(tag, attrs, ...kids) {
  const el = document.createElementNS(tag.startsWith('svg:') ? 'http://www.w3.org/2000/svg' : 'http://www.w3.org/1999/xhtml', tag.replace('svg:', ''));
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.setAttribute('class', v);
    else if (!tag.startsWith('svg:') && k in el && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat(Infinity)) if (c != null && c !== false) el.append(c.nodeType ? c : String(c));
  return el;
}
const fill = (el, ...k) => el.replaceChildren(...k.flat(Infinity).filter((x) => x != null && x !== false));
const today = () => new Date().toLocaleDateString('en-CA');
const daysAgo = (n) => new Date(Date.now() - n * 86400000).toLocaleDateString('en-CA');
const fmtDT = (d) => d ? new Date(d).toLocaleString('zh-TW', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }) : '';
function toast(m) { const t = $('#toast'); t.textContent = m; t.classList.add('show'); clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove('show'), 3000); }

function headers(json) {
  const hd = {};
  if (S.dev) hd['X-Dev-User'] = S.dev; else if (S.token) hd.Authorization = `Bearer ${S.token}`;
  if (json) hd['Content-Type'] = 'application/json';
  return hd;
}
async function api(method, url, body, form) {
  const res = await fetch(url, { method, headers: headers(body && !form), body: body ? (form ? body : JSON.stringify(body)) : undefined });
  const data = (res.headers.get('content-type') || '').includes('json') ? await res.json() : await res.text();
  if (!res.ok) throw Object.assign(new Error(data.error || `錯誤 ${res.status}`), { code: data.code });
  return data;
}
async function download(url, name) {
  const res = await fetch(url, { headers: headers() });
  if (!res.ok) return toast('下載失敗');
  const a = h('a', { href: URL.createObjectURL(await res.blob()), download: name });
  document.body.append(a); a.click(); a.remove();
}
const qs = (o) => new URLSearchParams(Object.entries(o).filter(([, v]) => v !== '' && v != null)).toString();

// ───────────── 權限與分頁 ─────────────
const TABS = [
  ['query', '查詢', ['qc_manager', 'executive', 'admin']],
  ['stats', '統計', ['qc_manager', 'executive', 'admin']],
  ['import', '出貨清單', ['dispatch', 'qc_manager', 'admin']],
  ['master', '主檔維護', ['qc_manager', 'executive', 'admin']],
  ['bindings', '身分綁定', ['admin']],
  ['settings', '設定', ['qc_manager', 'executive', 'admin']],
  ['audit', '操作紀錄', ['qc_manager', 'executive', 'admin']],
  ['usage', '推播用量', ['qc_manager', 'executive', 'admin']],
];
const can = (roles) => roles.includes(S.me.role) || (roles.includes('admin') && S.me.is_admin);
function go(tab, extra = '') { history.pushState({}, '', `/app/admin?tab=${tab}${extra}`); render(); }
window.addEventListener('popstate', render);

async function render() {
  const q = new URLSearchParams(location.search);
  const allowed = TABS.filter((t) => can(t[2]));
  let tab = q.get('tab') || allowed[0]?.[0];
  if (tab !== 'print' && !allowed.find((t) => t[0] === tab)) tab = allowed[0]?.[0];
  $('#tabs').replaceChildren(...allowed.map(([k, l]) => h('a', { href: '#', class: k === tab ? 'on' : '', onclick: (e) => { e.preventDefault(); go(k); } }, l)));
  if (!tab) { fill(main, h('div', { class: 'card' }, '您的身分沒有網頁後台權限。')); return; }
  fill(main, h('p', { class: 'muted' }, '載入中…'));
  try { await PAGES[tab](q); } catch (e) { fill(main, h('div', { class: 'card' }, '錯誤：' + e.message)); }
}
const PAGES = {};

// ───────────── 查詢與匯出 ─────────────
const QTYPES = { inspection: '出廠檢測', site_report: '現場回報', slump_adjust: '坍度調整', complaint: '客訴' };
const TABLE_KEY = { inspection: 'qc_inspection', site_report: 'site_report', slump_adjust: 'slump_adjust', complaint: 'complaint' };
const COLS = {
  inspection: [['created_at', '時間'], ['ship_no', '出貨單號'], ['truck_no', '車號'], ['trip_no', '車次', 1], ['mix_code', '配比'], ['customer', '客戶'], ['site', '工地'],
    ['slump_design', '設計坍度', 1], ['slump_actual', '實測坍度', 1], ['flow_actual', '坍流度', 1], ['temp_c', '溫度', 1], ['chloride', '氯離子', 1],
    ['result', '判定', 't'], ['inspector', '檢測人員'], ['decided_by', '決定者'], ['decide_channel', '決定方式'], ['late_entry', '補登'],
    ['adjust_note', '調整內容', 'w'], ['photos', '照片', 1]],
  site_report: [['created_at', '時間'], ['ship_no', '出貨單號'], ['truck_no', '車號'], ['customer', '客戶'], ['site', '工地'], ['pour_location', '澆置位置'],
    ['category', '狀況', 't'], ['field_slump', '現場坍度', 1], ['water_requester', '要求加水者'], ['description', '簡述', 'w'], ['reporter', '回報人'], ['late_entry', '補登'], ['photos', '照片', 1]],
  slump_adjust: [['created_at', '申請時間'], ['ship_no', '出貨單號'], ['truck_no', '車號'], ['site', '工地'], ['field_slump', '現場', 1], ['target_slump', '目標', 1], ['reason', '原因'],
    ['status', '狀態', 't'], ['applicant', '申請人'], ['approved_by', '核准者'], ['method', '方式'], ['dose_l', '藥劑 L', 1], ['after_slump', '調整後', 1], ['operator', '執行者']],
  complaint: [['complaint_no', '客訴編號'], ['created_at', '登錄'], ['customer', '客戶'], ['category', '類別'], ['description', '簡述', 'w'], ['ship_nos', '出貨單'],
    ['status', '狀態', 't'], ['handler', '處理人'], ['closed_date', '結案日期'], ['days', '結案天數', 1]],
};
let masters = null;
async function loadMasters() {
  if (masters) return masters;
  const [mix, cust, site, emp] = await Promise.all(['mix_design', 'customer', 'site', 'employee'].map((t) => api('GET', `/api/admin/master/${t}`)));
  return (masters = { mix, cust, site, emp });
}
const opt = (rows, v, t, blank = '全部') => [h('option', { value: '' }, blank), ...rows.map((r) => h('option', { value: r[v] }, typeof t === 'function' ? t(r) : r[t]))];

PAGES.query = async (q) => {
  const M = await loadMasters();
  const type = q.get('type') || 'inspection';
  const f = {
    type: h('select', null, Object.entries(QTYPES).map(([k, l]) => h('option', { value: k, selected: k === type }, l))),
    from: h('input', { type: 'date', value: q.get('from') || daysAgo(7) }), to: h('input', { type: 'date', value: q.get('to') || today() }),
    ship_no: h('input', { placeholder: '出貨單號', size: 12 }), truck_no: h('input', { placeholder: '車號', size: 9 }),
    mix_code: h('select', null, opt(M.mix, 'code', 'code')), customer_code: h('select', null, opt(M.cust, 'code', 'name')),
    site: h('input', { placeholder: '工地或送貨地址', size: 12 }),
    inspector: h('select', null, opt(M.emp.filter((e) => e.role === 'qc'), 'emp_no', 'name')),
    result: h('select', null, ['', '合格', '待決定', '放行', '退回'].map((v) => h('option', { value: v }, v || '全部'))),
    phone: h('select', null, [['', '全部'], ['any', '電話決定或事後補登'], ['pending', '電話決定待主管確認']].map(([v, l]) => h('option', { value: v, selected: v === (q.get('phone') || '') }, l))),
    include_void: h('input', { type: 'checkbox' }),
  };
  const vals = () => ({ from: f.from.value, to: f.to.value, ship_no: f.ship_no.value, truck_no: f.truck_no.value, mix_code: f.mix_code.value,
    customer_code: f.customer_code.value, site: f.site.value, inspector: f.inspector.value, result: f.result.value, phone: f.phone.value, include_void: f.include_void.checked ? 1 : '' });
  const out = h('div', { class: 'tbl-wrap' });
  const count = h('span', { class: 'muted' });
  async function run() {
    const t = f.type.value;
    const rows = await api('GET', `/api/admin/query/${t}?${qs(vals())}`);
    count.textContent = `共 ${rows.length} 筆`;
    const cols = COLS[t];
    out.replaceChildren(h('table', null, h('thead', null, h('tr', null, cols.map(([, l, k]) => h('th', { class: k === 1 ? 'num' : '' }, l)), h('th', null, ''))),
      h('tbody', null, rows.map((r) => h('tr', { class: r.voided ? 'void' : '' }, cols.map(([k, , kind]) => {
        let v = r[k]; if (k === 'created_at' || k === 'executed_at') v = fmtDT(v); if (typeof v === 'boolean') v = v ? '是' : '';
        return h('td', { class: kind === 1 ? 'num' : kind === 'w' ? 'wrap' : '' }, kind === 't' ? h('span', { class: 'tag ' + v }, v) : v ?? '');
      }), h('td', null,
        r.ship_no ? h('button', { onclick: () => go('print', `&ship=${encodeURIComponent(r.ship_no)}${r.truck_no ? `&truck=${encodeURIComponent(r.truck_no)}` : ''}`) }, '紀錄／列印') : null, ' ',
        h('button', { onclick: () => go('audit', `&table=${TABLE_KEY[t]}&id=${r.id}`) }, '歷程'), ' ',
        can(['qc_manager', 'admin']) && !r.voided ? h('button', { class: 'danger', onclick: () => voidRec(TABLE_KEY[t], r.id).then(run) }, '作廢') : null))))));
  }
  f.type.onchange = run;
  fill(main, h('div', { class: 'card' },
    h('div', { class: 'filters' }, ...[['類別', f.type], ['起', f.from], ['迄', f.to], ['出貨單號', f.ship_no], ['車號', f.truck_no], ['配比', f.mix_code],
      ['客戶', f.customer_code], ['工地', f.site], ['品管人員', f.inspector], ['判定', f.result], ['補登', f.phone], ['含作廢', f.include_void]].map(([l, el]) => h('label', null, l, el)),
    h('button', { class: 'pri', onclick: run }, '查詢'),
    h('button', { onclick: () => download(`/api/admin/export/${f.type.value}?${qs(vals())}`, `${QTYPES[f.type.value]}_${f.from.value}_${f.to.value}.xlsx`) }, '匯出 Excel'), count),
    h('p', { class: 'muted' }, '紀錄不可刪除；登錄錯誤請「作廢」並註明原因。附照片的 PDF：按「紀錄／列印」後用瀏覽器列印另存 PDF。'), out));
  run();
};
async function voidRec(table, id) {
  const reason = prompt('作廢原因（必填，會保留在操作紀錄）');
  if (!reason) return;
  try { await api('POST', '/api/admin/void', { table, id, reason }); toast('已作廢'); } catch (e) { toast(e.message); }
}

// ───────────── 單車紀錄（列印成附照片的 PDF） ─────────────
PAGES.print = async (q) => {
  const b = await api('GET', `/api/admin/ship-report/${encodeURIComponent(q.get('ship'))}`);
  const s = b.shipment;
  // 一張出貨單可出多車：從查詢結果進來時先只列該車，可切換成整張出貨單
  const truck = q.get('truck') || '';
  const trucks = [...new Set([...b.inspections, ...b.siteReports, ...b.adjusts].map((r) => r.truck_no).filter(Boolean))].sort();
  if (truck) for (const k of ['inspections', 'siteReports', 'adjusts']) b[k] = b[k].filter((r) => r.truck_no === truck);
  const truckSel = h('select', { onchange: (e) => go('print', `&ship=${encodeURIComponent(s.ship_no)}${e.target.value ? `&truck=${encodeURIComponent(e.target.value)}` : ''}`) },
    [['', '全部車輛'], ...trucks.map((t) => [t, t])].map(([v, l]) => h('option', { value: v, selected: v === truck }, l)));
  const kv = (pairs) => h('table', null, h('tbody', null, pairs.filter(([, v]) => v != null && v !== '' && v !== false).map(([k, v]) => h('tr', null, h('th', { style: 'width:120px' }, k), h('td', { class: 'wrap' }, v)))));
  const photos = (ps) => ps?.length ? h('div', { class: 'photos' }, ps.map((p) => h('img', { src: p.url, alt: p.tag || '照片' }))) : null;
  fill(main, 
    h('div', { class: 'noprint', style: 'margin-bottom:12px' }, h('button', { onclick: () => history.back() }, '‹ 返回'), ' 車號 ', truckSel, ' ', h('button', { class: 'pri', onclick: () => print() }, '列印／另存 PDF')),
    h('div', { class: 'card' }, h('h2', null, `RMC品管紀錄　出貨單 ${s.ship_no}`),
      kv([['出貨日期', s.ship_date], ['訂單單號', s.order_no], ['車號', truck || trucks.join('、') || s.truck_no], ['配比', `${s.mix_code}${s.strength ? `（強度 ${s.strength}）` : ''}`], ['坍度', s.slump_design && `${s.slump_design} cm`], ['骨材', s.agg_size], ['客戶', s.customer_name], ['工地', s.site_name],
        ['送貨地址', s.address !== s.site_name && s.address], ['數量', s.volume_m3 ? `${s.volume_m3} m³` : null]])),
    ...b.inspections.map((i) => h('div', { class: 'card' }, h('h2', null, `出廠檢測 #${i.id}　`, h('span', { class: 'tag ' + i.result }, i.result), i.voided ? `　（已作廢：${i.void_reason}）` : ''),
      kv([['車號', `${i.truck_no}${i.trip_no > 1 ? `（第 ${i.trip_no} 車次）` : ''}`], ['檢測時間', fmtDT(i.created_at)], ['檢測人員', i.inspector_name], ...i.judge_detail.items.map((x) => [x.label, `${x.value} ${x.unit}（標準 ${x.limit}）${x.pass ? '　合格' : '　不合格'}`]),
        ['事後補登', i.late_entry ? `是（實際輸入 ${fmtDT(i.entered_at)}）` : null],
        ['重新檢測自', i.retest_of && `#${i.retest_of}`], ['決定', i.decided_name && `${i.decided_name}　${fmtDT(i.decided_at)}${i.decide_channel === '電話' ? '　電話' : ''}`],
        ['電話決定', i.decide_channel === '電話' ? `原因：${i.phone_reason}　補登：${i.phone_recorded_name || i.phone_recorded_by} ${fmtDT(i.phone_recorded_at)}　${i.phone_confirmed_at ? `主管確認 ${fmtDT(i.phone_confirmed_at)}` : '待主管確認'}` : null],
        ['調整內容', i.adjust_note && `${i.adjust_note}（${i.adjusted_name}）`], ['補車', i.dispatch_note]]), photos(i.photos))),
    ...b.siteReports.map((r) => h('div', { class: 'card' }, h('h2', null, `現場回報 #${r.id}　${r.category}`),
      kv([['車號', r.truck_no], ['時間', fmtDT(r.created_at)], ['回報人', r.reporter_name], ['澆置位置', r.pour_location], ['現場坍度', r.field_slump], ['要求加水者', r.water_requester],
        ['簡述', r.description], ['GPS', r.gps_lat && `${r.gps_lat}, ${r.gps_lng}`], ['補登', r.late_entry ? '是' : null]]), photos(r.photos))),
    ...b.adjusts.map((a) => h('div', { class: 'card' }, h('h2', null, `坍度調整 #${a.id}　${a.status}`),
      kv([['車號', a.truck_no], ['申請', `${a.applicant_name}　${fmtDT(a.created_at)}`], ['現場實測', a.field_slump], ['原因', a.reason], ['目標坍度', a.target_slump], ['來源', a.source],
        ['說明', a.note], ['認可', a.approved_name && `${a.approved_name}　${fmtDT(a.approved_at)}`], ['執行', a.operator_name && `${a.operator_name}　${a.method}　${a.dose_l ?? ''} L　${fmtDT(a.executed_at)}`],
        ['調整後坍度', a.after_slump]]), photos(a.photos))),
    b.complaints.length ? h('div', { class: 'card' }, h('h2', null, '關聯客訴'), kv(b.complaints.map((c) => [c.complaint_no, `${c.category}｜${c.status}｜${c.description}`]))) : null,
    h('p', { class: 'muted' }, `列印時間 ${fmtDT(new Date())}　本紀錄由系統產生，照片連結具時效。`));
};

// ───────────── 統計（單一系列圖表＋表格檢視） ─────────────
const tip = $('#tip');
function showTip(e, strong, sub) { tip.replaceChildren(h('strong', null, strong), sub); tip.style.display = 'block'; tip.style.left = Math.min(e.clientX + 12, innerWidth - 200) + 'px'; tip.style.top = (e.clientY + 12) + 'px'; }
const hideTip = () => { tip.style.display = 'none'; };

/** 折線（時間序列）：2px 線、≥8px 點、十字線＋提示 */
function lineChart(rows, { x, y, fmt = (v) => v, yMin, yMax, ref, label }) {
  const W = 560, H = 220, L = 44, R = 12, T = 12, B = 28;
  const pts = rows.filter((r) => r[y] != null);
  if (!pts.length) return h('p', { class: 'muted' }, '沒有資料');
  const vals = pts.map((r) => r[y]);
  let lo = yMin ?? Math.min(...vals, ref ?? Infinity), hi = yMax ?? Math.max(...vals, ref ?? -Infinity);
  if (lo === hi) { lo -= 1; hi += 1; }
  const sx = (i) => L + (pts.length === 1 ? (W - L - R) / 2 : i * (W - L - R) / (pts.length - 1));
  const sy = (v) => T + (hi - v) / (hi - lo) * (H - T - B);
  const ticks = Array.from({ length: 5 }, (_, i) => lo + (hi - lo) * i / 4);
  const svg = h('svg:svg', { class: 'chart', viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': label });
  ticks.forEach((t) => svg.append(h('svg:line', { class: 'gridline', x1: L, x2: W - R, y1: sy(t), y2: sy(t) }), h('svg:text', { x: L - 6, y: sy(t) + 4, 'text-anchor': 'end' }, fmt(+t.toFixed(2)))));
  if (ref != null) svg.append(h('svg:line', { class: 'ref', x1: L, x2: W - R, y1: sy(ref), y2: sy(ref) }));
  const step = Math.ceil(pts.length / 7);
  pts.forEach((r, i) => { if (i % step === 0 || i === pts.length - 1) svg.append(h('svg:text', { x: sx(i), y: H - 8, 'text-anchor': 'middle' }, String(r[x]).slice(5))); });
  svg.append(h('svg:polyline', { points: pts.map((r, i) => `${sx(i)},${sy(r[y])}`).join(' '), fill: 'none', stroke: 'var(--series-1)', 'stroke-width': 2, 'stroke-linejoin': 'round' }));
  const cross = h('svg:line', { class: 'axis', y1: T, y2: H - B, visibility: 'hidden' });
  const dot = h('svg:circle', { r: 5, fill: 'var(--series-1)', stroke: '#fff', 'stroke-width': 2, visibility: 'hidden' });
  svg.append(cross, dot);
  if (pts.length <= 31) pts.forEach((r, i) => svg.append(h('svg:circle', { cx: sx(i), cy: sy(r[y]), r: 4, fill: 'var(--series-1)', stroke: '#fff', 'stroke-width': 2 })));
  const hit = h('svg:rect', { class: 'hit', x: L, y: T, width: W - L - R, height: H - T - B });
  hit.addEventListener('pointermove', (e) => {
    const box = svg.getBoundingClientRect(); const px = (e.clientX - box.left) * W / box.width;
    const i = Math.max(0, Math.min(pts.length - 1, Math.round((px - L) / ((W - L - R) / Math.max(1, pts.length - 1)))));
    cross.setAttribute('x1', sx(i)); cross.setAttribute('x2', sx(i)); cross.setAttribute('visibility', 'visible');
    dot.setAttribute('cx', sx(i)); dot.setAttribute('cy', sy(pts[i][y])); dot.setAttribute('visibility', 'visible');
    showTip(e, fmt(pts[i][y]), `${pts[i][x]}${pts[i].n != null ? `　${pts[i].n} 筆` : ''}`);
  });
  hit.addEventListener('pointerleave', () => { cross.setAttribute('visibility', 'hidden'); dot.setAttribute('visibility', 'hidden'); hideTip(); });
  svg.append(hit);
  return svg;
}
/** 橫條圖：細條、末端圓角、條間 2px 間隔、數值直接標示在末端 */
function barChart(rows, { label, value, fmt = (v) => v, max, sub, title: aria }) {
  if (!rows.length) return h('p', { class: 'muted' }, '沒有資料');
  const W = 560, bh = 16, gap = 10, L = 110, R = 64;
  const H = rows.length * (bh + gap) + 4;
  const m = max ?? Math.max(...rows.map((r) => r[value]), 1);
  const svg = h('svg:svg', { class: 'chart', viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': aria });
  svg.append(h('svg:line', { class: 'axis', x1: L, x2: L, y1: 0, y2: H }));
  rows.forEach((r, i) => {
    const y = i * (bh + gap) + 2; const w = Math.max(2, (W - L - R) * r[value] / m);
    const name = String(r[label]);
    svg.append(h('svg:text', { x: L - 8, y: y + bh - 4, 'text-anchor': 'end' }, name.length > 9 ? name.slice(0, 9) + '…' : name));
    const bar = h('svg:path', { class: 'bar', fill: 'var(--series-1)', d: `M${L},${y} h${w - 4} a4,4 0 0 1 4,4 v${bh - 8} a4,4 0 0 1 -4,4 h${-(w - 4)} z` });
    svg.append(bar, h('svg:text', { class: 'val', x: L + w + 6, y: y + bh - 4 }, fmt(r[value])));
    const hit = h('svg:rect', { class: 'hit', x: 0, y: y - gap / 2, width: W, height: bh + gap, tabindex: 0 });
    const on = (e) => { bar.classList.add('hover'); showTip(e, fmt(r[value]), `${name}${sub ? '　' + sub(r) : ''}`); };
    hit.addEventListener('pointermove', on); hit.addEventListener('focus', (e) => on({ clientX: e.target.getBoundingClientRect().right - 220, clientY: e.target.getBoundingClientRect().top }));
    hit.addEventListener('pointerleave', () => { bar.classList.remove('hover'); hideTip(); }); hit.addEventListener('blur', () => { bar.classList.remove('hover'); hideTip(); });
    svg.append(hit);
  });
  return svg;
}
function tableView(rows, cols) {
  return h('details', { class: 'tv' }, h('summary', null, '表格檢視'), h('table', null,
    h('thead', null, h('tr', null, cols.map(([, l, n]) => h('th', { class: n ? 'num' : '' }, l)))),
    h('tbody', null, rows.map((r) => h('tr', null, cols.map(([k, , n]) => h('td', { class: n ? 'num' : '' }, r[k] ?? '—')))))));
}
const chartCard = (title, note, chart, tv) => h('div', { class: 'card' }, h('h2', null, title), note ? h('p', { class: 'muted', style: 'margin-top:-6px' }, note) : null, chart, tv);

PAGES.stats = async (q) => {
  const from = h('input', { type: 'date', value: q.get('from') || daysAgo(29) }); const to = h('input', { type: 'date', value: q.get('to') || today() });
  const body = h('div');
  async function run() {
    const s = await api('GET', `/api/admin/stats?from=${from.value}&to=${to.value}`);
    const pct = (v) => `${v}%`;
    const rateSub = (r) => `${r.pass}/${r.n} 車合格`;
    const rateCols = [['key', '項目'], ['n', '檢測數', 1], ['pass', '合格', 1], ['rate', '合格率 %', 1]];
    const closed = s.complaints.reduce((a, c) => a + c.closed, 0);
    fill(body, 
      h('div', { class: 'hero' },
        h('div', null, h('b', null, s.rate != null ? `${s.rate}%` : '—'), h('small', null, '出廠合格率（首次檢測）')),
        h('div', null, h('b', null, s.total), h('small', null, '出廠檢測（車）')),
        h('div', null, h('b', null, s.total - s.pass), h('small', null, '不合格（車）')),
        h('div', null, h('b', null, s.site.filter((x) => x.category !== '正常').reduce((a, x) => a + x.n, 0)), h('small', null, '現場異常（件）')),
        h('div', null, h('b', null, s.complaints.reduce((a, c) => a + c.n, 0)), h('small', null, `客訴（件），已結案 ${closed}`))),
      h('div', { class: 'grid2' },
        chartCard('每日出廠合格率', '首次檢測合格車數 ÷ 檢測車數', lineChart(s.trend, { x: 'date', y: 'rate', fmt: pct, yMin: Math.min(80, ...s.trend.map((t) => t.rate)), yMax: 100, label: '每日出廠合格率' }),
          tableView(s.trend, [['date', '日期'], ['n', '檢測數', 1], ['rate', '合格率 %', 1], ['slumpDev', '平均坍度偏差 cm', 1], ['temp', '平均溫度 °C', 1]])),
        chartCard('坍度偏差趨勢', '每日平均（實測 − 設計），cm；虛線為 0', lineChart(s.trend, { x: 'date', y: 'slumpDev', fmt: (v) => `${v > 0 ? '+' : ''}${v} cm`, ref: 0, label: '坍度偏差趨勢' }), null),
        chartCard('依配比的合格率', null, barChart(s.byMix, { label: 'key', value: 'rate', fmt: pct, max: 100, sub: rateSub, title: '依配比的合格率' }), tableView(s.byMix, rateCols)),
        chartCard('依班別的合格率', null, barChart(s.byShift, { label: 'key', value: 'rate', fmt: pct, max: 100, sub: rateSub, title: '依班別的合格率' }), tableView(s.byShift, rateCols)),
        chartCard('依品管人員的合格率', null, barChart(s.byInspector, { label: 'key', value: 'rate', fmt: pct, max: 100, sub: rateSub, title: '依品管人員的合格率' }), tableView(s.byInspector, rateCols)),
        chartCard('出車時段的平均溫度', '依檢測時間（時）；溫度與季節、時段的關係', barChart(s.tempByHour.map((r) => ({ ...r, key: `${String(r.hour).padStart(2, '0')}:00` })), { label: 'key', value: 'temp', fmt: (v) => `${v}°C`, sub: (r) => `${r.n} 車，不合格 ${r.fail}`, title: '出車時段的平均溫度' }),
          tableView(s.tempByHour, [['hour', '時'], ['n', '車數', 1], ['temp', '平均溫度', 1], ['fail', '不合格', 1]])),
        chartCard('客訴類別', null, barChart(s.complaints, { label: 'category', value: 'n', fmt: (v) => `${v} 件`, sub: (r) => `結案 ${r.closed}，平均 ${r.avg_days ?? '—'} 天`, title: '客訴類別' }),
          tableView(s.complaints, [['category', '類別'], ['n', '件數', 1], ['closed', '結案', 1], ['avg_days', '平均結案天數', 1]])),
        chartCard('現場回報類別', null, barChart(s.site, { label: 'category', value: 'n', fmt: (v) => `${v} 件`, title: '現場回報類別' }), tableView(s.site, [['category', '類別'], ['n', '件數', 1]]))));
  }
  fill(main, h('div', { class: 'card filters' }, h('label', null, '起', from), h('label', null, '迄', to),
    ...[['近 7 日', 6], ['近 30 日', 29], ['近 90 日', 89]].map(([l, n]) => h('button', { onclick: () => { from.value = daysAgo(n); to.value = today(); run(); } }, l)),
    h('button', { class: 'pri', onclick: run }, '更新')), body);
  run();
};

// ───────────── 出貨清單匯入 ─────────────
PAGES.import = async () => {
  const file = h('input', { type: 'file', accept: '.xlsx' });
  const result = h('div');
  const one = {}; const M = can(['qc_manager', 'executive', 'admin']) ? await loadMasters() : null;
  const fields = [['ship_no', '單號'], ['ship_date', '日期', 'date'], ['customer_code', '客戶代號'], ['customer_name', '客戶簡稱（新客戶必填）'], ['order_no', '訂單單號'], ['mix_code', '配比代號'], ['strength', '強度代號'], ['address', '送貨地址'], ['slump_design', '坍度', 'number'], ['agg_size', '骨材'], ['volume_m3', '數量', 'number']];
  for (const [k, , t] of fields) one[k] = h('input', { type: t || 'text', value: k === 'ship_date' ? today() : '' });
  fill(main, 
    h('div', { class: 'card' }, h('h2', null, '匯入每日出貨清單（Excel）'),
      h('p', { class: 'muted' }, '直接匯入 ERP 匯出的出貨清單，欄位：單號、日期、客戶代號、客戶簡稱、訂單單號、配比代號、強度代號、送貨地址、坍度、骨材、數量。單號重複時會更新該筆資料。新客戶會自動建立；配比須先建在主檔。車號在檢測和現場回報時選擇。'),
      h('div', { class: 'filters' }, file, h('button', { class: 'pri', onclick: async (e) => {
        if (!file.files[0]) return toast('請選擇檔案');
        e.target.disabled = true;
        const fd = new FormData(); fd.append('file', file.files[0]);
        try {
          const r = await api('POST', '/api/admin/shipments/import', fd, true);
          fill(result, h('p', null, `匯入成功 ${r.ok} 筆，失敗 ${r.errors.length} 筆。`),
            r.customers.length ? h('p', null, `新增客戶 ${r.customers.length} 家：${r.customers.map((c) => `${c.code} ${c.name}`).join('、')}。請到主檔維護補上負責業務。`) : null,
            r.errors.length ? h('table', null, h('tbody', null, r.errors.map((x) => h('tr', null, h('td', null, `第 ${x.row} 列`), h('td', null, x.ship_no || ''), h('td', { class: 'wrap' }, x.error))))) : null);
        } catch (err) { toast(err.message); }
        e.target.disabled = false;
      } }, '匯入'), h('button', { onclick: () => download('/api/admin/shipments/template.xlsx', '出貨清單範本.xlsx') }, '下載範本')), result),
    h('div', { class: 'card' }, h('h2', null, '逐筆建立'),
      h('div', { class: 'form-grid' }, fields.map(([k, l]) => h('label', null, l, one[k])),
        h('button', { class: 'pri', onclick: async () => {
          try { const body = Object.fromEntries(Object.entries(one).map(([k, el]) => [k, el.value.trim()])); const s = await api('POST', '/api/admin/shipments', body); toast(`已建立 ${s.ship_no}`); one.ship_no.value = ''; } catch (e) { toast(e.message); }
        } }, '建立')),
      M ? h('p', { class: 'muted' }, `主檔代號：配比 ${M.mix.map((m) => m.code).join('、')}；客戶 ${M.cust.map((c) => `${c.code} ${c.name}`).join('、')}`) : null));
};

// ───────────── 主檔維護 ─────────────
const ROLE_OPTS = [['qc', '品管人員'], ['driver', '司機、現場人員'], ['mixer', '拌合人員'], ['dispatch', '調度'], ['sales', '業務、客服'], ['qc_manager', '品管主管'], ['executive', '高層主管']];
const MDEF = {
  employee: ['員工', [['emp_no', '員工編號', 'pk'], ['name', '姓名'], ['role', '身分', ROLE_OPTS], ['is_admin', '系統管理者', 'bool'], ['phone', '電話'], ['active', '在職', 'bool']]],
  customer: ['客戶', [['code', '客戶代號', 'pk'], ['name', '名稱'], ['sales_emp_no', '負責業務員編'], ['active', '使用中', 'bool']]],
  site: ['工地', [['code', '工地代號', 'pk'], ['name', '名稱'], ['customer_code', '客戶代號'], ['address', '地址'], ['temp_max', '溫度上限（依契約，可空白）', 'num'], ['active', '使用中', 'bool']]],
  truck: ['車輛', [['truck_no', '車號', 'pk'], ['driver_emp_no', '司機員編'], ['active', '使用中', 'bool']]],
  mix_design: ['配比', [['code', '配比編號', 'pk'], ['strength', '強度 kgf/cm²', 'num'], ['slump_design', '設計坍度 cm', 'num'], ['is_scc', '自充填 SCC', 'bool'], ['flow_design', '設計坍流度 mm', 'num'], ['is_rc', '鋼筋混凝土', 'bool'], ['note', '備註'], ['active', '使用中', 'bool']]],
};
PAGES.master = async (q) => {
  const type = q.get('m') || 'employee';
  const [title, cols] = MDEF[type];
  const rows = await api('GET', `/api/admin/master/${type}`);
  const editable = S.me.is_admin;
  const form = {}; const editor = h('div', { class: 'form-grid' });
  for (const [k, l, t] of cols) {
    form[k] = Array.isArray(t) ? h('select', null, t.map(([v, x]) => h('option', { value: v }, x))) : t === 'bool' ? h('input', { type: 'checkbox', checked: k === 'active' || k === 'is_rc' }) : h('input', { type: t === 'num' ? 'number' : 'text', step: 'any' });
    editor.append(h('label', null, l, form[k]));
  }
  const fillForm = (r) => { for (const [k, , t] of cols) { if (t === 'bool') form[k].checked = !!r[k]; else form[k].value = r[k] ?? ''; } window.scrollTo(0, 0); };
  editor.append(h('button', { class: 'pri', onclick: async () => {
    const body = {}; for (const [k, , t] of cols) body[k] = t === 'bool' ? form[k].checked : form[k].value.trim();
    try { await api('PUT', `/api/admin/master/${type}`, body); toast('已儲存'); masters = null; render(); } catch (e) { toast(e.message); }
  } }, '儲存（新增或更新）'));
  fill(main, 
    h('div', { class: 'card filters' }, Object.entries(MDEF).map(([k, [l]]) => h('button', { class: k === type ? 'pri' : '', onclick: () => go('master', `&m=${k}`) }, l))),
    editable ? h('div', { class: 'card' }, h('h2', null, `${title}：新增／修改`), h('p', { class: 'muted' }, '主檔不刪除，不再使用時取消「使用中／在職」。員工離職取消「在職」會同時解除 LINE 綁定。'), editor) : h('p', { class: 'muted' }, '僅系統管理者可修改主檔。'),
    h('div', { class: 'card tbl-wrap' }, h('table', null, h('thead', null, h('tr', null, cols.map(([, l]) => h('th', null, l)), h('th'))),
      h('tbody', null, rows.map((r) => h('tr', null, cols.map(([k, , t]) => h('td', null, t === 'bool' ? (r[k] ? '✔' : '') : Array.isArray(t) ? (t.find(([v]) => v === r[k]) || [, r[k]])[1] : r[k] ?? '')),
        h('td', null, editable ? h('button', { onclick: () => fillForm(r) }, '編輯') : null)))))));
};

// ───────────── 身分綁定 ─────────────
PAGES.bindings = async () => {
  const rows = await api('GET', '/api/admin/bindings');
  const roleName = Object.fromEntries(ROLE_OPTS);
  const act = async (uid, a) => { try { await api('POST', `/api/admin/bindings/${encodeURIComponent(uid)}/${a}`); toast('已更新'); render(); } catch (e) { toast(e.message); } };
  const label = { pending: '待核准', active: '已綁定', rejected: '已拒絕', revoked: '已解除' };
  fill(main, h('div', { class: 'card' }, h('h2', null, 'LINE 身分綁定'),
    h('p', { class: 'muted' }, '員工加入官方帳號後輸入員工編號，於此核准。請核對 LINE 名稱與本人相符。離職當天請「解除」。'),
    h('div', { class: 'tbl-wrap' }, h('table', null, h('thead', null, h('tr', null, ['狀態', '員工編號', '姓名', '身分', 'LINE 名稱', '申請時間', ''].map((x) => h('th', null, x)))),
      h('tbody', null, rows.map((r) => h('tr', null, h('td', null, h('span', { class: 'tag ' + r.status }, label[r.status])), h('td', null, r.emp_no), h('td', null, r.name),
        h('td', null, roleName[r.role] || ''), h('td', null, r.display_name || ''), h('td', null, fmtDT(r.requested_at)),
        h('td', null, r.status === 'pending' ? [h('button', { class: 'pri', onclick: () => act(r.line_user_id, 'approve') }, '核准'), ' ', h('button', { onclick: () => act(r.line_user_id, 'reject') }, '拒絕')]
          : r.status === 'active' ? h('button', { class: 'danger', onclick: () => confirm(`解除 ${r.name} 的綁定？`) && act(r.line_user_id, 'revoke') }, '解除') : null))))))));
};

// ───────────── 設定 ─────────────
PAGES.settings = async () => {
  const s = await api('GET', '/api/admin/settings');
  const editMgr = can(['qc_manager', 'admin']);
  const save = async (key, value) => { try { await api('PUT', `/api/admin/settings/${key}`, { value }); toast('已儲存，並留下修改紀錄'); render(); } catch (e) { toast(e.message); } };
  const st = s.standards;
  const tiers = st.slumpTiers.map((t) => ({ upTo: h('input', { type: 'number', step: 'any', value: t.upTo ?? '', placeholder: '以上', style: 'width:80px' }), tol: h('input', { type: 'number', step: 'any', value: t.tol, style: 'width:80px' }) }));
  const flowTol = h('input', { type: 'number', value: st.flowTol }); const tempMax = h('input', { type: 'number', step: 'any', value: st.tempMax });
  const clRC = h('input', { type: 'number', step: '0.001', value: st.chlorideMaxRC }); const clPlain = h('input', { type: 'number', step: '0.001', value: st.chlorideMaxPlain });
  const deputies = h('input', { value: (s.deputies || []).join(', '), placeholder: '員工編號，以逗號分隔' });
  const dose = h('input', { type: 'number', step: 'any', value: s.doseLimitL }); const overdue = h('input', { type: 'number', value: s.complaintOverdueDays });
  const majorFail = h('input', { type: 'number', value: s.majorFailCount }); const dailyPush = h('input', { type: 'checkbox', checked: !!s.dailySummaryPush });
  const field = (l, el, hint) => h('label', null, l, el, hint ? h('small', { class: 'muted' }, hint) : null);
  const btn = (fn) => editMgr ? h('button', { class: 'pri', onclick: fn }, '儲存') : null;
  fill(main, 
    h('div', { class: 'card' }, h('h2', null, '出廠檢測判定標準'),
      h('p', { class: 'muted' }, '坍度允差參考 CNS 3090 分級；坍流度允差為暫定值。正式上線前須由品管主管依本公司採用的規範版本與工程契約逐項確認。變更會留下紀錄。'),
      h('table', { style: 'width:auto' }, h('thead', null, h('tr', null, h('th', null, '設計坍度 ≤ (cm)'), h('th', null, '允差 ± (cm)'))),
        h('tbody', null, tiers.map((t) => h('tr', null, h('td', null, t.upTo), h('td', null, t.tol))))),
      h('div', { class: 'form-grid', style: 'margin-top:10px' }, field('坍流度允差 ± mm', flowTol), field('溫度上限 °C', tempMax, '工地主檔可依契約另訂'),
        field('氯離子上限（鋼筋）kg/m³', clRC), field('氯離子上限（無筋）kg/m³', clPlain),
        btn(() => save('standards', { slumpTiers: tiers.map((t) => ({ upTo: t.upTo.value === '' ? null : +t.upTo.value, tol: +t.tol.value })), flowTol: +flowTol.value, tempMax: +tempMax.value, chlorideMaxRC: +clRC.value, chlorideMaxPlain: +clPlain.value })))),
    h('div', { class: 'card' }, h('h2', null, '坍度調整與客訴'),
      h('div', { class: 'form-grid' },
        field('品管主管代理人（廠長核定）', deputies), btn(() => save('deputies', deputies.value.split(/[,，\s]+/).filter(Boolean))),
        field('現場強塑劑上限 L/車', dose), btn(() => save('doseLimitL', +dose.value)),
        field('客訴逾期天數', overdue), btn(() => save('complaintOverdueDays', +overdue.value)),
        field('當日不合格達幾車通知高層', majorFail), btn(() => save('majorFailCount', +majorFail.value)),
        field('17:00 推播每日彙總（取消則改點選單查詢）', dailyPush), btn(() => save('dailySummaryPush', dailyPush.checked)))),
    h('div', { class: 'card' }, h('h2', null, '「品管異常通知」群組'),
      h('p', null, s.alertGroupId ? `已設定（群組 ID ${s.alertGroupId.slice(0, 8)}…，估計 ${s.alertGroupSize} 人）` : h('b', { style: 'color:var(--bad)' }, '尚未設定')),
      h('p', { class: 'muted' }, '把官方帳號邀請進 LINE 群組（成員：品管主管、調度、業務），由品管主管在群組輸入「設定為品管異常通知群組」即可。')));
};

// ───────────── 操作紀錄 ─────────────
PAGES.audit = async (q) => {
  const table = h('input', { value: q.get('table') || '', placeholder: '資料表' }); const id = h('input', { value: q.get('id') || '', placeholder: '紀錄 ID', size: 8 });
  const out = h('div', { class: 'tbl-wrap' });
  const run = async () => {
    const rows = await api('GET', `/api/admin/audit?${qs({ table: table.value, id: id.value })}`);
    out.replaceChildren(h('table', null, h('thead', null, h('tr', null, ['時間', '資料表', 'ID', '動作', '操作者', '修改前', '修改後'].map((x) => h('th', null, x)))),
      h('tbody', null, rows.map((r) => h('tr', null, h('td', null, fmtDT(r.created_at)), h('td', null, r.table_name), h('td', null, r.record_id), h('td', null, r.action),
        h('td', null, r.actor_name || r.actor), h('td', { class: 'wrap' }, r.before_data ? JSON.stringify(r.before_data).slice(0, 300) : ''), h('td', { class: 'wrap' }, r.after_data ? JSON.stringify(r.after_data).slice(0, 300) : ''))))));
  };
  fill(main, h('div', { class: 'card' }, h('h2', null, '操作紀錄（修改歷程）'), h('div', { class: 'filters' }, table, id, h('button', { class: 'pri', onclick: run }, '查詢')), out));
  run();
};

// ───────────── 推播用量 ─────────────
PAGES.usage = async (q) => {
  const month = h('input', { type: 'month', value: q.get('month') || today().slice(0, 7) });
  const out = h('div');
  const run = async () => {
    const u = await api('GET', `/api/admin/push-usage?month=${month.value}`);
    const plan = u.total <= 200 ? '輕用量（200 則）' : u.total <= 3000 ? '中用量（3,000 則）' : u.total <= 6000 ? '高用量（6,000 則）' : '高用量＋加購';
    const NAMES = { inspection_fail: '出廠不合格通知', inspection_result: '放行／退回結果', mixer_adjust: '退回調整通知', mixer_adjusted: '調整完成通知', resupply: '補車通知',
      site_report: '現場異常通知', adjust_request: '坍度調整申請', adjust_decided: '調整認可結果', adjust_exec_request: '調整執行通知', adjust_executed: '調整執行結果',
      complaint_new: '新客訴', complaint_assign: '客訴指派', complaint_review: '客訴待覆核', complaint_closed: '客訴結案', complaint_return: '客訴退回', complaint_overdue: '客訴逾期',
      phone_decision: '電話決定補登', phone_confirm_request: '電話決定待確認',
      daily_summary: '每日彙總', weekly_report: '每週報告', major_alert: '重大異常', bind_request: '綁定申請', bind_approved: '綁定完成' };
    const rows = u.byEvent.map((e) => ({ ...e, name: NAMES[e.event] || e.event }));
    out.replaceChildren(h('div', { class: 'hero' }, h('div', null, h('b', null, u.total.toLocaleString()), h('small', null, `本月推播則數（估）→ 適用 ${plan}`))),
      chartCard('依事件', '群組推播依群組人數計算；表單送出確認用回覆訊息，不計費', barChart(rows, { label: 'name', value: 'n', fmt: (v) => `${v} 則`, title: '推播則數依事件' }), tableView(rows, [['name', '事件'], ['n', '則數', 1]])));
  };
  fill(main, h('div', { class: 'card filters' }, h('label', null, '月份', month), h('button', { class: 'pri', onclick: run }, '查詢'),
    h('span', { class: 'muted' }, '實際計費以 LINE 官方帳號管理後台為準')), out);
  run();
};

// LIFF 會沿用快取的 ID Token；過期（或伺服器判定過期）時登出重新登入一次，避免卡在「登入已失效」
function liffRelogin() {
  // LINE App 內（LIFF 瀏覽器）不能呼叫 liff.login()，只能請使用者關閉重開
  if (liff.isInClient() || sessionStorage.getItem('liffRelogin')) return false;
  sessionStorage.setItem('liffRelogin', '1');
  try { liff.logout(); } catch (e) { /* 略過 */ }
  liff.login({ redirectUri: location.href });
  return true;
}
function liffToken() {
  const t = liff.getDecodedIDToken();
  if (!t || t.exp * 1000 < Date.now() + 60000) { if (liffRelogin()) return null; }
  return liff.getIDToken();
}

// ───────────── 啟動 ─────────────
(async function boot() {
  try {
    S.cfg = await api('GET', '/api/config');
    const devParam = new URLSearchParams(location.search).get('dev');
    if (S.cfg.devMode && (!S.cfg.liffId || devParam || localStorage.getItem('devUser'))) {
      S.dev = devParam || localStorage.getItem('devUser') || 'M001';
    } else {
      await liff.init({ liffId: S.cfg.liffId });
      if (!liff.isLoggedIn()) return liff.login({ redirectUri: location.href });
      S.token = liffToken();
      if (!S.token) return;
    }
    S.me = await api('GET', '/api/me');
    sessionStorage.removeItem('liffRelogin');
    if (!S.me.bound) { fill(main, h('div', { class: 'card' }, '尚未完成 LINE 身分綁定，無法使用後台。')); return; }
    $('#who').textContent = `${S.me.name}・${S.me.roleName}${S.me.is_admin ? '・管理者' : ''}${S.dev ? '（開發模式）' : ''}`;
    render();
  } catch (e) {
    if (/^token_(expired|invalid)$/.test(e.code) && !S.dev && liffRelogin()) return;
    fill(main, h('div', { class: 'card' }, '無法載入：' + e.message));
  }
})();
