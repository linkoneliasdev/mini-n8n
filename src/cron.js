/**
 * Cron de 5 campos (minuto hora dia-do-mês mês dia-da-semana), sem dependências.
 * Aceita: *  5  1,15  1-5  * /10 (sem espaço)  1-30/5  e nomes jan..dez / sun..sat (em inglês).
 * Dia da semana: 0 ou 7 = domingo. Se dia-do-mês E dia-da-semana forem restritos, vale qualquer um (padrão cron).
 */
const RANGES = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 7]];
const NAMES = [
  null, null, null,
  { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 },
  { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 },
];
const ALIASES = { '@hourly': '0 * * * *', '@daily': '0 0 * * *', '@midnight': '0 0 * * *', '@weekly': '0 0 * * 0', '@monthly': '0 0 1 * *', '@yearly': '0 0 1 1 *' };

function parseField(str, i) {
  const [min, max] = RANGES[i];
  const set = new Set();
  const num = (s) => {
    const k = s.toLowerCase();
    const v = NAMES[i] && k in NAMES[i] ? NAMES[i][k] : Number(s);
    if (!Number.isInteger(v) || v < min || v > max) throw new Error(`valor inválido "${s}" (use ${min}-${max})`);
    return v;
  };
  for (const part of str.split(',')) {
    const [range, stepStr] = part.split('/');
    const step = stepStr === undefined ? 1 : Number(stepStr);
    if (!Number.isInteger(step) || step < 1) throw new Error(`passo inválido "${part}"`);
    let a, b;
    if (range === '*') { a = min; b = max; }
    else if (range.includes('-')) { const [x, y] = range.split('-'); a = num(x); b = num(y); }
    else { a = num(range); b = stepStr === undefined ? a : max; }
    if (a > b) throw new Error(`intervalo invertido "${part}"`);
    for (let v = a; v <= b; v += step) set.add(i === 4 && v === 7 ? 0 : v);
  }
  return { set, any: str === '*' };
}

function parse(expr) {
  const src = ALIASES[String(expr || '').trim().toLowerCase()] || String(expr || '').trim();
  const parts = src.split(/\s+/);
  if (parts.length !== 5) throw new Error('use 5 campos: minuto hora dia mês dia-da-semana (ex: "0 9 * * 1-5")');
  const f = parts.map((p, i) => {
    try { return parseField(p, i); } catch (e) { throw new Error(`campo ${['minuto', 'hora', 'dia', 'mês', 'dia da semana'][i]}: ${e.message}`); }
  });
  return { minute: f[0], hour: f[1], dom: f[2], month: f[3], dow: f[4] };
}

/** Partes da data no fuso indicado: { minute, hour, day, month, weekday } */
function partsIn(date, timeZone) {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone, hour12: false, minute: 'numeric', hour: 'numeric', day: 'numeric', month: 'numeric', weekday: 'short',
  });
  const p = Object.fromEntries(fmt.formatToParts(date).map((x) => [x.type, x.value]));
  return {
    minute: Number(p.minute), hour: Number(p.hour) % 24, day: Number(p.day), month: Number(p.month),
    weekday: { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }[p.weekday],
  };
}

function matches(cron, date, timeZone) {
  const c = typeof cron === 'string' ? parse(cron) : cron;
  const t = partsIn(date, timeZone);
  if (!c.minute.set.has(t.minute) || !c.hour.set.has(t.hour) || !c.month.set.has(t.month)) return false;
  const domOk = c.dom.set.has(t.day), dowOk = c.dow.set.has(t.weekday);
  if (c.dom.any || c.dow.any) return domOk && dowOk;
  return domOk || dowOk;
}

/** Próximas n execuções a partir de agora (para mostrar no editor). */
function nextRuns(expr, timeZone, n = 3, from = new Date()) {
  const c = parse(expr);
  const out = [];
  const d = new Date(Math.floor(from.getTime() / 60000) * 60000 + 60000);
  for (let i = 0; i < 366 * 24 * 60 && out.length < n; i++, d.setTime(d.getTime() + 60000)) {
    if (matches(c, d, timeZone)) out.push(new Date(d));
  }
  return out;
}

module.exports = { parse, matches, nextRuns, partsIn };
