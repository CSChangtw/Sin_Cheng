/* 七種身分的圖文選單定義（圖文選單建立程式、選單圖片產生程式、LIFF 首頁共用）
 * path：LIFF 內的頁面；postback：不開表單、由官方帳號以回覆訊息回應（不計費） */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.QCMenus = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const B = (label, icon, path, extra) => Object.assign({ label, icon, path }, extra || {});
  const MENUS = {
    qc: [
      B('出廠檢測', '🧪', 'inspection', { primary: true }), B('坍度調整申請', '📝', 'adjust'),
      B('現場回報', '📍', 'site-report'), B('今日紀錄', '📋', 'records'),
      B('異常待辦', '⚠️', 'todo'), B('查詢', '🔍', 'search'),
    ],
    driver: [
      B('現場回報', '📍', 'site-report', { primary: true }), B('我的回報紀錄', '📋', 'records'),
      B('今日出貨', '🚚', 'shipments'),
    ],
    mixer: [
      B('待調整', '🔧', 'todo', { primary: true }), B('今日配比', '⚗️', 'mixes'), B('拌合紀錄', '📋', 'records'),
    ],
    dispatch: [
      B('今日出車', '🚚', 'shipments', { primary: true }), B('異常待辦', '⚠️', 'todo'),
      B('查詢', '🔍', 'search'), B('出貨清單匯入', '📥', 'admin:import'),
    ],
    sales: [
      B('客訴登錄', '📝', 'complaint', { primary: true }), B('坍度調整申請', '🧪', 'adjust'),
      B('客訴追蹤', '📂', 'complaints'), B('現場回報查詢', '📍', 'todo'),
    ],
    qc_manager: [
      B('今日彙總', '📊', 'summary', { postback: 'a=menu&v=summary' }), B('待決定', '⚠️', 'todo', { primary: true }),
      B('客訴管理', '📂', 'complaints'), B('查詢', '🔍', 'search'),
      B('品質統計', '📈', 'admin:stats'), B('網頁後台', '🖥️', 'admin:'),
    ],
    executive: [
      B('經營彙總', '📊', 'summary', { primary: true }), B('週報月報', '📈', 'admin:stats'),
      B('重大異常', '🚨', 'todo'), B('客訴總覽', '📂', 'complaints'),
      B('品質趨勢', '📉', 'admin:stats'), B('查詢', '🔍', 'search'),
    ],
  };
  return { MENUS };
});
