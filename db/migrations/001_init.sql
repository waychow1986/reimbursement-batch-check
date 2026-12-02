-- 报销明细核对：初始数据模型（编码计划第 4 节）
CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  username text NOT NULL,
  display_name text NOT NULL,
  role text NOT NULL CHECK (role IN ('admin', 'finance')),
  password_hash text NOT NULL,
  must_change_password boolean NOT NULL DEFAULT true,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  failed_attempts int NOT NULL DEFAULT 0,
  locked_until timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_login_at timestamptz NULL
);
CREATE UNIQUE INDEX users_username_lower ON users (lower(username));

CREATE TABLE sessions (
  token_hash text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);
CREATE INDEX sessions_user ON sessions (user_id);

CREATE TABLE category_limits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL UNIQUE,
  limit_amount numeric(12,2) NOT NULL CHECK (limit_amount > 0),
  updated_by uuid NOT NULL REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE uploads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  file_name text NOT NULL,
  uploader_id uuid NOT NULL REFERENCES users(id),
  uploaded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  check_month char(7) NOT NULL,
  status text NOT NULL CHECK (status IN ('queued', 'processing', 'completed', 'failed')),
  replaces_upload_id uuid NULL REFERENCES uploads(id),
  replaced_by_upload_id uuid NULL REFERENCES uploads(id),
  replaced_at timestamptz NULL,
  total_rows int NULL,
  processed_rows int NOT NULL DEFAULT 0,
  problem_rows int NULL,
  issue_counts jsonb NULL,
  limits_snapshot jsonb NULL,
  failure jsonb NULL,
  started_at timestamptz NULL,
  finished_at timestamptz NULL,
  attempts int NOT NULL DEFAULT 0
);
CREATE INDEX uploads_uploaded_at ON uploads (uploaded_at);
CREATE INDEX uploads_check_month ON uploads (check_month);
CREATE INDEX uploads_status ON uploads (status);
CREATE UNIQUE INDEX uploads_one_pending_replacement ON uploads (replaces_upload_id)
  WHERE replaces_upload_id IS NOT NULL AND status <> 'failed';

CREATE TABLE upload_files (
  upload_id uuid PRIMARY KEY REFERENCES uploads(id),
  original bytea NOT NULL,
  annotated bytea NULL
);

CREATE TABLE row_issues (
  upload_id uuid NOT NULL REFERENCES uploads(id),
  row_number int NOT NULL,
  cells jsonb NOT NULL,
  issues jsonb NOT NULL,
  types text[] NOT NULL,
  PRIMARY KEY (upload_id, row_number)
);
CREATE INDEX row_issues_types ON row_issues USING GIN (types);

CREATE TABLE invoice_entries (
  upload_id uuid NOT NULL REFERENCES uploads(id),
  row_number int NOT NULL,
  invoice_norm text NOT NULL
);
CREATE INDEX invoice_entries_norm ON invoice_entries (invoice_norm);
CREATE INDEX invoice_entries_upload ON invoice_entries (upload_id);
