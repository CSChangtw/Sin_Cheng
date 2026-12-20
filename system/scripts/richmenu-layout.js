// 依按鈕數決定圖文選單版型（LINE 規格：寬 2500，高 1686 或 843）
module.exports = function layout(n) {
  const [cols, rows] = n <= 3 ? [n, 1] : n === 4 ? [2, 2] : [3, 2];
  const width = 2500; const height = rows === 1 ? 843 : 1686;
  const w = Math.floor(width / cols); const h = Math.floor(height / rows);
  return { width, height, cols, rows,
    cells: Array.from({ length: n }, (_, i) => ({ x: (i % cols) * w, y: Math.floor(i / cols) * h,
      width: (i % cols) === cols - 1 ? width - (cols - 1) * w : w, height: Math.floor(i / cols) === rows - 1 ? height - (rows - 1) * h : h })) };
};
