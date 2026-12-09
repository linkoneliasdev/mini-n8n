# Expressões no mini-n8n: guia com exemplos

Expressões são trechos entre `{{ }}` que você escreve nos campos dos nós (URL, headers, corpo, condições...).
Na hora em que o fluxo roda, cada `{{ ... }}` é trocado pelo valor real.

| Expressão | O que pega |
|---|---|
| `{{ $json.body.nome }}` | dados que vieram do **nó anterior** |
| `{{ $node["Webhook"].json.body.numero }}` | dados de **qualquer nó** que já rodou |
| `{{ $vars.TOKEN }}` | uma **variável** (global ou do fluxo) |
| `{{ $webhook.query.id }}` | os dados **originais** que chegaram no webhook |
| `{{ $json.body.nome.toUpperCase() }}` | **qualquer JavaScript** |
| `{{ $now.toISOString() }}` | a **data/hora** atual |

> **Dica:** você não precisa decorar os caminhos. Rode um **Testar**, abra o nó com duplo clique,
> clique no campo que quer preencher e depois clique na chave do JSON no painel **ENTRADA**:
> a expressão é inserida sozinha.

---

## 1. O exemplo completo, passo a passo

Vamos seguir **uma mensagem** desde a chegada até a resposta.

### Cenário

Um cliente manda mensagem no WhatsApp. Sua API de WhatsApp chama o webhook do mini-n8n.
O fluxo vai:

```
[Webhook] ─► [Dados] ─► [Buscar cliente] ─► [É VIP?] ─verdadeiro─► [Enviar WhatsApp] ─► [Responder]
                                                     └─falso─────► [Responder]
```

### Passo 0: o que chega no webhook

A API do WhatsApp faz esta chamada:

```http
POST https://flows.seudominio.com/webhook/whatsapp-entrada?id=987
Content-Type: application/json
X-Api-Key: abc

{
  "nome": "maria silva",
  "numero": "+55 (11) 99999-8888",
  "mensagem": "Quero o curso",
  "tipo": "texto"
}
```

E existem estas variáveis cadastradas em **Variáveis globais**:

| Nome | Valor |
|---|---|
| `TOKEN` | `tk_123` |
| `API_URL` | `https://api.exemplo.com` |

---

### Passo 1: nó **Webhook**

O nó Webhook não faz nada com os dados: ele só "embrulha" tudo o que chegou e entrega para o próximo nó.
A **saída** dele é:

```json
{
  "method": "POST",
  "path": "",
  "headers": { "content-type": "application/json", "x-api-key": "abc", "...": "..." },
  "query": { "id": "987" },
  "body": {
    "nome": "maria silva",
    "numero": "+55 (11) 99999-8888",
    "mensagem": "Quero o curso",
    "tipo": "texto"
  },
  "ip": "200.100.50.25",
  "receivedAt": "2026-12-07T16:30:00.000Z"
}
```

Repare: **o que o cliente mandou fica dentro de `body`**. Por isso quase sempre você vai escrever `$json.body.algumaCoisa`.

---

### Passo 2: nó **Dados** (Definir campos)

Aqui o `$json` é a saída do Webhook (o passo anterior). Vamos limpar e organizar os dados:

| Campo | Valor digitado | Resultado |
|---|---|---|
| `nome` | `{{ $json.body.nome }}` | `"maria silva"` |
| `nomeBonito` | `{{ $json.body.nome.toUpperCase() }}` | `"MARIA SILVA"` |
| `primeiroNome` | `{{ $json.body.nome.split(" ")[0] }}` | `"maria"` |
| `telefone` | `{{ $json.body.numero.replace(/\D/g, "") }}` | `"5511999998888"` (só os dígitos) |
| `pedido` | `{{ $webhook.query.id }}` | `"987"` |
| `recebidoEm` | `{{ $now.toISOString() }}` | `"2026-12-07T16:30:00.123Z"` |

**Saída** do nó Dados (é o que o próximo nó vai receber como `$json`):

```json
{
  "nome": "maria silva",
  "nomeBonito": "MARIA SILVA",
  "primeiroNome": "maria",
  "telefone": "5511999998888",
  "pedido": "987",
  "recebidoEm": "2026-12-07T16:30:00.123Z"
}
```

> Repare que **não tem mais `body`**: o nó Dados criou um objeto novo.
> Aqui você usa `$json.telefone`, e não `$json.body.telefone`.
> (Se marcar *"Manter os dados de entrada"*, os campos novos são adicionados ao objeto que chegou.)

---

### Passo 3: nó **Buscar cliente** (HTTP Request)

Consulta sua API para saber quem é esse cliente.

