/* Atualização do sistema pelo painel (selo de versão + modal) */
$(function () {
  const { esc, toast, fmtDate } = App;
  const $nav = $('#updateNav');
  if (!$nav.length) return;

  const STATE_TXT = {
    success: ['success', 'Atualização concluída! Recarregando o painel...'],
    uptodate: ['info', 'O sistema já estava na versão mais recente.'],
    rolled_back: ['warning', 'A nova versão não subiu corretamente e o sistema voltou para a versão anterior. Nada foi perdido. Veja o log abaixo.'],
    failed: ['danger', 'A atualização falhou. Veja o log abaixo.'],
  };

  let info = null;
  let polling = null;

  const $modal = $(`
    <div class="modal fade" id="updateModal" tabindex="-1">
      <div class="modal-dialog modal-lg modal-dialog-scrollable"><div class="modal-content">
        <div class="modal-header"><h5 class="modal-title"><i class="bi bi-cloud-arrow-down"></i> Atualizações do sistema</h5>
          <button type="button" class="btn-close" data-bs-dismiss="modal"></button></div>
        <div class="modal-body">
          <div class="upd-info"></div>
          <div class="upd-progress d-none">
            <div class="upd-msg alert alert-secondary d-flex align-items-center gap-2 mb-2"></div>
            <pre class="upd-log bg-dark text-light p-2 rounded small mono mb-0" style="max-height:320px;overflow:auto;white-space:pre-wrap"></pre>
          </div>
        </div>
        <div class="modal-footer">
          <button type="button" class="btn btn-outline-secondary upd-recheck"><i class="bi bi-arrow-repeat"></i> Verificar novamente</button>
          <button type="button" class="btn btn-success upd-run d-none"><i class="bi bi-cloud-arrow-down"></i> Atualizar agora</button>
        </div>
      </div></div>
    </div>`).appendTo('body');
  const modal = new bootstrap.Modal($modal[0]);

  // GET sem o toast de erro padrão (falha silenciosa no carregamento)
  const get = (url) => $.ajax({ url: '/api' + url, dataType: 'json', cache: false });

  function renderNav() {
    if (!info) return;
    const ver = info.enabled ? info.current.version : 'versão local';
    $nav.html(`
      ${info.available ? `<button class="btn btn-warning btn-sm upd-open"><i class="bi bi-cloud-arrow-down"></i> Atualização disponível (${esc(info.latest.version)})</button>` : ''}
      <button class="btn btn-link btn-sm text-secondary text-decoration-none upd-open" title="Atualizações">${esc(ver)}</button>`);
  }

  function renderInfo() {
    const $i = $modal.find('.upd-info');
    if (!info) { $i.html('<div class="text-muted">Carregando...</div>'); return; }
    if (!info.enabled) {
      $i.html(`<div class="alert alert-secondary mb-0">${esc(info.reason)}</div>`);
      $modal.find('.upd-run, .upd-recheck').addClass('d-none');
      return;
    }
    $modal.find('.upd-recheck').removeClass('d-none');
    let html = `<table class="table table-sm mb-3">
      <tr><th style="width:160px">Versão instalada</th><td><code>${esc(info.current.version)}</code> <span class="text-muted small">${fmtDate(info.current.date)}</span></td></tr>
      <tr><th>Última versão</th><td><code>${esc(info.latest.version)}</code> <span class="text-muted small">${fmtDate(info.latest.date)}</span></td></tr>
    </table>`;
    if (info.error) html += `<div class="alert alert-warning small">${esc(info.error)}</div>`;
    if (info.available) {
      html += `<h6>O que mudou</h6><ul class="small">${info.changes.map((c) => `<li>${esc(c)}</li>`).join('')}</ul>
        <div class="alert alert-light border small mb-0"><i class="bi bi-shield-check"></i>
          Seus fluxos, execuções, variáveis e configurações são mantidos. Antes de atualizar é feito um backup do banco,
          e se a nova versão não subir o sistema volta sozinho para a versão atual.
          O painel e os webhooks ficam fora do ar por alguns segundos durante o reinício.</div>`;
      if (info.localChanges) html += `<div class="alert alert-danger small mt-2 mb-0">Arquivos do sistema foram alterados manualmente neste servidor; a atualização pelo painel está bloqueada. Rode <code>sudo FORCE=1 bash update.sh</code> no servidor.</div>`;
    } else if (!info.error) {
      html += `<div class="alert alert-success mb-0"><i class="bi bi-check-circle"></i> Você está na versão mais recente.</div>`;
    }
    html += `<div class="text-muted small mt-2">Verificado em ${fmtDate(info.checkedAt)}</div>`;
    $i.html(html);
    $modal.find('.upd-run').toggleClass('d-none', !(info.available && !info.localChanges));
  }

  function load(refresh) {
    return get('/update' + (refresh ? '?refresh=1' : '')).done((d) => { info = d; renderNav(); renderInfo(); });
  }

  function showProgress(msg, type, spinning) {
    $modal.find('.upd-info').addClass('d-none');
    $modal.find('.upd-progress').removeClass('d-none');
    $modal.find('.upd-msg').attr('class', `upd-msg alert alert-${type} d-flex align-items-center gap-2 mb-2`)
      .html(`${spinning ? '<span class="spinner-border spinner-border-sm"></span>' : ''}<span>${esc(msg)}</span>`);
  }

  function setLog(text) {
    const $log = $modal.find('.upd-log');
    const atBottom = $log[0].scrollHeight - $log.scrollTop() - $log.outerHeight() < 30;
    $log.text(text || '');
    if (atBottom) $log.scrollTop($log[0].scrollHeight);
  }

  function follow(id) {
    clearInterval(polling);
    $modal.find('.upd-run, .upd-recheck').addClass('d-none');
    showProgress('Atualizando... não feche esta janela.', 'secondary', true);
    let offline = false;
    polling = setInterval(() => {
      get('/update/status').done((s) => {
        offline = false;
        setLog(s.log);
        const st = s.state || {};
        if (s.running || (st.state === 'running' && (!id || st.id === id))) {
          showProgress('Atualizando... não feche esta janela.', 'secondary', true);
          return;
        }
        if (id && st.id !== id) return; // ainda não começou
        clearInterval(polling);
        const [type, msg] = STATE_TXT[st.state] || ['secondary', 'Atualização finalizada.'];
        showProgress(st.interrupted ? 'A atualização foi interrompida (o servidor reiniciou?). Veja o log.' : msg, type, st.state === 'success');
        $modal.find('.upd-recheck').removeClass('d-none');
        if (st.state === 'success') setTimeout(() => location.reload(), 2500);
      }).fail(() => {
        // durante o reinício o servidor fica alguns segundos sem responder
        if (!offline) showProgress('Reiniciando o sistema...', 'secondary', true);
        offline = true;
      });
    }, 1500);
  }

  $nav.on('click', '.upd-open', () => {
    $modal.find('.upd-info').removeClass('d-none');
    $modal.find('.upd-progress').addClass('d-none');
    renderInfo();
    modal.show();
  });
  $modal.on('click', '.upd-recheck', function () {
    $modal.find('.upd-info').removeClass('d-none');
    $modal.find('.upd-progress').addClass('d-none');
    const $b = $(this).prop('disabled', true);
    load(true).always(() => $b.prop('disabled', false)).fail(() => toast('Não foi possível verificar atualizações', 'danger'));
  });
  $modal.on('click', '.upd-run', () => {
    if (!App.confirm(`Atualizar de ${info.current.version} para ${info.latest.version}?\nO sistema fica fora do ar por alguns segundos.`)) return;
    App.api('POST', '/update').done((r) => follow(r.id));
  });
  $modal.on('hidden.bs.modal', () => clearInterval(polling));

  load(false);
  // se havia um update rodando (ex.: página recarregada no meio), mostra o andamento
  get('/update/status').done((s) => { if (s.running) { modal.show(); follow(null); } });
});
