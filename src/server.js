const path = require('path');
const crypto = require('crypto');
const express = require('express');
const config = require('./config');
const db = require('./db');
const engine = require('./engine');
const scheduler = require('./scheduler');
const { resolveString, toText } = require('./expr');

const app = express();
app.set('trust proxy', true);
app.disable('x-powered-by');

// ----------------------------------------------------------------- body do webhook
// Lê o corpo cru e interpreta conforme o content-type, sem nunca falhar
// (JSON inválido chega como texto em $json.body).
const rawBody = express.raw({ type: () => true, limit: '10mb' });
function parseWebhookBody(req) {
  const buf = Buffer.isBuffer(req.body) ? req.body : null;
  if (!buf || !buf.length) return {};
  const text = buf.toString('utf8');
  const ct = String(req.headers['content-type'] || '').toLowerCase();
  if (ct.includes('application/x-www-form-urlencoded')) {
    const out = {};
    for (const [k, v] of new URLSearchParams(text)) {
      if (k in out) out[k] = [].concat(out[k], v); else out[k] = v;
    }
    return out;
  }
  if (ct.includes('json') || /^\s*[\[{]/.test(text)) {
    try { return JSON.parse(text); } catch (_) { return text; }
  }
  if (ct.startsWith('text/') || ct.includes('xml') || !ct) return text;
  return { _binary: true, contentType: ct, size: buf.length, base64: buf.toString('base64') };
}

const newToken = () => crypto.randomBytes(12).toString('hex');
const TOKEN_RE = /^[A-Za-z0-9_-]{3,100}$/;

// ================================================================= WEBHOOK (público)
async function handleWebhook(req, res) {
  const t0 = Date.now();
  try {
    const { rows } = await db.query('SELECT * FROM workflows WHERE webhook_token = $1', [req.params.token]);
    const wf = rows[0];
    if (!wf) return res.status(404).json({ error: 'Webhook não encontrado' });

    const triggerData = {
      method: req.method,
      path: req.params[0] || '',
      headers: req.headers,
      query: req.query,
      body: parseWebhookBody(req),
      ip: req.ip,
      receivedAt: new Date().toISOString(),
    };

    // requisição que não vai executar o fluxo: no modo debug fica registrada mesmo assim
    const reject = (status, body, reason) => {
      if (wf.debug) engine.recordIgnored(wf, triggerData, reason, { status, body, ms: Date.now() - t0, motivo: reason }).catch(() => {});
      return res.status(status).json(body);
    };
    if (!wf.active) return reject(404, { error: 'Fluxo inativo' }, 'Fluxo inativo: a requisição chegou mas o fluxo não foi executado (ligue o "Ativo")');

    const trigger = (wf.nodes || []).find((n) => n.type === 'webhook') || { params: {} };
    const tp = trigger.params || {};
    if (tp.method && tp.method !== 'ANY' && tp.method !== req.method) {
      return reject(405, { error: `Método ${req.method} não permitido. Use ${tp.method}.` }, `Método ${req.method} recusado: o Webhook aceita só ${tp.method}`);
    }

    // chaves de fila / duplicidade calculadas a partir do que chegou (ex: {{ $json.body.telefone }})
    const keyOf = (expr) => {
      if (!expr || !String(expr).trim()) return '';
      try { return toText(resolveString(String(expr), { $json: triggerData, $input: triggerData, $webhook: triggerData, $vars: {} })).trim(); }
      catch (_) { return ''; }
    };
    if (tp.dedupe) {
      const dk = keyOf(tp.dedupeKey);
      if (dk && isDuplicate(`${wf.id}:${dk}`, (parseFloat(tp.dedupeMinutes) || 10) * 60000)) {
        return reject(200, { ok: true, duplicate: true, ignored: 'mensagem repetida' }, `Mensagem repetida ignorada (chave "${dk}" já vista nos últimos ${parseFloat(tp.dedupeMinutes) || 10} min)`);
      }
    }
    const qk = tp.queue ? keyOf(tp.queueKey) : '';
    const exec = await engine.start(wf, triggerData, 'webhook', { lockKey: qk ? `${wf.id}:${qk}` : '' });
    await answer(res, exec, tp.responseMode || 'respondNode', wf.debug ? t0 : null);
  } catch (err) {
    console.error('[webhook]', err);
    if (!res.headersSent) res.status(500).json({ error: err.message });
  }
}

// ----------------------------------------------------------------- duplicadas (memória)
// Guarda as chaves vistas recentemente (ex: id da mensagem do WhatsApp) para ignorar reenvios.
const seen = new Map();
function isDuplicate(key, ttlMs) {
  const now = Date.now();
  if (seen.size > 50000) for (const [k, exp] of seen) if (exp < now) seen.delete(k);
  const exp = seen.get(key);
  if (exp && exp > now) return true;
  seen.set(key, now + ttlMs);
  return false;
}

/**
 * Decide quando e o que responder ao chamador do webhook.
 * debugT0: hora de chegada da requisição quando o fluxo está em modo debug (grava o que foi respondido).
 */
async function answer(res, exec, mode, debugT0) {
  const send = (r, motivo) => {
    if (res.headersSent) return;
    const status = r.status || 200;
    if (debugT0) engine.recordReply(exec.executionId, { status, headers: r.headers || {}, body: r.body ?? null, ms: Date.now() - debugT0, motivo });
    for (const [k, v] of Object.entries(r.headers || {})) res.set(k, v);
    if (r.body === undefined || r.body === null) return res.status(status).end();
    if (typeof r.body === 'string' || typeof r.body === 'number') return res.status(status).send(String(r.body));
    return res.status(status).json(r.body);
  };
  const timeout = new Promise((r) => setTimeout(() => r('timeout'), config.webhookTimeout));

  if (mode === 'immediate') {
    send({ status: 200, body: { ok: true, executionId: exec.executionId } }, 'Resposta imediata (configuração do Webhook)');
    return;
  }

  if (mode === 'lastNode') {
    const result = await Promise.race([exec.done, timeout]);
    if (result === 'timeout') return send({ status: 504, body: { error: 'Tempo limite', executionId: exec.executionId } }, 'Tempo limite do webhook esgotado (o fluxo continuou rodando)');
    if (result.status === 'error') return send({ status: 500, body: { error: result.error, executionId: exec.executionId } }, 'O fluxo terminou com erro');
    return send({ status: 200, body: result.lastOutput }, 'Saída do último nó executado');
  }

  // respondNode (padrão): espera um nó "Responder"; se o fluxo acabar sem ele, devolve a última saída
  const resp = await Promise.race([exec.response, timeout]);
  if (resp === 'timeout') return send({ status: 504, body: { error: 'Tempo limite', executionId: exec.executionId } }, 'Tempo limite do webhook esgotado antes de um nó Responder (o fluxo continuou rodando)');
  if (resp) return send(resp, resp.status === 500 && resp.body && resp.body.node ? `Erro no nó "${resp.body.node}"` : 'Nó Responder');
  const result = await exec.done;
  if (result.status === 'error') return send({ status: 500, body: { error: result.error, executionId: exec.executionId } }, 'O fluxo terminou com erro');
  send({ status: 200, body: result.lastOutput }, 'Nenhum nó Responder executou: devolvida a saída do último nó');
}

app.all(`/${config.webhookPath}/:token`, rawBody, handleWebhook);
app.all(`/${config.webhookPath}/:token/*`, rawBody, handleWebhook);

// ================================================================= HEALTH (público, usado pelo update.sh)
const APP_VERSION = require('../package.json').version;
app.get('/health', async (req, res) => {
  try {
    await db.query('SELECT 1');
    res.json({ ok: true, version: APP_VERSION });
  } catch (err) {
    res.status(503).json({ ok: false, version: APP_VERSION, error: 'banco indisponível' });
  }
});

// ================================================================= AUTH do painel
app.use((req, res, next) => {
  if (!config.adminUser) return next();
  const [type, b64] = (req.headers.authorization || '').split(' ');
  if (type === 'Basic' && b64) {
    const [u, ...rest] = Buffer.from(b64, 'base64').toString().split(':');
    const pw = rest.join(':');
    const ok = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
    if (ok(u, config.adminUser) && ok(pw, config.adminPassword)) return next();
  }
  res.set('WWW-Authenticate', 'Basic realm="mini-n8n"').status(401).send('Autenticação necessária');
});

// ================================================================= API
const api = express.Router();
api.use(express.json({ limit: '10mb' }));
const wrap = (fn) => (req, res) => fn(req, res).catch((err) => {
  console.error('[api]', err);
  res.status(err.status || 500).json({ error: err.message });
});
const httpError = (status, msg) => Object.assign(new Error(msg), { status });

function defaultFlow() {
  const w = { id: 'n_' + newToken().slice(0, 8), type: 'webhook', name: 'Webhook', x: 80, y: 160, params: { method: 'ANY', responseMode: 'respondNode' } };
  const r = { id: 'n_' + newToken().slice(0, 8), type: 'respond', name: 'Responder', x: 420, y: 160, params: { status: 200, body: '{\n  "ok": true,\n  "recebido": "{{ $json.body }}"\n}' } };
  return { nodes: [w, r], edges: [{ from: w.id, fromPort: 'main', to: r.id }] };
}

const withUrl = (wf) => wf && { ...wf, webhook_url: `${config.webhookBase}/${wf.webhook_token}` };

async function getWf(id) {
  const { rows } = await db.query('SELECT * FROM workflows WHERE id=$1', [id]);
  if (!rows[0]) throw httpError(404, 'Fluxo não encontrado');
  return rows[0];
}

api.get('/config', (req, res) => res.json({ publicUrl: config.publicUrl, webhookBase: config.webhookBase }));

// ----------------------------------------------------------------- atualização pelo painel
const updater = require('./updater');
api.get('/update', wrap(async (req, res) => res.json(await updater.check(req.query.refresh === '1'))));
api.get('/update/status', wrap(async (req, res) => res.json(await updater.status())));
api.post('/update', wrap(async (req, res) => res.json(await updater.start())));

api.get('/workflows', wrap(async (req, res) => {
  const { rows } = await db.query(`
    SELECT w.id, w.name, w.active, w.webhook_token, w.created_at, w.updated_at,
           jsonb_array_length(w.nodes) AS node_count,
           (SELECT COUNT(*)::int FROM executions e WHERE e.workflow_id = w.id) AS exec_count,
           (SELECT MAX(started_at) FROM executions e WHERE e.workflow_id = w.id) AS last_exec
    FROM workflows w ORDER BY w.updated_at DESC`);
  res.json(rows.map(withUrl));
}));

api.post('/workflows', wrap(async (req, res) => {
  const b = req.body || {};
  const flow = Array.isArray(b.nodes) && b.nodes.length ? { nodes: b.nodes, edges: b.edges || [] } : defaultFlow();
  const { rows } = await db.query(
    'INSERT INTO workflows(name, webhook_token, nodes, edges, variables, active) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *',
    [b.name || 'Novo fluxo', newToken(), JSON.stringify(flow.nodes), JSON.stringify(flow.edges), JSON.stringify(b.variables || {}), b.active !== false]
  );
  res.status(201).json(withUrl(rows[0]));
}));

// ----------------------------------------------------------------- importação de JSON exportado
const NODE_TYPES = Object.keys(require('./nodes')).filter((k) => !k.startsWith('_'));

/** Valida um fluxo exportado. Devolve { flow, errors, warnings, varsUsed }. */
function analyzeFlow(data, globalKeys) {
  const errors = [], warnings = [];
  if (!data || typeof data !== 'object' || Array.isArray(data)) return { errors: ['Não é um objeto de fluxo'], warnings };
  const nodes = data.nodes, edges = data.edges ?? [];
  if (!Array.isArray(nodes) || !nodes.length) errors.push('Campo "nodes" ausente ou vazio');
  if (!Array.isArray(edges)) errors.push('Campo "edges" precisa ser uma lista');
  if (errors.length) return { errors, warnings };

  const ids = new Set();
  nodes.forEach((n, i) => {
    if (!n || typeof n !== 'object') return errors.push(`Nó #${i + 1} inválido`);
    const label = n.name ? `"${n.name}"` : `#${i + 1}`;
    if (!n.id) errors.push(`Nó ${label} sem id`);
    else if (ids.has(n.id)) errors.push(`id de nó repetido: ${n.id}`);
    else ids.add(n.id);
    if (!NODE_TYPES.includes(n.type)) errors.push(`Nó ${label} tem tipo desconhecido: ${n.type} (versão diferente do mini-n8n?)`);
  });
  const triggers = nodes.filter((n) => n && n.type === 'webhook').length;
  if (!triggers) errors.push('O fluxo não tem nó Webhook (gatilho)');
  if (triggers > 1) warnings.push('Há mais de um nó Webhook; só o primeiro é usado como gatilho');
  const names = nodes.map((n) => n && n.name).filter(Boolean);
  const dupNames = [...new Set(names.filter((x, i) => names.indexOf(x) !== i))];
  if (dupNames.length) warnings.push(`Nomes de nó repetidos (atrapalha $node["..."]): ${dupNames.join(', ')}`);

  const validEdges = edges.filter((e) => e && ids.has(e.from) && ids.has(e.to));
  if (validEdges.length !== edges.length) warnings.push(`${edges.length - validEdges.length} ligação(ões) apontando para nós inexistentes foram descartadas`);

  // $vars usadas no fluxo que não existem nem no fluxo nem nas variáveis globais deste servidor
  const text = JSON.stringify(nodes);
  const varsUsed = [...new Set([...text.matchAll(/\$vars(?:\.([A-Za-z_]\w*)|\[\\?["']([^"'\\]+)\\?["']\])/g)].map((m) => m[1] || m[2]))].sort();
  const flowVars = data.variables && typeof data.variables === 'object' ? data.variables : {};
  const missingVars = varsUsed.filter((k) => !(k in flowVars) && !globalKeys.has(k));
  if (missingVars.length) warnings.push(`Variáveis globais usadas e não cadastradas neste servidor: ${missingVars.join(', ')} (crie na aba "Variáveis globais")`);

  return {
    errors, warnings, varsUsed, missingVars,
    flow: { name: String(data.name || 'Importado').slice(0, 200), nodes, edges: validEdges, variables: flowVars },
  };
}

// body: { flows: [...] | flow: {...}, dryRun?, active?, name? }  (aceita também o JSON exportado direto)
api.post('/workflows/import', wrap(async (req, res) => {
  const b = req.body || {};
  let list = Array.isArray(b) ? b : Array.isArray(b.flows) ? b.flows : b.flow ? [b.flow] : b.nodes ? [b] : [];
  if (!list.length) throw httpError(400, 'Nenhum fluxo encontrado no JSON (esperado um objeto com "nodes" e "edges")');
  if (list.length > 100) throw httpError(400, 'Máximo de 100 fluxos por importação');
  const { rows: g } = await db.query('SELECT key FROM variables');
  const globalKeys = new Set(g.map((r) => r.key));
  const results = list.map((d) => analyzeFlow(d, globalKeys));
  const report = results.map((r, i) => ({
    name: r.flow ? r.flow.name : (list[i] && list[i].name) || `Fluxo #${i + 1}`,
    nodes: r.flow ? r.flow.nodes.length : 0,
    errors: r.errors, warnings: r.warnings, missingVars: r.missingVars || [],
  }));
  if (b.dryRun || results.some((r) => r.errors.length)) {
    return res.status(b.dryRun ? 200 : 400).json({
      ok: !results.some((r) => r.errors.length), report,
      ...(b.dryRun ? {} : { error: 'O JSON tem erros; nada foi importado' }),
    });
  }
  const created = [];
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    for (const r of results) {
      const f = r.flow;
      const name = list.length === 1 && b.name ? String(b.name) : f.name;
      const { rows } = await client.query(
        'INSERT INTO workflows(name, webhook_token, nodes, edges, variables, active) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *',
        [name, newToken(), JSON.stringify(f.nodes), JSON.stringify(f.edges), JSON.stringify(f.variables), b.active === true]
      );
      created.push(withUrl(rows[0]));
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  res.status(201).json({ ok: true, report, created });
}));

api.get('/workflows/:id', wrap(async (req, res) => res.json(withUrl(await getWf(req.params.id)))));

api.put('/workflows/:id', wrap(async (req, res) => {
  const cur = await getWf(req.params.id);
  const b = req.body || {};
  let token = cur.webhook_token;
  if (b.webhook_token !== undefined && b.webhook_token !== cur.webhook_token) {
    if (!TOKEN_RE.test(b.webhook_token)) throw httpError(400, 'Caminho do webhook inválido (use letras, números, - e _, 3 a 100 caracteres)');
    const { rows } = await db.query('SELECT id FROM workflows WHERE webhook_token=$1 AND id<>$2', [b.webhook_token, cur.id]);
    if (rows.length) throw httpError(409, 'Esse caminho de webhook já está em uso');
    token = b.webhook_token;
  }
  const { rows } = await db.query(
    `UPDATE workflows SET name=$2, active=$3, nodes=$4, edges=$5, variables=$6, webhook_token=$7, updated_at=NOW()
     WHERE id=$1 RETURNING *`,
    [cur.id, b.name ?? cur.name, b.active ?? cur.active,
     JSON.stringify(b.nodes ?? cur.nodes), JSON.stringify(b.edges ?? cur.edges),
     JSON.stringify(b.variables ?? cur.variables), token]
  );
  res.json(withUrl(rows[0]));
}));

api.delete('/workflows/:id', wrap(async (req, res) => {
  await db.query('DELETE FROM workflows WHERE id=$1', [req.params.id]);
  res.json({ ok: true });
}));

api.post('/workflows/:id/duplicate', wrap(async (req, res) => {
  const wf = await getWf(req.params.id);
  const { rows } = await db.query(
    'INSERT INTO workflows(name, webhook_token, nodes, edges, variables, active) VALUES ($1,$2,$3,$4,$5,false) RETURNING *',
    [wf.name + ' (cópia)', newToken(), JSON.stringify(wf.nodes), JSON.stringify(wf.edges), JSON.stringify(wf.variables)]
  );
  res.status(201).json(withUrl(rows[0]));
}));

// Liga/desliga o modo debug sem salvar o resto do fluxo
api.patch('/workflows/:id/debug', wrap(async (req, res) => {
  const { rows } = await db.query('UPDATE workflows SET debug=$2 WHERE id=$1 RETURNING id, debug', [req.params.id, !!(req.body && req.body.debug)]);
  if (!rows[0]) throw httpError(404, 'Fluxo não encontrado');
  res.json(rows[0]);
}));

api.post('/workflows/:id/regenerate-token', wrap(async (req, res) => {
  const { rows } = await db.query('UPDATE workflows SET webhook_token=$2, updated_at=NOW() WHERE id=$1 RETURNING *', [req.params.id, newToken()]);
  res.json(withUrl(rows[0]));
}));

// Execução de teste pelo editor (funciona mesmo com o fluxo inativo)
api.post('/workflows/:id/run', wrap(async (req, res) => {
  const wf = await getWf(req.params.id);
  const b = req.body || {};
  if (Array.isArray(b.nodes)) wf.nodes = b.nodes; // permite testar sem salvar
  if (Array.isArray(b.edges)) wf.edges = b.edges;
  if (b.variables) wf.variables = b.variables;
  let triggerData, opts = {};
  if (b.trigger === 'schedule') {
    const sn = (wf.nodes || []).find((n) => n.type === 'schedule');
    if (!sn) throw httpError(400, 'O fluxo não tem nó Agendamento');
    const now = new Date().toISOString();
    triggerData = { firedAt: now, scheduledFor: now, timezone: config.timezone, mode: 'schedule', test: true };
    opts.triggerNodeId = sn.id;
  } else {
    triggerData = {
      method: b.method || 'POST',
      path: b.path || '',
      headers: b.headers || { 'content-type': 'application/json' },
      query: b.query || {},
      body: b.body ?? {},
      ip: req.ip,
      receivedAt: new Date().toISOString(),
      test: true,
    };
  }
  const exec = await engine.start(wf, triggerData, 'manual', opts);
  const result = await exec.done;
  res.json({ executionId: exec.executionId, status: result.status, error: result.error, response: result.response, log: result.log, lastOutput: result.lastOutput });
}));

api.get('/workflows/:id/executions', wrap(async (req, res) => {
  const limit = Math.min(parseInt(req.query.limit, 10) || 50, 500);
  const { rows } = await db.query(
    `SELECT id, status, mode, error, started_at, finished_at, debug,
            input->>'method' AS method, input->>'path' AS path,
            EXTRACT(EPOCH FROM (finished_at - started_at)) * 1000 AS ms
     FROM executions WHERE workflow_id=$1 ORDER BY id DESC LIMIT $2`,
    [req.params.id, limit]
  );
  res.json(rows);
}));

api.delete('/workflows/:id/executions', wrap(async (req, res) => {
  await db.query('DELETE FROM executions WHERE workflow_id=$1', [req.params.id]);
  res.json({ ok: true });
}));

api.get('/executions/:id', wrap(async (req, res) => {
  const { rows } = await db.query('SELECT * FROM executions WHERE id=$1', [req.params.id]);
  if (!rows[0]) throw httpError(404, 'Execução não encontrada');
  res.json(rows[0]);
}));

// Agendamento: valida e mostra os próximos disparos
api.post('/schedule/preview', (req, res) => {
  try { res.json(scheduler.preview(req.body || {}, 3)); } catch (err) { res.status(400).json({ error: err.message }); }
});

// Sessões (memória por contato do nó "Sessão")
const sessionScope = (r) => (r.key.startsWith('g:') ? 'global' : 'fluxo');
api.get('/sessions', wrap(async (req, res) => {
  const q = String(req.query.q || '').trim();
  const wfId = parseInt(req.query.workflow, 10) || null;
  const limit = Math.min(parseInt(req.query.limit, 10) || 100, 500);
  const { rows } = await db.query(
    `SELECT s.key, s.workflow_id, w.name AS workflow_name, s.data, s.expires_at, s.created_at, s.updated_at
     FROM sessions s LEFT JOIN workflows w ON w.id = s.workflow_id
     WHERE (s.expires_at IS NULL OR s.expires_at > NOW())
       AND ($1 = '' OR s.key ILIKE '%' || $1 || '%' OR s.data::text ILIKE '%' || $1 || '%')
       AND ($2::int IS NULL OR s.workflow_id = $2)
     ORDER BY s.updated_at DESC LIMIT $3`, [q, wfId, limit]);
  const { rows: c } = await db.query('SELECT COUNT(*)::int AS n FROM sessions WHERE expires_at IS NULL OR expires_at > NOW()');
  res.json({
    total: c[0].n,
    rows: rows.map((r) => ({ ...r, scope: sessionScope(r), label: r.key.replace(/^wf:\d+:|^g:/, '') })),
  });
}));
api.put('/sessions', wrap(async (req, res) => {
  const { key, data } = req.body || {};
  if (!key || typeof data !== 'object' || data === null || Array.isArray(data)) throw httpError(400, 'Envie { key, data: {...} }');
  const { rowCount } = await db.query('UPDATE sessions SET data=$2, updated_at=NOW() WHERE key=$1', [key, JSON.stringify(data)]);
  if (!rowCount) throw httpError(404, 'Sessão não encontrada');
  res.json({ ok: true });
}));
api.delete('/sessions', wrap(async (req, res) => {
  const b = req.body || {};
  let r;
  if (b.key) r = await db.query('DELETE FROM sessions WHERE key=$1', [b.key]);
  else if (b.workflow) r = await db.query('DELETE FROM sessions WHERE workflow_id=$1', [b.workflow]);
  else if (b.all === true) r = await db.query('DELETE FROM sessions');
  else throw httpError(400, 'Informe key, workflow ou all: true');
  res.json({ ok: true, deleted: r.rowCount });
}));

// Variáveis globais ($vars)
api.get('/variables', wrap(async (req, res) => {
  const { rows } = await db.query('SELECT key, value, updated_at FROM variables ORDER BY key');
  res.json(rows);
}));
api.put('/variables/:key', wrap(async (req, res) => {
  const key = req.params.key;
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) throw httpError(400, 'Nome inválido (use letras, números e _ ; não comece com número)');
  const value = typeof req.body?.value === 'string' ? req.body.value : JSON.stringify(req.body?.value ?? '');
  await db.query(
    `INSERT INTO variables(key, value, updated_at) VALUES ($1,$2,NOW())
     ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_at=NOW()`, [key, value]);
  res.json({ ok: true });
}));
api.delete('/variables/:key', wrap(async (req, res) => {
  await db.query('DELETE FROM variables WHERE key=$1', [req.params.key]);
  res.json({ ok: true });
}));

app.use('/api', api);
app.use('/api', (err, req, res, next) => res.status(err.status || 400).json({ error: err.message }));

// ================================================================= FRONT
const nm = path.join(__dirname, '..', 'node_modules');
app.use('/vendor/bootstrap', express.static(path.join(nm, 'bootstrap', 'dist')));
app.use('/vendor/bootstrap-icons', express.static(path.join(nm, 'bootstrap-icons', 'font')));
app.use('/vendor/jquery', express.static(path.join(nm, 'jquery', 'dist')));
app.use(express.static(path.join(__dirname, '..', 'public')));
app.get('/favicon.ico', (req, res) => res.redirect(301, '/favicon.svg'));
app.get('/editor/:id', (req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'editor.html')));

// ================================================================= START
(async () => {
  // tenta conectar várias vezes: o Postgres pode estar iniciando (boot da VPS / docker compose up)
  const tries = parseInt(process.env.DB_CONNECT_RETRIES || '15', 10);
  for (let i = 1; ; i++) {
    try {
      await db.migrate();
      break;
    } catch (err) {
      if (err.fatal) {
        // erro dentro de uma migration: tentar de novo não resolve
        console.error(err.message);
        process.exit(1);
      }
      if (i >= tries) {
        console.error(`Não foi possível conectar/migrar o Postgres após ${tries} tentativas:`, err.message);
        console.error(`Verifique DB_HOST/DB_PORT/DB_USER/DB_PASSWORD/DB_NAME no .env (atual: ${config.db.connectionString ? 'DATABASE_URL' : `${config.db.user}@${config.db.host}:${config.db.port}/${config.db.database}`})`);
        process.exit(1);
      }
      console.warn(`Postgres indisponível (${err.message}). Tentativa ${i}/${tries}, nova tentativa em 2s...`);
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
  app.listen(config.port, config.host, () => {
    console.log(`mini-n8n rodando em ${config.host}:${config.port}`);
    console.log(`Painel:   ${config.publicUrl}`);
    console.log(`Webhooks: ${config.webhookBase}/<token>`);
    console.log(`Fuso dos agendamentos: ${config.timezone}`);
    scheduler.startScheduler();
  });
})();
