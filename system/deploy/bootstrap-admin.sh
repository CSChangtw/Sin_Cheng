#!/usr/bin/env bash
# 建立第一位系統管理者（品管主管），並核准其 LINE 綁定。
# 用法：bash deploy/bootstrap-admin.sh M001 王經理
# 先執行一次建立員工 → 本人用 LINE 加入官方帳號、輸入員工編號 → 再執行一次即完成核准。
set -euo pipefail
[ $# -eq 2 ] || { echo "用法：bash deploy/bootstrap-admin.sh <員工編號> <姓名>"; exit 1; }
PROJECT_ID=${PROJECT_ID:-$(gcloud config get-value project 2>/dev/null)}
URL=$(gcloud run services describe "${SERVICE:-rmc-qcline}" --region asia-east1 --project "$PROJECT_ID" --format='value(status.url)')
SECRET=$(gcloud secrets versions access latest --secret=qc-cron-secret --project "$PROJECT_ID")
python3 -c 'import json,sys; print(json.dumps({"emp_no":sys.argv[1],"name":sys.argv[2]}))' "$1" "$2" | \
  curl -fsS -X POST -H "X-Cron-Secret: $SECRET" -H 'Content-Type: application/json' --data-binary @- "$URL/cron/bootstrap-admin"
echo
