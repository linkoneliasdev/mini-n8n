#!/usr/bin/env bash
# =====================================================================
#  mini-n8n - instalador para VPS Ubuntu/Debian (sem Docker)
#  Instala: Node.js 22, PostgreSQL, PM2, Nginx e SSL grátis (Let's Encrypt)
#
#  Instalação direto do GitHub (em uma VPS limpa, como root):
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

DOMAIN="${1:-}"
EMAIL="${2:-}"
[ -z "$DOMAIN" ] && read -rp "Domínio (ex: flows.meudominio.com) ou IP da VPS: " DOMAIN
if [ -z "${SKIP_SSL:-}" ] && [ -z "$EMAIL" ]; then
  read -rp "E-mail para o certificado SSL (Enter para pular o SSL): " EMAIL
  [ -z "$EMAIL" ] && SKIP_SSL=1
fi
# IP puro não recebe certificado
if [[ "$DOMAIN" =~ ^[0-9.]+$ ]]; then SKIP_SSL=1; fi

green "==> Atualizando pacotes"
apt-get update -y
apt-get install -y curl ca-certificates gnupg nginx postgresql postgresql-contrib openssl git

# ---------------------------------------------------------------- Node.js
NEED_NODE=1
if command -v node >/dev/null; then
  NODE_MAJOR=$(node -v | sed 's/v\([0-9]*\).*/\1/')
  [ "$NODE_MAJOR" -ge 18 ] && NEED_NODE=0
fi
if [ "$NEED_NODE" -eq 1 ]; then
  green "==> Instalando Node.js 22"
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
fi
green "Node $(node -v) / npm $(npm -v)"

# ---------------------------------------------------------------- PostgreSQL
green "==> Configurando PostgreSQL"
systemctl enable --now postgresql
DB_NAME="mini_n8n"; DB_USER="mini_n8n"
if [ -f "$APP_DIR/.env" ] && grep -q '^DB_PASSWORD=' "$APP_DIR/.env"; then
  DB_PASS=$(grep '^DB_PASSWORD=' "$APP_DIR/.env" | cut -d= -f2-)
  # não reaproveita a senha de exemplo
  if [ -z "$DB_PASS" ] || [ "$DB_PASS" = "mini_n8n" ]; then DB_PASS=$(openssl rand -hex 16); fi
else
  DB_PASS=$(openssl rand -hex 16)
fi
sudo -u postgres psql -tc "SELECT 1 FROM pg_roles WHERE rolname='$DB_USER'" | grep -q 1 \
  && sudo -u postgres psql -c "ALTER USER $DB_USER WITH PASSWORD '$DB_PASS';" >/dev/null \
  || sudo -u postgres psql -c "CREATE USER $DB_USER WITH PASSWORD '$DB_PASS';" >/dev/null
sudo -u postgres psql -tc "SELECT 1 FROM pg_database WHERE datname='$DB_NAME'" | grep -q 1 \
  || sudo -u postgres psql -c "CREATE DATABASE $DB_NAME OWNER $DB_USER;" >/dev/null

# ---------------------------------------------------------------- .env
PROTO="https"; PUBPORT="443"
if [ -n "${SKIP_SSL:-}" ]; then PROTO="http"; PUBPORT="80"; fi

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
setenv PORT "$APP_PORT_INTERNAL"
setenv HOST "127.0.0.1"
setenv APP_PROTOCOL "$PROTO"
setenv APP_DOMAIN "$DOMAIN"
setenv APP_PORT "$PUBPORT"
setenv DB_HOST "localhost"
setenv DB_PORT "5432"
setenv DB_USER "$DB_USER"
setenv DB_PASSWORD "$DB_PASS"
setenv DB_NAME "$DB_NAME"
sed -i -E 's|^APP_URL=|# APP_URL=|' "$APP_DIR/.env"
[ "$NEW_ENV" -eq 1 ] && setenv ADMIN_PASSWORD "$ADMIN_PASS"
chmod 600 "$APP_DIR/.env"

# ---------------------------------------------------------------- dependências + PM2
green "==> Instalando dependências"
cd "$APP_DIR"
npm ci --omit=dev || npm install --omit=dev
command -v pm2 >/dev/null || npm install -g pm2

green "==> Iniciando com PM2"
pm2 delete "$APP_NAME" >/dev/null 2>&1 || true
pm2 start ecosystem.config.js
pm2 save
pm2 startup systemd -u root --hp /root >/dev/null || true

# ---------------------------------------------------------------- Nginx
green "==> Configurando Nginx"
NGINX_CONF="/etc/nginx/sites-available/$APP_NAME"
sed -e "s|__DOMAIN__|$DOMAIN|g" -e "s|__PORT__|$APP_PORT_INTERNAL|g" "$APP_DIR/deploy/nginx.conf" > "$NGINX_CONF"
ln -sf "$NGINX_CONF" "/etc/nginx/sites-enabled/$APP_NAME"
[ -L /etc/nginx/sites-enabled/default ] && rm -f /etc/nginx/sites-enabled/default
nginx -t
systemctl reload nginx

# ---------------------------------------------------------------- Firewall (se ufw ativo)
if command -v ufw >/dev/null && ufw status | grep -q "Status: active"; then
  ufw allow 'Nginx Full' >/dev/null || true
  ufw allow OpenSSH >/dev/null || true
fi

# ---------------------------------------------------------------- SSL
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

pm2 restart "$APP_NAME" --update-env >/dev/null
sleep 2

ADMIN_USER=$(grep '^ADMIN_USER=' "$APP_DIR/.env" | cut -d= -f2-)
ADMIN_PASSWORD=$(grep '^ADMIN_PASSWORD=' "$APP_DIR/.env" | cut -d= -f2-)
echo
green "================================================================"
green " mini-n8n instalado!"
green "================================================================"
echo  " Painel:    $PROTO://$DOMAIN"
echo  " Webhooks:  $PROTO://$DOMAIN/webhook/<token>"
echo  " Login:     $ADMIN_USER / $ADMIN_PASSWORD"
echo
echo  " Logs:      pm2 logs $APP_NAME"
echo  " Reiniciar: pm2 restart $APP_NAME"
echo  " Config:    $APP_DIR/.env  (depois de editar: pm2 restart $APP_NAME)"
echo  " Atualizar: sudo bash $APP_DIR/update.sh"
green "================================================================"
