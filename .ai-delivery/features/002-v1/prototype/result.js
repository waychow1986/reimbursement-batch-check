// 结果页原型：头部信息、进度模拟、问题行（写死生成的 437 行）搜索 + 问题类型筛选 + 分页。
(function () {
  'use strict';
  var P = window.P, $ = function (id) { return document.getElementById(id); };
  var S = P.state;

  // ---- 头部 ----
  var heads = {
    issues: { f: '销售部_11月报销.xlsx', u: '李华', t: '2026-12-01 16:40', m: '2026 年 11 月', total: '4,812', tags: '<span class="tag ok">已完成</span>', done: true,
      note: '<div class="alert info" style="margin:14px 0 0">这次上传替换了 2026-11-28 11:30 的 <a href="#">「销售部_11月报销(初版).xlsx」</a>，查重时不与那次比较。</div>' },
    pass: { f: '研发部_12月 补充(第2批).xlsx', u: '张敏', t: '2026-12-02 15:30', m: '2026 年 12 月', total: '642', tags: '<span class="tag ok">已完成</span>', done: true },
    run: { f: '市场部_12月报销.xlsx', u: '张敏', t: '2026-12-03 10:15', m: '2026 年 12 月', total: '5,000', tags: '<span class="tag run">处理中</span>' },
    queued: { f: '财务部_12月报销.xlsx', u: '王芳', t: '2026-12-03 10:18', m: '2026 年 12 月', total: '—', tags: '<span class="tag gray">排队中</span>' },
    failed: { f: 'Sales Dept_Nov 报销.xlsx', u: '李华', t: '2026-12-03 09:40', m: '2026 年 11 月', total: '2,210', tags: '<span class="tag bad">无法处理</span>',
      actions: '<a class="btn primary" href="upload.html">重新上传</a>' }
  };
  var key = { pass: 'pass', processing: 'run', outage: 'run', resumed: 'run', queued: 'queued', failed: 'failed' }[S] || 'issues';
  var h = heads[key];
  document.title = h.f + ' - 检查结果 - 报销明细核对（原型）';
  $('file-name').textContent = h.f;
  $('status-tags').innerHTML = h.tags;
  $('m-uploader').textContent = h.u; $('m-time').textContent = h.t; $('m-month').textContent = h.m; $('m-total').textContent = h.total;
  $('m-limits').innerHTML = h.done ? '<a href="#" onclick="alert(\'原型：弹出检查时使用的类别上限（本次不改）\');return false">查看当时的上限</a>' : '—';
  $('actions').innerHTML = h.done ? '<a class="btn primary" href="#" data-download="' + P.esc(h.f.replace(/\.xlsx$/, '')) + '_核对结果.xlsx">⬇ 下载标注表格</a> <a class="btn" href="upload.html">重新上传并替换这次</a>' : (h.actions || '');
  $('replace-notes').innerHTML = h.note || '';

  // ---- 进度 ----
  var TOTAL = 5000;
  function showProgress(x, extra) {
    var pct = Math.floor(x / TOTAL * 100);
    $('pbar-fill').style.width = pct + '%';
    $('pct').textContent = pct + '%';
    $('progress-text').innerHTML = '已检查 <b>' + P.fmtNum(x) + '</b> / ' + P.fmtNum(TOTAL) + ' 行' + (extra || '');
  }
  if (S === 'processing' || S === 'resumed') {
    var x = 3120;
    showProgress(x, ' · 预计还需约 2 分钟' + (S === 'resumed' ? '<span class="tbd" data-rule="6"></span>' : ''));
    window.protoMarkTbd($('progress-text'));
    var timer = setInterval(function () {
      x = Math.min(TOTAL, x + 160);
      if (x >= TOTAL) {
        clearInterval(timer);
        showProgress(TOTAL, ' · 已完成，正在生成结果…');
        return;
      }
      var left = Math.ceil((TOTAL - x) / 80 / 60);
      showProgress(x, ' · ' + (left <= 1 ? '预计还需不到 1 分钟' : '预计还需约 ' + left + ' 分钟') + (S === 'resumed' ? '<span class="tbd" data-rule="6"></span>' : ''));
      window.protoMarkTbd($('progress-text'));
    }, 2000);
  }
  if (S === 'outage') showProgress(3120, ' · 暂停中，系统恢复后接着检查');
  if (S === 'queued') $('queue-text').textContent = '前面还有 1 份表格在检查（正在检查 市场部_12月报销.xlsx，3,120 / 5,000 行），完成后自动开始检查这一份。';

  if (key !== 'issues') return;

  // ---- 问题行示例数据（写死的生成规则，每次打开都相同） ----
  var TYPES = [
    ['DUPLICATE_INVOICE', '发票号码重复', 'bad'], ['OVER_LIMIT', '金额超过类别上限', 'bad'], ['NO_LIMIT', '类别未设置上限', 'warn'],
    ['DATE_NOT_IN_MONTH', '日期不在本月', 'bad'], ['DATE_INVALID', '日期无法识别', 'bad'], ['MISSING_REQUIRED', '必填项缺失', 'bad'], ['AMOUNT_INVALID', '金额无法识别', 'bad']
  ];
  var NAMES = ['陈静', '刘洋', '王磊', '赵敏', '孙丽', '周强', '吴芳', '郑伟', '陈建国', '黄晓明', 'Amy Chen', '李娜', '马超', '何静怡', '林峰', '高雪', '许 晴', '朱 100%', '罗一凡', '谢婷'];
  var CATS = [['餐饮', '800.00'], ['交通', '500.00'], ['住宿', '600.00'], ['办公用品', '1,000.00'], ['团建', null]];
  var rows = [];
  var rn = 2;
  for (var i = 0; i < 437; i++) {
    rn += 1 + (i * 7) % 19;
    var name = NAMES[(i * 3) % NAMES.length];
    var cat = CATS[i % CATS.length];
    var inv = '0' + String(44810000 + i * 137);
    var invShow = i % 4 === 0 ? inv.slice(0, 4) + ' ' + inv.slice(4) : inv;   // 部分号码中间带空格
    var amt = (200 + (i * 53) % 1400) + '.00';
    var date = '2026-11-' + String(1 + i % 28).padStart(2, '0');
    var issues = [];
    var kind = i % 9;
    if (kind === 0 || kind === 5) { var other = Math.max(2, rn - 40 - i % 30); issues.push(['DUPLICATE_INVOICE', '与本表第 ' + other + ' 行的发票号码相同']); }
    if (kind === 1 || kind === 6) { if (cat[1]) issues.push(['OVER_LIMIT', '金额 ' + amt + ' 元超过「' + cat[0] + '」上限 ' + cat[1] + ' 元']); else issues.push(['NO_LIMIT', '类别「团建」未设置上限']); }
    if (kind === 2) { date = '2026-10-' + String(10 + i % 18); issues.push(['DATE_NOT_IN_MONTH', '报销日期 ' + date + ' 不在 2026 年 11 月']); }
    if (kind === 3) { date = '11月32日'; issues.push(['DATE_INVALID', '报销日期“11月32日”无法识别']); }
    if (kind === 4) { invShow = ''; issues.push(['MISSING_REQUIRED', '「发票号码」为空']); }
    if (kind === 7) { amt = '约300'; issues.push(['AMOUNT_INVALID', '金额“约300”不是有效数字']); }
    if (kind === 8) { issues.push(['DUPLICATE_INVOICE', '与 2026-11-03 上传的「销售部_10月报销.xlsx」第 ' + (100 + i) + ' 行的发票号码相同']); if (cat[1]) issues.push(['OVER_LIMIT', '金额 ' + amt + ' 元超过「' + cat[0] + '」上限 ' + cat[1] + ' 元']); }
    if (cat[1] === null && !issues.some(function (x) { return x[0] === 'NO_LIMIT'; })) issues.push(['NO_LIMIT', '类别「团建」未设置上限']);
    rows.push({ rn: rn, dept: '销售部', name: name, date: date, cat: cat[0], inv: invShow, amt: amt, issues: issues });
  }
  // 各类问题行数（同一类型在一行内只计一次）
  var counts = {}; rows.forEach(function (r) { var seen = {}; r.issues.forEach(function (x) { if (!seen[x[0]]) { seen[x[0]] = 1; counts[x[0]] = (counts[x[0]] || 0) + 1; } }); });
  $('s-problem').textContent = P.fmtNum(rows.length);
  $('s-pass').textContent = P.fmtNum(4812 - rows.length);

  // ---- 搜索 + 筛选 ----
  var PAGE_SIZE = 200;
  var presets = { name: { q: '陈' }, many: { q: '0448' }, invoice: { q: '0448 12' }, combo: { q: '陈', type: 'DUPLICATE_INVOICE' }, nomatch: { q: '张三丰' } };
  var pre = presets[S] || {};
  var st = { q: pre.q || '', type: pre.type || '', page: 1 };
  $('q').value = st.q;

  function term() { return st.q.trim(); }   // 规则 1（已定）
  function match(r, q) { return P.contains(r.name, q) || P.contains(r.inv, q, true); }
  function typeTitle(t) { for (var i = 0; i < TYPES.length; i++) if (TYPES[i][0] === t) return TYPES[i][1]; return ''; }

  function renderChips() {
    var html = '<button type="button" class="chip" aria-pressed="' + (st.type === '') + '" data-t="">全部 ' + P.fmtNum(rows.length) + ' 行</button>';
    TYPES.forEach(function (t) {
      var n = counts[t[0]] || 0;
      html += '<button type="button" class="chip' + (n ? '' : ' zero') + '" aria-pressed="' + (st.type === t[0]) + '" data-t="' + t[0] + '">' + t[1] + ' ' + P.fmtNum(n) + '</button>';
    });
    if (term()) html += '<span class="tbd" data-rule="3"></span>';
    $('chips').innerHTML = html;
    window.protoMarkTbd($('chips'));
    $('chips').querySelectorAll('.chip').forEach(function (b) {
      b.addEventListener('click', function () { st.type = b.getAttribute('data-t'); st.page = 1; render(); });
    });
  }

  function render() {
    var q = term();
    var list = rows.filter(function (r) {
      if (st.type && !r.issues.some(function (x) { return x[0] === st.type; })) return false;
      return !q || match(r, q);
    });
    renderChips();
    $('q-clear').hidden = !st.q;

    var info = $('search-info');
    if (q) {
      info.hidden = false;
      info.innerHTML = '在这次上传的全部 ' + P.fmtNum(rows.length) + ' 个问题行中' + (st.type ? '（问题类型：' + typeTitle(st.type) + '）' : '') +
        '，报销人或发票号码包含“<b>' + P.esc(q) + '</b>”的有 <b>' + P.fmtNum(list.length) + '</b> 行。';
    } else info.hidden = true;

    var none = list.length === 0;
    $('table-wrap').hidden = none; $('pager').hidden = none; $('nomatch').hidden = !none;
    if (none) $('nomatch-text').textContent = q ? '这次上传的问题行中，没有报销人或发票号码包含“' + q + '”' + (st.type ? '且有“' + typeTitle(st.type) + '”问题' : '') + '的行。' : '没有“' + typeTitle(st.type) + '”问题的行。';
    $('q-clear-2').hidden = !q;

    var pages = Math.max(1, Math.ceil(list.length / PAGE_SIZE));
    if (st.page > pages) st.page = 1;
    $('issues-body').innerHTML = list.slice((st.page - 1) * PAGE_SIZE, st.page * PAGE_SIZE).map(function (r) {
      function cell(v, cls, hl) { return v === '' ? '<td class="' + (cls || '') + ' small">（空）</td>' : '<td class="' + (cls || '') + '">' + (hl ? hl : P.esc(v)) + '</td>'; }
      var probs = r.issues.map(function (x) {
        var t = TYPES.filter(function (y) { return y[0] === x[0]; })[0];
        return '<div class="problem"><span class="tag ' + t[2] + '">' + t[1] + '</span><span class="d">' + P.esc(x[1]) + '</span></div>';
      }).join('');
      return '<tr><td class="num">' + P.fmtNum(r.rn) + '</td>' + cell(r.dept) + cell(r.name, '', P.highlight(r.name, q)) + cell(r.date) + cell(r.cat) +
        cell(r.inv, '', r.inv ? P.highlight(r.inv, q, true) : '') + cell(r.amt, 'num') + '<td>' + probs + '</td></tr>';
    }).join('');
    P.pager($('pager'), list.length, st.page, PAGE_SIZE, '行', function (p) { st.page = p; render(); $('issues').scrollIntoView(); });
  }

  var timer2 = null;
  $('q').addEventListener('input', function () {
    var v = this.value; $('q-clear').hidden = !v;
    clearTimeout(timer2);
    timer2 = setTimeout(function () { st.q = v; st.page = 1; render(); }, 300);
  });
  $('q').addEventListener('keydown', function (e) { if (e.key === 'Enter') { clearTimeout(timer2); st.q = this.value; st.page = 1; render(); } });
  function clearQ() { $('q').value = ''; st.q = ''; st.page = 1; render(); $('q').focus(); }
  $('q-clear').addEventListener('click', clearQ);
  $('q-clear-2').addEventListener('click', clearQ);
  render();
})();
