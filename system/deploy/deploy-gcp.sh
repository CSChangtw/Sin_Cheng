#!/usr/bin/env bash
# RMC品管 LINE 系統：一次部署到 Google Cloud 台灣機房（asia-east1）
# 在 Google Cloud Shell 的 system/ 資料夾執行：  bash deploy/deploy-gcp.sh
# 可重複執行：已建立的資源會略過；取得 LINE 金鑰後再執行一次即可更新。
#
# 可用環境變數（都可省略）：
#   PROJECT_ID              Google Cloud 專案（預設為 gcloud 目前專案）
#   SQL_TIER                資料庫規格，預設 db-custom-1-3840（1 vCPU、3.75 GB，企劃書 8.2）
#                           試辦期可用 db-g1-small（共用核心，較便宜）
#   BASE_URL                正式網址（例如 https://qc.公司網域.com.tw）；省略時用 Cloud Run 網址
#   LINE_CHANNEL_SECRET     Messaging API 的 Channel secret
#   LINE_CHANNEL_ACCESS_TOKEN  Messaging API 的 Channel access token（long-lived）
#   LINE_LOGIN_CHANNEL_ID   LINE Login 頻道 ID
#   LIFF_ID                 LIFF ID
set -euo pipefail

REGION=asia-east1
SERVICE=${SERVICE:-rmc-qcline}   # Cloud Run 服務名稱（決定網址開頭）
SQL_INSTANCE=${SQL_INSTANCE:-rmc-qcline}
DB_NAME=${DB_NAME:-rmc_qcline}
DB_USER=qc_app
SA_NAME=sincheng-qc-run
SQL_TIER=${SQL_TIER:-db-custom-1-3840}

PROJECT_ID=${PROJECT_ID:-$(gcloud config get-value project 2>/dev/null)}
[ -n "$PROJECT_ID" ] || { echo "請先執行 gcloud config set project <專案 ID>"; exit 1; }
cd "$(dirname "$0")/.."
[ -f package.json ] && [ -f db/schema.sql ] || { echo "請在 system/ 資料夾內執行"; exit 1; }

SA="${SA_NAME}@${PROJECT_ID}.iam.gserviceaccount.com"
BUCKET="${PROJECT_ID}-qc-photos"
CONN="${PROJECT_ID}:${REGION}:${SQL_INSTANCE}"
step() { printf '\n\033[1;32m▶ %s\033[0m\n' "$*"; }
rand() { openssl rand -hex "${1:-24}"; }

# 建立或更新密鑰（值為空時：已存在就保留，不存在則先放 PENDING）
put_secret() {
  local name=$1 value=$2
  if ! gcloud secrets describe "$name" --project "$PROJECT_ID" >/dev/null 2>&1; then
    gcloud secrets create "$name" --project "$PROJECT_ID" --replication-policy=user-managed --locations="$REGION" >/dev/null
    printf '%s' "${value:-PENDING}" | gcloud secrets versions add "$name" --project "$PROJECT_ID" --data-file=- >/dev/null
  elif [ -n "$value" ]; then
    printf '%s' "$value" | gcloud secrets versions add "$name" --project "$PROJECT_ID" --data-file=- >/dev/null
  fi
  gcloud secrets add-iam-policy-binding "$name" --project "$PROJECT_ID" \
    --member="serviceAccount:$SA" --role=roles/secretmanager.secretAccessor >/dev/null
}

step "專案 $PROJECT_ID：啟用所需服務（第一次約 1～2 分鐘）"
gcloud services enable run.googleapis.com sqladmin.googleapis.com secretmanager.googleapis.com \
  cloudscheduler.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com \
  storage.googleapis.com iamcredentials.googleapis.com --project "$PROJECT_ID"

# 新專案以預設運算服務帳戶建置原始碼，需要 Cloud Run Builder 權限
PROJECT_NUMBER=$(gcloud projects describe "$PROJECT_ID" --format='value(projectNumber)')
gcloud projects add-iam-policy-binding "$PROJECT_ID" --condition=None \
  --member="serviceAccount:${PROJECT_NUMBER}-compute@developer.gserviceaccount.com" --role=roles/run.builder >/dev/null || true

step "服務帳戶 $SA"
gcloud iam service-accounts describe "$SA" --project "$PROJECT_ID" >/dev/null 2>&1 || \
  gcloud iam service-accounts create "$SA_NAME" --project "$PROJECT_ID" --display-name="品管系統 Cloud Run"
