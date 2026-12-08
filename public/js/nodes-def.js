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
        { type: 'html', html: () => `<div class="small text-muted">Saída deste nó: <code>{ method, path, headers, query, body, ip, receivedAt }</code></div>` },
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
        { name: 'timeout', type: 'number', label: 'Timeout (ms)', placeholder: 'padrão do .env' },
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
      case 'kvlist': inner = label + `<div class="rows">${(v || []).map(kvRow).join('')}</div>
        <button type="button" class="btn btn-sm btn-outline-primary mt-2 row-add" data-kind="kv"><i class="bi bi-plus"></i> Campo</button>`; break;
      case 'conditions': inner = label + `<div class="rows">${(v || []).map(condRow).join('')}</div>
        <button type="button" class="btn btn-sm btn-outline-primary mt-2 row-add" data-kind="cond"><i class="bi bi-plus"></i> Condição</button>`; break;
      case 'cases': inner = label + `<div class="rows">${(v || []).map(caseRow).join('')}</div>
        <button type="button" class="btn btn-sm btn-outline-primary mt-2 row-add" data-kind="case"><i class="bi bi-plus"></i> Caso</button>`; break;
    }
    return `<div class="col-${f.col || 12} mb-3 fld" data-name="${esc(f.name || '')}" data-type="${f.type}">${inner}</div>`;
  }

  function renderForm(type, params, ctx) {
    const d = defs[type];
    const $form = $(`<div class="row g-2">${d.fields.map((f) => renderField(f, params, ctx)).join('')}</div>`);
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
      d.fields.forEach((f) => { if (f.showIf) $form.find(`.fld[data-name="${f.name}"]`).toggle(!!f.showIf(cur)); });
    };
    $form.on('change', 'select', applyShowIf);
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
        case 'select': params[name] = $f.find('select').val(); break;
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

  return { defs, outputs, renderForm, readForm };
})();
