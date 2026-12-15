/**
 * 勤怠打刻システム ― バックエンド（Apps Script＋スプレッドシート）
 *
 * 画面は GitHub Pages（docs/）。ここは JSON を返す API だけ。
 * 本人確認は会社の Google アカウント（Googleでログイン → IDトークンをここで検証）。
 * 新しいスプレッドシートに「拡張機能 → Apps Script」で貼り、setup() を1回実行する。
 *
 * 旧QR打刻からの主な改善
 *  - 出勤／退勤をボタンで選ぶ（切替式でないので、押し忘れても次の打刻がずれない）
 *  - 日付が変わったら前日の「勤務中」を「退勤漏れ」にして、管理画面に一覧で出す
 *  - 出勤を押し忘れて退勤だけ押した日は「出勤漏れ」として残す
 *  - 本人確認は Google アカウント（カードの配布・紛失・なりすましがない）
 *  - 実働・残業を退勤時に計算して保存（月の切替作業は不要）
 *  - 修正は理由必須・元の時刻と修正者を残す。削除はせず「取消」
 *  - 同時打刻は LockService で順番に処理
 */

var TZ = 'Asia/Tokyo';
var SH = { EMP: '社員', REC: '打刻記録', SET: '設定', LOG: '操作ログ' };

var EMP_H = ['社員ID', '氏名', 'ローマ字', '所属', '状態', 'メール', '登録日', 'メモ'];
var E = { ID: 0, NAME: 1, ROMA: 2, DEPT: 3, STATE: 4, MAIL: 5, CREATED: 6, MEMO: 7 };

var REC_H = ['記録ID', '日付', '社員ID', '氏名', '出勤', '退勤', '状態', '実働(分)', '残業(分)',
  '備考', '元の出勤', '元の退勤', '修正者', '修正日時'];
var R = { ID: 0, DATE: 1, EMP: 2, NAME: 3, IN: 4, OUT: 5, STATE: 6, WORK: 7, OT: 8,
  NOTE: 9, ORIG_IN: 10, ORIG_OUT: 11, BY: 12, AT: 13 };

var LOG_H = ['日時', '操作', '社員ID・メール', '結果', '詳細'];

var SETTINGS_DEFAULT = [
  ['始業時刻', '9:00', '所定の始業時刻（例 9:00）'],
  ['所定労働時間(分)', '480', 'これを超えた実働が残業（480＝8時間）'],
  ['休憩(分)', '60', '拘束時間が下の時間を超えた日に引く休憩'],
  ['休憩が入る拘束時間(分)', '360', 'これを超えたら休憩を引く（360＝6時間）'],
  ['始業前の出勤は始業から数える', 'はい', 'はい／いいえ。早出は申請制のため既定は「はい」'],
  ['日付の切替時刻', '5', 'この時刻（時）より前の打刻は前日扱い'],
  ['管理者メール', '', '管理画面に入れる人。カンマ区切り'],
  ['許可ドメイン', 'vietnamtrading.co.jp', 'このドメインのGoogleアカウントだけ使える'],
  ['GoogleクライアントID', '', 'Google Cloud で作った OAuth クライアントID（…apps.googleusercontent.com）']
];

var SESSION_DAYS_STAFF = 30;
var SESSION_HOURS_ADMIN = 8;

/* ============================== 入口 ============================== */

function doGet() {
  return json_({ ok: true, app: '勤怠打刻', time: fmt_(new Date(), 'yyyy-MM-dd HH:mm:ss') });
}

function doPost(e) {
  var req;
  try {
    req = JSON.parse((e && e.postData && e.postData.contents) || '{}');
  } catch (err) {
    return json_({ ok: false, error: 'bad_request' });
  }
  try {
    return json_(route_(req));
  } catch (err) {
    log_('エラー', '', 'error', String(err && err.message || err));
    return json_({ ok: false, error: 'server_error', message: String(err && err.message || err) });
  }
}

