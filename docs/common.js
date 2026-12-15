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

  /**
   * 社員ID＋暗証番号のログイン欄を el に出す。送信で cb(id, pin, done) を呼ぶ。
   * 社員IDはこの端末に覚えておく（暗証番号は覚えない）。
   */
  function loginForm(el, cb) {
    var last = localStorage.getItem('dk_last_id') || '';
    el.innerHTML =
      '<form class="lgf" autocomplete="on">' +
      '<label>社員ID / Mã nhân viên<input name="id" autocapitalize="characters" autocomplete="username" placeholder="E01" value="' + esc(last) + '"></label>' +
      '<label>暗証番号 / Mã PIN<input name="pin" type="password" inputmode="numeric" pattern="[0-9]*" maxlength="8" autocomplete="current-password" placeholder="••••••"></label>' +
      '<button type="submit">ログイン / Đăng nhập</button>' +
      '</form>';
    var f = el.querySelector('form');
    if (last) setTimeout(function () { f.pin.focus(); }, 50);
    f.onsubmit = function (ev) {
      ev.preventDefault();
      var id = f.id.value.trim().toUpperCase().replace(/\s/g, ''), pin = f.pin.value.trim();
      if (/^\d+$/.test(id)) id = 'E' + String(Number(id)).padStart(2, '0');   // 「1」→ E01
      if (!id || !pin) return;
      f.querySelector('button').disabled = true;
      cb(id, pin, function (ok) {
        f.querySelector('button').disabled = false;
        if (ok) localStorage.setItem('dk_last_id', id);
        else { f.pin.value = ''; f.pin.focus(); }
      });
    };
  }

  var ERR = {
    auth: ['もう一度ログインしてください', 'Vui lòng đăng nhập lại'],
    login_failed: ['社員IDか暗証番号が違います', 'Mã nhân viên hoặc mã PIN không đúng'],
    locked: ['何回も間違えたため、しばらくログインできません', 'Nhập sai nhiều lần, tạm thời không thể đăng nhập'],
    retired: ['この社員IDは利用停止中です', 'Mã nhân viên này đã bị ngừng sử dụng'],
    forbidden: ['管理者として登録されていません', 'Bạn không có quyền quản lý'],
    name_required: ['氏名を入れてください', 'Vui lòng nhập họ tên'],
    self_admin: ['自分を管理者から外す・退職にすることはできません', 'Không thể tự xóa quyền quản lý của mình'],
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

  /** API の応答 r から [日本語, ベトナム語]。残り回数・ロック分数も足す */
  function errOf(r) {
    var e = errText(r.error).slice();
    if (r.error === 'login_failed' && r.left) { e[0] += '（あと' + r.left + '回）'; e[1] += ' (còn ' + r.left + ' lần)'; }
    if (r.error === 'locked' && r.minutes) { e[0] += '。' + r.minutes + '分後にもう一度'; e[1] += '. Thử lại sau ' + r.minutes + ' phút'; }
    return e;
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

  window.APP = { api: api, loginForm: loginForm, errText: errText, errOf: errOf, minToHm: minToHm, esc: esc, cfg: cfg };
})();
