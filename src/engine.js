/**
 * Motor de execução dos fluxos.
 * Percorre o grafo a partir do nó gatilho (Webhook ou Agendamento), executando cada nó e
 * passando a saída para os nós conectados na porta correspondente.
 *
 * O nó Loop é tratado aqui: para cada item ele percorre o ramo ligado na saída "item"
 * (como uma mini-execução) e depois segue pela saída "concluído" com os resultados.
 */
const db = require('./db');
const config = require('./config');
const handlers = require('./nodes');
const { buildScope, resolveString } = require('./expr');

const MAX_STEPS = 10000;      // total de nós executados numa execução (inclui as voltas de loops)
const MAX_LOOP_ITEMS = 5000;
const MAX_DEPTH = 5;          // subfluxo chamando subfluxo...

function trim(v, max = 200000) {
  // evita gravar payloads gigantes no log
  try {
    const s = JSON.stringify(v);
    if (s && s.length > max) return { _truncated: true, preview: s.slice(0, 2000) };
  } catch (_) { return { _unserializable: true }; }
  return v;
}

async function loadVars(workflow) {
  const { rows } = await db.query('SELECT key, value FROM variables');
  const vars = {};
  for (const r of rows) {
    try { vars[r.key] = JSON.parse(r.value); } catch (_) { vars[r.key] = r.value; }
    if (typeof vars[r.key] !== 'object' || vars[r.key] === null) vars[r.key] = r.value;
  }
  return Object.assign(vars, workflow.variables || {});
}

// ------------------------------------------------------------------ fila por chave
// Execuções com a mesma chave (ex: telefone do contato) rodam uma de cada vez, na ordem de chegada.
const locks = new Map();
function withLock(key, fn) {
  if (!key) return fn();
  const prev = locks.get(key) || Promise.resolve();
  const p = prev.then(fn, fn);
  const tail = p.then(() => {}, () => {});
  locks.set(key, tail);
  tail.then(() => { if (locks.get(key) === tail) locks.delete(key); });
  return p;
}
const queueSize = () => locks.size;

/**
 * Inicia uma execução.
 * @param opts { lockKey, triggerNodeId, depth, parentExecutionId }
 * @returns {Promise<{executionId, done: Promise<result>, response: Promise<resp|null>}>}
 *   - done: resolve quando o fluxo termina
 *   - response: resolve quando um nó "Responder" é executado (ou null ao terminar sem responder)
 */
async function start(workflow, triggerData, mode = 'webhook', opts = {}) {
  const { rows } = await db.query(
    'INSERT INTO executions(workflow_id, status, mode, input) VALUES ($1, $2, $3, $4) RETURNING id',
    [workflow.id, 'running', mode, trim(triggerData)]
  );
  const executionId = rows[0].id;

  let resolveResponse;
  const response = new Promise((r) => { resolveResponse = r; });
  let responded = null;

  const ctx = {
    executionId,
    workflowId: workflow.id,
    workflow,
    webhook: triggerData,
    vars: await loadVars(workflow),
    outputs: {},
    loop: null,
    depth: opts.depth || 0,
    respond(resp) {
      if (responded) return false;
      responded = resp;
      resolveResponse(resp);
      return true;
    },
  };

  const done = withLock(opts.lockKey, () => run(workflow, triggerData, ctx, opts.triggerNodeId)).then(async (result) => {
    if (!responded) resolveResponse(null);
    await db.query(
      `UPDATE executions SET status=$2, log=$3, error=$4, response=$5, finished_at=NOW() WHERE id=$1`,
      [executionId, result.status, JSON.stringify(result.log), result.error || null, responded ? trim(responded) : null]
    );
    // limpeza das execuções antigas
    db.query(
      `DELETE FROM executions WHERE workflow_id=$1 AND id <= (
         SELECT id FROM executions WHERE workflow_id=$1 ORDER BY id DESC OFFSET $2 LIMIT 1)`,
      [workflow.id, config.executionsKeep]
    ).catch(() => {});
    return { ...result, executionId, response: responded };
  });

  return { executionId, done, response };
}

async function run(workflow, triggerData, ctx, triggerNodeId) {
  const nodes = workflow.nodes || [];
  const edges = workflow.edges || [];
  const st = {
    ctx,
    byId: Object.fromEntries(nodes.map((n) => [n.id, n])),
    edges,
    log: [],
    steps: 0,
  };
  const trigger = triggerNodeId ? st.byId[triggerNodeId] : nodes.find((n) => n.type === 'webhook');
  if (!trigger) return { status: 'error', error: 'Fluxo sem nó gatilho (Webhook)', log: st.log };

  try {
    const lastOutput = await walk([{ node: trigger, input: triggerData }], st);
    return { status: 'success', log: st.log, lastOutput };
  } catch (err) {
    if (err.nodeName) {
      ctx.respond({
        status: 500,
        headers: {},
        body: { error: err.message, node: err.nodeName, ...(err.output ? { details: trim(err.output, 20000) } : {}), executionId: ctx.executionId },
      });
      return { status: 'error', error: `[${err.nodeName}] ${err.message}`, log: st.log };
    }
    return { status: 'error', error: err.message, log: st.log };
  }
}