function route_(req) {
  var a = req.action;
  if (a === 'login') return login_(req);

  var ses = checkSession_(req.token);
  if (!ses) return { ok: false, error: 'auth' };

  if (a === 'me') return me_(ses);
  if (a === 'punch') return punch_(req, ses);

  if (!ses.admin || !isAdmin_(ses.email)) return { ok: false, error: 'forbidden' };
  switch (a) {
    case 'month': return adminMonth_(req);
    case 'fix': return adminFix_(req, ses);
    case 'addRecord': return adminAddRecord_(req, ses);
    case 'cancelRecord': return adminCancel_(req, ses);
    case 'employees': return { ok: true, employees: readEmployees_() };
    case 'saveEmployee': return adminSaveEmployee_(req, ses);
    case 'getSettings': return { ok: true, settings: readSettingsRaw_() };
    case 'saveSettings': return adminSaveSettings_(req, ses);
  }
  return { ok: false, error: 'unknown_action' };
}

/* ============================== 初期設定 ============================== */

/** 新しいスプレッドシートで1回だけ実行。実行した人が最初の管理者になる。 */
function setup() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var emp = ensureSheet_(ss, SH.EMP, EMP_H);
  emp.getRange('A:A').setNumberFormat('@');
  var rec = ensureSheet_(ss, SH.REC, REC_H);
  rec.getRange('B:C').setNumberFormat('@');
  rec.getRange('E:F').setNumberFormat('yyyy/mm/dd hh:mm:ss');
  rec.getRange('K:L').setNumberFormat('yyyy/mm/dd hh:mm:ss');
  rec.getRange('N:N').setNumberFormat('yyyy/mm/dd hh:mm:ss');

  var set = ensureSheet_(ss, SH.SET, ['項目', '値', '説明']);
  if (set.getLastRow() < 2) {
    var rows = SETTINGS_DEFAULT.map(function (r) { return r.slice(); });
    var me = Session.getEffectiveUser().getEmail();
    rows.forEach(function (r) { if (r[0] === '管理者メール') r[1] = me; });
    set.getRange(2, 1, rows.length, 3).setNumberFormat('@').setValues(rows);
  }
  ensureSheet_(ss, SH.LOG, LOG_H);
  var first = ss.getSheetByName('シート1') || ss.getSheetByName('Sheet1');
  if (first && ss.getSheets().length > 1 && first.getLastRow() === 0) ss.deleteSheet(first);

  var p = PropertiesService.getScriptProperties();
  if (!p.getProperty('SECRET')) p.setProperty('SECRET', rand_(40));
  var msg = '準備できました。「設定」シートの GoogleクライアントID を入れてからデプロイしてください。';
  console.log(msg);
  return msg;
}

function ensureSheet_(ss, name, header) {
  var sh = ss.getSheetByName(name);
  if (!sh) sh = ss.insertSheet(name);
  if (sh.getLastRow() === 0) {
    sh.getRange(1, 1, 1, header.length).setValues([header]).setFontWeight('bold').setBackground('#eeeeee');
    sh.setFrozenRows(1);
  }
  return sh;
}

/* ============================== ログイン ============================== */

/**
 * Google の IDトークンを検証して、この API 用のセッションを発行する。
 * 社員は30日、管理者モードは8時間有効。
 */
function login_(req) {
  var raw = readSettingsRaw_();
  var clientId = String(raw['GoogleクライアントID'] || '').trim();
  if (!clientId) return { ok: false, error: 'not_configured' };
  var claims = verifyIdToken_(String(req.idToken || ''), clientId);
  if (!claims) { log_('ログイン', '', 'NG', 'トークン不正'); return { ok: false, error: 'google' }; }

  var email = String(claims.email).toLowerCase();
  var domain = String(raw['許可ドメイン'] || '').trim().toLowerCase();
  if (domain && email.split('@')[1] !== domain) {
    log_('ログイン', email, 'NG', 'ドメイン外');
    return { ok: false, error: 'domain' };
  }

  var wantAdmin = req.mode === 'admin';
  if (wantAdmin) {
    if (!isAdmin_(email)) { log_('管理ログイン', email, 'NG', '管理者でない'); return { ok: false, error: 'forbidden' }; }
    var name = claims.name || email;
    log_('管理ログイン', email, 'OK', '');
    return { ok: true, token: issue_(email, name, true, SESSION_HOURS_ADMIN * 3600000), name: name, email: email };
  }

  var emp = findEmployeeByMail_(email);
  if (!emp) { log_('ログイン', email, 'NG', '社員未登録'); return { ok: false, error: 'not_registered', email: email }; }
  if (emp.state !== '在籍') { log_('ログイン', email, 'NG', '状態=' + emp.state); return { ok: false, error: 'retired' }; }
  log_('ログイン', emp.id, 'OK', email);
  return { ok: true, token: issue_(email, emp.name, false, SESSION_DAYS_STAFF * 86400000), name: emp.name, email: email };
}

