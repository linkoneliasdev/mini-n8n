-- Sessões (memória por contato/conversa) usadas pelo nó "Sessão".
-- key: "wf:<id do fluxo>:<chave>" (só daquele fluxo) ou "g:<chave>" (compartilhada entre fluxos)
CREATE TABLE IF NOT EXISTS sessions (
  key         TEXT PRIMARY KEY,
  workflow_id INTEGER REFERENCES workflows(id) ON DELETE CASCADE,
  data        JSONB NOT NULL DEFAULT '{}',
  expires_at  TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at) WHERE expires_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_sessions_wf ON sessions(workflow_id);
