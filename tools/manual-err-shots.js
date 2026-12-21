// 部署安裝手冊「容易卡關的地方」示意圖：node tools/manual-err-shots.js（需 Playwright）
// 來源 tools/manual-mock.html，輸出 assets/shots/mm-err-*.webp、mm-two-sites.webp、mm-liff-*.webp
const { chromium } = require('playwright');
const path = require('path');
const { execFileSync } = require('child_process');
const root = path.resolve(__dirname, '..');
const out = path.join(root, 'assets/shots');
(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1400, height: 1000 }, deviceScaleFactor: 2 });
  await p.goto('file://' + path.join(root, 'tools/manual-mock.html'));
  await p.waitForTimeout(800);
  const ids = ['m-err-project', 'm-err-yn', 'm-err-channel', 'm-two-sites', 'm-liff-consent', 'm-liff-error'];
  for (const id of ids) await p.locator('#' + id).screenshot({ path: `${out}/${id.replace(/^m-/, 'mm-')}.png` });
  await b.close();
  execFileSync('python3', ['-c', `
import os
from PIL import Image
for i in ${JSON.stringify(ids)}:
  f='${out}/'+i.replace('m-','mm-',1)+'.png'; im=Image.open(f).convert('RGB')
  w=540 if 'liff' in i else 1100
  if im.width>w: im=im.resize((w,round(im.height*w/im.width)),Image.LANCZOS)
  im.save(f[:-4]+'.webp',quality=82,method=6); os.remove(f); print(os.path.basename(f[:-4]), im.size)
`], { stdio: 'inherit' });
})().catch((e) => { console.error(e); process.exit(1); });