/** Google の tokeninfo で IDトークンを確かめる（aud・期限・メール確認済み） */
function verifyIdToken_(idToken, clientId) {
  if (!idToken) return null;
  var res = UrlFetchApp.fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(idToken),
    { muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) return null;
  var c = JSON.parse(res.getContentText());
  if (c.aud !== clientId) return null;
  if (c.iss !== 'accounts.google.com' && c.iss !== 'https://accounts.google.com') return null;
  if (String(c.email_verified) !== 'true') return null;
  if (Number(c.exp) * 1000 < Date.now()) return null;
  return c;
}

function issue_(email, name, admin, ttl) {
  var body = [email, name, admin ? 'A' : 'S', Date.now() + ttl].join('\t');
  var payload = Utilities.base64EncodeWebSafe(body, Utilities.Charset.UTF_8);
  return payload + '.' + sign_(payload);
}

function checkSession_(token) {
  if (!token) return null;
  var parts = String(token).split('.');
  if (parts.length !== 2 || sign_(parts[0]) !== parts[1]) return null;
  var b = Utilities.newBlob(Utilities.base64DecodeWebSafe(parts[0])).getDataAsString('UTF-8').split('\t');
  if (Number(b[3]) < Date.now()) return null;
  return { email: b[0], name: b[1], admin: b[2] === 'A' };
}

function isAdmin_(email) {
  var list = String(readSettingsRaw_()['管理者メール'] || '').toLowerCase().split(/[,、\s]+/);
  return list.indexOf(String(email).toLowerCase()) >= 0;
}

/* ============================== 打刻 ============================== */

/** スマホ画面用：自分の名前・今日の状態・直近の記録 */
function me_(ses) {
  var emp = findEmployeeByMail_(ses.email);
  if (!emp || emp.state !== '在籍') return { ok: false, error: emp ? 'retired' : 'not_registered' };
  var s = readSettings_();
  var today = bizDate_(new Date(), s);
  var recent = recentRecordsOf_(sheet_(SH.REC), emp.id, 10);
  var open = recent.filter(function (r) { return r.state === '勤務中' && r.date === today; })[0] || null;
  return { ok: true, id: emp.id, name: emp.name, today: today, working: !!open,
    openIn: open ? open.in.slice(11) : '', recent: recent };
}

function punch_(req, ses) {
  var type = req.type;
  if (type !== '出勤' && type !== '退勤') return { ok: false, error: 'bad_request' };

  var lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    var emp = findEmployeeByMail_(ses.email);
    if (!emp) return { ok: false, error: 'not_registered' };
    if (emp.state !== '在籍') return { ok: false, error: 'retired' };

    var s = readSettings_();
    var now = new Date();
    var today = bizDate_(now, s);
    var sh = sheet_(SH.REC);
    var last = lastRecordOf_(sh, emp.id);
    var openToday = last && last.row[R.STATE] === '勤務中' && last.row[R.DATE] === today;
    var openOld = last && last.row[R.STATE] === '勤務中' && last.row[R.DATE] !== today;
    var missed = '';

    if (openOld) {
      // 前日以前の出勤が開いたまま → 退勤漏れとして閉じる
      sh.getRange(last.rowNo, R.STATE + 1).setValue('退勤漏れ');
      missed = last.row[R.DATE];
    }

    if (type === '出勤') {
      if (openToday) {
        return { ok: true, result: 'already', type: '出勤', name: emp.name, time: fmt_(last.row[R.IN], 'HH:mm') };
      }
      sh.appendRow([newId_(), today, emp.id, emp.name, now, '', '勤務中', '', '', '', '', '', '', '']);
      log_('出勤', emp.id, 'OK', fmt_(now, 'yyyy-MM-dd HH:mm:ss') + (missed ? ' 退勤漏れ:' + missed : ''));
      return { ok: true, result: 'done', type: '出勤', name: emp.name, time: fmt_(now, 'HH:mm'), missedOut: missed };
    }

    // 退勤
    if (openToday) {
      var inTime = last.row[R.IN];
      var calc = calc_(inTime, now, s);
      sh.getRange(last.rowNo, R.OUT + 1, 1, 4).setValues([[now, '完了', calc.work, calc.ot]]);
      log_('退勤', emp.id, 'OK', fmt_(now, 'yyyy-MM-dd HH:mm:ss'));
      return { ok: true, result: 'done', type: '退勤', name: emp.name, time: fmt_(now, 'HH:mm'),
        inTime: fmt_(inTime, 'HH:mm'), work: calc.work, missedOut: missed };
    }
    // 今日の出勤がない → 出勤漏れとして退勤だけ残す（管理者が出勤時刻を直す）
    sh.appendRow([newId_(), today, emp.id, emp.name, '', now, '出勤漏れ', '', '', '', '', '', '', '']);
    log_('退勤', emp.id, '出勤漏れ', fmt_(now, 'yyyy-MM-dd HH:mm:ss'));
    return { ok: true, result: 'done', type: '退勤', name: emp.name, time: fmt_(now, 'HH:mm'),
      missedIn: true, missedOut: missed };
  } finally {
    lock.releaseLock();
  }
}

