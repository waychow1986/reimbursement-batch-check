(function () {
  'use strict';
  var A = window.App;
  var FIELD_MSG = {
    CURRENT_PASSWORD_WRONG: '当前密码不正确。',
    PASSWORD_TOO_SHORT: '新密码不足 8 位。',
    PASSWORD_NEEDS_LETTER_AND_DIGIT: '新密码须同时包含字母和数字。',
    PASSWORD_SAME_AS_CURRENT: '新密码不能与当前密码相同。',
    PASSWORD_MISMATCH: '两次输入的新密码不一致。',
  };
  var fields = ['currentPassword', 'newPassword', 'confirmPassword'];
  var home = '/';
  A.api('GET', '/api/auth/me').then(function (res) {
    if (!res.ok) return;
    var u = res.data.user;
    home = u.role === 'admin' ? '/admin/users' : '/';
    A.$('home-link').href = home;
    A.$('cancel-link').href = home;
    if (u.mustChangePassword) { A.$('first-hint').hidden = false; A.$('cancel-link').hidden = true; }
  });
  A.$('pw-form').addEventListener('submit', function (e) {
    e.preventDefault();
    fields.forEach(function (f) { A.$(f + '-err').textContent = ''; A.$(f).classList.remove('err'); A.$(f).removeAttribute('aria-invalid'); });
    A.$('form-err').hidden = true;
    var body = {};
    fields.forEach(function (f) { body[f] = A.$(f).value; });
    A.api('POST', '/api/auth/password', body).then(function (res) {
      if (res.ok) {
        A.$('pw-form').hidden = true;
        A.$('first-hint').hidden = true;
        A.$('saved').hidden = false;
        A.$('home-link').focus();
        return;
      }
      var fe = res.error.details && res.error.details.fields;
      if (fe) {
        var first = null;
        fields.forEach(function (f) {
          if (fe[f]) {
            A.$(f + '-err').textContent = FIELD_MSG[fe[f]] || '输入不符合要求。';
            A.$(f).classList.add('err');
            A.$(f).setAttribute('aria-invalid', 'true');
            if (!first) first = f;
          }
        });
        if (first) A.$(first).focus();
      } else {
        A.$('form-err').textContent = res.error.message;
        A.$('form-err').hidden = false;
      }
    });
  });
})();
