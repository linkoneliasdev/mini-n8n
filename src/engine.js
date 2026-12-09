/**
 * Motor de execução dos fluxos.
 * Percorre o grafo a partir do nó gatilho (webhook), executando cada nó e
 * passando a saída para os nós conectados na porta correspondente.
 */
const db = require('./db');
const config = require('./config');
const handlers = require('./nodes');
const { buildScope } = require('./expr');

const MAX_STEPS = 1000;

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

/**
 * Inicia uma execução.
 * @returns {Promise<{executionId, done: Promise<result>, response: Promise<resp|null>}>}
 *   - done: resolve quando o fluxo termina
 *   - response: resolve quando um nó "Responder" é executado (ou null ao terminar sem responder)
 */
async function start(workflow, triggerData, mode = 'webhook') {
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
    webhook: triggerData,
    vars: await loadVars(workflow),
    outputs: {},
    respond(resp) {
      if (responded) return false;
      responded = resp;
      resolveResponse(resp);
      return true;
    },
  };

  const done = run(workflow, triggerData, ctx).then(async (result) => {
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

async function run(workflow, triggerData, ctx) {
  const nodes = workflow.nodes || [];
  const edges = workflow.edges || [];
  const byId = Object.fromEntries(nodes.map((n) => [n.id, n]));
  const log = [];
  const trigger = nodes.find((n) => n.type === 'webhook');
  if (!trigger) return { status: 'error', error: 'Fluxo sem nó Webhook (gatilho)', log };

  const queue = [{ node: trigger, input: triggerData }];
  let steps = 0;
  let lastOutput = triggerData;

  while (queue.length) {
    if (++steps > MAX_STEPS) {
      return { status: 'error', error: `Limite de ${MAX_STEPS} passos atingido (loop?)`, log, lastOutput };
    }
    const { node, input } = queue.shift();
    if (node.disabled) {
      // nó desativado: só repassa a entrada
      enqueueNext(node, 'main', input);
      continue;
    }
    const handler = handlers[node.type];
    const entry = { nodeId: node.id, name: node.name, type: node.type, input: trim(input), startedAt: new Date().toISOString() };
    const t0 = Date.now();
    let output, port = 'main';
    try {
      if (!handler) throw new Error(`Tipo de nó desconhecido: ${node.type}`);
      const scope = buildScope(ctx, input);
      const res = await handler(node, input, ctx, scope);
      output = res.output;
      port = res.port || 'main';
      if (res.logs && res.logs.length) entry.logs = res.logs;
      if (res.info) entry.info = res.info;
      entry.port = port;
    } catch (err) {
      entry.error = err.message;
      entry.ms = Date.now() - t0;
      if (err.output) entry.output = trim(err.output);
      log.push(entry);
      if (node.params && node.params.continueOnFail) {
        output = { error: err.message, ...(err.output ? { response: err.output } : {}), input };
        ctx.outputs[node.name] = output;
        lastOutput = output;
        enqueueNext(node, 'main', output);
        continue;
      }
      ctx.respond({
        status: 500,
        headers: {},
        body: { error: err.message, node: node.name, ...(err.output ? { details: trim(err.output, 20000) } : {}), executionId: ctx.executionId },
      });
      return { status: 'error', error: `[${node.name}] ${err.message}`, log, lastOutput };
    }
    entry.ms = Date.now() - t0;
    entry.output = trim(output);
    log.push(entry);
    ctx.outputs[node.name] = output;
    lastOutput = output;
    enqueueNext(node, port, output);
  }

  return { status: 'success', log, lastOutput };

  function enqueueNext(node, port, output) {
    for (const e of edges) {
      if (e.from === node.id && (e.fromPort === undefined || e.fromPort === null || e.fromPort === '' ? 'main' : String(e.fromPort)) === port && byId[e.to]) {
        queue.push({ node: byId[e.to], input: output });
      }
    }
  }
}

module.exports = { start };
