-- RMC品管 LINE 系統（第一階段）資料庫結構
-- Cloud SQL for PostgreSQL 15+，區域 asia-east1
-- 原則：作業紀錄不可刪除，只能作廢（voided）並註明原因；所有修改寫入 audit_log。

BEGIN;

-- ───────────── 主檔 ─────────────
CREATE TABLE IF NOT EXISTS employee (
  emp_no        VARCHAR(20) PRIMARY KEY,           -- 員工編號
  name          VARCHAR(40) NOT NULL,
  role          VARCHAR(20) NOT NULL CHECK (role IN
                ('qc','driver','mixer','dispatch','sales','qc_manager','executive')),
  is_admin      BOOLEAN NOT NULL DEFAULT false,    -- 可使用網頁後台的主檔／設定功能
  phone         VARCHAR(20),
  active        BOOLEAN NOT NULL DEFAULT true,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- LINE 綁定（同一 Provider 下的 userId）
CREATE TABLE IF NOT EXISTS line_binding (
  line_user_id  VARCHAR(40) PRIMARY KEY,
  emp_no        VARCHAR(20) REFERENCES employee(emp_no),
  display_name  VARCHAR(80),
  status        VARCHAR(10) NOT NULL DEFAULT 'pending'
                CHECK (status IN ('pending','active','rejected','revoked')),
  requested_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  approved_by   VARCHAR(20),
  approved_at   TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS line_binding_active_emp
  ON line_binding(emp_no) WHERE status = 'active';

CREATE TABLE IF NOT EXISTS customer (
  code          VARCHAR(20) PRIMARY KEY,
  name          VARCHAR(80) NOT NULL,
  sales_emp_no  VARCHAR(20) REFERENCES employee(emp_no),  -- 負責業務
  active        BOOLEAN NOT NULL DEFAULT true
);

CREATE TABLE IF NOT EXISTS site (
  code          VARCHAR(20) PRIMARY KEY,
  name          VARCHAR(80) NOT NULL,
  customer_code VARCHAR(20) REFERENCES customer(code),
  address       VARCHAR(160),
  -- 依工地覆寫判定標準（待決事項，可留空）
  temp_max      NUMERIC(4,1),
  active        BOOLEAN NOT NULL DEFAULT true
);

CREATE TABLE IF NOT EXISTS truck (
  truck_no      VARCHAR(10) PRIMARY KEY,
  driver_emp_no VARCHAR(20) REFERENCES employee(emp_no),
  active        BOOLEAN NOT NULL DEFAULT true
);

CREATE TABLE IF NOT EXISTS mix_design (
  code          VARCHAR(20) PRIMARY KEY,
  strength      INTEGER,                          -- 設計強度 kgf/cm²
  slump_design  NUMERIC(4,1),                     -- 設計坍度 cm（SCC 可為空）
  is_scc        BOOLEAN NOT NULL DEFAULT false,   -- 自充填混凝土
  flow_design   INTEGER,                          -- 設計坍流度 mm
  is_rc         BOOLEAN NOT NULL DEFAULT true,    -- 鋼筋混凝土（氯離子 0.15）
  note          VARCHAR(120),
  active        BOOLEAN NOT NULL DEFAULT true
);

-- 出貨單（第一階段由 Excel 匯入或後台建立）
CREATE TABLE IF NOT EXISTS shipment (
  ship_no       VARCHAR(20) PRIMARY KEY,
  ship_date     DATE NOT NULL,
  truck_no      VARCHAR(10) REFERENCES truck(truck_no),
  mix_code      VARCHAR(20) REFERENCES mix_design(code),
  customer_code VARCHAR(20) REFERENCES customer(code),
  site_code     VARCHAR(20) REFERENCES site(code),
  volume_m3     NUMERIC(5,1),
  created_by    VARCHAR(20),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS shipment_date ON shipment(ship_date);
-- 出貨清單改用 ERP 匯出格式：一張單號可出多車，車號改記在各筆檢測、回報、調整紀錄（truck_no 只供舊資料使用）
ALTER TABLE shipment ADD COLUMN IF NOT EXISTS order_no TEXT;               -- 訂單單號
ALTER TABLE shipment ADD COLUMN IF NOT EXISTS strength TEXT;               -- 強度代號，例如 210 II
ALTER TABLE shipment ADD COLUMN IF NOT EXISTS address TEXT;                -- 送貨地址（含現場聯絡電話）
ALTER TABLE shipment ADD COLUMN IF NOT EXISTS slump_design NUMERIC(4,1);   -- 訂單坍度，優先於配比主檔
ALTER TABLE shipment ADD COLUMN IF NOT EXISTS agg_size TEXT;               -- 骨材

-- ───────────── 作業紀錄 ─────────────
CREATE TABLE IF NOT EXISTS qc_inspection (        -- 出廠檢測
  id            BIGSERIAL PRIMARY KEY,
  ship_no       VARCHAR(20) NOT NULL REFERENCES shipment(ship_no),
  truck_no      VARCHAR(10) NOT NULL,
  mix_code      VARCHAR(20) NOT NULL,
  slump_design  NUMERIC(4,1),
  slump_design_changed BOOLEAN NOT NULL DEFAULT false, -- 設計坍度被修改
  slump_actual  NUMERIC(4,1),
  flow_design   INTEGER,
  flow_actual   INTEGER,                         -- 坍流度 mm
  temp_c        NUMERIC(4,1) NOT NULL,
  chloride      NUMERIC(5,3) NOT NULL,           -- kg/m3
  judge_detail  JSONB NOT NULL,                  -- 各項判定結果與當時標準
  result        VARCHAR(10) NOT NULL CHECK (result IN ('合格','待決定','放行','退回')),
  decided_by    VARCHAR(20),
  decided_at    TIMESTAMPTZ,
  retest_of     BIGINT REFERENCES qc_inspection(id),  -- 重新檢測時連結原紀錄
  adjust_note   TEXT,                            -- 拌合人員登錄的調整內容
  adjusted_by   VARCHAR(20),
  adjusted_at   TIMESTAMPTZ,
  dispatch_note TEXT,                            -- 調度：已安排補車／改派
  dispatch_by   VARCHAR(20),
  dispatch_at   TIMESTAMPTZ,
  inspector     VARCHAR(20) NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  voided        BOOLEAN NOT NULL DEFAULT false,
  void_reason   TEXT
);
-- 主管電話決定的事後補登（系統或網路故障時，不合格車輛以電話請品管主管決定）
ALTER TABLE qc_inspection ADD COLUMN IF NOT EXISTS decide_channel VARCHAR(4)
  CHECK (decide_channel IN ('LINE','電話'));          -- 決定方式
ALTER TABLE qc_inspection ADD COLUMN IF NOT EXISTS phone_reason TEXT;          -- 改用電話的原因
ALTER TABLE qc_inspection ADD COLUMN IF NOT EXISTS phone_recorded_by VARCHAR(20); -- 補登人
ALTER TABLE qc_inspection ADD COLUMN IF NOT EXISTS phone_recorded_at TIMESTAMPTZ;
ALTER TABLE qc_inspection ADD COLUMN IF NOT EXISTS phone_confirmed_by VARCHAR(20); -- 主管確認
ALTER TABLE qc_inspection ADD COLUMN IF NOT EXISTS phone_confirmed_at TIMESTAMPTZ;
-- 出廠檢測事後補登：created_at 記實際檢測時間，entered_at 記實際輸入時間
ALTER TABLE qc_inspection ADD COLUMN IF NOT EXISTS late_entry BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE qc_inspection ADD COLUMN IF NOT EXISTS entered_at TIMESTAMPTZ;
-- 同一出貨單、同一車號的第幾車次
ALTER TABLE qc_inspection ADD COLUMN IF NOT EXISTS trip_no INTEGER NOT NULL DEFAULT 1;
DO $$ BEGIN
  ALTER TABLE qc_inspection ADD CONSTRAINT qc_inspection_phone_reason
    CHECK (decide_channel IS DISTINCT FROM '電話' OR (phone_reason IS NOT NULL AND phone_recorded_by IS NOT NULL));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE INDEX IF NOT EXISTS qc_inspection_ship ON qc_inspection(ship_no);
CREATE INDEX IF NOT EXISTS qc_inspection_created ON qc_inspection(created_at);

CREATE TABLE IF NOT EXISTS site_report (           -- 現場回報
  id            BIGSERIAL PRIMARY KEY,
  ship_no       VARCHAR(20) NOT NULL REFERENCES shipment(ship_no),
  pour_location VARCHAR(40) NOT NULL,            -- 澆置位置
  category      VARCHAR(10) NOT NULL CHECK (category IN
                ('正常','等候過久','要求加水','坍度不符','泵送問題','其他')),
  field_slump   NUMERIC(5,1),                    -- 現場實測坍度（坍度不符時填寫）
  water_requester VARCHAR(40),                   -- 要求加水者
  description   TEXT,
  gps_lat       NUMERIC(9,6),
  gps_lng       NUMERIC(9,6),
  reporter      VARCHAR(20) NOT NULL,
  late_entry    BOOLEAN NOT NULL DEFAULT false,  -- 事後補登
  occurred_at   TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  voided        BOOLEAN NOT NULL DEFAULT false,
  void_reason   TEXT,
  CHECK (category <> '要求加水' OR (water_requester IS NOT NULL AND water_requester <> '')),
  CHECK (category <> '坍度不符' OR field_slump IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS site_report_ship ON site_report(ship_no);
ALTER TABLE site_report ADD COLUMN IF NOT EXISTS truck_no VARCHAR(10);
UPDATE site_report r SET truck_no = s.truck_no FROM shipment s
 WHERE s.ship_no = r.ship_no AND r.truck_no IS NULL AND s.truck_no IS NOT NULL;

CREATE TABLE IF NOT EXISTS slump_adjust (          -- 坍度調整申請
  id            BIGSERIAL PRIMARY KEY,
  ship_no       VARCHAR(20) NOT NULL REFERENCES shipment(ship_no),
  site_report_id BIGINT REFERENCES site_report(id),
  applicant     VARCHAR(20) NOT NULL,            -- 申請人（業務或品管人員）
  field_slump   NUMERIC(5,1) NOT NULL,           -- 現場實測坍度（cm）或坍流度（mm）
  source        VARCHAR(20) NOT NULL,            -- 要求來源（本公司人員判斷）
  reason        VARCHAR(12) NOT NULL CHECK (reason IN ('坍度損失','施工需要放大坍度')),
  target_slump  NUMERIC(5,1) NOT NULL,           -- 目標坍度，不受出廠允差限制
  suggest_method VARCHAR(20),
  note          TEXT NOT NULL,
  status        VARCHAR(6) NOT NULL DEFAULT '待認可'
                CHECK (status IN ('待認可','已認可','駁回','已執行')),
  approved_by   VARCHAR(20),                     -- 品管主管或代理人
  approved_at   TIMESTAMPTZ,
  reject_reason TEXT,
  operator      VARCHAR(20),                     -- 執行的拌合人員
  method        VARCHAR(20) CHECK (method IN ('現場加強塑劑','回廠調整','未調整退回')),
  dose_l        NUMERIC(4,1),                    -- 藥劑添加量（L）
  after_slump   NUMERIC(5,1),                    -- 調整後坍度
  exec_note     TEXT,
  executed_at   TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  voided        BOOLEAN NOT NULL DEFAULT false,
  void_reason   TEXT,
  CHECK (status <> '已執行' OR approved_by IS NOT NULL)
);
ALTER TABLE slump_adjust ADD COLUMN IF NOT EXISTS truck_no VARCHAR(10);
UPDATE slump_adjust a SET truck_no = s.truck_no FROM shipment s
 WHERE s.ship_no = a.ship_no AND a.truck_no IS NULL AND s.truck_no IS NOT NULL;

CREATE TABLE IF NOT EXISTS complaint (             -- 客訴
  id            BIGSERIAL PRIMARY KEY,
  complaint_no  VARCHAR(20) NOT NULL UNIQUE,     -- C-YYYYMMDD-NNN
  complainant   VARCHAR(40) NOT NULL,            -- 提訴人
  phone         VARCHAR(20),
  customer_code VARCHAR(20) REFERENCES customer(code),
  category      VARCHAR(10) NOT NULL CHECK (category IN
                ('裂縫','強度不足','坍度不符','坍度調整要求','送貨延遲','數量不足','服務態度','現場加水','其他')),
  description   TEXT NOT NULL,
  from_site_report BIGINT REFERENCES site_report(id),
  status        VARCHAR(6) NOT NULL DEFAULT '登錄'
                CHECK (status IN ('登錄','指派','處理中','待覆核','結案')),
  handler       VARCHAR(20),                     -- 處理人
  assigned_at   TIMESTAMPTZ,
  last_update_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  closed_by     VARCHAR(20),
  closed_date   DATE,
  registered_by VARCHAR(20) NOT NULL,            -- 登錄的業務
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  voided        BOOLEAN NOT NULL DEFAULT false,
  void_reason   TEXT
);

CREATE TABLE IF NOT EXISTS complaint_ship (        -- 客訴關聯出貨單（可多筆）
  complaint_id  BIGINT NOT NULL REFERENCES complaint(id),
  ship_no       VARCHAR(20) NOT NULL REFERENCES shipment(ship_no),
  PRIMARY KEY (complaint_id, ship_no)
);

CREATE TABLE IF NOT EXISTS complaint_note (        -- 處理情形，可多次補記
  id            BIGSERIAL PRIMARY KEY,
  complaint_id  BIGINT NOT NULL REFERENCES complaint(id),
  note          TEXT NOT NULL,
  author        VARCHAR(20) NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS photo (
  id            BIGSERIAL PRIMARY KEY,
  record_type   VARCHAR(20) NOT NULL,            -- inspection / site_report / slump_adjust / complaint
  record_id     BIGINT,                          -- 先上傳後綁定
  path          TEXT NOT NULL,                   -- Cloud Storage 物件路徑
  tag           VARCHAR(20),                     -- 坍度試驗 / 氯離子讀數 / 調整後 …
  uploaded_by   VARCHAR(20) NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS photo_record ON photo(record_type, record_id);

-- ───────────── 系統 ─────────────
CREATE TABLE IF NOT EXISTS setting (
  key           VARCHAR(40) PRIMARY KEY,
  value         JSONB NOT NULL,
  updated_by    VARCHAR(20),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS audit_log (             -- 操作紀錄（修改歷程）
  id            BIGSERIAL PRIMARY KEY,
  table_name    VARCHAR(30) NOT NULL,
  record_id     VARCHAR(40) NOT NULL,
  action        VARCHAR(20) NOT NULL,            -- insert / update / void / decide …
  actor         VARCHAR(40) NOT NULL,
  before_data   JSONB,
  after_data    JSONB,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS audit_log_record ON audit_log(table_name, record_id);

CREATE TABLE IF NOT EXISTS push_log (              -- 推播則數統計（方案控管）
  id            BIGSERIAL PRIMARY KEY,
  target        VARCHAR(40) NOT NULL,
  event         VARCHAR(30) NOT NULL,
  msg_count     INTEGER NOT NULL,                -- 依群組人數計算
  ok            BOOLEAN NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS notify_flag (           -- 避免重複通知（如當日第 2 車不合格）
  key           VARCHAR(80) PRIMARY KEY,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 紀錄不可刪除（ISO 9001 品質紀錄）
CREATE OR REPLACE FUNCTION forbid_delete() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION '品質紀錄不可刪除，請改用作廢（表 %）', TG_TABLE_NAME;
END $$ LANGUAGE plpgsql;

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['qc_inspection','site_report','slump_adjust','complaint',
                           'complaint_note','complaint_ship','photo','audit_log']
  LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS no_delete ON %I', t);
    EXECUTE format('CREATE TRIGGER no_delete BEFORE DELETE ON %I
                    FOR EACH ROW EXECUTE FUNCTION forbid_delete()', t);
  END LOOP;
END $$;

COMMIT;
