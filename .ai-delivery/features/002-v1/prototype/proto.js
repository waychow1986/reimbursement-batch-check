// 原型公共脚本：导航栏、状态切换条、规则标记、窄屏卡片列名。数据均为写死的示例，不连后端。
(function () {
  'use strict';

  // 原型里出现、意图没有的规则（与 ROUNDS.md 清单编号一致；第 2 轮全部已定）
  var RULES = {
    1: '搜索文字首尾的空格忽略，中间的空格按字面匹配。',
    2: '搜索框最多输入 100 个字。',
    3: '结果页搜索时，问题类型按钮上的数量仍为这次上传的全部数量，不随搜索变化；匹配行数单独显示。',
    4: '结果页的搜索文字不记在页面地址中，刷新或离开后清空（与现有“问题类型”筛选一致）。',
    5: '数据库暂时连不上期间，结果页保留最后显示的进度，并提示“暂时取不到最新进度。系统正在自动重试，通常无需重新上传；若最终处理不了，会提示你重新上传。”（现状：整页换成出错文字）。',
    6: '自动重新尝试期间仍显示“处理中”，已检查行数停在中断时的数值，不显示第几次尝试。',
    7: '“处理时出错”的说明不区分原因（3 次尝试仍不成功 / 文件内容引起的程序错误），统一一段文字，也不显示尝试了几次。'
  };
  window.PROTO_RULES = RULES;

  var params = new URLSearchParams(location.search);
  var state = params.get('state') || 'default';
  window.PROTO_STATE = state;
  var body = document.body;

  // 原型状态切换条
  var states = body.getAttribute('data-states');
  var bar = document.createElement('div');
  bar.className = 'proto-bar';
  var html = '<b>原型（仅原型可见）</b>';
  if (states) {
    html += '　切换画面状态：';
    states.split(';').forEach(function (s) {
      var i = s.indexOf('=');
      var key = s.slice(0, i), label = s.slice(i + 1);
      html += '<a class="' + (key === state ? 'on' : '') + '" href="?state=' + encodeURIComponent(key) + '">' + label + '</a>';
    });
  }
  html += '<span class="sp"></span><a href="index.html">本次改动目录</a><a href="ROUNDS.md">ROUNDS.md</a>';
  bar.innerHTML = html;
  body.insertBefore(bar, body.firstChild);

  // 顶部导航（与现有系统一致）
  var nav = body.getAttribute('data-nav');
  if (nav) {
    var top = document.createElement('header');
    top.className = 'topbar';
    var links = [['upload', 'upload.html', '上传核对'], ['history', 'history.html', '上传记录'], ['limits', '#', '类别上限']];
    top.innerHTML = '<a class="brand" href="upload.html">报销明细核对</a><nav aria-label="主导航">' +
      links.map(function (l) { return '<a href="' + l[1] + '"' + (l[0] === nav ? ' class="active" aria-current="page"' : '') + (l[1] === '#' ? ' title="本次不涉及"' : '') + '>' + l[2] + '</a>'; }).join('') +
      '</nav><div class="user"><span class="who">张敏（财务）</span><a href="#" title="本次不涉及">修改密码</a><a href="login.html?state=loggedout">退出</a></div>';
    body.insertBefore(top, bar.nextSibling);
  }

  // 按状态显示 / 隐藏
  document.querySelectorAll('[data-state]').forEach(function (el) {
    if (el.getAttribute('data-state').split(' ').indexOf(state) < 0) el.hidden = true;
  });
  document.querySelectorAll('[data-not-state]').forEach(function (el) {
    if (el.getAttribute('data-not-state').split(' ').indexOf(state) >= 0) el.hidden = true;
  });

  // “待定”标记：<span class="tbd" data-rule="N"></span>
  function markTbd(root) {
    (root || document).querySelectorAll('.tbd[data-rule]').forEach(function (t) {
      var n = t.getAttribute('data-rule');
      t.textContent = '已定 ' + n;
      t.classList.add('done');
      t.title = '规则 ' + n + '（已定：产品负责人第 2 轮）：' + (RULES[n] || '');
    });
  }
  markTbd();
  window.protoMarkTbd = markTbd;

  // 窄屏下表格按行竖排：单元格前显示列名（与现有 common.js 相同做法）
  function labelRows(table) {
    var heads = Array.prototype.map.call(table.querySelectorAll('thead th'), function (th) { return th.textContent.trim(); });
    table.querySelectorAll('tbody tr').forEach(function (tr) {
      Array.prototype.forEach.call(tr.children, function (td, i) {
        if (td.hasAttribute('colspan')) return;
        if (heads[i]) td.setAttribute('data-label', heads[i]);
      });
    });
  }
  document.querySelectorAll('.table-wrap table').forEach(function (table) {
    labelRows(table);
    new MutationObserver(function () { labelRows(table); }).observe(table, { childList: true, subtree: true });
  });

  // 原型里的“下载”只提示
  document.addEventListener('click', function (e) {
    var a = e.target.closest && e.target.closest('[data-download]');
    if (a) { e.preventDefault(); alert('原型：此处会下载「' + a.getAttribute('data-download') + '」'); }
  });

  // 公共小工具
  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function fmtNum(n) { return n === null || n === undefined ? '—' : Number(n).toLocaleString('en-US'); }
  /** 在 text 中把与 q 字面匹配（不区分英文大小写）的片段用 <mark> 标出；ignoreSpace 时忽略空白比较。 */
  function highlight(text, q, ignoreSpace) {
    if (!q) return esc(text);
    var src = String(text);
    var map = [], norm = '';
    for (var i = 0; i < src.length; i++) {
      if (ignoreSpace && /\s/.test(src[i])) continue;
      map.push(i); norm += src[i].toLowerCase();
    }
    var nq = ignoreSpace ? q.replace(/\s+/g, '') : q;
    nq = nq.toLowerCase();
    var at = nq ? norm.indexOf(nq) : -1;
    if (at < 0) return esc(src);
    var s = map[at], e = map[at + nq.length - 1] + 1;
    return esc(src.slice(0, s)) + '<mark>' + esc(src.slice(s, e)) + '</mark>' + esc(src.slice(e));
  }
  function contains(text, q, ignoreSpace) {
    var a = String(text || ''), b = q;
    if (ignoreSpace) { a = a.replace(/\s+/g, ''); b = b.replace(/\s+/g, ''); }
    return a.toLowerCase().indexOf(b.toLowerCase()) >= 0;   // 按字面比较：% _ 引号等都不是通配符
  }
  function pager(el, total, page, size, unit, onGo) {
    var pages = Math.max(1, Math.ceil(total / size));
    el.innerHTML = '';
    var info = document.createElement('span');
    info.textContent = '共 ' + fmtNum(total) + ' ' + unit + (pages > 1 || unit === '条' ? '，每页 ' + size + ' ' + unit : '');
    el.appendChild(info);
    if (pages <= 1) return;
    function btn(text, n, dis) {
      var b = document.createElement('button'); b.type = 'button'; b.textContent = text; b.disabled = !!dis;
      b.addEventListener('click', function () { onGo(n); }); el.appendChild(b);
    }
    btn('上一页', page - 1, page <= 1);
    for (var i = 1; i <= pages; i++) {
      if (i === page) { var c = document.createElement('span'); c.className = 'cur'; c.textContent = i; el.appendChild(c); }
      else btn(String(i), i);
    }
    btn('下一页', page + 1, page >= pages);
  }
  window.P = { esc: esc, fmtNum: fmtNum, highlight: highlight, contains: contains, pager: pager, state: state, params: params };
})();
