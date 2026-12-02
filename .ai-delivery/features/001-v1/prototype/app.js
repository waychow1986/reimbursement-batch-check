// 原型用脚本：只负责导航栏、状态切换与简单交互；数据均为写死的示例。
(function () {
  var params = new URLSearchParams(location.search);
  var state = params.get('state') || 'default';
  var body = document.body;

  // 原型状态条
  var states = body.getAttribute('data-states');
  if (states) {
    var bar = document.createElement('div');
    bar.className = 'proto-bar';
    var html = '<b>原型状态切换（仅原型可见）：</b>';
    states.split(';').forEach(function (s) {
      var kv = s.split('=');
      var q = new URLSearchParams(location.search); q.set('state', kv[0]);
      html += '<a class="' + (kv[0] === state ? 'on' : '') + '" href="?' + q.toString() + '">' + kv[1] + '</a>';
    });
    html += '<span style="flex:1"></span><a href="map.html">页面目录</a><a href="index.html">回到首页</a><a href="ROUNDS.md">本轮说明 ROUNDS.md</a>';
    bar.innerHTML = html;
    body.insertBefore(bar, body.firstChild);
  }

  // 顶部导航
  var nav = body.getAttribute('data-nav');
  var role = body.getAttribute('data-role');
  if (nav) {
    var top = document.createElement('div');
    top.className = 'topbar';
    var links = role === 'admin'
      ? [['users', 'admin-users.html', '账号管理']]
      : [['upload', 'index.html', '上传核对'], ['history', 'history.html', '上传记录'], ['limits', 'limits.html', '类别上限']];
    var who = role === 'admin' ? 'admin（管理员）' : '张敏（财务）';
    top.innerHTML = '<div class="brand">报销明细核对</div><nav>' +
      links.map(function (l) { return '<a href="' + l[1] + '" class="' + (l[0] === nav ? 'active' : '') + '">' + l[2] + '</a>'; }).join('') +
      '</nav><div class="user">' + who + '<a href="change-password.html">修改密码</a><a href="login.html?state=loggedout">退出</a></div>';
    var after = body.querySelector('.proto-bar');
    body.insertBefore(top, after ? after.nextSibling : body.firstChild);
  }

  // 按状态显示/隐藏
  document.querySelectorAll('[data-state]').forEach(function (el) {
    var list = el.getAttribute('data-state').split(' ');
    el.style.display = list.indexOf(state) >= 0 ? '' : 'none';
  });
  document.querySelectorAll('[data-not-state]').forEach(function (el) {
    var list = el.getAttribute('data-not-state').split(' ');
    if (list.indexOf(state) >= 0) el.style.display = 'none';
  });

  // 弹窗
  document.querySelectorAll('[data-open]').forEach(function (b) {
    b.addEventListener('click', function (e) { e.preventDefault(); document.getElementById(b.getAttribute('data-open')).classList.add('show'); });
  });
  document.querySelectorAll('[data-close]').forEach(function (b) {
    b.addEventListener('click', function (e) { e.preventDefault(); b.closest('.modal-mask').classList.remove('show'); });
  });

  // 原型里的“下载”只提示
  document.querySelectorAll('[data-download]').forEach(function (b) {
    b.addEventListener('click', function (e) { e.preventDefault(); alert('原型：此处会下载文件「' + b.getAttribute('data-download') + '」'); });
  });

  // 问题类型筛选（结果页）
  document.querySelectorAll('.chip[data-filter]').forEach(function (c) {
    c.addEventListener('click', function () {
      document.querySelectorAll('.chip[data-filter]').forEach(function (x) { x.classList.remove('on'); });
      c.classList.add('on');
      var f = c.getAttribute('data-filter');
      document.querySelectorAll('tr[data-types]').forEach(function (tr) {
        tr.style.display = (f === 'all' || tr.getAttribute('data-types').split(' ').indexOf(f) >= 0) ? '' : 'none';
      });
    });
  });
})();
