/**
 * Implementação de cada tipo de nó.
 * Cada handler recebe (node, input, ctx, scope) e devolve { output, port }.
 *  - output: objeto JSON que segue para o próximo nó (vira $json lá)
 *  - port:   saída usada ('main' por padrão; 'true'/'false' no IF; 'case_N'/'default' no Switch)
 *  - debug:  (opcional) detalhes mostrados no modo debug do editor: o que o nó resolveu/enviou
 *  - info / logs: (opcionais) resumo e console.log
 */
const vm = require('vm');
const config = require('../config');
const db = require('../db');
const { resolveString, resolveDeep, resolveJsonText, toText } = require('../expr');

const p = (node) => node.params || {};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function setPath(obj, path, value) {
  const parts = String(path).split('.').filter(Boolean);
  let cur = obj;
  parts.forEach((k, i) => {
    if (i === parts.length - 1) cur[k] = value;
    else {
      if (typeof cur[k] !== 'object' || cur[k] === null) cur[k] = {};
      cur = cur[k];
    }
  });
  return obj;
}

function plain(v) {
  // garante objeto "normal" (valores vindos do vm têm outro prototype)
  return v === undefined ? undefined : JSON.parse(JSON.stringify(v));
}

// Mostra só o começo de valores sensíveis no modo debug (o log fica gravado no banco).
const SECRET_HEADER = /authorization|token|secret|password|passwd|api[-_]?key|cookie/i;
function maskHeaders(h) {
  const out = {};
  for (const [k, v] of Object.entries(h || {})) {
    const s = String(v);
    out[k] = SECRET_HEADER.test(k) && s.length > 12 ? `${s.slice(0, 10)}… (${s.length} caracteres)` : s;
  }
  return out;
}
function bodyPreview(body) {
  if (typeof body !== 'string') return body;
  try { return JSON.parse(body); } catch (_) { return body; }
}

// ------------------------------------------------------------------ webhook (gatilho)
async function webhook(node, input) {
  return { output: input };
}

// ------------------------------------------------------------------ HTTP Request
// O fetch do Node devolve só "fetch failed"; o motivo real fica em err.cause
// (às vezes aninhado, ou um AggregateError com uma tentativa por IP).
const NET_HINTS = {
  ECONNREFUSED: 'conexão recusada: nada escutando nesse host/porta (API fora do ar ou porta errada?)',
  ENOTFOUND: 'domínio não encontrado no DNS (URL digitada errada?)',
  EAI_AGAIN: 'falha temporária de DNS no servidor',
  ETIMEDOUT: 'o servidor não respondeu a tempo ao abrir a conexão (firewall?)',
  ECONNRESET: 'a conexão foi encerrada pelo outro lado',
  EHOSTUNREACH: 'host inalcançável a partir deste servidor',
  ENETUNREACH: 'rede inalcançável a partir deste servidor',
  UND_ERR_CONNECT_TIMEOUT: 'tempo esgotado ao conectar (firewall ou host fora do ar?)',
  UND_ERR_HEADERS_TIMEOUT: 'a API aceitou a conexão mas não respondeu a tempo',
  UND_ERR_SOCKET: 'a conexão caiu durante a requisição',
  CERT_HAS_EXPIRED: 'certificado SSL da API expirado',
  DEPTH_ZERO_SELF_SIGNED_CERT: 'certificado SSL autoassinado (não confiável)',
  SELF_SIGNED_CERT_IN_CHAIN: 'certificado SSL autoassinado na cadeia (não confiável)',
  UNABLE_TO_VERIFY_LEAF_SIGNATURE: 'não foi possível validar o certificado SSL (cadeia incompleta?)',
  ERR_TLS_CERT_ALTNAME_INVALID: 'o certificado SSL não corresponde a esse domínio',
  ERR_SSL_WRONG_VERSION_NUMBER: 'erro de SSL: provavelmente a porta é HTTP e a URL usa https (ou o contrário)',
};

