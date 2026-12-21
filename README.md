# 新晟水泥 品管系統 LINE 官方帳號企劃

預拌廠品管系統導入 LINE 官方帳號的網頁企劃書，內含可操作的 LIFF 表單畫面示意：

- 出廠檢測：車號、配比編號、設計坍度、實測坍度、坍流度、溫度、氯離子、照片
- 現場回報：客戶名稱、車號、工地、澆置位置、狀況簡述、照片
- 客訴處理：提訴人、問題簡述、照片、處理情形、處理人、結案日期

線上瀏覽（GitHub Pages）：

- 首頁（各文件入口）：https://cschangtw.github.io/rmc-qcline/
- 企劃書：https://cschangtw.github.io/rmc-qcline/proposal.html
- LINE 模擬示範：https://cschangtw.github.io/rmc-qcline/demo.html
- 部署安裝手冊：https://cschangtw.github.io/rmc-qcline/manual.html
- 使用者操作手冊：https://cschangtw.github.io/rmc-qcline/user-manual.html
- 網頁後台管理者操作手冊：https://cschangtw.github.io/rmc-qcline/admin-manual.html
- 測試環境建置與驗收手冊：https://cschangtw.github.io/rmc-qcline/test-manual.html

也可以直接用瀏覽器開啟 `index.html`（首頁）或 `proposal.html`（企劃書）。圖片都以 base64 內嵌，單一檔案即可傳送或離線開啟。頁面中的單號、車號、客戶、人名皆為示意資料。

## 品管 LINE 系統程式（system/）

依企劃書第 2.5 版開發的第一階段系統（Node.js、Cloud Run、Cloud SQL PostgreSQL、LIFF）：身分綁定、七種身分圖文選單、出廠檢測自動判定與放行／退回、現場回報、坍度調整申請、客訴處理、通知、網頁後台與報表。安裝、測試與部署步驟見 [`system/README.md`](system/README.md)。

## LINE 模擬示範（demo.html）

用瀏覽器開啟 `demo.html`，可以模擬 LINE 官方帳號的實際操作：

- 切換品管人員、拌合人員、司機、調度、業務、品管主管、高層主管七種身分，各有自己的聊天列表與圖文選單；退回時調度安排補車、拌合人員登錄調整內容，高層主管接收重大異常通知與經營彙總
- 填寫出廠檢測、現場回報、客訴表單，在群組通知卡片上按放行、退回、轉成客訴
- 左側「示範腳本」十三個步驟依序帶你走完一輪：不合格退回、調度補車、拌合調整、重新檢測、現場加水、坍度不符回報、坍度調整申請（業務或品管人員）、品管主管認可、拌合人員執行、轉客訴、指派、結案、高層查看彙總
- 坍度調整不受出廠允差限制，以目標坍度為準；申請時選擇買方工程人員、工地主任或監造為要求來源，會改為登錄客訴
- 第二階段車輛 GPS 自動警示模擬：到場、等候過久、出廠超過 90 分鐘
- 手機開啟時，右上角「腳本」按鈕可開啟示範腳本

## 修改與重新產生

- 內容請改 `src/index.html`、`src/demo.html`（圖片以 `%%名稱%%` 代表）。
- `python3 tools/build.py`：把 `assets/shots/` 的圖片轉成 base64，輸出 `index.html` 與 `demo.html`。
- `node tools/shots.js`：重新拍攝手機畫面截圖與解說圖（需 Playwright），之後再執行一次 build。
- `node tools/test-shots.js`：重新產生測試環境建置與驗收手冊的示意圖（`tools/test-mock.html`）與開發模式截圖，需先在本機以開發模式啟動系統（預設 `http://localhost:8097`）。
- 文字標示：專業名詞 `<b class="t">`（寶藍粗體）、重點與注意事項 `<strong class="k">`（橙紅粗體）、連結為紫色、程式碼 `<code>` 為棕色。

## 標誌檔案（assets/）

| 檔案 | 用途 |
|---|---|
| `logo-emblem-original.png` | 圓形立體標誌原檔（2000×2000） |
| `logo-emblem.jpg` | 圓形標誌網頁用縮圖（480×480） |
| `logo-mark-original.jpg` | HC 標誌原檔 |
| `logo-mark.png` | HC 標誌去背透明版 |
| `icon-512.png` | 方形圖標 512×512，可做 LINE 官方帳號大頭貼 |
| `apple-touch-icon.png` | 手機主畫面圖標 180×180 |
| `favicon-64.png` | 網頁分頁圖示 |
