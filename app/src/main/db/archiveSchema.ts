import type { DatabaseConnection } from './connection'

// 仅由统一库初始化调用。原件不入库，复核版本与绑定只在归档机留存。
// 不设置 user_version，避免与工资、报账的迁移状态冲突。
export function ensureArchiveSchema(database: DatabaseConnection): void {
  database.transaction(() => database.exec(archiveSchemaSql))()
}

const archiveSchemaSql = `
-- Every relationship includes unit_id. A local unit represents one school in this instance.
CREATE TABLE IF NOT EXISTS archive_units(
  unit_id TEXT PRIMARY KEY NOT NULL, unit_key TEXT NOT NULL UNIQUE,
  school_uid TEXT UNIQUE, CHECK(length(trim(unit_key))>0)
);
CREATE TABLE IF NOT EXISTS archive_people(
  unit_id TEXT NOT NULL REFERENCES archive_units, person_id TEXT NOT NULL,
  archive_no TEXT NOT NULL, person_uid TEXT,
  PRIMARY KEY(unit_id,person_id), UNIQUE(unit_id,archive_no), UNIQUE(unit_id,person_uid)
);
CREATE TABLE IF NOT EXISTS archive_positions(
  unit_id TEXT NOT NULL, position_id TEXT NOT NULL, person_id TEXT NOT NULL,
  historical_name TEXT NOT NULL, personnel_no TEXT NOT NULL,
  first_month INTEGER NOT NULL, last_month INTEGER,
  PRIMARY KEY(unit_id,position_id),
  FOREIGN KEY(unit_id,person_id) REFERENCES archive_people,
  CHECK(first_month BETWEEN 190001 AND 999912 AND first_month%100 BETWEEN 1 AND 12),
  CHECK(last_month IS NULL OR (last_month BETWEEN first_month AND 999912 AND last_month%100 BETWEEN 1 AND 12))
);
CREATE TRIGGER IF NOT EXISTS archive_position_insert BEFORE INSERT ON archive_positions
WHEN EXISTS(SELECT 1 FROM archive_positions p WHERE p.unit_id=NEW.unit_id
  AND p.person_id=NEW.person_id AND p.first_month<=coalesce(NEW.last_month,999912)
  AND NEW.first_month<=coalesce(p.last_month,999912))
BEGIN SELECT RAISE(ABORT,'overlapping position'); END;
CREATE TRIGGER IF NOT EXISTS archive_position_update BEFORE UPDATE ON archive_positions
WHEN EXISTS(SELECT 1 FROM archive_positions p WHERE p.rowid<>OLD.rowid AND p.unit_id=NEW.unit_id
  AND p.person_id=NEW.person_id AND p.first_month<=coalesce(NEW.last_month,999912)
  AND NEW.first_month<=coalesce(p.last_month,999912))
BEGIN SELECT RAISE(ABORT,'overlapping position'); END;
CREATE TABLE IF NOT EXISTS archive_files(
  unit_id TEXT NOT NULL REFERENCES archive_units, file_id TEXT NOT NULL,
  sha256 TEXT NOT NULL CHECK(length(sha256)=64 AND sha256 NOT GLOB '*[^0-9a-f]*'),
  byte_length INTEGER NOT NULL CHECK(byte_length>0),
  PRIMARY KEY(unit_id,file_id), UNIQUE(unit_id,sha256)
);
CREATE TABLE IF NOT EXISTS archive_pages(
  unit_id TEXT NOT NULL, page_id TEXT NOT NULL, file_id TEXT NOT NULL,
  batch_id TEXT NOT NULL, page_no INTEGER NOT NULL CHECK(page_no>0),
  PRIMARY KEY(unit_id,page_id), UNIQUE(unit_id,batch_id,page_no),
  FOREIGN KEY(unit_id,file_id) REFERENCES archive_files
);
CREATE TABLE IF NOT EXISTS archive_runs(
  unit_id TEXT NOT NULL, page_id TEXT NOT NULL, run_id TEXT NOT NULL,
  engine TEXT NOT NULL, template TEXT NOT NULL, rotation INTEGER NOT NULL CHECK(rotation BETWEEN 0 AND 3),
  PRIMARY KEY(unit_id,page_id,run_id),
  FOREIGN KEY(unit_id,page_id) REFERENCES archive_pages
);
-- Stable logical row IDs are issued by the host, never inferred from OCR line numbers.
CREATE TABLE IF NOT EXISTS archive_rows(
  unit_id TEXT NOT NULL, page_id TEXT NOT NULL, row_id TEXT NOT NULL, run_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('main','continuation','unknown')),
  raw_json TEXT NOT NULL CHECK(json_valid(raw_json)),
  PRIMARY KEY(unit_id,page_id,row_id,run_id),
  FOREIGN KEY(unit_id,page_id,run_id) REFERENCES archive_runs
);
CREATE TABLE IF NOT EXISTS archive_revisions(
  unit_id TEXT NOT NULL, page_id TEXT NOT NULL, row_id TEXT NOT NULL, revision INTEGER NOT NULL CHECK(revision>0),
  run_id TEXT NOT NULL, reviewed_json TEXT NOT NULL CHECK(json_valid(reviewed_json)),
  reviewer TEXT NOT NULL CHECK(length(trim(reviewer))>0), reviewed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY(unit_id,page_id,row_id,revision),
  FOREIGN KEY(unit_id,page_id,row_id,run_id) REFERENCES archive_rows
);
CREATE TABLE IF NOT EXISTS archive_bindings(
  unit_id TEXT NOT NULL, binding_id TEXT NOT NULL, page_id TEXT NOT NULL, row_id TEXT NOT NULL,
  revision INTEGER NOT NULL, person_id TEXT NOT NULL,
  confirmed_by TEXT NOT NULL CHECK(length(trim(confirmed_by))>0),
  confirmed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, revoked_at TEXT, reason TEXT,
  PRIMARY KEY(unit_id,binding_id),
  FOREIGN KEY(unit_id,page_id,row_id,revision) REFERENCES archive_revisions,
  FOREIGN KEY(unit_id,person_id) REFERENCES archive_people,
  CHECK(revoked_at IS NULL OR length(trim(coalesce(reason,'')))>0)
);
CREATE UNIQUE INDEX IF NOT EXISTS archive_one_active_binding
  ON archive_bindings(unit_id,page_id,row_id) WHERE revoked_at IS NULL;
CREATE TRIGGER IF NOT EXISTS archive_binding_review BEFORE INSERT ON archive_bindings
WHEN NOT EXISTS(
 SELECT 1 FROM archive_revisions v JOIN archive_rows r USING(unit_id,page_id,row_id,run_id)
 WHERE v.unit_id=NEW.unit_id AND v.page_id=NEW.page_id AND v.row_id=NEW.row_id
 AND v.revision=NEW.revision AND r.kind='main'
 AND NOT EXISTS(SELECT 1 FROM archive_revisions newer
 WHERE newer.unit_id=v.unit_id AND newer.page_id=v.page_id AND newer.row_id=v.row_id AND newer.revision>v.revision)
)
BEGIN SELECT RAISE(ABORT,'requires current reviewed main row'); END;
CREATE TRIGGER IF NOT EXISTS archive_binding_revoke_only BEFORE UPDATE ON archive_bindings
WHEN OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL OR
 (NEW.unit_id,NEW.binding_id,NEW.page_id,NEW.row_id,NEW.revision,NEW.person_id,NEW.confirmed_by,NEW.confirmed_at)
 IS NOT (OLD.unit_id,OLD.binding_id,OLD.page_id,OLD.row_id,OLD.revision,OLD.person_id,OLD.confirmed_by,OLD.confirmed_at)
BEGIN SELECT RAISE(ABORT,'revoke only'); END;
CREATE TRIGGER IF NOT EXISTS archive_revision_guard BEFORE INSERT ON archive_revisions
WHEN EXISTS(SELECT 1 FROM archive_bindings b WHERE b.unit_id=NEW.unit_id AND b.page_id=NEW.page_id
  AND b.row_id=NEW.row_id AND b.revoked_at IS NULL)
OR NEW.revision<>(SELECT coalesce(max(revision),0)+1 FROM archive_revisions
  WHERE unit_id=NEW.unit_id AND page_id=NEW.page_id AND row_id=NEW.row_id)
BEGIN SELECT RAISE(ABORT,'revoke first or invalid revision'); END;
CREATE TRIGGER IF NOT EXISTS archive_rows_block_UPDATE BEFORE UPDATE ON archive_rows BEGIN SELECT RAISE(ABORT,'immutable'); END;
CREATE TRIGGER IF NOT EXISTS archive_rows_block_DELETE BEFORE DELETE ON archive_rows BEGIN SELECT RAISE(ABORT,'immutable'); END;
CREATE TRIGGER IF NOT EXISTS archive_revisions_block_UPDATE BEFORE UPDATE ON archive_revisions BEGIN SELECT RAISE(ABORT,'immutable'); END;
CREATE TRIGGER IF NOT EXISTS archive_revisions_block_DELETE BEFORE DELETE ON archive_revisions BEGIN SELECT RAISE(ABORT,'immutable'); END;
CREATE TRIGGER IF NOT EXISTS archive_runs_block_UPDATE BEFORE UPDATE ON archive_runs BEGIN SELECT RAISE(ABORT,'immutable'); END;
CREATE TRIGGER IF NOT EXISTS archive_runs_block_DELETE BEFORE DELETE ON archive_runs BEGIN SELECT RAISE(ABORT,'immutable'); END;
CREATE TRIGGER IF NOT EXISTS archive_pages_block_UPDATE BEFORE UPDATE ON archive_pages BEGIN SELECT RAISE(ABORT,'immutable'); END;
CREATE TRIGGER IF NOT EXISTS archive_pages_block_DELETE BEFORE DELETE ON archive_pages BEGIN SELECT RAISE(ABORT,'immutable'); END;
CREATE TRIGGER IF NOT EXISTS archive_files_block_UPDATE BEFORE UPDATE ON archive_files BEGIN SELECT RAISE(ABORT,'immutable'); END;
CREATE TRIGGER IF NOT EXISTS archive_files_block_DELETE BEFORE DELETE ON archive_files BEGIN SELECT RAISE(ABORT,'immutable'); END;
CREATE TRIGGER IF NOT EXISTS archive_bindings_block_DELETE BEFORE DELETE ON archive_bindings BEGIN SELECT RAISE(ABORT,'immutable'); END;

CREATE TABLE IF NOT EXISTS archive_identities(
  unit_id TEXT NOT NULL, identity_id TEXT NOT NULL, person_id TEXT NOT NULL,
  source TEXT NOT NULL CHECK(source IN ('payroll_id_card','alias','hub','manual')),
  identity_hash TEXT NOT NULL CHECK(length(identity_hash)=64 AND identity_hash NOT GLOB '*[^0-9a-f]*'),
  identity_mask TEXT NOT NULL DEFAULT '',
  valid_from INTEGER CHECK(valid_from IS NULL OR (valid_from BETWEEN 190001 AND 999912 AND valid_from%100 BETWEEN 1 AND 12)),
  valid_to INTEGER CHECK(valid_to IS NULL OR (valid_to BETWEEN coalesce(valid_from,190001) AND 999912 AND valid_to%100 BETWEEN 1 AND 12)),
  confirmed_by TEXT NOT NULL CHECK(length(trim(confirmed_by))>0),
  confirmed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  revoked_at TEXT, revoke_reason TEXT,
  PRIMARY KEY(unit_id,identity_id),
  FOREIGN KEY(unit_id,person_id) REFERENCES archive_people,
  CHECK(revoked_at IS NULL OR length(trim(coalesce(revoke_reason,'')))>0)
);
CREATE UNIQUE INDEX IF NOT EXISTS archive_one_active_identity
  ON archive_identities(unit_id,source,identity_hash) WHERE revoked_at IS NULL;
CREATE TRIGGER IF NOT EXISTS archive_identities_revoke_only BEFORE UPDATE ON archive_identities
WHEN OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL OR
  (NEW.unit_id,NEW.identity_id,NEW.person_id,NEW.source,NEW.identity_hash,NEW.identity_mask,NEW.valid_from,NEW.valid_to,NEW.confirmed_by,NEW.confirmed_at)
  IS NOT (OLD.unit_id,OLD.identity_id,OLD.person_id,OLD.source,OLD.identity_hash,OLD.identity_mask,OLD.valid_from,OLD.valid_to,OLD.confirmed_by,OLD.confirmed_at)
BEGIN SELECT RAISE(ABORT,'revoke only'); END;
CREATE TRIGGER IF NOT EXISTS archive_identities_block_DELETE BEFORE DELETE ON archive_identities BEGIN SELECT RAISE(ABORT,'immutable'); END;

-- 资格取得与岗位聘任分开记录；金额按分保存并保留原文；预留中台事件编号与回执状态（可空）。
CREATE TABLE IF NOT EXISTS archive_events(
  unit_id TEXT NOT NULL, event_id TEXT NOT NULL, person_id TEXT NOT NULL,
  event_kind TEXT NOT NULL CHECK(event_kind IN ('qualification','appointment','salary_approval','adjustment','other')),
  approval_date TEXT,
  benefit_month INTEGER CHECK(benefit_month IS NULL OR (benefit_month BETWEEN 190001 AND 999912 AND benefit_month%100 BETWEEN 1 AND 12)),
  pay_month INTEGER CHECK(pay_month IS NULL OR (pay_month BETWEEN 190001 AND 999912 AND pay_month%100 BETWEEN 1 AND 12)),
  backpay_end_month INTEGER CHECK(backpay_end_month IS NULL OR (backpay_end_month BETWEEN 190001 AND 999912 AND backpay_end_month%100 BETWEEN 1 AND 12)),
  amount_cents INTEGER, raw_amount_text TEXT NOT NULL DEFAULT '',
  basis_ref TEXT NOT NULL DEFAULT '', binding_id TEXT,
  recorded_by TEXT NOT NULL CHECK(length(trim(recorded_by))>0),
  recorded_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  revoked_at TEXT, revoke_reason TEXT,
  hub_event_uid TEXT,
  hub_event_version INTEGER CHECK(hub_event_version IS NULL OR hub_event_version>0),
  hub_ack_status TEXT CHECK(hub_ack_status IS NULL OR hub_ack_status IN ('pending','handled','not_applicable','pending_material','needs_review')),
  PRIMARY KEY(unit_id,event_id),
  FOREIGN KEY(unit_id,person_id) REFERENCES archive_people,
  FOREIGN KEY(unit_id,binding_id) REFERENCES archive_bindings,
  CHECK(backpay_end_month IS NULL OR benefit_month IS NULL OR backpay_end_month>=benefit_month),
  CHECK(revoked_at IS NULL OR length(trim(coalesce(revoke_reason,'')))>0),
  CHECK(hub_event_uid IS NULL OR (length(trim(hub_event_uid))>0 AND hub_event_version IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS archive_events_hub_unique
  ON archive_events(unit_id,hub_event_uid,hub_event_version) WHERE hub_event_uid IS NOT NULL;
CREATE TRIGGER IF NOT EXISTS archive_events_revoke_or_ack_only BEFORE UPDATE ON archive_events
WHEN (NEW.unit_id,NEW.event_id,NEW.person_id,NEW.event_kind,NEW.approval_date,NEW.benefit_month,NEW.pay_month,
      NEW.backpay_end_month,NEW.amount_cents,NEW.raw_amount_text,NEW.basis_ref,NEW.binding_id,
      NEW.recorded_by,NEW.recorded_at,NEW.hub_event_uid,NEW.hub_event_version)
  IS NOT (OLD.unit_id,OLD.event_id,OLD.person_id,OLD.event_kind,OLD.approval_date,OLD.benefit_month,OLD.pay_month,
      OLD.backpay_end_month,OLD.amount_cents,OLD.raw_amount_text,OLD.basis_ref,OLD.binding_id,
      OLD.recorded_by,OLD.recorded_at,OLD.hub_event_uid,OLD.hub_event_version)
  OR (OLD.revoked_at IS NOT NULL AND (NEW.revoked_at IS NOT OLD.revoked_at OR NEW.revoke_reason IS NOT OLD.revoke_reason))
  OR (NEW.hub_ack_status IS NOT OLD.hub_ack_status AND OLD.hub_event_uid IS NULL)
BEGIN SELECT RAISE(ABORT,'revoke or hub ack only'); END;
CREATE TRIGGER IF NOT EXISTS archive_events_block_DELETE BEFORE DELETE ON archive_events BEGIN SELECT RAISE(ABORT,'immutable'); END;

CREATE TABLE IF NOT EXISTS archive_jobs(
  unit_id TEXT NOT NULL REFERENCES archive_units, job_id TEXT NOT NULL,
  job_kind TEXT NOT NULL CHECK(job_kind IN ('ocr','batch_import','offline_backup','hub_sync')),
  status TEXT NOT NULL CHECK(status IN ('pending','running','succeeded','failed','cancelled')),
  target_ref TEXT NOT NULL DEFAULT '', engine_version TEXT NOT NULL DEFAULT '',
  payload_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(payload_json)),
  error_message TEXT, attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts>=0),
  idempotency_key TEXT,
  last_seq INTEGER CHECK(last_seq IS NULL OR last_seq>=0),
  created_by TEXT NOT NULL CHECK(length(trim(created_by))>0),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY(unit_id,job_id),
  CHECK(idempotency_key IS NULL OR length(trim(idempotency_key))>0)
);
CREATE UNIQUE INDEX IF NOT EXISTS archive_jobs_idempotency_unique
  ON archive_jobs(unit_id,idempotency_key) WHERE idempotency_key IS NOT NULL;
-- Exact unit/kind/target lookup also supports latest rowid without a temp sort.
CREATE INDEX IF NOT EXISTS idx_archive_jobs_unit_kind_target
  ON archive_jobs(unit_id,job_kind,target_ref);
-- Targeted indexes for person list and single-person detail queries (Batch 4 #14).
CREATE INDEX IF NOT EXISTS idx_archive_positions_unit_person_month
  ON archive_positions(unit_id,person_id,first_month DESC);
CREATE INDEX IF NOT EXISTS idx_archive_bindings_unit_person_active
  ON archive_bindings(unit_id,person_id) WHERE revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_archive_events_unit_person_active
  ON archive_events(unit_id,person_id) WHERE revoked_at IS NULL;

-- 仅记录设备标识与可用性，禁止存入本机绝对路径。
CREATE TABLE IF NOT EXISTS archive_file_locations(
  unit_id TEXT NOT NULL, file_id TEXT NOT NULL,
  device_id TEXT NOT NULL CHECK(length(trim(device_id))>0),
  availability TEXT NOT NULL CHECK(availability IN ('available','missing','corrupted','remote_only')),
  ext TEXT NOT NULL CHECK(ext IN ('jpg','png')),
  verified_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  note TEXT NOT NULL DEFAULT '',
  PRIMARY KEY(unit_id,file_id,device_id),
  FOREIGN KEY(unit_id,file_id) REFERENCES archive_files
);

CREATE TABLE IF NOT EXISTS archive_activity(
  unit_id TEXT NOT NULL REFERENCES archive_units, activity_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK(length(trim(action))>0),
  actor TEXT NOT NULL CHECK(length(trim(actor))>0),
  target_type TEXT NOT NULL CHECK(length(trim(target_type))>0),
  target_id TEXT NOT NULL CHECK(length(trim(target_id))>0),
  basis_ref TEXT NOT NULL DEFAULT '',
  detail_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(detail_json)),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY(unit_id,activity_id)
);
CREATE TRIGGER IF NOT EXISTS archive_activity_block_UPDATE BEFORE UPDATE ON archive_activity BEGIN SELECT RAISE(ABORT,'immutable'); END;
CREATE TRIGGER IF NOT EXISTS archive_activity_block_DELETE BEFORE DELETE ON archive_activity BEGIN SELECT RAISE(ABORT,'immutable'); END;

-- 可随时重建的派生对照索引，不同步、不回写历史工资。
CREATE TABLE IF NOT EXISTS archive_match_index(
  unit_id TEXT NOT NULL,
  period INTEGER NOT NULL CHECK(period BETWEEN 190001 AND 999912 AND period%100 BETWEEN 1 AND 12),
  person_id TEXT NOT NULL,
  category TEXT NOT NULL CHECK(length(trim(category))>0),
  batch_code TEXT NOT NULL DEFAULT '',
  event_id TEXT,
  history_source TEXT NOT NULL CHECK(history_source IN ('integrated','local','unknown')),
  match_status TEXT NOT NULL CHECK(match_status IN ('matched','diff','missing_payroll','missing_archive','pending_review')),
  diff_summary_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(diff_summary_json)),
  rebuilt_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY(unit_id,period,person_id,category,batch_code),
  FOREIGN KEY(unit_id,person_id) REFERENCES archive_people,
  FOREIGN KEY(unit_id,event_id) REFERENCES archive_events
);

-- SQLite 创建触发器时可能不检查引用列。在提交前解析所有必需列，避免同名残表被当成已迁移。
SELECT unit_id,unit_key,school_uid FROM archive_units LIMIT 0;
SELECT unit_id,person_id,archive_no,person_uid FROM archive_people LIMIT 0;
SELECT unit_id,position_id,person_id,historical_name,personnel_no,first_month,last_month FROM archive_positions LIMIT 0;
SELECT unit_id,file_id,sha256,byte_length FROM archive_files LIMIT 0;
SELECT unit_id,page_id,file_id,batch_id,page_no FROM archive_pages LIMIT 0;
SELECT unit_id,page_id,run_id,engine,template,rotation FROM archive_runs LIMIT 0;
SELECT unit_id,page_id,row_id,run_id,kind,raw_json FROM archive_rows LIMIT 0;
SELECT unit_id,page_id,row_id,revision,run_id,reviewed_json,reviewer,reviewed_at FROM archive_revisions LIMIT 0;
SELECT unit_id,binding_id,page_id,row_id,revision,person_id,confirmed_by,confirmed_at,revoked_at,reason FROM archive_bindings LIMIT 0;
SELECT unit_id,identity_id,person_id,source,identity_hash,identity_mask,valid_from,valid_to,confirmed_by,confirmed_at,revoked_at,revoke_reason FROM archive_identities LIMIT 0;
SELECT unit_id,event_id,person_id,event_kind,approval_date,benefit_month,pay_month,backpay_end_month,amount_cents,raw_amount_text,basis_ref,binding_id,recorded_by,recorded_at,revoked_at,revoke_reason,hub_event_uid,hub_event_version,hub_ack_status FROM archive_events LIMIT 0;
SELECT unit_id,job_id,job_kind,status,target_ref,engine_version,payload_json,error_message,attempts,idempotency_key,last_seq,created_by,created_at,updated_at FROM archive_jobs LIMIT 0;
SELECT unit_id,file_id,device_id,availability,ext,verified_at,note FROM archive_file_locations LIMIT 0;
SELECT unit_id,activity_id,action,actor,target_type,target_id,basis_ref,detail_json,created_at FROM archive_activity LIMIT 0;
SELECT unit_id,period,person_id,category,batch_code,event_id,history_source,match_status,diff_summary_json,rebuilt_at FROM archive_match_index LIMIT 0;
`