/** その社員の一番新しい記録（下から最大3000行を見る）。取消は飛ばす。 */
function lastRecordOf_(sh, empId) {
  var lastRow = sh.getLastRow();
  if (lastRow < 2) return null;
  var n = Math.min(lastRow - 1, 3000);
  var start = lastRow - n + 1;
  var vals = sh.getRange(start, 1, n, REC_H.length).getValues();
  for (var i = vals.length - 1; i >= 0; i--) {
    if (String(vals[i][R.EMP]) === empId && vals[i][R.STATE] !== '取消') {
      return { rowNo: start + i, row: vals[i] };
    }
  }
  return null;
}

function recentRecordsOf_(sh, empId, n) {
  var lastRow = sh.getLastRow();
  if (lastRow < 2) return [];
  var m = Math.min(lastRow - 1, 3000);
  var start = lastRow - m + 1;
  var vals = sh.getRange(start, 1, m, REC_H.length).getValues();
  var out = [];
  for (var i = vals.length - 1; i >= 0 && out.length < n; i--) {
    if (String(vals[i][R.EMP]) === empId && vals[i][R.STATE] !== '取消') out.push(recToObj_(vals[i], start + i));
  }
  return out;
}

/* ============================== 計算 ============================== */

function readSettingsRaw_() {
  var sh = sheet_(SH.SET);
  var last = sh.getLastRow();
  var out = {};
  SETTINGS_DEFAULT.forEach(function (r) { out[r[0]] = r[1]; });
  if (last >= 2) {
    sh.getRange(2, 1, last - 1, 2).getDisplayValues().forEach(function (r) {
      if (r[0]) out[r[0]] = r[1];
    });
  }
  return out;
}

function readSettings_() {
  var raw = readSettingsRaw_();
  var st = String(raw['始業時刻']).match(/(\d{1,2}):(\d{2})/) || [0, 9, 0];
  return {
    startMin: Number(st[1]) * 60 + Number(st[2]),
    stdMin: num_(raw['所定労働時間(分)'], 480),
    breakMin: num_(raw['休憩(分)'], 60),
    breakAfter: num_(raw['休憩が入る拘束時間(分)'], 360),
    clampEarly: String(raw['始業前の出勤は始業から数える']).trim() !== 'いいえ',
    cutoffHour: num_(raw['日付の切替時刻'], 5)
  };
}

/** 実働と残業（分）。始業前の出勤は設定により始業から数える。 */
function calc_(inTime, outTime, s) {
  var start = inTime;
  if (s.clampEarly) {
    var startAt = atMinute_(fmt_(inTime, 'yyyy-MM-dd'), s.startMin);
    if (inTime < startAt) start = startAt;
  }
  var stay = Math.max(0, Math.floor((outTime - start) / 60000));
  var brk = stay > s.breakAfter ? s.breakMin : 0;
  var work = Math.max(0, stay - brk);
  return { work: work, ot: Math.max(0, work - s.stdMin) };
}

