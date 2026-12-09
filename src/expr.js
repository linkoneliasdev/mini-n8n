/**
 * Motor de expressões: resolve {{ ... }} usando JavaScript num contexto isolado (vm).
 *
 * Variáveis disponíveis nas expressões:
 *   $json      -> saída do nó anterior (entrada do nó atual)
 *   $input     -> mesmo que $json
 *   $node      -> saídas de todos os nós já executados: $node["Nome do nó"].json
 *   $vars      -> variáveis (globais + do fluxo + definidas durante a execução)
 *   $webhook   -> dados que chegaram no webhook { method, headers, query, body, path }
 *   $now       -> new Date()
 *   $execution -> { id, workflowId }
 *   $loop      -> dentro de um Loop: { index, total, item }
 *
 * Observação: vm NÃO é um sandbox de segurança. Use apenas com fluxos que você mesmo cria.
 */
const vm = require('vm');

const ONE_EXPR = /^\s*\{\{([\s\S]+?)\}\}\s*$/;
const ANY_EXPR = /\{\{([\s\S]+?)\}\}/g;

const scriptCache = new Map();

function compile(code) {
  let s = scriptCache.get(code);
  if (!s) {
    s = new vm.Script(`(${code})`);
    if (scriptCache.size > 2000) scriptCache.clear();
    scriptCache.set(code, s);
  }
  return s;
}

function buildScope(ctx, input) {
  const $node = {};
  for (const [name, out] of Object.entries(ctx.outputs || {})) $node[name] = { json: out };
  return {
    $json: input,
    $input: input,
    $node,
    $vars: ctx.vars || {},
    $webhook: ctx.webhook || {},
    $now: new Date(),
    $execution: { id: ctx.executionId, workflowId: ctx.workflowId },
    $loop: ctx.loop ? { index: ctx.loop.index, total: ctx.loop.total, item: ctx.loop.item } : undefined,
  };
}

function evaluate(code, scope) {
  try {
    return compile(code.trim()).runInNewContext({ ...scope }, { timeout: 1000 });
  } catch (err) {
    throw new Error(`Erro na expressão {{ ${code.trim()} }}: ${err.message}`);
  }
}

function toText(v) {
  if (v === undefined || v === null) return '';
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

/** Resolve uma string. Se ela for exatamente "{{ expr }}", devolve o valor bruto (objeto, número...). */
function resolveString(str, scope) {
  if (typeof str !== 'string' || !str.includes('{{')) return str;
  const one = str.match(ONE_EXPR);
  if (one && str.indexOf('{{', 2) === -1) return evaluate(one[1], scope);
  return str.replace(ANY_EXPR, (_, code) => toText(evaluate(code, scope)));
}

/** Resolve recursivamente strings dentro de objetos/arrays. */
function resolveDeep(value, scope) {
  if (typeof value === 'string') return resolveString(value, scope);
  if (Array.isArray(value)) return value.map((v) => resolveDeep(v, scope));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[resolveString(k, scope)] = resolveDeep(v, scope);
    return out;
  }
  return value;
}

/**
 * Resolve um campo de texto que deveria conter JSON (body, headers...).
 * 1) tenta JSON.parse e resolve as strings internas;
 * 2) senão resolve o texto e tenta JSON.parse no resultado;
 * 3) senão devolve o texto resolvido.
 */
function resolveJsonText(text, scope) {
  if (text === undefined || text === null) return undefined;
  if (typeof text !== 'string') return resolveDeep(text, scope);
  if (!text.trim()) return undefined;

  // Protege as expressões antes do JSON.parse: assim {{ $node["Nome"].json }} (com aspas dentro)
  // e {"id": {{ $json.id }}} (sem aspas) continuam gerando JSON com os tipos corretos.
  const exprs = [];
  const masked = text.replace(ANY_EXPR, (m) => `__MN8N_EXPR_${exprs.push(m) - 1}__`);
  if (exprs.length) {
    const unmask = (v) => {
      if (typeof v === 'string') {
        const restored = v.replace(/__MN8N_EXPR_(\d+)__/g, (_, i) => {
          const e = exprs[i];
          // expressão escrita com aspas escapadas no estilo JSON: {{ $node[\"Nome\"] }}
          return e.includes('\\"') ? e.replace(/\\"/g, '"') : e;
        });
        return resolveString(restored, scope);
      }
      if (Array.isArray(v)) return v.map(unmask);
      if (v && typeof v === 'object') {
        const out = {};
        for (const [k, val] of Object.entries(v)) out[unmask(k)] = unmask(val);
        return out;
      }
      return v;
    };
    try { return unmask(JSON.parse(masked)); } catch (_) { /* tenta a próxima forma */ }
    const quoted = text.replace(ANY_EXPR, (m) => `"__MN8N_EXPR_${exprs.indexOf(m)}__"`);
    try { return unmask(JSON.parse(quoted)); } catch (_) { /* cai no modo texto */ }
  }

  try {
    return resolveDeep(JSON.parse(text), scope);
  } catch (_) {
    const r = resolveString(text, scope);
    if (typeof r !== 'string') return r;
    try { return JSON.parse(r); } catch (_) { return r; }
  }
}

module.exports = { buildScope, evaluate, resolveString, resolveDeep, resolveJsonText, toText };
