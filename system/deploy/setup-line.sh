#!/usr/bin/env bash
# 以已部署的設定建立七種身分的圖文選單（需先在 deploy-gcp.sh 填入 LINE 金鑰與 LIFF ID）。
# 用法：bash deploy/setup-line.sh
set -euo pipefail
cd "$(dirname "$0")/.."
PROJECT_ID=${PROJECT_ID:-$(gcloud config get-value project 2>/dev/null)}
env_of() {
  gcloud run services describe "${SERVICE:-rmc-qcline}" --region asia-east1 --project "$PROJECT_ID" --format=json | \
    python3 -c "import json,sys; d=json.load(sys.stdin)
for e in d['spec']['template']['spec']['containers'][0]['env']:
  if e['name']=='$1': print(e.get('value',''))"
}
export LIFF_ID=$(env_of LIFF_ID) BASE_URL=$(env_of BASE_URL)
export LINE_CHANNEL_ACCESS_TOKEN=$(gcloud secrets versions access latest --secret=qc-line-access-token --project "$PROJECT_ID")
if [ "$LIFF_ID" = PENDING ] || [ "$LINE_CHANNEL_ACCESS_TOKEN" = PENDING ]; then
  echo "尚未設定 LIFF_ID 或 Channel access token，請先以 LINE 金鑰重新執行 deploy/deploy-gcp.sh"; exit 1
fi
[ -d node_modules ] || npm ci --omit=dev --silent
node scripts/setup-richmenus.js
