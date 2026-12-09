#!/usr/bin/env bash
# =====================================================================
#  mini-n8n - instalador para VPS Ubuntu/Debian (sem Docker)
#
#  Dois modos, escolhidos automaticamente:
#   - VPS LIMPA: instala Node.js 22, PostgreSQL, PM2, Nginx e SSL grátis (Let's Encrypt).
#   - VPS COM PAINEL (aaPanel, CloudPanel, CyberPanel, HestiaCP, Plesk, Coolify...) ou com
#     outro servidor web já usando as portas 80/443: NÃO instala Nginx/SSL, não mexe no
#     firewall nem no Node/PM2 do sistema. Usa um Node próprio dentro da pasta do projeto,
#     roda como serviço systemd numa porta livre e mostra como criar o proxy reverso no painel.
#
#  Instalação direto do GitHub (como root):
#     curl -fsSL https://raw.githubusercontent.com/linkoneliasdev/mini-n8n/main/install.sh | sudo bash
#     curl -fsSL https://raw.githubusercontent.com/linkoneliasdev/mini-n8n/main/install.sh | sudo bash -s -- flows.meudominio.com voce@email.com
#  ou baixando o arquivo:
#     wget https://raw.githubusercontent.com/linkoneliasdev/mini-n8n/main/install.sh && sudo bash install.sh
#
#  Uso dentro da pasta do projeto:
#     sudo bash install.sh                       # pergunta domínio e e-mail
#     sudo bash install.sh flows.meudominio.com voce@email.com
#     SKIP_SSL=1 sudo bash install.sh flows.meudominio.com   # sem HTTPS
#
#  Opções: INSTALL_DIR=/var/www/mini-n8n  REPO_URL=...  BRANCH=main
#          MODE=standalone|panel   (força o modo em vez de detectar)
#          APP_PORT_INTERNAL=3000  (porta inicial; se estiver ocupada, usa a próxima livre)
#  Antes: aponte o DNS (registro A) do domínio para o IP da VPS.
#  Depois, para atualizar: botão "Atualizar" no painel ou  sudo bash /var/www/mini-n8n/update.sh
# =====================================================================
set -euo pipefail

REPO_URL="${REPO_URL:-https://github.com/linkoneliasdev/mini-n8n.git}"
INSTALL_DIR="${INSTALL_DIR:-/var/www/mini-n8n}"
BRANCH="${BRANCH:-main}"

# Modo "download": o script foi executado fora do projeto (via curl | bash ou baixado sozinho).
# Baixa o sistema do GitHub em $INSTALL_DIR e continua a instalação com o install.sh de lá.
bootstrap() {
  if [ "$(id -u)" -ne 0 ]; then echo "Execute como root (sudo)."; exit 1; fi
  command -v apt-get >/dev/null || { echo "Este instalador suporta apenas Ubuntu/Debian."; exit 1; }
  if [ -d "$INSTALL_DIR/.git" ]; then
    echo "O mini-n8n já está instalado em $INSTALL_DIR."
    echo "Para atualizar: botão 'Atualizar' no painel ou  sudo bash $INSTALL_DIR/update.sh"
    echo "Para reconfigurar (domínio/SSL):  sudo bash $INSTALL_DIR/install.sh"
    exit 0
  fi
  if [ -e "$INSTALL_DIR" ] && [ -n "$(ls -A "$INSTALL_DIR" 2>/dev/null)" ]; then
    echo "A pasta $INSTALL_DIR já existe e não está vazia. Use INSTALL_DIR=/outro/caminho."; exit 1
  fi
  echo "==> Baixando o mini-n8n de $REPO_URL"
  if ! command -v git >/dev/null; then
    apt-get update -y && apt-get install -y git ca-certificates
  fi
  mkdir -p "$(dirname "$INSTALL_DIR")"
  git clone --branch "$BRANCH" "$REPO_URL" "$INSTALL_DIR"
  # via "curl | bash" a entrada padrão é o próprio script: as perguntas precisam vir do terminal
  if [ -r /dev/tty ] && [ -t 1 ]; then
    exec bash "$INSTALL_DIR/install.sh" "$@" < /dev/tty
  fi
  exec bash "$INSTALL_DIR/install.sh" "$@"
}

SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]:-.}")" 2>/dev/null && pwd || echo "")"
if [ -z "${BASH_SOURCE[0]:-}" ] || [ ! -f "$SELF_DIR/src/server.js" ]; then bootstrap "$@"; exit $?; fi

APP_DIR="$SELF_DIR"
APP_NAME="mini-n8n"
APP_PORT_INTERNAL="${APP_PORT_INTERNAL:-3000}"

green() { echo -e "\e[32m$*\e[0m"; }
yellow() { echo -e "\e[33m$*\e[0m"; }
red() { echo -e "\e[31m$*\e[0m"; }

if [ "$(id -u)" -ne 0 ]; then red "Execute como root: sudo bash install.sh"; exit 1; fi
if ! command -v apt-get >/dev/null; then red "Este script suporta apenas Ubuntu/Debian."; exit 1; fi

env_get() { [ -f "$APP_DIR/.env" ] && grep -E "^$1=" "$APP_DIR/.env" | tail -1 | cut -d= -f2- || true; }

# =====================================================================
#  Detecção do ambiente
# =====================================================================
PANEL=""      # nome do painel encontrado
PANEL_WEB=""  # servidor web que o painel usa (informativo)
DOCKER_PROXY=0

detect_panel() {
  if [ -d /www/server/panel ]; then
    PANEL="aaPanel"
    if [ -x /www/server/nginx/sbin/nginx ]; then PANEL_WEB="Nginx"
    elif [ -d /www/server/apache ]; then PANEL_WEB="Apache"
    elif [ -d /usr/local/lsws ]; then PANEL_WEB="OpenLiteSpeed"; fi
  elif [ -d /usr/local/CyberCP ]; then PANEL="CyberPanel"; PANEL_WEB="OpenLiteSpeed"
  elif command -v clpctl >/dev/null 2>&1 || [ -d /home/clp ]; then PANEL="CloudPanel"; PANEL_WEB="Nginx"
  elif [ -d /usr/local/hestia ]; then PANEL="HestiaCP"
  elif [ -d /usr/local/vesta ]; then PANEL="VestaCP"
  elif [ -d /usr/local/psa ] || [ -d /opt/psa ]; then PANEL="Plesk"
  elif [ -d /usr/local/cpanel ]; then PANEL="cPanel"; PANEL_WEB="Apache"
  elif [ -d /usr/local/ispconfig ]; then PANEL="ISPConfig"
  elif [ -d /usr/share/webmin/virtual-server ] || [ -d /usr/libexec/webmin/virtual-server ]; then PANEL="Virtualmin"
  elif [ -d /data/coolify ]; then PANEL="Coolify"; DOCKER_PROXY=1
  elif [ -d /etc/easypanel ]; then PANEL="EasyPanel"; DOCKER_PROXY=1
  elif [ -d /etc/dokploy ]; then PANEL="Dokploy"; DOCKER_PROXY=1
  elif [ -d /captain ]; then PANEL="CapRover"; DOCKER_PROXY=1
  fi
}