gcloud projects add-iam-policy-binding "$PROJECT_ID" --member="serviceAccount:$SA" --role=roles/cloudsql.client --condition=None >/dev/null
# 產生照片限時網址（Signed URL）需要以自己的身分簽章
gcloud iam service-accounts add-iam-policy-binding "$SA" --project "$PROJECT_ID" \
  --member="serviceAccount:$SA" --role=roles/iam.serviceAccountTokenCreator >/dev/null

step "照片值區 gs://$BUCKET（台灣、不公開）"
gcloud storage buckets describe "gs://$BUCKET" >/dev/null 2>&1 || \
  gcloud storage buckets create "gs://$BUCKET" --project "$PROJECT_ID" --location="$REGION" \
    --uniform-bucket-level-access --public-access-prevention
gcloud storage buckets add-iam-policy-binding "gs://$BUCKET" --member="serviceAccount:$SA" --role=roles/storage.objectAdmin >/dev/null

step "資料庫 Cloud SQL $SQL_INSTANCE（第一次建立約 5～10 分鐘）"
if ! gcloud sql instances describe "$SQL_INSTANCE" --project "$PROJECT_ID" >/dev/null 2>&1; then
  gcloud sql instances create "$SQL_INSTANCE" --project "$PROJECT_ID" --region="$REGION" \
    --database-version=POSTGRES_16 --edition=ENTERPRISE --tier="$SQL_TIER" \
    --storage-type=SSD --storage-size=10 --storage-auto-increase \
    --backup-start-time=18:00 --retained-backups-count=30 \
    --database-flags=timezone=Asia/Taipei
fi
gcloud sql databases describe "$DB_NAME" --instance="$SQL_INSTANCE" --project "$PROJECT_ID" >/dev/null 2>&1 || \
  gcloud sql databases create "$DB_NAME" --instance="$SQL_INSTANCE" --project "$PROJECT_ID"
# 密鑰不存在，或指向別的執行個體／資料庫（例如改過名稱）時，重設資料庫使用者密碼並更新連線字串
CUR_DB_URL=$(gcloud secrets versions access latest --secret=qc-db-url --project "$PROJECT_ID" 2>/dev/null || true)
if [[ "$CUR_DB_URL" != *"@/${DB_NAME}?host=/cloudsql/${CONN}" ]]; then
  DB_PASS=$(rand 20)
  if gcloud sql users list --instance="$SQL_INSTANCE" --project "$PROJECT_ID" --format='value(name)' | grep -qx "$DB_USER"; then
    gcloud sql users set-password "$DB_USER" --instance="$SQL_INSTANCE" --project "$PROJECT_ID" --password="$DB_PASS"
  else
    gcloud sql users create "$DB_USER" --instance="$SQL_INSTANCE" --project "$PROJECT_ID" --password="$DB_PASS"
  fi
  put_secret qc-db-url "postgres://${DB_USER}:${DB_PASS}@/${DB_NAME}?host=/cloudsql/${CONN}"
else
  put_secret qc-db-url ""
fi

step "密鑰（Secret Manager）"
put_secret qc-cron-secret "$(gcloud secrets describe qc-cron-secret --project "$PROJECT_ID" >/dev/null 2>&1 || rand 24)"
put_secret qc-line-channel-secret "${LINE_CHANNEL_SECRET:-}"
put_secret qc-line-access-token "${LINE_CHANNEL_ACCESS_TOKEN:-}"

# 未提供的設定沿用目前服務上的值
current_env() {
  gcloud run services describe "$SERVICE" --region "$REGION" --project "$PROJECT_ID" \
    --format=json 2>/dev/null | python3 -c "import json,sys
try: d=json.load(sys.stdin)
except Exception: sys.exit()
for e in d['spec']['template']['spec']['containers'][0].get('env',[]):
  if e.get('name')=='$1' and 'value' in e: print(e['value'])" || true
}
LIFF_ID=${LIFF_ID:-$(current_env LIFF_ID)}
LINE_LOGIN_CHANNEL_ID=${LINE_LOGIN_CHANNEL_ID:-$(current_env LINE_LOGIN_CHANNEL_ID)}
# LIFF ID 的開頭就是所屬 LINE Login 頻道的 ID；兩者不符時，表單會顯示「LINE 登入驗證失敗」
if [[ -n "${LIFF_ID}" && "${LIFF_ID}" != PENDING && -n "${LINE_LOGIN_CHANNEL_ID}" && "${LINE_LOGIN_CHANNEL_ID}" != PENDING && "${LIFF_ID%%-*}" != "${LINE_LOGIN_CHANNEL_ID}" ]]; then
  echo "  ✘ LINE_LOGIN_CHANNEL_ID（${LINE_LOGIN_CHANNEL_ID}）與 LIFF ID 開頭（${LIFF_ID%%-*}）不同。"
  echo "    請填 LINE Login 頻道（不是 Messaging API 頻道）的 Channel ID，通常就是 LIFF ID 「-」前面那串數字。"
  exit 1
