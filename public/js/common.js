/* Helpers compartilhados entre as páginas */
window.App = (function () {
  function api(method, url, data) {
    return $.ajax({
      method,
      url: '/api' + url,
      contentType: 'application/json',
      data: data === undefined ? undefined : JSON.stringify(data),
      dataType: 'json',
    }).fail(function (xhr) {
      const msg = (xhr.responseJSON && xhr.responseJSON.error) || xhr.statusText || 'Erro';
      toast(msg, 'danger');
    });
  }

  function toast(msg, type) {
    type = type || 'success';
    let $wrap = $('#toastWrap');
    if (!$wrap.length) $wrap = $('<div id="toastWrap" class="toast-container position-fixed bottom-0 end-0 p-3" style="z-index:2000;margin-bottom:50px"></div>').appendTo('body');
    const $t = $(`<div class="toast align-items-center text-bg-${type} border-0" role="alert">
      <div class="d-flex"><div class="toast-body"></div>
      <button type="button" class="btn-close btn-close-white me-2 m-auto" data-bs-dismiss="toast"></button></div></div>`);
    $t.find('.toast-body').text(msg);
    $wrap.append($t);
    const t = new bootstrap.Toast($t[0], { delay: 3500 });
    $t.on('hidden.bs.toast', () => $t.remove());
    t.show();
  }

  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function copy(text) {
    const done = () => toast('Copiado!', 'secondary');
    if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text).then(done);
    const $ta = $('<textarea>').val(text).css({ position: 'fixed', opacity: 0 }).appendTo('body');
    $ta[0].select(); document.execCommand('copy'); $ta.remove(); done();
  }

  function fmtDate(d) {
    if (!d) return '-';
    return new Date(d).toLocaleString('pt-BR');
  }

  function download(filename, content) {
    const blob = new Blob([content], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = filename; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  /** Baixa o fluxo no formato aceito pelo "Importar JSON". */
  function exportFlow(wf) {
    const data = { _mini_n8n: 1, exportedAt: new Date().toISOString(), name: wf.name, nodes: wf.nodes, edges: wf.edges, variables: wf.variables || {} };
    download(`${String(wf.name || 'fluxo').replace(/[^\w-]+/g, '_')}.json`, JSON.stringify(data, null, 2));
  }

  function confirmDlg(msg) { return window.confirm(msg); }

  return { api, toast, esc, copy, fmtDate, download, exportFlow, confirm: confirmDlg };
})();