function fetchError(e, { method, url, timeout }) {
  if (e && (e.name === 'TimeoutError' || e.name === 'AbortError')) {
    const err = new Error(`Tempo limite de ${timeout}ms excedido em ${method} ${url} (a API não respondeu a tempo)`);
    err.output = { method, url, code: 'TIMEOUT', timeoutMs: timeout };
    return err;
  }
  // desce pela cadeia de causas até achar o erro de rede de verdade
  let cause = e;
  for (let i = 0; i < 5 && cause && cause.cause; i++) cause = cause.cause;
  if (cause && Array.isArray(cause.errors) && cause.errors.length) cause = cause.errors[0];
  const code = (cause && cause.code) || (e && e.code) || '';
  const detail = (cause && cause.message) || (e && e.message) || String(e);
  const hint = NET_HINTS[code];
  const err = new Error(`Falha ao conectar em ${method} ${url}: ${hint || detail}${code ? ` [${code}]` : ''}`);
  err.output = {
    method, url,
    code: code || undefined,
    detail,
    ...(cause && cause.address ? { address: cause.address, port: cause.port } : {}),
  };
  return err;
}

async function http(node, input, ctx, scope) {
  const prm = p(node);
  const method = (prm.method || 'GET').toUpperCase();
  let url = toText(resolveString(prm.url || '', scope)).trim();
  if (!url) throw new Error('URL não informada');

  const query = resolveJsonText(prm.query, scope);
  if (query && typeof query === 'object') {
    const u = new URL(url);
    for (const [k, v] of Object.entries(query)) u.searchParams.set(k, toText(v));
    url = u.toString();
  }

  const headers = {};
  const h = resolveJsonText(prm.headers, scope);
  if (h && typeof h === 'object') for (const [k, v] of Object.entries(h)) headers[k] = toText(v);

  let body;
  if (!['GET', 'HEAD'].includes(method) && prm.body && String(prm.body).trim()) {
    const bodyType = prm.bodyType || 'json';
    if (bodyType === 'raw') {
      body = toText(resolveString(prm.body, scope));
    } else {
      const data = resolveJsonText(prm.body, scope);
      if (bodyType === 'form') {
        body = new URLSearchParams(Object.entries(data || {}).map(([k, v]) => [k, toText(v)])).toString();
        headers['Content-Type'] = headers['Content-Type'] || 'application/x-www-form-urlencoded';
      } else {
        body = typeof data === 'string' ? data : JSON.stringify(data);
        headers['Content-Type'] = headers['Content-Type'] || 'application/json';
      }
    }
  }

  const timeout = parseInt(prm.timeout, 10) || config.nodeTimeout;
  const request = { method, url, headers: maskHeaders(headers), ...(body !== undefined ? { body: bodyPreview(body) } : {}), timeoutMs: timeout };
  // novas tentativas: em falha de conexão, tempo esgotado, HTTP 429 e 5xx
  const retries = Math.min(Math.max(parseInt(prm.retries, 10) || 0, 0), 5);
  const retryDelay = Math.min(parseInt(prm.retryDelay, 10) || 1000, 30000);
  let res, attempt = 0;
  for (;;) {
    attempt++;
    try {
      res = await fetch(url, { method, headers, body, signal: AbortSignal.timeout(timeout) });
    } catch (e) {
      if (attempt <= retries) { await sleep(retryDelay * attempt); continue; }
      const err = fetchError(e, { method, url, timeout });
      if (attempt > 1) { err.message += ` (após ${attempt} tentativas)`; err.output.attempts = attempt; }
      err.debug = { request: { ...request, attempts: attempt } };
      throw err;
    }
    if ((res.status === 429 || res.status >= 500) && attempt <= retries) {
      await res.text().catch(() => {});
      await sleep(retryDelay * attempt);
      continue;
    }
    break;
  }
  const text = await res.text();
  let parsed = text;
  try { parsed = text ? JSON.parse(text) : null; } catch (_) { /* mantém texto */ }

  const output = {
    status: res.status,
    ok: res.ok,
    headers: Object.fromEntries(res.headers.entries()),
    body: parsed,
  };
  if (!res.ok && prm.failOnError) {
    const err = new Error(`HTTP ${res.status} em ${method} ${url}${attempt > 1 ? ` (após ${attempt} tentativas)` : ''}`);
    err.output = output;
    err.debug = { request: { ...request, attempts: attempt } };
    throw err;
  }
  return { output, info: attempt > 1 ? `${attempt} tentativas` : undefined, debug: { request: { ...request, attempts: attempt } } };
}

