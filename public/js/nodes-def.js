/* Definição visual + formulário de cada tipo de nó */
window.NodeDefs = (function () {
  const esc = (s) => App.esc(s);

  const OPS = [
    ['equals', 'é igual a'], ['notEquals', 'é diferente de'], ['contains', 'contém'], ['notContains', 'não contém'],
    ['startsWith', 'começa com'], ['endsWith', 'termina com'], ['gt', '> maior que'], ['gte', '>= maior ou igual'],
    ['lt', '< menor que'], ['lte', '<= menor ou igual'], ['isEmpty', 'está vazio'], ['isNotEmpty', 'não está vazio'],
    ['isTrue', 'é verdadeiro'], ['isFalse', 'é falso'], ['regex', 'casa com regex'],
  ];
  const UNARY = ['isEmpty', 'isNotEmpty', 'isTrue', 'isFalse'];
  const opSelect = (val, cls) => `<select class="form-select form-select-sm ${cls}">${OPS.map(([v, l]) => `<option value="${v}" ${v === val ? 'selected' : ''}>${l}</option>`).join('')}</select>`;

  const continueField = { name: 'continueOnFail', type: 'checkbox', label: 'Continuar mesmo se der erro (passa { error } adiante)' };

  const defs = {
    webhook: {
      label: 'Webhook', icon: 'bi-broadcast', color: '#ff6d5a', desc: 'Gatilho: recebe requisições',
      noInput: true, unique: true, noDelete: true,
      defaults: { method: 'ANY', responseMode: 'respondNode' },
      subtitle: (p) => `${p.method || 'ANY'} · ${({ respondNode: 'nó Responder', lastNode: 'último nó', immediate: 'imediato' })[p.responseMode] || ''}`,
      fields: [
        { type: 'html', html: (ctx) => `
          <label class="form-label fw-semibold">URL do webhook</label>
          <div class="input-group input-group-sm mb-2">
            <input class="form-control mono" readonly value="${esc(ctx.webhookUrl)}">
            <button type="button" class="btn btn-outline-secondary" onclick="App.copy('${esc(ctx.webhookUrl)}')"><i class="bi bi-clipboard"></i></button>
          </div>
          <div class="small text-muted mb-3">Tudo após a URL também é aceito (ex: <code>/clientes/10</code>) e fica em <code>$json.path</code>.
          O caminho pode ser alterado em <b>Configurações</b> do fluxo.</div>
          <details class="mb-3 small"><summary>Exemplo com curl</summary>
            <pre class="bg-light p-2 mono mt-2 mb-0">curl -X POST '${esc(ctx.webhookUrl)}' \\\n  -H 'Content-Type: application/json' \\\n  -d '{"nome":"Maria","mensagem":"Olá"}'</pre>
          </details>` },
        { name: 'method', type: 'select', label: 'Método HTTP aceito', options: [['ANY', 'Qualquer'], 'GET', 'POST', 'PUT', 'PATCH', 'DELETE'] },
        { name: 'responseMode', type: 'select', label: 'Quando responder', options: [
          ['respondNode', 'Quando chegar num nó "Responder" (padrão)'],
          ['lastNode', 'Ao terminar, com a saída do último nó'],
          ['immediate', 'Imediatamente (200 OK) e processa em segundo plano'],
        ] },
        { type: 'html', html: () => `<div class="small text-muted mb-2">Saída deste nó: <code>{ method, path, headers, query, body, ip, receivedAt }</code></div>
          <hr class="my-2"><div class="small fw-semibold text-uppercase text-muted mb-2">Para bots (WhatsApp etc.)</div>` },
        { name: 'queue', type: 'checkbox', label: 'Fila por contato: processar uma mensagem de cada vez para o mesmo contato' },
        { name: 'queueKey', type: 'text', label: 'Chave da fila (quem é o contato)', placeholder: '{{ $json.body.telefone }}', showIf: (p) => p.queue },
        { type: 'html', showIf: (p) => p.queue, html: () => `<div class="small text-muted mb-2">Evita que duas mensagens seguidas do mesmo contato leiam/gravem a sessão ao mesmo tempo. Contatos diferentes continuam em paralelo. Com fila, prefira responder <b>Imediatamente</b>.</div>` },
        { name: 'dedupe', type: 'checkbox', label: 'Ignorar mensagens repetidas (reenvio do mesmo webhook)' },
        { name: 'dedupeKey', type: 'text', label: 'Identificador único da mensagem', placeholder: '{{ $json.body.messageId }}', col: 8, showIf: (p) => p.dedupe },
        { name: 'dedupeMinutes', type: 'number', label: 'Lembrar por (min)', placeholder: '10', col: 4, showIf: (p) => p.dedupe },
      ],
    },

    schedule: {
      label: 'Agendamento', icon: 'bi-alarm', color: '#e83e8c', desc: 'Gatilho: roda em horários definidos',
      noInput: true, unique: true,
      defaults: { mode: 'interval', minutes: 15, times: '09:00', weekdays: '*', cron: '0 9 * * 1-5' },
      subtitle: (p) => p.mode === 'cron' ? `cron ${p.cron || ''}` : p.mode === 'daily' ? `${p.times || ''}${p.weekdays && p.weekdays !== '*' ? ' · dias ' + p.weekdays : ' · todo dia'}` : `a cada ${p.minutes || 5} min`,
      fields: [
        { type: 'html', html: () => `<div class="small text-muted mb-2">Roda sozinho enquanto o fluxo estiver <b>ativo</b>. Ligue a saída deste nó nos próximos passos
          (o Webhook pode ficar sem ligação). Saída: <code>{ firedAt, scheduledFor, timezone }</code>. Para testar: botão <b>Testar</b> → gatilho Agendamento.</div>` },
        { name: 'mode', type: 'select', label: 'Quando rodar', options: [['interval', 'A cada X minutos'], ['daily', 'Em horários fixos'], ['cron', 'Expressão cron (avançado)']] },
        { name: 'minutes', type: 'number', label: 'Intervalo (minutos)', placeholder: '15', showIf: (p) => !p.mode || p.mode === 'interval' },
        { name: 'times', type: 'text', label: 'Horários (separe por vírgula)', placeholder: '09:00, 13:30, 18:00', col: 7, showIf: (p) => p.mode === 'daily' },
        { name: 'weekdays', type: 'select', label: 'Dias', col: 5, showIf: (p) => p.mode === 'daily', options: [['*', 'Todos os dias'], ['1-5', 'Segunda a sexta'], ['1-6', 'Segunda a sábado'], ['0,6', 'Fim de semana']] },
        { name: 'cron', type: 'text', label: 'Cron (minuto hora dia mês dia-da-semana)', placeholder: '0 9 * * 1-5', showIf: (p) => p.mode === 'cron' },
        { type: 'html', html: () => `<button type="button" class="btn btn-sm btn-outline-secondary" onclick="NodeDefs.previewSchedule(this)"><i class="bi bi-calendar-check"></i> Ver próximos disparos</button>
          <div class="small mt-2 sched-preview"></div>` },
      ],
    },

    http: {
      label: 'HTTP Request', icon: 'bi-globe2', color: '#0d6efd', desc: 'Chama uma API (GET, POST...)',
      defaults: { method: 'POST', url: 'https://', headers: '{\n  "Authorization": "Bearer {{ $vars.TOKEN }}"\n}', bodyType: 'json', body: '{\n  "numero": "{{ $json.body.numero }}",\n  "mensagem": "Olá!"\n}', query: '', failOnError: true },
      subtitle: (p) => `${p.method || 'GET'} ${(p.url || '').replace(/^https?:\/\//, '')}`,
      fields: [
        { name: 'method', type: 'select', label: 'Método', options: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'], col: 3 },
        { name: 'url', type: 'text', label: 'URL', placeholder: 'https://api.exemplo.com/{{ $json.body.id }}', col: 9 },
        { name: 'headers', type: 'json', label: 'Headers (JSON)', rows: 3 },
        { name: 'query', type: 'json', label: 'Query string (JSON)', rows: 2, placeholder: '{ "page": 1 }' },
        { name: 'bodyType', type: 'select', label: 'Tipo do corpo', options: [['json', 'JSON'], ['form', 'Form URL-encoded'], ['raw', 'Texto puro']], showIf: (p) => !['GET', 'HEAD'].includes(p.method) },
        { name: 'body', type: 'json', label: 'Corpo', rows: 7, showIf: (p) => !['GET', 'HEAD'].includes(p.method) },
        { name: 'timeout', type: 'number', label: 'Timeout (ms)', placeholder: 'padrão do .env', col: 4 },
        { name: 'retries', type: 'number', label: 'Novas tentativas (0-5)', placeholder: '0', col: 4 },
        { name: 'retryDelay', type: 'number', label: 'Espera entre tentativas (ms)', placeholder: '1000', col: 4 },
        { type: 'html', html: () => `<div class="small text-muted mb-2">Tenta de novo em falha de conexão, tempo esgotado, HTTP 429 e 5xx (a espera cresce a cada tentativa).</div>` },
        { name: 'failOnError', type: 'checkbox', label: 'Gerar erro se o status não for 2xx' },
        continueField,
        { type: 'html', html: () => `<div class="small text-muted">Saída: <code>{ status, ok, headers, body }</code></div>` },
      ],
    },

    set: {
      label: 'Definir campos', icon: 'bi-pencil-square', color: '#6f42c1', desc: 'Monta/formata dados e variáveis',
      defaults: { keepInput: false, saveTo: 'none', fields: [{ key: 'telefone', type: 'string', value: '{{ $json.body.numero }}' }] },
      subtitle: (p) => (p.fields || []).map((f) => f.key).filter(Boolean).join(', ') || 'sem campos',
      fields: [
        { name: 'fields', type: 'kvlist', label: 'Campos (use ponto para aninhar: cliente.nome)' },
        { name: 'keepInput', type: 'checkbox', label: 'Manter os dados de entrada e adicionar estes campos' },
        { name: 'saveTo', type: 'select', label: 'Também gravar como variável ($vars)', options: [
          ['none', 'Não'], ['exec', 'Sim, só durante esta execução'], ['global', 'Sim, variável global (salva no banco)'],
        ] },
      ],
    },

    code: {
      label: 'Código JS', icon: 'bi-code-slash', color: '#212529', desc: 'JavaScript livre (async)',
      defaults: { code: '// $json = dados de entrada | $node["Nome"].json | $vars | $webhook\n// pode usar await fetch(...)\nconst nome = $json.body?.nome || "visitante";\n\nreturn {\n  saudacao: `Olá, ${nome}!`,\n  em: new Date().toISOString()\n};' },
      subtitle: () => 'JavaScript',
      fields: [
        { name: 'code', type: 'code', label: 'Código (o que for retornado vira a saída)', rows: 16 },
        continueField,
        { type: 'html', html: () => `<div class="small text-muted">Disponível: <code>$json</code> <code>$node</code> <code>$vars</code> <code>$webhook</code> <code>fetch</code> <code>console.log</code> <code>Buffer</code>. Alterações em <code>$vars</code> valem para os próximos nós.</div>` },
      ],
    },

    if: {
      label: 'Condição (IF)', icon: 'bi-signpost-split', color: '#198754', desc: 'Divide em verdadeiro / falso',
      defaults: { combine: 'and', conditions: [{ left: '{{ $json.body.tipo }}', op: 'equals', right: 'texto' }] },
      outputs: () => [{ port: 'true', label: 'verdadeiro' }, { port: 'false', label: 'falso' }],
      subtitle: (p) => `${(p.conditions || []).length} condição(ões) · ${p.combine === 'or' ? 'OU' : 'E'}`,
      fields: [
        { name: 'conditions', type: 'conditions', label: 'Condições' },
        { name: 'combine', type: 'select', label: 'Combinar', options: [['and', 'Todas devem ser verdadeiras (E)'], ['or', 'Qualquer uma (OU)']] },
      ],
    },

    switch: {
      label: 'Switch', icon: 'bi-shuffle', color: '#fd7e14', desc: 'Várias saídas por valor',
      defaults: { value: '{{ $json.body.tipo }}', cases: [{ op: 'equals', value: 'texto' }, { op: 'equals', value: 'imagem' }] },
      outputs: (p) => (p.cases || []).map((c, i) => ({ port: 'case_' + i, label: (c.value || 'caso ' + (i + 1)) })).concat([{ port: 'default', label: 'outros' }]),
      subtitle: (p) => String(p.value || ''),
      fields: [
        { name: 'value', type: 'text', label: 'Valor a comparar' },
        { name: 'cases', type: 'cases', label: 'Casos (cada um vira uma saída)' },
      ],
    },

    delay: {
      label: 'Aguardar', icon: 'bi-hourglass-split', color: '#20c997', desc: 'Espera X milissegundos',
      defaults: { ms: 1000 },
      subtitle: (p) => `${p.ms} ms`,
      fields: [{ name: 'ms', type: 'text', label: 'Milissegundos (aceita expressão)' }],
    },

    respond: {
      label: 'Responder', icon: 'bi-reply-fill', color: '#d63384', desc: 'Resposta do webhook',
      defaults: { status: 200, headers: '', body: '{\n  "ok": true\n}' },
      subtitle: (p) => `HTTP ${p.status || 200}`,
      fields: [
        { name: 'status', type: 'text', label: 'Status HTTP', col: 4 },
        { type: 'html', col: 8, html: () => `<div class="small text-muted pt-4">Só a primeira resposta é enviada. O fluxo continua depois deste nó.</div>` },
        { name: 'headers', type: 'json', label: 'Headers (JSON)', rows: 2, placeholder: '{ "X-Custom": "valor" }' },
        { name: 'body', type: 'json', label: 'Corpo (vazio = devolve a entrada)', rows: 8 },
      ],
    },

    session: {
      label: 'Sessão', icon: 'bi-person-badge', color: '#0dcaf0', desc: 'Memória por contato (etapa, dados)',
      defaults: { operation: 'get', key: '{{ $json.body.telefone }}', scope: 'workflow', ttl: 60, mode: 'merge', fields: [{ key: 'etapa', type: 'string', value: 'inicio' }] },
      subtitle: (p) => `${({ get: 'ler', set: 'salvar', delete: 'apagar' })[p.operation || 'get']} · ${p.key || ''}`,
      fields: [
        { name: 'operation', type: 'select', label: 'Operação', col: 6, options: [['get', 'Ler a sessão'], ['set', 'Salvar / atualizar campos'], ['delete', 'Apagar a sessão (recomeçar)']] },
        { name: 'scope', type: 'select', label: 'Compartilhar', col: 6, options: [['workflow', 'Só neste fluxo'], ['global', 'Entre todos os fluxos']] },
        { name: 'key', type: 'text', label: 'Chave (identifica o contato/conversa)', placeholder: '{{ $json.body.telefone }}' },
        { name: 'fields', type: 'kvlist', label: 'Campos a salvar (ponto aninha: pedido.total)', showIf: (p) => p.operation === 'set' },
        { name: 'remove', type: 'text', label: 'Remover campos (separe por vírgula)', placeholder: 'pedido, tentativas', showIf: (p) => p.operation === 'set' },
        { name: 'mode', type: 'select', label: 'Ao salvar', col: 6, showIf: (p) => p.operation === 'set', options: [['merge', 'Mesclar com o que já existe'], ['replace', 'Substituir tudo']] },
        { name: 'ttl', type: 'text', label: 'Expira após (minutos, 0 = nunca)', col: 6, showIf: (p) => p.operation !== 'delete' },
        { name: 'touch', type: 'checkbox', label: 'Ao ler, renovar a expiração', showIf: (p) => (p.operation || 'get') === 'get' },
        { type: 'html', html: () => `<div class="small text-muted">Saída: a entrada + <code>session</code> (dados salvos), <code>sessionExists</code> e <code>sessionKey</code>.
          Ex: <code>{{ $json.session.etapa }}</code> num Switch, ou <code>{{ $node["Sessão"].json.session.nome }}</code> em qualquer nó.
          Ao salvar, <code>$session</code> tem os dados atuais: <code>{{ ($session.tentativas || 0) + 1 }}</code>.
          Sessões podem ser vistas/apagadas na aba <b>Sessões</b> da tela inicial.</div>` },
      ],
    },

    loop: {
      label: 'Loop', icon: 'bi-arrow-repeat', color: '#6610f2', desc: 'Repete um trecho para cada item',
      defaults: { items: '{{ $json.body.itens }}', continueOnItemError: false, pauseMs: '' },
      outputs: () => [{ port: 'item', label: 'cada item' }, { port: 'done', label: 'concluído' }],
      subtitle: (p) => String(p.items || ''),
      fields: [
        { name: 'items', type: 'text', label: 'Lista (array)', placeholder: '{{ $node["HTTP Request"].json.body.produtos }}' },
        { type: 'html', html: () => `<div class="small text-muted mb-3">
          • Saída <b>cada item</b>: o trecho ligado aqui roda uma vez por item, em ordem. Dentro dele <code>$json</code> é o item
          (valores simples viram <code>{ value }</code>) e <code>$loop</code> = <code>{ index, total, item }</code>.<br>
          • Saída <b>concluído</b>: roda uma vez no final com <code>{ items: [resultado de cada volta], count, errors }</code>.<br>
          • Não ligue o fim do trecho de volta no Loop: ele já repete sozinho.</div>` },
        { name: 'pauseMs', type: 'number', label: 'Pausa entre itens (ms)', placeholder: '0', col: 6 },
        { type: 'html', col: 6, html: () => `<div class="small text-muted pt-4">Útil para não estourar limite de envio da API.</div>` },
        { name: 'continueOnItemError', type: 'checkbox', label: 'Se um item der erro, registrar e seguir para o próximo' },
        continueField,
      ],
    },

    subflow: {
      label: 'Executar fluxo', icon: 'bi-box-arrow-in-right', color: '#795548', desc: 'Chama outro fluxo e usa o resultado',
      defaults: { workflowId: '', data: '{{ $json }}', wait: true },
      subtitle: (p) => (p.workflowId ? `fluxo #${p.workflowId}` : 'escolha o fluxo'),
      fields: [
        { name: 'workflowId', type: 'wfselect', label: 'Fluxo a executar' },
        { name: 'data', type: 'json', label: 'Dados enviados (chegam em $json.body no outro fluxo)', rows: 4 },
        { name: 'wait', type: 'checkbox', label: 'Esperar terminar e usar o resultado (senão só dispara)' },
        continueField,
        { type: 'html', html: () => `<div class="small text-muted">Bom para reaproveitar partes (ex: um fluxo "Enviar WhatsApp" usado por vários). O resultado é a resposta do
          nó <b>Responder</b> do outro fluxo ou, se não houver, a saída do último nó. Funciona mesmo com o outro fluxo inativo.</div>` },
      ],
    },

    noop: {
      label: 'Nota / Passar', icon: 'bi-sticky', color: '#adb5bd', desc: 'Não faz nada, só repassa',
      defaults: { note: '' },
      subtitle: (p) => p.note || 'repassa os dados',
      fields: [{ name: 'note', type: 'textarea', label: 'Anotação', rows: 4 }],
    },
  };

  // ------------------------------------------------------------ helpers
  function outputs(type, params) {
    const d = defs[type];
    return d && d.outputs ? d.outputs(params || {}) : [{ port: 'main', label: '' }];
  }

  function kvRow(f) {
    f = f || { key: '', type: 'string', value: '' };
    return `<div class="row g-1 field-row kv-row">
      <div class="col-4"><input class="form-control form-control-sm mono kv-key param-input" placeholder="nome" value="${esc(f.key)}"></div>
      <div class="col-2"><select class="form-select form-select-sm kv-type">
        ${['string', 'number', 'boolean', 'json'].map((t) => `<option ${t === f.type ? 'selected' : ''}>${t}</option>`).join('')}</select></div>
      <div class="col-5"><input class="form-control form-control-sm mono kv-val param-input" placeholder="valor ou {{ expressão }}" value="${esc(f.value)}"></div>
      <div class="col-1 d-grid"><button type="button" class="btn btn-sm btn-outline-danger row-del"><i class="bi bi-x"></i></button></div>
    </div>`;
  }
  function condRow(c) {
    c = c || { left: '', op: 'equals', right: '' };
    return `<div class="row g-1 field-row cond-row">
      <div class="col-4"><input class="form-control form-control-sm mono c-left param-input" placeholder="{{ $json.campo }}" value="${esc(c.left)}"></div>
      <div class="col-3">${opSelect(c.op, 'c-op')}</div>
      <div class="col-4"><input class="form-control form-control-sm mono c-right param-input" placeholder="valor" value="${esc(c.right)}" ${UNARY.includes(c.op) ? 'disabled' : ''}></div>
      <div class="col-1 d-grid"><button type="button" class="btn btn-sm btn-outline-danger row-del"><i class="bi bi-x"></i></button></div>
    </div>`;
  }
  function caseRow(c, i) {
    c = c || { op: 'equals', value: '' };
    return `<div class="row g-1 field-row case-row">
      <div class="col-1 small text-muted pt-1 case-idx">#${i + 1}</div>
      <div class="col-4">${opSelect(c.op, 'cs-op')}</div>
      <div class="col-6"><input class="form-control form-control-sm mono cs-val param-input" placeholder="valor" value="${esc(c.value)}"></div>
      <div class="col-1 d-grid"><button type="button" class="btn btn-sm btn-outline-danger row-del"><i class="bi bi-x"></i></button></div>
    </div>`;
  }

  function renderField(f, params, ctx) {
    const v = params[f.name];
    const id = 'f_' + (f.name || Math.random().toString(36).slice(2));
    const label = f.label ? `<label class="form-label small fw-semibold mb-1" for="${id}">${esc(f.label)}</label>` : '';
    let inner = '';
    switch (f.type) {
      case 'html': inner = f.html(ctx); break;
      case 'text': inner = label + `<input id="${id}" class="form-control form-control-sm mono param-input" placeholder="${esc(f.placeholder || '')}" value="${esc(v ?? '')}">`; break;
      case 'number': inner = label + `<input id="${id}" type="number" class="form-control form-control-sm param-input" placeholder="${esc(f.placeholder || '')}" value="${esc(v ?? '')}">`; break;
      case 'textarea': inner = label + `<textarea id="${id}" rows="${f.rows || 3}" class="form-control form-control-sm param-input">${esc(v ?? '')}</textarea>`; break;
      case 'json':
      case 'code': inner = label + `<textarea id="${id}" rows="${f.rows || 4}" spellcheck="false" class="form-control form-control-sm mono param-input" placeholder="${esc(f.placeholder || '')}">${esc(v ?? '')}</textarea>`; break;
      case 'checkbox': inner = `<div class="form-check"><input id="${id}" type="checkbox" class="form-check-input" ${v ? 'checked' : ''}><label class="form-check-label small" for="${id}">${esc(f.label)}</label></div>`; break;
      case 'select': inner = label + `<select id="${id}" class="form-select form-select-sm">${f.options.map((o) => {
        const [val, txt] = Array.isArray(o) ? o : [o, o];
        return `<option value="${esc(val)}" ${String(v) === String(val) ? 'selected' : ''}>${esc(txt)}</option>`;
      }).join('')}</select>`; break;
      case 'wfselect': inner = label + `<select id="${id}" class="form-select form-select-sm"><option value="">— escolha —</option>${(ctx.workflows || []).map((w) =>
        `<option value="${w.id}" ${String(v) === String(w.id) ? 'selected' : ''}>#${w.id} · ${esc(w.name)}${w.active ? '' : ' (inativo)'}</option>`).join('')}</select>`; break;
      case 'kvlist': inner = label + `<div class="rows">${(v || []).map(kvRow).join('')}</div>
        <button type="button" class="btn btn-sm btn-outline-primary mt-2 row-add" data-kind="kv"><i class="bi bi-plus"></i> Campo</button>`; break;
      case 'conditions': inner = label + `<div class="rows">${(v || []).map(condRow).join('')}</div>
        <button type="button" class="btn btn-sm btn-outline-primary mt-2 row-add" data-kind="cond"><i class="bi bi-plus"></i> Condição</button>`; break;
      case 'cases': inner = label + `<div class="rows">${(v || []).map(caseRow).join('')}</div>
        <button type="button" class="btn btn-sm btn-outline-primary mt-2 row-add" data-kind="case"><i class="bi bi-plus"></i> Caso</button>`; break;
    }
    return `<div class="col-${f.col || 12} mb-3 fld" data-name="${esc(f.name || '')}" data-type="${f.type}" data-i="${f._i}">${inner}</div>`;
  }

  function renderForm(type, params, ctx) {
    const d = defs[type];
    const $form = $(`<div class="row g-2 node-form" data-type="${type}">${d.fields.map((f, i) => renderField({ ...f, _i: i }, params, ctx)).join('')}</div>`);
    $form.on('click', '.row-add', function () {
      const kind = $(this).data('kind');
      const $rows = $(this).siblings('.rows');
      $rows.append(kind === 'kv' ? kvRow() : kind === 'cond' ? condRow() : caseRow(null, $rows.children().length));
    });
    $form.on('click', '.row-del', function () {
      const $rows = $(this).closest('.rows');
      $(this).closest('.field-row').remove();
      $rows.find('.case-idx').each((i, el) => $(el).text('#' + (i + 1)));
    });
    $form.on('change', '.c-op', function () {
      $(this).closest('.cond-row').find('.c-right').prop('disabled', UNARY.includes(this.value));
    });
    const applyShowIf = () => {
      const cur = readForm(type, $form);
      d.fields.forEach((f, i) => { if (f.showIf) $form.find(`.fld[data-i="${i}"]`).toggle(!!f.showIf(cur)); });
    };
    $form.on('change', 'select, input[type=checkbox]', applyShowIf);
    setTimeout(applyShowIf);
    return $form;
  }

  function readForm(type, $form) {
    const params = {};
    $form.find('.fld').each(function () {
      const $f = $(this), name = $f.data('name'), t = $f.data('type');
      if (!name) return;
      switch (t) {
        case 'checkbox': params[name] = $f.find('input').is(':checked'); break;
        case 'select': case 'wfselect': params[name] = $f.find('select').val(); break;
        case 'number': { const n = $f.find('input').val(); params[name] = n === '' ? '' : Number(n); break; }
        case 'text': params[name] = $f.find('input').val(); break;
        case 'textarea': case 'json': case 'code': params[name] = $f.find('textarea').val(); break;
        case 'kvlist': params[name] = $f.find('.kv-row').map(function () {
          return { key: $(this).find('.kv-key').val().trim(), type: $(this).find('.kv-type').val(), value: $(this).find('.kv-val').val() };
        }).get().filter((x) => x.key); break;
        case 'conditions': params[name] = $f.find('.cond-row').map(function () {
          return { left: $(this).find('.c-left').val(), op: $(this).find('.c-op').val(), right: $(this).find('.c-right').val() };
        }).get(); break;
        case 'cases': params[name] = $f.find('.case-row').map(function () {
          return { op: $(this).find('.cs-op').val(), value: $(this).find('.cs-val').val() };
        }).get(); break;
      }
    });
    return params;
  }

  function previewSchedule(btn) {
    const $form = $(btn).closest('.node-form');
    const $out = $form.find('.sched-preview').html('<span class="text-muted">calculando...</span>');
    $.ajax({ method: 'POST', url: '/api/schedule/preview', contentType: 'application/json', dataType: 'json', data: JSON.stringify(readForm('schedule', $form)) })
      .done((r) => $out.html(`<div class="text-success"><i class="bi bi-check-circle"></i> Próximos: <b>${r.next.map(esc).join('</b>, <b>')}</b></div>
        <div class="text-muted">Fuso: ${esc(r.timezone)} (TIMEZONE no .env) · cron: <code>${r.crons.map(esc).join(' | ')}</code></div>`))
      .fail((x) => $out.html(`<div class="text-danger"><i class="bi bi-x-circle"></i> ${esc((x.responseJSON && x.responseJSON.error) || 'erro')}</div>`));
  }

  return { defs, outputs, renderForm, readForm, previewSchedule };
})();
