-- 示意資料（開發與教育訓練用）。人名、車號、客戶、工地皆為虛構，正式環境請勿匯入。
BEGIN;
-- 以台灣時間計算「今天」（Cloud SQL 預設為 UTC，凌晨 0～8 點會差一天）
SET LOCAL TIME ZONE 'Asia/Taipei';
INSERT INTO employee(emp_no, name, role, is_admin, phone) VALUES
  ('Q001', '陳志明', 'qc', false, NULL),
  ('Q002', '黃建宏', 'qc', false, NULL),
  ('M001', '王經理', 'qc_manager', true, NULL),
  ('M002', '林副理', 'qc_manager', false, NULL),
  ('X001', '李師傅', 'mixer', false, NULL),
  ('D001', '張調度', 'dispatch', false, NULL),
  ('V001', '吳大明', 'driver', false, NULL),
  ('V002', '鄭志強', 'driver', false, NULL),
  ('S001', '劉怡君', 'sales', false, NULL),
  ('T001', '蔡明哲', 'qc', false, NULL),
  ('E001', '周廠長', 'executive', false, NULL),
  ('E002', '許總經理', 'executive', false, NULL)
ON CONFLICT DO NOTHING;

INSERT INTO customer(code, name, sales_emp_no) VALUES
  ('C001', '大成營造', 'S001'), ('C002', '永福建設', 'S001')
ON CONFLICT DO NOTHING;
INSERT INTO site(code, name, customer_code, address) VALUES
  ('W001', '大成 A 案（北屯）', 'C001', '台中市北屯區'),
  ('W002', '永福 B 案（大雅）', 'C002', '台中市大雅區')
ON CONFLICT DO NOTHING;
INSERT INTO truck(truck_no, driver_emp_no) VALUES
  ('KLA-1234', 'V001'), ('KLA-5678', 'V002'), ('KLB-2468', NULL)
ON CONFLICT DO NOTHING;
INSERT INTO mix_design(code, strength, slump_design, is_scc, flow_design, is_rc, note) VALUES
  ('280-15', 280, 15, false, NULL, true, '一般結構'),
  ('210-08', 210, 8, false, NULL, true, '地坪'),
  ('140-04', 140, 4, false, NULL, false, '無筋打底'),
  ('350-SCC', 350, NULL, true, 600, true, '自充填')
ON CONFLICT DO NOTHING;

INSERT INTO shipment(ship_no, ship_date, order_no, mix_code, customer_code, site_code, address, strength, slump_design, agg_size, volume_m3, created_by)
SELECT 'S-' || to_char(CURRENT_DATE, 'MMDD') || '-' || lpad(g::text, 4, '0'), CURRENT_DATE,
       'OR' || to_char(CURRENT_DATE, 'YYMMDD') || lpad((1 + g % 2)::text, 3, '0'),
       (ARRAY['280-15','350-SCC','210-08','280-15','140-04'])[1 + g % 5],
       (ARRAY['C001','C002'])[1 + g % 2], (ARRAY['W001','W002'])[1 + g % 2],
       (ARRAY['台中市北屯區 大成 A 案','台中市大雅區 永福 B 案'])[1 + g % 2],
       (ARRAY['280','350','210','280','140'])[1 + g % 5], (ARRAY[15,NULL,8,15,4])[1 + g % 5], '20', 60, 'seed'
  FROM generate_series(150, 165) g
ON CONFLICT DO NOTHING;
COMMIT;