// ------------------------------------------------------------------ Set (definir campos / variáveis)
/** Resolve a lista de campos { key, type, value } e aplica em cada objeto alvo. */
function applyFields(fields, scope, targets) {
  for (const f of fields || []) {
    if (!f || !f.key) continue;
    const key = toText(resolveString(f.key, scope)).trim();
    if (!key) continue;
    let val = resolveString(f.value ?? '', scope);
    if (f.type === 'number') val = Number(val);
    else if (f.type === 'boolean') val = val === true || val === 'true' || val === '1';
    else if (f.type === 'json' && typeof val === 'string') {
      try { val = JSON.parse(val); } catch (_) { throw new Error(`Campo "${key}" não é um JSON válido`); }
    }
    val = plain(val);
    for (const t of targets) setPath(t, key, val);
  }
}

async function set(node, input, ctx, scope) {
  const prm = p(node);
  const out = prm.keepInput && input && typeof input === 'object' ? plain(input) : {};
  const assigned = {};
  applyFields(prm.fields, scope, [out, assigned]);

  // escopo de variáveis: none | exec | global
  if (prm.saveTo === 'exec' || prm.saveTo === 'global') {
    Object.assign(ctx.vars, assigned);
    if (prm.saveTo === 'global') {
      for (const [k, v] of Object.entries(assigned)) {
        await db.query(
          `INSERT INTO variables(key, value, updated_at) VALUES ($1,$2,NOW())
           ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
          [k, typeof v === 'object' ? JSON.stringify(v) : String(v)]
        );
      }
    }
  }
  return { output: out, debug: { campos: assigned, ...(prm.saveTo && prm.saveTo !== 'none' ? { salvoEm: prm.saveTo === 'global' ? 'variáveis globais' : 'variáveis da execução' } : {}) } };
}

// ------------------------------------------------------------------ Code (JavaScript)
async function code(node, input, ctx, scope) {
  const src = p(node).code || 'return $json;';
  const logs = [];
  const fmt = (args) => args.map((a) => (typeof a === 'object' ? JSON.stringify(a) : String(a))).join(' ');
  const sandbox = {
    ...scope,
    $json: plain(input),
    $input: plain(input),
    fetch, URL, URLSearchParams, Buffer, setTimeout, clearTimeout, TextEncoder, TextDecoder, atob, btoa,
    console: { log: (...a) => logs.push(fmt(a)), error: (...a) => logs.push('[erro] ' + fmt(a)) },
  };
  const script = new vm.Script(`(async () => {\n${src}\n})()`, { filename: `code:${node.name}` });
  const promise = script.runInNewContext(sandbox, { timeout: config.nodeTimeout });
  let timer;
  const result = await Promise.race([
    promise,
    new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('Tempo limite do código excedido')), config.nodeTimeout); }),
  ]).finally(() => clearTimeout(timer));

  // permite alterar $vars dentro do código
  if (sandbox.$vars && typeof sandbox.$vars === 'object') Object.assign(ctx.vars, plain(sandbox.$vars));

  let output = result === undefined ? input : plain(result);
  if (output === null || typeof output !== 'object') output = { value: output };
  return { output, logs };
}

// ------------------------------------------------------------------ IF
function compare(left, op, right) {
  const ls = toText(left), rs = toText(right);
  const ln = Number(left), rn = Number(right);
  switch (op) {
    case 'equals': return ls === rs;
    case 'notEquals': return ls !== rs;
    case 'contains': return ls.includes(rs);
    case 'notContains': return !ls.includes(rs);
    case 'startsWith': return ls.startsWith(rs);
    case 'endsWith': return ls.endsWith(rs);
    case 'gt': return ln > rn;
    case 'gte': return ln >= rn;
    case 'lt': return ln < rn;
    case 'lte': return ln <= rn;
    case 'isEmpty': return left === undefined || left === null || ls === '' || ls === '[]' || ls === '{}';
    case 'isNotEmpty': return !(left === undefined || left === null || ls === '' || ls === '[]' || ls === '{}');
    case 'regex': return new RegExp(rs).test(ls);
    case 'isTrue': return left === true || ls === 'true';
    case 'isFalse': return !(left === true || ls === 'true');
    default: throw new Error(`Operador desconhecido: ${op}`);
  }
}

async function ifNode(node, input, ctx, scope) {
  const prm = p(node);
  const conds = prm.conditions || [];
  const checks = conds.map((c) => {
    const left = resolveString(c.left ?? '', scope), right = resolveString(c.right ?? '', scope), op = c.op || 'equals';
    return { left, op, right, result: compare(left, op, right) };
  });
  const results = checks.map((c) => c.result);
  const pass = results.length === 0 ? false : prm.combine === 'or' ? results.some(Boolean) : results.every(Boolean);
  return {
    output: input,
    port: pass ? 'true' : 'false',
    debug: { combinar: prm.combine === 'or' ? 'OU (alguma)' : 'E (todas)', condicoes: checks, resultado: pass },
  };
}

// ------------------------------------------------------------------ Switch
async function switchNode(node, input, ctx, scope) {
  const prm = p(node);
  const value = toText(resolveString(prm.value ?? '', scope));
  const cases = prm.cases || [];
  const tested = [];
  for (let i = 0; i < cases.length; i++) {
    const c = cases[i] || {};
    const cv = resolveString(c.value ?? '', scope), op = c.op || 'equals';
    const match = compare(value, op, cv);
    tested.push({ caso: i + 1, op, valor: cv, result: match });
    if (match) return { output: input, port: `case_${i}`, debug: { valor: value, casos: tested, escolhido: `caso ${i + 1}` } };
  }
  return { output: input, port: 'default', debug: { valor: value, casos: tested, escolhido: 'padrão (nenhum caso bateu)' } };
}

// ------------------------------------------------------------------ Delay
async function delay(node, input, ctx, scope) {
  const ms = Math.min(parseInt(resolveString(String(p(node).ms ?? 1000), scope), 10) || 0, 10 * 60 * 1000);
  await new Promise((r) => setTimeout(r, ms));
  return { output: input, debug: { esperouMs: ms } };
}

// ------------------------------------------------------------------ Respond to Webhook
async function respond(node, input, ctx, scope) {
  const prm = p(node);
  const status = parseInt(resolveString(String(prm.status ?? 200), scope), 10) || 200;
  const headers = {};
  const h = resolveJsonText(prm.headers, scope);
  if (h && typeof h === 'object') for (const [k, v] of Object.entries(h)) headers[k] = toText(v);
  let body = prm.body && String(prm.body).trim() ? resolveJsonText(prm.body, scope) : input;
  body = plain(body);
  const sent = ctx.respond({ status, headers, body });
  return {
    output: input,
    info: sent ? 'resposta enviada' : 'resposta já havia sido enviada',
    debug: { resposta: { status, headers, body }, enviada: sent },
  };
}

// ------------------------------------------------------------------ Sessão (memória por contato)
const sessionKey = (prm, ctx, scope) => {
  const k = toText(resolveString(prm.key ?? '', scope)).trim();
  if (!k) throw new Error('A chave da sessão ficou vazia. Ex: {{ $json.body.telefone }}');
  if (k.length > 300) throw new Error('Chave da sessão muito longa (máx. 300 caracteres)');
  return { k, full: prm.scope === 'global' ? `g:${k}` : `wf:${ctx.workflowId}:${k}` };
};

async function readSession(full) {
  const { rows } = await db.query(
    'SELECT data FROM sessions WHERE key=$1 AND (expires_at IS NULL OR expires_at > NOW())', [full]);
  return rows[0] ? rows[0].data : null;
}

async function session(node, input, ctx, scope) {
  const prm = p(node);
  const op = prm.operation || 'get';
  const { k, full } = sessionKey(prm, ctx, scope);
  const base = input && typeof input === 'object' && !Array.isArray(input) ? plain(input) : { value: input };
  const ttlMin = parseFloat(toText(resolveString(String(prm.ttl ?? ''), scope))) || 0;

  if (op === 'delete') {
    await db.query('DELETE FROM sessions WHERE key=$1', [full]);
    return { output: { ...base, session: {}, sessionExists: false, sessionKey: k }, info: 'sessão apagada', debug: { chave: full } };
  }

  let data = await readSession(full);
  const existed = data !== null;

  if (op === 'get') {
    if (existed && prm.touch && ttlMin > 0) {
      await db.query('UPDATE sessions SET expires_at = NOW() + make_interval(secs => $2::float8 * 60) WHERE key=$1', [full, ttlMin]);
    }
    return { output: { ...base, session: data || {}, sessionExists: existed, sessionKey: k }, info: existed ? 'sessão encontrada' : 'sessão nova (vazia)', debug: { chave: full } };
  }

  // set
  data = prm.mode === 'replace' || !data ? {} : plain(data);
  const sScope = { ...scope, $session: data };
  applyFields(prm.fields, sScope, [data]);
  for (const path of String(prm.remove || '').split(',').map((x) => x.trim()).filter(Boolean)) {
    const parts = path.split('.');
    let cur = data;
    for (let i = 0; i < parts.length - 1 && cur; i++) cur = cur[parts[i]];
    if (cur && typeof cur === 'object') delete cur[parts[parts.length - 1]];
  }
  await db.query(
    `INSERT INTO sessions(key, workflow_id, data, expires_at, updated_at)
     VALUES ($1, $2, $3, CASE WHEN $4::float8 > 0 THEN NOW() + make_interval(secs => $4::float8 * 60) END, NOW())
     ON CONFLICT (key) DO UPDATE SET data=EXCLUDED.data, expires_at=EXCLUDED.expires_at, updated_at=NOW()`,
    [full, prm.scope === 'global' ? null : ctx.workflowId, JSON.stringify(data), ttlMin]
  );
  return { output: { ...base, session: data, sessionExists: true, sessionKey: k }, info: existed ? 'sessão atualizada' : 'sessão criada', debug: { chave: full, expiraEmMin: ttlMin || null } };
}

// ------------------------------------------------------------------ Executar outro fluxo
async function subflow(node, input, ctx, scope) {
  const engine = require('../engine'); // require tardio: engine também importa este arquivo
  const prm = p(node);
  const id = parseInt(resolveString(String(prm.workflowId ?? ''), scope), 10);
  if (!id) throw new Error('Escolha o fluxo a executar');
  if (id === ctx.workflowId) throw new Error('Um fluxo não pode chamar a si mesmo');
  if ((ctx.depth || 0) + 1 > engine.MAX_DEPTH) throw new Error(`Limite de ${engine.MAX_DEPTH} subfluxos encadeados`);
  const { rows } = await db.query('SELECT * FROM workflows WHERE id=$1', [id]);
  const wf = rows[0];
  if (!wf) throw new Error(`Fluxo #${id} não encontrado`);
  const data = prm.data && String(prm.data).trim() ? resolveJsonText(prm.data, scope) : input;
  const triggerData = {
    method: 'SUBFLOW', path: '', headers: {}, query: {}, body: plain(data),
    parent: { executionId: ctx.executionId, workflowId: ctx.workflowId }, receivedAt: new Date().toISOString(),
  };
  const exec = await engine.start(wf, triggerData, 'subflow', { depth: (ctx.depth || 0) + 1 });
  if (prm.wait === false) return { output: { started: true, workflowId: id, executionId: exec.executionId }, info: `fluxo "${wf.name}" iniciado` };
  const r = await exec.done;
  if (r.status === 'error') {
    const err = new Error(`Fluxo "${wf.name}" (execução #${exec.executionId}) falhou: ${r.error}`);
    err.output = { workflowId: id, executionId: exec.executionId };
    throw err;
  }
  let out = r.response ? r.response.body : r.lastOutput;
  out = plain(out);
  if (out === null || out === undefined || typeof out !== 'object') out = { value: out };
  return { output: out, info: `fluxo "${wf.name}" · execução #${exec.executionId}`, debug: { fluxo: { id, nome: wf.name }, execucao: exec.executionId, dadosEnviados: plain(data) } };
}

// ------------------------------------------------------------------ Agendamento (gatilho) / Loop
async function schedule(node, input) {
  return { output: input };
}
async function loop() {
  throw new Error('O nó Loop é executado pelo motor'); // nunca chamado: tratado em engine.js
}

// ------------------------------------------------------------------ Nota (não faz nada, só passa)
async function noop(node, input) {
  return { output: input };
}

module.exports = {
  webhook, schedule, http, set, code, if: ifNode, switch: switchNode, delay, respond, noop,
  session, subflow, loop,
  _helpers: { compare, resolveDeep },
};
