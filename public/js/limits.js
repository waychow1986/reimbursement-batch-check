(function () {
  'use strict';
  var A = window.App, el = A.el, $ = A.$;
  var limits = [];
  var editing = null;
  var deleting = null;
  var LIMIT_MSG = '请输入大于 0 的金额，最多两位小数';
  var LIMIT_RE = /^\d{1,10}(\.\d{1,2})?$/;

  function validLimit(v) { v = v.trim().replace(/,/g, ''); return LIMIT_RE.test(v) && Number(v) > 0 ? v : null; }

  function flash(text) {
    var s = $('saved');
    s.textContent = text;
    s.hidden = false;
    clearTimeout(flash.t);
    flash.t = setTimeout(function () { s.hidden = true; }, 6000);
  }

  function render() {
    $('loading').hidden = true;
    $('list-card').hidden = limits.length === 0;
    $('empty').hidden = limits.length > 0;
    var body = A.clear($('limits-body'));
    limits.forEach(function (l) {
      var who = l.updatedBy.displayName + ' · ' + A.fmtTime(l.updatedAt);
      if (editing === l.id) {
        var input = el('input', { type: 'text', value: Number(l.limit).toFixed(2), inputmode: 'decimal', 'aria-label': '单笔上限（元）', 'aria-describedby': 'edit-err', style: 'min-width:120px;width:140px;text-align:right' });
        var err = el('div', { class: 'err-text', id: 'edit-err' });
        var save = function () {
          var v = validLimit(input.value);
          if (!v) { input.classList.add('err'); input.setAttribute('aria-invalid', 'true'); err.textContent = LIMIT_MSG; input.focus(); return; }
          A.api('PUT', '/api/limits/' + l.id, { limit: v }).then(function (res) {
            if (!res.ok) { input.classList.add('err'); err.textContent = res.status === 400 ? LIMIT_MSG : res.error.message; return; }
            editing = null;
            flash('已保存“' + res.data.limit.name + '”的上限为 ' + A.fmtMoney(res.data.limit.limit) + ' 元，之后上传的表格按新上限检查。');
            load();
          });
        };
        input.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); save(); } if (e.key === 'Escape') { editing = null; render(); } });
        body.appendChild(el('tr', { style: 'background:#eff6ff' },
          el('td', { text: l.name }),
          el('td', { class: 'num' }, input, err),
          el('td', { class: 'small', text: who }),
          el('td', null,
            el('button', { type: 'button', class: 'btn primary sm', text: '保存', on: { click: save } }), ' ',
            el('button', { type: 'button', class: 'btn sm', text: '取消', on: { click: function () { editing = null; render(); } } }))));
        setTimeout(function () { input.focus(); input.select(); }, 0);
        return;
      }
      body.appendChild(el('tr', null,
        el('td', { text: l.name }),
        el('td', { class: 'num', text: A.fmtMoney(l.limit) }),
        el('td', { class: 'small', text: who }),
        el('td', null,
          el('button', { type: 'button', class: 'linklike', style: 'margin:0;color:#2563eb;font-size:14px', 'aria-label': '修改 ' + l.name, text: '修改', on: { click: function () { editing = l.id; render(); } } }),
          ' · ',
          el('button', { type: 'button', class: 'linklike', style: 'margin:0;color:#b91c1c;font-size:14px', 'aria-label': '删除 ' + l.name, text: '删除', on: { click: function () { openDelete(l); } } }))));
    });
  }

  function load() {
    A.api('GET', '/api/limits').then(function (res) {
      if (!res.ok) { $('loading').textContent = res.error.message; return; }
      limits = res.data.limits;
      render();
    });
  }

  // 新增
  function openAdd() {
    $('new-name').value = ''; $('new-limit').value = '';
    ['new-name', 'new-limit'].forEach(function (f) { $(f + '-err').textContent = ''; $(f).classList.remove('err'); });
    A.openModal('add');
  }
  $('add-btn').addEventListener('click', openAdd);
  $('add-first-btn').addEventListener('click', openAdd);
  $('add-form').addEventListener('submit', function (e) {
    e.preventDefault();
    var name = $('new-name').value.trim();
    var limitRaw = $('new-limit').value;
    var ok = true;
    ['new-name', 'new-limit'].forEach(function (f) { $(f + '-err').textContent = ''; $(f).classList.remove('err'); $(f).removeAttribute('aria-invalid'); });
    function fieldErr(f, msg) { $(f + '-err').textContent = msg; $(f).classList.add('err'); $(f).setAttribute('aria-invalid', 'true'); if (ok) $(f).focus(); ok = false; }
    if (!name) fieldErr('new-name', '请输入类别名称');
    else if (Array.from(name).length > 50) fieldErr('new-name', '类别名称不能超过 50 个字');
    var v = validLimit(limitRaw);
    if (!v) fieldErr('new-limit', LIMIT_MSG);
    if (!ok) return;
    A.api('POST', '/api/limits', { name: name, limit: v }).then(function (res) {
      if (!res.ok) {
        if (res.error.code === 'CATEGORY_EXISTS') fieldErr('new-name', '类别“' + name + '”已存在，请直接修改它的上限');
        else if (res.error.details && res.error.details.fields && res.error.details.fields.limit) fieldErr('new-limit', LIMIT_MSG);
        else fieldErr('new-name', res.error.message);
        return;
      }
      A.closeModal('add');
      flash('已新增类别“' + res.data.limit.name + '”，单笔上限 ' + A.fmtMoney(res.data.limit.limit) + ' 元，之后上传的表格按此上限检查。');
      load();
    });
  });

  // 删除
  function openDelete(l) {
    deleting = l;
    $('del-title').textContent = '删除类别“' + l.name + '”？';
    $('del-text').textContent = '删除后，之后上传的表格中类别为“' + l.name + '”的行会被标为“类别未设置上限”。已完成的检查结果不受影响。';
    A.openModal('del');
  }
  $('del-confirm').addEventListener('click', function () {
    if (!deleting) return;
    var l = deleting;
    A.api('DELETE', '/api/limits/' + l.id).then(function (res) {
      A.closeModal('del');
      deleting = null;
      if (!res.ok && res.status !== 404) { $('page-err').textContent = res.error.message; $('page-err').hidden = false; return; }
      flash('已删除类别“' + l.name + '”。');
      load();
    });
  });

  load();
})();
