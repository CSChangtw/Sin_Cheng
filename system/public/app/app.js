/* RMC品管系統 LIFF 表單（單頁程式）
 * 頁面由網址路徑決定：https://liff.line.me/{LIFF_ID}/inspection → /app/inspection */
'use strict';

const S = { cfg: null, me: null, masters: null, token: null, dev: null };
const $ = (sel, el = document) => el.querySelector(sel);
const view = $('#view');

// ───────────── 小工具 ─────────────
function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'html') el.innerHTML = v;
    else if (k in el && k !== 'list') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat(Infinity)) if (c != null && c !== false) el.append(c.nodeType ? c : String(c));
  return el;
}
const clean = (k) => k.flat(Infinity).filter((x) => x != null && x !== false);
const fill = (el, ...k) => el.replaceChildren(...clean(k));
const add = (el, ...k) => el.append(...clean(k));
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fmtT = (d) => d ? new Date(d).toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit', hour12: false }) : '';
const fmtDT = (d) => d ? new Date(d).toLocaleString('zh-TW', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }) : '';
function toast(msg, ms = 2600) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove('show'), ms);
}
function setTitle(t, back = true) {
  $('#title').textContent = t; document.title = `${t}｜RMC品管`;
  $('#back').hidden = !back;
}
$('#back').onclick = () => (history.length > 1 ? history.back() : nav(''));

class NetError extends Error {}
async function api(method, url, body, { form = false } = {}) {
  const headers = {};
  if (S.dev) headers['X-Dev-User'] = S.dev;
  else if (S.token) headers.Authorization = `Bearer ${S.token}`;
  if (body && !form) headers['Content-Type'] = 'application/json';
  let res;
  try {
    res = await fetch(url, { method, headers, body: body ? (form ? body : JSON.stringify(body)) : undefined });
  } catch (e) { throw new NetError('網路連線中斷'); }
  const data = (res.headers.get('content-type') || '').includes('json') ? await res.json() : await res.text();
  if (!res.ok) throw Object.assign(new Error(data.error || `錯誤 ${res.status}`), { status: res.status, code: data.code });
  return data;
}
const GET = (u) => api('GET', u);
const POST = (u, b) => api('POST', u, b);