| Campo | Valor digitado | Vira |
|---|---|---|
| Método | `GET` | |
| URL | `{{ $vars.API_URL }}/clientes/{{ $json.telefone }}` | `https://api.exemplo.com/clientes/5511999998888` |
| Headers | `{"Authorization": "Bearer {{ $vars.TOKEN }}"}` | `{"Authorization": "Bearer tk_123"}` |

A API responde e a **saída** do nó HTTP é sempre neste formato:

```json
{
  "status": 200,
  "ok": true,
  "headers": { "content-type": "application/json" },
  "body": { "id": 42, "plano": "pro" }
}
```

> ⚠️ **A pegadinha mais comum:** depois de um nó HTTP, o `$json` passa a ser a **resposta da API**.
> Agora `$json.body` é `{ "id": 42, "plano": "pro" }`, e **não** mais os dados do cliente do WhatsApp.
> `$json.body.nome` aqui dá `undefined`. Para pegar dados de antes, use `$node["..."]` ou `$webhook` (próximo passo).

---

### Passo 4: nó **É VIP?** (Condição IF)

| Valor 1 | Operação | Valor 2 |
|---|---|---|
| `{{ $json.body.plano }}` | é igual a | `pro` |

`$json.body.plano` → `"pro"` → condição **verdadeira** → segue pela saída *verdadeiro*.

O IF não altera os dados: o `$json` que sai dele é o mesmo que entrou (a resposta da API).

---

### Passo 5: nó **Enviar WhatsApp** (HTTP Request)

Agora precisamos de dados de **três lugares diferentes**:

- o telefone, que está no nó **Dados**
- o plano, que veio da API (é o `$json` atual)
- a mensagem original, que chegou no **webhook**

| Campo | Valor digitado |
|---|---|
| Método | `POST` |
| URL | `{{ $vars.API_URL }}/send-message` |
| Headers | `{"Authorization": "Bearer {{ $vars.TOKEN }}"}` |
| Corpo | *(abaixo)* |

```json
{
  "numero": "{{ $node["Dados"].json.telefone }}",
  "texto": "Olá {{ $node["Dados"].json.primeiroNome }}! Você é cliente {{ $json.body.plano.toUpperCase() }}. Sobre \"{{ $webhook.body.mensagem }}\", já te respondo.",
  "cliente_id": "{{ $json.body.id }}"
}
```

Vira:

```json
{
  "numero": "5511999998888",
  "texto": "Olá maria! Você é cliente PRO. Sobre \"Quero o curso\", já te respondo.",
  "cliente_id": 42
}
```

> Repare em `"cliente_id": "{{ $json.body.id }}"`: mesmo escrito entre aspas, o resultado é o **número** `42`,
> porque o campo contém **só** a expressão (veja a seção 4).

---

### Passo 6: nó **Responder**

Responde para quem chamou o webhook (a API do WhatsApp):

```json
{
  "ok": true,
  "execucao": "{{ $execution.id }}",
  "cliente": "{{ $node["Buscar cliente"].json.body }}",
  "respondidoEm": "{{ $now.toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" }) }}"
}
```

Resposta enviada:

```json
{
  "ok": true,
  "execucao": 153,
  "cliente": { "id": 42, "plano": "pro" },
  "respondidoEm": "07/12/2026, 13:30:00"
}
```

### Resumo: o que é `$json` em cada passo

| Nó | `$json` dentro dele é... | Exemplo de uso |
|---|---|---|
| Dados | a saída do **Webhook** | `$json.body.nome` |
| Buscar cliente | a saída do **Dados** | `$json.telefone` |
| É VIP? | a resposta do **Buscar cliente** | `$json.body.plano` |
| Enviar WhatsApp | a saída do **É VIP?** (= resposta da API) | `$json.body.id` |
| Responder | a resposta do **Enviar WhatsApp** | `$json.status` |

E em qualquer um desses nós:

- `$webhook.body.mensagem` → sempre `"Quero o curso"`
- `$node["Dados"].json.telefone` → sempre `"5511999998888"`
- `$vars.TOKEN` → sempre `"tk_123"`

---

## 2. Cada expressão em detalhe

### `$json`: dados do nó anterior

É a **entrada** do nó atual, ou seja, a **saída** do nó que está ligado nele.

```
Webhook ──► Dados          dentro de Dados:  $json = saída do Webhook
Dados ──► HTTP             dentro de HTTP:   $json = saída do Dados
```

Exemplos (logo depois do Webhook):

