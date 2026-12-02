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

  // 本站路径：以单个 / 开头（不以 // 或 /\ 开头），不含反斜杠、空白与控制字符
  // （浏览器给 location.href 赋值时会删掉制表符、换行，把反斜杠当作 /）。
  function isSitePath(p) {
    if (typeof p !== 'string' || p.charAt(0) !== '/' || p.charAt(1) === '/' || p.charAt(1) === '\\') return false;
    for (var i = 0; i < p.length; i++) {
      var c = p.charCodeAt(i);
      if (c <= 0x20 || (c >= 0x7f && c <= 0x9f) || c === 0x5c) return false;
    }
    return true;
  }

  function safeNext() {
    // 防开放重定向：判断的是最终要跳转的值本身。先按本站地址解析、规范化（会去掉 "."、".."、"%2e"
    // 一类路径段，"/.//x" 由此变成 "//x"），得到的路径必须仍是本站路径；再把这个最终值按本站地址
    // 解析一次，origin 必须不变、且解析结果与最终值完全一致（已是规范形式，赋值时不会再变）。
    // 任一项不满足就返回 null，由调用处回到角色首页。
    var n = params.get('next');
    if (!isSitePath(n)) return null;
    var u, v;
    try { u = new URL(n, location.origin); } catch { return null; }
    if (u.origin !== location.origin) return null;
    var target = u.pathname + u.search + u.hash;
    if (!isSitePath(target)) return null;
    try { v = new URL(target, location.origin); } catch { return null; }
    if (v.origin !== location.origin || v.pathname + v.search + v.hash !== target) return null;
    return target;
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
