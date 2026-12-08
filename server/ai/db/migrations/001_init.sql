PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS schema_version (
  version    INTEGER PRIMARY KEY,
  applied_at TEXT NOT NULL
) STRICT;

/* ---------- 项目 ---------- */
CREATE TABLE IF NOT EXISTS projects (
  id                  TEXT PRIMARY KEY,
  title               TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 80),
  status              TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived')),
  thumb_file          TEXT,
  doc_version         INTEGER NOT NULL DEFAULT 2,
  current_snapshot_id TEXT,
  current_group_id    TEXT,
  rev                 INTEGER NOT NULL DEFAULT 1,     -- 乐观锁
  created_at          TEXT NOT NULL,
  updated_at          TEXT NOT NULL,
  last_opened_at      TEXT NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS idx_projects_opened ON projects(last_opened_at DESC);

/* ---------- 快照 ---------- */
CREATE TABLE IF NOT EXISTS snapshots (
  id                 TEXT PRIMARY KEY,
  project_id         TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name               TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  kind               TEXT NOT NULL DEFAULT 'manual' CHECK (kind IN ('manual','autosave','checkpoint')),
  origin             TEXT NOT NULL DEFAULT 'web' CHECK (origin IN ('web','import','legacy-migrate')),
  doc_version        INTEGER NOT NULL DEFAULT 2,
  doc_json           TEXT NOT NULL,
  doc_hash           TEXT NOT NULL,                  -- sha256(doc_json)
  doc_bytes          INTEGER NOT NULL,
  thumb_file         TEXT,
  legacy_thumb       TEXT,                           -- 旧 localStorage 的 dataURL（原样保留）
  legacy_snapshot_id TEXT,                           -- 迁移幂等键
  note               TEXT NOT NULL DEFAULT '',
  tags_json          TEXT NOT NULL DEFAULT '[]',
  pinned             INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0,1)),
  summary_json       TEXT NOT NULL DEFAULT '{}',
  created_at         TEXT NOT NULL
) STRICT;
CREATE UNIQUE INDEX IF NOT EXISTS uq_snapshots_legacy ON snapshots(legacy_snapshot_id) WHERE legacy_snapshot_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_snapshots_autosave ON snapshots(project_id, doc_hash, kind) WHERE kind = 'autosave';
CREATE INDEX IF NOT EXISTS idx_snapshots_project ON snapshots(project_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_snapshots_pinned ON snapshots(pinned DESC, created_at DESC);

/* ---------- 图案原文（内容寻址） ---------- */
CREATE TABLE IF NOT EXISTS patterns (
  id         TEXT PRIMARY KEY,
  sha256     TEXT NOT NULL UNIQUE,
  svg_text   TEXT NOT NULL,
  source     TEXT NOT NULL DEFAULT 'local-upload'
             CHECK (source IN ('ai-generate','local-upload','raster-import','builtin-material','region-edit')),
  name       TEXT NOT NULL DEFAULT '',
  asset_id   TEXT,
  bytes      INTEGER NOT NULL,
  created_at TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS snapshot_patterns (
  snapshot_id TEXT NOT NULL REFERENCES snapshots(id) ON DELETE CASCADE,
  z           INTEGER NOT NULL,
  pattern_id  TEXT NOT NULL REFERENCES patterns(id) ON DELETE RESTRICT,
  PRIMARY KEY (snapshot_id, z)
) STRICT;

/* ---------- 素材（图片） ---------- */
CREATE TABLE IF NOT EXISTS assets (
  id            TEXT PRIMARY KEY,
  sha256        TEXT NOT NULL,
  mime          TEXT NOT NULL CHECK (mime IN ('image/jpeg','image/png','image/webp')),
  bytes         INTEGER NOT NULL,
  width         INTEGER NOT NULL DEFAULT 0,
  height        INTEGER NOT NULL DEFAULT 0,
  source        TEXT NOT NULL DEFAULT 'generated'
                CHECK (source IN ('generated','uploaded','builtin','migrated-cache','text-image')),
  file_name     TEXT,                                 -- 相对 data/images
  thumb_file    TEXT,                                 -- 相对 data/thumbs
  file_state    TEXT NOT NULL DEFAULT 'ok' CHECK (file_state IN ('ok','expired','missing')),
  hidden        INTEGER NOT NULL DEFAULT 0 CHECK (hidden IN (0,1)),
  generation_id TEXT,
  created_at    TEXT NOT NULL
) STRICT;
CREATE UNIQUE INDEX IF NOT EXISTS uq_assets_sha ON assets(sha256) WHERE source NOT IN ('text-image');
CREATE INDEX IF NOT EXISTS idx_assets_created ON assets(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_assets_gen ON assets(generation_id);

/* ---------- 幂等 ---------- */
CREATE TABLE IF NOT EXISTS idempotency_keys (
  key         TEXT PRIMARY KEY,
  method      TEXT NOT NULL,
  path        TEXT NOT NULL,
  status      INTEGER NOT NULL,
  body_json   TEXT NOT NULL,
  created_at  TEXT NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS idx_idem_created ON idempotency_keys(created_at);

/* ---------- 生成批次分组 ---------- */
CREATE TABLE IF NOT EXISTS image_groups (
  id          TEXT PRIMARY KEY,                       -- 'grp_...'
  project_id  TEXT,
  user_prompt TEXT NOT NULL DEFAULT '',
  detail      TEXT NOT NULL DEFAULT 'standard',
  count       INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS idx_groups_created ON image_groups(created_at DESC);
