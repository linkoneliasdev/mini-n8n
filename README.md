# mini-n8n

Orquestrador de fluxos **enxuto**: recebe um webhook, processa, chama outras APIs e responde.
Feito em **Node.js + PostgreSQL**, com front em **Bootstrap + jQuery** e editor visual de arrastar e soltar.

Ideal para intermediar APIs (ex: sua API de WhatsApp) sem obrigar ninguém a instalar o n8n completo.

```
[Webhook] ──► [Definir campos] ──► [Condição] ──verdadeiro──► [HTTP Request] ──► [Responder]
                                             └─falso──► [Responder 400]
```

---

## Recursos

- Editor visual com nós arrastáveis, conexões, zoom e pan
- Cada fluxo já nasce com **URL de webhook** própria (e um ponto de partida: Webhook → Responder)
- Caminho do webhook personalizável (ex: `/webhook/whatsapp-entrada`)
- Histórico de **execuções** com entrada/saída de cada nó, e modo "ao vivo"
- **Modo debug** (switch no editor): acompanha cada execução passo a passo, ao vivo (veja abaixo)
- Ao configurar um nó, você vê os dados que chegaram e **clica no campo para inserir a expressão**
- Variáveis globais (`$vars`), variáveis por fluxo e variáveis definidas durante a execução
- Botão **Testar** que simula uma chamada (funciona sem salvar e com o fluxo inativo)
- Importar/exportar fluxos em JSON (com verificação antes de importar)
- **Bots:** sessão por contato, fila por contato, descarte de mensagens repetidas. Guia: **[docs/BOTS.md](docs/BOTS.md)**
- **Agendamento** (a cada X minutos, horários fixos ou cron) e **Loop** sobre listas
- Painel protegido por login (Basic Auth). Os webhooks continuam públicos.

### Nós disponíveis

| Nó | O que faz |
|---|---|
| **Webhook** | Gatilho. Recebe GET/POST/PUT... Saída: `{ method, path, headers, query, body, ip }`. Opções de fila por contato e de ignorar repetidas |
| **Agendamento** | Gatilho por horário: a cada X minutos, horários fixos (ex: 09:00 seg-sex) ou cron. Fuso em `TIMEZONE` no `.env` |
| **HTTP Request** | Chama qualquer API (JSON, form ou texto), com novas tentativas opcionais. Saída: `{ status, ok, headers, body }` |
| **Sessão** | Memória por contato: ler / salvar / apagar, com expiração. Ex: etapa da conversa do bot |
| **Loop** | Roda um trecho do fluxo para cada item de uma lista e junta os resultados |
| **Executar fluxo** | Chama outro fluxo e usa o resultado (reaproveitar partes) |
| **Definir campos** | Monta/formata um objeto novo; pode gravar em `$vars` (na execução ou global no banco) |
| **Código JS** | JavaScript livre (async, com `fetch`). O `return` vira a saída |
| **Condição (IF)** | Regras com E/OU → saídas *verdadeiro* / *falso* |
| **Switch** | Várias saídas conforme o valor |
| **Aguardar** | Espera X ms |
| **Responder** | Define status, headers e corpo da resposta do webhook |
| **Nota / Passar** | Só repassa os dados (útil para organizar) |

### Expressões

Qualquer campo aceita `{{ ... }}` com JavaScript:

```
{{ $json.body.nome }}                    dados do nó anterior
{{ $node["Webhook"].json.body.numero }}  dados de qualquer nó já executado
{{ $vars.TOKEN }}                        variável global/do fluxo
{{ $webhook.query.id }}                  dados originais do webhook
{{ $json.body.nome.toUpperCase() }}      qualquer JS
{{ $now.toISOString() }}                 data/hora
{{ $json.session.etapa }}                dados da sessão (depois de um nó Sessão)
{{ $loop.index }}                        posição do item (dentro de um Loop)
```

Se o campo tiver **só** a expressão, o tipo original é mantido (objeto, número...).
Guia completo, com um fluxo de exemplo passo a passo: **[docs/EXPRESSOES.md](docs/EXPRESSOES.md)**.
Em JSON, use entre aspas: `{"dados": "{{ $json.body }}"}` → vira um objeto de verdade.

### Modos de resposta do webhook (no nó Webhook)

- **Nó Responder** (padrão): responde quando o fluxo passa por um nó *Responder*; se não houver nenhum, responde com a saída do último nó
- **Último nó**: espera o fluxo terminar e devolve a saída do último nó
- **Imediato**: responde `200 {ok, executionId}` na hora e processa em segundo plano (bom para webhooks de WhatsApp, que exigem resposta rápida)

### Modo debug

Ligue o switch **Debug** no topo do editor (fica salvo no fluxo). Aparece um painel embaixo do canvas que
segue sozinho a execução mais recente, **enquanto ela roda**:

