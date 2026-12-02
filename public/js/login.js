(function () {
  'use strict';
  var A = window.App;
  var params = new URLSearchParams(location.search);
  var MSG = {
    required: ['warn', '请先登录。登录后将回到您要打开的页面。'],
    expired: ['warn', '登录已失效，请重新登录。登录后将回到您要打开的页面。'],
    loggedout: ['ok', '您已安全退出。'],
  };
  var msg = A.$('msg');
  function show(kind, text) {
    msg.className = 'alert ' + kind;
    msg.textContent = text;
    msg.hidden = false;
  }
  var r = params.get('reason');
  if (r && MSG[r]) show(MSG[r][0], MSG[r][1]);

  function safeNext() {
    var n = params.get('next');
    if (n && n.charAt(0) === '/' && n.charAt(1) !== '/' && n.charAt(1) !== '\\') return n;
    return null;
  }

  A.$('login-form').addEventListener('submit', function (e) {
    e.preventDefault();
    var u = A.$('username').value.trim();
    var p = A.$('password').value;
    if (!u || !p) { show('bad', '请输入用户名和密码。'); return; }
    var btn = A.$('login-btn');
    btn.disabled = true;
    A.api('POST', '/api/auth/login', { username: u, password: p }, { noRedirect: true }).then(function (res) {
      btn.disabled = false;
      if (!res.ok) { show('bad', res.error.message + (res.error.message.slice(-1) === '。' ? '' : '。')); A.$('password').value = ''; A.$('password').focus(); return; }
      var user = res.data.user;
      if (user.mustChangePassword) { location.href = '/change-password'; return; }
      var home = user.role === 'admin' ? '/admin/users' : '/';
      var next = safeNext();
      var adminOnly = next && next.indexOf('/admin') === 0;
      if (next && ((user.role === 'admin') === !!adminOnly)) location.href = next;
      else location.href = home;
    });
  });
  A.$('username').focus();
})();
