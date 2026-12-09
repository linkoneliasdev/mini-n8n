$(function () {
  const { api, esc, toast, copy, fmtDate, download } = App;
  let flows = [];

  api('GET', '/config').done((c) => $('#baseUrl').text(c.publicUrl));

  // ------------------------------------------------ fluxos
  function loadFlows() {
    api('GET', '/workflows').done((rows) => { flows = rows; renderFlows(); });
  }

  function renderFlows() {
    const q = ($('#search').val() || '').toLowerCase();
    const list = flows.filter((f) => f.name.toLowerCase().includes(q));
    if (!list.length) {
      $('#flowRows').html('<tr><td colspan="6" class="text-center text-muted py-4">Nenhum fluxo. Clique em <b>Novo fluxo</b> para começar.</td></tr>');
      return;
    }
    $('#flowRows').html(list.map((f) => `
      <tr data-id="${f.id}">
        <td><a href="/editor/${f.id}" class="fw-semibold text-decoration-none">${esc(f.name)}</a>
            <div class="small text-muted">${f.node_count} nós</div></td>
        <td><div class="input-group input-group-sm webhook-url">
              <input class="form-control mono" readonly value="${esc(f.webhook_url)}">
              <button class="btn btn-outline-secondary act-copy" title="Copiar"><i class="bi bi-clipboard"></i></button>
            </div></td>
        <td class="text-center"><div class="form-check form-switch d-inline-block">
              <input class="form-check-input act-toggle" type="checkbox" ${f.active ? 'checked' : ''}></div></td>
        <td class="text-center"><span class="badge text-bg-light border">${f.exec_count}</span>
            <div class="small text-muted">${f.last_exec ? fmtDate(f.last_exec) : ''}</div></td>
        <td class="small text-muted">${fmtDate(f.updated_at)}</td>
        <td class="text-end text-nowrap">
          <a class="btn btn-sm btn-primary" href="/editor/${f.id}" title="Editar"><i class="bi bi-pencil"></i></a>
          <button class="btn btn-sm btn-outline-secondary act-dup" title="Duplicar"><i class="bi bi-copy"></i></button>
          <button class="btn btn-sm btn-outline-secondary act-export" title="Exportar"><i class="bi bi-download"></i></button>
          <button class="btn btn-sm btn-outline-danger act-del" title="Excluir"><i class="bi bi-trash"></i></button>
        </td>
      </tr>`).join(''));
  }

  const rowId = (el) => $(el).closest('tr').data('id');

  $('#search').on('input', renderFlows);
  $('#flowRows')
    .on('click', '.act-copy', function () { copy($(this).prev('input').val()); })
    .on('change', '.act-toggle', function () {
      api('PUT', '/workflows/' + rowId(this), { active: this.checked }).done(() => toast('Status atualizado'));
    })
    .on('click', '.act-dup', function () { api('POST', `/workflows/${rowId(this)}/duplicate`).done(loadFlows); })
    .on('click', '.act-export', function () {
      api('GET', '/workflows/' + rowId(this)).done(App.exportFlow);
    })
    .on('click', '.act-del', function () {
      if (!App.confirm('Excluir este fluxo e todas as execuções?')) return;
      api('DELETE', '/workflows/' + rowId(this)).done(loadFlows);
    });

  $('#btnNew').on('click', () => {
    const name = prompt('Nome do fluxo:', 'Novo fluxo');
    if (!name) return;
    api('POST', '/workflows', { name }).done((wf) => { location.href = '/editor/' + wf.id; });
  });

  // ------------------------------------------------ importar JSON
  const importModal = new bootstrap.Modal('#importModal');
  let importData = null; // JSON já parseado e validado pelo servidor
  let checkTimer = null;

  $('#btnImport').on('click', () => {
    $('#importText, #importName').val('');
    $('#importActive').prop('checked', false);
    $('#importFileName').text('ou cole o JSON exportado abaixo (pode arrastar o arquivo pra caixa)');
    $('#importReport').empty();
    $('#btnDoImport').prop('disabled', true);
    importData = null;
    importModal.show();
    setTimeout(() => $('#importText').trigger('focus'), 300);
  });

  function readFiles(files) {
    if (!files || !files.length) return;
    Promise.all([...files].map((f) => f.text())).then((texts) => {
      let text = texts[0];
      if (texts.length > 1) {
        // vários arquivos: junta tudo numa lista
        try { text = JSON.stringify(texts.map((t) => JSON.parse(t)).flatMap((d) => (Array.isArray(d) ? d : d.flows || [d])), null, 2); }
        catch (e) { return renderReport({ parseError: 'Um dos arquivos não é um JSON válido: ' + e.message }); }
      }
      $('#importFileName').text([...files].map((f) => f.name).join(', '));
      $('#importText').val(text);
      checkImport();
    });
  }

  $('#importFile').on('change', function () { readFiles(this.files); this.value = ''; });
  $('#importText')
    .on('input', () => { clearTimeout(checkTimer); checkTimer = setTimeout(checkImport, 400); })
    .on('dragover', (e) => { e.preventDefault(); })
    .on('drop', (e) => { e.preventDefault(); readFiles(e.originalEvent.dataTransfer.files); });

  function checkImport() {
    importData = null;
    $('#btnDoImport').prop('disabled', true);
    const raw = $('#importText').val().trim();
    if (!raw) return $('#importReport').empty();
    let data;
    try { data = JSON.parse(raw); } catch (e) { return renderReport({ parseError: e.message }); }
    $.ajax({ method: 'POST', url: '/api/workflows/import', contentType: 'application/json', dataType: 'json',
      data: JSON.stringify({ ...(Array.isArray(data) ? { flows: data } : data), dryRun: true }) })
      .done((r) => {
        renderReport(r);
        if (r.ok) { importData = data; $('#btnDoImport').prop('disabled', false); }
        $('#importName').prop('disabled', r.report.length > 1);
      })
      .fail((xhr) => renderReport({ parseError: (xhr.responseJSON && xhr.responseJSON.error) || xhr.statusText }));
  }

  function renderReport(r) {
    if (r.parseError) {
      return $('#importReport').html(`<div class="alert alert-danger small mb-0"><i class="bi bi-x-circle"></i> JSON inválido: ${esc(r.parseError)}</div>`);
    }
    $('#importReport').html(r.report.map((f) => {
      const cls = f.errors.length ? 'danger' : f.warnings.length ? 'warning' : 'success';
      const icon = f.errors.length ? 'x-circle' : f.warnings.length ? 'exclamation-triangle' : 'check-circle';
      const items = [...f.errors.map((m) => `<li class="text-danger">${esc(m)}</li>`), ...f.warnings.map((m) => `<li>${esc(m)}</li>`)].join('');
      return `<div class="alert alert-${cls} small py-2 mb-2">
        <i class="bi bi-${icon}"></i> <b>${esc(f.name)}</b> — ${f.nodes} nós
        ${f.errors.length ? ' · não pode ser importado' : ' · pronto para importar'}
        ${items ? `<ul class="mb-0 mt-1 ps-3">${items}</ul>` : ''}
      </div>`;
    }).join(''));
  }

  $('#btnDoImport').on('click', function () {
    if (!importData) return;
    const $btn = $(this).prop('disabled', true);
    const body = { ...(Array.isArray(importData) ? { flows: importData } : importData), active: $('#importActive').is(':checked') };
    const name = $('#importName').val().trim();
    if (name) body.name = name;
    api('POST', '/workflows/import', body)
      .done((r) => {
        importModal.hide();
        toast(r.created.length === 1 ? 'Fluxo importado' : `${r.created.length} fluxos importados`);
        if (r.created.length === 1) location.href = '/editor/' + r.created[0].id;
        else loadFlows();
      })
      .fail((xhr) => { if (xhr.responseJSON && xhr.responseJSON.report) renderReport(xhr.responseJSON); })
      .always(() => $btn.prop('disabled', !importData));
  });

  // ------------------------------------------------ sessões
  let sessions = [];
  const sessModal = new bootstrap.Modal('#sessModal');
  let sessEditing = null;
  let sessTimer = null;

  function loadSessions() {
    const q = $('#sessSearch').val().trim(), wfSel = $('#sessFlow').val();
    api('GET', `/sessions?limit=300&q=${encodeURIComponent(q)}${wfSel ? '&workflow=' + wfSel : ''}`).done((r) => {
      sessions = r.rows;
      $('#sessCount').text(r.total || '');
      if (!sessions.length) {
        return $('#sessRows').html('<tr><td colspan="6" class="text-center text-muted py-4">Nenhuma sessão. Elas aparecem quando um fluxo usa o nó <b>Sessão</b> para salvar.</td></tr>');
      }
      $('#sessRows').html(sessions.map((x, i) => {
        const json = JSON.stringify(x.data);
        return `<tr data-i="${i}">
          <td class="mono fw-semibold">${esc(x.label)}</td>
          <td>${x.scope === 'global' ? '<span class="badge text-bg-secondary">global</span>' : esc(x.workflow_name || '#' + x.workflow_id)}</td>
          <td class="mono text-muted" style="max-width:380px"><div class="text-truncate" title="${esc(json)}">${esc(json)}</div></td>
          <td class="text-nowrap">${fmtDate(x.updated_at)}</td>
          <td class="text-nowrap text-muted">${x.expires_at ? fmtDate(x.expires_at) : 'nunca'}</td>
          <td class="text-end text-nowrap">
            <button class="btn btn-sm btn-outline-primary sess-edit" title="Ver / editar"><i class="bi bi-pencil"></i></button>
            <button class="btn btn-sm btn-outline-danger sess-del" title="Apagar (recomeçar)"><i class="bi bi-trash"></i></button>
          </td></tr>`;
      }).join(''));
    });
  }
  const sessOf = (el) => sessions[$(el).closest('tr').data('i')];

  $('#tabSessionsBtn').on('shown.bs.tab', () => {
    const cur = $('#sessFlow').val();
    $('#sessFlow').html('<option value="">Todos os fluxos</option>' + flows.map((f) => `<option value="${f.id}">${esc(f.name)}</option>`).join('')).val(cur);
    loadSessions();
  });
  $('#sessSearch').on('input', () => { clearTimeout(sessTimer); sessTimer = setTimeout(loadSessions, 300); });
  $('#sessFlow').on('change', loadSessions);
  $('#sessReload').on('click', loadSessions);
  $('#sessRows')
    .on('click', '.sess-del', function () {
      const x = sessOf(this);
      if (!App.confirm(`Apagar a sessão de "${x.label}"? O contato recomeça do zero.`)) return;
      api('DELETE', '/sessions', { key: x.key }).done(() => { toast('Sessão apagada'); loadSessions(); });
    })
    .on('click', '.sess-edit', function () {
      sessEditing = sessOf(this);
      $('#sessModalKey').text(sessEditing.label);
      $('#sessModalData').val(JSON.stringify(sessEditing.data, null, 2));
      sessModal.show();
    });
  $('#sessModalSave').on('click', () => {
    let data;
    try { data = JSON.parse($('#sessModalData').val()); } catch (e) { return toast('JSON inválido: ' + e.message, 'danger'); }
    api('PUT', '/sessions', { key: sessEditing.key, data }).done(() => { toast('Sessão salva'); sessModal.hide(); loadSessions(); });
  });
  $('#sessModalDel').on('click', () => {
    if (!App.confirm('Apagar esta sessão? O contato recomeça do zero.')) return;
    api('DELETE', '/sessions', { key: sessEditing.key }).done(() => { toast('Sessão apagada'); sessModal.hide(); loadSessions(); });
  });
  $('#sessClear').on('click', () => {
    if (!sessions.length) return;
    const wfSel = $('#sessFlow').val();
    const filtered = $('#sessSearch').val().trim();
    if (filtered) {
      if (!App.confirm(`Apagar as ${sessions.length} sessões listadas?`)) return;
      $.when(...sessions.map((x) => api('DELETE', '/sessions', { key: x.key }))).done(() => { toast('Sessões apagadas'); loadSessions(); });
    } else {
      if (!App.confirm(wfSel ? 'Apagar TODAS as sessões deste fluxo?' : 'Apagar TODAS as sessões de todos os fluxos?')) return;
      api('DELETE', '/sessions', wfSel ? { workflow: Number(wfSel) } : { all: true }).done((r) => { toast(`${r.deleted} sessões apagadas`); loadSessions(); });
    }
  });

  // ------------------------------------------------ variáveis
  function loadVars() {
    api('GET', '/variables').done((rows) => {
      if (!rows.length) return $('#varRows').html('<tr><td colspan="4" class="text-center text-muted py-3">Nenhuma variável.</td></tr>');
      $('#varRows').html(rows.map((v) => `
        <tr data-key="${esc(v.key)}">
          <td class="mono fw-semibold">${esc(v.key)}</td>
          <td><input class="form-control form-control-sm mono var-val" value="${esc(v.value)}"></td>
          <td class="small text-muted">${fmtDate(v.updated_at)}</td>
          <td class="text-end text-nowrap">
            <button class="btn btn-sm btn-outline-success var-save" title="Salvar"><i class="bi bi-check-lg"></i></button>
            <button class="btn btn-sm btn-outline-danger var-del" title="Excluir"><i class="bi bi-trash"></i></button>
          </td>
        </tr>`).join(''));
    });
  }

  $('#varForm').on('submit', function (e) {
    e.preventDefault();
    const key = this.key.value.trim();
    api('PUT', '/variables/' + encodeURIComponent(key), { value: this.value.value }).done(() => {
      this.reset(); toast('Variável salva'); loadVars();
    });
  });
  $('#varRows')
    .on('click', '.var-save', function () {
      const $tr = $(this).closest('tr');
      api('PUT', '/variables/' + encodeURIComponent($tr.data('key')), { value: $tr.find('.var-val').val() }).done(() => { toast('Variável salva'); loadVars(); });
    })
    .on('click', '.var-del', function () {
      if (!App.confirm('Excluir variável?')) return;
      api('DELETE', '/variables/' + encodeURIComponent($(this).closest('tr').data('key'))).done(loadVars);
    });

  loadFlows();
  loadVars();
});
