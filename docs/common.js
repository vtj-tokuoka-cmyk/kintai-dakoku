// 打刻画面・管理画面の共通処理
(function () {
  var cfg = window.APP_CONFIG || {};

  function api(data) {
    if (window.MOCK_API) return Promise.resolve(window.MOCK_API(data));
    if (!cfg.API_URL || cfg.API_URL.indexOf('https://') !== 0) {
      return Promise.reject(new Error('config.js の API_URL が未設定です'));
    }
    // text/plain で送る（Apps Script はプリフライトに応答できないため）
    return fetch(cfg.API_URL, { method: 'POST', body: JSON.stringify(data) }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    });
  }

  /** Google でログインボタンを el に出し、IDトークンを cb に渡す */
  function googleButton(el, cb) {
    if (window.MOCK_API) { // テスト用：メールを入れるだけのログイン
      el.innerHTML = '<input id="__mockMail" placeholder="テスト用メール" style="padding:8px;width:240px"> <button id="__mockGo">テストログイン</button>';
      document.getElementById('__mockGo').onclick = function () { cb('mock:' + document.getElementById('__mockMail').value.trim()); };
      return;
    }
    if (!cfg.GOOGLE_CLIENT_ID || cfg.GOOGLE_CLIENT_ID.indexOf('.apps.googleusercontent.com') < 0) {
      el.textContent = 'config.js の GOOGLE_CLIENT_ID が未設定です';
      return;
    }
    function render() {
      google.accounts.id.initialize({
        client_id: cfg.GOOGLE_CLIENT_ID,
        hd: cfg.DOMAIN || undefined,
        ux_mode: 'popup',
        callback: function (resp) { cb(resp.credential); }
      });
      google.accounts.id.renderButton(el, { theme: 'outline', size: 'large', text: 'signin_with', shape: 'rectangular', locale: 'ja', width: 280 });
    }
    if (window.google && google.accounts && google.accounts.id) render();
    else {
      var s = document.createElement('script');
      s.src = 'https://accounts.google.com/gsi/client'; s.async = true; s.onload = render;
      s.onerror = function () { el.textContent = 'Googleログインを読み込めません。通信を確認してください / Không tải được đăng nhập Google'; };
      document.head.appendChild(s);
    }
  }

  var ERR = {
    auth: ['もう一度ログインしてください', 'Vui lòng đăng nhập lại'],
    google: ['Googleの確認に失敗しました。もう一度お試しください', 'Xác minh Google thất bại. Hãy thử lại'],
    domain: ['会社のGoogleアカウントでログインしてください', 'Hãy đăng nhập bằng tài khoản Google của công ty'],
    not_registered: ['このアカウントは社員登録されていません。管理者に連絡してください', 'Tài khoản này chưa được đăng ký. Hãy liên hệ quản lý'],
    retired: ['このアカウントは利用停止中です', 'Tài khoản này đã bị ngừng sử dụng'],
    forbidden: ['管理者として登録されていません', 'Bạn không có quyền quản lý'],
    not_configured: ['初期設定が終わっていません（GoogleクライアントID）', 'Chưa cài đặt xong hệ thống'],
    name_required: ['氏名を入れてください', 'Vui lòng nhập họ tên'],
    email_required: ['メールアドレスを正しく入れてください', 'Vui lòng nhập email đúng'],
    email_used: ['このメールはほかの在籍社員が使っています', 'Email này đã được dùng'],
    self_admin: ['自分を管理者から外すことはできません', 'Không thể tự xóa quyền quản lý của mình'],
    reason_required: ['理由を入れてください', 'Vui lòng nhập lý do'],
    time_format: ['時刻の形式が正しくありません', 'Định dạng thời gian không đúng'],
    time_order: ['退勤は出勤より後にしてください', 'Giờ ra phải sau giờ vào'],
    not_found: ['対象が見つかりません', 'Không tìm thấy dữ liệu'],
    server_error: ['サーバーでエラーが起きました', 'Lỗi máy chủ'],
    network: ['通信できません。電波を確認してください', 'Không kết nối được. Hãy kiểm tra mạng']
  };

  function errText(code) {
    return ERR[code] || ['エラー（' + code + '）', 'Lỗi (' + code + ')'];
  }

  function minToHm(m) {
    if (m === null || m === undefined || m === '' || isNaN(m)) return '';
    m = Math.round(Number(m));
    return Math.floor(m / 60) + ':' + ('0' + (m % 60)).slice(-2);
  }

  function esc(s) {
    return String(s === null || s === undefined ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  window.APP = { api: api, googleButton: googleButton, errText: errText, minToHm: minToHm, esc: esc, cfg: cfg };
})();