# processo escutando na porta (vazio se livre)
port_owner() {
  local name
  name="$(ss -Hltnp "( sport = :$1 )" 2>/dev/null | grep -o 'users:(("[^"]*"' | head -1 | sed 's/users:(("//' || true)"
  if [ -z "$name" ] && ss -Hltn "( sport = :$1 )" 2>/dev/null | grep -q .; then name="processo desconhecido"; fi
  echo "$name"
}
port_busy() { ss -Hltn "( sport = :$1 )" 2>/dev/null | grep -q .; }

detect_panel
WEB80="$(port_owner 80)"; WEB443="$(port_owner 443)"
WEB_OWNER="${WEB80:-$WEB443}"
OUR_NGINX=0; [ -f /etc/nginx/sites-available/$APP_NAME ] && OUR_NGINX=1

# nginx "do sistema" (apt, /etc/nginx) sem painel: dá para só acrescentar um site, sem atrapalhar os outros
SYSTEM_NGINX=0
if [ -z "$PANEL" ] && [ "$WEB_OWNER" = "nginx" ] && [ -d /etc/nginx/sites-enabled ] \
   && dpkg -s nginx >/dev/null 2>&1 && [ ! -d /www/server/nginx ]; then
  SYSTEM_NGINX=1
fi

MODE="${MODE:-$(env_get INSTALL_MODE)}"
if [ -z "$MODE" ]; then
  if [ -n "$PANEL" ]; then MODE="panel"
  elif [ -n "$WEB_OWNER" ] && [ "$SYSTEM_NGINX" -eq 0 ] && [ "$OUR_NGINX" -eq 0 ]; then MODE="panel"; PANEL="Servidor web existente"
  else MODE="standalone"
  fi
fi
case "$MODE" in standalone|panel) ;; *) red "MODE inválido: $MODE (use standalone ou panel)"; exit 1 ;; esac

echo
if [ "$MODE" = "panel" ]; then
  yellow "================================================================"
  yellow " Detectado: ${PANEL:-painel/servidor web existente}${PANEL_WEB:+ ($PANEL_WEB)}${WEB_OWNER:+ · portas 80/443 em uso por: $WEB_OWNER}"
  yellow " Modo PAINEL: nada do que já existe na VPS será alterado."
  yellow "  - não instala Nginx/Apache nem SSL (o SSL fica com o painel)"
  yellow "  - não mexe no firewall, nem no Node/PM2 do sistema"
  yellow "  - usa um Node próprio em $APP_DIR/.runtime e roda como serviço '$APP_NAME'"
  yellow " No final você só cria um proxy reverso no painel apontando para o app."
  yellow "================================================================"
else
  green "Modo VPS LIMPA: instala Nginx + SSL."
  [ "$SYSTEM_NGINX" -eq 1 ] && green "Nginx já existe: o mini-n8n será adicionado como um site novo, sem mexer nos outros."
fi
echo

# =====================================================================
#  Perguntas
# =====================================================================
DOMAIN="${1:-}"
EMAIL="${2:-}"
[ -z "$DOMAIN" ] && read -rp "Domínio (ex: flows.meudominio.com) ou IP da VPS: " DOMAIN
[ -z "$DOMAIN" ] && { red "Domínio/IP é obrigatório."; exit 1; }
IS_IP=0; [[ "$DOMAIN" =~ ^[0-9.]+$ ]] && IS_IP=1
if [ "$MODE" = "standalone" ]; then
  if [ -z "${SKIP_SSL:-}" ] && [ -z "$EMAIL" ] && [ "$IS_IP" -eq 0 ]; then
    read -rp "E-mail para o certificado SSL (Enter para pular o SSL): " EMAIL
    [ -z "$EMAIL" ] && SKIP_SSL=1
  fi
  [ "$IS_IP" -eq 1 ] && SKIP_SSL=1
fi

# =====================================================================
#  Pacotes básicos (só adiciona; nada é removido nem atualizado à força)
# =====================================================================
green "==> Instalando pacotes básicos"
apt-get update -y
apt-get install -y curl ca-certificates gnupg openssl git xz-utils iproute2
[ "$MODE" = "standalone" ] && apt-get install -y nginx

# para o próprio app (se for reinstalação), para a porta dele aparecer livre
if command -v pm2 >/dev/null && pm2 describe "$APP_NAME" >/dev/null 2>&1; then
  pm2 delete "$APP_NAME" >/dev/null 2>&1 || true
  pm2 save --force >/dev/null 2>&1 || true   # para não "ressuscitar" no boot
fi
systemctl stop "$APP_NAME" >/dev/null 2>&1 || true

# =====================================================================
#  Node.js
# =====================================================================
NODE_BIN_DIR=""
install_private_node() {
  # Node 22 dentro da pasta do projeto: não interfere no Node do sistema/painel
  local dir="$APP_DIR/.runtime/node" arch base file tmp
  case "$(uname -m)" in
    x86_64) arch=x64 ;; aarch64|arm64) arch=arm64 ;; armv7l) arch=armv7l ;;
    *) red "Arquitetura não suportada: $(uname -m)"; exit 1 ;;
  esac
  if [ -x "$dir/bin/node" ] && "$dir/bin/node" -v 2>/dev/null | grep -q '^v22\.'; then
    green "Node próprio já instalado: $("$dir/bin/node" -v)"
  else
    green "==> Baixando Node.js 22 (privado, em $dir)"
    base="https://nodejs.org/dist/latest-v22.x"
    tmp="$(mktemp -d)"
    curl -fsSL "$base/SHASUMS256.txt" -o "$tmp/SHASUMS256.txt"
    file="$(awk -v s="linux-$arch.tar.xz" '$2 ~ s"$" {print $2; exit}' "$tmp/SHASUMS256.txt")"
    [ -n "$file" ] || { red "Não achei o Node 22 para linux-$arch"; exit 1; }
    curl -fsSL "$base/$file" -o "$tmp/$file"
    (cd "$tmp" && grep " $file\$" SHASUMS256.txt | sha256sum -c --quiet -) || { red "Checksum do Node não confere"; exit 1; }
    rm -rf "$dir"; mkdir -p "$dir"
    tar -xJf "$tmp/$file" -C "$dir" --strip-components=1
    rm -rf "$tmp"
  fi
  NODE_BIN_DIR="$dir/bin"
}

