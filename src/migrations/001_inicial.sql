-- Estrutura inicial. Usa IF NOT EXISTS para funcionar também em instalações
-- que já tinham as tabelas antes do sistema de migrations existir.
CREATE TABLE IF NOT EXISTS workflows (
  id            SERIAL PRIMARY KEY,
  name          TEXT NOT NULL,
  active        BOOLEAN NOT NULL DEFAULT TRUE,
  webhook_token TEXT NOT NULL UNIQUE,
  nodes         JSONB NOT NULL DEFAULT '[]',
  edges         JSONB NOT NULL DEFAULT '[]',
  variables     JSONB NOT NULL DEFAULT '{}',
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS executions (
  id           SERIAL PRIMARY KEY,
  workflow_id  INTEGER NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
  status       TEXT NOT NULL DEFAULT 'running',
  mode         TEXT NOT NULL DEFAULT 'webhook',
  input        JSONB,
  response     JSONB,
  log          JSONB NOT NULL DEFAULT '[]',
  error        TEXT,
  started_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at  TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_exec_wf ON executions(workflow_id, id DESC);

CREATE TABLE IF NOT EXISTS variables (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
