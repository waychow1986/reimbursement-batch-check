(function () {
  'use strict';
  var A = window.App, el = A.el, $ = A.$;
  var id = location.pathname.split('/').pop();
  var PAGE_SIZE = 200;
  var filter = '';
  var search = '';       // 结果页搜索文字（不记在地址中，规格 FR-033）
  var issuesSeq = 0;     // 只采用最后一次问题行请求的结果
  var page = 1;
  var lastStatus = null;
  var current = null;    // 最近一次取到的上传
  var lastOkAt = null;   // 最近一次取到进度的时间
  var outage = false;    // 处理中暂时取不到最新进度（规格 FR-008）
  var TYPE_TITLE = {};
  var TYPE_CLASS = {};
  A.ISSUE_TYPES.forEach(function (t) { TYPE_TITLE[t[0]] = t[1]; TYPE_CLASS[t[0]] = t[2]; });

  function show(idName, on) { $(idName).hidden = !on; }

  function renderHead(u) {
    var key = A.statusKey(u);
    document.title = u.fileName + ' - 检查结果 - 报销明细核对';
    $('file-name').textContent = u.fileName;
    var tags = A.clear($('status-tags'));
    if (key === 'replaced') { tags.appendChild(A.statusTag('completed')); tags.appendChild(A.statusTag('replaced')); }
    else tags.appendChild(A.statusTag(key));
    tags.setAttribute('data-status', key);

    var act = A.clear($('actions'));
    if (u.status === 'completed') {
      act.appendChild(el('a', { class: 'btn primary', href: '/downloads/uploads/' + u.id + '/annotated', text: '⬇ 下载标注表格' }));
      if (!u.replaced) act.appendChild(el('a', { class: 'btn', href: '/?replace=' + encodeURIComponent(u.id), text: '重新上传并替换这次' }));
    } else if (u.status === 'failed') {
      act.appendChild(el('a', { class: 'btn primary', href: '/', text: '重新上传' }));
    }

    $('m-uploader').textContent = u.uploader.displayName;
    $('m-time').textContent = A.fmtTime(u.uploadedAt);
    $('m-month').textContent = A.monthLabel(u.checkMonth);
    $('m-total').textContent = u.totalRows === null ? '—' : A.fmtNum(u.totalRows);
    var lim = A.clear($('m-limits'));
    if (u.status === 'completed' && u.limitsSnapshot) {
      lim.appendChild(el('button', { type: 'button', class: 'linklike', style: 'margin:0;color:#2563eb;font-size:14px;font-weight:600', text: '查看当时的上限', on: { click: function () { A.openModal('limits-snap'); } } }));
      var sb = A.clear($('snap-body'));
      if (!u.limitsSnapshot.length) sb.appendChild(el('tr', null, el('td', { colspan: '2', class: 'small', text: '检查时还没有设置任何类别上限。' })));
      u.limitsSnapshot.forEach(function (l) { sb.appendChild(el('tr', null, el('td', { text: l.name }), el('td', { class: 'num', text: A.fmtMoney(l.limit) }))); });
    } else lim.textContent = '—';

    var notes = A.clear($('replace-notes'));
    if (u.replaces) {
      notes.appendChild(el('div', { class: 'alert info', style: 'margin:14px 0 0' },
        '这次上传替换了 ' + A.fmtTime(u.replaces.uploadedAt) + ' 的 ', el('a', { href: '/uploads/' + u.replaces.id, text: '「' + u.replaces.fileName + '」' }),
        u.status === 'completed' ? '，查重时不与那次比较。' : '，查重时不与那次比较；这次处理完成后替换才生效' + (u.status === 'failed' ? '（这次无法处理，替换没有生效）。' : '。')));
    }
    if (u.replaced && u.replacedBy) {
      notes.appendChild(el('div', { class: 'alert warn', style: 'margin:14px 0 0' },
        '这次上传已被 ' + A.fmtTime(u.replacedBy.uploadedAt) + ' ' + (u.replacedBy.uploaderName || '') + ' 上传的 ',
        el('a', { href: '/uploads/' + u.replacedBy.id, text: '「' + u.replacedBy.fileName + '」' }),
        ' 替换，', el('b', { text: '不再参与发票号码重复比较' }), '。以下为当时的检查结果，仍可回看和下载。'));
    }
  }

  function renderProgress(u) {
    var total = u.totalRows || 0;
    var pct = total ? Math.floor((u.processedRows / total) * 100) : 0;
    $('pbar').setAttribute('aria-valuenow', String(u.processedRows));
    $('pbar').setAttribute('aria-valuemax', String(total));
    $('pbar-fill').style.width = pct + '%';
    $('pct').textContent = pct + '%';
    var t = A.clear($('progress-text'));
    if (!total) { t.textContent = '正在读取表格…'; return; }
    t.appendChild(document.createTextNode('已检查 '));
    t.appendChild(el('b', { text: A.fmtNum(u.processedRows) }));
    t.appendChild(document.createTextNode(' / ' + A.fmtNum(total) + ' 行'));
    if (u.estimatedSecondsRemaining !== null && u.estimatedSecondsRemaining !== undefined) {
      var s = u.estimatedSecondsRemaining;
      if (!outage) t.appendChild(document.createTextNode(' · ' + (s < 60 ? '预计还需不到 1 分钟' : '预计还需约 ' + Math.ceil(s / 60) + ' 分钟')));
    }
    if (outage) t.appendChild(el('span', { class: 'small', id: 'paused-note', text: ' · 暂停中，系统恢复后接着检查' }));
  }

  function renderQueued(u) {
    var q = u.queue || { ahead: 0, current: null };
    var text = '前面还有 ' + q.ahead + ' 份表格在检查';
    if (q.current) {
      text += '（正在检查 ' + q.current.fileName + (q.current.totalRows ? '，' + A.fmtNum(q.current.processedRows) + ' / ' + A.fmtNum(q.current.totalRows) + ' 行' : '') + '）';
    }
    text += q.ahead > 0 ? '，完成后自动开始检查这一份。' : '，马上开始检查这一份。';
    $('queue-text').textContent = text;
  }

  function renderFailed(u) {
    var box = A.clear($('failed'));
    var f = u.failure || { code: 'PROCESSING_ERROR' };
    var tail = '没有对任何一行做检查，也不会产生检查结果。';
    if (f.code === 'MISSING_COLUMNS') {
      box.appendChild(el('div', { class: 'alert bad', style: 'margin:0 0 12px', role: 'alert' },
        el('b', { text: '这份表格无法处理：缺少模板中的列' + f.missing.map(function (m) { return '「' + m + '」'; }).join('') + '。' }), el('br'), tail));
      var expected = f.expectedHeaders;
      var actualP = el('p', null, '表格第一行的列标题为：');
      if (!f.actualHeaders.length) actualP.appendChild(el('span', { class: 'compare-bad', text: '（第一行为空）' }));
      f.actualHeaders.forEach(function (h, i) {
        if (i) actualP.appendChild(document.createTextNode('、'));
        actualP.appendChild(expected.indexOf(h) >= 0 ? document.createTextNode(h) : el('span', { class: 'compare-bad', text: h }));
      });
      var expP = el('p', null, '模板要求的列：');
      expected.forEach(function (h, i) {
        if (i) expP.appendChild(document.createTextNode('、'));
        expP.appendChild(f.missing.indexOf(h) >= 0 ? el('b', { style: 'color:#b91c1c', text: h }) : document.createTextNode(h));
      });
      box.appendChild(actualP);
      box.appendChild(expP);
      box.appendChild(el('p', { class: 'small' }, '请让部门按 ', el('a', { href: '/downloads/template.xlsx', text: '统一模板' }), ' 修改列标题后重新上传。这次上传不参与发票查重。'));
    } else if (f.code === 'UNREADABLE') {
      box.appendChild(el('div', { class: 'alert bad', style: 'margin:0 0 12px', role: 'alert' },
        el('b', { text: '这份表格无法处理：文件不是可读的 Excel 表格（可能已损坏、加了密码，或是改了扩展名的其他文件）。' }), el('br'), tail));
      box.appendChild(el('p', { class: 'small', text: '请在 Excel 中打开确认后另存为 .xlsx 重新上传。这次上传不参与发票查重。' }));
    } else {
      box.appendChild(el('div', { class: 'alert bad', style: 'margin:0 0 12px', role: 'alert' },
        el('b', { text: '这份表格处理时出错，没有产生检查结果。' }), el('br'), '请重新上传；多次出现时请联系管理员。'));
      box.appendChild(el('p', { class: 'small', text: '这次上传不参与发票查重。' }));
    }
  }

  function renderChips(u) {
    var chips = A.clear($('chips'));
    function chip(type, label) {
      var b = el('button', { type: 'button', class: 'chip', 'aria-pressed': String(filter === type), text: label });
      b.addEventListener('click', function () { filter = type; page = 1; renderChips(u); loadIssues(); });
      // 问题类型按钮上的数量始终为这次上传的全部数量，不随搜索变化（规格 FR-031）
      return b;
    }
    chips.appendChild(chip('', '全部 ' + A.fmtNum(u.problemRows) + ' 行'));
    A.ISSUE_TYPES.forEach(function (t) {
      var n = (u.issueCounts && u.issueCounts[t[0]]) || 0;
      var c = chip(t[0], t[1] + ' ' + A.fmtNum(n));
      if (n === 0) c.classList.add('zero');
      chips.appendChild(c);
    });
  }

  function cell(v, cls, hl) {
    var empty = v === null || v === undefined || String(v).trim() === '';
    if (empty || !hl) return el('td', { class: (cls || '') + (empty ? ' small' : ''), text: empty ? '（空）' : v });
    return el('td', { class: cls || null }, hl);
  }
  function moneyText(v) {
    var s = String(v || '').trim();
    return /^\d+(\.\d+)?$/.test(s) ? A.fmtMoney(s.indexOf('.') >= 0 && s.split('.')[1].length > 2 ? s : Number(s).toFixed(2)) : s;
  }

  function renderSearchInfo(total) {
    var info = A.clear($('search-info'));
    info.hidden = !search;
    if (!search) return;
    info.appendChild(document.createTextNode('在这次上传的全部 ' + A.fmtNum(current ? current.problemRows : 0) + ' 个问题行中' +
      (filter ? '（问题类型：' + TYPE_TITLE[filter] + '）' : '') + '，报销人或发票号码包含“'));
    info.appendChild(el('b', { text: search }));
    info.appendChild(document.createTextNode('”的有 '));
    info.appendChild(el('b', { text: A.fmtNum(total) }));
    info.appendChild(document.createTextNode(' 行。'));
  }

  function loadIssues() {
    var q = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE) });
    if (filter) q.set('type', filter);
    if (search) q.set('q', search);
    var body = $('issues-body');
    var mine = ++issuesSeq;
    var term = search;
    A.api('GET', '/api/uploads/' + id + '/issues?' + q.toString()).then(function (res) {
      if (mine !== issuesSeq) return;
      A.clear(body);
      if (!res.ok) {
        $('table-wrap').hidden = false; $('nomatch').hidden = true; $('search-info').hidden = true;
        body.appendChild(el('tr', null, el('td', { colspan: '8', class: 'loading', text: res.error.message })));
        return;
      }
      var none = res.data.total === 0 && !!term;
      renderSearchInfo(res.data.total);
      $('nomatch').hidden = !none;
      $('table-wrap').hidden = none;
      $('pager').hidden = none;
      if (none) {
        $('nomatch-text').textContent = '这次上传的问题行中，没有报销人或发票号码包含“' + term + '”' + (filter ? '且有“' + TYPE_TITLE[filter] + '”问题' : '') + '的行。';
        return;
      }
      res.data.items.forEach(function (r) {
        var probs = el('td');
        r.issues.forEach(function (i) {
          probs.appendChild(el('div', { class: 'problem' }, el('span', { class: 'tag ' + (TYPE_CLASS[i.type] || 'bad'), text: i.title }), el('span', { class: 'd', text: i.message })));
        });
        if (r.issues.some(function (i) { return i.type === 'MISSING_REQUIRED' && i.missing && i.missing.indexOf('类别') >= 0; })) {
          probs.appendChild(el('div', { class: 'small', text: '类别为空时不再判断是否超过上限' }));
        }
        body.appendChild(el('tr', { 'data-row': String(r.rowNumber) },
          el('td', { class: 'num', text: A.fmtNum(r.rowNumber) }),
          cell(r.cells['部门']), cell(r.cells['报销人'], '', term && A.highlight(r.cells['报销人'], term)), cell(r.cells['报销日期']), cell(r.cells['类别']),
          cell(r.cells['发票号码'], '', term && A.highlight(r.cells['发票号码'], term, true)),
          cell(r.cells['金额'] ? moneyText(r.cells['金额']) : '', 'num'),
          probs));
      });
      if (!res.data.items.length && filter && !term) {
        body.appendChild(el('tr', null, el('td', { colspan: '8', class: 'small', style: 'text-align:center;padding:20px', text: '没有“' + TYPE_TITLE[filter] + '”问题的行。' })));
      }
      renderPager(res.data.total);
    });
  }

  function renderPager(total) {
    var p = A.clear($('pager'));
    var pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    p.appendChild(el('span', { text: '共 ' + A.fmtNum(total) + ' 行' + (pages > 1 ? '，每页 ' + PAGE_SIZE + ' 行' : '') }));
    if (pages <= 1) return;
    function go(n) { return function () { page = n; loadIssues(); $('issues').scrollIntoView(); }; }
    p.appendChild(el('button', { type: 'button', text: '上一页', disabled: page <= 1, on: { click: go(page - 1) } }));
    var start = Math.max(1, page - 3), end = Math.min(pages, start + 6);
    start = Math.max(1, end - 6);
    for (var i = start; i <= end; i++) {
      if (i === page) p.appendChild(el('span', { class: 'cur', 'aria-current': 'page', text: String(i) }));
      else p.appendChild(el('button', { type: 'button', text: String(i), 'aria-label': '第 ' + i + ' 页', on: { click: go(i) } }));
    }
    p.appendChild(el('button', { type: 'button', text: '下一页', disabled: page >= pages, on: { click: go(page + 1) } }));
  }

  // 搜索报销人或发票号码：停止输入 300 ms 或按回车后查询，回到第 1 页（规格 FR-030、FR-038）
  var typing = null;
  function applySearch() {
    if (typing) { clearTimeout(typing); typing = null; }
    var v = A.searchTerm($('q').value);
    if (v === search) return;
    search = v; page = 1; loadIssues();
  }
  $('q').addEventListener('input', function () {
    $('q-clear').hidden = !this.value;
    if (typing) clearTimeout(typing);
    typing = setTimeout(applySearch, 300);
  });
  $('q').addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); applySearch(); } else if (e.key === 'Escape' && this.value) { e.preventDefault(); clearSearch(); } });
  function clearSearch() {
    $('q').value = ''; $('q-clear').hidden = true;
    applySearch(); // 保留当前的问题类型筛选（规格 FR-032）
    $('q').focus();
  }
  $('q-clear').addEventListener('click', clearSearch);
  $('q-clear-2').addEventListener('click', clearSearch);

  function setOutage(on) {
    outage = on;
    $('outage-alert').hidden = !on;
    if (on && lastOkAt) {
      var t = new Date(lastOkAt.getTime() + 8 * 3600 * 1000).toISOString().slice(11, 19); // 上海时间 HH:mm:ss
      $('outage-time').textContent = t;
    }
  }

  function render(u) {
    current = u;
    show('loading', false);
    show('page', true);
    renderHead(u);
    show('processing', u.status === 'processing');
    show('queued', u.status === 'queued');
    show('failed', u.status === 'failed');
    var done = u.status === 'completed';
    show('pass', done && u.problemRows === 0);
    show('issues', done && u.problemRows > 0);
    if (u.status === 'processing') renderProgress(u);
    if (u.status === 'queued') renderQueued(u);
    if (u.status === 'failed') renderFailed(u);
    if (done && u.problemRows === 0) {
      var pt = A.clear($('pass-text'));
      pt.appendChild(el('b', { text: '✔ 全部通过' }));
      pt.appendChild(document.createTextNode('：' + A.fmtNum(u.totalRows) + ' 行均未发现问题（' + A.ISSUE_TYPES.map(function (t) { return t[1]; }).join('、') + '）。'));
    }
    if (done && u.problemRows > 0) {
      $('s-total').textContent = A.fmtNum(u.totalRows);
      $('s-problem').textContent = A.fmtNum(u.problemRows);
      $('s-pass').textContent = A.fmtNum(u.totalRows - u.problemRows);
      if (lastStatus !== 'completed') { renderChips(u); loadIssues(); }
    }
    lastStatus = u.status;
  }

  function load() {
    A.api('GET', '/api/uploads/' + encodeURIComponent(id)).then(function (res) {
      // 处理中暂时取不到最新进度（网络失败或 5xx）：保留最后一次的进度并提示，2 秒后再试（规格 FR-008、LF-007）
      if (!res.ok && current && current.status === 'processing' && (res.status === 0 || res.status >= 500)) {
        setOutage(true);
        renderProgress(current);
        setTimeout(load, 2000);
        return;
      }
      if (!res.ok) {
        show('loading', false);
        if (res.status === 404) { show('notfound', true); return; }
        $('loading').hidden = false; $('loading').textContent = res.error.message;
        setTimeout(load, 5000);
        return;
      }
      var u = res.data.upload;
      lastOkAt = new Date();
      if (outage) setOutage(false);
      render(u);
      if (u.status === 'queued' || u.status === 'processing') setTimeout(load, 2000);
    });
  }
  load();
})();
