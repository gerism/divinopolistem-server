// Horario por dia da semana (Supermercado, Farmacia, Posto) -> selo "Aberto agora".
(function () {
  var CATS = ['farmacia', 'posto de combustiveis', 'supermercado'];
  var DIAS = [['seg', 'Segunda'], ['ter', 'Terça'], ['qua', 'Quarta'], ['qui', 'Quinta'], ['sex', 'Sexta'], ['sab', 'Sábado'], ['dom', 'Domingo']];
  function norm(s) { return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase(); }
  window.categoriaTemHorario = function (c) { return CATS.indexOf(norm(c)) >= 0; };
  window.renderHorarioEstruturado = function (id, valor) {
    var el = document.getElementById(id); if (!el) return;
    valor = valor || {};
    var h = '<div style="font-size:12.5px;margin-bottom:8px;opacity:.85">Marque os dias que abre e o horário. Com isso aparece "🟢 Aberto agora" / "🔴 Fechado" na lista.</div>';
    DIAS.forEach(function (d) {
      var v = valor[d[0]] || {};
      var on = v.aberto !== undefined ? !!v.aberto : false;
      h += '<div style="display:flex;align-items:center;gap:8px;margin:5px 0;flex-wrap:wrap">' +
        '<label style="min-width:96px;display:flex;align-items:center;gap:6px;margin:0"><input type="checkbox" data-dia="' + d[0] + '" data-k="aberto"' + (on ? ' checked' : '') + '> ' + d[1] + '</label>' +
        '<input type="time" data-dia="' + d[0] + '" data-k="abre" value="' + (v.abre || '08:00') + '" style="width:auto"> às ' +
        '<input type="time" data-dia="' + d[0] + '" data-k="fecha" value="' + (v.fecha || '18:00') + '" style="width:auto"></div>';
    });
    h += '<button type="button" id="' + id + 'Copiar" style="margin-top:8px;padding:8px 12px;border-radius:8px;border:1px solid #888;background:transparent;color:inherit;font-weight:700;cursor:pointer">Copiar a Segunda para todos os dias</button>';
    el.innerHTML = h;
    document.getElementById(id + 'Copiar').onclick = function () {
      var q = function (d, k) { return el.querySelector('[data-dia="' + d + '"][data-k="' + k + '"]'); };
      DIAS.forEach(function (d) {
        q(d[0], 'aberto').checked = q('seg', 'aberto').checked;
        q(d[0], 'abre').value = q('seg', 'abre').value;
        q(d[0], 'fecha').value = q('seg', 'fecha').value;
      });
    };
  };
  window.lerHorarioEstruturado = function (id) {
    var el = document.getElementById(id); if (!el) return undefined;
    var out = {};
    DIAS.forEach(function (d) {
      var q = function (k) { return el.querySelector('[data-dia="' + d[0] + '"][data-k="' + k + '"]'); };
      if (!q('aberto')) return;
      out[d[0]] = { aberto: q('aberto').checked, abre: q('abre').value, fecha: q('fecha').value };
    });
    return Object.keys(out).length ? out : undefined;
  };
  window.mostrarHorarioPorCategoria = function (id, cat, valor) {
    var el = document.getElementById(id); if (!el) return;
    if (window.categoriaTemHorario(cat)) { if (!el.dataset.pronto) { window.renderHorarioEstruturado(id, valor); el.dataset.pronto = '1'; } el.style.display = 'block'; }
    else el.style.display = 'none';
  };
})();
