# Instalação e atualização do mini-n8n

Este guia tem duas partes:

1. **[Para quem vai usar](#parte-1--instalando-e-atualizando-cliente)**: instalar numa VPS e manter atualizado.
2. **[Para quem desenvolve](#parte-2--publicando-correções-e-novidades-desenvolvedor)**: publicar correções e novidades que chegam aos clientes.

---

## Parte 1: Instalando e atualizando (cliente)

### O que você precisa

- Uma **VPS com Ubuntu 22.04/24.04 ou Debian 12**, limpa, com acesso **root** (ou um usuário com `sudo`).
  Com 1 GB de RAM já funciona.
- **Opcional, mas recomendado:** um domínio ou subdomínio (ex: `flows.suaempresa.com`) para ter HTTPS.
  Sem domínio também funciona, acessando pelo IP e sem HTTPS.

### Passo 1: Apontar o domínio (se for usar um)

No painel onde o domínio é gerenciado (Registro.br, Cloudflare, Hostinger...), crie um registro:

| Tipo | Nome | Valor |
|---|---|---|
| `A` | `flows` (ou o subdomínio que quiser) | IP da sua VPS |

Espere alguns minutos para propagar. Para conferir, rode `ping flows.suaempresa.com` e veja se responde com o IP da VPS.

> Se usar a Cloudflare, deixe a nuvem **cinza** (sem proxy) durante a instalação, para o certificado SSL ser emitido.

### Passo 2: Instalar

Acesse a VPS por SSH (`ssh root@IP_DA_VPS`) e rode **um único comando**:

```bash
curl -fsSL https://raw.githubusercontent.com/linkoneliasdev/mini-n8n/main/install.sh | sudo bash
```

O instalador vai perguntar:

1. **Domínio ou IP:** ex: `flows.suaempresa.com` (ou o IP da VPS, se não tiver domínio).
2. **E-mail:** usado só para o certificado SSL gratuito (Let's Encrypt). Aperte Enter para instalar sem HTTPS.

Prefere passar tudo de uma vez, sem perguntas?

```bash
curl -fsSL https://raw.githubusercontent.com/linkoneliasdev/mini-n8n/main/install.sh | sudo bash -s -- flows.suaempresa.com voce@email.com
```

Ou, se preferir baixar o instalador e executar:

```bash
wget https://raw.githubusercontent.com/linkoneliasdev/mini-n8n/main/install.sh
sudo bash install.sh
```

O instalador:

- baixa o sistema para `/var/www/mini-n8n`;
- instala **Node.js 22, PostgreSQL, PM2, Nginx** e o **certificado SSL**;
- cria o banco com uma senha aleatória e gera o arquivo de configuração (`.env`);
- configura o sistema para iniciar sozinho quando a VPS reiniciar.

#### VPS que já tem painel ou outros sites (aaPanel, CloudPanel, CyberPanel, HestiaCP, Plesk, Coolify...)

Pode usar o **mesmo comando**. O instalador detecta o painel (ou qualquer servidor web já usando as
portas 80/443) e entra no **modo painel**, que não altera nada do que já existe:

| | VPS limpa | Modo painel |
|---|---|---|
| Nginx / SSL | instala e configura | **não instala**: o SSL fica com o painel |
| Firewall | libera 80/443 (se o ufw estiver ativo) | **não mexe** |
| Node.js | Node 22 do sistema | **Node próprio** em `/var/www/mini-n8n/.runtime` (o do sistema/painel continua igual) |
| Processo | PM2 | **serviço systemd** `mini-n8n` (não usa o PM2 que já exista) |
| Porta interna | 3000 | 3000 ou a **próxima livre** |
| PostgreSQL | instala | usa o que já existe (só cria o banco `mini_n8n`) ou instala um próprio **em outra porta** se o existente for do painel |

No final ele mostra (e salva em `/var/www/mini-n8n/PROXY-PAINEL.txt`) o passo a passo para o seu painel.
É só **criar um site com proxy reverso** apontando para `http://127.0.0.1:PORTA`. No aaPanel:

1. **Website → Add site** com o domínio (sem banco, PHP: *Static*)
2. Abra o site → **Reverse proxy → Add** → Target URL: `http://127.0.0.1:PORTA`
3. Aba **SSL → Let's Encrypt** → Apply → ative **Force HTTPS**

No modo painel os comandos são `systemctl restart mini-n8n` e `journalctl -u mini-n8n -f` (logs)
no lugar do `pm2`. Atualizar pelo painel funciona igual.

Para forçar um modo: `MODE=panel` ou `MODE=standalone` antes do `bash`.

Leva de 3 a 5 minutos. No final aparece algo assim:

```
================================================================
 mini-n8n instalado!
================================================================
 Painel:    https://flows.suaempresa.com
 Webhooks:  https://flows.suaempresa.com/webhook/<token>
 Login:     admin / Xk82jsQ0aLm1
```

**Guarde o login e a senha.** Eles ficam salvos em `/var/www/mini-n8n/.env` (`ADMIN_USER` / `ADMIN_PASSWORD`).

### Passo 3: Acessar

Abra o endereço do **Painel** no navegador e entre com o login mostrado. Pronto.

### Atualizando

#### Pelo painel (mais fácil)

No canto superior direito do painel aparece a **versão instalada**. Quando houver uma versão nova,
aparece o botão amarelo **Atualização disponível**:

1. Clique nele para ver **o que mudou**.
2. Clique em **Atualizar agora** e confirme.
3. Acompanhe o log na tela. Em menos de um minuto o sistema reinicia e o painel recarrega sozinho.

Para procurar uma versão nova na hora, clique na versão e depois em **Verificar novamente**.

#### Pelo terminal

```bash
cd /var/www/mini-n8n
sudo bash update.sh --check    # só mostra se há versão nova e o que mudou
sudo bash update.sh            # atualiza
sudo bash update.sh v1.0.0     # volta (ou vai) para uma versão específica
```

#### O que acontece numa atualização

1. Baixa a versão nova do GitHub.
2. Faz **backup do banco** e do `.env` em `/var/www/mini-n8n/backups/` (guarda os 10 últimos).
3. Troca os arquivos do sistema e instala as dependências.
4. Acrescenta ao `.env` as configurações novas que a versão trouxer, **sem alterar as suas**.
5. Aplica as mudanças de banco necessárias (migrations).
6. Reinicia e confere se o sistema voltou.
7. **Se a versão nova não subir, volta sozinho para a anterior.**

**Nunca são apagados:** fluxos, execuções, variáveis, o `.env` e os backups.
Durante o reinício, o painel e os webhooks ficam fora do ar por alguns segundos.

### Comandos úteis

```bash
pm2 status                     # o sistema está rodando?
pm2 logs mini-n8n              # ver os logs (Ctrl+C para sair)
pm2 restart mini-n8n           # reiniciar (necessário depois de editar o .env)
nano /var/www/mini-n8n/.env    # editar configurações
```

### Restaurar um backup do banco

Só use isto se algo der muito errado. Os backups ficam em `/var/www/mini-n8n/backups/db-DATA-HORA-VERSAO.dump`.

```bash
cd /var/www/mini-n8n
pm2 stop mini-n8n
sudo -u postgres pg_restore --clean --if-exists --no-owner --role=mini_n8n -d mini_n8n backups/db-AAAAMMDD-HHMMSS-xxxxxxx.dump
pm2 start mini-n8n
```

> Tudo o que foi criado **depois** daquele backup (fluxos, execuções) é perdido.

### Problemas comuns

| Problema | Solução |
|---|---|
| "Falha no SSL" na instalação | O domínio ainda não aponta para a VPS. Confira o DNS e rode `certbot --nginx -d seu.dominio.com` |
| Esqueci a senha do painel | `grep ADMIN_ /var/www/mini-n8n/.env` |
| Quero trocar a senha | Edite `ADMIN_PASSWORD` no `.env` e rode `pm2 restart mini-n8n` |
| Painel não abre | `pm2 status` e `pm2 logs mini-n8n` (modo painel: `systemctl status mini-n8n` e `journalctl -u mini-n8n -n 100`) |
| Modo painel: domínio dá erro 502/404 | Falta o proxy reverso no painel. Veja a porta em `grep ^PORT= /var/www/mini-n8n/.env` e o passo a passo em `PROXY-PAINEL.txt` |
| "Arquivos do sistema foram alterados manualmente" | Alguém editou o código no servidor. `cd /var/www/mini-n8n && sudo FORCE=1 bash update.sh` guarda essas edições (`git stash`) e atualiza |
| "Não foi possível fazer o backup do banco" (version mismatch) | Instale o cliente do Postgres na versão do servidor, ex: `apt-get install -y postgresql-client-16` |
| "O mini-n8n já está instalado" ao rodar o instalador | Já está instalado; para atualizar use o painel ou `update.sh`. Para mudar domínio/SSL: `sudo bash /var/www/mini-n8n/install.sh novo.dominio.com email` |

### Opções avançadas do instalador

| Variável | Padrão | Para que serve |
|---|---|---|
| `INSTALL_DIR` | `/var/www/mini-n8n` | Pasta de instalação |
| `SKIP_SSL=1` | (desligado) | Instala sem HTTPS |
| `APP_PORT_INTERNAL` | `3000` | Porta interna do Node (o Nginx fica na 80/443). Se estiver ocupada, usa a próxima livre |
| `MODE` | detectado | `panel` (VPS com painel/outros sites) ou `standalone` (VPS limpa) |
| `APP_HOST` | `127.0.0.1` | Endereço em que o Node escuta (ex: `0.0.0.0` se o proxy do painel roda em Docker) |
| `REPO_URL` / `BRANCH` | este repositório / `main` | Instalar a partir de um fork ou de outra branch |

Exemplo: `curl -fsSL .../install.sh | sudo INSTALL_DIR=/opt/mini-n8n bash`

---

## Parte 2: Publicando correções e novidades (desenvolvedor)

### Como funciona

```
seu computador ──git push──► GitHub (main + tags) ◄──git fetch── servidores dos clientes
                                                     (botão "Atualizar" / update.sh)
```

- Cada instalação é um clone do repositório. O update faz `git fetch` e passa para a versão mais nova da `main`.
- Os dados de cada cliente ficam **fora do git**: banco Postgres, `.env`, `backups/`. Trocar o código não apaga nada.
- **Tudo que entra na `main` chega a todos os clientes** (que clicarem em atualizar). Teste antes de dar push.

### Publicando uma versão

```bash
# 1. faça e teste a alteração
git add -A && git commit -m "Corrige o nó HTTP quando o corpo vem vazio"

# 2. crie a versão (atualiza o package.json, faz commit e cria a tag)
npm version patch     # correção:        1.1.0 -> 1.1.1
npm version minor     # novidade:        1.1.0 -> 1.2.0
npm version major     # mudança grande:  1.1.0 -> 2.0.0

# 3. publique
git push --follow-tags
```

O painel dos clientes verifica atualizações a cada 10 minutos e mostra as **mensagens dos commits** como "o que mudou".
Escreva commits pensando em quem vai ler (ex: "Adiciona nó de envio de e-mail", não "fix").

### Cuidados para a atualização dar certo

| Se a mudança... | Faça |
|---|---|
| **Altera o banco** (tabela/coluna nova) | Crie `src/migrations/002_descricao.sql` (próximo número). Roda uma vez, numa transação, quando o app sobe. **Nunca edite uma migration já publicada.** Prefira **adicionar** a renomear/apagar, para o rollback continuar funcionando |
| **Precisa de uma configuração nova** | Adicione no `.env.example` **com um valor padrão que funcione**. O update acrescenta ao `.env` de cada cliente |
| **Muda o formato dos fluxos salvos** | O código novo precisa aceitar o formato antigo, porque os fluxos dos clientes já estão no banco. Converta ao ler, não exija que o cliente refaça |
| **Adiciona dependência npm** | Normal: `npm install pacote` e commite o `package-lock.json`. O update roda `npm ci` |
| **Exige algo no servidor** (pacote do sistema, Nginx, versão do Node) | O update **não** faz isso. Evite; se for inevitável, documente o comando manual nas notas da versão |

### Testando antes de publicar

O ideal é ter uma VPS sua de teste, instalada com o mesmo comando dos clientes:

1. Dê push numa branch, ex: `git push origin teste`.
2. Na VPS de teste: `cd /var/www/mini-n8n && sudo BRANCH=teste bash update.sh`.
3. Funcionou? Faça o merge na `main` e rode o `npm version` + push.

### Voltando uma versão com problema

Se uma versão com bug foi publicada, **não apague a tag**. Corrija e publique uma versão nova:

```bash
git revert <commit-com-problema>
npm version patch && git push --follow-tags
```

Num cliente específico, dá para voltar na hora para uma versão anterior: `sudo bash update.sh v1.1.0`.
Depois, o botão do painel volta a oferecer a versão mais nova.

### Segurança

- Ative a **verificação em duas etapas** no GitHub: quem tiver acesso à sua conta consegue enviar código para todos os clientes.
- Nunca commite o `.env` nem senhas (o `.gitignore` já protege o `.env`).