if [ "$MODE" = "panel" ]; then
  install_private_node
  export PATH="$NODE_BIN_DIR:$PATH"
else
  NEED_NODE=1
  if command -v node >/dev/null; then
    NODE_MAJOR=$(node -v | sed 's/v\([0-9]*\).*/\1/')
    [ "$NODE_MAJOR" -ge 18 ] && NEED_NODE=0
  fi
  if [ "$NEED_NODE" -eq 1 ]; then
    if command -v node >/dev/null; then
      # já existe um Node antigo usado por outra coisa: não troca, usa um privado
      yellow "Node $(node -v) do sistema é antigo; para não afetar outros apps, o mini-n8n usará um Node próprio."
      install_private_node
      export PATH="$NODE_BIN_DIR:$PATH"
    else
      green "==> Instalando Node.js 22"
      curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
      apt-get install -y nodejs
    fi
  fi
fi
green "Node $(node -v) / npm $(npm -v)"

# =====================================================================
#  PostgreSQL
#  Reaproveita um Postgres existente (só cria o usuário/banco mini_n8n).
#  Se houver um Postgres sem acesso de administrador (ex: de painel), instala
#  um próprio pelo apt numa porta livre, sem tocar no outro.
# =====================================================================
green "==> Configurando PostgreSQL"
DB_NAME="mini_n8n"; DB_USER="mini_n8n"
DB_HOST_ENV="localhost"; DB_PORT_ENV=""
PSQL=()

pg_try() { # pg_try <psql> [args...] : true se conseguir rodar SQL como superusuário
  id postgres >/dev/null 2>&1 || return 1
  timeout 10 sudo -u postgres "$@" -tAc "SELECT 1" </dev/null 2>/dev/null | grep -q 1
}

find_pg() {
  local port psql sock
  # 1) clusters do apt (Debian/Ubuntu)
  if command -v pg_lsclusters >/dev/null; then
    while read -r _ver _name port status _rest; do
      [ "$status" = "online" ] || continue
      if pg_try psql -p "$port"; then PSQL=(psql -p "$port"); DB_PORT_ENV="$port"; return 0; fi
    done < <(pg_lsclusters -h 2>/dev/null)
  fi
  # 2) Postgres instalado por painel (ex: aaPanel em /www/server/pgsql)
  for psql in /www/server/pgsql/bin/psql /usr/local/pgsql/bin/psql; do
    [ -x "$psql" ] || continue
    for sock in /tmp /var/run/postgresql; do
      for port in 5432 5433 5434; do
        if pg_try "$psql" -h "$sock" -p "$port"; then PSQL=("$psql" -h "$sock" -p "$port"); DB_PORT_ENV="$port"; return 0; fi
      done
    done
  done
  return 1
}

