/* 出廠檢測判定規則：後端（Node）與表單（瀏覽器）共用同一份程式。
 * 標準值由後台「設定 → 判定標準」維護，此處只有預設值。
 * 坍度允差參考 CNS 3090 分級；坍流度允差為暫定值。正式上線前須由品管主管逐項確認。 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.QCRules = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const DEFAULT_STANDARDS = {
    slumpTiers: [            // 設計坍度上限（含）→ 允差 cm
      { upTo: 5, tol: 1.5 },
      { upTo: 10, tol: 2.5 },
      { upTo: null, tol: 4 },
    ],
    flowTol: 75,             // 坍流度 ±mm（暫定）
    tempMax: 32,             // °C
    chlorideMaxRC: 0.15,     // 鋼筋混凝土 kg/m³
    chlorideMaxPlain: 0.30,  // 無筋混凝土 kg/m³（須確認採用規範）
  };

  function slumpTolerance(design, std) {
    const tiers = (std || DEFAULT_STANDARDS).slumpTiers;
    for (const t of tiers) if (t.upTo == null || design <= t.upTo) return t.tol;
    return tiers[tiers.length - 1].tol;
  }

  function judgeSlump(design, actual, std) {
    return Math.abs(actual - design) <= slumpTolerance(design, std) + 1e-9;
  }

  /**
   * @param {object} m  { isScc, isRc, slumpDesign, slumpActual, flowDesign, flowActual, tempC, chloride, tempMax? }
   * @param {object} std 判定標準（省略時用預設值）
   * @returns {{pass:boolean, items:Array<{key,label,value,limit,pass}>}}
   */
  function judgeInspection(m, std) {
    std = Object.assign({}, DEFAULT_STANDARDS, std || {});
    const items = [];
    const num = (v) => (v === '' || v == null ? NaN : Number(v));

    if (m.isScc) {
      const d = num(m.flowDesign), a = num(m.flowActual);
      const ok = !isNaN(d) && !isNaN(a) && Math.abs(a - d) <= std.flowTol;
      items.push({ key: 'flow', label: '坍流度', value: a, unit: 'mm',
        limit: `${d} ± ${std.flowTol} mm`, range: [d - std.flowTol, d + std.flowTol], pass: ok });
    } else {
      const d = num(m.slumpDesign), a = num(m.slumpActual);
      const tol = isNaN(d) ? NaN : slumpTolerance(d, std);
      const ok = !isNaN(d) && !isNaN(a) && judgeSlump(d, a, std);
      items.push({ key: 'slump', label: '坍度', value: a, unit: 'cm',
        limit: `${d} ± ${tol} cm`, range: [d - tol, d + tol], pass: ok });
    }

    const tMax = m.tempMax != null && m.tempMax !== '' ? Number(m.tempMax) : std.tempMax;
    const t = num(m.tempC);
    items.push({ key: 'temp', label: '溫度', value: t, unit: '°C',
      limit: `≤ ${tMax} °C`, pass: !isNaN(t) && t <= tMax });

    const cMax = m.isRc === false ? std.chlorideMaxPlain : std.chlorideMaxRC;
    const c = num(m.chloride);
    items.push({ key: 'chloride', label: '氯離子', value: c, unit: 'kg/m³',
      limit: `≤ ${cMax} kg/m³`, pass: !isNaN(c) && c <= cMax + 1e-9 });

    return { pass: items.every((i) => i.pass), items };
  }

  return { DEFAULT_STANDARDS, slumpTolerance, judgeSlump, judgeInspection };
});
