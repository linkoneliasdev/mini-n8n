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
  // modo debug
  let debugOn = false;
  let dbgOrder = {};                // nodeId -> [números dos passos]
  let dbgCurrentNode = null;        // nó do passo selecionado
  let dbgSteps = [];                // passos da execução mostrada no painel
  let dbgSel = -1;                  // passo selecionado
  let dbgPicked = false;            // o usuário escolheu um passo (não pular sozinho para o último)
  let dbgList = [];                 // últimas execuções (mais nova primeiro)
  let dbgTimer = null;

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
      $('#wfDebug').prop('checked', !!wf.debug);
      $('#wfUrl').val(wf.webhook_url);
      document.title = wf.name + ' · mini-n8n';
      renderAll();
      fitView();
      setDirty(false);
      setDebug(!!wf.debug);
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
    let status = '', stClass = '';
    if (ex && ex.running) { status = '<span class="nstatus text-primary" title="executando"><i class="bi bi-arrow-repeat spin"></i></span>'; stClass = 'st-running'; }
    else if (ex && ex.skipped) status = `<span class="nstatus text-secondary" title="pulado (${esc(ex.skipped)})"><i class="bi bi-skip-forward-circle-fill"></i></span>`;
    else if (ex) {
      stClass = ex.error ? 'st-error' : 'st-success';
      status = ex.error
        ? `<span class="nstatus text-danger" title="${esc(ex.error)}"><i class="bi bi-x-circle-fill"></i></span>`
        : `<span class="nstatus text-success" title="${ex.ms} ms"><i class="bi bi-check-circle-fill"></i></span>`;
    }
    // modo debug: ordem de execução e nós que não rodaram
    let badge = '', dbgClass = '';
    if (debugOn && currentExec) {
      const order = dbgOrder[n.id];
      if (order) badge = `<span class="dbg-badge" title="Passo(s) ${order.join(', ')}">${order[0]}${order.length > 1 ? ` ×${order.length}` : ''}</span>`;
      else dbgClass = 'dbg-skip';
      if (dbgCurrentNode === n.id) dbgClass += ' dbg-current';
    }
    let subtitle = '';
    try { subtitle = d.subtitle ? d.subtitle(n.params || {}) : d.label; } catch (_) { /* ignora */ }
    return `
      <div class="flow-node ${n.disabled ? 'disabled' : ''} ${stClass} ${dbgClass}" data-id="${n.id}" style="left:${n.x}px;top:${n.y}px">
        <div class="ntools">
          <button class="btn btn-light border nt-edit" title="Configurar"><i class="bi bi-pencil"></i></button>
          ${d.unique ? '' : '<button class="btn btn-light border nt-dup" title="Duplicar"><i class="bi bi-copy"></i></button>'}
          ${d.noDelete ? '' : '<button class="btn btn-light border nt-del text-danger" title="Excluir"><i class="bi bi-trash"></i></button>'}
        </div>
        ${status}${badge}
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
      if (debugOn) dbgSelectNode(n.id);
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
      applyExec({ id: r.executionId, status: r.status, mode: 'manual', log: r.log, error: r.error, response: r.response });
      if (debugOn) openExec(r.executionId);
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
    dbgPrepare(ex);
    nodes.forEach(renderNode);
    renderEdges();
    $('#execList .exec-item').removeClass('active');
    if (ex) $(`#execList .exec-item[data-id="${ex.id}"]`).addClass('active');
    $('#execHint').html(ex ? `Mostrando execução <b>#${ex.id}</b> (${STATUS_LABEL[ex.status] || esc(ex.status)})` : '');
    renderDebug();
  }
  const STATUS_LABEL = { success: 'sucesso', error: 'erro', running: 'executando', ignored: 'ignorada' };

  function loadExecs() {
    return api('GET', `/workflows/${wfId}/executions?limit=100`).done((rows) => {
      if (!rows.length) {
        $('#execList').html('<div class="p-3 small text-muted">Nenhuma execução ainda.<br><br>Envie uma requisição para a URL do webhook ou clique em <b>Testar</b>.</div>');
        return;
      }
      $('#execList').html(rows.map((r) => {
        const icon = EXEC_ICON[r.status] || EXEC_ICON.running;
        return `<div class="exec-item ${currentExec && currentExec.id === r.id ? 'active' : ''}" data-id="${r.id}">
          <div class="d-flex justify-content-between"><span><i class="bi ${icon}"></i> <b>#${r.id}</b> <span class="badge text-bg-light border">${esc(r.mode)}</span>${r.debug ? ' <i class="bi bi-bug text-danger" title="gravada em modo debug"></i>' : ''}</span>
          <span class="text-muted">${r.ms != null ? Math.round(r.ms) + ' ms' : ''}</span></div>
          <div class="text-muted">${fmtDate(r.started_at)}</div>
          ${r.error ? `<div class="text-danger text-truncate" title="${esc(r.error)}">${esc(r.error)}</div>` : ''}
        </div>`;
      }).join(''));
      // modo "ao vivo": abre a mais recente automaticamente
      const newest = rows[0];
      if (debugOn) return; // no modo debug quem segue a última é o painel de debug
      if ($('#execFollow').is(':checked') && newest.status !== 'running' && newest.id !== lastExecId && !$('.modal.show').length) {
        openExec(newest.id);
      }
    });
  }

  const EXEC_ICON = {
    success: 'bi-check-circle-fill text-success', error: 'bi-x-circle-fill text-danger',
    ignored: 'bi-slash-circle text-secondary', running: 'bi-arrow-repeat text-primary',
  };

  function openExec(id) {
    return api('GET', '/executions/' + id).done((ex) => applyExec(ex));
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


  // ================================================================ modo debug
  // Liga no switch "Debug" do topo (fica salvo no fluxo). Com ele ligado:
  //  - o servidor grava detalhes extras de cada nó e o log vai sendo gravado durante a execução;
  //  - este painel segue a execução mais recente, ao vivo, passo a passo;
  //  - no canvas cada nó mostra em que passo rodou, e os que não rodaram ficam apagados.
  const typeDef = (t) => defs[t] || { label: t, icon: 'bi-question', color: '#999' };
  const fmtMs = (ms) => (ms == null ? '' : ms >= 1000 ? (ms / 1000).toFixed(ms >= 10000 ? 0 : 1) + ' s' : Math.round(ms) + ' ms');
  const fmtTime = (d) => (d ? new Date(d).toLocaleTimeString('pt-BR') : '');
  const quiet = (url) => $.ajax({ url: '/api' + url, dataType: 'json' }); // polling: sem toast de erro

  function portLabel(entry) {
    const port = portOf(entry.port);
    if (port === 'main') return '';
    const n = nodes.find((x) => x.id === entry.nodeId);
    const o = n && NodeDefs.outputs(n.type, n.params).find((x) => x.port === port);
    return o ? o.label : port;
  }
  const hasNext = (entry) => edges.some((e) => e.from === entry.nodeId && portOf(e.fromPort) === portOf(entry.port));

  /** Monta os passos e a ordem por nó a partir da execução. */
  function dbgPrepare(ex) {
    dbgOrder = {};
    const prevId = dbgSteps.execId;
    dbgSteps = [];
    if (!ex) { dbgSel = -1; dbgCurrentNode = null; return; }
    dbgSteps.execId = ex.id;
    const log = ex.log || [];
    if (!log.length) dbgSteps.push({ kind: 'request' });
    log.forEach((entry, i) => {
      dbgSteps.push({ kind: 'node', entry, num: i + 1 });
      if (!entry.skipped) (dbgOrder[entry.nodeId] = dbgOrder[entry.nodeId] || []).push(i + 1);
    });
    if (ex.reply || ex.response) dbgSteps.push({ kind: 'reply' });
    dbgSteps.push({ kind: 'end' });

    const nodeSteps = dbgSteps.map((st, i) => (st.kind === 'node' ? i : -1)).filter((i) => i >= 0);
    if (prevId !== ex.id) {
      dbgPicked = false;
      const errIdx = dbgSteps.findIndex((st) => st.kind === 'node' && st.entry.error);
      dbgSel = ex.status === 'running' ? (nodeSteps.length ? nodeSteps[nodeSteps.length - 1] : 0) : errIdx >= 0 ? errIdx : 0;
    } else if (!dbgPicked && ex.status === 'running') {
      dbgSel = nodeSteps.length ? nodeSteps[nodeSteps.length - 1] : 0;
    } else if (!dbgPicked && prevId === ex.id && ex.status !== 'running' && dbgSel >= 0) {
      // acabou de terminar: se estava acompanhando o último nó, mostra o erro (se houver)
      const errIdx = dbgSteps.findIndex((st) => st.kind === 'node' && st.entry.error);
      if (errIdx >= 0) dbgSel = errIdx;
    }
    dbgSel = Math.min(Math.max(dbgSel, 0), dbgSteps.length - 1);
    const cur = dbgSteps[dbgSel];
    dbgCurrentNode = cur && cur.kind === 'node' ? cur.entry.nodeId : null;
  }

  function setDebug(on) {
    debugOn = on;
    $('body').toggleClass('debug-on', on);
    clearInterval(dbgTimer);
    if (on) {
      dbgPoll(true);
      dbgTimer = setInterval(dbgPoll, 1500);
    }
    nodes.forEach(renderNode);
    renderDebug();
    setTimeout(renderEdges, 30);
  }

  $('#wfDebug').on('change', function () {
    const on = this.checked;
    api('PATCH', `/workflows/${wfId}/debug`, { debug: on })
      .done(() => {
        wf.debug = on;
        setDebug(on);
        toast(on ? 'Modo debug ligado: as próximas execuções serão gravadas passo a passo' : 'Modo debug desligado', on ? 'danger' : 'secondary');
      })
      .fail(() => { this.checked = !on; });
  });

  /** Busca as execuções mais recentes; segue a última e atualiza a que está rodando. */
  function dbgPoll(first) {
    if (!debugOn || drag) return;
    quiet(`/workflows/${wfId}/executions?limit=50`).done((rows) => {
      dbgList = rows;
      const shown = currentExec && rows.find((r) => r.id === currentExec.id);
      const newest = rows[0];
      if (newest && $('#dbgFollow').is(':checked') && (!currentExec || newest.id > currentExec.id)) return dbgOpen(newest.id);
      if (first && !currentExec && newest) return dbgOpen(newest.id);
      if (currentExec && (currentExec.status === 'running' || (shown && shown.status !== currentExec.status))) return dbgOpen(currentExec.id);
      renderDebugHead();
    });
  }
  function dbgOpen(id) {
    return quiet('/executions/' + id).done((ex) => { if (debugOn && !drag) applyExec(ex); });
  }

  function renderDebug() {
    if (!debugOn) return;
    renderDebugHead();
    renderDebugSteps();
    renderDebugDetail();
  }

  function renderDebugHead() {
    const ex = currentExec;
    const idx = ex ? dbgList.findIndex((r) => r.id === ex.id) : -1;
    $('#dbgOlder').prop('disabled', !ex || (idx >= 0 && idx === dbgList.length - 1) || !dbgList.length);
    $('#dbgNewer').prop('disabled', !ex || idx <= 0);
    $('#dbgReplay, #dbgCopy').prop('disabled', !ex || !ex.input);
    let warn = '';
    if (!$('#wfActive').is(':checked')) warn = ' <span class="badge text-bg-warning" title="Requisições reais chegam mas não executam (ficam como ignoradas). O botão Testar/Repetir funciona.">fluxo inativo</span>';
    if (dirty) warn += ' <span class="badge text-bg-light border text-dark" title="Requisições reais usam a versão salva; Testar/Repetir usam a da tela">mudanças não salvas</span>';
    if (!ex) return $('#dbgSummary').html(`<span class="text-muted">aguardando uma execução…</span>${warn}`);
    const inp = ex.input || {};
    const what = ex.mode === 'schedule' ? 'agendamento' : ex.mode === 'manual' ? 'teste' : ex.mode === 'subflow' ? 'subfluxo' : `${esc(inp.method || '')} ${inp.path ? '/' + esc(inp.path) : ''}`;
    const st = ex.status === 'running' ? '<span class="text-primary"><i class="bi bi-arrow-repeat spin"></i> executando</span>'
      : ex.status === 'success' ? '<span class="text-success"><i class="bi bi-check-circle-fill"></i> sucesso</span>'
      : ex.status === 'ignored' ? '<span class="text-secondary"><i class="bi bi-slash-circle"></i> ignorada</span>'
      : '<span class="text-danger"><i class="bi bi-x-circle-fill"></i> erro</span>';
    const dur = ex.finished_at && ex.started_at ? ' · ' + fmtMs(new Date(ex.finished_at) - new Date(ex.started_at)) : '';
    const pos = idx >= 0 ? ` <span class="text-muted">(${idx === 0 ? 'a mais recente' : `${idx + 1}ª mais recente`})</span>` : '';
    $('#dbgSummary').html(`<b>#${ex.id}</b>${pos} · ${what} · ${fmtTime(ex.started_at)} · ${st}${dur}${warn}`);
  }

  function stepHtml(st, i) {
    const ex = currentExec;
    const active = i === dbgSel ? ' active' : '';
    if (st.kind === 'request') {
      return `<div class="dbg-step${active}" data-i="${i}"><span class="num"></span><span class="sico" style="background:#6c757d"><i class="bi bi-box-arrow-in-down"></i></span>
        <div class="sbody"><div class="sname">Requisição recebida</div><div class="smeta">${esc((ex.input || {}).method || '')} ${fmtTime(ex.started_at)}</div></div></div>`;
    }
    if (st.kind === 'node') {
      const e = st.entry, d = typeDef(e.type);
      const pl = portLabel(e);
      let stIcon = '<i class="bi bi-check-circle-fill text-success"></i>', cls = '';
      if (e.running) stIcon = '<i class="bi bi-arrow-repeat spin text-primary"></i>';
      else if (e.skipped) { stIcon = '<i class="bi bi-skip-forward-circle text-secondary"></i>'; cls = ' skip'; }
      else if (e.error) { stIcon = '<i class="bi bi-x-circle-fill text-danger"></i>'; cls = ' err'; }
      const meta = [
        e.skipped ? `pulado (${esc(e.skipped)})` : e.running ? 'executando…' : fmtMs(e.ms),
        e.loop ? `item ${e.loop.index + 1}/${e.loop.total}` : '',
        pl ? `→ ${esc(pl)}` : '',
        e.info ? esc(e.info) : '',
      ].filter(Boolean).join(' · ');
      const end = !e.running && !e.error && !hasNext(e) && e.type !== 'loop' ? '<div class="pathend"><i class="bi bi-stop-circle"></i> fim deste caminho</div>' : '';
      return `<div class="dbg-step${active}${cls}${e.loop ? ' inloop' : ''}" data-i="${i}"><span class="num">${st.num}</span>
        <span class="sico" style="background:${d.color}"><i class="bi ${d.icon}"></i></span>
        <div class="sbody"><div class="sname">${esc(e.name)}</div><div class="smeta">${meta}</div>
          ${e.error ? `<div class="text-danger small text-truncate" title="${esc(e.error)}">${esc(e.error)}</div>` : ''}${end}</div>
        <span class="sst">${stIcon}</span></div>`;
    }
    if (st.kind === 'reply') {
      const r = ex.reply || ex.response;
      const ok = (r.status || 200) < 400;
      return `<div class="dbg-step${active}" data-i="${i}"><span class="num"></span><span class="sico" style="background:${ok ? '#198754' : '#dc3545'}"><i class="bi bi-reply-fill"></i></span>
        <div class="sbody"><div class="sname">Resposta enviada · HTTP ${r.status || 200}</div>
        <div class="smeta">${ex.reply ? `${esc(ex.reply.motivo || '')}${ex.reply.ms != null ? ' · em ' + fmtMs(ex.reply.ms) : ''}` : 'nó Responder'}</div></div></div>`;
    }
    // end
    const map = {
      running: ['bi-hourglass-split', '#0d6efd', 'Executando…'],
      success: ['bi-flag-fill', '#198754', 'Terminou com sucesso'],
      error: ['bi-flag-fill', '#dc3545', 'Terminou com erro'],
      ignored: ['bi-slash-circle', '#6c757d', 'Não executou'],
    };
    const [ic, color, label] = map[ex.status] || map.error;
    const dur = ex.finished_at ? fmtMs(new Date(ex.finished_at) - new Date(ex.started_at)) : '';
    return `<div class="dbg-step${active}" data-i="${i}"><span class="num"></span><span class="sico" style="background:${color}"><i class="bi ${ic}"></i></span>
      <div class="sbody"><div class="sname">${label}</div><div class="smeta">${dur ? 'total ' + dur : ''}</div>
      ${ex.error ? `<div class="text-danger small text-truncate" title="${esc(ex.error)}">${esc(ex.error)}</div>` : ''}</div></div>`;
  }

  function renderDebugSteps() {
    const $s = $('#dbgSteps');
    if (!currentExec) {
      $s.html('<div class="dbg-empty small">Nenhuma execução para mostrar.</div>');
      return;
    }
    const keepScroll = $s.scrollTop();
    $s.html(dbgSteps.map(stepHtml).join(''));
    $s.scrollTop(keepScroll);
    const el = $s.find('.dbg-step.active')[0];
    if (el) {
      const top = el.offsetTop, h = el.offsetHeight, st = $s.scrollTop(), sh = $s.innerHeight();
      if (top < st || top + h > st + sh) $s.scrollTop(top - sh / 2);
    }
  }

  // ---------------------------------------------------------------- detalhe do passo
  const box = (title, $content, icon) => {
    const $b = $(`<div class="dbg-box"><div class="bh">${icon ? `<i class="bi ${icon}"></i>` : ''}${title}</div><div class="bb"></div></div>`);
    $b.find('.bb').append($content);
    return $b;
  };
  const val = (v) => (v === undefined ? '<span class="jnull">undefined</span>' : v === null ? '<span class="jnull">null</span>'
    : `<code class="text-dark">${esc(typeof v === 'object' ? JSON.stringify(v) : JSON.stringify(v))}</code>`);
  const ok = (b) => (b ? '<i class="bi bi-check-circle-fill text-success"></i>' : '<i class="bi bi-x-circle-fill text-danger"></i>');

  /** Detalhes que o nó gravou no modo debug: alguns tipos têm visual próprio. */
  function debugBox(e) {
    const dbg = e.debug;
    if (!dbg) return null;
    if (e.type === 'if' && dbg.condicoes) {
      const rows = dbg.condicoes.map((c) => `<tr><td>${val(c.left)}</td><td class="text-muted">${esc(c.op)}</td><td>${val(c.right)}</td><td>${ok(c.result)}</td></tr>`).join('');
      return box('Condições avaliadas', $(`<div>
        <table class="table table-sm dbg-table"><thead><tr><th>valor</th><th>operador</th><th>comparado com</th><th></th></tr></thead><tbody>${rows || '<tr><td colspan="4" class="text-muted">nenhuma condição</td></tr>'}</tbody></table>
        <div>Combinação: <b>${esc(dbg.combinar)}</b> → resultado ${ok(dbg.resultado)} <b>${dbg.resultado ? 'verdadeiro' : 'falso'}</b></div></div>`), 'bi-signpost-split');
    }
    if (e.type === 'switch' && dbg.casos) {
      const rows = dbg.casos.map((c) => `<tr><td>caso ${c.caso}</td><td class="text-muted">${esc(c.op)}</td><td>${val(c.valor)}</td><td>${ok(c.result)}</td></tr>`).join('');
      return box('Casos testados', $(`<div><div class="mb-1">Valor: ${val(dbg.valor)}</div>
        <table class="table table-sm dbg-table"><tbody>${rows}</tbody></table><div>Escolhido: <b>${esc(dbg.escolhido)}</b></div></div>`), 'bi-diagram-3');
    }
    if (e.type === 'http' && dbg.request) {
      const r = dbg.request;
      const $c = $('<div></div>');
      $c.append(`<div class="mb-1 mono"><b>${esc(r.method)}</b> <span class="text-break">${esc(r.url)}</span></div>
        <div class="small text-muted mb-1">tentativas: ${r.attempts || 1} · tempo limite ${fmtMs(r.timeoutMs)}</div>`);
      $c.append(jsonTree(r.headers, 'headers'));
      if (r.body !== undefined) $c.append(jsonTree(r.body, 'body'));
      return box('Requisição enviada', $c, 'bi-send');
    }
    if (e.type === 'respond' && dbg.resposta) {
      const $c = $(`<div class="mb-1">HTTP <b>${dbg.resposta.status}</b> ${dbg.enviada ? '' : '<span class="badge text-bg-warning">não enviada: já havia uma resposta</span>'}</div>`);
      $c.append(jsonTree(dbg.resposta.body, 'body'));
      if (dbg.resposta.headers && Object.keys(dbg.resposta.headers).length) $c.append(jsonTree(dbg.resposta.headers, 'headers'));
      return box('Resposta montada', $('<div></div>').append($c), 'bi-reply');
    }
    return box('Detalhes', jsonTree(dbg, 'debug'), 'bi-bug');
  }

  function renderDebugDetail() {
    const $d = $('#dbgDetail').empty();
    const ex = currentExec;
    if (!ex) {
      $d.html(`<div class="dbg-empty">
        <div class="fw-semibold mb-2"><i class="bi bi-broadcast"></i> Aguardando uma execução…</div>
        Envie uma requisição para a URL do webhook ou clique em <b>Testar</b>. Ela aparece aqui sozinha, nó por nó.
        <div class="mt-2 mono small p-2 bg-light border rounded text-break">curl -X POST ${esc(wf ? wf.webhook_url : '')} -H 'Content-Type: application/json' -d '{"teste": true}'</div></div>`);
      return;
    }
    const st = dbgSteps[dbgSel];
    if (!st) return;

    if (st.kind === 'node') {
      const e = st.entry, d = typeDef(e.type);
      const pl = portLabel(e);
      $d.append(`<div class="d-flex align-items-center gap-2 mb-2 flex-wrap">
        <span class="sico rounded text-white px-1" style="background:${d.color}"><i class="bi ${d.icon}"></i></span>
        <b>${st.num}. ${esc(e.name)}</b> <span class="text-muted">${esc(d.label)}</span>
        <span class="text-muted">· início ${fmtTime(e.startedAt)}${e.ms != null ? ' · ' + fmtMs(e.ms) : ''}${e.loop ? ` · item ${e.loop.index + 1} de ${e.loop.total}` : ''}</span>
        ${pl ? `<span class="badge text-bg-primary">saída: ${esc(pl)}</span>` : ''}
        <span class="ms-auto d-flex gap-1">
          <button class="btn btn-sm btn-light border dbg-prev" title="Passo anterior (↑)"><i class="bi bi-arrow-up"></i></button>
          <button class="btn btn-sm btn-light border dbg-next" title="Próximo passo (↓)"><i class="bi bi-arrow-down"></i></button>
          <button class="btn btn-sm btn-outline-primary dbg-open" data-id="${esc(e.nodeId)}"><i class="bi bi-pencil"></i> Abrir nó</button>
        </span></div>`);
      if (e.running) $d.append('<div class="alert alert-primary py-1 px-2 small mb-2"><i class="bi bi-arrow-repeat spin"></i> Este nó ainda está executando…</div>');
      if (e.skipped) $d.append(`<div class="alert alert-secondary py-1 px-2 small mb-2">Nó ${esc(e.skipped)}: a entrada passou direto para o próximo.</div>`);
      if (e.error) $d.append(`<div class="alert alert-danger py-1 px-2 small mb-2"><b>Erro:</b> ${esc(e.error)}</div>`);
      if (e.info) $d.append(`<div class="alert alert-info py-1 px-2 small mb-2">${esc(e.info)}</div>`);
      if (!e.running && !e.error && !e.skipped && !hasNext(e) && e.type !== 'loop') {
        $d.append(`<div class="alert alert-light border py-1 px-2 small mb-2"><i class="bi bi-stop-circle"></i> Nenhum nó ligado na saída ${pl ? `"<b>${esc(pl)}</b>"` : ''} deste nó: este caminho termina aqui.</div>`);
      }
      const $g = $('<div class="dbg-grid"></div>').appendTo($d);
      if (e.input !== undefined) $g.append(box('Entrada', jsonTree(e.input, '$json'), 'bi-box-arrow-in-right'));
      const db = debugBox(e);
      if (db) $g.append(db);
      if (e.output !== undefined) $g.append(box(e.error ? 'Saída (do erro)' : 'Saída', jsonTree(e.output, `$node["${e.name}"].json`), 'bi-box-arrow-right'));
      if (e.logs) $g.append(box('console.log', $('<pre class="small mb-0"></pre>').text(e.logs.join('\n')), 'bi-terminal'));
      if (e.vars) $g.append(box('$vars depois deste nó', jsonTree(e.vars, '$vars'), 'bi-sliders'));
      if (!ex.debug && !e.debug) $d.append('<div class="small text-muted mt-2">Esta execução foi gravada sem o modo debug: detalhes extras (requisição enviada, condições, variáveis) não estão disponíveis.</div>');
      return;
    }

    if (st.kind === 'request') {
      if (ex.status === 'ignored') $d.append(`<div class="alert alert-secondary py-2 small mb-2"><b>Não executou:</b> ${esc(ex.error || '')}</div>`);
      $d.append(box('Requisição recebida', jsonTree(ex.input, '$webhook'), 'bi-box-arrow-in-down'));
      if (ex.reply) $d.append($('<div class="mt-2"></div>').append(replyBox(ex)));
      return;
    }

    if (st.kind === 'reply') {
      $d.append(replyBox(ex));
      return;
    }

    // fim
    const dur = ex.finished_at ? fmtMs(new Date(ex.finished_at) - new Date(ex.started_at)) : '';
    const log = (ex.log || []).filter((l) => !l.skipped);
    const ran = new Set(log.map((l) => l.nodeId));
    const notRun = nodes.filter((n) => !ran.has(n.id) && !(ex.log || []).some((l) => l.nodeId === n.id));
    const cls = { success: 'alert-success', error: 'alert-danger', running: 'alert-primary', ignored: 'alert-secondary' }[ex.status] || 'alert-danger';
    const title = { success: 'Terminou com sucesso', error: 'Terminou com erro', running: 'Ainda executando…', ignored: 'Não executou' }[ex.status] || ex.status;
    $d.append(`<div class="alert ${cls} py-2 small mb-2"><b>${title}</b>${dur ? ` em ${dur}` : ''} · ${log.length} passo(s)
      ${ex.error ? `<div class="mt-1">${esc(ex.error)}</div>` : ''}</div>`);
    const $g = $('<div class="dbg-grid"></div>').appendTo($d);
    $g.append(box('Resumo', $(`<table class="table table-sm dbg-table"><tbody>
      <tr><th>execução</th><td>#${ex.id} (${esc(ex.mode || '')})</td></tr>
      <tr><th>início</th><td>${fmtDate(ex.started_at)}</td></tr>
      <tr><th>fim</th><td>${ex.finished_at ? fmtDate(ex.finished_at) : '-'}</td></tr>
      <tr><th>resposta</th><td>${ex.reply || ex.response ? `HTTP ${(ex.reply || ex.response).status || 200}${ex.reply && ex.reply.motivo ? ' · ' + esc(ex.reply.motivo) : ''}` : '<span class="text-muted">nenhuma</span>'}</td></tr>
      <tr><th>não executaram</th><td>${notRun.length ? notRun.map((n) => `<a href="#" class="dbg-goto" data-id="${esc(n.id)}">${esc(n.name)}</a>`).join(', ') : '<span class="text-muted">todos os nós rodaram</span>'}</td></tr>
      </tbody></table>`), 'bi-flag'));
    if (ex.input) $g.append(box('Entrada do gatilho', jsonTree(ex.input, '$webhook'), 'bi-box-arrow-in-down'));
    if (ex.reply || ex.response) $g.append(replyBox(ex));
  }

  function replyBox(ex) {
    const r = ex.reply || ex.response;
    const $c = $('<div></div>');
    $c.append(`<div class="mb-1">HTTP <b>${r.status || 200}</b>${ex.reply && ex.reply.ms != null ? ` · respondido em ${fmtMs(ex.reply.ms)}` : ''}</div>`);
    if (ex.reply && ex.reply.motivo) $c.append(`<div class="small text-muted mb-1">${esc(ex.reply.motivo)}</div>`);
    $c.append(jsonTree(r.body, 'body'));
    if (r.headers && Object.keys(r.headers).length) $c.append(jsonTree(r.headers, 'headers'));
    return box('Resposta enviada ao chamador', $c, 'bi-reply-fill');
  }

  // ---------------------------------------------------------------- navegação
  function dbgSelect(i, center) {
    if (i < 0 || i >= dbgSteps.length) return;
    dbgSel = i;
    dbgPicked = true;
    const st = dbgSteps[i];
    dbgCurrentNode = st.kind === 'node' ? st.entry.nodeId : null;
    $stage.find('.flow-node').removeClass('dbg-current');
    if (dbgCurrentNode) {
      $stage.find(`.flow-node[data-id="${dbgCurrentNode}"]`).addClass('dbg-current');
      if (center) ensureVisible(dbgCurrentNode);
    }
    renderDebugSteps();
    renderDebugDetail();
  }

  /** Clique num nó do canvas: vai para o (próximo) passo desse nó. */
  function dbgSelectNode(nodeId) {
    const idxs = dbgSteps.map((st, i) => (st.kind === 'node' && st.entry.nodeId === nodeId ? i : -1)).filter((i) => i >= 0);
    if (!idxs.length) return;
    const next = idxs.find((i) => i > dbgSel);
    dbgSelect(dbgSteps[dbgSel] && dbgSteps[dbgSel].kind === 'node' && dbgSteps[dbgSel].entry.nodeId === nodeId && next !== undefined ? next : idxs[0], false);
  }

  function ensureVisible(nodeId) {
    const n = nodes.find((x) => x.id === nodeId);
    if (!n) return;
    const c = $canvas[0].getBoundingClientRect();
    const sx = n.x * view.zoom + view.x, sy = n.y * view.zoom + view.y;
    const w = 210 * view.zoom, h = 90 * view.zoom, m = 40;
    if (sx >= m && sy >= m && sx + w <= c.width - m && sy + h <= c.height - m) return;
    view.x = c.width / 2 - (n.x + 105) * view.zoom;
    view.y = c.height / 2 - (n.y + 45) * view.zoom;
    applyView();
  }

  $('#dbgSteps').on('click', '.dbg-step', function () { dbgSelect(Number($(this).data('i')), true); $('#dbgSteps').trigger('focus'); });
  $('#debugPanel').on('keydown', (e) => {
    if ($(e.target).is('input, textarea, select')) return;
    if (e.key === 'ArrowDown' || e.key === 'j') { e.preventDefault(); dbgSelect(dbgSel + 1, true); }
    if (e.key === 'ArrowUp' || e.key === 'k') { e.preventDefault(); dbgSelect(dbgSel - 1, true); }
  });
  $('#dbgDetail').on('click', '.dbg-prev', () => dbgSelect(dbgSel - 1, true));
  $('#dbgDetail').on('click', '.dbg-next', () => dbgSelect(dbgSel + 1, true));
  $('#dbgDetail').on('click', '.dbg-open', function () { openNode($(this).data('id')); });
  $('#dbgDetail').on('click', '.dbg-goto', function (e) {
    e.preventDefault();
    const id = $(this).data('id');
    select('node', id);
    ensureVisible(id);
  });
  // clicar numa chave do JSON copia a expressão
  $('#debugPanel').on('click', '.json-tree .jk', function () { copy(`{{ ${$(this).data('path')} }}`); });

  function dbgMove(delta) {
    if (!currentExec) return;
    const idx = dbgList.findIndex((r) => r.id === currentExec.id);
    const target = dbgList[idx + delta];
    if (!target) return;
    $('#dbgFollow').prop('checked', false); // navegando no histórico: para de pular para a última
    dbgOpen(target.id);
  }
  $('#dbgOlder').on('click', () => dbgMove(1));
  $('#dbgNewer').on('click', () => dbgMove(-1));
  $('#dbgFollow').on('change', function () { if (this.checked) dbgPoll(); });

  // Repetir: roda o fluxo da tela com a mesma entrada da execução mostrada
  $('#dbgReplay').on('click', () => {
    const ex = currentExec;
    if (!ex || !ex.input) return;
    const inp = ex.input;
    const data = ex.mode === 'schedule' || inp.mode === 'schedule'
      ? { trigger: 'schedule' }
      : { method: inp.method && inp.method !== 'SUBFLOW' ? inp.method : 'POST', path: inp.path || '', query: inp.query || {}, headers: inp.headers, body: inp.body ?? {} };
    $('#dbgFollow').prop('checked', true);
    $('#dbgReplay').prop('disabled', true);
    runTest(data).always(() => $('#dbgReplay').prop('disabled', false));
  });
  $('#dbgCopy').on('click', () => { if (currentExec) copy(JSON.stringify(currentExec, null, 2)); });

  // minimizar e redimensionar
  const dbgHeightKey = 'mini-n8n-debug-height';
  const savedH = parseInt(localStorage.getItem(dbgHeightKey), 10);
  if (savedH) $('#debugPanel').css('height', savedH);
  $('#dbgMin').on('click', () => {
    const min = $('#debugPanel').toggleClass('minimized').hasClass('minimized');
    $('#dbgMin i').attr('class', min ? 'bi bi-chevron-up' : 'bi bi-chevron-down');
    setTimeout(renderEdges, 30);
  });
  $('#debugPanel .dbg-resize').on('mousedown', (e) => {
    e.preventDefault();
    const startY = e.clientY, startH = $('#debugPanel').height();
    const max = () => $('.canvas-col').height() - 140;
    const move = (ev) => $('#debugPanel').css('height', Math.max(140, Math.min(max(), startH + (startY - ev.clientY))));
    $(document).on('mousemove.dbg', move).one('mouseup', () => {
      $(document).off('mousemove.dbg');
      localStorage.setItem(dbgHeightKey, Math.round($('#debugPanel').height()));
      renderEdges();
    });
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