if [ -n "$(env_get DATABASE_URL)" ]; then
  yellow "DATABASE_URL definido no .env: usando esse banco (nada será criado)."
else
  if ! find_pg; then
    # garante que o apt não tente usar uma porta já ocupada por outro Postgres
    green "==> Instalando PostgreSQL (apt)"
    # se a porta padrão estiver ocupada o pós-instalação pode falhar ao iniciar; isso é tratado logo abaixo
    apt-get install -y postgresql postgresql-contrib || yellow "Aviso no pós-instalação do PostgreSQL; verificando..."
    if command -v pg_lsclusters >/dev/null; then
      PG_VER=""; PG_CL=""; PG_PORT=""; PG_STATUS=""
      read -r PG_VER PG_CL PG_PORT PG_STATUS _ < <(pg_lsclusters -h | head -1) || true
      if [ -n "$PG_VER" ] && [ "$PG_STATUS" != "online" ]; then
        # porta em conflito com outro Postgres (de painel/Docker): muda para uma livre
        NEWPORT=5433; while port_busy "$NEWPORT"; do NEWPORT=$((NEWPORT + 1)); done
        yellow "Porta $PG_PORT ocupada por outro serviço; o Postgres do mini-n8n vai usar a $NEWPORT"
        pg_conftool "$PG_VER" "$PG_CL" set port "$NEWPORT"
        pg_ctlcluster "$PG_VER" "$PG_CL" start || true
      fi
    fi
    systemctl enable postgresql >/dev/null 2>&1 || true
    systemctl start postgresql >/dev/null 2>&1 || true
    sleep 2
    find_pg || { red "Não consegui acessar o PostgreSQL. Veja: pg_lsclusters / journalctl -u postgresql"; exit 1; }
  fi
  green "PostgreSQL na porta $DB_PORT_ENV"

  DB_PASS="$(env_get DB_PASSWORD)"
  # não reaproveita a senha de exemplo
  if [ -z "$DB_PASS" ] || [ "$DB_PASS" = "mini_n8n" ]; then DB_PASS=$(openssl rand -hex 16); fi
  sudo -u postgres "${PSQL[@]}" -tAc "SELECT 1 FROM pg_roles WHERE rolname='$DB_USER'" | grep -q 1 \
    && sudo -u postgres "${PSQL[@]}" -qc "ALTER USER $DB_USER WITH PASSWORD '$DB_PASS';" >/dev/null \
    || sudo -u postgres "${PSQL[@]}" -qc "CREATE USER $DB_USER WITH PASSWORD '$DB_PASS';" >/dev/null
  sudo -u postgres "${PSQL[@]}" -tAc "SELECT 1 FROM pg_database WHERE datname='$DB_NAME'" | grep -q 1 \
    || sudo -u postgres "${PSQL[@]}" -qc "CREATE DATABASE $DB_NAME OWNER $DB_USER;" >/dev/null
  # Postgres de painel costuma escutar só no socket /tmp; via TCP em 127.0.0.1 funciona nos dois casos
  DB_HOST_ENV="127.0.0.1"
fi

# =====================================================================
#  Porta do app
# =====================================================================
PORT_APP="$(env_get PORT)"; PORT_APP="${PORT_APP:-$APP_PORT_INTERNAL}"
while port_busy "$PORT_APP"; do
  yellow "Porta $PORT_APP em uso por: $(port_owner "$PORT_APP"); tentando a próxima"
  PORT_APP=$((PORT_APP + 1))
done
green "App vai escutar na porta $PORT_APP"

# =====================================================================
#  .env
# =====================================================================
if [ "$MODE" = "panel" ]; then
  if [ "$IS_IP" -eq 1 ]; then
    # sem domínio não há proxy no painel: acesso direto pela porta
    PROTO="http"; PUBPORT="$PORT_APP"; LISTEN="0.0.0.0"
  else
    PROTO="https"; PUBPORT="443"; LISTEN="127.0.0.1"
    [ -n "${SKIP_SSL:-}" ] && { PROTO="http"; PUBPORT="80"; }
  fi
