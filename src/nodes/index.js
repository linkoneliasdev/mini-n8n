/**
 * Implementação de cada tipo de nó.
 * Cada handler recebe (node, input, ctx, scope) e devolve { output, port }.
 *  - output: objeto JSON que segue para o próximo nó (vira $json lá)
 *  - port:   saída usada ('main' por padrão; 'true'/'false' no IF; 'case_N'/'default' no Switch)
 */
const vm = require('vm');
const config = require('../config');
const db = require('../db');
const { resolveString, resolveDeep, resolveJsonText, toText } = require('../expr');

const p = (node) => node.params || {};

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
  let res;
  try {
    res = await fetch(url, { method, headers, body, signal: AbortSignal.timeout(timeout) });
  } catch (e) {
    throw fetchError(e, { method, url, timeout });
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
    const err = new Error(`HTTP ${res.status} em ${method} ${url}`);
    err.output = output;
    throw err;
  }
  return { output };
}

// ------------------------------------------------------------------ Set (definir campos / variáveis)
async function set(node, input, ctx, scope) {
  const prm = p(node);
  const out = prm.keepInput && input && typeof input === 'object' ? plain(input) : {};
  const assigned = {};
  for (const f of prm.fields || []) {
    if (!f || !f.key) continue;
    let val = resolveString(f.value ?? '', scope);
    if (f.type === 'number') val = Number(val);
    else if (f.type === 'boolean') val = val === true || val === 'true' || val === '1';
    else if (f.type === 'json' && typeof val === 'string') {
      try { val = JSON.parse(val); } catch (_) { throw new Error(`Campo "${f.key}" não é um JSON válido`); }
    }
    val = plain(val);
    setPath(out, f.key, val);
    setPath(assigned, f.key, val);
  }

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
  return { output: out };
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
  const results = conds.map((c) => compare(resolveString(c.left ?? '', scope), c.op || 'equals', resolveString(c.right ?? '', scope)));
  const pass = results.length === 0 ? false : prm.combine === 'or' ? results.some(Boolean) : results.every(Boolean);
  return { output: input, port: pass ? 'true' : 'false' };
}

// ------------------------------------------------------------------ Switch
async function switchNode(node, input, ctx, scope) {
  const prm = p(node);
  const value = toText(resolveString(prm.value ?? '', scope));
  const cases = prm.cases || [];
  for (let i = 0; i < cases.length; i++) {
    const c = cases[i] || {};
    if (compare(value, c.op || 'equals', resolveString(c.value ?? '', scope))) return { output: input, port: `case_${i}` };
  }
  return { output: input, port: 'default' };
}

// ------------------------------------------------------------------ Delay
async function delay(node, input, ctx, scope) {
  const ms = Math.min(parseInt(resolveString(String(p(node).ms ?? 1000), scope), 10) || 0, 10 * 60 * 1000);
  await new Promise((r) => setTimeout(r, ms));
  return { output: input };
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
  return { output: input, info: sent ? 'resposta enviada' : 'resposta já havia sido enviada' };
}

// ------------------------------------------------------------------ Nota (não faz nada, só passa)
async function noop(node, input) {
  return { output: input };
}

module.exports = {
  webhook, http, set, code, if: ifNode, switch: switchNode, delay, respond, noop,
  _helpers: { compare, resolveDeep },
};
