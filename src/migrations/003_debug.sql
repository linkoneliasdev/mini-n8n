-- Modo debug por fluxo: grava o passo a passo detalhado das execuções (parâmetros resolvidos,
-- requisição enviada pelo HTTP, condições do IF...) e o que foi respondido ao chamador do webhook.
ALTER TABLE workflows  ADD COLUMN IF NOT EXISTS debug BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE executions ADD COLUMN IF NOT EXISTS reply JSONB;
ALTER TABLE executions ADD COLUMN IF NOT EXISTS debug BOOLEAN NOT NULL DEFAULT FALSE;