else
  PROTO="https"; PUBPORT="443"; LISTEN="127.0.0.1"
  [ -n "${SKIP_SSL:-}" ] && { PROTO="http"; PUBPORT="80"; }
fi
LISTEN="${APP_HOST:-$LISTEN}"

if [ ! -f "$APP_DIR/.env" ]; then
  green "==> Criando .env"
  ADMIN_PASS=$(openssl rand -base64 12 | tr -d '/+=')
  cp "$APP_DIR/.env.example" "$APP_DIR/.env"
  NEW_ENV=1
else
  yellow "==> .env já existe: atualizando domínio/porta/banco (o resto é mantido)"
  NEW_ENV=0
  # troca a senha padrão do painel, se ainda for a de exemplo
  if grep -q '^ADMIN_PASSWORD=admin123$' "$APP_DIR/.env"; then
    ADMIN_PASS=$(openssl rand -base64 12 | tr -d '/+='); NEW_ENV=1
  fi
fi
setenv() { # setenv CHAVE valor
  if grep -qE "^#?\s*$1=" "$APP_DIR/.env"; then
    sed -i -E "s|^#?\s*$1=.*|$1=$2|" "$APP_DIR/.env"
  else
    echo "$1=$2" >> "$APP_DIR/.env"
  fi
}
setenv INSTALL_MODE "$MODE"
setenv PORT "$PORT_APP"
setenv HOST "$LISTEN"
setenv APP_PROTOCOL "$PROTO"
setenv APP_DOMAIN "$DOMAIN"
setenv APP_PORT "$PUBPORT"
if [ -z "$(env_get DATABASE_URL)" ]; then
  setenv DB_HOST "$DB_HOST_ENV"
  setenv DB_PORT "$DB_PORT_ENV"
  setenv DB_USER "$DB_USER"
  setenv DB_PASSWORD "$DB_PASS"
  setenv DB_NAME "$DB_NAME"
fi
sed -i -E 's|^APP_URL=|# APP_URL=|' "$APP_DIR/.env"
[ "$NEW_ENV" -eq 1 ] && setenv ADMIN_PASSWORD "$ADMIN_PASS"
chmod 600 "$APP_DIR/.env"

# =====================================================================
#  Dependências + processo
# =====================================================================
green "==> Instalando dependências"
cd "$APP_DIR"
npm ci --omit=dev || npm install --omit=dev

start_systemd() {
  local node_bin; node_bin="$(command -v node)"
  cat > "/etc/systemd/system/$APP_NAME.service" <<EOF
# Criado pelo install.sh do mini-n8n
[Unit]
Description=mini-n8n (orquestrador de fluxos)
After=network.target

[Service]
Type=simple
WorkingDirectory=$APP_DIR
ExecStart=$node_bin $APP_DIR/src/server.js
Restart=always
RestartSec=3
Environment=NODE_ENV=production
Environment=PATH=$(dirname "$node_bin"):/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin

[Install]
WantedBy=multi-user.target
EOF
  systemctl daemon-reload
  systemctl enable "$APP_NAME" >/dev/null 2>&1
  systemctl restart "$APP_NAME"
}

if [ "$MODE" = "panel" ] || [ -n "$NODE_BIN_DIR" ]; then
  # serviço systemd próprio: não usa nem altera o PM2 que já exista na VPS
  green "==> Iniciando como serviço systemd '$APP_NAME'"
  start_systemd
else
  # se antes rodava como serviço systemd, desativa para não subir duas vezes
  if [ -f "/etc/systemd/system/$APP_NAME.service" ]; then
    systemctl disable "$APP_NAME" >/dev/null 2>&1 || true
    rm -f "/etc/systemd/system/$APP_NAME.service"; systemctl daemon-reload
  fi
  command -v pm2 >/dev/null || npm install -g pm2
  green "==> Iniciando com PM2"
  pm2 start ecosystem.config.js
  pm2 save
  systemctl is-enabled pm2-root >/dev/null 2>&1 || pm2 startup systemd -u root --hp /root >/dev/null || true