function bizDate_(d, s) {
  return fmt_(new Date(d.getTime() - s.cutoffHour * 3600000), 'yyyy-MM-dd');
}

/** 'yyyy-MM-dd' の 0時から m 分後（日本時間）の Date */
function atMinute_(ymd, m) {
  var p = ymd.split('-');
  var base = Date.UTC(Number(p[0]), Number(p[1]) - 1, Number(p[2])) - 9 * 3600000;
  return new Date(base + m * 60000);
}

/** 'yyyy-MM-dd HH:mm'（日本時間）→ Date */
function parseDt_(s) {
  var m = String(s || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})$/);
  if (!m) return null;
  return atMinute_(m[1] + '-' + m[2] + '-' + m[3], Number(m[4]) * 60 + Number(m[5]));
}

/* ============================== 管理：記録 ============================== */

function dt_(v) { return v instanceof Date ? fmt_(v, 'yyyy-MM-dd HH:mm') : ''; }

function recToObj_(r, rowNo) {
  return {
    id: String(r[R.ID]), date: String(r[R.DATE]), empId: String(r[R.EMP]), name: r[R.NAME],
    in: dt_(r[R.IN]), out: dt_(r[R.OUT]), state: r[R.STATE],
    work: r[R.WORK] === '' ? null : Number(r[R.WORK]),
    ot: r[R.OT] === '' ? null : Number(r[R.OT]), note: r[R.NOTE],
    origIn: dt_(r[R.ORIG_IN]), origOut: dt_(r[R.ORIG_OUT]), by: r[R.BY], row: rowNo
  };
}

function adminMonth_(req) {
  var month = String(req.month || '');
  if (!/^\d{4}-\d{2}$/.test(month)) return { ok: false, error: 'month' };
  var sh = sheet_(SH.REC);
  var last = sh.getLastRow();
  var recs = [];
  var other = [];
  if (last >= 2) {
    var vals = sh.getRange(2, 1, last - 1, REC_H.length).getValues();
    vals.forEach(function (r, i) {
      var d = String(r[R.DATE]);
      if (d.indexOf(month) === 0) recs.push(recToObj_(r, i + 2));
      else if (r[R.STATE] === '退勤漏れ' || r[R.STATE] === '出勤漏れ' || r[R.STATE] === '勤務中') other.push(recToObj_(r, i + 2));
    });
  }
  return { ok: true, month: month, records: recs, otherTodo: other, employees: readEmployees_() };
}

function findRecordRow_(sh, id) {
  var cell = sh.getRange('A:A').createTextFinder(String(id)).matchEntireCell(true).findNext();
  return cell ? cell.getRow() : 0;
}

function adminFix_(req, ses) {
  var reason = String(req.reason || '').trim();
  if (!reason) return { ok: false, error: 'reason_required' };
  var inT = parseDt_(req.in);
  var outT = req.out ? parseDt_(req.out) : null;
  if (!inT || (req.out && !outT)) return { ok: false, error: 'time_format' };
  if (outT && outT <= inT) return { ok: false, error: 'time_order' };

  var lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    var sh = sheet_(SH.REC);
    var rowNo = findRecordRow_(sh, req.id);
    if (!rowNo) return { ok: false, error: 'not_found' };
    var r = sh.getRange(rowNo, 1, 1, REC_H.length).getValues()[0];
    var s = readSettings_();
    // 最初の修正のときだけ元の時刻を残す
    if (!r[R.BY]) { r[R.ORIG_IN] = r[R.IN]; r[R.ORIG_OUT] = r[R.OUT]; }
    var calc = outT ? calc_(inT, outT, s) : null;
    r[R.DATE] = bizDate_(inT, s);
    r[R.IN] = inT;
    r[R.OUT] = outT || '';
    r[R.STATE] = outT ? '修正済' : '勤務中';
    r[R.WORK] = calc ? calc.work : '';
    r[R.OT] = calc ? calc.ot : '';
    r[R.NOTE] = appendNote_(r[R.NOTE], reason);
    r[R.BY] = ses.name;
    r[R.AT] = new Date();
    sh.getRange(rowNo, 1, 1, REC_H.length).setValues([r]);
    log_('修正', String(r[R.EMP]), 'OK', req.id + ' ' + req.in + '〜' + (req.out || '') + ' 理由:' + reason + ' by ' + ses.email);
    return { ok: true, record: recToObj_(r, rowNo) };
  } finally {
    lock.releaseLock();
  }
}