| Expressão | Resultado |
|---|---|
| `{{ $json.body.nome }}` | `"maria silva"` |
| `{{ $json.body }}` | o objeto inteiro que o cliente mandou |
| `{{ $json.method }}` | `"POST"` |
| `{{ $json.query.id }}` | `"987"` |

> `$json` muda a cada nó. Se o caminho que funcionava "parou", veja o que o nó anterior está entregando
> (painel ENTRADA do nó, depois de um teste).

---

### `$node["Nome"]`: dados de qualquer nó que já rodou

Pega a saída de um nó específico pelo **nome que aparece no card**. Sempre termina com `.json`:

```
$node["Nome do nó"].json.caminho.do.dado
```

| Expressão | Resultado |
|---|---|
| `{{ $node["Webhook"].json.body.numero }}` | `"+55 (11) 99999-8888"` |
| `{{ $node["Dados"].json.telefone }}` | `"5511999998888"` |
| `{{ $node["Buscar cliente"].json.body.plano }}` | `"pro"` |
| `{{ $node["Buscar cliente"].json.status }}` | `200` |

Regras:
- O nó precisa **já ter rodado** antes do nó atual, naquele caminho do fluxo.
- O nome precisa ser **igual**, inclusive maiúsculas, espaços e acentos.
- **Se você renomear um nó**, atualize as expressões que usam o nome antigo.

---

### `$vars`: variáveis

Ótimo para tokens, URLs base e IDs de instância: você muda num lugar só e vale para todos os nós.

| Expressão | Resultado |
|---|---|
| `{{ $vars.TOKEN }}` | `"tk_123"` |
| `Bearer {{ $vars.TOKEN }}` | `"Bearer tk_123"` |
| `{{ $vars.API_URL }}/send-message` | `"https://api.exemplo.com/send-message"` |

De onde vêm as variáveis (as de baixo sobrescrevem as de cima):

1. **Variáveis globais**: aba *Variáveis globais* na tela inicial. Valem para todos os fluxos.
2. **Variáveis do fluxo**: botão ⚙️ *Configurações* no editor. Valem só para aquele fluxo.
3. **Durante a execução**:
   - nó *Definir campos* com *"Também gravar como variável"* (só na execução, ou global salva no banco)
   - nó *Código JS*: `$vars.contador = 1;`

Se o valor for um JSON, ele vira objeto:

```
Variável:  CONFIG = {"instancia": "inst01", "timeout": 30}
Uso:       {{ $vars.CONFIG.instancia }}   →  "inst01"
```

---

### `$webhook`: os dados originais da chamada

É sempre o que **chegou no webhook**, em qualquer nó do fluxo, não importa quantos HTTP vieram no meio.
Tem o mesmo formato da saída do nó Webhook:

| Expressão | Resultado | De onde veio |
|---|---|---|
| `{{ $webhook.body.mensagem }}` | `"Quero o curso"` | corpo (JSON ou formulário) |
| `{{ $webhook.query.id }}` | `"987"` | `?id=987` na URL |
| `{{ $webhook.headers["x-api-key"] }}` | `"abc"` | header `X-Api-Key` |
| `{{ $webhook.method }}` | `"POST"` | método HTTP |
| `{{ $webhook.path }}` | `"clientes/10"` | se chamarem `.../webhook/token/clientes/10` |
| `{{ $webhook.ip }}` | `"200.100.50.25"` | IP de quem chamou |

> Os nomes dos headers chegam **sempre em minúsculas** e, por terem hífen, use colchetes:
> `$webhook.headers["content-type"]`, e não `$webhook.headers.Content-Type`.

**Quando usar `$webhook` e quando usar `$json`?**
Logo depois do Webhook os dois são iguais. Depois de outros nós, `$json` muda e `$webhook` não muda nunca.

---

### Qualquer JavaScript

O que estiver dentro de `{{ }}` é JavaScript. Dá para formatar, calcular e decidir:

**Texto**

| Expressão | Resultado |
|---|---|
| `{{ $json.body.nome.toUpperCase() }}` | `"MARIA SILVA"` |
| `{{ $json.body.nome.toLowerCase() }}` | `"maria silva"` |
| `{{ $json.body.nome.split(" ")[0] }}` | `"maria"` (primeiro nome) |
| `{{ $json.body.nome.trim() }}` | remove os espaços das pontas |
| `{{ $json.body.numero.replace(/\D/g, "") }}` | `"5511999998888"` (só dígitos) |
| `{{ $json.body.mensagem.includes("curso") }}` | `true` |
| `{{ $json.body.mensagem.length }}` | `13` |

**Números**