fi

# =====================================================================
#  Servidor web + SSL (só no modo VPS limpa)
# =====================================================================
if [ "$MODE" = "standalone" ]; then
  green "==> Configurando Nginx"
  NGINX_CONF="/etc/nginx/sites-available/$APP_NAME"
  sed -e "s|__DOMAIN__|$DOMAIN|g" -e "s|__PORT__|$PORT_APP|g" "$APP_DIR/deploy/nginx.conf" > "$NGINX_CONF"
  ln -sf "$NGINX_CONF" "/etc/nginx/sites-enabled/$APP_NAME"
  # o site "default" só é removido numa VPS limpa (com outros sites, ele pode estar em uso)
  if [ "$SYSTEM_NGINX" -eq 0 ] && [ -L /etc/nginx/sites-enabled/default ] \
     && [ "$(ls -1 /etc/nginx/sites-enabled | grep -vxE "default|$APP_NAME" | wc -l)" -eq 0 ]; then
    rm -f /etc/nginx/sites-enabled/default
  fi
  nginx -t
  systemctl reload nginx || systemctl start nginx

  if command -v ufw >/dev/null && ufw status | grep -q "Status: active"; then
    ufw allow 'Nginx Full' >/dev/null || true
    ufw allow OpenSSH >/dev/null || true
  fi

  if [ -z "${SKIP_SSL:-}" ]; then
    green "==> Gerando certificado SSL (Let's Encrypt)"
    apt-get install -y certbot python3-certbot-nginx
    if certbot --nginx -d "$DOMAIN" --non-interactive --agree-tos -m "$EMAIL" --redirect; then
      green "SSL ativo."
    else
      red "Falha no SSL. Verifique se o DNS de $DOMAIN aponta para esta VPS e rode:"
      red "  certbot --nginx -d $DOMAIN"
      sed -i -E "s|^APP_PROTOCOL=.*|APP_PROTOCOL=http|; s|^APP_PORT=.*|APP_PORT=80|" "$APP_DIR/.env"
      PROTO="http"
    fi
  fi
  pm2 restart "$APP_NAME" --update-env >/dev/null 2>&1 || systemctl restart "$APP_NAME"
fi

# =====================================================================
#  Conferência
# =====================================================================
HEALTHY=0
for _ in $(seq 1 20); do
  sleep 2
  if curl -fsS --max-time 3 "http://127.0.0.1:$PORT_APP/health" 2>/dev/null | grep -q '"ok":true'; then HEALTHY=1; break; fi
done

