# RMC品管 LINE 系統（第一階段）

依《品管系統導入 LINE 官方帳號企劃書》第 2.5 版開發。
企劃書：<https://cschangtw.github.io/rmc-qcline/>

LINE 官方帳號負責身分識別、圖文選單與通知。表單資料、照片與判定規則都存在本公司的 Google Cloud 台灣機房（asia-east1）。三種紀錄以**出貨單號**串接。

## 功能對照企劃書

| 企劃書章節 | 實作 |
|---|---|
| 四、使用者與權限 | 加入好友後輸入員工編號 → 後台核准後完成綁定；七種身分各有自己的圖文選單（`public/shared/menus.js`）；API 依身分控管權限 |
| 5.1 出廠檢測 | 一張出貨單可檢測多車，檢測時選車號（同車第二趟勾選「下一車次」）；選擇配比後自動帶出設計坍度；坍度、坍流度（SCC）、溫度、氯離子即時判定（`public/shared/rules.js`，表單與後端用同一份程式）；不合格時推播到群組，附「放行／退回」按鈕；品管主管決定前該車不得出車；退回時通知拌合人員登錄調整內容，調度按「已安排補車」會通知品管人員與司機，品管人員重新檢測的紀錄連結到原紀錄 |
| 5.2 現場回報 | 司機看得到當天所有出貨單，回報時只能選自己的車；選擇狀況類別後通知主要處理人；要求加水時必須拍照並填寫要求人；照片自動加上時間與 GPS 浮水印；沒有網路時先暫存在手機，恢復連線後補送，並標記為補登 |
| 5.3 坍度調整申請 | 業務或品管人員提出申請 → 品管主管或代理人在群組認可 → 拌合人員執行；買方要求時改走客訴；有藥劑上限；「調整後坍度」與照片至少填一項；資料庫限制未經認可不得執行 |
| 5.4 客訴處理 | 客訴編號格式 C-年月日-流水號；可關聯多張出貨單，並帶出出廠數據與照片；現場回報可「轉成客訴」；流程為登錄 → 指派 → 處理中 → 待覆核 → 結案（須品管主管覆核）；逾期每日提醒 |
| 六、通知機制 | 表單送出後以 `liff.sendMessages()` 觸發**不計費的回覆訊息**；群組內的按鈕操作也用回覆訊息；需要有人處理的事件才推播；每次推播都記錄在 `push_log`，可在後台看每月則數 |
| 七、技術規格 | `POST /webhook/line` 以 `X-Line-Signature` 驗證；放行／退回使用 Flex Message postback；LIFF 以 ID Token 驗證身分 |
| 八、資料庫 | Cloud SQL PostgreSQL（`db/schema.sql`）；照片放在不公開的 Cloud Storage 值區，以限時 Signed URL 開啟；紀錄不能刪除（由資料庫觸發器阻擋），只能作廢並註明原因；所有修改都寫入 `audit_log` |
| 九、後台與報表 | 查詢（日期、車號、配比、客戶、工地、品管人員）；統計（依配比、班別、人員的合格率，坍度偏差趨勢，溫度與時段，客訴類別與結案天數）；匯出 Excel；單車紀錄可列印成附照片的 PDF；主檔維護；出貨清單 Excel 匯入；判定標準、代理人、藥劑上限等設定（修改會留紀錄） |
| 每日彙總、週報、重大異常 | 17:00 推播品管彙總給品管主管（也可改成點選單查詢）；每週一推播週報給高層；當日不合格達 2 車、或客訴為強度不足或現場加水時，通知高層主管 |

## 目錄

```
src/
  server.js            Express 入口（Cloud Run）
  routes/webhook.js    LINE Webhook：綁定、送出確認、群組按鈕（postback）
  routes/api.js        LIFF 表單 API
  routes/admin.js      網頁後台 API（查詢、統計、匯出、匯入、主檔、設定、作廢）
  routes/cron.js       Cloud Scheduler 定時工作
  services/            出廠檢測、現場回報、坍度調整、客訴、報表的業務邏輯
  flex.js              Flex Message 卡片
  line.js              Messaging API 用戶端（推播時記錄則數）
public/
  app/                 LIFF 表單（單頁程式，網址路徑決定頁面）
  admin/               網頁後台
  shared/rules.js      判定規則（前後端共用）
  shared/menus.js      七種身分的圖文選單定義
db/schema.sql          資料表、禁止刪除的觸發器
db/seed-demo.sql       示意資料（僅供開發與教育訓練）
richmenu/*.png         圖文選單圖片（npm run richmenu:images 產生）
scripts/               圖文選單建立程式
test/flow.test.js      端對端測試：依企劃書十三個示範步驟逐步驗證
```

## 本機開發

需要 Node.js 20 以上和 PostgreSQL 15 以上。

```bash
npm install
createdb rmc_qcline
export DATABASE_URL=postgres://localhost/rmc_qcline
npm run db:init
npm run db:seed-demo
# 示意員工全部綁定成已核准（只限開發用）
psql "$DATABASE_URL" -c "INSERT INTO line_binding(line_user_id, emp_no, status) SELECT 'U-'||emp_no, emp_no, 'active' FROM employee ON CONFLICT DO NOTHING"
npm run dev
```

開啟 <http://localhost:8080/app/>。開發模式下，畫面上方可切換七種示意身分，不需要 LINE 也能操作完整流程。後台網址是 <http://localhost:8080/app/admin>。

測試（會清空指定的資料庫）：