function adminAddRecord_(req, ses) {
  var reason = String(req.reason || '').trim();
  if (!reason) return { ok: false, error: 'reason_required' };
  var emp = findEmployeeById_(String(req.empId || '').toUpperCase());
  if (!emp) return { ok: false, error: 'not_found' };
  var inT = parseDt_(req.in), outT = parseDt_(req.out);
  if (!inT || !outT) return { ok: false, error: 'time_format' };
  if (outT <= inT) return { ok: false, error: 'time_order' };
  var s = readSettings_();
  var calc = calc_(inT, outT, s);
  var lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    sheet_(SH.REC).appendRow([newId_(), bizDate_(inT, s), emp.id, emp.name, inT, outT, '手入力', calc.work, calc.ot,
      reason, '', '', ses.name, new Date()]);
    log_('手入力', emp.id, 'OK', req.in + '〜' + req.out + ' 理由:' + reason + ' by ' + ses.email);
    return { ok: true };
  } finally {
    lock.releaseLock();
  }
}

function adminCancel_(req, ses) {
  var reason = String(req.reason || '').trim();
  if (!reason) return { ok: false, error: 'reason_required' };
  var lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    var sh = sheet_(SH.REC);
    var rowNo = findRecordRow_(sh, req.id);
    if (!rowNo) return { ok: false, error: 'not_found' };
    var r = sh.getRange(rowNo, 1, 1, REC_H.length).getValues()[0];
    r[R.STATE] = '取消';
    r[R.NOTE] = appendNote_(r[R.NOTE], '取消:' + reason);
    r[R.BY] = ses.name;
    r[R.AT] = new Date();
    sh.getRange(rowNo, 1, 1, REC_H.length).setValues([r]);
    log_('取消', String(r[R.EMP]), 'OK', req.id + ' 理由:' + reason + ' by ' + ses.email);
    return { ok: true };
  } finally {
    lock.releaseLock();
  }
}

function appendNote_(old, add) {
  var stamp = fmt_(new Date(), 'MM/dd') + ' ' + add;
  return old ? old + ' / ' + stamp : stamp;
}

/* ============================== 管理：社員・設定 ============================== */

function readEmployees_() {
  var sh = sheet_(SH.EMP);
  var last = sh.getLastRow();
  if (last < 2) return [];
  return sh.getRange(2, 1, last - 1, EMP_H.length).getValues().filter(function (r) {
    return r[E.ID];
  }).map(function (r) {
    return { id: String(r[E.ID]), name: r[E.NAME], roma: r[E.ROMA], dept: r[E.DEPT],
      state: r[E.STATE], email: r[E.MAIL], memo: r[E.MEMO] };
  });
}

function empRows_() {
  var sh = sheet_(SH.EMP);
  var last = sh.getLastRow();
  return last < 2 ? [] : sh.getRange(2, 1, last - 1, EMP_H.length).getValues();
}

function toEmp_(r, i) {
  return { row: i + 2, id: String(r[E.ID]), name: r[E.NAME], state: r[E.STATE], email: String(r[E.MAIL]).toLowerCase() };
}

function findEmployeeById_(id) {
  var vals = empRows_();
  for (var i = 0; i < vals.length; i++) if (String(vals[i][E.ID]).toUpperCase() === id) return toEmp_(vals[i], i);
  return null;
}

/** メールで社員を探す（在籍を優先） */
function findEmployeeByMail_(email) {
  email = String(email).toLowerCase();
  var vals = empRows_();
  var hit = null;
  for (var i = 0; i < vals.length; i++) {
    if (String(vals[i][E.MAIL]).trim().toLowerCase() === email) {
      hit = toEmp_(vals[i], i);
      if (hit.state === '在籍') return hit;
    }
  }
  return hit;
}