proxy_instructions() {
  local t="http://127.0.0.1:$PORT_APP"
  echo " Falta 1 passo: criar o site no painel com PROXY REVERSO para:  $t"
  echo
  case "$PANEL" in
    aaPanel)
      echo "  aaPanel:"
      echo "   1. Website > Add site > domínio: $DOMAIN  (Database: não criar · PHP: Static)"
      echo "   2. Abra o site > Reverse proxy > Add reverse proxy"
      echo "      Target URL: $t   ·  Send Domain: \$host"
      echo "   3. Aba SSL > Let's Encrypt > marque $DOMAIN > Apply  ·  ative Force HTTPS" ;;
    CloudPanel)
      echo "  CloudPanel:"
      echo "   1. Add Site > Create a Reverse Proxy > Domain: $DOMAIN · Reverse Proxy Url: $t"
      echo "   2. Abra o site > SSL/TLS > Actions > New Let's Encrypt Certificate" ;;
    CyberPanel)
      echo "  CyberPanel:"
      echo "   1. Websites > Create Website > $DOMAIN  · depois Issue SSL"
      echo "   2. Manage > vHost Conf: adicione um 'extprocessor' apontando para 127.0.0.1:$PORT_APP"
      echo "      e em Rewrite Rules: REWRITERULE ^(.*)\$ HTTP://<nome-do-extprocessor>/\$1 [P]" ;;
    HestiaCP|VestaCP)
      local tpl=/usr/local/hestia; [ "$PANEL" = "VestaCP" ] && tpl=/usr/local/vesta
      echo "  $PANEL:"
      echo "   1. Crie o Web Domain $DOMAIN com SSL (Let's Encrypt)"
      echo "   2. Em Proxy Template, use um template que faça proxy_pass para $t"
      echo "      (crie em $tpl/data/templates/web/nginx/ copiando o 'default')" ;;
    Plesk)
      echo "  Plesk:"
      echo "   1. Crie o domínio $DOMAIN e emita o SSL (Let's Encrypt)"
      echo "   2. Apache & nginx Settings > desmarque 'Proxy mode' e em 'Additional nginx directives':"
      echo "      location / { proxy_pass $t; proxy_set_header Host \$host; proxy_set_header X-Forwarded-Proto \$scheme; }" ;;
    Coolify|EasyPanel|Dokploy|CapRover)
      echo "  $PANEL: crie um serviço/rota de proxy para o domínio $DOMAIN apontando para o host na porta $PORT_APP."
      echo "  O proxy desses painéis roda em Docker e não enxerga 127.0.0.1 do host: coloque HOST=0.0.0.0"
      echo "  no $APP_DIR/.env, rode 'systemctl restart $APP_NAME' e bloqueie a porta $PORT_APP no firewall externo."
      echo "  Use como destino: http://172.17.0.1:$PORT_APP (IP do host visto pelo Docker)." ;;
    *)
      echo "  Apache (VirtualHost do domínio; precisa de 'a2enmod proxy proxy_http headers'):"
      echo "     ProxyPreserveHost On"
      echo "     ProxyPass        / $t/"
      echo "     ProxyPassReverse / $t/"
      echo "     RequestHeader set X-Forwarded-Proto \"https\""
      echo "  Nginx (server do domínio):"
      echo "     location / { proxy_pass $t; proxy_set_header Host \$host;"
      echo "                  proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;"
      echo "                  proxy_set_header X-Forwarded-Proto \$scheme; }" ;;
  esac
}

ADMIN_USER=$(env_get ADMIN_USER)
ADMIN_PASSWORD=$(env_get ADMIN_PASSWORD)
if [ "$MODE" = "panel" ]; then
  RESTART_CMD="systemctl restart $APP_NAME"; LOGS_CMD="journalctl -u $APP_NAME -f"
else
  if [ -n "$NODE_BIN_DIR" ]; then RESTART_CMD="systemctl restart $APP_NAME"; LOGS_CMD="journalctl -u $APP_NAME -f"
  else RESTART_CMD="pm2 restart $APP_NAME"; LOGS_CMD="pm2 logs $APP_NAME"; fi
fi
PUBURL="$PROTO://$DOMAIN"; [ "$MODE" = "panel" ] && [ "$IS_IP" -eq 1 ] && PUBURL="http://$DOMAIN:$PORT_APP"

echo
green "================================================================"
if [ "$HEALTHY" -eq 1 ]; then green " mini-n8n instalado e rodando!"; else red " mini-n8n instalado, mas o app não respondeu. Veja: $LOGS_CMD"; fi
green "================================================================"
echo  " Painel:    $PUBURL"
echo  " Webhooks:  $PUBURL/webhook/<token>"
echo  " Login:     $ADMIN_USER / $ADMIN_PASSWORD"
echo
if [ "$MODE" = "panel" ] && [ "$IS_IP" -eq 0 ]; then
  proxy_instructions | tee "$APP_DIR/PROXY-PAINEL.txt"
  echo
  echo " (essas instruções ficaram salvas em $APP_DIR/PROXY-PAINEL.txt)"
  echo
elif [ "$MODE" = "panel" ]; then
  echo " Acesso direto pela porta $PORT_APP: libere-a no firewall do painel/provedor."
  echo
fi
echo  " Logs:      $LOGS_CMD"
echo  " Reiniciar: $RESTART_CMD"
echo  " Config:    $APP_DIR/.env  (depois de editar: $RESTART_CMD)"
echo  " Atualizar: botão no painel ou  sudo bash $APP_DIR/update.sh"
green "================================================================"