- **Linha do tempo** com cada passo na ordem: nó, tempo, saída escolhida (ex: IF → verdadeiro), item do Loop,
  erro, e onde o caminho terminou (saída sem nó ligado)
- Para cada passo: **entrada**, **saída** e os **detalhes**: requisição que o HTTP enviou (URL, headers, body;
  tokens aparecem cortados), condições do IF com os valores comparados, casos do Switch, resposta montada pelo
  Responder, chave da Sessão e `$vars` alteradas
- **Resposta enviada** ao chamador do webhook (status, body, motivo e em quanto tempo) e o **fim** da execução
  (sucesso/erro, duração, nós que não rodaram)
- Requisições que chegam e **não executam** (fluxo inativo, método recusado, mensagem repetida) também aparecem
- No canvas, cada nó mostra o número do passo; os que não rodaram ficam apagados. ↑/↓ andam pelos passos
- **Repetir**: roda de novo com a mesma entrada, usando o fluxo como está na tela (mesmo sem salvar): receba um
  webhook real uma vez e vá ajustando os nós em cima dele

Testes pelo botão **Testar** sempre gravam os detalhes. Desligue o debug em fluxos de muito volume: ele grava
mais coisa no banco a cada execução.

---

## Instalação

> **Guia completo, passo a passo (instalar, atualizar, publicar versões): [docs/INSTALACAO.md](docs/INSTALACAO.md)**

### Opção 1: VPS (Ubuntu/Debian), sem Docker (recomendado para produção)

1. Aponte o domínio (registro **A** no DNS) para o IP da VPS.
2. Na VPS, rode **um único comando** (baixa o sistema do GitHub em `/var/www/mini-n8n` e instala tudo):

```bash
curl -fsSL https://raw.githubusercontent.com/linkoneliasdev/mini-n8n/main/install.sh | sudo bash
```

Ele pergunta o domínio e o e-mail. Para não perguntar nada:
`curl -fsSL https://raw.githubusercontent.com/linkoneliasdev/mini-n8n/main/install.sh | sudo bash -s -- flows.seudominio.com seu@email.com`

Prefere baixar o instalador e rodar?

```bash
wget https://raw.githubusercontent.com/linkoneliasdev/mini-n8n/main/install.sh
sudo bash install.sh
```