```bash
createdb qc_test
TEST_DATABASE_URL=postgres://localhost/qc_test npm test
```

## 正式上線步驟

### 1. LINE（企劃書 3.2 節）

`<網域>` 在第一次部署（第 2 部分）完成後才會知道。可以先做步驟 1～3，等部署完成、取得網址後再填 Endpoint 與 Webhook。

1. 以 LINE Business ID 建立官方帳號「RMC品管系統」，並申請認證帳號。
2. 在管理後台啟用 Messaging API，建立 Provider。到 LINE Developers 取得 **Channel secret** 與 **Channel access token**。
3. 在**同一個 Provider** 下建立 LINE Login 頻道，新增 LIFF：
   - Endpoint URL：`https://<網域>/app`
   - Size：Full
   - Scope：`openid`、`profile`、`chat_message.write`（送出確認訊息用）
   - 開啟 Scan QR（掃描送貨單條碼用）
4. Webhook URL 填 `https://<網域>/webhook/line`，啟用 Use webhook。到管理後台關閉「自動回應訊息」與「加入好友的歡迎訊息」。
5. 建立圖文選單：先完成第 2 部分的部署並填入 LINE 金鑰，再執行 `bash deploy/setup-line.sh`。
6. 建立 LINE 群組「品管異常通知」（成員：品管主管、調度、業務），把官方帳號邀請進群組。由品管主管在群組輸入「**設定為品管異常通知群組**」。
   - 須先到官方帳號管理後台「設定 → 帳號設定 → 功能切換」，允許官方帳號加入群組或多人聊天室。

### 2. Google Cloud：一鍵部署（建議）

在 Google Cloud 主控台開啟 **Cloud Shell**（右上角的終端機圖示，已自動登入），執行：

```bash
gcloud config set project <專案 ID>          # 專案須已連結帳單帳戶
git clone https://github.com/CSChangtw/rmc-qcline && cd rmc-qcline/system
bash deploy/deploy-gcp.sh
```

`deploy/deploy-gcp.sh` 會在台灣區域（asia-east1）建立或更新下列資源。可以重複執行，已建立的資源會沿用：

| 資源 | 內容 |
|---|---|
| Cloud SQL | PostgreSQL 16，預設 1 vCPU／3.75 GB；每日備份保留 30 天。試辦期可用 `SQL_TIER=db-g1-small bash deploy/deploy-gcp.sh` 省費用 |
| Cloud Storage | 照片值區 `<專案>-qc-photos`，不公開，只能用限時網址開啟 |
| Secret Manager | 資料庫連線（密碼隨機產生）、LINE 金鑰、定時工作密鑰，皆存放在台灣 |
| Cloud Run | 服務 `rmc-qcline`；啟動時自動建立或更新資料表 |
| Cloud Scheduler | 每日 17:00 彙總、每日 08:00 客訴逾期提醒、每週一 08:00 週報 |

第一次可以先不帶 LINE 金鑰部署，取得網址後再到 LINE Developers 設定 Webhook 與 LIFF。拿到金鑰後，用下面的指令再執行一次：

```bash
LINE_CHANNEL_SECRET=... LINE_CHANNEL_ACCESS_TOKEN=... LINE_LOGIN_CHANNEL_ID=... LIFF_ID=... bash deploy/deploy-gcp.sh
bash deploy/setup-line.sh                     # 建立七種身分的圖文選單
```

要使用公司網域時，在 Cloud Run 設定網域對應，再以 `BASE_URL=https://qc.公司網域.com.tw` 重新執行。也請到「帳單 → 預算與快訊」設定每月預算警示（風險 R5）。在 Cloud Run 上**不可**設定 `DEV_MODE=1`，程式偵測到時會拒絕啟動。

### 3. 第一位管理者

```bash
bash deploy/bootstrap-admin.sh M001 王經理      # 建立員工（品管主管＋系統管理者）
# 本人用 LINE 加入官方帳號，輸入員工編號 M001
bash deploy/bootstrap-admin.sh M001 王經理      # 再執行一次，完成綁定核准
```

之後的員工、車輛、配比、客戶、工地主檔，以及其他人的綁定核准，都在網頁後台 `/app/admin` 操作。依企劃書，管理者至少要設定兩位。

## 上線前須確認（企劃書「十三、待決事項」）

- [ ] **判定標準**：坍度允差參考 CNS 3090 分級，坍流度 ±75 mm 是暫定值，無筋混凝土的氯離子上限 0.30 也是預設值。品管主管須逐項確認後，在後台「設定」修改。
- [ ] 品管主管代理人名單（由廠長核定）與現場強塑劑上限（預設 3 L／車）。
- [x] 每日匯入的出貨清單 Excel 格式：採 ERP 匯出格式（單號、日期、客戶代號、客戶簡稱、訂單單號、配比代號、強度代號、送貨地址、坍度、骨材、數量）。客戶自動建立，配比須先建主檔。
- [ ] 照片保存年限。
- [ ] 是否依工地設定不同的溫度上限（工地主檔已有欄位）。
- [ ] 試辦期間前 2 週和紙本並行，比對判定結果是否一致（企劃書 12.3 節）。

## 第二、三階段預留

- `shipment.ship_no` 和主檔代號已經預留，方便日後串接調度系統、GPS（`dispatch`、`gps_event`）與 ERP。
- 現場回報已記錄 GPS 位置與發生時間。第二階段的電子圍籬事件可以用 `ship_no`、`truck_no` 關聯。
