# Bots no mini-n8n (WhatsApp, Telegram, chat do site...)

Um bot é um fluxo que recebe **uma mensagem por vez** e precisa **lembrar onde cada contato parou**.
O mini-n8n tem as peças para isso:

| Peça | Para quê |
|---|---|
| **Webhook → Fila por contato** | Mensagens seguidas do mesmo contato são processadas uma de cada vez, na ordem |
| **Webhook → Ignorar repetidas** | A API reenviou o mesmo webhook? É descartado |
| **Webhook → Responder imediatamente** | APIs de WhatsApp querem `200` rápido; o fluxo continua em segundo plano |
| **Sessão** | Memória por contato: em que etapa está, o que já respondeu, quantas tentativas... |
| **Switch** | Escolhe o caminho conforme a etapa |
| **HTTP Request** | Envia a resposta pela sua API e busca dados (o retorno fica em `$json.body`) |
| **Agendamento** | Lembretes, follow-up, encerrar atendimentos parados |
| **Loop** | Fazer algo para cada item de uma lista (ex: listar produtos, disparo para vários números) |
| **Executar fluxo** | Reaproveitar partes (ex: um fluxo "Enviar WhatsApp" usado por todos os bots) |

---

## Exemplo: bot que pergunta o nome e depois o CPF

```
[Webhook] ─► [Ler sessão] ─► [Etapa?] ─ nova ──────► [Salvar: etapa=pediu_nome] ─► [Enviar "Qual seu nome?"]
                                      ├ pediu_nome ─► [Salvar: nome, etapa=pediu_cpf] ─► [Enviar "Seu CPF?"]
                                      ├ pediu_cpf ──► [Salvar: cpf, etapa=pronto] ─► [Enviar "Obrigado!"]
                                      └ outros ─────► [Enviar "Já tenho seus dados 😉"]
```

### 1. Webhook

- **Quando responder:** *Imediatamente*
- **Fila por contato:** ligado · chave `{{ $json.body.telefone }}`
- **Ignorar mensagens repetidas:** ligado · identificador `{{ $json.body.messageId }}`

> Troque `telefone` / `messageId` pelos nomes que a sua API de WhatsApp manda.

### 2. Sessão "Ler sessão"

- Operação **Ler** · chave `{{ $json.body.telefone }}`
- Expira após `60` minutos (se o contato sumir por 1h, recomeça)

Saída: o que chegou + `session` (ex: `{ "etapa": "pediu_nome" }`) e `sessionExists`.

### 3. Switch "Etapa?"

- Valor: `{{ $json.session.etapa }}`
- Casos: `está vazio` (contato novo) · `é igual a pediu_nome` · `é igual a pediu_cpf` · (saída *outros*)

### 4. Sessão "Salvar" em cada caminho

- Operação **Salvar** · mesma chave `{{ $webhook.body.telefone }}` · modo *Mesclar*
- Campos, por exemplo no caminho `pediu_nome`:

| campo | valor |
|---|---|
| `nome` | `{{ $webhook.body.texto }}` |
| `etapa` | `pediu_cpf` |

Dica: em `Salvar`, `$session` tem os dados atuais. Contar tentativas: `tentativas` = `{{ ($session.tentativas || 0) + 1 }}`.

### 5. HTTP Request "Enviar"

Chama a sua API de envio com `{{ $webhook.body.telefone }}` e o texto. Para usar dados da sessão no texto:
`Prazer, {{ $node["Salvar nome"].json.session.nome }}!`

---

## Receitas

**Validar resposta e repetir a pergunta**
Depois de "Etapa = pediu_cpf", um **IF** `{{ $webhook.body.texto.replace(/\D/g, "").length }}` *é igual a* `11`.
Falso → Salvar `tentativas` +1 e enviar "CPF inválido, tente de novo" (sem mudar a etapa).

**Atendimento humano (pausar o bot)**
Quando o cliente pedir "atendente": Salvar `humano = true`. No início do fluxo, um IF `{{ $json.session.humano }}` *é verdadeiro*
→ não faz nada. Para devolver ao bot, apague a sessão na aba **Sessões** (ou salve `humano = false` por outro fluxo/API).

**Menu com opções**
Switch no texto recebido: `1`, `2`, `3`... cada caso vai para um caminho, e cada caminho salva a próxima etapa.

**Recomeçar a conversa**
Se o texto for `menu` ou `sair`: Sessão → **Apagar**, e envie o menu inicial.

**Dados compartilhados entre fluxos**
Na Sessão, *Compartilhar: entre todos os fluxos*. Ex: o fluxo do bot salva o nome e o fluxo de cobrança lê.

**Usar o retorno de uma API**
A saída do HTTP Request é `{ status, ok, headers, body }`. No nó seguinte: `{{ $json.body.cliente.nome }}`;
em qualquer nó depois: `{{ $node["Buscar cliente"].json.body.cliente.nome }}`.

**Mandar uma mensagem para cada item**
Loop com `{{ $node["Buscar pedidos"].json.body.pedidos }}` → na saída *cada item*, HTTP Request "Enviar" com
`{{ $json.numero }}` (o item da vez) e **Pausa entre itens** de 1000 ms para não estourar o limite da API.

**Lembrete diário / follow-up**
Fluxo com nó **Agendamento** (ex: horários fixos `09:00`, segunda a sexta) → HTTP buscar quem precisa ser lembrado → Loop → Enviar.

**API instável**
No HTTP Request, **Novas tentativas** = 3: falha de conexão, 429 e 5xx são tentados de novo antes de dar erro.

---

## Ver e corrigir as conversas

A aba **Sessões**, na tela inicial, lista cada contato com os dados salvos e quando expira. Dá para:
- **apagar** uma sessão (o contato recomeça do zero);
- **editar** o JSON (ex: mudar `"etapa"` para mover o contato de etapa);
- apagar todas as sessões de um fluxo (útil em testes).

## Limites

- A fila por contato e a lista de mensagens repetidas ficam na memória do processo: valem para uma instância
  (o padrão da instalação). Ao reiniciar o app, a lista de repetidas recomeça.
- Com fila e **Quando responder = Nó Responder**, a mensagem que está esperando na fila também segura a resposta
  do webhook. Para bots, use **Imediatamente**.
