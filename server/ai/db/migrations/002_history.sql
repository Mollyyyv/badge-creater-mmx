CREATE TABLE IF NOT EXISTS invocations (
  id              TEXT PRIMARY KEY,
  provider        TEXT NOT NULL DEFAULT '',
  model           TEXT NOT NULL DEFAULT '',
  status          TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running','succeeded','failed')),
  http_status     INTEGER NOT NULL DEFAULT 0,
  elapsed_ms      INTEGER NOT NULL DEFAULT 0,
  error_code      TEXT,
  error_msg       TEXT,
  upstream_raw    TEXT,
  request_ip      TEXT NOT NULL DEFAULT '',
  user_agent      TEXT NOT NULL DEFAULT '',
  created_at      TEXT NOT NULL,
  finished_at     TEXT
) STRICT;
CREATE INDEX IF NOT EXISTS idx_inv_created ON invocations(created_at DESC);

CREATE TABLE IF NOT EXISTS generations (
  id               TEXT PRIMARY KEY,
  invocation_id    TEXT NOT NULL REFERENCES invocations(id) ON DELETE CASCADE,
  workspace_id     TEXT NOT NULL DEFAULT '',
  project_id       TEXT,
  group_id         TEXT NOT NULL DEFAULT '',
  variant_id       TEXT NOT NULL DEFAULT '',
  variant_label    TEXT NOT NULL DEFAULT '',
  axes_json        TEXT NOT NULL DEFAULT '[]',
  user_prompt      TEXT NOT NULL DEFAULT '',
  prompt_used      TEXT NOT NULL DEFAULT '',
  prompt_meta_json TEXT NOT NULL DEFAULT '{}',
  provider         TEXT NOT NULL DEFAULT '',
  model            TEXT NOT NULL DEFAULT '',
  size             TEXT NOT NULL DEFAULT '1024x1024' CHECK (size IN ('1024x1024','2048x2048')),
  is_preferred     INTEGER NOT NULL DEFAULT 0 CHECK (is_preferred IN (0,1)),
  asset_id         TEXT NOT NULL DEFAULT '',
  is_valid         INTEGER,
  color_ratio      REAL NOT NULL DEFAULT 0,
  note             TEXT NOT NULL DEFAULT '',
  width            INTEGER NOT NULL DEFAULT 0,
  height           INTEGER NOT NULL DEFAULT 0,
  hidden           INTEGER NOT NULL DEFAULT 0 CHECK (hidden IN (0,1)),
  created_at       TEXT NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS idx_gen_created ON generations(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_gen_group ON generations(group_id);
CREATE INDEX IF NOT EXISTS idx_gen_project ON generations(project_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_gen_hidden ON generations(hidden, created_at DESC);

CREATE TABLE IF NOT EXISTS invocation_assets (
  invocation_id TEXT NOT NULL REFERENCES invocations(id) ON DELETE CASCADE,
  generation_id TEXT NOT NULL REFERENCES generations(id) ON DELETE CASCADE,
  asset_id      TEXT NOT NULL,
  PRIMARY KEY (invocation_id, generation_id)
) STRICT;

CREATE TABLE IF NOT EXISTS prefs_events (
  id            TEXT PRIMARY KEY,                     -- 'evt_...'（与 prefs.js 事件 id 一致）
  group_id      TEXT NOT NULL DEFAULT '',
  image_id      TEXT NOT NULL DEFAULT '',
  generation_id TEXT,
  chosen_variant TEXT NOT NULL DEFAULT '',
  rejected_json TEXT NOT NULL DEFAULT '[]',
  axes_json     TEXT NOT NULL DEFAULT '[]',
  reset_at      TEXT,
  at            TEXT NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS idx_prefs_events_at ON prefs_events(at DESC);

/* ---------- 审计 ---------- */
CREATE TABLE IF NOT EXISTS audit_log (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  action     TEXT NOT NULL,
  entity     TEXT NOT NULL,
  entity_id  TEXT NOT NULL DEFAULT '',
  detail     TEXT NOT NULL DEFAULT '',
  at         TEXT NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS idx_audit_at ON audit_log(at DESC);