fi
BASE_URL=${BASE_URL:-$(current_env BASE_URL)}

step "部署 Cloud Run 服務 $SERVICE（建置約 3～5 分鐘）"
gcloud run deploy "$SERVICE" --source . --project "$PROJECT_ID" --region "$REGION" \
  --service-account "$SA" --allow-unauthenticated \
  --add-cloudsql-instances "$CONN" \
  --memory 512Mi --cpu 1 --min-instances 0 --max-instances 4 --timeout 60 \
  --set-env-vars "AUTO_MIGRATE=1,GCS_BUCKET=$BUCKET,TZ_NAME=Asia/Taipei,LIFF_ID=${LIFF_ID:-PENDING},LINE_LOGIN_CHANNEL_ID=${LINE_LOGIN_CHANNEL_ID:-PENDING},BASE_URL=${BASE_URL:-PENDING}" \
  --set-secrets "DATABASE_URL=qc-db-url:latest,CRON_SECRET=qc-cron-secret:latest,LINE_CHANNEL_SECRET=qc-line-channel-secret:latest,LINE_CHANNEL_ACCESS_TOKEN=qc-line-access-token:latest"

RUN_URL=$(gcloud run services describe "$SERVICE" --region "$REGION" --project "$PROJECT_ID" --format='value(status.url)')
if [ -z "$BASE_URL" ]; then
  BASE_URL=$RUN_URL
  gcloud run services update "$SERVICE" --region "$REGION" --project "$PROJECT_ID" --update-env-vars "BASE_URL=$BASE_URL" >/dev/null
fi

step "定時工作（Cloud Scheduler，台北時間）"
CRON_SECRET=$(gcloud secrets versions access latest --secret=qc-cron-secret --project "$PROJECT_ID")
job() {
  local name=$1 schedule=$2 path=$3 verb=create
  gcloud scheduler jobs describe "$name" --location "$REGION" --project "$PROJECT_ID" >/dev/null 2>&1 && verb=update
  gcloud scheduler jobs "$verb" http "$name" --location "$REGION" --project "$PROJECT_ID" \
    --schedule "$schedule" --time-zone Asia/Taipei --http-method POST --uri "${RUN_URL}${path}" \
    $( [ $verb = create ] && echo --headers || echo --update-headers ) "X-Cron-Secret=${CRON_SECRET}" >/dev/null
  echo "  ✔ $name  $schedule  $path"
}
job qc-daily-summary     "0 17 * * 1-6" /cron/daily-summary
job qc-complaint-overdue "0 8 * * 1-6"  /cron/complaint-overdue
job qc-weekly-report     "0 8 * * 1"    /cron/weekly-report

step "檢查"
curl -fsS "$RUN_URL/health" >/dev/null && echo "  ✔ 服務正常：$RUN_URL" || echo "  ✘ 服務沒有回應，請到 Cloud Run 的「記錄」查看錯誤"

cat <<MSG

════════════════════ 部署完成 ════════════════════
服務網址      $BASE_URL
網頁後台      $BASE_URL/app/admin

【到 LINE Developers 設定】
  Messaging API → Webhook URL： $BASE_URL/webhook/line （開啟 Use webhook）
  LINE Login → LIFF Endpoint URL： $BASE_URL/app

【尚未填入的 LINE 設定】$( [ -z "${LIFF_ID}${LINE_CHANNEL_SECRET:-}" ] && echo "
  取得後再執行一次（會沿用已建立的資源）：
  LINE_CHANNEL_SECRET=... LINE_CHANNEL_ACCESS_TOKEN=... LINE_LOGIN_CHANNEL_ID=... LIFF_ID=... bash deploy/deploy-gcp.sh" || echo " 無" )

【接著】
  1. 建立圖文選單：bash deploy/setup-line.sh
  2. 建立第一位管理者：bash deploy/bootstrap-admin.sh <員工編號> <姓名>
  3. 在 Billing → Budgets & alerts 設定每月預算警示（建議 4,000 元）
══════════════════════════════════════════════════
MSG
