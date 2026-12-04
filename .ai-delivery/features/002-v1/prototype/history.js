// 上传记录页原型：写死的示例数据，在全部记录中按文件名搜索并与筛选组合。
(function () {
  'use strict';
  var P = window.P, $ = function (id) { return document.getElementById(id); };
  var PAGE_SIZE = 20;

  // ---- 示例数据（按上传时间倒序） ----
  var U = ['张敏', '李华', '王芳'];
  var DEPTS = ['市场部', '销售部', '研发部', '行政部', '财务部', '人事部', '采购部'];
  var data = [
    { f: '市场部_12月报销.xlsx', u: '张敏', t: '2026-12-03 10:15', m: '2026-12', total: 5000, done: 3120, st: 'processing', link: 'result.html?state=processing' },
    { f: '财务部_12月报销.xlsx', u: '王芳', t: '2026-12-03 10:18', m: '2026-12', st: 'queued', link: 'result.html?state=queued' },
    { f: 'Sales Dept_Nov 报销.xlsx', u: '李华', t: '2026-12-03 09:40', m: '2026-11', total: 2210, st: 'failed', why: '系统处理时出错，请重新上传', link: 'result.html?state=failed' },
    { f: '差旅费_报销达标率100%.xlsx', u: '王芳', t: '2026-12-02 17:05', m: '2026-11', total: 318, p: 4, st: 'completed', link: 'result.html' },
    { f: '研发部_12月 补充(第2批).xlsx', u: '张敏', t: '2026-12-02 15:30', m: '2026-12', total: 642, p: 0, st: 'completed', link: 'result.html?state=pass' },
    { f: '销售部_11月报销.xlsx', u: '李华', t: '2026-12-01 16:40', m: '2026-11', total: 4812, p: 437, st: 'completed', link: 'result.html', note: '替换了 2026-11-28 11:30 的「销售部_11月报销(初版).xlsx」' },
    { f: '行政部报销11月.xlsx', u: '王芳', t: '2026-11-30 14:05', m: '2026-11', st: 'failed', why: '缺少列：发票号码', link: 'result.html?state=failed' },
    { f: '销售部_11月报销(初版).xlsx', u: '李华', t: '2026-11-28 11:30', m: '2026-11', total: 4790, p: 452, st: 'replaced', link: 'result.html', note2: '被 2026-12-01 16:40 的「销售部_11月报销.xlsx」替换，不再参与发票查重' }
  ];
  // 再补 40 条较早的记录（10 月至 6 月），让搜索结果跨越多页
  var months = ['2026-10', '2026-09', '2026-08', '2026-07', '2026-06', '2026-05'];
  var n = 0;
  months.forEach(function (m, mi) {
    DEPTS.forEach(function (d, di) {
      if (n >= 40) return;
      var day = String(27 - di * 3).padStart(2, '0');
      var mm = String(Number(m.slice(5)) + 1).padStart(2, '0');
      var total = 800 + ((mi * 7 + di) * 613) % 4200;
      data.push({ f: d + '_' + Number(m.slice(5)) + '月报销.xlsx', u: U[(mi + di) % 3], t: m.slice(0, 4) + '-' + mm + '-' + day + ' ' + String(9 + di).padStart(2, '0') + ':' + String(10 + mi * 7).padStart(2, '0'),
        m: m, total: total, p: (total * (di + 1)) % 53, st: 'completed', link: 'result.html' });
      n++;
    });
  });

  // ---- 状态（记在页面地址中） ----
  var prm = P.params;
  var presets = {
    search: { q: '销售部' }, combo: { q: '销售部', status: 'completed', uploader: '李华' },
    literal: { q: '100%' }, nomatch: { q: '市场部_13月' }, failed: { q: 'Sales' }
  };
  var pre = presets[P.state] || {};
  var st = {
    q: prm.has('q') ? prm.get('q') : (pre.q || ''),
    month: prm.get('month') || '', status: prm.get('status') || pre.status || '', uploader: prm.get('uploader') || pre.uploader || '',
    page: Math.max(1, parseInt(prm.get('page') || '1', 10) || 1)
  };

  var sel = $('f-month');
  ['2026-12', '2026-11', '2026-10', '2026-09', '2026-08', '2026-07', '2026-06', '2026-05'].forEach(function (m) {
    var o = document.createElement('option'); o.value = m; o.textContent = m; sel.appendChild(o);
  });
  $('f-q').value = st.q; sel.value = st.month; $('f-status').value = st.status; $('f-uploader').value = st.uploader;

  function term() { return st.q.trim(); }        // 规则 1（已定）：首尾空格忽略
  function hasAny() { return !!(term() || st.month || st.status || st.uploader); }

  function syncUrl() {
    var q = new URLSearchParams();
    if (P.state !== 'default') q.set('state', P.state);
    if (st.q) q.set('q', st.q);
    if (st.month) q.set('month', st.month);
    if (st.status) q.set('status', st.status);
    if (st.uploader) q.set('uploader', st.uploader);
    if (st.page > 1) q.set('page', String(st.page));
    var s = q.toString();
    history.replaceState(null, '', location.pathname + (s ? '?' + s : ''));
  }

  function statusHtml(u) {
    if (u.st === 'processing') {
      var pct = Math.floor(u.done / u.total * 100);
      return '<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"><span class="tag run">处理中</span><div style="display:flex;gap:8px;align-items:center"><div class="progress" style="width:90px"><div style="width:' + pct + '%"></div></div><span class="small">' + P.fmtNum(u.done) + ' / ' + P.fmtNum(u.total) + ' 行</span></div></div>';
    }
    if (u.st === 'queued') return '<span class="tag gray">排队中</span>';
    if (u.st === 'failed') return '<span class="tag bad">无法处理</span><div class="small" style="color:#991b1b">' + P.esc(u.why) + '</div>';
    if (u.st === 'replaced') return '<span class="tag ok">已完成</span> <span class="tag warn">已被替换</span><div class="small">' + P.esc(u.note2) + '</div>';
    return '<span class="tag ok">已完成</span>';
  }
  function problemHtml(u) {
    if (u.st !== 'completed' && u.st !== 'replaced') return '—';
    if (u.p === 0) return '<span class="tag ok">全部通过</span>';
    if (u.st === 'replaced') return P.fmtNum(u.p);
    return '<b style="color:#b91c1c">' + P.fmtNum(u.p) + '</b>';
  }
  function actionsHtml(u) {
    if (u.st === 'queued' || u.st === 'processing') return '<a href="' + u.link + '">查看进度</a>';
    if (u.st === 'failed') return '<a href="' + u.link + '">查看原因</a>';
    return '<a href="' + u.link + '">查看结果</a> · <a href="#" data-download="' + P.esc(u.f.replace(/\.xlsx$/, '')) + '_核对结果.xlsx">下载标注表格</a>';
  }

  function render() {
    syncUrl();
    var q = term();
    var list = data.filter(function (u) {
      if (q && !P.contains(u.f, q)) return false;
      if (st.month && u.m !== st.month) return false;
      if (st.status && u.st !== st.status) return false;
      if (st.uploader && u.u !== st.uploader) return false;
      return true;
    });
    var pages = Math.max(1, Math.ceil(list.length / PAGE_SIZE));
    if (st.page > pages) st.page = 1;
    $('clear-filters').hidden = !hasAny();
    $('q-clear').hidden = !st.q;

    var info = $('search-info');
    if (q) {
      info.hidden = false;
      info.innerHTML = '在全部 ' + data.length + ' 条上传记录中，文件名包含“<b>' + P.esc(q) + '</b>”' + ((st.month || st.status || st.uploader) ? '且符合筛选条件' : '') + '的有 <b>' + list.length + '</b> 条。';
    } else info.hidden = true;

    var none = list.length === 0;
    $('nomatch').hidden = !none; $('table-wrap').hidden = none; $('pager').hidden = none;
    $('clear-q-2').hidden = !q;
    $('nomatch-text').textContent = q ? '没有文件名包含“' + q + '”' + ((st.month || st.status || st.uploader) ? '且符合筛选条件' : '') + '的上传记录。' : '没有符合筛选条件的上传记录。';

    var rows = list.slice((st.page - 1) * PAGE_SIZE, st.page * PAGE_SIZE).map(function (u) {
      return '<tr' + (u.st === 'replaced' ? ' class="muted"' : '') + '>' +
        '<td><a href="' + u.link + '">' + P.highlight(u.f, q) + '</a>' + (u.note ? '<div class="small">' + P.esc(u.note) + '</div>' : '') + '</td>' +
        '<td>' + u.u + '</td><td class="nowrap">' + u.t + '</td><td>' + u.m + '</td>' +
        '<td class="num">' + P.fmtNum(u.total) + '</td><td>' + statusHtml(u) + '</td><td class="num">' + problemHtml(u) + '</td><td class="nowrap">' + actionsHtml(u) + '</td></tr>';
    });
    $('list-body').innerHTML = rows.join('');
    P.pager($('pager'), list.length, st.page, PAGE_SIZE, '条', function (p) { st.page = p; render(); window.scrollTo(0, 0); });
  }

  var timer = null;
  $('f-q').addEventListener('input', function () {
    $('q-clear').hidden = !this.value;
    clearTimeout(timer);
    var v = this.value;
    timer = setTimeout(function () { st.q = v; st.page = 1; render(); }, 300);
  });
  $('f-q').addEventListener('keydown', function (e) { if (e.key === 'Enter') { clearTimeout(timer); st.q = this.value; st.page = 1; render(); } });
  function clearQ() { $('f-q').value = ''; st.q = ''; st.page = 1; render(); $('f-q').focus(); }
  $('q-clear').addEventListener('click', clearQ);
  $('clear-q-2').addEventListener('click', clearQ);
  ['f-month', 'f-status', 'f-uploader'].forEach(function (id) {
    $(id).addEventListener('change', function () { st.month = $('f-month').value; st.status = $('f-status').value; st.uploader = $('f-uploader').value; st.page = 1; render(); });
  });
  function clearAll() { $('f-q').value = ''; sel.value = ''; $('f-status').value = ''; $('f-uploader').value = ''; st = { q: '', month: '', status: '', uploader: '', page: 1 }; render(); }
  $('clear-filters').addEventListener('click', clearAll);
  $('clear-filters-2').addEventListener('click', clearAll);

  if (P.state !== 'empty') render();
})();