| Expressão | Resultado |
|---|---|
| `{{ $json.body.preco * 2 }}` | dobro |
| `{{ Number($json.body.qtd) + 1 }}` | converte texto em número e soma |
| `{{ ($json.body.preco).toFixed(2) }}` | `"19.90"` |
| `{{ Math.round($json.body.nota) }}` | arredonda |

**Decisões**

| Expressão | Resultado |
|---|---|
| `{{ $json.body.plano === "pro" ? "VIP" : "comum" }}` | `"VIP"` |
| `{{ $json.body.email ?? "sem email" }}` | valor padrão se não existir |
| `{{ $json.body.email?.toLowerCase() }}` | não quebra se `email` não existir |

**Listas e objetos**

| Expressão | Resultado |
|---|---|
| `{{ $json.body.itens.length }}` | quantidade de itens |
| `{{ $json.body.itens[0].nome }}` | nome do primeiro item |
| `{{ $json.body.itens.map(i => i.nome).join(", ") }}` | `"Curso A, Curso B"` |
| `{{ Object.keys($json.body) }}` | lista das chaves |
| `{{ JSON.stringify($json.body) }}` | objeto como texto |

> Para lógica com várias linhas (loops, várias decisões, `await fetch`), use o nó **Código JS**.
> Expressões são para coisas de uma linha.

---

### `$now`: data e hora

`$now` é um `Date` do JavaScript com o momento em que o nó rodou.

| Expressão | Resultado |
|---|---|
| `{{ $now.toISOString() }}` | `"2026-12-07T16:30:00.123Z"` (UTC, padrão de APIs) |
| `{{ $now.toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" }) }}` | `"07/12/2026, 13:30:00"` |
| `{{ $now.toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" }) }}` | `"07/12/2026"` |
| `{{ $now.toLocaleTimeString("pt-BR", { timeZone: "America/Sao_Paulo" }) }}` | `"13:30:00"` |
| `{{ $now.getTime() }}` | `1796661000123` (timestamp em ms) |
| `{{ Math.floor($now.getTime() / 1000) }}` | timestamp em segundos |
| `{{ new Date($now.getTime() + 24*60*60*1000).toISOString() }}` | daqui a 24 horas |
| `{{ $now.toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", hour: "numeric", hour12: false }) < 12 ? "Bom dia" : "Boa tarde" }}` | saudação pelo horário |

> `toISOString()` é sempre **UTC** (3h a mais que Brasília). Para mostrar ao usuário, use `toLocaleString` com
> `timeZone: "America/Sao_Paulo"`.

### Extra: `$execution`

| Expressão | Resultado |
|---|---|
| `{{ $execution.id }}` | número da execução (o mesmo que aparece no painel Execuções) |
| `{{ $execution.workflowId }}` | ID do fluxo |

### Sessão: `$json.session` e `$session`

Depois de um nó **Sessão**, a saída dele tem `session` (os dados salvos daquele contato), `sessionExists` e `sessionKey`.

| Expressão | Resultado |
|---|---|
| `{{ $json.session.etapa }}` | no nó logo depois da Sessão |
| `{{ $node["Sessão"].json.session.nome }}` | em qualquer nó depois |
| `{{ ($session.tentativas \|\| 0) + 1 }}` | **dentro** do nó Sessão (Salvar): dados atuais, antes de salvar |

Guia de bots com exemplos: [BOTS.md](BOTS.md).

### Dentro de um Loop: `$loop`

No trecho ligado à saída **cada item** de um Loop, `$json` é o item da vez (valores simples viram `{ value }`) e:

| Expressão | Resultado |
|---|---|
| `{{ $loop.index }}` | posição do item, começando em 0 |
| `{{ $loop.index + 1 }} de {{ $loop.total }}` | ex: `3 de 10` |
| `{{ $loop.item }}` | o item original |

Na saída **concluído**: `{{ $json.items }}` (resultado de cada volta), `{{ $json.count }}`, `{{ $json.errors }}`.

### Agendamento

Num fluxo disparado pelo nó **Agendamento**, `$json` (e `$webhook`) é `{ firedAt, scheduledFor, timezone }`.

---

## 3. Onde as expressões funcionam

Em praticamente todos os campos de texto dos nós:

| Nó | Campos |
|---|---|
| HTTP Request | URL, headers, query, corpo |
| Definir campos | valor de cada campo |
| Condição / Switch | valores comparados |
| Aguardar | milissegundos |
| Responder | status, headers, corpo |

No nó **Código JS** você **não usa `{{ }}`**: as variáveis já estão disponíveis direto no código.

```js
const tel = $node["Dados"].json.telefone;
const resp = await fetch(`${$vars.API_URL}/clientes/${tel}`, {
  headers: { Authorization: `Bearer ${$vars.TOKEN}` }
});
return { cliente: await resp.json(), quando: $now.toISOString() };
```

