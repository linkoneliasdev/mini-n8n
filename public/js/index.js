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
      api('GET', '/workflows/' + rowId(this)).done((wf) => {
        download(`${wf.name.replace(/[^\w-]+/g, '_')}.json`, JSON.stringify({ name: wf.name, nodes: wf.nodes, edges: wf.edges, variables: wf.variables }, null, 2));
      });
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

  $('#importFile').on('change', function () {
    const file = this.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const data = JSON.parse(reader.result);
        api('POST', '/workflows', { ...data, name: (data.name || 'Importado') + ' (importado)', active: false })
          .done(() => { toast('Fluxo importado'); loadFlows(); });
      } catch (e) { toast('Arquivo JSON inválido', 'danger'); }
    };
    reader.readAsText(file);
    this.value = '';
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
