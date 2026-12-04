// 公共脚本：DOM 构造（一律 textContent）、接口调用、格式化、退出。
(function () {
  'use strict';

  function el(tag, attrs) {
    var node = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        var v = attrs[k];
        if (v === null || v === undefined || v === false) return;
        if (k === 'text') node.textContent = v;
        else if (k === 'class') node.className = v;
        else if (k === 'on') Object.keys(v).forEach(function (ev) { node.addEventListener(ev, v[ev]); });
        else if (k === 'style') node.setAttribute('style', v);
        else if (k in node && typeof v !== 'string') node[k] = v;
        else node.setAttribute(k, v === true ? '' : v);
      });
    }
    for (var i = 2; i < arguments.length; i++) append(node, arguments[i]);
    return node;
  }
  function append(node, child) {
    if (child === null || child === undefined || child === false) return;
    if (Array.isArray(child)) { child.forEach(function (c) { append(node, c); }); return; }
    node.appendChild(typeof child === 'string' || typeof child === 'number' ? document.createTextNode(String(child)) : child);
  }
  function clear(node) { while (node.firstChild) node.removeChild(node.firstChild); return node; }
  function $(id) { return document.getElementById(id); }

  function goLogin(reason) {
    location.href = '/login?reason=' + reason + '&next=' + encodeURIComponent(location.pathname + location.search);
  }

  /** 调用 JSON 接口。返回 {ok, status, data, error}；401 跳登录，临时口令跳改密页。 */
  function api(method, url, body, opts) {
    var init = { method: method, headers: { Accept: 'application/json' }, credentials: 'same-origin' };
    if (body instanceof FormData) init.body = body;
    else if (body !== undefined && body !== null) { init.headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(body); }
    return fetch(url, init).then(function (res) {
      if (res.status === 204) return { ok: true, status: 204, data: null, error: null };
      return res.json().catch(function () { return null; }).then(function (data) {
        var error = data && data.error ? data.error : null;
        if (res.status === 401 && !(opts && opts.noRedirect)) { goLogin('expired'); return new Promise(function () {}); }
        if (res.status === 403 && error && error.code === 'PASSWORD_CHANGE_REQUIRED') { location.href = '/change-password'; return new Promise(function () {}); }
        if (!res.ok && !error) error = { code: 'HTTP_' + res.status, message: res.status === 413 ? '文件过大' : '系统出错了，请稍后重试' };
        return { ok: res.ok, status: res.status, data: data, error: error };
      });
    }, function () {
      return { ok: false, status: 0, data: null, error: { code: 'NETWORK', message: '网络连接失败，请检查网络后重试' } };
    });
  }

  function fmtTime(iso) { return iso ? String(iso).slice(0, 16).replace('T', ' ') : '—'; }
  function fmtNum(n) { return n === null || n === undefined ? '—' : Number(n).toLocaleString('en-US'); }
  function fmtMoney(s) {
    if (s === null || s === undefined || s === '') return '';
    var parts = String(s).split('.');
    return Number(parts[0]).toLocaleString('en-US') + '.' + ((parts[1] || '') + '00').slice(0, 2);
  }
  function monthLabel(m) { return m ? m.slice(0, 4) + ' 年 ' + m.slice(5, 7) + ' 月' : ''; }

  /** 搜索文字：去掉首尾空白（含全角、不换行空格），只剩空白时为空（与接口一致，规格 FR-038）。 */
  function searchTerm(s) { return String(s || '').replace(/^\s+|\s+$/g, ''); }

  /**
   * 把 text 中第一处包含 q 的部分包进 <mark>（英文不区分大小写；ignoreSpace 时忽略空白，用于发票号码）。
   * 返回节点数组，全部以文本节点构造，不解释 HTML。
   */
  function highlight(text, q, ignoreSpace) {
    var src = String(text === null || text === undefined ? '' : text);
    if (!q) return [src];
    var map = [], norm = '';
    for (var i = 0; i < src.length; i++) {
      if (ignoreSpace && /\s/.test(src[i])) continue;
      map.push(i); norm += src[i].toLowerCase();
    }
    var nq = (ignoreSpace ? q.replace(/\s+/g, '') : q).toLowerCase();
    var at = nq ? norm.indexOf(nq) : -1;
    if (at < 0) return [src];
    var s = map[at], e = map[at + nq.length - 1] + 1;
    return [src.slice(0, s), el('mark', { text: src.slice(s, e) }), src.slice(e)].filter(function (x) { return x !== ''; });
  }

  var ISSUE_TYPES = [
    ['DUPLICATE_INVOICE', '发票号码重复', 'bad'],
    ['OVER_LIMIT', '金额超过类别上限', 'bad'],
    ['NO_LIMIT', '类别未设置上限', 'warn'],
    ['DATE_NOT_IN_MONTH', '日期不在本月', 'bad'],
    ['DATE_INVALID', '日期无法识别', 'bad'],
    ['MISSING_REQUIRED', '必填项缺失', 'bad'],
    ['AMOUNT_INVALID', '金额无法识别', 'bad'],
  ];

  function statusKey(u) {
    if (u.status === 'completed' && u.replaced) return 'replaced';
    return u.status;
  }
  var STATUS_LABEL = { queued: ['排队中', 'gray'], processing: ['处理中', 'run'], completed: ['已完成', 'ok'], failed: ['无法处理', 'bad'], replaced: ['已被替换', 'warn'] };
  function statusTag(key) {
    var s = STATUS_LABEL[key];
    return el('span', { class: 'tag ' + s[1], 'data-status': key, text: s[0] });
  }

  function progressNode(u, width) {
    var total = u.totalRows || 0;
    var pct = total > 0 ? Math.floor((u.processedRows / total) * 100) : 0;
    return el('div', { style: 'display:flex;gap:8px;align-items:center' },
      el('div', { class: 'progress', style: 'width:' + (width || 90) + 'px', role: 'progressbar', 'aria-label': '处理进度',
        'aria-valuemin': '0', 'aria-valuenow': String(u.processedRows || 0), 'aria-valuemax': String(total) },
        el('div', { style: 'width:' + pct + '%' })),
      el('span', { class: 'small', text: total ? fmtNum(u.processedRows) + ' / ' + fmtNum(total) + ' 行' : '正在读取行数…' }));
  }

  /** 问题行数单元格内容：完成后 0 显示“全部通过”，大于 0 红字加粗。 */
  function problemNode(u) {
    if (u.status !== 'completed' || u.problemRows === null || u.problemRows === undefined) return '—';
    if (u.problemRows === 0) return el('span', { class: 'tag ok', text: '全部通过' });
    if (u.replaced) return fmtNum(u.problemRows);
    return el('b', { style: 'color:#b91c1c', text: fmtNum(u.problemRows) });
  }

  function showToast(message, kind) {
    var t = el('div', { class: 'alert toast ' + (kind || 'ok'), role: 'status', text: message });
    document.body.appendChild(t);
    setTimeout(function () { if (t.parentNode) t.parentNode.removeChild(t); }, 4000);
  }

  function openModal(id) {
    var m = $(id);
    m.classList.add('show');
    var f = m.querySelector('input, button.primary, button');
    if (f) f.focus();
  }
  function closeModal(id) { $(id).classList.remove('show'); }

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') document.querySelectorAll('.modal-mask.show').forEach(function (m) { m.classList.remove('show'); });
  });

  // 窄屏下表格按行竖排成卡片：每个单元格前显示所在列的列名（style.css 用 data-label 显示）。
  function labelRows(table) {
    var heads = Array.prototype.map.call(table.querySelectorAll('thead th'), function (th) { return th.textContent.trim(); });
    table.querySelectorAll('tbody tr').forEach(function (tr) {
      Array.prototype.forEach.call(tr.children, function (td, i) {
        if (td.hasAttribute('colspan')) return;
        if (heads[i] && td.getAttribute('data-label') !== heads[i]) td.setAttribute('data-label', heads[i]);
      });
    });
  }
  function watchTables() {
    document.querySelectorAll('.table-wrap table').forEach(function (table) {
      labelRows(table);
      new MutationObserver(function () { labelRows(table); }).observe(table, { childList: true, subtree: true });
    });
  }

  document.addEventListener('DOMContentLoaded', function () {
    watchTables();
    var lo = $('logout-btn');
    if (lo) lo.addEventListener('click', function () {
      api('POST', '/api/auth/logout', null, { noRedirect: true }).then(function () { location.href = '/login?reason=loggedout'; });
    });
    document.querySelectorAll('[data-close]').forEach(function (b) {
      b.addEventListener('click', function (e) { e.preventDefault(); b.closest('.modal-mask').classList.remove('show'); });
    });
  });

  window.App = {
    el: el, clear: clear, $: $, api: api, fmtTime: fmtTime, fmtNum: fmtNum, fmtMoney: fmtMoney, monthLabel: monthLabel,
    ISSUE_TYPES: ISSUE_TYPES, statusKey: statusKey, statusTag: statusTag, progressNode: progressNode, problemNode: problemNode,
    showToast: showToast, openModal: openModal, closeModal: closeModal, searchTerm: searchTerm, highlight: highlight,
  };
})();