---

## 4. Texto, número ou objeto? (regra importante)

**Se o campo contém SÓ a expressão**, o valor mantém o tipo original:

| Campo | Resultado | Tipo |
|---|---|---|
| `{{ $json.body.id }}` | `42` | número |
| `{{ $json.body }}` | `{ "id": 42, "plano": "pro" }` | objeto |
| `{{ $json.ok }}` | `true` | booleano |

**Se tem texto junto**, tudo vira texto:

| Campo | Resultado |
|---|---|
| `Cliente #{{ $json.body.id }}` | `"Cliente #42"` |
| `dados: {{ $json.body }}` | `"dados: {\"id\":42,\"plano\":\"pro\"}"` |

Por isso, **no corpo JSON** de um HTTP ou Responder, coloque a expressão entre aspas, sem medo:

```json
{
  "id": "{{ $json.body.id }}",
  "cliente": "{{ $json.body }}",
  "mensagem": "Seu plano é {{ $json.body.plano }}"
}
```

vira

```json
{
  "id": 42,
  "cliente": { "id": 42, "plano": "pro" },
  "mensagem": "Seu plano é pro"
}
```

Também funciona:

- `$node["Nome"]` dentro do JSON, com as aspas normais: `"tel": "{{ $node["Dados"].json.telefone }}"`
- expressão sem aspas: `{"id": {{ $json.body.id }}}` → `{"id": 42}`

O que **não** dá certo é misturar, no mesmo corpo, a mesma expressão com e sem aspas. Escolha um jeito e mantenha.

---

## 5. Erros comuns

| Sintoma | Causa | Solução |
|---|---|---|
| `Cannot read properties of undefined (reading 'nome')` | O caminho não existe. Em geral faltou o `.body` ou o `$json` já é outro (depois de um HTTP) | Veja o painel ENTRADA do nó. Use `$webhook.body.nome` ou `$node["Webhook"].json.body.nome` |
| `Cannot read properties of undefined (reading 'toUpperCase')` | O campo não veio na requisição | Use `?.` e `??`: `{{ $json.body.nome?.toUpperCase() ?? "" }}` |
| Valor aparece vazio | A expressão deu `undefined` dentro de um texto | Confira o caminho, e maiúsculas/minúsculas (`Nome` ≠ `nome`) |
| `$node["X"]` vazio | O nó X não rodou antes neste caminho, ou o nome está diferente | Confira o nome exato no card e se ele está antes na ligação |
| Header não encontrado | Nome com maiúscula ou hífen | `$webhook.headers["x-api-key"]` (tudo minúsculo, entre colchetes) |
| Hora 3h adiantada | `toISOString()` é UTC | `toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" })` |
| Saiu `[object Object]` | Objeto concatenado com texto no Código JS | `JSON.stringify(obj)` ou acesse o campo: `obj.nome` |

Quando uma expressão dá erro, a execução mostra **qual nó** e **qual expressão** falhou no painel **Execuções**.
Se o webhook estiver esperando resposta, ele devolve `500` com essa mensagem.

---

## 6. Cola rápida

```text
DADOS QUE CHEGARAM
{{ $webhook.body.campo }}             corpo enviado
{{ $webhook.query.campo }}            ?campo=valor na URL
{{ $webhook.headers["nome-header"] }} header (minúsculo)
{{ $webhook.path }}                   caminho extra após o token

NÓ ANTERIOR / OUTROS NÓS
{{ $json.campo }}                     saída do nó anterior
{{ $json.body.campo }}                ...se o anterior foi Webhook ou HTTP
{{ $node["Nome"].json.campo }}        saída de um nó específico

VARIÁVEIS
{{ $vars.NOME }}

FORMATAÇÃO
{{ $json.body.nome.toUpperCase() }}
{{ $json.body.nome.split(" ")[0] }}
{{ $json.body.tel.replace(/\D/g, "") }}
{{ $json.body.email ?? "padrão" }}
{{ $json.body.email?.toLowerCase() }}
{{ $json.body.valor > 100 ? "alto" : "baixo" }}
{{ $json.body.itens.map(i => i.nome).join(", ") }}

DATA
{{ $now.toISOString() }}
{{ $now.toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" }) }}
{{ $now.getTime() }}

EXECUÇÃO
{{ $execution.id }}

SESSÃO / LOOP
{{ $json.session.etapa }}             depois do nó Sessão
{{ ($session.contador || 0) + 1 }}    dentro do nó Sessão (Salvar)
{{ $loop.index }} / {{ $loop.total }} dentro de um Loop
```
