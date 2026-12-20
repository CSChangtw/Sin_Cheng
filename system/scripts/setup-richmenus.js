// 建立（或重建）七種身分的圖文選單，並設定 alias「role-<身分>」供系統依身分連結。
// 用法：LINE_CHANNEL_ACCESS_TOKEN=... LIFF_ID=... node scripts/setup-richmenus.js
const fs = require('fs');
const path = require('path');
const config = require('../src/config');
if (!config.channelAccessToken || !config.liffId) {
  console.error('請設定 LINE_CHANNEL_ACCESS_TOKEN 與 LIFF_ID'); process.exit(1);
}
config.dryRunPush = false;
const line = require('../src/line');
const { MENUS } = require('../public/shared/menus');
const layout = require('./richmenu-layout');
const { liffUrl, ROLE_NAMES } = require('../src/util');

function action(b) {
  if (b.postback) return { type: 'postback', label: b.label, data: b.postback, displayText: b.label };
  if (b.path.startsWith('admin:')) {
    const tab = b.path.split(':')[1];
    return { type: 'uri', label: b.label, uri: liffUrl(`admin${tab ? `?tab=${tab}` : ''}`) };
  }
  return { type: 'uri', label: b.label, uri: liffUrl(b.path) };
}

(async () => {
  for (const [role, buttons] of Object.entries(MENUS)) {
    const L = layout(buttons.length);
    const alias = `role-${role.replace('_', '-')}`;
    const { richMenuId } = await line.richMenu.create({
      size: { width: L.width, height: L.height }, selected: true,
      name: `品管-${ROLE_NAMES[role]}`, chatBarText: '品管選單',
      areas: buttons.map((b, i) => ({ bounds: L.cells[i], action: action(b) })),
    });
    await line.richMenu.uploadImage(richMenuId, fs.readFileSync(path.join(__dirname, '..', 'richmenu', `${role}.png`)));
    let old = null;
    try { old = (await line.richMenu.getAlias(alias)).richMenuId; } catch { /* 第一次建立 */ }
    if (old) await line.richMenu.deleteAlias(alias);
    await line.richMenu.createAlias(alias, richMenuId);
    if (old) await line.richMenu.remove(old).catch(() => {});
    console.log(`✔ ${role} → ${richMenuId}（alias ${alias}）`);
  }
  console.log('完成。已綁定的員工請由後台重新核准或修改身分，即會連結新選單；新綁定者自動套用。');
})().catch((e) => { console.error(e.message); process.exit(1); });
