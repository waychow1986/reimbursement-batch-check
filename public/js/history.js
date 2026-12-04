(function () {
  'use strict';
  var A = window.App, el = A.el, $ = A.$;
  var PAGE_SIZE = 20;
  var params = new URLSearchParams(location.search);
  var state = {
    q: A.searchTerm(params.get('q')),
    month: params.get('month') || '',
    status: params.get('status') || '',
    uploader: params.get('uploader') || '',
    page: Math.max(1, parseInt(params.get('page') || '1', 10) || 1),
  };
  var timer = null;
  var seq = 0; // 只采用最后一次请求的结果（输入较快时旧请求可能后返回）
  $('f-q').value = state.q;
  $('q-clear').hidden = !$('f-q').value;

  (function fillMonths() {
    var now = new Date(Date.now() + 8 * 3600 * 1000);
    var y = now.getUTCFullYear(), m = now.getUTCMonth();
    var sel = $('f-month');
    for (var i = 0; i < 24; i++) {
      var v = new Date(Date.UTC(y, m - i, 1)).toISOString().slice(0, 7);
      sel.appendChild(el('option', { value: v, text: v }));
    }
    if (state.month && !sel.querySelector('option[value="' + state.month + '"]')) sel.appendChild(el('option', { value: state.month, text: state.month }));
    sel.value = state.month;
  })();
  $('f-status').value = state.status;

  A.api('GET', '/api/uploads/uploaders').then(function (res) {
    if (!res.ok) return;
    var sel = $('f-uploader');
    res.data.uploaders.forEach(function (u) { sel.appendChild(el('option', { value: u.id, text: u.displayName })); });
    sel.value = state.uploader;
  });

  function syncUrl() {
    var q = new URLSearchParams();
    if (state.q) q.set('q', state.q);
    if (state.month) q.set('month', state.month);
    if (state.status) q.set('status', state.status);
    if (state.uploader) q.set('uploader', state.uploader);
    if (state.page > 1) q.set('page', String(state.page));
    var s = q.toString();
    history.replaceState(null, '', '/history' + (s ? '?' + s : ''));
  }
  function hasFilter() { return !!(state.month || state.status || state.uploader); }
  function hasAny() { return !!(state.q || hasFilter()); }

  // 按文件名搜索：停止输入 300 ms 或按回车后查询，回到第 1 页（规格 FR-025、FR-038）
  var typing = null;
  function applySearch() {
    if (typing) { clearTimeout(typing); typing = null; }
    var v = A.searchTerm($('f-q').value);
    if (v === state.q) return;
    state.q = v; state.page = 1; load();
  }
  $('f-q').addEventListener('input', function () {
    $('q-clear').hidden = !this.value;
    if (typing) clearTimeout(typing);
    typing = setTimeout(applySearch, 300);
  });
  $('f-q').addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); applySearch(); } else if (e.key === 'Escape' && this.value) { e.preventDefault(); clearSearch(); } });
  function clearSearch() {
    $('f-q').value = ''; $('q-clear').hidden = true;
    applySearch();
    $('f-q').focus();
  }
  $('q-clear').addEventListener('click', clearSearch);
  $('clear-q-2').addEventListener('click', clearSearch);

  function onFilter() {
    state.month = $('f-month').value;
    state.status = $('f-status').value;
    state.uploader = $('f-uploader').value;
    state.page = 1;
    load();
  }
  ['f-month', 'f-status', 'f-uploader'].forEach(function (id) { $(id).addEventListener('change', onFilter); });
  function clearFilters() {
    $('f-q').value = ''; $('q-clear').hidden = true; state.q = '';
    if (typing) { clearTimeout(typing); typing = null; }
    $('f-month').value = ''; $('f-status').value = ''; $('f-uploader').value = '';
    onFilter();
  }
  $('clear-filters').addEventListener('click', clearFilters);
  $('clear-filters-2').addEventListener('click', clearFilters);

  function statusCell(u) {
    var key = A.statusKey(u);
    if (u.status === 'processing') {
      var wrap = el('div', { style: 'display:flex;gap:8px;align-items:center;flex-wrap:wrap' }, A.statusTag('processing'), A.progressNode(u, 90));
      return wrap;
    }
    var cell = [];
    if (key === 'replaced') cell.push(A.statusTag('completed'), ' ', A.statusTag('replaced'));
    else cell.push(A.statusTag(key));
    if (u.status === 'failed' && u.failureSummary) cell.push(el('div', { class: 'small', style: 'color:#991b1b', text: u.failureSummary }));
    if (key === 'replaced' && u.replacedBy) {
      cell.push(el('div', { class: 'small', text: '被 ' + A.fmtTime(u.replacedBy.uploadedAt) + ' 的「' + u.replacedBy.fileName + '」替换，不再参与发票查重' }));
    }
    return cell;
  }

  function actions(u) {
    var link = '/uploads/' + u.id;
    if (u.status === 'queued' || u.status === 'processing') return el('a', { href: link, text: '查看进度' });
    if (u.status === 'failed') return el('a', { href: link, text: '查看原因' });
    return [el('a', { href: link, text: '查看结果' }), ' · ', el('a', { href: '/downloads/uploads/' + u.id + '/annotated', text: '下载标注表格' })];
  }

  function renderPager(total) {
    var p = A.clear($('pager'));
    var pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    p.appendChild(el('span', { text: '共 ' + A.fmtNum(total) + ' 条，每页 ' + PAGE_SIZE + ' 条' }));
    if (pages <= 1) return;
    function go(n) { return function () { state.page = n; load(); window.scrollTo(0, 0); }; }
    p.appendChild(el('button', { type: 'button', text: '上一页', disabled: state.page <= 1, on: { click: go(state.page - 1) } }));
    var start = Math.max(1, state.page - 3), end = Math.min(pages, start + 6);
    start = Math.max(1, end - 6);
    for (var i = start; i <= end; i++) {
      if (i === state.page) p.appendChild(el('span', { class: 'cur', 'aria-current': 'page', text: String(i) }));
      else p.appendChild(el('button', { type: 'button', text: String(i), 'aria-label': '第 ' + i + ' 页', on: { click: go(i) } }));
    }
    p.appendChild(el('button', { type: 'button', text: '下一页', disabled: state.page >= pages, on: { click: go(state.page + 1) } }));
  }

  function load() {
    if (timer) { clearTimeout(timer); timer = null; }
    syncUrl();
    $('clear-filters').hidden = !hasAny();
    var q = new URLSearchParams({ page: String(state.page), pageSize: String(PAGE_SIZE) });
    if (state.q) q.set('q', state.q);
    if (state.month) q.set('month', state.month);
    if (state.status) q.set('status', state.status);
    if (state.uploader) q.set('uploaderId', state.uploader);
    var mine = ++seq;
    A.api('GET', '/api/uploads?' + q.toString()).then(function (res) {
      if (mine !== seq) return;
      var body = A.clear($('list-body'));
      if (!res.ok) {
        $('table-wrap').hidden = false; $('nomatch').hidden = true;
        body.appendChild(el('tr', null, el('td', { colspan: '8', class: 'loading', text: res.error.message })));
        return;
      }
      var d = res.data;
      // 还没有任何上传：不显示列表卡片与搜索框（规格 FR-028）
      if (d.allTotal === 0) {
        $('list-card').hidden = true; $('empty').hidden = false; $('queue-note').hidden = true;
        return;
      }
      $('list-card').hidden = false; $('empty').hidden = true; $('queue-note').hidden = false;
      var cond = hasFilter() ? '且符合筛选条件' : '';
      var info = A.clear($('search-info'));
      info.hidden = !state.q;
      if (state.q) {
        info.appendChild(document.createTextNode('在全部 ' + A.fmtNum(d.allTotal) + ' 条上传记录中，文件名包含“'));
        info.appendChild(el('b', { text: state.q }));
        info.appendChild(document.createTextNode('”' + cond + '的有 '));
        info.appendChild(el('b', { text: A.fmtNum(d.total) }));
        info.appendChild(document.createTextNode(' 条。'));
      }
      $('nomatch-text').textContent = state.q
        ? '没有文件名包含“' + state.q + '”' + cond + '的上传记录。'
        : '没有符合筛选条件的上传记录。';
      $('clear-q-2').hidden = !state.q;
      $('nomatch').hidden = d.items.length > 0;
      $('table-wrap').hidden = d.items.length === 0;
      $('pager').hidden = d.items.length === 0;
      if (d.items.length === 0 && d.total > 0 && state.page > 1) { state.page = 1; load(); return; }
      var running = false;
      d.items.forEach(function (u) {
        if (u.status === 'queued' || u.status === 'processing') running = true;
        var key = A.statusKey(u);
        var nameCell = el('td', null, el('a', { href: '/uploads/' + u.id }, A.highlight(u.fileName, state.q)));
        if (u.replaces) nameCell.appendChild(el('div', { class: 'small', text: '替换了 ' + A.fmtTime(u.replaces.uploadedAt) + ' 的「' + u.replaces.fileName + '」' }));
        body.appendChild(el('tr', { class: key === 'replaced' ? 'muted' : null, 'data-upload-id': u.id },
          nameCell,
          el('td', { text: u.uploader.displayName }),
          el('td', { class: 'nowrap', text: A.fmtTime(u.uploadedAt) }),
          el('td', { text: u.checkMonth }),
          el('td', { class: 'num', text: A.fmtNum(u.totalRows) }),
          el('td', null, statusCell(u)),
          el('td', { class: 'num' }, A.problemNode(u)),
          el('td', { class: 'nowrap' }, actions(u))));
      });
      renderPager(d.total);
      if (running) timer = setTimeout(load, 2000);
    });
  }
  load();
})();