O script instala e configura **Node 22, PostgreSQL, PM2, Nginx e SSL (Let's Encrypt)**, cria o banco
com senha aleatória, gera o `.env` e mostra no final a URL e a senha do painel.

Sem domínio ou sem HTTPS: `SKIP_SSL=1 sudo bash install.sh IP_DA_VPS`

**VPS que já tem aaPanel, CloudPanel, Plesk, outros sites etc.?** Use o mesmo comando: o instalador detecta
o painel e não mexe em nada que já existe (não instala Nginx/SSL, usa Node próprio e uma porta livre). No final
ele mostra como criar o proxy reverso no painel. Detalhes em [docs/INSTALACAO.md](docs/INSTALACAO.md).

Comandos úteis:

```bash
pm2 logs mini-n8n        # ver logs
pm2 restart mini-n8n     # reiniciar (faça isso após editar o .env)
pm2 status
```

### Opção 2: Manual (qualquer servidor com Node 18+ e Postgres)

```bash
# 1. banco
sudo -u postgres psql -c "CREATE USER mini_n8n WITH PASSWORD 'troque_esta_senha';"
sudo -u postgres psql -c "CREATE DATABASE mini_n8n OWNER mini_n8n;"

# 2. app
cp .env.example .env      # edite domínio, porta, banco e senha do painel
npm install --omit=dev
npm start                 # ou: pm2 start ecosystem.config.js
```

As tabelas são criadas automaticamente na primeira execução.
Para colocar atrás do Nginx use `deploy/nginx.conf` como base (troque `__DOMAIN__` e `__PORT__`).
Prefere systemd em vez de PM2? Use `deploy/mini-n8n.service`.

### Opção 3: Docker só para o Postgres (desenvolvimento)

```bash
docker compose up -d      # sobe o Postgres na porta 5432
cp .env.example .env
npm install
npm run dev
```

Acesse `http://localhost:3000` (usuário/senha do `.env`).

---

## Atualizações

O código vem do repositório git; os **dados do cliente nunca estão no git**:
fluxos, execuções e variáveis ficam no Postgres, e as configurações no `.env` (ignorado pelo git).
Por isso trocar o código não apaga nada.

### Pelo painel

No topo do painel aparece a versão instalada. Quando houver versão nova, surge o botão
**Atualização disponível**: ele mostra o que mudou e, ao clicar em **Atualizar agora**, roda o
`update.sh` no servidor, mostra o log ao vivo e recarrega o painel quando o sistema volta.

### Pelo terminal

```bash
cd /var/www/mini-n8n
sudo bash update.sh --check    # só mostra se há versão nova e o que mudou
sudo bash update.sh            # atualiza para a última versão
sudo bash update.sh v1.0.0     # volta (ou vai) para uma versão específica
```

O `update.sh`:

1. baixa a versão nova e lista as mudanças;
2. recusa continuar se alguém editou arquivos do sistema na mão (`FORCE=1` guarda essas edições em `git stash`);
3. faz **backup do banco** (`pg_dump`) e do `.env` em `backups/` (mantém os 10 últimos);
4. troca o código, acrescenta ao `.env` as **configurações novas** do `.env.example` (sem mexer nas existentes) e instala as dependências;
5. reinicia (PM2 ou systemd) e confere `GET /health`;
6. se o app não subir, **volta sozinho para a versão anterior**.

Restaurar um backup do banco: veja [docs/INSTALACAO.md](docs/INSTALACAO.md#restaurar-um-backup-do-banco).

### No seu lado (publicando uma correção)

```bash
# corrigiu o bug...
npm version patch              # 1.0.0 -> 1.0.1 (cria commit + tag v1.0.1)
git push --follow-tags         # pronto: o cliente já pode rodar o update.sh
```

**Mudou o banco?** Crie um arquivo novo em `src/migrations/` com o próximo número
(ex: `002_adiciona_coluna_x.sql`). Ele roda uma única vez, dentro de uma transação, quando o app sobe.
**Nunca edite uma migration já publicada.** Prefira mudanças que não quebram a versão anterior
(adicionar coluna/tabela em vez de renomear/apagar), assim o rollback automático continua seguro.

### Instalação antiga sem git

Cliente que recebeu o projeto **sem git** (zip/scp)? Converta sem perder nada:

```bash
cd /var/www/mini-n8n
git init -q && git remote add origin https://github.com/linkoneliasdev/mini-n8n.git
git fetch origin main && git reset --hard origin/main    # .env e banco não são tocados
sudo bash update.sh
```

---

## Configuração (.env)

| Variável | Descrição |
|---|---|
| `PORT` / `HOST` | Porta e interface em que o Node escuta (atrás do Nginx: `127.0.0.1`) |
| `APP_PROTOCOL` / `APP_DOMAIN` / `APP_PORT` | Montam a URL pública usada no painel e nos webhooks |
| `APP_URL` | Opcional: força a URL completa (ex: `https://flows.site.com`) |
| `WEBHOOK_PATH` | Prefixo das URLs de webhook (padrão `webhook`) |
| `DB_*` ou `DATABASE_URL` | Conexão com o Postgres |
| `ADMIN_USER` / `ADMIN_PASSWORD` | Login do painel (deixe vazio para desativar, **não recomendado** em produção) |
| `WEBHOOK_TIMEOUT` | Tempo máximo que o webhook espera a resposta do fluxo (ms) |
| `NODE_TIMEOUT` | Timeout do nó HTTP e do nó de código (ms) |
| `EXECUTIONS_KEEP` | Quantas execuções guardar por fluxo |

Exemplo atrás de Nginx com HTTPS: `PORT=3000`, `HOST=127.0.0.1`, `APP_PROTOCOL=https`, `APP_DOMAIN=flows.site.com`, `APP_PORT=443`
→ webhooks em `https://flows.site.com/webhook/<token>`.

---

## Exemplo: receber mensagem do WhatsApp e responder

1. **Webhook** com modo *Imediato*
2. **Condição**: `{{ $json.body.message.text }}` *não está vazio*
3. **HTTP Request** (POST) na sua API:
   - URL: `{{ $vars.WHATS_API }}/send-message`
   - Headers: `{"Authorization": "Bearer {{ $vars.WHATS_TOKEN }}"}`
   - Body: `{"number": "{{ $json.body.from }}", "text": "Recebi: {{ $json.body.message.text }}"}`

Cadastre `WHATS_API` e `WHATS_TOKEN` em **Variáveis globais**.

---

## Estrutura

```
src/
  server.js      rotas: webhook público, API do painel, arquivos estáticos
  engine.js      executa o fluxo nó a nó e grava o histórico
  expr.js        resolve as expressões {{ }}
  nodes/index.js implementação de cada tipo de nó
  db.js          conexão e criação das tabelas
  config.js      leitura do .env
public/          front (Bootstrap + jQuery)
  js/nodes-def.js  definição visual/formulário de cada nó
  js/editor.js     editor de fluxos
deploy/          nginx.conf, mini-n8n.service
install.sh       instalador para VPS
```

Para criar um nó novo: adicione a função em `src/nodes/index.js` e a definição em `public/js/nodes-def.js`.

## Segurança

- O nó **Código JS** e as expressões rodam com o módulo `vm` do Node, que **não é um sandbox de segurança**.
  Quem tem acesso ao painel consegue executar código no servidor, então proteja o login e não dê acesso a terceiros não confiáveis.
- Use HTTPS em produção (o `install.sh` já configura).
- Os webhooks são públicos por natureza. Use tokens longos (o padrão é aleatório) ou valide um header/segredo com um nó de Condição.
