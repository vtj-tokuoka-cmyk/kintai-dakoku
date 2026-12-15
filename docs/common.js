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
      '<label>暗証番号 / Mã PIN<input name="pin" type="password" inputmode="numeric" pattern="[0-9]*" maxlength="8" autocomplete="current-password" placeholder="••••"></label>' +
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

  /**
   * 暗証番号の変更欄（今の番号・新しい4桁・確認）。送信で cb(current, pin, done)。
   * fixedCurrent を渡すと「今の番号」欄は出さない（ログイン直後の初期 1111 変更用）。
   */
  function pinForm(el, cb, fixedCurrent) {
    el.innerHTML =
      '<form class="lgf" autocomplete="off">' +
      (fixedCurrent ? '' : '<label>今の暗証番号 / Mã PIN hiện tại<input name="cur" type="password" inputmode="numeric" pattern="[0-9]*" maxlength="8" placeholder="••••"></label>') +
      '<label>新しい暗証番号（数字4桁）/ Mã PIN mới (4 số)<input name="p1" type="password" inputmode="numeric" pattern="[0-9]*" maxlength="4" autocomplete="new-password" placeholder="••••"></label>' +
      '<label>もう一度 / Nhập lại<input name="p2" type="password" inputmode="numeric" pattern="[0-9]*" maxlength="4" autocomplete="new-password" placeholder="••••"></label>' +
      '<button type="submit">変更する / Đổi mã PIN</button>' +
      '<div class="err pinErr"></div>' +
      '</form>';
    var f = el.querySelector('form'), err = el.querySelector('.pinErr');
    function show(code) { var e = errText(code); err.innerHTML = esc(e[0]) + '<br>' + esc(e[1]); }
    setTimeout(function () { (f.cur || f.p1).focus(); }, 50);
    f.onsubmit = function (ev) {
      ev.preventDefault();
      var cur = fixedCurrent || f.cur.value.trim(), p1 = f.p1.value.trim(), p2 = f.p2.value.trim();
      if (!/^\d{4}$/.test(p1)) return show('pin_format');
      if (p1 !== p2) return show('pin_mismatch');
      if (p1 === '1111') return show('pin_same_init');
      err.textContent = '';
      f.querySelector('button').disabled = true;
      cb(cur, p1, function (ok, code) {
        f.querySelector('button').disabled = false;
        if (!ok) show(code || 'server_error');
      });
    };
  }

  var ERR = {
    pin_change: ['最初に暗証番号を変えてください', 'Vui lòng đổi mã PIN trước'],
    future_date: ['これからの日付は依頼できません', 'Không thể yêu cầu cho ngày trong tương lai'],
    too_old: ['2か月より前の日付は管理者に直接伝えてください', 'Ngày quá 2 tháng, hãy báo trực tiếp cho quản lý'],
    already_requested: ['この日はすでに依頼中です', 'Ngày này đã có yêu cầu đang chờ'],
    already_done: ['この依頼はもう対応済みです', 'Yêu cầu này đã được xử lý'],
    out_required: ['退勤の時刻も入れてください', 'Vui lòng nhập cả giờ tan làm'],
    record_gone: ['もとの記録が取消されています。却下して、必要なら手入力してください', 'Bản ghi gốc đã bị hủy'],
    bad_setting: ['入力に誤りがあります', 'Giá trị nhập không hợp lệ'],
    month: ['月の指定が正しくありません', 'Tháng không hợp lệ'],
    bad_request: ['送った内容が正しくありません', 'Yêu cầu không hợp lệ'],
    pin_format: ['暗証番号は数字4桁にしてください', 'Mã PIN phải là 4 chữ số'],
    pin_mismatch: ['2回の入力が違います', 'Hai lần nhập không giống nhau'],
    pin_same_init: ['1111 以外の番号にしてください', 'Hãy chọn số khác 1111'],
    pin_current: ['今の暗証番号が違います', 'Mã PIN hiện tại không đúng'],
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

  window.APP = { api: api, loginForm: loginForm, pinForm: pinForm, errText: errText, errOf: errOf, minToHm: minToHm, esc: esc, cfg: cfg };
})();
