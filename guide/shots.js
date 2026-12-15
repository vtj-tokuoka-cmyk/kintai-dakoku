// 使い方ガイドの画面撮影用。
// /mock/index.html?shot=名前 ／ /mock/admin.html?shot=名前 で開くと、決まったデモデータを入れて、その画面の状態にする。
// 撮影は shots.ps1（Chrome を画面なしで動かす）。名前は架空のもの。本番のデータには触れない。
(function () {
  var shot = (location.search.match(/[?&]shot=([\w-]+)/) || [])[1] || '';
  var isAdmin = /admin\.html/.test(location.pathname);
  function at(s) { window.__now = Date.parse(s + '+09:00'); }
  function api(d) { var r = MOCK_API(d); if (!r.ok) console.error('[shot] ' + d.action + ' → ' + r.error); return r; }
  function $(id) { return document.getElementById(id); }
  function q(sel) { return document.querySelector(sel); }

  // ---------- デモデータ（毎回つくり直す） ----------
  __mockReset();
  localStorage.removeItem('dk_staff_token'); localStorage.removeItem('dk_last_id');
  sessionStorage.clear();
  at('2026-12-01T08:00:00');
  setup();
  var empSh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('社員');
  empSh.getRange(2, 2).setValue('管理 太郎');
  empSh.getRange(2, 8).setValue('');
  empSh.getRange(2, 9).setValue(pinHash_('K01', '2468'));
  function adminLogin() { return api({ action: 'login', id: 'K01', pin: '2468', mode: 'admin' }); }
  var K = adminLogin().token;
  [['NGUYEN VAN AN', 'NGUYEN VAN AN', '支援課'], ['TRAN THI HOA', 'TRAN THI HOA', '支援課'],
    ['LE VAN BINH', 'LE VAN BINH', '営業課'], ['佐藤 花子', 'SATO HANAKO', '総務課']].forEach(function (e) {
    api({ action: 'saveEmployee', token: K, employee: { name: e[0], roma: e[1], dept: e[2], state: '在籍', email: '', memo: '' } });
  });
  // E01〜E03 は自分の暗証番号に変えてある。E04 は初期の 1111 のまま（初めてのログインの画面用）
  function staff(id, pin) {
    var t = api({ action: 'login', id: id, pin: '1111', mode: 'auto' }).token;
    return api({ action: 'changePin', token: t, current: '1111', pin: pin }).token;
  }
  var T1 = staff('E01', '4826'), T2 = staff('E02', '7305'), T3 = staff('E03', '9154');
  function day(tok, ymd, tin, tout) {
    if (tin) { at(ymd + 'T' + tin + ':20'); api({ action: 'punch', type: '出勤', token: tok }); }
    if (tout) { at(ymd + 'T' + tout + ':40'); api({ action: 'punch', type: '退勤', token: tok }); }
  }
  function month(tok, days) { days.forEach(function (d) { day(tok, '2026-12-' + d[0], d[1], d[2]); }); }
  // E01：12/15 は退勤の押し忘れ（翌日の出勤で「退勤漏れ」になる）
  month(T1, [['01', '08:48', '18:03'], ['02', '08:51', '18:10'], ['03', '08:47', '18:02'], ['04', '08:53', '19:32'],
    ['07', '08:50', '18:05'], ['08', '08:49', '18:01'], ['09', '08:52', '18:20'], ['10', '08:46', '18:04'],
    ['11', '08:50', '18:02'], ['14', '08:51', '18:06'], ['15', '08:51', ''], ['16', '08:49', '18:03']]);
  month(T2, [['01', '08:45', '18:05'], ['02', '08:44', '18:02'], ['03', '08:50', '18:30'], ['04', '08:47', '18:04'],
    ['07', '08:46', '18:03'], ['08', '08:49', '20:15'], ['09', '08:48', '18:06'], ['10', '08:45', '18:01'],
    ['11', '08:51', '18:04'], ['14', '08:47', '18:10'], ['15', '08:46', '18:02'], ['16', '08:49', '18:05']]);
  // E03：12/9 は出勤の押し忘れ（退勤だけ → 「出勤漏れ」）
  month(T3, [['01', '08:55', '18:01'], ['02', '08:54', '18:03'], ['04', '08:56', '18:02'], ['07', '08:53', '18:04'],
    ['08', '08:55', '18:08'], ['09', '', '18:07'], ['10', '08:52', '18:02'], ['11', '08:54', '18:01'],
    ['14', '08:56', '18:03'], ['15', '08:53', '18:02'], ['16', '08:55', '18:04']]);

  function e01Dec17() { day(T1, '2026-12-17', '08:52', '18:04'); }
  function reqE01() {   // 12/15 の退勤を 18:10 に、という依頼
    at('2026-12-17T18:11:00');
    var rec = api({ action: 'myMonth', month: '2026-12', token: T1 }).records.filter(function (r) { return r.date === '2026-12-15'; })[0];
    return api({ action: 'request', token: T1, date: '2026-12-15', recordId: rec.id, in: '08:51', out: '18:10', reason: '退勤を押し忘れました / Quên chấm tan làm' }).id;
  }
  function useStaff(tok) { localStorage.setItem('dk_staff_token', tok); }

  // ---------- 目印（番号つきの枠）。ガイドの手順の番号と合わせる ----------
  function mark(target, n, o) {
    o = o || {};
    var els = (Array.isArray(target) ? target : [target]).map(function (t) { return typeof t === 'string' ? q(t) : t; });
    if (els.some(function (e) { return !e; })) { console.error('[shot] 目印の相手がありません ' + shot); return; }
    var L = Infinity, T = Infinity, R = -Infinity, B = -Infinity;
    els.forEach(function (e) { var r = e.getBoundingClientRect(); L = Math.min(L, r.left); T = Math.min(T, r.top); R = Math.max(R, r.right); B = Math.max(B, r.bottom); });
    var pad = o.pad === undefined ? 5 : o.pad;
    var host = els[0].closest('dialog[open]') || document.body;
    var ring = document.createElement('div');
    ring.style.cssText = 'position:fixed;z-index:2147483000;pointer-events:none;box-sizing:border-box;border:3px solid #d4502f;' +
      'border-radius:' + (o.radius || '16px') + ';left:' + (L - pad) + 'px;top:' + (T - pad) + 'px;width:' + (R - L + pad * 2) + 'px;height:' + (B - T + pad * 2) + 'px';
    host.appendChild(ring);
    if (n) {
      var b = document.createElement('div');
      b.textContent = n;
      b.style.cssText = 'position:fixed;z-index:2147483001;pointer-events:none;width:30px;height:30px;border-radius:50%;background:#d4502f;color:#fff;' +
        'font:700 17px/30px "Segoe UI",Arial,sans-serif;text-align:center;letter-spacing:0;left:' + Math.max(2, o.side ? L - pad - 33 : L - pad - 15) + 'px;top:' + Math.max(2, o.side ? (T + B) / 2 - 15 : T - pad - 15) + 'px';
      host.appendChild(b);
    }
  }
  var PILL = { radius: '999px' }, ROUND = { radius: '50%' }, ROW = { radius: '8px', pad: 1 };
  var FIELD = { radius: '16px', side: true }, PILL_S = { radius: '999px', side: true };
  function rowOf(tbl, text) {
    return Array.prototype.slice.call(document.querySelectorAll(tbl + ' tbody tr')).filter(function (tr) { return tr.textContent.indexOf(text) >= 0; })[0];
  }

  // ---------- 画面ごとの状態 ----------
  var after = [];   // 画面が出たあとの操作（順に、少し間を空けて行う）
  Element.prototype.scrollIntoView = function () {};   // 撮影中は勝手にスクロールさせない

  if (!isAdmin) {
    if (shot === 'login') {
      at('2026-12-17T08:50:12');
      after.push(function () {
        var f = q('.lgf'); f.id.value = 'E01'; f.pin.value = '4826'; f.pin.blur();
        mark(f.id, 1, FIELD); mark(f.pin, 2, FIELD); mark(f.querySelector('button'), 3, PILL_S);
      });
    } else if (shot === 'pin') {
      at('2026-12-17T08:50:40');
      useStaff(api({ action: 'login', id: 'E04', pin: '1111', mode: 'auto' }).token);
      after.push(function () {
        var f = q('#pinBox form'); f.p1.value = '5927'; f.p2.value = '5927'; if (document.activeElement) document.activeElement.blur();
        mark(f.p1, 1, FIELD); mark(f.p2, 2, FIELD); mark(f.querySelector('button'), 3, PILL_S);
      });
    } else if (shot === 'main-before') {
      at('2026-12-17T08:52:07'); useStaff(T1);
      after.push(function () { mark('#bIn', 1, ROUND); });
    } else if (shot === 'main-in') {
      at('2026-12-17T08:52:07'); useStaff(T1);
      after.push(function () { $('bIn').click(); });
      after.push(function () { mark('#msg', 2, { radius: '28px' }); });
    } else if (shot === 'out-before' || shot === 'out-confirm' || shot === 'main-out') {
      day(T1, '2026-12-17', '08:52', '');
      at('2026-12-17T18:04:31'); useStaff(T1);
      if (shot === 'out-before') after.push(function () { mark('#bOut', 1, ROUND); });
      else after.push(function () { $('bOut').click(); });
      if (shot === 'out-confirm') after.push(function () { mark('#sGo', 2, PILL); });
      if (shot === 'main-out') { after.push(function () { $('sGo').click(); }); after.push(function () { mark('#msg', 3, { radius: '28px' }); }); }
    } else if (shot === 'month-btn') {
      e01Dec17(); at('2026-12-17T18:10:05'); useStaff(T1);
      after.push(function () { mark('#monthOpen', 1, PILL); });
    } else if (shot === 'month' || shot === 'month-tap' || shot === 'req-form') {
      e01Dec17(); at('2026-12-17T18:10:05'); useStaff(T1);
      after.push(function () { $('monthOpen').click(); });
      if (shot === 'month') after.push(function () { mark('#mTot', 2); mark('#mPrev', 3, ROUND); });
      if (shot === 'month-tap') after.push(function () { mark('#mDays tr.tap[data-date="2026-12-15"]', 1, { radius: '10px', pad: 2, side: true }); });
      if (shot === 'req-form') {
        after.push(function () { q('#mDays tr.tap[data-date="2026-12-15"]').click(); });
        after.push(function () {
          $('rqOut').value = '18:10'; $('rqReason').value = '退勤を押し忘れました / Quên chấm tan làm';
          mark('#rqForm', 2, { pad: 7 }); mark('#rqGo', 3, PILL);
        });
      }
    } else if (shot === 'month-wait') {
      e01Dec17(); reqE01(); at('2026-12-17T18:12:00'); useStaff(T1);
      after.push(function () { $('monthOpen').click(); });
      after.push(function () { mark('#mDays tr.tap[data-date="2026-12-15"] .rq', 4, { radius: '20px', side: true }); });
    }
  } else {
    // 管理画面：12/18 の朝。E01 の修正の依頼が1件、打刻漏れが2件ある
    e01Dec17(); reqE01();
    day(T2, '2026-12-17', '08:47', '18:06'); day(T3, '2026-12-17', '08:55', '18:02');
    day(T1, '2026-12-18', '08:50', ''); day(T2, '2026-12-18', '08:48', ''); day(T3, '2026-12-18', '08:54', '');
    at('2026-12-18T09:20:00');
    if (shot === 'a-login') {
      after.push(function () { var f = q('.lgf'); f.id.value = 'K01'; f.pin.value = '2468'; f.pin.blur(); });
    } else {
      var r = adminLogin();
      sessionStorage.setItem('dk_admin_token', r.token); sessionStorage.setItem('dk_admin_name', r.name);
      sessionStorage.setItem('dk_admin_id', 'K01'); sessionStorage.setItem('dk_admin_must', '');
    }
    var tab = function (name) { return function () { q('nav button[data-tab="' + name + '"]').click(); }; };
    if (shot === 'a-month') {
      after.push(function () { mark(['#mPrev', '#mNext'], 1, PILL); mark(['#csvSum', '#csvRec'], 2, PILL); });
    } else if (shot === 'a-detail') {
      after.push(function () { q('#sumTbl tr[data-emp="E01"]').click(); });
      after.push(function () {
        mark('#sumTbl tr[data-emp="E01"]', 1, ROW); mark('#addRec', 2, PILL);
        mark(rowOf('#detailTbl', '退勤漏れ').querySelector('[data-fix]'), 3, { radius: '8px' });
      });
    } else if (shot === 'a-todo' || shot === 'a-fix') {
      after.push(tab('todo'));
      if (shot === 'a-todo') {
        after.push(function () {
          mark('nav button[data-tab="todo"]', 1, { radius: '10px', pad: 0 });
          mark(['#reqTbl [data-ok]', '#reqTbl [data-ng]'], 2, PILL);
          mark(rowOf('#todoTbl', 'E03').querySelector('[data-fix]'), 3, { radius: '8px' });
        });
      } else {
        after.push(function () { rowOf('#todoTbl', 'E03').querySelector('[data-fix]').click(); });
        after.push(function () {
          $('fixIn').value = '2026-12-09T08:55'; $('fixReason').value = '出勤の押し忘れ（本人に確認 8:55）'; if (document.activeElement) document.activeElement.blur();
          mark(['#fixIn', '#fixOut'], 1, { radius: '14px' }); mark('#fixReason', 2, { radius: '14px' }); mark('#fixSave', 3, PILL); mark('#fixCancelRec', 4, PILL);
        });
      }
    } else if (shot === 'a-emp' || shot === 'a-emp-edit' || shot === 'a-pin-slip') {
      after.push(tab('emp'));
      if (shot === 'a-emp') after.push(function () { mark('#empAdd', 1, PILL); mark('#empTbl tr[data-edit="E04"]', 2, ROW); });
      if (shot === 'a-emp-edit') {
        after.push(function () { q('#empTbl tr[data-edit="E04"]').click(); });
        after.push(function () {
          if (document.activeElement) document.activeElement.blur();
          mark('#eState', 1, { radius: '14px' }); mark($('eAdmin').parentNode, 2, { radius: '10px' }); mark('#empPin', 3, PILL);
        });
      }
      if (shot === 'a-pin-slip') {
        after.push(function () { $('empAdd').click(); });
        after.push(function () { $('eName').value = 'PHAM THI LAN'; $('eRoma').value = 'PHAM THI LAN'; $('eDept').value = '支援課'; $('empSave').click(); });
        after.push(function () { $('pinUrl').textContent = 'https://vtj-tokuoka-cmyk.github.io/kintai-dakoku/'; if (document.activeElement) document.activeElement.blur(); });
      }
    } else if (shot === 'a-set') {
      after.push(tab('set'));
      after.push(function () {
        // リンクは本番と同じ5行を出す（撮影用。IDは伏せる）
        var L = [['打刻画面（社員に配るURL）', 'https://vtj-tokuoka-cmyk.github.io/kintai-dakoku/'],
          ['管理画面', 'https://vtj-tokuoka-cmyk.github.io/kintai-dakoku/admin.html'],
          ['スプレッドシート', 'https://docs.google.com/spreadsheets/d/…/edit'],
          ['Apps Script（裏側の処理）', 'https://script.google.com/home/projects/…/edit'],
          ['GitHub（画面のコード）', 'https://github.com/vtj-tokuoka-cmyk/kintai-dakoku']];
        $('links').innerHTML = L.map(function (x) {
          return '<div>' + x[0] + '</div><div style="word-break:break-all"><a href="#">' + x[1] + '</a> <button class="link">コピー</button></div>';
        }).join('');
        mark('#setForm', 1, { pad: 8 }); mark('#s2_0', 2, { radius: '14px' }); mark('#myPinOpen', 3, PILL); mark('#links', 4, { pad: 8 });
      });
    }
  }

  window.addEventListener('load', function () {
    var i = 0;
    (function next() {
      if (i >= after.length) return;
      setTimeout(function () { try { after[i++](); } catch (e) { console.error('[shot] ' + e.message); } next(); }, 350);
    })();
  });
})();
