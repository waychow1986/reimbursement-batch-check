(function () {
  'use strict';
  var A = window.App, el = A.el, $ = A.$;
  var users = [];
  var target = null;
  var highlight = null;

  function notice(parts) {
    var n = A.clear($('notice'));
    parts.forEach(function (p) { n.appendChild(typeof p === 'string' ? document.createTextNode(p) : p); });
    n.hidden = false;
    window.scrollTo(0, 0);
  }
  function err(msg) { $('page-err').textContent = msg; $('page-err').hidden = false; }

  function render() {
    var q = $('search').value.trim().toLowerCase();
    var body = A.clear($('users-body'));
    var shown = users.filter(function (u) { return !q || u.displayName.toLowerCase().indexOf(q) >= 0 || u.username.toLowerCase().indexOf(q) >= 0; });
    var finance = users.filter(function (u) { return u.role === 'finance'; });
    $('no-finance').hidden = finance.length > 0 || !!q;
    $('nomatch').hidden = shown.length > 0;
    shown.forEach(function (u) {
      var ops;
      if (u.role !== 'finance') ops = el('td', { class: 'small', text: '—' });
      else {
        ops = el('td', null,
          el('button', { type: 'button', class: 'linklike', style: 'margin:0;color:#2563eb;font-size:14px', 'aria-label': '重置密码 ' + u.username, text: '重置密码', on: { click: function () { openReset(u); } } }),
          ' · ',
          u.status === 'active'
            ? el('button', { type: 'button', class: 'linklike', style: 'margin:0;color:#b91c1c;font-size:14px', 'aria-label': '停用 ' + u.username, text: '停用', on: { click: function () { openDisable(u); } } })
            : el('button', { type: 'button', class: 'linklike', style: 'margin:0;color:#2563eb;font-size:14px', 'aria-label': '启用 ' + u.username, text: '启用', on: { click: function () { enable(u); } } }));
      }
      var cls = u.status === 'disabled' ? 'muted' : null;
      body.appendChild(el('tr', { class: cls, style: highlight === u.id ? 'background:#f0fdf4' : null },
        el('td', { text: u.displayName }),
        el('td', { text: u.username }),
        el('td', { text: u.role === 'admin' ? '管理员' : '财务' }),
        el('td', null, u.status === 'active' ? el('span', { class: 'tag ok', text: '正常' }) : el('span', { class: 'tag gray', text: '已停用' })),
        el('td', { text: A.fmtTime(u.createdAt) }),
        el('td', { text: u.lastLoginAt ? A.fmtTime(u.lastLoginAt) : '—' }),
        ops));
    });
  }

  function load() {
    A.api('GET', '/api/admin/users').then(function (res) {
      if (!res.ok) { err(res.error.message); return; }
      // 财务账号在前（按建立时间），管理员账号在后
      users = res.data.users.filter(function (u) { return u.role === 'finance'; }).concat(res.data.users.filter(function (u) { return u.role !== 'finance'; }));
      render();
    });
  }
  $('search').addEventListener('input', render);

  // 新建
  var FIELD_MSG = { REQUIRED: '请填写', TOO_LONG: '姓名不能超过 50 个字', INVALID_FORMAT: '用户名只能是 1–32 位字母、数字或 . _ -' };
  function openCreate() {
    $('c-name').value = ''; $('c-username').value = '';
    ['c-name', 'c-username'].forEach(function (f) { $(f + '-err').textContent = ''; $(f).classList.remove('err'); });
    A.openModal('create');
  }
  $('create-btn').addEventListener('click', openCreate);
  $('create-first-btn').addEventListener('click', openCreate);
  $('create-form').addEventListener('submit', function (e) {
    e.preventDefault();
    ['c-name', 'c-username'].forEach(function (f) { $(f + '-err').textContent = ''; $(f).classList.remove('err'); $(f).removeAttribute('aria-invalid'); });
    var body = { displayName: $('c-name').value.trim(), username: $('c-username').value.trim() };
    A.api('POST', '/api/admin/users', body).then(function (res) {
      if (!res.ok) {
        var fe = (res.error.details && res.error.details.fields) || {};
        if (res.error.code === 'USERNAME_TAKEN') fe = { username: 'TAKEN' };
        var map = { displayName: 'c-name', username: 'c-username' };
        var first = null;
        Object.keys(map).forEach(function (k) {
          if (!fe[k]) return;
          var id = map[k];
          $(id + '-err').textContent = fe[k] === 'TAKEN' ? '该用户名已被使用，请换一个' : (FIELD_MSG[fe[k]] || '输入不符合要求');
          $(id).classList.add('err'); $(id).setAttribute('aria-invalid', 'true');
          if (!first) first = id;
        });
        if (first) $(first).focus(); else err(res.error.message);
        return;
      }
      A.closeModal('create');
      var u = res.data.user;
      highlight = u.id;
      notice(['已为 ', el('b', { text: u.displayName }), ' 建立账号 ', el('b', { text: u.username }), '。临时密码：',
        el('code', { class: 'pw', text: res.data.temporaryPassword }), '（只显示这一次，请当面或通过安全渠道告知本人；首次登录须修改密码）。']);
      load();
    });
  });

  // 停用 / 启用
  function openDisable(u) {
    target = u;
    $('disable-title').textContent = '停用账号“' + u.displayName + '（' + u.username + '）”？';
    $('disable-text').textContent = '停用后此人不能再登录本工具；已有的上传记录保留。之后可以重新启用。';
    A.openModal('disable');
  }
  $('disable-confirm').addEventListener('click', function () {
    var u = target;
    A.api('POST', '/api/admin/users/' + u.id + '/disable').then(function (res) {
      A.closeModal('disable');
      if (!res.ok) { err(res.error.message); return; }
      notice(['已停用 ', el('b', { text: u.displayName }), ' 的账号。']);
      load();
    });
  });
  function enable(u) {
    A.api('POST', '/api/admin/users/' + u.id + '/enable').then(function (res) {
      if (!res.ok) { err(res.error.message); return; }
      notice(['已启用 ', el('b', { text: u.displayName }), ' 的账号。']);
      load();
    });
  }

  // 重置密码
  function openReset(u) {
    target = u;
    $('reset-title').textContent = '重置“' + u.displayName + '（' + u.username + '）”的密码？';
    $('reset-text').textContent = '重置后原密码立即失效，此人已登录的会话也会退出；系统生成新的临时密码，只显示一次，首次登录须修改。若账号因多次密码错误被锁定，重置后锁定解除。';
    A.openModal('reset');
  }
  $('reset-confirm').addEventListener('click', function () {
    var u = target;
    A.api('POST', '/api/admin/users/' + u.id + '/reset-password').then(function (res) {
      A.closeModal('reset');
      if (!res.ok) { err(res.error.message); return; }
      highlight = u.id;
      notice(['已重置 ', el('b', { text: u.displayName }), ' 的密码。临时密码：', el('code', { class: 'pw', text: res.data.temporaryPassword }), '（只显示这一次）。']);
      load();
    });
  });

  load();
})();
