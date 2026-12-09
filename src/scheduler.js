/**
 * Agendador: a cada virada de minuto procura fluxos ATIVOS com nó "Agendamento"
 * e dispara os que estão na hora. Também limpa sessões expiradas.
 *
 * Modos do nó:
 *   interval: a cada N minutos (alinhado ao relógio: N=15 -> :00, :15, :30, :45)
 *   daily:    todo dia nos horários listados (ex: "09:00, 18:30")
 *   cron:     expressão cron de 5 campos
 */
const db = require('./db');
const config = require('./config');
const engine = require('./engine');
const cron = require('./cron');

const running = new Set(); // evita disparar de novo se a execução anterior ainda não terminou
let timer = null;

function cronOf(params) {
  const p = params || {};
  if (p.mode === 'daily') {
    const times = String(p.times || '').split(/[,;\s]+/).filter(Boolean);
    if (!times.length) throw new Error('informe ao menos um horário (ex: 09:00)');
    const byMinute = {};
    for (const t of times) {
      const m = t.match(/^(\d{1,2})(?::|h)?(\d{2})?$/);
      if (!m || +m[1] > 23 || +(m[2] || 0) > 59) throw new Error(`horário inválido "${t}" (use HH:MM)`);
      (byMinute[+(m[2] || 0)] = byMinute[+(m[2] || 0)] || []).push(+m[1]);
    }
    const days = p.weekdays && p.weekdays !== '*' ? p.weekdays : '*';
    // um cron por minuto distinto
    return Object.entries(byMinute).map(([min, hours]) => `${min} ${hours.join(',')} * * ${days}`);
  }
  if (p.mode === 'cron') return [String(p.cron || '').trim()];
  const n = Math.max(1, parseInt(p.minutes, 10) || 5);
  if (n >= 60) {
    const h = Math.max(1, Math.round(n / 60));
    return [h === 1 ? '0 * * * *' : `0 */${Math.min(h, 23)} * * *`];
  }
  return [`*/${n} * * * *`];
}

function isDue(params, date) {
  return cronOf(params).some((c) => cron.matches(c, date, config.timezone));
}

async function tick() {
  const now = new Date();
  now.setSeconds(0, 0);
  let rows = [];
  try {
    ({ rows } = await db.query(`SELECT * FROM workflows WHERE active AND nodes @> '[{"type":"schedule"}]'`));
  } catch (err) {
    console.error('[agendador]', err.message);
    return;
  }
  for (const wf of rows) {
    for (const node of wf.nodes || []) {
      if (node.type !== 'schedule' || node.disabled) continue;
      let due = false;
      try { due = isDue(node.params, now); } catch (err) {
        console.warn(`[agendador] fluxo #${wf.id} "${node.name}": ${err.message}`);
        continue;
      }
      if (!due) continue;
      const key = `${wf.id}:${node.id}`;
      if (running.has(key)) {
        console.warn(`[agendador] fluxo #${wf.id} ainda está rodando a execução anterior; disparo das ${now.toISOString()} pulado`);
        continue;
      }
      running.add(key);
      const triggerData = { firedAt: new Date().toISOString(), scheduledFor: now.toISOString(), timezone: config.timezone, mode: 'schedule' };
      engine.start(wf, triggerData, 'schedule', { triggerNodeId: node.id })
        .then((exec) => exec.done)
        .catch((err) => console.error(`[agendador] fluxo #${wf.id}:`, err.message))
        .finally(() => running.delete(key));
    }
  }
  // limpeza de sessões expiradas (1x por hora)
  if (now.getMinutes() === 7) {
    db.query('DELETE FROM sessions WHERE expires_at IS NOT NULL AND expires_at < NOW()').catch(() => {});
  }
}

function startScheduler() {
  const schedule = () => {
    const ms = 60000 - (Date.now() % 60000) + 200; // logo após a virada do minuto
    timer = setTimeout(() => { tick().finally(schedule); }, ms);
  };
  schedule();
}

function stopScheduler() { clearTimeout(timer); }

/** Para o editor: valida e mostra os próximos disparos. */
function preview(params, n = 3) {
  const list = cronOf(params);
  const runs = list.flatMap((c) => cron.nextRuns(c, config.timezone, n)).sort((a, b) => a - b).slice(0, n);
  const fmt = new Intl.DateTimeFormat('pt-BR', { timeZone: config.timezone, dateStyle: 'short', timeStyle: 'short' });
  return { timezone: config.timezone, crons: list, next: runs.map((d) => fmt.format(d)) };
}

module.exports = { startScheduler, stopScheduler, preview, cronOf, isDue };