function adminSaveEmployee_(req, ses) {
  var e = req.employee || {};
  var name = String(e.name || '').trim();
  var mail = String(e.email || '').trim().toLowerCase();
  if (!name) return { ok: false, error: 'name_required' };
  if (!/^[^@\s]+@[^@\s]+$/.test(mail)) return { ok: false, error: 'email_required' };
  var state = e.state === '退職' ? '退職' : '在籍';
  var lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    var sh = sheet_(SH.EMP);
    var dup = findEmployeeByMail_(mail);
    if (dup && dup.state === '在籍' && dup.id !== String(e.id || '').toUpperCase() && state === '在籍') {
      return { ok: false, error: 'email_used', id: dup.id };
    }
    if (e.id) {
      var emp = findEmployeeById_(String(e.id).toUpperCase());
      if (!emp) return { ok: false, error: 'not_found' };
      sh.getRange(emp.row, E.NAME + 1, 1, 5).setValues([[name, e.roma || '', e.dept || '', state, mail]]);
      sh.getRange(emp.row, E.MEMO + 1).setValue(e.memo || '');
      log_('社員更新', emp.id, 'OK', name + ' ' + state + ' by ' + ses.email);
      return { ok: true, id: emp.id };
    }
    // 番号は使い回さない：これまでの最大番号＋1
    var max = 0;
    empRows_().forEach(function (r) {
      var m = String(r[E.ID]).match(/^E(\d+)$/);
      if (m) max = Math.max(max, Number(m[1]));
    });
    var id = 'E' + ('000' + (max + 1)).slice(-4);
    sh.appendRow([id, name, e.roma || '', e.dept || '', '在籍', mail, fmt_(new Date(), 'yyyy-MM-dd'), e.memo || '']);
    log_('社員追加', id, 'OK', name + ' ' + mail + ' by ' + ses.email);
    return { ok: true, id: id };
  } finally {
    lock.releaseLock();
  }
}

function adminSaveSettings_(req, ses) {
  var input = req.settings || {};
  if ('管理者メール' in input && !isInList_(ses.email, input['管理者メール'])) {
    return { ok: false, error: 'self_admin' }; // 自分を管理者から外して締め出されるのを防ぐ
  }
  var sh = sheet_(SH.SET);
  var last = sh.getLastRow();
  var keys = last >= 2 ? sh.getRange(2, 1, last - 1, 1).getValues().map(function (r) { return r[0]; }) : [];
  SETTINGS_DEFAULT.forEach(function (d) {
    if (!(d[0] in input)) return;
    var v = String(input[d[0]]).trim();
    var i = keys.indexOf(d[0]);
    if (i >= 0) sh.getRange(i + 2, 2).setNumberFormat('@').setValue(v);
    else { sh.appendRow([d[0], v, d[2]]); keys.push(d[0]); }
  });
  log_('設定変更', ses.email, 'OK', JSON.stringify(input));
  return { ok: true, settings: readSettingsRaw_() };
}

function isInList_(email, list) {
  return String(list).toLowerCase().split(/[,、\s]+/).indexOf(String(email).toLowerCase()) >= 0;
}

/* ============================== 共通 ============================== */

function sheet_(name) {
  var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(name);
  if (!sh) throw new Error('シート「' + name + '」がありません。setup() を実行してください');
  return sh;
}

function log_(op, who, result, detail) {
  try {
    var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SH.LOG);
    if (sh) sh.appendRow([new Date(), op, who || '', result, detail || '']);
  } catch (e) { /* ログ失敗で本処理を止めない */ }
}

function json_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}

function fmt_(d, f) { return Utilities.formatDate(d, TZ, f); }
function num_(v, def) { var n = Number(v); return isFinite(n) && String(v).trim() !== '' ? n : def; }

function rand_(n) {
  var s = '';
  while (s.length < n) s += Utilities.getUuid().replace(/-/g, '');
  return s.slice(0, n);
}

function newId_() { return 'R' + Date.now().toString(36).toUpperCase() + rand_(4).toUpperCase(); }

function sign_(v) {
  var secret = PropertiesService.getScriptProperties().getProperty('SECRET');
  if (!secret) throw new Error('setup() が未実行です');
  return Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(v, secret));
}