function nextNodes(st, node, port) {
  const out = [];
  for (const e of st.edges) {
    const p = e.fromPort === undefined || e.fromPort === null || e.fromPort === '' ? 'main' : String(e.fromPort);
    if (e.from === node.id && p === port && st.byId[e.to]) out.push(st.byId[e.to]);
  }
  return out;
}

/**
 * Executa a partir dos nós iniciais até acabarem os caminhos.
 * Devolve a saída do último nó executado. Em erro (sem "continuar se der erro") lança
 * uma exceção com err.nodeName.
 */
async function walk(starts, st) {
  const { ctx } = st;
  const queue = [...starts];
  let lastOutput = starts.length ? starts[0].input : undefined;

  while (queue.length) {
    if (++st.steps > MAX_STEPS) throw new Error(`Limite de ${MAX_STEPS} passos atingido (loop infinito?)`);
    const { node, input } = queue.shift();
    const enqueue = (port, output) => { for (const n of nextNodes(st, node, port)) queue.push({ node: n, input: output }); };

    if (node.disabled) {
      // nó desativado: só repassa a entrada (Loop desativado segue direto para "concluído")
      enqueue(node.type === 'loop' ? 'done' : 'main', input);
      continue;
    }
    const entry = { nodeId: node.id, name: node.name, type: node.type, input: trim(input), startedAt: new Date().toISOString() };
    if (ctx.loop) entry.loop = { index: ctx.loop.index, total: ctx.loop.total };
    const t0 = Date.now();
    let output, port = 'main';
    try {
      let res;
      if (node.type === 'loop') {
        res = await runLoop(node, input, st);
      } else {
        const handler = handlers[node.type];
        if (!handler || node.type.startsWith('_')) throw new Error(`Tipo de nó desconhecido: ${node.type}`);
        res = await handler(node, input, ctx, buildScope(ctx, input));
      }
      output = res.output;
      port = res.port || 'main';
      if (res.logs && res.logs.length) entry.logs = res.logs;
      if (res.info) entry.info = res.info;
      entry.port = port;
    } catch (err) {
      entry.error = err.message;
      entry.ms = Date.now() - t0;
      if (err.output) entry.output = trim(err.output);
      st.log.push(entry);
      if (err.fatal) throw err; // limite de passos: não adianta continuar
      if (node.params && node.params.continueOnFail) {
        output = { error: err.message, ...(err.output ? { response: err.output } : {}), input };
        ctx.outputs[node.name] = output;
        lastOutput = output;
        enqueue(node.type === 'loop' ? 'done' : 'main', output);
        continue;
      }
      if (!err.nodeName) err.nodeName = node.name;
      throw err;
    }
    entry.ms = Date.now() - t0;
    entry.output = trim(output);
    st.log.push(entry);
    ctx.outputs[node.name] = output;
    lastOutput = output;
    enqueue(port, output);
  }
  return lastOutput;
}

// ------------------------------------------------------------------ Loop
async function runLoop(node, input, st) {
  const { ctx } = st;
  const prm = node.params || {};
  let items = resolveString(prm.items ?? '', buildScope(ctx, input));
  if (typeof items === 'string') {
    try { items = JSON.parse(items); } catch (_) { /* tratado abaixo */ }
  }
  if (items === undefined || items === null || items === '') items = [];
  if (!Array.isArray(items)) {
    if (typeof items === 'object') items = Object.entries(items).map(([key, value]) => ({ key, value }));
    else throw new Error('O campo "Lista" precisa resultar numa lista (array). Ex: {{ $json.body.itens }}');
  }
  if (items.length > MAX_LOOP_ITEMS) throw new Error(`Lista com ${items.length} itens; o máximo é ${MAX_LOOP_ITEMS}`);

  const starts = nextNodes(st, node, 'item');
  const prevLoop = ctx.loop;
  const results = [];
  let errors = 0;
  try {
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const itemInput = item && typeof item === 'object' && !Array.isArray(item) ? item : { value: item };
      ctx.loop = { index: i, total: items.length, item, parent: prevLoop };
      if (!starts.length) { results.push(itemInput); continue; }
      try {
        const out = await walk(starts.map((n) => ({ node: n, input: itemInput })), st);
        results.push(out);
      } catch (err) {
        if (/Limite de .* passos/.test(err.message)) { err.fatal = true; throw err; }
        if (!prm.continueOnItemError) {
          const e = new Error(`item ${i + 1} de ${items.length}: ${err.nodeName ? `[${err.nodeName}] ` : ''}${err.message}`);
          e.output = err.output;
          throw e;
        }
        errors++;
        results.push({ error: err.message, node: err.nodeName, item });
      }
      if (prm.pauseMs) await new Promise((r) => setTimeout(r, Math.min(parseInt(prm.pauseMs, 10) || 0, 60000)));
    }
  } finally {
    ctx.loop = prevLoop;
  }
  return {
    output: { items: results, count: items.length, errors },
    port: 'done',
    info: `${items.length} item(ns)${errors ? `, ${errors} com erro` : ''}`,
  };
}

module.exports = { start, withLock, queueSize, MAX_DEPTH };
