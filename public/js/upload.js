(function () {
  'use strict';
  var A = window.App, el = A.el, $ = A.$;
  var MAX = 20 * 1024 * 1024;
  var picked = null;
  var params = new URLSearchParams(location.search);
  var preselect = params.get('replace');

  function fmtSize(b) {
    if (b < 1024 * 1024) return Math.max(1, Math.round(b / 1024)) + ' KB';
    var mb = b / 1024 / 1024;
    return (mb >= 10 ? Math.round(mb) : Math.round(mb * 10) / 10) + ' MB';
  }

  // 核对月份：本月及之前 23 个月（Asia/Shanghai）
  (function fillMonths() {
    var now = new Date(Date.now() + 8 * 3600 * 1000);
    var y = now.getUTCFullYear(), m = now.getUTCMonth();
    var sel = $('checkMonth');
    for (var i = 0; i < 24; i++) {
      var d = new Date(Date.UTC(y, m - i, 1));
      var v = d.toISOString().slice(0, 7);
      sel.appendChild(el('option', { value: v, text: A.monthLabel(v) }));
    }
    sel.selectedIndex = 0;
  })();

  function mode() { return document.querySelector('input[name=mode]:checked').value; }
  function selectedReplace() { var r = document.querySelector('input[name=replaceTarget]:checked'); return r ? r.value : null; }

  function updateSubmit() {
    $('submit-btn').disabled = !picked || (mode() === 'replace' && !selectedReplace());
  }

  function setFile(f) {
    $('file-err').textContent = '';
    picked = null;
    if (f) {
      if (!/\.xlsx$/i.test(f.name)) {
        $('file-err').textContent = '「' + f.name + '」不是 Excel 表格，请选择 .xlsx 文件。';
      } else if (f.size > MAX) {
        $('file-err').textContent = '「' + f.name + '」为 ' + fmtSize(f.size) + '，超过 20 MB 上限，请拆分后分别上传。';
      } else {
        picked = f;
      }
    }
    $('dz-empty').hidden = !!picked;
    $('dz-picked').hidden = !picked;
    $('dropzone').classList.toggle('picked', !!picked);
    if (picked) { $('picked-name').textContent = picked.name; $('picked-size').textContent = fmtSize(picked.size); }
    updateSubmit();
  }

  var dz = $('dropzone');
  dz.addEventListener('click', function (e) {
    if (e.target === $('file')) return;
    e.preventDefault();
    $('file').click();
  });
  $('file').addEventListener('change', function () { setFile(this.files && this.files[0]); });
  $('repick').addEventListener('click', function (e) { e.preventDefault(); e.stopPropagation(); $('file').value = ''; setFile(null); $('file').click(); });
  ['dragenter', 'dragover'].forEach(function (ev) { dz.addEventListener(ev, function (e) { e.preventDefault(); dz.classList.add('dragover'); }); });
  ['dragleave', 'drop'].forEach(function (ev) { dz.addEventListener(ev, function (e) { e.preventDefault(); dz.classList.remove('dragover'); }); });
  dz.addEventListener('drop', function (e) {
    var files = e.dataTransfer && e.dataTransfer.files;
    if (files && files.length) setFile(files[0]);
  });

  // 替换以前的上传
  var replaceLoaded = false;
  function loadReplaceable() {
    A.api('GET', '/api/uploads/replaceable').then(function (res) {
      var list = A.clear($('replace-list'));
      replaceLoaded = true;
      if (!res.ok) { list.appendChild(el('div', { class: 'err-text', text: res.error.message })); return; }
      if (!res.data.items.length) { list.appendChild(el('div', { class: 'small', text: '目前没有可以替换的上传（只能替换已处理完成、未被替换的上传）。' })); updateSubmit(); return; }
      res.data.items.forEach(function (u) {
        var result = u.problemRows === 0 ? '全部通过' : A.fmtNum(u.problemRows) + ' 行有问题';
        var name = [u.fileName, u.uploader.displayName, A.fmtTime(u.uploadedAt), '核对月份 ' + u.checkMonth, result].join(' · ');
        var input = el('input', { type: 'radio', name: 'replaceTarget', value: u.id });
        if (preselect && preselect === u.id) input.checked = true;
        input.addEventListener('change', function () { $('replace-err').textContent = ''; updateSubmit(); });
        list.appendChild(el('label', null, input, el('span', { text: name })));
      });
      if (preselect && !selectedReplace()) $('replace-err').textContent = '要替换的那次上传已不可选（可能已被替换或正在被另一份上传替换），请重新选择。';
      updateSubmit();
    });
  }
  function onMode() {
    var rep = mode() === 'replace';
    $('replace-box').hidden = !rep;
    if (rep && !replaceLoaded) loadReplaceable();
    updateSubmit();
  }
  document.querySelectorAll('input[name=mode]').forEach(function (r) { r.addEventListener('change', onMode); });
  if (preselect) { document.querySelector('input[name=mode][value=replace]').checked = true; onMode(); }

  // 提交
  var pollTimer = null;
  function showAccepted(u) {
    var box = A.clear($('accepted'));
    var rowsText = el('span', { id: 'accepted-rows', text: '正在读取行数…' });
    box.appendChild(el('b', { text: '已接收「' + u.fileName + '」' }));
    box.appendChild(document.createTextNode('，核对月份 ' + A.monthLabel(u.checkMonth) + '，正在后台处理（'));
    box.appendChild(rowsText);
    box.appendChild(document.createTextNode('）。'));
    box.appendChild(el('br'));
    box.appendChild(document.createTextNode('您可以离开本页或关闭浏览器去做别的事，处理进度和结果随时在 '));
    box.appendChild(el('a', { href: '/history', text: '上传记录' }));
    box.appendChild(document.createTextNode(' 中查看。'));
    var again = el('button', { type: 'button', class: 'btn sm', text: '继续上传另一份' });
    again.addEventListener('click', function () { box.hidden = true; $('file').focus(); });
    box.appendChild(el('div', { style: 'margin-top:10px' }, el('a', { class: 'btn primary sm', href: '/uploads/' + u.id, text: '查看处理进度' }), ' ', again));
    box.hidden = false;
    window.scrollTo(0, 0);
    if (pollTimer) clearTimeout(pollTimer);
    (function poll() {
      A.api('GET', '/api/uploads/' + u.id).then(function (res) {
        if (!res.ok) return;
        var d = res.data.upload;
        if (d.totalRows !== null) { rowsText.textContent = '共 ' + A.fmtNum(d.totalRows) + ' 行'; return; }
        if (d.status === 'failed') { rowsText.textContent = '该文件无法处理，点“查看处理进度”查看原因'; return; }
        pollTimer = setTimeout(poll, 2000);
      });
    })();
  }

  function resetForm() {
    $('file').value = '';
    setFile(null);
    document.querySelector('input[name=mode][value=new]').checked = true;
    preselect = null;
    replaceLoaded = false;
    onMode();
    if (location.search) history.replaceState(null, '', '/');
  }

  $('upload-form').addEventListener('submit', function (e) {
    e.preventDefault();
    if (!picked) { $('file-err').textContent = '请选择要上传的 .xlsx 文件。'; return; }
    var fd = new FormData();
    fd.append('checkMonth', $('checkMonth').value);
    fd.append('mode', mode());
    if (mode() === 'replace') fd.append('replacesUploadId', selectedReplace());
    fd.append('file', picked, picked.name);
    var btn = $('submit-btn');
    btn.disabled = true;
    btn.textContent = '正在上传…';
    $('submit-err').hidden = true;
    A.api('POST', '/api/uploads', fd).then(function (res) {
      btn.textContent = '开始核对';
      if (!res.ok) {
        var msg = res.error.message;
        if (res.error.code === 'FILE_TOO_LARGE') msg = '「' + picked.name + '」超过 20 MB 上限，请拆分后分别上传。';
        if (res.error.code === 'VALIDATION_FAILED' && res.error.details && res.error.details.fields && res.error.details.fields.checkMonth) msg = '核对月份不在可选范围内，请刷新页面后重新选择。';
        if (res.error.code === 'REPLACE_TARGET_UNAVAILABLE') { replaceLoaded = false; loadReplaceable(); }
        $('submit-err').textContent = msg;
        $('submit-err').hidden = false;
        updateSubmit();
        return;
      }
      resetForm();
      showAccepted(res.data.upload);
      loadRecent();
    });
  });

  // 已设置的类别数
  A.api('GET', '/api/limits').then(function (res) {
    if (res.ok) $('limits-count').textContent = '当前已设置 ' + res.data.limits.length + ' 个类别，';
  });

  // 最近上传
  var recentTimer = null;
  function loadRecent() {
    if (recentTimer) { clearTimeout(recentTimer); recentTimer = null; }
    A.api('GET', '/api/uploads?pageSize=5').then(function (res) {
      var body = A.clear($('recent-body'));
      if (!res.ok) { body.appendChild(el('tr', null, el('td', { colspan: '6', class: 'loading', text: res.error.message }))); return; }
      var items = res.data.items;
      if (!items.length) {
        body.appendChild(el('tr', null, el('td', { colspan: '6', class: 'empty', style: 'padding:24px', text: '还没有任何上传。先下载表格模板发给各部门，收回后在上面上传核对。' })));
        return;
      }
      var running = false;
      items.forEach(function (u) {
        var key = A.statusKey(u);
        if (u.status === 'queued' || u.status === 'processing') running = true;
        var status = u.status === 'processing' ? A.progressNode(u, 120) : A.statusTag(key);
        body.appendChild(el('tr', { class: key === 'replaced' ? 'muted' : null },
          el('td', null, el('a', { href: '/uploads/' + u.id, text: u.fileName })),
          el('td', { text: u.uploader.displayName }),
          el('td', { class: 'nowrap', text: A.fmtTime(u.uploadedAt) }),
          el('td', { text: u.checkMonth }),
          el('td', null, status),
          el('td', { class: 'num' }, A.problemNode(u))));
      });
      if (running) recentTimer = setTimeout(loadRecent, 2000);
    });
  }
  loadRecent();
})();
