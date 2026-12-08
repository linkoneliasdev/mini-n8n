/**
 * Atualização pelo painel.
 *  - check():  busca no GitHub (git fetch) se há versão nova e o que mudou
 *  - start():  dispara o update.sh "desacoplado" do processo do app,
 *              porque o update reinicia o app (e não pode morrer junto)
 *  - status(): estado + log do último update (.update/state.json e .update/update.log)
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile, spawn } = require('child_process');

const APP_DIR = path.join(__dirname, '..');
const STATE_DIR = path.join(APP_DIR, '.update');
const STATE_FILE = path.join(STATE_DIR, 'state.json');
const LOG_FILE = path.join(STATE_DIR, 'update.log');
const BRANCH = process.env.UPDATE_BRANCH || 'main';
const CHECK_TTL = 10 * 60 * 1000;

let cache = null; // { at, data }

function git(args, timeout = 30000) {
  return new Promise((resolve, reject) => {
    execFile('git', args, { cwd: APP_DIR, timeout, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }, (err, stdout, stderr) => {
      if (err) return reject(new Error((stderr || err.message).trim()));
      resolve(stdout.trim());
    });
  });
}

const hasGit = () => fs.existsSync(path.join(APP_DIR, '.git'));

async function info(ref) {
  const [version, date] = await Promise.all([
    git(['describe', '--tags', '--always', ref]).catch(() => git(['rev-parse', '--short', ref])),
    git(['log', '-1', '--format=%cI', ref]),
  ]);
  return { version, commit: await git(['rev-parse', '--short', ref]), date };
}

/** true se o update.sh está rodando agora (a trava está ocupada) */
function isLocked() {
  return new Promise((resolve) => {
    const lock = path.join(STATE_DIR, 'lock');
    if (!fs.existsSync(lock)) return resolve(false);
    execFile('flock', ['-n', lock, 'true'], (err) => resolve(!!err));
  });
}

function readState() {
  try { return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); } catch (_) { return null; }
}

async function check(force) {
  if (!hasGit()) {
    return { enabled: false, reason: 'Esta instalação não veio do GitHub (sem .git). Reinstale com o instalador para ativar as atualizações.' };
  }
  if (!force && cache && Date.now() - cache.at < CHECK_TTL) return cache.data;

  const current = await info('HEAD');
  let fetchError = null;
  try { await git(['fetch', '--quiet', '--tags', '--force', 'origin', BRANCH], 60000); } catch (e) { fetchError = e.message; }

  let latest = current, changes = [], available = false;
  try {
    latest = await info(`origin/${BRANCH}`);
    const [head, remote] = await Promise.all([git(['rev-parse', 'HEAD']), git(['rev-parse', `origin/${BRANCH}`])]);
    if (head !== remote) {
      const ahead = await git(['merge-base', '--is-ancestor', head, remote]).then(() => true, () => false);
      available = ahead;
      if (ahead) changes = (await git(['log', '--no-merges', '--format=%s', `${head}..${remote}`])).split('\n').filter(Boolean).slice(0, 50);
    }
  } catch (e) { fetchError = fetchError || e.message; }

  const dirty = (await git(['status', '--porcelain', '--untracked-files=no'])).split('\n').filter(Boolean);
  const data = {
    enabled: true, current, latest, available, changes,
    localChanges: dirty.length > 0,
    error: fetchError ? `Não foi possível consultar o GitHub: ${fetchError}` : null,
    checkedAt: new Date().toISOString(),
  };
  cache = { at: Date.now(), data };
  return data;
}

async function status() {
  const running = await isLocked();
  let state = readState();
  // update marcado como "rodando" mas sem a trava = foi interrompido (ex.: reboot)
  if (state && state.state === 'running' && !running) state = { ...state, state: 'failed', interrupted: true };
  let log = '';
  try {
    log = fs.readFileSync(LOG_FILE, 'utf8').replace(/\x1b\[[0-9;]*m/g, '').split('\n').slice(-300).join('\n');
  } catch (_) { /* sem log ainda */ }
  return { running, state, log };
}

async function start() {
  if (!hasGit()) throw Object.assign(new Error('Atualização indisponível: instalação sem .git'), { status: 400 });
  if (await isLocked()) throw Object.assign(new Error('Já existe uma atualização em andamento'), { status: 409 });

  const id = crypto.randomBytes(6).toString('hex');
  fs.mkdirSync(STATE_DIR, { recursive: true });
  fs.writeFileSync(STATE_FILE, JSON.stringify({ state: 'running', id, from: '', to: '', at: new Date().toISOString() }) + '\n');
  fs.writeFileSync(LOG_FILE, 'Iniciando atualização...\n');
  cache = null;

  const env = { ...process.env, UPDATE_ID: id, FORCE: '' };
  const script = path.join(APP_DIR, 'update.sh');
  if (process.env.INVOCATION_ID && fs.existsSync('/usr/bin/systemd-run')) {
    // rodando como serviço systemd: o restart mata tudo do serviço, então o update roda numa unidade própria
    spawn('systemd-run', ['--quiet', '--collect', `--unit=mini-n8n-update-${id}`, `--working-directory=${APP_DIR}`,
      `--setenv=UPDATE_ID=${id}`, `--setenv=PATH=${process.env.PATH}`, 'bash', script],
    { cwd: APP_DIR, env, detached: true, stdio: 'ignore' }).unref();
  } else {
    // PM2 / manual: "&" + setsid faz o update virar filho do init, então o restart do app não o encerra
    spawn('bash', ['-c', 'setsid bash "$0" </dev/null >/dev/null 2>&1 &', script],
      { cwd: APP_DIR, env, detached: true, stdio: 'ignore' }).unref();
  }
  return { id };
}

module.exports = { check, status, start };
