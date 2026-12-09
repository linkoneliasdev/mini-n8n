$(function () {
  const { api, esc, toast, copy, fmtDate, download } = App;
  const { defs } = NodeDefs;
  const wfId = location.pathname.split('/').pop();

  let wf = null;
  let nodes = [];
  let edges = [];
  let selected = null;              // { kind: 'node'|'edge', id }
  let dirty = false;
  let view = { x: 40, y: 40, zoom: 1 };
  let currentExec = null;           // execução destacada no canvas
  let execByNode = {};              // nodeId -> última entrada do log
  let lastExecId = null;

  const $canvas = $('#canvas');
  const $stage = $('#stage');
  const svg = document.getElementById('edges');
  const uid = () => 'n_' + Math.random().toString(36).slice(2, 10);
  // porta de saída sempre como texto ('true'/'false' do IF não podem virar booleano)
  const portOf = (p) => (p === undefined || p === null || p === '' ? 'main' : String(p));

  // lista de fluxos (para o nó "Executar fluxo")
  let otherFlows = [];
  api('GET', '/workflows').done((rows) => { otherFlows = rows.filter((w) => String(w.id) !== String(wfId)); });

  // ================================================================ carregar / salvar
  function load() {
    api('GET', '/workflows/' + wfId).done((data) => {
      wf = data;
      nodes = data.nodes || [];
      // nós sem posição (JSON montado à mão): espalha na horizontal
      nodes.forEach((n, i) => {
        if (!Number.isFinite(n.x)) n.x = 80 + i * 260;
        if (!Number.isFinite(n.y)) n.y = 160;
      });
      edges = (data.edges || []).map((e) => ({ ...e, fromPort: portOf(e.fromPort) }));
      $('#wfName').val(wf.name);
      $('#wfActive').prop('checked', wf.active);
      $('#wfUrl').val(wf.webhook_url);
      document.title = wf.name + ' · mini-n8n';
      renderAll();
      fitView();
      setDirty(false);
    }).fail(() => { setTimeout(() => (location.href = '/'), 1500); });
  }

  function payload() {
    return { name: $('#wfName').val().trim() || 'Sem nome', active: $('#wfActive').is(':checked'), nodes, edges, variables: wf.variables || {} };
  }

  function save() {
    return api('PUT', '/workflows/' + wfId, payload()).done((data) => {
      wf = data;
      $('#wfUrl').val(wf.webhook_url);
      setDirty(false);
      toast('Fluxo salvo');
    });
  }

  function setDirty(v) { dirty = v; $('#dirtyFlag').toggleClass('d-none', !v); }

  window.addEventListener('beforeunload', (e) => { if (dirty) { e.preventDefault(); e.returnValue = ''; } });

  // ================================================================ paleta
  Object.entries(defs).forEach(([type, d]) => {
    if (d.noDelete) return; // o Webhook já vem em todo fluxo
    $('#paletteList').append(`
      <div class="palette-item" draggable="true" data-type="${type}">
        <span class="ico" style="background:${d.color}"><i class="bi ${d.icon}"></i></span>
        <span>${esc(d.label)}<small>${esc(d.desc)}</small></span>
      </div>`);
  });
  $('#paletteList')
    .on('dragstart', '.palette-item', function (e) { e.originalEvent.dataTransfer.setData('text/plain', $(this).data('type')); })
    .on('click', '.palette-item', function () {
      const r = $canvas[0].getBoundingClientRect();
      const p = toStage(r.left + r.width / 2 - 105, r.top + r.height / 2 - 40);
      addNode($(this).data('type'), p.x + (Math.random() * 40 - 20), p.y + (Math.random() * 40 - 20));
    });
  $canvas.on('dragover', (e) => e.preventDefault()).on('drop', (e) => {
    e.preventDefault();
    const type = e.originalEvent.dataTransfer.getData('text/plain');
    if (!defs[type]) return;
    const p = toStage(e.clientX, e.clientY);
    addNode(type, p.x - 105, p.y - 25);
  });

  function uniqueName(base, exceptId) {
    let name = base, i = 2;
    while (nodes.some((n) => n.name === name && n.id !== exceptId)) name = `${base} ${i++}`;
    return name;
  }

  function addNode(type, x, y, params, name) {
    const d = defs[type];
    if (d.unique && nodes.some((n) => n.type === type)) { toast(`O fluxo já tem um nó "${d.label}"`, 'warning'); return null; }
    const n = {
      id: uid(), type, name: uniqueName(name || d.label),
      x: Math.round(x), y: Math.round(y),
      params: JSON.parse(JSON.stringify(params || d.defaults || {})),
    };
    nodes.push(n);
    renderNode(n);
    renderEdges();
    select('node', n.id);
    setDirty(true);
    return n;
  }

  function deleteNode(id) {
    const n = nodes.find((x) => x.id === id);
    if (!n) return;
    if (defs[n.type] && defs[n.type].noDelete) return toast('O nó Webhook (gatilho) não pode ser removido', 'warning');
    nodes = nodes.filter((x) => x.id !== id);
    edges = edges.filter((e) => e.from !== id && e.to !== id);
    $stage.find(`.flow-node[data-id="${id}"]`).remove();
    selected = null;
    renderEdges();
    setDirty(true);
  }

  function duplicateNode(id) {
    const n = nodes.find((x) => x.id === id);
    if (!n || defs[n.type].unique) return;
    addNode(n.type, n.x + 40, n.y + 60, n.params, n.name);
  }

  // ================================================================ render
  function nodeHtml(n) {
    const d = defs[n.type] || { label: n.type, icon: 'bi-question', color: '#999' };
    const outs = NodeDefs.outputs(n.type, n.params);
    const ex = execByNode[n.id];
    let status = '';
    if (ex) status = ex.error
      ? `<span class="nstatus text-danger" title="${esc(ex.error)}"><i class="bi bi-x-circle-fill"></i></span>`
      : `<span class="nstatus text-success" title="${ex.ms} ms"><i class="bi bi-check-circle-fill"></i></span>`;
    let subtitle = '';
    try { subtitle = d.subtitle ? d.subtitle(n.params || {}) : d.label; } catch (_) { /* ignora */ }
    return `
      <div class="flow-node ${n.disabled ? 'disabled' : ''} ${ex ? (ex.error ? 'st-error' : 'st-success') : ''}" data-id="${n.id}" style="left:${n.x}px;top:${n.y}px">
        <div class="ntools">
          <button class="btn btn-light border nt-edit" title="Configurar"><i class="bi bi-pencil"></i></button>
          ${d.unique ? '' : '<button class="btn btn-light border nt-dup" title="Duplicar"><i class="bi bi-copy"></i></button>'}
          ${d.noDelete ? '' : '<button class="btn btn-light border nt-del text-danger" title="Excluir"><i class="bi bi-trash"></i></button>'}
        </div>
        ${status}
        ${d.noInput ? '' : '<span class="port port-in" title="Entrada"></span>'}
        <div class="nhead">
          <span class="nico" style="background:${d.color}"><i class="bi ${d.icon}"></i></span>
          <div class="nbody"><div class="ntitle">${esc(n.name)}</div><div class="nsub" title="${esc(subtitle)}">${esc(subtitle)}</div></div>
        </div>
        ${n.type === 'webhook' && wf ? `<div class="nurl mono">${esc(wf.webhook_url)}</div>` : ''}
        <div class="nports">
          ${outs.map((o) => `<div class="nout p-${esc(o.port)}" data-port="${esc(o.port)}">${esc(o.label)}<span class="port port-out" data-port="${esc(o.port)}" title="Saída ${esc(o.label)}"></span></div>`).join('')}
        </div>
      </div>`;
  }

  function renderNode(n) {
    const $old = $stage.find(`.flow-node[data-id="${n.id}"]`);
    const $n = $(nodeHtml(n));
    if (selected && selected.kind === 'node' && selected.id === n.id) $n.addClass('selected');
    if ($old.length) $old.replaceWith($n); else $stage.append($n);
  }

  function renderAll() {
    $stage.find('.flow-node').remove();
    nodes.forEach(renderNode);
    renderEdges();
    applyView();
  }

  function portCenter($port) {
    const r = $port[0].getBoundingClientRect();
    const c = $canvas[0].getBoundingClientRect();
    return { x: (r.left + r.width / 2 - c.left - view.x) / view.zoom, y: (r.top + r.height / 2 - c.top - view.y) / view.zoom };
  }

  function curve(a, b) {
    const dx = Math.max(60, Math.abs(b.x - a.x) / 2);
    return `M ${a.x} ${a.y} C ${a.x + dx} ${a.y}, ${b.x - dx} ${b.y}, ${b.x} ${b.y}`;
  }

  function renderEdges() {
    svg.innerHTML = '';
    edges.forEach((e, i) => {
      const $from = $stage.find(`.flow-node[data-id="${e.from}"] .port-out[data-port="${portOf(e.fromPort)}"]`);
      const $to = $stage.find(`.flow-node[data-id="${e.to}"] .port-in`);
      if (!$from.length || !$to.length) return;
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('d', curve(portCenter($from), portCenter($to)));
      path.setAttribute('class', 'edge');
      path.dataset.idx = i;
      const exFrom = execByNode[e.from], exTo = execByNode[e.to];
      if (exFrom && exTo && portOf(exFrom.port) === portOf(e.fromPort)) path.classList.add('active');
      if (selected && selected.kind === 'edge' && selected.id === i) path.classList.add('selected');
      svg.appendChild(path);
    });
  }

  function select(kind, id) {
    selected = kind ? { kind, id } : null;
    $stage.find('.flow-node').removeClass('selected');
    if (kind === 'node') $stage.find(`.flow-node[data-id="${id}"]`).addClass('selected');
    renderEdges();
  }

  // ================================================================ view (pan / zoom)
  function applyView() {
    $stage.css('transform', `translate(${view.x}px, ${view.y}px) scale(${view.zoom})`);
    $canvas.css({ 'background-position': `${view.x}px ${view.y}px`, 'background-size': `${22 * view.zoom}px ${22 * view.zoom}px` });
  }
  function toStage(clientX, clientY) {
    const c = $canvas[0].getBoundingClientRect();
    return { x: (clientX - c.left - view.x) / view.zoom, y: (clientY - c.top - view.y) / view.zoom };
  }
  function zoomAt(factor, cx, cy) {
    const c = $canvas[0].getBoundingClientRect();
    const px = cx - c.left, py = cy - c.top;
    const nz = Math.min(2, Math.max(0.25, view.zoom * factor));
    view.x = px - ((px - view.x) * nz) / view.zoom;
    view.y = py - ((py - view.y) * nz) / view.zoom;
    view.zoom = nz;
    applyView();
  }
  function fitView() {
    if (!nodes.length) return;
    const c = $canvas[0].getBoundingClientRect();
    const minX = Math.min(...nodes.map((n) => n.x)), maxX = Math.max(...nodes.map((n) => n.x + 210));
    const minY = Math.min(...nodes.map((n) => n.y)), maxY = Math.max(...nodes.map((n) => n.y + 100));
    const z = Math.min(1.2, Math.max(0.3, Math.min((c.width - 120) / (maxX - minX), (c.height - 120) / (maxY - minY))));
    view.zoom = z;
    view.x = (c.width - (maxX - minX) * z) / 2 - minX * z;
    view.y = (c.height - (maxY - minY) * z) / 2 - minY * z;
    applyView();
    renderEdges();
  }
  $('#zoomIn').on('click', () => { const r = $canvas[0].getBoundingClientRect(); zoomAt(1.2, r.left + r.width / 2, r.top + r.height / 2); });
  $('#zoomOut').on('click', () => { const r = $canvas[0].getBoundingClientRect(); zoomAt(1 / 1.2, r.left + r.width / 2, r.top + r.height / 2); });
  $('#zoomFit').on('click', fitView);
  $canvas.on('wheel', (e) => {
    e.preventDefault();
    zoomAt(e.originalEvent.deltaY < 0 ? 1.1 : 1 / 1.1, e.clientX, e.clientY);
  });
  $(window).on('resize', renderEdges);

  // ================================================================ interações do mouse
  let drag = null; // { mode: 'node'|'pan'|'connect', ... }
  let tempPath = null;

  $canvas.on('mousedown', (e) => {
    if (e.button !== 0) return;
    const $t = $(e.target);

    if ($t.hasClass('port-out')) {
      e.preventDefault();
      const $node = $t.closest('.flow-node');
      drag = { mode: 'connect', from: $node.data('id'), port: portOf($t.attr('data-port')), start: portCenter($t) };
      tempPath = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      tempPath.setAttribute('class', 'temp');
      svg.appendChild(tempPath);
      return;
    }
    if ($t.closest('.ntools').length || $t.hasClass('port-in')) return;

    const $node = $t.closest('.flow-node');
    if ($node.length) {
      e.preventDefault();
      const n = nodes.find((x) => x.id === $node.data('id'));
      select('node', n.id);
      drag = { mode: 'node', node: n, $el: $node, sx: e.clientX, sy: e.clientY, ox: n.x, oy: n.y, moved: false };
      return;
    }
    if (e.target.tagName === 'path' && e.target.classList.contains('edge')) return;

    // fundo -> pan
    select(null);
    drag = { mode: 'pan', sx: e.clientX, sy: e.clientY, ox: view.x, oy: view.y };
    $canvas.addClass('panning');
  });

  $(document).on('mousemove', (e) => {
    if (!drag) return;
    if (drag.mode === 'node') {
      const dx = (e.clientX - drag.sx) / view.zoom, dy = (e.clientY - drag.sy) / view.zoom;
      if (Math.abs(dx) + Math.abs(dy) > 2) drag.moved = true;
      drag.node.x = Math.round(drag.ox + dx);
      drag.node.y = Math.round(drag.oy + dy);
      drag.$el.css({ left: drag.node.x, top: drag.node.y });
      renderEdges();
    } else if (drag.mode === 'pan') {
      view.x = drag.ox + (e.clientX - drag.sx);
      view.y = drag.oy + (e.clientY - drag.sy);
      applyView();
    } else if (drag.mode === 'connect') {
      tempPath.setAttribute('d', curve(drag.start, toStage(e.clientX, e.clientY)));
    }
  });

  $(document).on('mouseup', (e) => {
    if (!drag) return;
    if (drag.mode === 'node' && drag.moved) setDirty(true);
    if (drag.mode === 'connect') {
      tempPath && tempPath.remove();
      tempPath = null;
      const $target = $(e.target).closest('.flow-node');
      if ($target.length) {
        const to = $target.data('id');
        const tn = nodes.find((n) => n.id === to);
        if (to === drag.from) toast('Não dá para ligar um nó nele mesmo', 'warning');
        else if (defs[tn.type].noInput) toast(`"${defs[tn.type].label}" é um gatilho e não tem entrada`, 'warning');
        else if (edges.some((x) => x.from === drag.from && x.to === to && portOf(x.fromPort) === drag.port)) { /* já existe */ }
        else { edges.push({ from: drag.from, fromPort: drag.port, to }); setDirty(true); }
      }
      renderEdges();
    }
    $canvas.removeClass('panning');
    drag = null;
  });

  // clique na ligação -> seleciona; duplo clique -> remove
  $(svg).on('click', 'path.edge', function (e) { e.stopPropagation(); select('edge', Number(this.dataset.idx)); });
  $(svg).on('dblclick', 'path.edge', function (e) {
    e.stopPropagation();
    edges.splice(Number(this.dataset.idx), 1);
    selected = null; renderEdges(); setDirty(true);
  });

  $stage.on('dblclick', '.flow-node', function (e) {
    if ($(e.target).closest('.ntools, .port').length) return;
    openNode($(this).data('id'));
  });
  $stage.on('click', '.nt-edit', function () { openNode($(this).closest('.flow-node').data('id')); });
  $stage.on('click', '.nt-dup', function () { duplicateNode($(this).closest('.flow-node').data('id')); });
  $stage.on('click', '.nt-del', function () { deleteNode($(this).closest('.flow-node').data('id')); });

  $(document).on('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); save(); return; }
    if ($(e.target).is('input, textarea, select') || $('.modal.show').length) return;
    if ((e.key === 'Delete' || e.key === 'Backspace') && selected) {
      if (selected.kind === 'node') deleteNode(selected.id);
      else { edges.splice(selected.id, 1); selected = null; renderEdges(); setDirty(true); }
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd' && selected && selected.kind === 'node') {
      e.preventDefault(); duplicateNode(selected.id);
    }
  });

  // ================================================================ topo
  $('#wfName').on('input', () => setDirty(true));
  $('#wfActive').on('change', () => setDirty(true));
  $('#btnSave').on('click', save);
  $('#btnCopyUrl').on('click', () => copy($('#wfUrl').val()));
  $('#btnExport').on('click', () => App.exportFlow(payload()));

  // ================================================================ modal do nó
  const nodeModal = new bootstrap.Modal('#nodeModal');
  let editing = null;
  let $form = null;
  let lastFocus = null;

  function openNode(id) {
    const n = nodes.find((x) => x.id === id);
    if (!n) return;
    editing = n;
    const d = defs[n.type];
    $('#nmIcon').css('background', d.color).html(`<i class="bi ${d.icon}"></i>`);
    $('#nmName').val(n.name);
    $('#nmDisabled').prop('checked', !!n.disabled);
    $('#nmDelete').toggle(!d.noDelete);
    $form = NodeDefs.renderForm(n.type, n.params || {}, { webhookUrl: wf.webhook_url, workflows: otherFlows });
    $('#nmForm').empty().append($form);
    lastFocus = null;
    fillDataPanels();
    nodeModal.show();
  }

  $('#nmForm').on('focus', '.param-input', function () { lastFocus = this; });

  function fillDataPanels() {
    const n = editing;
    const ex = execByNode[n.id];
    // fonte da entrada: $json + nós executados
    const $src = $('#nmInputSrc').empty();
    $src.append(`<option value="$json">$json (entrada deste nó)</option>`);
    if (currentExec) {
      const seen = new Set();
      (currentExec.log || []).forEach((l) => {
        if (l.nodeId === n.id || seen.has(l.name)) return;
        seen.add(l.name);
        $src.append(`<option value="${esc(l.name)}">$node["${esc(l.name)}"]</option>`);
      });
    }
    renderInputData();

    if (!currentExec) {
      $('#nmOutput').html('<div class="json-empty">Rode um <b>Teste</b> ou abra uma <b>Execução</b> para ver os dados que chegam e saem deste nó.</div>');
      $('#nmOutMeta').text('');
      return;
    }
    if (!ex) {
      $('#nmOutput').html('<div class="json-empty">Este nó não foi executado nesta execução.</div>');
      $('#nmOutMeta').text('');
      return;
    }
    const $out = $('#nmOutput').empty();
    $('#nmOutMeta').text(`${ex.ms} ms${ex.port && ex.port !== 'main' ? ' · saída: ' + ex.port : ''}`);
    if (ex.error) $out.append(`<div class="alert alert-danger py-1 px-2 small mb-2">${esc(ex.error)}</div>`);
    if (ex.info) $out.append(`<div class="alert alert-info py-1 px-2 small mb-2">${esc(ex.info)}</div>`);
    if (ex.logs) $out.append(`<div class="small fw-semibold">console.log</div><pre class="small bg-white border p-1 mb-2">${esc(ex.logs.join('\n'))}</pre>`);
    if (ex.output !== undefined) $out.append(jsonTree(ex.output, `$node["${n.name}"].json`));
  }

  function renderInputData() {
    const n = editing;
    const src = $('#nmInputSrc').val();
    const $in = $('#nmInput').empty();
    if (!currentExec) return $in.html('<div class="json-empty">Sem dados ainda.</div>');
    if (src === '$json') {
      const ex = execByNode[n.id];
      if (!ex) return $in.html('<div class="json-empty">Este nó não recebeu dados nesta execução.</div>');
      $in.append(jsonTree(ex.input, '$json'));
    } else {
      const l = [...(currentExec.log || [])].reverse().find((x) => x.name === src);
      $in.append(jsonTree(l ? l.output : undefined, `$node["${src}"].json`));
    }
  }
  $('#nmInputSrc').on('change', renderInputData);

  function readEditing() {
    const n = editing;
    n.params = NodeDefs.readForm(n.type, $form);
    const newName = $('#nmName').val().trim() || defs[n.type].label;
    n.name = uniqueName(newName, n.id);
    n.disabled = $('#nmDisabled').is(':checked');
    // remove ligações de saídas que deixaram de existir (ex: casos do switch)
    const ports = NodeDefs.outputs(n.type, n.params).map((o) => o.port);
    edges = edges.filter((e) => e.from !== n.id || ports.includes(portOf(e.fromPort)));
    renderNode(n);
    renderEdges();
    setDirty(true);
  }

  $('#nmApply').on('click', () => { readEditing(); nodeModal.hide(); });
  $('#nmDelete').on('click', () => { nodeModal.hide(); deleteNode(editing.id); });
  $('#nmTest').on('click', () => {
    readEditing();
    runTest(loadTestData()).done(() => fillDataPanels());
  });

  // ---------------------------------------------------------------- JSON tree clicável
  function pathJoin(base, key) {
    if (typeof key === 'number') return `${base}[${key}]`;
    return /^[A-Za-z_$][\w$]*$/.test(key) ? `${base}.${key}` : `${base}[${JSON.stringify(key)}]`;
  }
  function jsonTree(data, basePath) {
    const $root = $('<div class="json-tree"></div>');
    if (data === undefined) return $root.html('<div class="json-empty">vazio</div>');
    const build = (val, path) => {
      if (val === null) return '<span class="jnull">null</span>';
      if (Array.isArray(val) || typeof val === 'object') {
        const entries = Array.isArray(val) ? val.map((v, i) => [i, v]) : Object.entries(val);
        if (!entries.length) return `<span class="jnull">${Array.isArray(val) ? '[]' : '{}'}</span>`;
        return `<span class="jt">▾</span><span class="jnull">${Array.isArray(val) ? `[${entries.length}]` : '{}'}</span><ul>${entries.map(([k, v]) => {
          const p = pathJoin(path, k);
          return `<li><span class="jk" data-path="${esc(p)}" title="${esc(p)}">${esc(k)}</span>: ${build(v, p)}</li>`;
        }).join('')}</ul>`;
      }
      if (typeof val === 'string') return `<span class="js">"${esc(val.length > 500 ? val.slice(0, 500) + '…' : val)}"</span>`;
      if (typeof val === 'number') return `<span class="jn">${val}</span>`;
      if (typeof val === 'boolean') return `<span class="jb">${val}</span>`;
      return esc(String(val));
    };
    $root.html(`<span class="jk" data-path="${esc(basePath)}">${esc(basePath)}</span> ${build(data, basePath)}`);
    return $root;
  }

  $(document).on('click', '.json-tree .jt', function () {
    const $ul = $(this).siblings('ul');
    $ul.toggle();
    $(this).text($ul.is(':visible') ? '▾' : '▸');
  });
  $('#nodeModal').on('click', '.json-tree .jk', function () {
    const expr = `{{ ${$(this).data('path')} }}`;
    if (lastFocus && document.body.contains(lastFocus) && !lastFocus.disabled) {
      const el = lastFocus;
      const s = el.selectionStart ?? el.value.length, e = el.selectionEnd ?? el.value.length;
      el.value = el.value.slice(0, s) + expr + el.value.slice(e);
      el.focus();
      el.setSelectionRange(s + expr.length, s + expr.length);
    } else {
      copy(expr);
    }
  });

  // ================================================================ teste
  const testModal = new bootstrap.Modal('#testModal');
  const testKey = 'mini-n8n-test-' + wfId;
  function loadTestData() {
    try { return JSON.parse(localStorage.getItem(testKey)) || null; } catch (_) { return null; }
  }
  function parseJsonField(sel, def) {
    const v = $(sel).val().trim();
    if (!v) return def;
    return JSON.parse(v);
  }

  $('#btnTest').on('click', () => {
    const t = loadTestData() || { method: 'POST', body: { numero: '5511999999999', nome: 'Maria', mensagem: 'Olá', tipo: 'texto' } };
    $('#tMethod').val(t.method || 'POST');
    $('#tQuery').val(t.query && Object.keys(t.query).length ? JSON.stringify(t.query) : '');
    $('#tHeaders').val(t.headers ? JSON.stringify(t.headers) : '');
    $('#tBody').val(JSON.stringify(t.body ?? {}, null, 2));
    const hasSchedule = nodes.some((n) => n.type === 'schedule');
    $('#tTriggerRow').toggle(hasSchedule);
    $('#tTrigger').val(hasSchedule && t.trigger === 'schedule' ? 'schedule' : 'webhook').trigger('change');
    $('#tResult').empty();
    testModal.show();
  });

  $('#tTrigger').on('change', function () { $('#tWebhookFields').toggle(this.value !== 'schedule'); });

  $('#tRun').on('click', () => {
    let data;
    try {
      data = {
        trigger: $('#tTrigger').is(':visible') ? $('#tTrigger').val() : 'webhook',
        method: $('#tMethod').val(),
        query: parseJsonField('#tQuery', {}),
        headers: parseJsonField('#tHeaders', undefined),
        body: parseJsonField('#tBody', {}),
      };
    } catch (e) { return toast('JSON inválido: ' + e.message, 'danger'); }
    localStorage.setItem(testKey, JSON.stringify(data));
    $('#tRun').prop('disabled', true);
    runTest(data).done((r) => {
      const resp = r.response ? `<div class="small fw-semibold mt-2">Resposta do webhook (HTTP ${r.response.status})</div>
        <pre class="bg-light border p-2 small mono mb-0" style="max-height:250px;overflow:auto">${esc(JSON.stringify(r.response.body, null, 2))}</pre>` : '';
      $('#tResult').html(`
        <div class="alert ${r.status === 'success' ? 'alert-success' : 'alert-danger'} py-2 mb-0">
          <b>${r.status === 'success' ? 'Sucesso' : 'Erro'}</b> · execução #${r.executionId} · ${r.log.length} nós executados
          ${r.error ? `<div class="small">${esc(r.error)}</div>` : ''}
        </div>${resp}
        <div class="small text-muted mt-2">Dê duplo clique nos nós para ver entrada/saída de cada um.</div>`);
    }).always(() => $('#tRun').prop('disabled', false));
  });

  function runTest(data) {
    data = data || { method: 'POST', body: {} };
    return api('POST', `/workflows/${wfId}/run`, { ...data, nodes, edges, variables: wf.variables }).done((r) => {
      applyExec({ id: r.executionId, status: r.status, log: r.log, error: r.error });
      toast(r.status === 'success' ? 'Execução concluída' : 'Execução com erro', r.status === 'success' ? 'success' : 'danger');
      if ($('#execPanel').hasClass('open')) loadExecs();
    });
  }

  // ================================================================ execuções
  function applyExec(ex) {
    currentExec = ex;
    execByNode = {};
    if (ex) (ex.log || []).forEach((l) => { execByNode[l.nodeId] = l; });
    lastExecId = ex ? ex.id : null;
    nodes.forEach(renderNode);
    renderEdges();
    $('#execList .exec-item').removeClass('active');
    if (ex) $(`#execList .exec-item[data-id="${ex.id}"]`).addClass('active');
    $('#execHint').html(ex ? `Mostrando execução <b>#${ex.id}</b> (${ex.status === 'success' ? 'sucesso' : esc(ex.status)})` : '');
  }

  function loadExecs() {
    return api('GET', `/workflows/${wfId}/executions?limit=100`).done((rows) => {
      if (!rows.length) {
        $('#execList').html('<div class="p-3 small text-muted">Nenhuma execução ainda.<br><br>Envie uma requisição para a URL do webhook ou clique em <b>Testar</b>.</div>');
        return;
      }
      $('#execList').html(rows.map((r) => {
        const icon = r.status === 'success' ? 'bi-check-circle-fill text-success' : r.status === 'error' ? 'bi-x-circle-fill text-danger' : 'bi-arrow-repeat text-primary';
        return `<div class="exec-item ${currentExec && currentExec.id === r.id ? 'active' : ''}" data-id="${r.id}">
          <div class="d-flex justify-content-between"><span><i class="bi ${icon}"></i> <b>#${r.id}</b> <span class="badge text-bg-light border">${esc(r.mode)}</span></span>
          <span class="text-muted">${r.ms != null ? Math.round(r.ms) + ' ms' : ''}</span></div>
          <div class="text-muted">${fmtDate(r.started_at)}</div>
          ${r.error ? `<div class="text-danger text-truncate" title="${esc(r.error)}">${esc(r.error)}</div>` : ''}
        </div>`;
      }).join(''));
      // modo "ao vivo": abre a mais recente automaticamente
      const newest = rows[0];
      if ($('#execFollow').is(':checked') && newest.status !== 'running' && newest.id !== lastExecId && !$('.modal.show').length) {
        openExec(newest.id);
      }
    });
  }

  function openExec(id) {
    api('GET', '/executions/' + id).done((ex) => applyExec(ex));
  }

  let execTimer = null;
  $('#btnExecs').on('click', () => {
    const $p = $('#execPanel').toggleClass('open');
    clearInterval(execTimer);
    if ($p.hasClass('open')) {
      loadExecs();
      execTimer = setInterval(loadExecs, 3000);
    }
    setTimeout(renderEdges, 50);
  });
  $('#execList').on('click', '.exec-item', function () { openExec($(this).data('id')); });
  $('#execClear').on('click', () => applyExec(null));
  $('#execDeleteAll').on('click', () => {
    if (!App.confirm('Apagar todas as execuções deste fluxo?')) return;
    api('DELETE', `/workflows/${wfId}/executions`).done(() => { applyExec(null); loadExecs(); });
  });

  // ================================================================ configurações / variáveis do fluxo
  const settingsModal = new bootstrap.Modal('#settingsModal');
  const varRow = (k, v) => `<div class="row g-1 field-row s-var">
      <div class="col-4"><input class="form-control form-control-sm mono s-k" placeholder="nome" value="${esc(k)}"></div>
      <div class="col-7"><input class="form-control form-control-sm mono s-v" placeholder="valor" value="${esc(typeof v === 'object' ? JSON.stringify(v) : v)}"></div>
      <div class="col-1 d-grid"><button class="btn btn-sm btn-outline-danger s-del"><i class="bi bi-x"></i></button></div></div>`;

  $('#btnSettings').on('click', () => {
    api('GET', '/config').done((c) => $('#sBase').text(c.webhookBase + '/'));
    $('#sToken').val(wf.webhook_token);
    $('#sVars').html(Object.entries(wf.variables || {}).map(([k, v]) => varRow(k, v)).join(''));
    settingsModal.show();
  });
  $('#sVarAdd').on('click', () => $('#sVars').append(varRow('', '')));
  $('#sVars').on('click', '.s-del', function () { $(this).closest('.s-var').remove(); });
  $('#sRegen').on('click', () => {
    if (!App.confirm('Gerar um novo token? A URL antiga deixará de funcionar.')) return;
    api('POST', `/workflows/${wfId}/regenerate-token`).done((data) => {
      wf.webhook_token = data.webhook_token; wf.webhook_url = data.webhook_url;
      $('#sToken').val(data.webhook_token); $('#wfUrl').val(data.webhook_url);
      renderAll();
    });
  });
  $('#sSave').on('click', () => {
    const vars = {};
    $('#sVars .s-var').each(function () {
      const k = $(this).find('.s-k').val().trim();
      if (!k) return;
      const raw = $(this).find('.s-v').val();
      try { const j = JSON.parse(raw); vars[k] = typeof j === 'object' && j !== null ? j : raw; } catch (_) { vars[k] = raw; }
    });
    wf.variables = vars;
    api('PUT', '/workflows/' + wfId, { ...payload(), webhook_token: $('#sToken').val().trim() }).done((data) => {
      wf = data;
      $('#wfUrl').val(wf.webhook_url);
      renderAll();
      setDirty(false);
      settingsModal.hide();
      toast('Configurações salvas');
    });
  });

  load();
});
