-- Stage 2 rehearsal ONLY. Run on an isolated synthetic payroll database.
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
