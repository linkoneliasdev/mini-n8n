#!/usr/bin/env bash
# =====================================================================
#  mini-n8n - atualizador
#
#  Uso (na pasta do projeto, com o mesmo usuário que roda o PM2;
#  se instalou com install.sh, use sudo):
#     sudo bash update.sh            # atualiza para a última versão da branch (main)
#     sudo bash update.sh v1.2.0     # vai para uma versão (tag) específica
#     sudo bash update.sh --check    # só mostra se há atualização
#
#  O que é preservado: o banco (fluxos, execuções, variáveis), o .env e o backups/.
#  Antes de trocar o código ele faz backup do banco e do .env em backups/.
#  Se o app não subir depois do update, o código anterior é restaurado sozinho.
#
#  Variáveis opcionais: BRANCH=main  APP_NAME=mini-n8n  KEEP_BACKUPS=10
#                       SKIP_BACKUP=1  FORCE=1 (descarta alterações locais no código)
# =====================================================================

# Tudo fica dentro de main(): o bash lê a função inteira antes de executar,
# então não tem problema este arquivo ser substituído pelo próprio update.
main() {
  set -euo pipefail

  local APP_DIR; APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  local APP_NAME="${APP_NAME:-mini-n8n}"
  local BRANCH="${BRANCH:-main}"
  local KEEP_BACKUPS="${KEEP_BACKUPS:-10}"
  local TARGET_REF="" CHECK_ONLY=0

  for arg in "$@"; do
    case "$arg" in
      --check) CHECK_ONLY=1 ;;
      -h|--help) sed -n '2,17p' "${BASH_SOURCE[0]}"; exit 0 ;;
      *) TARGET_REF="$arg" ;;
    esac
  done

  cd "$APP_DIR"
  # instalação em modo painel: Node próprio dentro do projeto
  [ -x "$APP_DIR/.runtime/node/bin/node" ] && export PATH="$APP_DIR/.runtime/node/bin:$PATH"

  # ------------------------------------------------------------ trava (evita 2 updates juntos)
  STATE_DIR="$APP_DIR/.update"
  mkdir -p "$STATE_DIR"
  exec 9>"$STATE_DIR/lock"
  if ! flock -n 9; then red "Já existe um update em andamento."; exit 1; fi

  # log (lido pelo painel) + status em .update/state.json
  if [ "$CHECK_ONLY" -eq 0 ]; then
    exec > >(tee "$STATE_DIR/update.log") 2>&1
    FROM=""; TO=""
    set_state running
    trap 'on_exit $?' EXIT
  fi

  # ------------------------------------------------------------ pré-requisitos
  command -v git >/dev/null || { red "git não está instalado (apt-get install -y git)"; exit 1; }
  [ -d .git ] || { red "Esta pasta não é um repositório git. Veja 'Atualizações' no README."; exit 1; }
  [ -f .env ] || { red "Arquivo .env não encontrado em $APP_DIR"; exit 1; }
  git config --global --get-all safe.directory 2>/dev/null | grep -qxF "$APP_DIR" \
    || git config --global --add safe.directory "$APP_DIR" >/dev/null 2>&1 || true

  # ------------------------------------------------------------ busca a versão nova
  green "==> Buscando atualizações"
  git fetch --quiet --tags --force origin "$BRANCH"
  local CURRENT TARGET
  CURRENT="$(git rev-parse HEAD)"
  if [ -n "$TARGET_REF" ]; then
    TARGET="$(git rev-parse --verify --quiet "${TARGET_REF}^{commit}")" \
      || { red "Versão '$TARGET_REF' não encontrada. Disponíveis: $(git tag --sort=-v:refname | head -5 | tr '\n' ' ')"; exit 1; }
  else
    TARGET="$(git rev-parse "origin/$BRANCH")"
  fi

  echo " Versão atual: $(describe "$CURRENT")"
  echo " Versão nova:  $(describe "$TARGET")"
  FROM="$(describe_short "$CURRENT")"; TO="$(describe_short "$TARGET")"
  if [ "$CURRENT" = "$TARGET" ]; then
    green "Já está na versão mais recente."
    [ "$CHECK_ONLY" -eq 0 ] && set_state uptodate
    exit 0
  fi

  echo; yellow "Mudanças:"
  if git merge-base --is-ancestor "$CURRENT" "$TARGET"; then
    git --no-pager log --no-merges --format='  - %s' "$CURRENT..$TARGET" | head -30
  else
    echo "  (voltando ou trocando para outra versão)"
  fi
  echo
  [ "$CHECK_ONLY" -eq 1 ] && exit 0

  # ------------------------------------------------------------ alterações locais no código
  if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
    if [ -n "${FORCE:-}" ]; then
      local STASH_MSG; STASH_MSG="update-$(date +%Y%m%d-%H%M%S)"
      git stash push --quiet -m "$STASH_MSG"
      yellow "Alterações locais guardadas em 'git stash' ($STASH_MSG)."
    else
      red "Há arquivos do sistema alterados manualmente nesta instalação:"
      git status --short --untracked-files=no
      red "Rode com FORCE=1 para guardá-los (git stash) e continuar."
      exit 1
    fi
  fi

  # ------------------------------------------------------------ backup
  mkdir -p backups; chmod 700 backups
  local STAMP; STAMP="$(date +%Y%m%d-%H%M%S)-$(git rev-parse --short "$CURRENT")"
  cp .env "backups/env-$STAMP"; chmod 600 "backups/env-$STAMP"
  if [ -z "${SKIP_BACKUP:-}" ]; then
    green "==> Backup do banco"
    { command -v pg_dump >/dev/null || [ -x /www/server/pgsql/bin/pg_dump ]; } || { red "pg_dump não encontrado (apt-get install -y postgresql-client). Use SKIP_BACKUP=1 para pular."; exit 1; }
    load_db_env
    # usa o pg_dump mais novo instalado (precisa ser >= versão do servidor Postgres)
    # (inclui o Postgres do aaPanel em /www/server/pgsql)
    local PG_DUMP="" c v best=0
    for c in /usr/lib/postgresql/*/bin/pg_dump /www/server/pgsql/bin/pg_dump "$(command -v pg_dump || true)"; do
      [ -x "$c" ] || continue
      v="$("$c" --version 2>/dev/null | grep -oE '[0-9]+' | head -1)"
      if [ "${v:-0}" -gt "$best" ]; then best="$v"; PG_DUMP="$c"; fi
    done
    PG_DUMP="${PG_DUMP:-pg_dump}"
    if ! "$PG_DUMP" --format=custom --no-owner --file="backups/db-$STAMP.dump" "${PG_ARGS[@]}"; then
      rm -f "backups/db-$STAMP.dump"
      red "Não foi possível fazer o backup do banco; a atualização foi cancelada e nada foi alterado."
      red "Se o erro for 'version mismatch', instale o cliente do Postgres na mesma versão do servidor"
      red "(ex: apt-get install -y postgresql-client-16) ou, por sua conta e risco, rode: sudo SKIP_BACKUP=1 bash update.sh"
      exit 1
    fi
    chmod 600 "backups/db-$STAMP.dump"
    echo " backups/db-$STAMP.dump ($(du -h "backups/db-$STAMP.dump" | cut -f1))"
    # remove os mais antigos
    ls -1t backups/db-*.dump 2>/dev/null | tail -n +"$((KEEP_BACKUPS + 1))" | xargs -r rm -f
    ls -1t backups/env-* 2>/dev/null | tail -n +"$((KEEP_BACKUPS + 1))" | xargs -r rm -f
  else
    yellow "Backup do banco pulado (SKIP_BACKUP=1)."
  fi

  # ------------------------------------------------------------ troca o código
  green "==> Aplicando a nova versão"
  # só mexe em arquivos versionados: .env, backups/ e node_modules/ ficam intactos
  git reset --quiet --hard "$TARGET"
  merge_env
  install_deps

  # ------------------------------------------------------------ reinicia e verifica
  green "==> Reiniciando"
  restart_app
  if wait_healthy; then
    green "================================================================"
    green " Atualizado para $(describe "$TARGET")"
    green "================================================================"
    set_state success
    exit 0
  fi

  # ------------------------------------------------------------ rollback
  red "O app não respondeu depois do update. Voltando para a versão anterior..."
  git reset --quiet --hard "$CURRENT"
  install_deps
  restart_app
  if wait_healthy; then
    yellow "Versão anterior restaurada e funcionando: $(describe "$CURRENT")"
    set_state rolled_back
  else
    red "A versão anterior também não subiu. Veja: pm2 logs $APP_NAME"
    set_state failed
  fi
  if [ -f "backups/db-$STAMP.dump" ]; then
    yellow "Se precisar restaurar o banco como estava antes do update:"
    yellow "  veja 'Restaurar um backup do banco' em docs/INSTALACAO.md (arquivo: backups/db-$STAMP.dump)"
  fi
  exit 1
}

# ===================================================================== helpers
green()  { echo -e "\e[32m$*\e[0m"; }
yellow() { echo -e "\e[33m$*\e[0m"; }
red()    { echo -e "\e[31m$*\e[0m" >&2; }

describe_short() { git describe --tags --always "$1" 2>/dev/null || git rev-parse --short "$1"; }

set_state() { # grava o status para o painel: running | success | failed | rolled_back | uptodate
  printf '{"state":"%s","id":"%s","from":"%s","to":"%s","at":"%s"}\n' \
    "$1" "${UPDATE_ID:-cli}" "${FROM:-}" "${TO:-}" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$STATE_DIR/state.json.tmp"
  mv -f "$STATE_DIR/state.json.tmp" "$STATE_DIR/state.json"
  CUR_STATE="$1"
}

on_exit() { # erro inesperado no meio do caminho (set -e): marca como falha
  if [ "${CUR_STATE:-}" = "running" ]; then
    red "Update interrompido por erro (código $1)."
    set_state failed
  fi
}

describe() { # versão legível de um commit: tag mais próxima + hash + data
  local d; d="$(git describe --tags --always "$1" 2>/dev/null || git rev-parse --short "$1")"
  echo "$d ($(git log -1 --format=%cd --date=format:'%d/%m/%Y %H:%M' "$1"))"
}

env_get() { # lê uma chave do .env (sem aspas)
  local v; v="$(grep -E "^$1=" .env | tail -1 | cut -d= -f2- || true)"
  v="${v%\"}"; v="${v#\"}"; v="${v%\'}"; v="${v#\'}"
  echo "$v"
}

load_db_env() {
  PG_ARGS=()
  local url; url="$(env_get DATABASE_URL)"
  if [ -n "$url" ]; then
    PG_ARGS=(--dbname="$url")
  else
    export PGHOST PGPORT PGUSER PGPASSWORD PGDATABASE
    PGHOST="$(env_get DB_HOST)"; PGHOST="${PGHOST:-localhost}"
    PGPORT="$(env_get DB_PORT)"; PGPORT="${PGPORT:-5432}"
    PGUSER="$(env_get DB_USER)"
    PGPASSWORD="$(env_get DB_PASSWORD)"
    PGDATABASE="$(env_get DB_NAME)"
  fi
}

merge_env() { # acrescenta ao .env as chaves novas do .env.example, sem alterar as existentes
  [ -f .env.example ] || return 0
  local added=0 key line
  while IFS= read -r line; do
    [[ "$line" =~ ^([A-Z_][A-Z0-9_]*)= ]] || continue
    key="${BASH_REMATCH[1]}"
    grep -qE "^#?[[:space:]]*$key=" .env && continue
    [ "$added" -eq 0 ] && printf '\n# ---- adicionado pelo update em %s ----\n' "$(date '+%d/%m/%Y')" >> .env
    echo "$line" >> .env
    yellow " Nova configuração no .env: $line"
    added=1
  done < .env.example
}

install_deps() {
  green "==> Instalando dependências"
  npm ci --omit=dev --no-audit --no-fund --loglevel=error \
    || npm install --omit=dev --no-audit --no-fund --loglevel=error
}

restart_app() {
  if command -v pm2 >/dev/null && pm2 describe "$APP_NAME" >/dev/null 2>&1; then
    pm2 restart "$APP_NAME" --update-env >/dev/null
  elif command -v systemctl >/dev/null && systemctl list-unit-files "$APP_NAME.service" 2>/dev/null | grep -q "$APP_NAME"; then
    systemctl restart "$APP_NAME"
  else
    yellow "Não achei o processo '$APP_NAME' no PM2 nem no systemd. Reinicie o app manualmente."
  fi
}

wait_healthy() { # espera o /health responder ok (até ~60s; o app tenta o banco por 30s)
  local port; port="${PORT:-$(env_get PORT)}"; port="${port:-3000}"
  local i
  for i in $(seq 1 30); do
    sleep 2
    if curl -fsS --max-time 3 "http://127.0.0.1:$port/health" 2>/dev/null | grep -q '"ok":true'; then
      return 0
    fi
  done
  return 1
}

main "$@"
exit