function nav(path, replace) {
  const url = '/app/' + path.replace(/^\//, '');
  history[replace ? 'replaceState' : 'pushState']({}, '', url);
  render();
}
window.addEventListener('popstate', render);
document.addEventListener('click', (e) => {
  const a = e.target.closest('a[data-nav]');
  if (a) { e.preventDefault(); nav(a.dataset.nav); }
});
const link = (path, ...kids) => h('a', { href: '/app/' + path, 'data-nav': path }, ...kids);

// 表單送出後，以使用者身分送出一則文字，系統用不計費的「回覆訊息」回應判定結果
async function confirmToChat(text) {
  try {
    if (window.liff && liff.isInClient() && liff.getContext()?.type === 'utou') {
      await liff.sendMessages([{ type: 'text', text }]);
    }
  } catch (e) { console.warn('sendMessages', e); }
}
function closeOrHome() {
  if (window.liff && liff.isInClient && liff.isInClient()) liff.closeWindow(); else nav('');
}

// ───────────── 欄位元件 ─────────────
function field(label, input, { req, hint } = {}) {
  return h('label', { class: 'f' }, h('span', null, label, req ? h('b', null, '*') : null), input,
    hint ? h('div', { class: 'hint' }, hint) : null);
}
function select(name, options, value, attrs = {}) {
  return h('select', { name, ...attrs },
    options.map((o) => {
      const [v, t] = Array.isArray(o) ? o : [o, o];
      return h('option', { value: v, selected: String(v) === String(value ?? '') }, t);
    }));
}
function chips(name, options, value, onChange) {
  const wrap = h('div', { class: 'chips', 'data-name': name });
  wrap.value = value || '';
  for (const o of options) {
    const b = h('button', { type: 'button', class: 'chip' + (o === value ? ' on' : '') }, o);
    b.onclick = () => {
      wrap.value = o;
      wrap.querySelectorAll('.chip').forEach((c) => c.classList.toggle('on', c === b));
      onChange && onChange(o);
    };
    wrap.append(b);
  }
  return wrap;
}
const num = (name, attrs = {}) => h('input', { name, type: 'number', inputMode: 'decimal', step: 'any', ...attrs });

// 照片：壓縮（長邊 1600px、JPEG）、加上時間（與地點）浮水印，立即上傳；離線時暫存
function photoField(recordType, { tag, watermark = true, gps } = {}) {
  const items = [];
  const wrap = h('div', { class: 'photos' });
  const input = h('input', { type: 'file', accept: 'image/*', capture: 'environment', multiple: true });
  const add = h('label', { class: 'ph-add' }, input, h('div', null, '＋', h('br'), '拍照'));
  wrap.append(add);
  input.onchange = async () => {
    for (const file of input.files) {
      const blob = await compress(file, watermark ? stamp(gps && gps()) : null);
      const it = { blob, id: null, url: URL.createObjectURL(blob) };
      items.push(it);
      wrap.insertBefore(h('img', { src: it.url, alt: '照片' }), add);
      upload(it).catch(() => toast('照片暫存於手機，恢復連線後送出'));
    }
    input.value = '';
  };
  async function upload(it) {
    const fd = new FormData();
    fd.append('photo', it.blob, 'p.jpg'); fd.append('record_type', recordType);
    if (tag) fd.append('tag', tag);
    it.id = (await api('POST', '/api/photos', fd, { form: true })).id;
  }
  return {
    el: wrap, count: () => items.length, input,
    async ids() { for (const it of items) if (!it.id) await upload(it); return items.map((i) => i.id); },
    async pending() { return Promise.all(items.map(async (i) => ({ id: i.id, dataUrl: i.id ? null : await toDataUrl(i.blob) }))); },
  };
}
function stamp(pos) {
  const t = new Date().toLocaleString('zh-TW', { hour12: false });
  return pos ? [t, `GPS ${pos.lat.toFixed(5)}, ${pos.lng.toFixed(5)}`] : [t];
}
function compress(file, lines) {
  return new Promise((ok, fail) => {
    const img = new Image();
    img.onload = () => {
      const k = Math.min(1, 1600 / Math.max(img.width, img.height));
      const c = h('canvas', { width: Math.round(img.width * k), height: Math.round(img.height * k) });
      const g = c.getContext('2d');
      g.drawImage(img, 0, 0, c.width, c.height);
      if (lines) {
        const fs = Math.max(16, Math.round(c.width / 40));
        g.font = `bold ${fs}px sans-serif`; g.textAlign = 'right';
        lines.forEach((l, i) => {
          const y = c.height - fs * 0.6 - (lines.length - 1 - i) * fs * 1.25;
          g.lineWidth = fs / 5; g.strokeStyle = '#000a'; g.strokeText(l, c.width - fs / 2, y);
          g.fillStyle = '#fff'; g.fillText(l, c.width - fs / 2, y);
        });
      }
      c.toBlob((b) => (b ? ok(b) : fail(new Error('照片處理失敗'))), 'image/jpeg', 0.8);
      URL.revokeObjectURL(img.src);
    };
    img.onerror = () => fail(new Error('無法讀取照片'));
    img.src = URL.createObjectURL(file);
  });
}
const toDataUrl = (blob) => new Promise((ok) => { const r = new FileReader(); r.onload = () => ok(r.result); r.readAsDataURL(blob); });

// ───────────── 離線暫存與補送（工地、地下室訊號不佳） ─────────────
const QKEY = 'qc-offline-queue';
const queue = () => JSON.parse(localStorage.getItem(QKEY) || '[]');
function enqueue(entry) {
  const q = queue(); q.push(entry);
  try { localStorage.setItem(QKEY, JSON.stringify(q)); } catch { throw new Error('手機暫存空間不足，請減少照片後重試'); }
}
async function flushQueue() {
  const q = queue(); if (!q.length) return;
  const left = [];
  for (const e of q) {
    try {
      const ids = [];
      for (const p of e.photos) {
        if (p.id) { ids.push(p.id); continue; }
        const fd = new FormData();
        fd.append('photo', await (await fetch(p.dataUrl)).blob(), 'p.jpg');
        fd.append('record_type', e.recordType);
        const r = await api('POST', '/api/photos', fd, { form: true });
        p.id = r.id; ids.push(r.id);
      }
      const rec = await POST(e.url, { ...e.body, photo_ids: ids, occurred_at: e.body.occurred_at || e.createdAt });
      toast(`已補送：${e.label}`);
      await confirmToChat(`${e.confirm}（#${rec.id}）`);
    } catch (err) {
      if (err instanceof NetError) left.push(e);
      else toast(`補送失敗：${e.label}（${err.message}）`, 5000);
    }
  }
  localStorage.setItem(QKEY, JSON.stringify(left));
}
window.addEventListener('online', flushQueue);

/** 送出表單；網路中斷時暫存並於恢復連線後補送 */
async function submit(btn, { url, body, photos, recordType, label, confirm }) {
  btn.disabled = true;
  const createdAt = new Date().toISOString();
  try {
    const photo_ids = photos ? await photos.ids() : [];
    const rec = await POST(url, { ...body, photo_ids });
    await confirmToChat(`${confirm}（#${rec.id}）`);
    return rec;
  } catch (e) {
    if (e instanceof NetError && photos) {
      enqueue({ url, body, photos: await photos.pending(), recordType, label, confirm, createdAt });
      fill(view, h('div', { class: 'banner warn' }, '目前沒有網路，內容已暫存在手機。恢復連線後重新開啟本表單即會自動補送，系統會記錄為補登。'),
        h('button', { class: 'btn sec', onclick: closeOrHome }, '關閉'));
      return null;
    }
    toast(e.message, 4000);
    btn.disabled = false;
    return null;
  }
}
const formVal = (form) => Object.fromEntries([...new FormData(form)].map(([k, v]) => [k, typeof v === 'string' ? v.trim() : v]));

// ───────────── 主管電話決定（事後補登） ─────────────
const localDT = (d = new Date()) => { const x = new Date(d); x.setMinutes(x.getMinutes() - x.getTimezoneOffset()); return x.toISOString().slice(0, 16); };
const dtInput = (value) => h('input', { type: 'datetime-local', value: value || localDT(), max: localDT() });
function phoneBlock() {
  const mgrs = S.masters.employees.filter((e) => e.role === 'qc_manager');
  const mgr = select('decided_by', [['', '請選擇主管'], ...mgrs.map((e) => [e.emp_no, e.name])], S.me.role === 'qc_manager' ? S.me.emp_no : '');
  const value = chips('', ['放行', '退回'], '');
  const at = dtInput();
  const reason = select('reason', [['', '請選擇'], ...S.masters.phoneReasons], '');
  const note = h('input', { placeholder: '說明（原因選「其他」時必填）' });
  const el = h('div', null,
    field('做決定的品管主管', mgr, { req: true }), field('主管決定', value, { req: true }),
    field('主管決定時間', at, { req: true, hint: '填電話中主管做決定的時間，不是現在補登的時間' }),
    field('改用電話的原因', reason, { req: true }), field('說明', note));
  return {
    el,
    val: () => ({ decided_by: mgr.value, value: value.value, decided_at: at.value ? new Date(at.value).toISOString() : '', reason: reason.value, note: note.value.trim() }),
    check() {
      const v = this.val();
      if (!v.decided_by) return '請選擇做決定的品管主管';
      if (!v.value) return '請選擇主管決定（放行或退回）';
      if (!v.decided_at) return '請填寫主管決定時間';
      if (!v.reason) return '請選擇改用電話的原因';
      if (v.reason === '其他' && !v.note) return '原因選「其他」時請填寫說明';
      return null;
    },
  };
}
const phoneSelfNote = () => S.me.role === 'qc_manager' ? '您是做決定的主管本人，補登後即完成確認。' : '送出後會請該主管在 LINE 確認；確認前紀錄顯示「待主管確認」。';

// ───────────── 出貨單選擇 ─────────────
async function shipPicker(value, onPick) {
  const ships = await GET('/api/shipments');
  const sel = select('ship_no', [['', ships.length ? '請選擇出貨單' : '今日尚無出貨單'],
    ...ships.map((s) => [s.ship_no, `${s.ship_no}｜${s.customer_name || ''}｜${s.site_name || ''}`])], value, { required: true });
  if (value && !ships.find((s) => s.ship_no === value)) sel.append(h('option', { value, selected: true }, value));
  const pick = async () => {
    const no = sel.value; if (!no) return onPick(null);
    onPick(ships.find((s) => s.ship_no === no) || (await GET(`/api/shipments/${encodeURIComponent(no)}`)).shipment);
  };
  sel.onchange = pick;
  const wrap = h('div', null, sel);
  if (window.liff && liff.isInClient && liff.isInClient() && liff.scanCodeV2) {
    wrap.append(h('button', { type: 'button', class: 'btn sec', onclick: async () => {
      try {
        const r = await liff.scanCodeV2();
        if (r.value) {
          if (![...sel.options].some((o) => o.value === r.value)) sel.append(h('option', { value: r.value }, r.value));
          sel.value = r.value; pick();
        }
      } catch (e) { toast('無法掃描：' + e.message); }
    } }, '📷 掃描送貨單條碼'));
  }
  if (value) setTimeout(pick);
  return wrap;
}
function shipInfo(s) {
  if (!s) return h('div');
  return h('dl', { class: 'kv' }, h('dt', null, '配比'), h('dd', { style: 'word-break:keep-all' }, mixText(s)),
    h('dt', null, '客戶'), h('dd', null, s.customer_name || '—'), h('dt', null, '工地'), h('dd', null, s.site_name || '—'));
}
const mixText = (s) => [s.mix_code, s.strength && `強度\u00a0${s.strength}`, s.is_scc ? `坍流度\u00a0${s.flow_design}` : s.slump_design != null && `坍度\u00a0${s.slump_design}`, s.agg_size && `骨材\u00a0${s.agg_size}`].filter(Boolean).join('　');
const truckText = (r) => `${r.truck_no || '—'}${r.trip_no > 1 ? `（第 ${r.trip_no} 車次）` : ''}`;
/** 車號下拉：一張出貨單可出多車，由填表人選擇；司機只列自己的車，只有一台時自動帶入 */
function truckSelect(value) {
  const all = S.masters.trucks; const mine = all.filter((t) => t.mine);
  const list = (S.me.role === 'driver' ? mine : all).map((t) => t.truck_no);
  if (value && !list.includes(value)) list.unshift(value);
  return select('truck_no', [['', list.length ? '請選擇車號' : '車輛主檔尚未設定您的車'], ...list], value || (S.me.role === 'driver' && list.length === 1 ? list[0] : ''), { required: true });
}

// ───────────── 頁面 ─────────────
const PAGES = {};

PAGES[''] = async () => {
  setTitle('RMC品管系統', false);
  const menu = (QCMenus.MENUS[S.me.role] || []).map((b) => {
    const path = b.path.startsWith('admin:') ? null : b.path;
    const el = h('a', { href: path ? '/app/' + path : adminUrl(b.path), class: b.primary ? 'primary' : '' }, h('span', null, b.icon), b.label);
    if (path) el.dataset.nav = path;
    return el;
  });
  fill(view, 
    h('div', { class: 'card' }, `${S.me.name} 您好，您的身分是「${S.me.roleName}」。`),
    h('div', { class: 'menu' }, menu));
};
const adminUrl = (p) => `/app/admin${p.split(':')[1] ? '?tab=' + p.split(':')[1] : ''}`;

// ── 出廠檢測 ──
PAGES.inspection = async (q) => {
  setTitle(q.get('retest') ? '重新檢測' : '出廠檢測');
  if (S.me.role !== 'qc') return deny();
  const M = S.masters;
  let ship = null; let orig = null;
  if (q.get('retest')) {
    orig = await GET(`/api/inspections/${q.get('retest')}`);
    if (orig.voided || orig.result !== '退回') return fill(view, h('div', { class: 'banner warn' }, orig.voided ? '原紀錄已作廢，不需重新檢測。' : '此紀錄不是「退回」，不需重新檢測。'));
  }
  const form = h('form', { novalidate: true });
  const info = h('div');
  const truck = truckSelect(orig?.truck_no);
  if (orig) truck.disabled = true;
  const tripChk = h('input', { type: 'checkbox' });
  const mixSel = select('mix_code', [['', '—'], ...M.mixes.map((m) => [m.code, `${m.code}（${m.is_scc ? `SCC 坍流度 ${m.flow_design}` : `坍度 ${m.slump_design}`}）`])], '');
  const sd = num('slump_design'); const sa = num('slump_actual'); const fa = num('flow_actual', { inputMode: 'numeric' });
  const temp = num('temp_c'); const cl = num('chloride', { step: '0.001' });
  const jSlump = h('div', { class: 'judge' }); const jTemp = h('div', { class: 'judge' }); const jCl = h('div', { class: 'judge' });
  const slumpBox = h('div', { class: 'row2' }, field('設計坍度 cm', sd, { hint: '由出貨單帶出，修改會留紀錄' }), field('實測坍度 cm', h('div', null, sa, jSlump), { req: true }));
  const flowBox = h('div', { hidden: true }, field('實測坍流度 mm', h('div', null, fa, h('div', { class: 'judge', id: 'jflow' })), { req: true }));
  const tempHint = h('span');
  const photos = photoField('inspection', { tag: '坍度試驗/氯離子' });
  // 事後補登（系統或網路故障時先用紙本記錄，恢復後輸入）
  const lateChk = h('input', { type: 'checkbox' });
  const lateAt = dtInput();
  const phoneChk = h('input', { type: 'checkbox' });
  const phone = phoneBlock();
  const phoneBox = h('div', { hidden: true }, h('label', { class: 'chk' }, phoneChk, ' 已用電話請品管主管決定'), h('div', { hidden: true }, phone.el, h('div', { class: 'hint' }, phoneSelfNote())));
  const lateBox = h('div', { hidden: true }, field('實際檢測時間', lateAt, { req: true, hint: `最多可補登 7 天內的紀錄` }), phoneBox);
  let lastJudge = null;
  lateChk.onchange = () => {
    lateBox.hidden = !lateChk.checked;
    // 補登時照片多半已拍好（或拍紙本記錄），改為可從相簿選取
    if (lateChk.checked) photos.input.removeAttribute('capture'); else photos.input.setAttribute('capture', 'environment');
    syncPhone();
  };
  phoneChk.onchange = () => { phoneBox.lastChild.hidden = !phoneChk.checked; };
  const syncPhone = () => { phoneBox.hidden = !(lateChk.checked && lastJudge && !lastJudge.pass); };

  const mix = () => M.mixes.find((m) => m.code === mixSel.value);
  function rejudge() {
    const m = mix(); if (!m) return;
    slumpBox.hidden = m.is_scc; flowBox.hidden = !m.is_scc;
    const r = QCRules.judgeInspection({ isScc: m.is_scc, isRc: m.is_rc, slumpDesign: sd.value, slumpActual: sa.value,
      flowDesign: m.flow_design, flowActual: fa.value, tempC: temp.value, chloride: cl.value, tempMax: ship && ship.site_temp_max }, M.standards);
    const show = (el, input, it) => {
      const has = input.value !== '';
      el.className = 'judge ' + (has ? (it.pass ? 'ok' : 'ng') : '');
      el.textContent = has ? `${it.pass ? '✔ 合格' : '✕ 超出'}（${it.limit}）` : `允許範圍 ${it.limit}`;
      input.classList.toggle('ng', has && !it.pass);
    };
    const byKey = Object.fromEntries(r.items.map((i) => [i.key, i]));
    if (m.is_scc) show($('#jflow', form), fa, byKey.flow); else show(jSlump, sa, byKey.slump);
    show(jTemp, temp, byKey.temp); show(jCl, cl, byKey.chloride);
    tempHint.textContent = byKey.temp.limit;
    lastJudge = r; syncPhone();
    return r;
  }
  mixSel.onchange = () => { const m = mix(); sd.value = m ? ((!m.is_scc && ship?.order_slump) || (m.slump_design ?? '')) : ''; rejudge(); };
  form.addEventListener('input', rejudge);

  const picker = await shipPicker(orig ? orig.ship_no : q.get('ship'), (s) => {
    ship = s; info.replaceChildren(shipInfo(s));
    if (s) { mixSel.value = s.mix_code; mixSel.onchange(); }
  });
  if (orig) picker.querySelector('select').disabled = true;

  const btn = h('button', { class: 'btn', type: 'submit' }, '送出');
  add(form, 
    orig ? h('div', { class: 'banner info' }, `重新檢測：原紀錄 #${orig.id} 已退回。`, h('br'), `調整內容：${orig.adjust_note || '（拌合人員尚未登錄）'}`) : null,
    h('div', { class: 'card' }, field('出貨單號', picker, { req: true }), info,
      field('車號', truck, { req: true }),
      orig ? null : h('label', { class: 'chk' }, tripChk, ' 同一台車的下一車次（這張出貨單此車已檢測過）')),
    h('div', { class: 'card' },
      field('配比編號', mixSel, { hint: '由出貨單帶出，可修改' }), slumpBox, flowBox,
      h('div', { class: 'row2' },
        field('混凝土溫度 °C', h('div', null, temp, jTemp), { req: true }),
        field('氯離子 kg/m³', h('div', null, cl, jCl), { req: true }))),
    h('div', { class: 'card' }, field('照片（坍度試驗、氯離子讀數）', photos.el, { req: true })),
    h('div', { class: 'card' }, h('label', { class: 'chk' }, lateChk, ' 事後補登（系統或網路故障時先以紙本記錄）'), lateBox),
    btn);
  form.onsubmit = async (e) => {
    e.preventDefault();
    if (!ship) return toast('請選擇出貨單號');
    if (!truck.value) return toast('請選擇車號');
    const r = rejudge();
    if (!photos.count()) return toast(lateChk.checked ? '請附上照片（可拍紙本記錄）' : '請拍攝坍度試驗與氯離子讀數照片');
    const late = lateChk.checked;
    if (late && !lateAt.value) return toast('請填寫實際檢測時間');
    const usePhone = late && r && !r.pass && phoneChk.checked;
    if (usePhone) { const err = phone.check(); if (err) return toast(err); }
    if (r && !r.pass && !usePhone && !confirm('判定不合格。送出後將通知品管主管決定放行或退回，決定前不得出車。確定送出？')) return;
    const v = formVal(form);
    const lateBody = late ? { late_entry: true, occurred_at: new Date(lateAt.value).toISOString(), ...(usePhone ? { phone_decision: phone.val() } : {}) } : {};
    const rec = await submit(btn, { url: '/api/inspections', recordType: 'inspection', photos,
      body: { ...v, ship_no: ship.ship_no, truck_no: truck.value, new_trip: tripChk.checked, retest_of: orig && orig.id, ...lateBody },
      label: `出廠檢測 ${ship.ship_no} ${truck.value}`, confirm: `已送出出廠檢測 ${ship.ship_no} ${truck.value}` });
    if (rec) inspectionDone(rec);
  };
  fill(view, form);
};
function inspectionDone(rec) {
  const ok = rec.result === '合格'; const no = `${rec.ship_no} ${truckText(rec)}`;
  fill(view, 
    h('div', { class: 'banner ' + (ok ? 'ok' : rec.decide_channel === '電話' ? 'info' : 'ng') }, ok ? `✔ ${no} 判定合格${rec.late_entry ? '（事後補登）' : '，可出車'}。`
      : rec.decide_channel === '電話' ? `📞 ${no} 判定不合格，已補登主管電話決定「${rec.result}」。${rec.phone_confirmed_at ? '' : '已請主管在 LINE 確認。'}`
      : `✕ ${no} 判定不合格，已通知品管主管。決定前此車不得出車。`),
    h('div', { class: 'card' }, h('ul', { class: 'list' }, rec.judge_detail.items.map((i) =>
      h('li', null, h('div', { class: 'grow' }, i.label, h('small', null, i.limit)), h('b', { class: i.pass ? '' : 'red' }, `${i.value} ${i.unit}`))))),
    h('button', { class: 'btn', onclick: () => nav('inspection', true) }, '下一車'),
    h('button', { class: 'btn sec', onclick: closeOrHome }, '關閉'));
}

// ── 現場回報 ──
PAGES['site-report'] = async () => {
  setTitle('現場回報');
  const M = S.masters;
  let ship = null; let pos = null;
  const truck = truckSelect();
  navigator.geolocation?.getCurrentPosition((p) => { pos = { lat: p.coords.latitude, lng: p.coords.longitude }; }, () => {}, { timeout: 8000 });
  const form = h('form', { novalidate: true });
  const info = h('div');
  const loc = h('input', { name: 'pour_location', placeholder: '例如 B1 筏基、1F 柱、3F 樓板', required: true });
  const common = chips('', ['B1 筏基', '1F 柱', '1F 樓板', '2F 樓板', '3F 樓板', '屋頂'], '', (v) => { loc.value = v; });
  const slumpF = field('現場實測坍度', num('field_slump'), { req: true });
  const waterF = field('要求加水者', h('input', { name: 'water_requester', placeholder: '例如 工地主任 林先生' }), { req: true, hint: '現場要求加水時必須拍照並寫明要求人；日後強度爭議以此為判斷依據。' });
  slumpF.hidden = true; waterF.hidden = true;
  const cat = chips('category', M.siteCategories, '', (v) => { slumpF.hidden = v !== '坍度不符'; waterF.hidden = v !== '要求加水'; });
  const photos = photoField('site_report', { gps: () => pos });
  const btn = h('button', { class: 'btn', type: 'submit' }, '送出');
  add(form, 
    queue().length ? h('div', { class: 'banner warn' }, `有 ${queue().length} 筆暫存資料待補送。`) : null,
    h('div', { class: 'card' }, field('出貨單號', await shipPicker(null, (s) => { ship = s; info.replaceChildren(shipInfo(s)); }), { req: true, hint: S.me.role === 'driver' ? '顯示今日所有出貨單，請選您載的那一張' : null }), info, field('車號', truck, { req: true })),
    h('div', { class: 'card' }, field('澆置位置', h('div', null, loc, h('div', { style: 'margin-top:6px' }, common)), { req: true }),
      field('狀況類別', cat, { req: true }), slumpF, waterF,
      field('狀況簡述', h('textarea', { name: 'description', placeholder: '可用手機鍵盤的麥克風語音輸入' }))),
    h('div', { class: 'card' }, field('照片', photos.el, { hint: '自動加上時間與地點浮水印' })),
    btn);
  form.onsubmit = async (e) => {
    e.preventDefault();
    if (!ship) return toast('請選擇出貨單號');
    if (!truck.value) return toast('請選擇車號');
    if (!loc.value.trim()) return toast('請填寫澆置位置');
    if (!cat.value) return toast('請選擇狀況類別');
    const v = formVal(form);
    if (cat.value === '要求加水' && (!v.water_requester || !photos.count())) return toast('現場要求加水，必須拍照並填寫要求人');
    if (cat.value === '坍度不符' && !v.field_slump) return toast('請填寫現場實測坍度');
    const rec = await submit(btn, { url: '/api/site-reports', recordType: 'site_report', photos,
      body: { ...v, ship_no: ship.ship_no, truck_no: truck.value, category: cat.value, gps_lat: pos?.lat, gps_lng: pos?.lng },
      label: `現場回報 ${ship.ship_no}`, confirm: `已送出現場回報 ${ship.ship_no} ${cat.value}` });
    if (rec) done(rec.category === '正常' ? '已存檔。' : '已送出，相關主管已收到通知。', 'site-report');
  };
  fill(view, form);
  flushQueue();
};
function done(msg, again) {
  fill(view, h('div', { class: 'banner ok' }, '✔ ' + msg),
    again ? h('button', { class: 'btn', onclick: () => nav(again, true) }, '再填一筆') : null,
    h('button', { class: 'btn sec', onclick: closeOrHome }, '關閉'));
}

// ── 坍度調整申請 ──
PAGES.adjust = async (q) => {
  setTitle('坍度調整申請');
  if (!['sales', 'qc'].includes(S.me.role)) return deny('坍度調整申請由業務或品管人員提出。');
  const M = S.masters;
  let ship = null; let report = null;
  if (q.get('report')) report = await GET(`/api/site-reports/${q.get('report')}`);
  const form = h('form', { novalidate: true });
  const info = h('div');
  const target = num('target_slump');
  const truck = truckSelect(report?.truck_no);
  if (report?.truck_no) truck.disabled = true;
  const fs = num('field_slump', { value: report?.field_slump ?? '' });
  const reason = chips('reason', ['坍度損失', '施工需要放大坍度'], '坍度損失', (v) => {
    if (v === '坍度損失' && ship) target.value = ship.slump_design ?? ship.flow_design ?? '';
  });
  const buyerWarn = h('div', { class: 'banner warn', hidden: true }, '買方工程人員、工地主任或監造要求調整，須走客訴處理，不走坍度調整申請。',
    h('button', { type: 'button', class: 'btn org', onclick: () => nav(`complaint?category=坍度調整要求${ship ? '&ship=' + ship.ship_no : ''}${report ? '&from_report=' + report.id : ''}`) }, '改為登錄客訴'));
  const source = select('source', [['', '請選擇'], ...M.adjustSources], report && report.reporter_role === 'driver' ? '司機回報' : '', { required: true });
  const btn = h('button', { class: 'btn', type: 'submit' }, '送出申請');
  source.onchange = () => { const b = !['業務判斷', '品管判斷', '司機回報', ''].includes(source.value); buyerWarn.hidden = !b; btn.disabled = b; };
  const photos = photoField('slump_adjust', { tag: '申請' });
  add(form, 
    report ? h('div', { class: 'banner info' }, `由現場回報 #${report.id} 帶入（${report.category}，現場坍度 ${report.field_slump ?? '—'}）`) : null,
    h('div', { class: 'card' }, field('出貨單號', await shipPicker(report?.ship_no, (s) => {
      ship = s; info.replaceChildren(shipInfo(s), s ? h("div", { class: "hint" }, `設計坍度：${s.slump_design ?? `坍流度 ${s.flow_design}`}`) : '');
      if (s && reason.value === '坍度損失' && !target.value) target.value = s.slump_design ?? s.flow_design ?? '';
    }), { req: true }), info, field('車號', truck, { req: true })),
    h('div', { class: 'card' },
      field('現場實測坍度（cm）或坍流度（mm）', fs, { req: true }),
      field('要求來源', source, { req: true }), buyerWarn,
      field('調整原因', reason, { req: true }),
      field('目標坍度', target, { req: true, hint: '調整後的坍度不受出廠允差限制，以此目標為準' }),
      field('建議調整方式', select('suggest_method', ['', ...M.adjustMethods], '現場加強塑劑')),
      field('說明', h('textarea', { name: 'note', required: true }), { req: true })),
    h('div', { class: 'card' }, field('照片', photos.el)),
    btn);
  form.onsubmit = async (e) => {
    e.preventDefault();
    const v = formVal(form);
    if (!ship) return toast('請選擇出貨單號');
    if (!truck.value) return toast('請選擇車號');
    for (const [k, l] of [['field_slump', '現場實測坍度'], ['source', '要求來源'], ['target_slump', '目標坍度'], ['note', '說明']]) if (!v[k]) return toast(`請填寫${l}`);
    const rec = await submit(btn, { url: '/api/adjusts', recordType: 'slump_adjust', photos,
      body: { ...v, ship_no: ship.ship_no, truck_no: truck.value, reason: reason.value, site_report_id: report?.id },
      label: `坍度調整申請 ${ship.ship_no}`, confirm: `已送出坍度調整申請 ${ship.ship_no}` });
    if (rec) done('已送出申請，待品管主管認可。未經認可不得調整。');
  };
  fill(view, form);
};

// ── 坍度調整：認可（品管主管／代理人）與執行（拌合人員） ──
async function adjustCard(a) {
  const s = a.shipment;
  return h('div', { class: 'card' }, h('h2', null, `${a.ship_no} `, h('span', { class: 'tag ' + a.status }, a.status)),
    h('dl', { class: 'kv' },
      ...[['車號', truckText(a)], ['工地', s.site_name], ['設計坍度', s.slump_design ?? s.flow_design], ['現場實測', a.field_slump],
        ['調整原因', a.reason], ['目標坍度', a.target_slump], ['要求來源', a.source], ['建議方式', a.suggest_method || '—'],
        ['說明', a.note], ['申請人', `${a.applicant_name}　${fmtDT(a.created_at)}`]].flatMap(([k, v]) => [h('dt', null, k), h('dd', null, v ?? '—')])),
    photoStrip(a.photos));
}
PAGES.approve = async (q) => {
  setTitle('坍度調整認可');
  if (!S.me.canApproveAdjust) return deny('只有品管主管或指定代理人可以認可。');
  const a = await GET(`/api/adjusts/${q.get('id')}`);
  const reasonIn = h('input', { placeholder: '駁回原因（選填）' });
  const act = async (value, btn) => {
    btn.disabled = true;
    try { await POST(`/api/adjusts/${a.id}/decide`, { value, reason: reasonIn.value }); done(value === '認可' ? '已認可，已通知拌合人員執行。' : '已駁回，已通知申請人。'); } catch (e) { toast(e.message); btn.disabled = false; }
  };
  fill(view, await adjustCard(a), a.status === '待認可' ? h('div', null, reasonIn,
    h('div', { class: 'btns' }, h('button', { class: 'btn', onclick: (e) => act('認可', e.target) }, '認可'),
      h('button', { class: 'btn red', onclick: (e) => act('駁回', e.target) }, '駁回'))) : h('div', { class: 'banner info' }, `已處理：${a.status}`));
};
PAGES['adjust-exec'] = async (q) => {
  setTitle('坍度調整執行');
  if (S.me.role !== 'mixer') return deny();
  const a = await GET(`/api/adjusts/${q.get('id')}`);
  if (a.status !== '已認可') return fill(view, await adjustCard(a), h('div', { class: 'banner warn' }, a.status === '待認可' ? '尚未經品管主管認可，不得調整。' : `此申請為「${a.status}」。`));
  const form = h('form', { novalidate: true });
  const dose = num('dose_l');
  const doseF = field(`藥劑添加量 L（上限 ${S.masters.doseLimitL} L）`, dose, { req: true, hint: '超過上限不得在現場調整，請改為回廠調整或退回' });
  const method = chips('method', S.masters.adjustMethods, '現場加強塑劑', (v) => { doseF.hidden = v !== '現場加強塑劑'; });
  const photos = photoField('slump_adjust', { tag: '調整後' });
  const btn = h('button', { class: 'btn', type: 'submit' }, '登錄執行結果');
  add(form, await adjustCard(a), h('div', { class: 'card' }, field('調整方式', method, { req: true }), doseF,
    field('調整後坍度', num('after_slump'), { hint: '調整後坍度與調整後狀態照片至少要填一項' }),
    field('調整後狀態照片', photos.el), field('說明', h('textarea', { name: 'exec_note' }))), btn);
  form.onsubmit = async (e) => {
    e.preventDefault();
    const v = formVal(form);
    if (method.value === '現場加強塑劑' && Number(v.dose_l) > S.masters.doseLimitL) return toast(`超過上限 ${S.masters.doseLimitL} L，不得在現場調整`);
    if (!v.after_slump && !photos.count()) return toast('調整後坍度與照片至少要填一項');
    btn.disabled = true;
    try {
      const rec = await POST(`/api/adjusts/${a.id}/execute`, { ...v, method: method.value, photo_ids: await photos.ids() });
      await confirmToChat(`已登錄執行結果 ${a.ship_no}（#${rec.id}）`);
      done('已登錄，已通知申請人、司機與群組。');
    } catch (err) { toast(err.message); btn.disabled = false; }
  };
  fill(view, form);
};

// ── 出廠不合格：決定（品管主管）、退回調整（拌合人員）、補車（調度） ──
function inspCard(r) {
  return h('div', { class: 'card' }, h('h2', null, `${r.ship_no}　`, h('span', { class: 'tag ' + r.result }, r.result), r.retest_of ? h('small', { class: 'muted' }, `　重測 #${r.retest_of}`) : ''),
    h('dl', { class: 'kv' }, h('dt', null, '車號'), h('dd', null, truckText(r)), h('dt', null, '配比'), h('dd', null, r.mix_code),
      h('dt', null, '檢測'), h('dd', null, `${r.inspector_name || r.inspector}　${fmtDT(r.created_at)}`),
      ...(r.judge_detail?.items || []).flatMap((i) => [h('dt', null, i.label), h('dd', { class: i.pass ? '' : 'red' }, `${i.value} ${i.unit}（${i.limit}）${i.pass ? '' : ' ✕'}`)]),
      ...(r.decided_by ? [h('dt', null, '決定'), h('dd', null, `${r.decided_name || r.decided_by} ${fmtDT(r.decided_at)}${r.decide_channel === '電話' ? '（電話）' : ''}`)] : []),
      ...(r.decide_channel === '電話' ? [h('dt', null, '電話補登'), h('dd', { class: r.phone_confirmed_at ? '' : 'red' },
        `${r.phone_reason}｜補登 ${r.phone_recorded_name || r.phone_recorded_by} ${fmtDT(r.phone_recorded_at)}｜${r.phone_confirmed_at ? `主管已確認 ${fmtDT(r.phone_confirmed_at)}` : '待主管確認'}`)] : []),
      ...(r.late_entry ? [h('dt', null, '事後補登'), h('dd', null, `實際輸入 ${fmtDT(r.entered_at)}`)] : []),
      ...(r.adjust_note ? [h('dt', null, '調整內容'), h('dd', null, `${r.adjust_note}（${r.adjusted_name || r.adjusted_by || ''}）`)] : []),
      ...(r.dispatch_note ? [h('dt', null, '補車'), h('dd', null, `${r.dispatch_note}（${r.dispatch_name || r.dispatch_by || ''}）`)] : [])),
    photoStrip(r.photos));
}
PAGES.decide = async (q) => {
  setTitle('出廠不合格決定');
  if (S.me.role !== 'qc_manager') return deny();
  const r = await GET(`/api/inspections/${q.get('id')}`);
  const act = async (value, btn) => {
    if (!confirm(`確定「${value}」${r.ship_no} ${truckText(r)}？`)) return;
    btn.disabled = true;
    try { await POST(`/api/inspections/${r.id}/decide`, { value }); done(value === '放行' ? '已放行，已通知品管人員。' : '已退回，已通知品管人員與拌合人員。'); } catch (e) { toast(e.message); btn.disabled = false; }
  };
  const confirmBtn = r.decide_channel === '電話' && !r.phone_confirmed_at && !r.voided && r.decided_by === S.me.emp_no
    ? h('button', { class: 'btn', onclick: async (e) => {
      e.target.disabled = true;
      try { await POST(`/api/inspections/${r.id}/phone-confirm`); done('已確認電話決定。'); } catch (err) { toast(err.message); e.target.disabled = false; }
    } }, '內容正確，確認電話決定') : null;
  fill(view, inspCard(r), r.result === '待決定' && !r.voided ? [h('div', { class: 'btns' },
    h('button', { class: 'btn', onclick: (e) => act('放行', e.target) }, '放行'),
    h('button', { class: 'btn red', onclick: (e) => act('退回', e.target) }, '退回')),
    h('button', { class: 'btn sec', onclick: () => nav(`phone?id=${r.id}`) }, '📞 已用電話決定，補登決定時間')]
    : [h('div', { class: 'banner info' }, `已決定：${r.result}${r.decide_channel === '電話' ? '（電話）' : ''}`), confirmBtn,
      confirmBtn ? h('div', { class: 'hint' }, '內容不符時請在網頁後台作廢該筆，再請品管人員重新補登。') : null]);
};
PAGES.phone = async (q) => {
  setTitle('補登電話決定');
  if (!['qc', 'qc_manager'].includes(S.me.role)) return deny('電話決定由品管人員或品管主管補登。');
  const r = await GET(`/api/inspections/${q.get('id')}`);
  if (r.voided || r.result !== '待決定') return fill(view, inspCard(r), h('div', { class: 'banner info' }, r.voided ? '此紀錄已作廢。' : `此車已決定：${r.result}${r.decide_channel === '電話' ? '（電話）' : ''}`));
  const phone = phoneBlock();
  const btn = h('button', { class: 'btn' }, '送出補登');
  btn.onclick = async () => {
    const err = phone.check(); if (err) return toast(err);
    if (!confirm(`補登：${phone.val().value === '放行' ? '放行' : '退回'} ${r.ship_no} ${truckText(r)}？`)) return;
    btn.disabled = true;
    try {
      const rec = await POST(`/api/inspections/${r.id}/phone-decision`, phone.val());
      done(rec.phone_confirmed_at ? '已補登並完成確認。' : '已補登，已請主管在 LINE 確認。');
    } catch (e) { toast(e.message); btn.disabled = false; }
  };
  fill(view, inspCard(r), h('div', { class: 'banner warn' }, '系統或網路故障、主管無法在 LINE 決定時，先以電話請示品管主管，再在這裡補登。'),
    h('div', { class: 'card' }, phone.el, h('div', { class: 'hint' }, phoneSelfNote())), btn);
};
PAGES.mixer = async (q) => {
  setTitle('退回調整登錄');
  if (S.me.role !== 'mixer') return deny();
  const r = await GET(`/api/inspections/${q.get('insp')}`);
  if (r.voided || r.result !== '退回') return fill(view, inspCard(r), h('div', { class: 'banner info' }, r.voided ? `此紀錄已作廢：${r.void_reason}` : `此紀錄為「${r.result}」，不需登錄調整。`));
  const note = h('textarea', { placeholder: '例如：用水量 −5 L/m³、強塑劑 +0.3%', value: r.adjust_note || '' });
  const btn = h('button', { class: 'btn org' }, '登錄調整內容');
  btn.onclick = async () => {
    if (!note.value.trim()) return toast('請填寫調整內容');
    btn.disabled = true;
    try { const rec = await POST(`/api/inspections/${r.id}/mixer-adjust`, { note: note.value }); await confirmToChat(`已登錄調整內容 ${r.ship_no}（#${rec.id}）`); done('已登錄，已通知品管人員重新檢測。'); } catch (e) { toast(e.message); btn.disabled = false; }
  };
  fill(view, inspCard(r), h('div', { class: 'card' }, field('調整內容（增減用水量、摻料等）', note, { req: true })), btn);
};
async function resupply(id) {
  const note = prompt('補車說明（例如：改派 KLB-2468 補車）', '已安排補車');
  if (note === null) return;
  try { await POST(`/api/inspections/${id}/resupply`, { note }); toast('已登錄，已通知品管人員與司機'); render(); } catch (e) { toast(e.message); }
}

// ── 客訴 ──
PAGES.complaint = async (q) => {
  if (q.get('id')) return complaintDetail(q.get('id'));
  setTitle('客訴登錄');
  if (!['sales', 'qc_manager', 'qc'].includes(S.me.role)) return deny('客訴由業務、客服登錄。');
  const M = S.masters;
  let report = null;
  if (q.get('from_report')) report = await GET(`/api/site-reports/${q.get('from_report')}`);
  const shipList = h('div');
  const ships = new Set([report?.ship_no, q.get('ship')].filter(Boolean));
  const outgoing = h('div');
  const shipIn = h('input', { placeholder: '輸入出貨單號後按＋', list: 'shiplist' });
  const dl = h('datalist', { id: 'shiplist' }, (await GET('/api/shipments')).map((s) => h('option', { value: s.ship_no }, `${s.site_name || ''}`)));
  async function redrawShips() {
    shipList.replaceChildren(...[...ships].map((s) => h('span', { class: 'chip on', onclick: () => { ships.delete(s); redrawShips(); } }, s, ' ✕')));
    const items = [];
    for (const s of ships) {
      try {
        const b = await GET(`/api/shipments/${encodeURIComponent(s)}`);
        for (const i of b.inspections.filter((x) => !x.voided)) items.push(h('li', null, h('div', { class: 'grow' }, `${s}　${truckText(i)}　出廠 ${fmtDT(i.created_at)}`,
          h('small', null, i.judge_detail.items.map((x) => `${x.label} ${x.value}`).join('、'))), h('span', { class: 'tag ' + i.result }, i.result)));
      } catch (e) { items.push(h('li', { class: 'red' }, `${s}：${e.message}`)); }
    }
    outgoing.replaceChildren(items.length ? h('div', null, h('div', { class: 'hint' }, '出廠時的檢測數據（可先判斷問題較可能在出廠品質或現場施工）'), h('ul', { class: 'list' }, items)) : '');
  }
  const addShip = h('button', { type: 'button', class: 'chip', onclick: () => { if (shipIn.value.trim()) { ships.add(shipIn.value.trim()); shipIn.value = ''; redrawShips(); } } }, '＋');
  const cat = chips('category', M.complaintCategories, q.get('category') || (report?.category === '要求加水' ? '現場加水' : report?.category === '坍度不符' ? '坍度不符' : ''));
  const photos = photoField('complaint', { watermark: true });
  const form = h('form', { novalidate: true });
  const btn = h('button', { class: 'btn', type: 'submit' }, '登錄客訴');
  add(form, 
    report ? h('div', { class: 'banner info' }, `由現場回報 #${report.id}（${report.category}）轉入，出貨單、照片與描述已帶入。`) : null,
    h('div', { class: 'card' },
      field('提訴人', h('input', { name: 'complainant', required: true }), { req: true }),
      field('聯絡電話', h('input', { name: 'phone', type: 'tel' })),
      field('關聯出貨單號（可多筆）', h('div', null, h('div', { style: 'display:flex;gap:6px' }, shipIn, addShip), dl, h('div', { class: 'chips', style: 'margin-top:6px' }, shipList))),
      outgoing),
    h('div', { class: 'card' }, field('問題類別', cat, { req: true }),
      field('問題簡述', h('textarea', { name: 'description', required: true, value: report ? `[現場回報] 車號 ${report.truck_no || '—'}｜${report.pour_location}｜${report.description || ''}${report.water_requester ? `｜要求加水者：${report.water_requester}` : ''}` : '' }), { req: true }),
      field('照片', photos.el, { hint: report ? '現場回報的照片會自動附上' : null })),
    btn);
  form.onsubmit = async (e) => {
    e.preventDefault();
    const v = formVal(form);
    if (!v.complainant || !cat.value || !v.description) return toast('請填寫提訴人、問題類別與簡述');
    const rec = await submit(btn, { url: '/api/complaints', recordType: 'complaint', photos,
      body: { ...v, category: cat.value, ship_nos: [...ships], from_site_report: report?.id },
      label: '客訴', confirm: '已送出客訴' });
    if (rec) { toast(`已登錄 ${rec.complaint_no}`); nav(`complaint?id=${rec.id}`, true); }
  };
  fill(view, form);
  redrawShips();
};

async function complaintDetail(id) {
  setTitle('客訴處理');
  const c = await GET(`/api/complaints/${id}`);
  const me = S.me; const isMgr = me.role === 'qc_manager'; const isHandler = c.handler === me.emp_no;
  const steps = ['登錄', '指派', '處理中', '待覆核', '結案'];
  const act = async (action, body, btn) => {
    btn && (btn.disabled = true);
    try { await POST(`/api/complaints/${c.id}/${action}`, body); toast('已更新'); complaintDetail(id); } catch (e) { toast(e.message); btn && (btn.disabled = false); }
  };
  const noteIn = h('textarea', { placeholder: '處理情形（每次補記會自動加上時間與補記人）' });
  const actions = [];
  if (c.status !== '結案' && !c.voided) {
    if (isMgr) {
      const hs = select('handler', [['', '選擇處理人'], ...S.masters.employees.map((e) => [e.emp_no, `${e.name}（${S.cfg.roleNames[e.role]}）`])], c.handler);
      actions.push(h('div', { class: 'card' }, h('h2', null, '指派處理人'), hs,
        h('button', { class: 'btn blue', onclick: (e) => act('assign', { handler: hs.value }, e.target) }, c.handler ? '重新指派' : '指派')));
    }
    if (isMgr || isHandler || c.registered_by === me.emp_no) {
      actions.push(h('div', { class: 'card' }, h('h2', null, '處理情形'), noteIn,
        h('button', { class: 'btn sec', onclick: (e) => act('note', { note: noteIn.value }, e.target) }, '補記'),
        isHandler && ['指派', '處理中'].includes(c.status) ? h('button', { class: 'btn org', onclick: (e) => act('review', { note: noteIn.value }, e.target) }, '送出待覆核') : null));
    }
    if (isMgr && c.status === '待覆核') {
      actions.push(h('div', { class: 'btns' }, h('button', { class: 'btn', onclick: (e) => confirm('確認結案？') && act('close', {}, e.target) }, '覆核結案'),
        h('button', { class: 'btn sec', onclick: (e) => act('return', { note: noteIn.value }, e.target) }, '退回補充')));
    }
  }
  fill(view, 
    h('div', { class: 'card' }, h('h2', null, `${c.complaint_no}　`, h('span', { class: 'tag ' + c.status }, c.status), c.voided ? h('span', { class: 'tag ng' }, '已作廢') : ''),
      h('div', { class: 'chips', style: 'margin-bottom:10px' }, steps.map((s) => h('span', { class: 'chip' + (s === c.status ? ' on' : '') }, s))),
      h('dl', { class: 'kv' }, ...[['類別', c.category], ['提訴人', `${c.complainant} ${c.phone || ''}`], ['客戶', c.customer_name],
        ['出貨單', c.ship_nos.join('、')], ['簡述', c.description], ['處理人', c.handler_name || '（尚未指派）'], ['登錄', `${c.registered_name}　${fmtDT(c.created_at)}`],
        ['結案日期', c.closed_date || '—']].flatMap(([k, v]) => [h('dt', null, k), h('dd', null, v || '—')])),
      photoStrip(c.photos)),
    c.outgoing.length ? h('div', { class: 'card' }, h('h2', null, '出廠檢測紀錄'), c.outgoing.map((i) => h('div', { class: 'note' },
      `${i.ship_no}　${truckText(i)}　${fmtDT(i.created_at)}　`, h('span', { class: 'tag ' + i.result }, i.result), h('br'),
      i.judge_detail.items.map((x) => `${x.label} ${x.value}${x.unit}`).join('、'), photoStrip(i.photos)))) : null,
    h('div', { class: 'card' }, h('h2', null, '處理歷程'), c.notes.length ? c.notes.map((n) => h('div', { class: 'note' }, h('small', { class: 'muted' }, `${fmtDT(n.created_at)}　${n.author_name}`), h('div', null, n.note))) : h('p', { class: 'muted' }, '尚無處理紀錄')),
    ...actions);
}
PAGES.complaints = async () => {
  setTitle('客訴追蹤');
  let open = true;
  const list = h('ul', { class: 'list' });
  const load = async () => {
    const rows = await GET('/api/complaints' + (open ? '?open=1' : ''));
    list.replaceChildren(...(rows.length ? rows.map((c) => h('li', null, link(`complaint?id=${c.id}`, h('div', { class: 'grow' }, `${c.complaint_no}　${c.category}`,
      h('small', null, `${c.customer_name || ''}　處理人：${c.handler_name || '未指派'}　${fmtDT(c.created_at)}`))), h('span', { class: 'tag ' + c.status }, c.status)))
      : [h('li', { class: 'muted' }, '沒有資料')]));
  };
  fill(view, h('div', { class: 'card' }, chips('', ['未結案', '全部'], '未結案', (v) => { open = v === '未結案'; load(); })),
    ['sales', 'qc_manager', 'qc'].includes(S.me.role) ? h('button', { class: 'btn', onclick: () => nav('complaint') }, '＋ 客訴登錄') : null,
    h('div', { class: 'card' }, list));
  load();
};

// ── 待辦 ──
PAGES.todo = async () => {
  setTitle({ qc_manager: '待決定', mixer: '待調整', executive: '重大異常', sales: '現場回報查詢' }[S.me.role] || '異常待辦');
  const groups = await GET('/api/todo');
  const me = S.me;
  const item = (g, r) => {
    const t = fmtT(r.created_at);
    switch (g.type) {
      case 'inspection': return [me.role === 'qc_manager' ? `decide?id=${r.id}` : `ship?no=${r.ship_no}`, `${r.ship_no}　${r.truck_no}`, `${r.mix_code}　${t}`, r.result];
      case 'phone': return [`decide?id=${r.id}`, `${r.ship_no}　${r.truck_no}`, `電話決定 ${fmtDT(r.created_at)}`, r.result];
      case 'retest': return [`inspection?retest=${r.id}`, `${r.ship_no}　${r.truck_no}`, r.adjust_note ? `調整：${r.adjust_note}` : '拌合人員尚未登錄調整', '重新檢測'];
      case 'mixer': return [`mixer?insp=${r.id}`, `${r.ship_no}　${r.truck_no}`, `${r.mix_code}　${t}`, '登錄調整'];
      case 'adjust-exec': return [`adjust-exec?id=${r.id}`, `${r.ship_no}　${r.truck_no || ''}`, `目標坍度 ${r.target_slump}`, '執行'];
      case 'adjust': return [`approve?id=${r.id}`, `${r.ship_no}　${r.truck_no || ''}`, `${r.reason}　目標 ${r.target_slump}　${t}`, '待認可'];
      case 'complaint': return [`complaint?id=${r.id}`, `${r.complaint_no}　${r.category}`, fmtDT(r.created_at), r.status];
      case 'site': return [`ship?no=${r.ship_no}`, `${r.ship_no}　${r.truck_no || ''}`, t, r.category];
      case 'resupply': return [null, `${r.ship_no}　${r.truck_no}`, `退回 ${t}`, '補車', r.id];
      default: return [null, JSON.stringify(r)];
    }
  };
  fill(view, ...(groups.length ? groups.map((g) => h('div', { class: 'card' }, h('h2', null, `${g.title}（${g.rows.length}）`),
    h('ul', { class: 'list' }, g.rows.map((r) => {
      const [path, a, b, tag, resId] = item(g, r);
      const body = [h('div', { class: 'grow' }, a, h('small', null, b)), h('span', { class: 'tag ' + tag }, tag)];
      if (resId) return h('li', null, ...body, h('button', { class: 'chip', onclick: () => resupply(resId) }, '已安排補車'));
      return h('li', null, path ? link(path, ...body) : body);
    })))) : [h('div', { class: 'banner ok' }, '目前沒有待辦事項。')]));
  view.querySelectorAll('.list a').forEach((a) => { a.style.cssText = 'display:flex;gap:10px;align-items:center;flex:1;color:inherit;text-decoration:none'; });
};

// ── 紀錄、查詢、出貨單 ──
PAGES.records = async (q) => {
  setTitle(S.me.role === 'driver' ? '我的回報紀錄' : S.me.role === 'mixer' ? '拌合紀錄' : '今日紀錄');
  const date = q.get('date') || new Date().toLocaleDateString('en-CA');
  const d = await GET(`/api/records?date=${date}`);
  const dateIn = h('input', { type: 'date', value: date, onchange: () => nav(`records?date=${dateIn.value}`, true) });
  const ins = d.inspections || [];
  const passN = ins.filter((i) => i.result === '合格').length;
  fill(view, 
    S.me.role !== 'driver' ? h('div', { class: 'card' }, dateIn, h('div', { class: 'hint' }, `出廠檢測 ${ins.length} 筆，合格 ${passN}，不合格 ${ins.length - passN}`)) : null,
    ins.length ? h('div', { class: 'card' }, h('h2', null, '出廠檢測'), h('ul', { class: 'list' }, ins.map((i) => h('li', null,
      link(`ship?no=${i.ship_no}`, h('div', { class: 'grow' }, `${i.ship_no}　${truckText(i)}`, h('small', null,
        `${fmtT(i.created_at)}　${i.mix_code}　${i.slump_actual != null ? `坍度 ${i.slump_actual}` : `坍流度 ${i.flow_actual}`}　${i.temp_c}°C　${i.inspector_name}${i.retest_of ? '　重測' : ''}`))),
      h('span', { class: 'tag ' + i.result }, i.result))))) : null,
    (d.siteReports || []).length ? h('div', { class: 'card' }, h('h2', null, '現場回報'), h('ul', { class: 'list' }, d.siteReports.map((r) => h('li', null,
      link(`ship?no=${r.ship_no}`, h('div', { class: 'grow' }, `${r.ship_no}　${r.truck_no || ''}`, h('small', null, `${r.pour_location}　${fmtDT(r.created_at)}`))),
      h('span', { class: 'tag ' + (r.category === '正常' ? 'ok' : 'ng') }, r.category))))) : null,
    !ins.length && !(d.siteReports || []).length ? h('p', { class: 'muted center' }, '沒有紀錄') : null);
  view.querySelectorAll('.list a').forEach((a) => { a.style.cssText = 'flex:1;color:inherit;text-decoration:none'; });
};
PAGES.shipments = async () => {
  setTitle(S.me.role === 'driver' ? '今日出貨' : '今日出車');
  const rows = await GET('/api/shipments');
  fill(view, h('div', { class: 'card' }, h('h2', null, `共 ${rows.length} 張出貨單`), h('ul', { class: 'list' },
    rows.length ? rows.map((s) => h('li', null, link(`ship?no=${s.ship_no}`, h('div', { class: 'grow' }, `${s.ship_no}　${s.customer_name || ''}`,
      h('small', null, `${mixText(s)}${s.volume_m3 ? `　${s.volume_m3} m³` : ''}`), h('small', null, s.site_name || ''),
      S.me.role === 'driver' ? null : h('small', null, `已檢測 ${s.inspected_trucks} 車`))))) : h('li', { class: 'muted' }, '今日尚無出貨單'))),
    S.me.role === 'dispatch' ? h('a', { class: 'btn sec', href: '/app/admin?tab=import' }, '📥 匯入出貨清單（Excel）') : null);
  view.querySelectorAll('.list a').forEach((a) => { a.style.cssText = 'flex:1;color:inherit;text-decoration:none'; });
};
PAGES.mixes = async () => {
  setTitle('今日配比');
  const [ships] = await Promise.all([GET('/api/shipments')]);
  const cnt = {}; ships.forEach((s) => { cnt[s.mix_code] = (cnt[s.mix_code] || 0) + 1; });
  fill(view, h('div', { class: 'card' }, h('ul', { class: 'list' }, S.masters.mixes.map((m) => h('li', null,
    h('div', { class: 'grow' }, m.code, h('small', null, `${m.strength ?? ''} kgf/cm²　${m.is_scc ? `坍流度 ${m.flow_design} mm（SCC）` : `坍度 ${m.slump_design} cm`}${m.is_rc ? '' : '　無筋'}`)),
    h('span', { class: 'tag' }, `今日 ${cnt[m.code] || 0} 張`))))));
};
PAGES.search = async () => {
  setTitle('查詢');
  const input = h('input', { type: 'search', placeholder: '出貨單號、車號、客戶或工地', autofocus: true });
  const list = h('ul', { class: 'list' });
  let t;
  input.oninput = () => { clearTimeout(t); t = setTimeout(async () => {
    const rows = await GET('/api/search?q=' + encodeURIComponent(input.value));
    list.replaceChildren(...rows.map((s) => h('li', null, link(`ship?no=${s.ship_no}`, h('div', { class: 'grow' }, `${s.ship_no}　${s.customer_name || ''}`,
      h('small', null, `${s.ship_date}　${s.site_name || ''}`))))));
    list.querySelectorAll('a').forEach((a) => { a.style.cssText = 'flex:1;color:inherit;text-decoration:none'; });
  }, 300); };
  fill(view, h('div', { class: 'card' }, input), h('div', { class: 'card' }, list));
};
function photoStrip(photos) {
  if (!photos || !photos.length) return null;
  return h('div', { class: 'photos', style: 'margin-top:8px' }, photos.map((p) => h('a', { href: p.url, target: '_blank' }, h('img', { src: p.url, alt: p.tag || '照片', loading: 'lazy' }))));
}
PAGES.ship = async (q) => {
  setTitle('出貨單紀錄');
  const b = await GET(`/api/shipments/${encodeURIComponent(q.get('no'))}`);
  const s = b.shipment;
  fill(view, 
    h('div', { class: 'card' }, h('h2', null, s.ship_no), h('dl', { class: 'kv' }, ...[['日期', s.ship_date], ['訂單單號', s.order_no], ['配比', h('span', { style: 'word-break:keep-all' }, mixText(s))],
      ['客戶', s.customer_name], ['工地', s.site_name], ['數量', s.volume_m3 ? `${s.volume_m3} m³` : null],
      ['已檢測', S.me.role === 'driver' ? null : `${s.inspected_trucks} 車`]].filter(([k, v]) => v || k !== '已檢測').flatMap(([k, v]) => [h('dt', null, k), h('dd', null, v || '—')]))),
    ...b.inspections.map((i) => {
      const c = inspCard(i);
      if (i.voided) c.prepend(h('div', { class: 'banner warn' }, `已作廢：${i.void_reason}`));
      if (S.me.role === 'qc' && !i.voided && i.result === '退回' && !b.inspections.some((x) => x.retest_of === i.id && !x.voided)) c.append(h('button', { class: 'btn blue', onclick: () => nav(`inspection?retest=${i.id}`) }, '重新檢測'));
      if (S.me.role === 'qc' && !i.voided && i.result === '待決定') c.append(h('button', { class: 'btn sec', onclick: () => nav(`phone?id=${i.id}`) }, '📞 補登主管電話決定'));
      if (S.me.role === 'qc_manager' && !i.voided && (i.result === '待決定' || (i.decide_channel === '電話' && !i.phone_confirmed_at))) c.append(h('button', { class: 'btn red', onclick: () => nav(`decide?id=${i.id}`) }, i.result === '待決定' ? '放行／退回' : '確認電話決定'));
      return c;
    }),
    ...b.siteReports.map((r) => h('div', { class: 'card' }, h('h2', null, '現場回報　', h('span', { class: 'tag ' + (r.category === '正常' ? 'ok' : 'ng') }, r.category), r.late_entry ? h('small', { class: 'muted' }, '　補登') : ''),
      h('dl', { class: 'kv' }, ...[['車號', r.truck_no], ['澆置位置', r.pour_location], ['現場坍度', r.field_slump], ['要求加水者', r.water_requester], ['簡述', r.description], ['回報', `${r.reporter_name}　${fmtDT(r.created_at)}`]]
        .filter(([, v]) => v != null && v !== '').flatMap(([k, v]) => [h('dt', null, k), h('dd', null, v)])), photoStrip(r.photos),
      ['sales', 'qc', 'qc_manager'].includes(S.me.role) && r.category !== '正常' ? h('button', { class: 'btn sec', onclick: () => nav(`complaint?from_report=${r.id}`) }, '轉成客訴') : null,
      ['sales', 'qc'].includes(S.me.role) && r.category === '坍度不符' ? h('button', { class: 'btn blue', onclick: () => nav(`adjust?report=${r.id}`) }, '提出坍度調整申請') : null)),
    ...b.adjusts.map((a) => h('div', { class: 'card' }, h('h2', null, '坍度調整　', h('span', { class: 'tag ' + a.status }, a.status)),
      h('dl', { class: 'kv' }, ...[['車號', a.truck_no], ['現場實測', a.field_slump], ['目標坍度', a.target_slump], ['原因', a.reason], ['申請', `${a.applicant_name}　${fmtDT(a.created_at)}`],
        ['認可', a.approved_name && `${a.approved_name}　${fmtDT(a.approved_at)}`], ['執行', a.operator_name && `${a.operator_name}　${a.method}　${a.dose_l ?? ''}${a.dose_l != null ? ' L' : ''}`],
        ['調整後坍度', a.after_slump]].filter(([, v]) => v != null && v !== '').flatMap(([k, v]) => [h('dt', null, k), h('dd', null, v)])), photoStrip(a.photos))),
    ...b.complaints.map((c) => h('div', { class: 'card' }, link(`complaint?id=${c.id}`, `客訴 ${c.complaint_no}　${c.category}　`, h('span', { class: 'tag ' + c.status }, c.status)))));
};
PAGES.summary = async () => {
  setTitle(S.me.role === 'executive' ? '經營彙總' : '今日彙總');
  const { daily: d, weekly: w } = await GET('/api/summary');
  const box = (v, l) => h('div', null, h('b', null, v), h('small', null, l));
  fill(view, 
    h('div', { class: 'card' }, h('h2', null, `今日 ${d.date}`), h('div', { class: 'stat' }, box(`${d.trucks} 車`, `出廠檢測（出貨單 ${d.ships} 張）`), box(`${d.fails} 車`, `不合格（放行 ${d.released}、退回 ${d.rejected}、待決定 ${d.pending}）`),
      box(`${d.siteIssues} 件`, '現場異常'), box(`${d.openComplaints} 件`, '客訴待處理'))),
    h('div', { class: 'card' }, h('h2', null, `近 7 日 ${w.from}～${w.to}`), h('div', { class: 'stat' }, box(`${w.passRate}%`, '出廠合格率'), box(`${w.fails} 車`, '不合格'),
      box(`${w.newComplaints} 件`, '新客訴'), box(w.avgCloseDays != null ? `${w.avgCloseDays} 天` : '—', '平均結案天數'))),
    h('a', { class: 'btn sec', href: '/app/admin?tab=stats' }, '📈 品質趨勢與統計'));
};

function deny(msg) {
  fill(view, h('div', { class: 'banner warn' }, msg || '您的身分沒有這項功能。'), h('button', { class: 'btn sec', onclick: () => nav('') }, '回首頁'));
}

// ───────────── 啟動 ─────────────
async function render() {
  const path = location.pathname.replace(/^\/app\/?/, '').replace(/\/$/, '');
  const q = new URLSearchParams(location.search);
  const page = PAGES[path] || PAGES[''];
  fill(view, h('p', { class: 'muted center' }, '載入中…'));
  window.scrollTo(0, 0);
  try { await page(q); } catch (e) {
    fill(view, h('div', { class: 'banner ng' }, e.message), h('button', { class: 'btn sec', onclick: () => render() }, '重新整理'));
  }
  if (S.dev) view.prepend(devBar());
}

const DEV_USERS = [['Q001', '陳志明（品管）'], ['M001', '王經理（品管主管）'], ['X001', '李師傅（拌合）'], ['D001', '張調度（調度）'],
  ['V001', '吳大明（司機）'], ['S001', '劉怡君（業務）'], ['E001', '周廠長（高層）'], ['Q002', '黃建宏（品管）']];
function devBar() {
  const sel = select('', DEV_USERS, S.dev);
  sel.onchange = () => { localStorage.setItem('devUser', sel.value); location.reload(); };
  return h('div', { class: 'devbar' }, '開發模式　模擬身分：', sel);
}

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

(async function boot() {
  try {
    S.cfg = await GET('/api/config');
    const devParam = new URLSearchParams(location.search).get('dev');
    if (S.cfg.devMode && (!S.cfg.liffId || devParam || localStorage.getItem('devUser'))) {
      S.dev = devParam || localStorage.getItem('devUser') || 'Q001';
      localStorage.setItem('devUser', S.dev);
    } else {
      await liff.init({ liffId: S.cfg.liffId });
      if (!liff.isLoggedIn()) return liff.login({ redirectUri: location.href });
      S.token = liffToken();
      if (!S.token) return;
    }
    S.me = await GET('/api/me');
    sessionStorage.removeItem('liffRelogin');
    if (!S.me.bound) {
      setTitle('身分綁定', false);
      const st = S.me.binding?.status;
      return fill(view, h('div', { class: 'banner warn' }, st === 'pending'
        ? `已送出綁定申請（員工編號 ${S.me.binding.emp_no}），待後台核准。` : '尚未完成身分綁定。請在「RMC品管系統」官方帳號聊天室輸入您的員工編號，經後台核准後即可使用。'),
      S.dev ? devBar() : null);
    }
    $('#who').textContent = `${S.me.name}・${S.me.roleName}`;
    S.masters = await GET('/api/masters');
    await render();
    flushQueue();
  } catch (e) {
    if (/^token_(expired|invalid)$/.test(e.code) && !S.dev && liffRelogin()) return;
    fill(view, h('div', { class: 'banner ng' }, '無法載入：' + e.message));
  }
})();
