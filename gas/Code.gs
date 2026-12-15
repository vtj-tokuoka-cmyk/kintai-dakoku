/**
 * 勤怠打刻システム ― バックエンド（Apps Script＋スプレッドシート）
 *
 * 画面は GitHub Pages（docs/）。ここは JSON を返す API だけ。
 * 本人確認は「社員ID＋暗証番号（4桁）」。新しい社員の暗証番号は初期値 1111 で、最初のログインで本人が自分の番号に変える。
 * 新しいスプレッドシートに「拡張機能 → Apps Script」で貼り、setup() を1回実行する。
 *
 * 旧QR打刻からの主な改善
 *  - 出勤／退勤をボタンで選ぶ（切替式でないので、押し忘れても次の打刻がずれない）
 *  - 日付が変わったら前日の「勤務中」を「退勤漏れ」にして、管理画面に一覧で出す
 *  - 出勤を押し忘れて退勤だけ押した日は「出勤漏れ」として残す
 *  - 本人確認は社員ID＋暗証番号（QR画像やURLだけでは打刻できない）。5回間違えると15分ロック
 *  - 実働・残業を退勤時に計算して保存（月の切替作業は不要）
 *  - 修正は理由必須・元の時刻と修正者を残す。削除はせず「取消」
 *  - 同時打刻は LockService で順番に処理
 */

var TZ = 'Asia/Tokyo';
var SH = { EMP: '社員', REC: '打刻記録', SET: '設定', LOG: '操作ログ', REQ: '修正依頼' };

// 社員からの打刻修正の依頼
var REQ_H = ['依頼ID', '依頼日時', '社員ID', '氏名', '対象日', '記録ID', '希望の出勤', '希望の退勤', '理由', '状態', '対応者', '対応日時', '対応メモ'];
var Q = { ID: 0, AT: 1, EMP: 2, NAME: 3, DATE: 4, REC: 5, IN: 6, OUT: 7, REASON: 8, STATE: 9, BY: 10, DONE: 11, NOTE: 12 };

var EMP_H = ['社員ID', '氏名', 'ローマ字', '所属', '状態', 'メール', '登録日', 'メモ',
  '暗証番号(暗号化)', '失敗回数', 'ロック解除'];
var E = { ID: 0, NAME: 1, ROMA: 2, DEPT: 3, STATE: 4, MAIL: 5, CREATED: 6, MEMO: 7, PIN: 8, FAIL: 9, LOCK: 10 };

var REC_H = ['記録ID', '日付', '社員ID', '氏名', '出勤', '退勤', '状態', '実働(分)', '残業(分)',
  '備考', '元の出勤', '元の退勤', '修正者', '修正日時'];
var R = { ID: 0, DATE: 1, EMP: 2, NAME: 3, IN: 4, OUT: 5, STATE: 6, WORK: 7, OT: 8,
  NOTE: 9, ORIG_IN: 10, ORIG_OUT: 11, BY: 12, AT: 13 };

var LOG_H = ['日時', '操作', '社員ID', '結果', '詳細'];

var SETTINGS_DEFAULT = [
  ['始業時刻', '9:00', '所定の始業時刻（例 9:00）'],
  ['所定労働時間(分)', '480', 'これを超えた実働が残業（480＝8時間）'],
  ['休憩(分)', '60', '拘束時間が下の時間を超えた日に引く休憩'],
  ['休憩が入る拘束時間(分)', '360', 'これを超えたら休憩を引く（360＝6時間）'],
  ['始業前の出勤は始業から数える', 'はい', 'はい／いいえ。早出は申請制のため既定は「はい」'],
  ['日付の切替時刻', '5', 'この時刻（時）より前の打刻は前日扱い'],
  ['管理者の社員ID', 'K01', '管理画面に入れる人。カンマ区切り（例 K01,E05）']
];

var SESSION_DAYS_STAFF = 30;
var SESSION_HOURS_ADMIN = 8;
var MAX_FAIL = 5;          // この回数間違えたら
var LOCK_MIN = 15;         // この分数ロック
var PIN_INIT = '1111';     // 新規登録・初期化したときの暗証番号（最初のログインで本人が変える）
var RENEW_DAYS = 15;       // 社員のログインは残りがこの日数を切ったら自動で延ばす（使っている間は切れない）
var DOUBLE_OUT_MIN = 10;   // 退勤してからこの分数以内の「退勤」は押し直しとみなす（出勤漏れの行を作らない）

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
  if (a === 'changePin') return changePin_(req, ses);
  if (a === 'myMonth') return myMonth_(req, ses);
  if (a === 'request') return request_(req, ses);
  if (a === 'cancelRequest') return cancelRequest_(req, ses);
  if (a === 'punch') {
    if (isInitialPin_(ses.emp)) return { ok: false, error: 'pin_change' };   // 初期の 1111 のままでは打刻させない
    return punch_(req, ses);
  }

  if (!ses.admin || !isAdmin_(ses.id)) return { ok: false, error: 'forbidden' };
  switch (a) {
    case 'month': return adminMonth_(req);
    case 'fix': return adminFix_(req, ses);
    case 'addRecord': return adminAddRecord_(req, ses);
    case 'cancelRecord': return adminCancel_(req, ses);
    case 'employees': return { ok: true, employees: readEmployees_() };
    case 'saveEmployee': return adminSaveEmployee_(req, ses);
    case 'issuePin': return adminIssuePin_(req, ses);
    case 'requests': return { ok: true, requests: readRequests_(null, 200) };
    case 'resolveRequest': return adminResolve_(req, ses);
    case 'getSettings': return { ok: true, settings: readSettingsRaw_(), links: links_() };
    case 'saveSettings': return adminSaveSettings_(req, ses);
  }
  return { ok: false, error: 'unknown_action' };
}

/* ============================== 初期設定 ============================== */

/**
 * 新しいスプレッドシートで1回だけ実行。
 * 最初の管理者 K01 を作り、暗証番号を実行ログに表示する（この1回だけ）。
 */
function setup() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  if (ss.setSpreadsheetTimeZone) ss.setSpreadsheetTimeZone(TZ);   // シートの表示も日本時間にそろえる
  var emp = ensureSheet_(ss, SH.EMP, EMP_H);
  emp.getRange('A:A').setNumberFormat('@');
  emp.getRange('I:I').setNumberFormat('@');
  var rec = ensureSheet_(ss, SH.REC, REC_H);
  rec.getRange('B:C').setNumberFormat('@');
  rec.getRange('E:F').setNumberFormat('yyyy/mm/dd hh:mm:ss');
  rec.getRange('K:L').setNumberFormat('yyyy/mm/dd hh:mm:ss');
  rec.getRange('N:N').setNumberFormat('yyyy/mm/dd hh:mm:ss');

  var set = ensureSheet_(ss, SH.SET, ['項目', '値', '説明']);
  if (set.getLastRow() < 2) {
    set.getRange(2, 1, SETTINGS_DEFAULT.length, 3).setNumberFormat('@').setValues(SETTINGS_DEFAULT);
  }
  ensureSheet_(ss, SH.LOG, LOG_H);
  ensureSheet_(ss, SH.REQ, REQ_H);
  var first = ss.getSheetByName('シート1') || ss.getSheetByName('Sheet1');
  if (first && ss.getSheets().length > 1 && first.getLastRow() === 0) ss.deleteSheet(first);

  var p = PropertiesService.getScriptProperties();
  if (!p.getProperty('SECRET')) p.setProperty('SECRET', rand_(40));

  var msg;
  if (emp.getLastRow() < 2) {
    var pin = PIN_INIT;
    emp.appendRow(['K01', '管理者', '', '', '在籍', '', fmt_(new Date(), 'yyyy-MM-dd'), '最初の管理者（氏名は管理画面で直す）',
      pinHash_('K01', pin), 0, '']);
    msg = '準備できました。管理画面に 社員ID「K01」 暗証番号「' + pin + '」 で入れます。' +
      '最初のログインで自分の4桁の番号に変えてください。';
  } else {
    msg = 'シートは準備済みです（社員がいるので管理者は作りませんでした）。';
  }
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
 * 社員ID＋暗証番号を確かめて、この API 用のセッションを発行する。
 * 社員は30日、管理者モードは8時間有効。5回間違えると15分ロック。
 */
function login_(req) {
  var id = String(req.id || '').trim().toUpperCase();
  var pin = String(req.pin || '').trim();
  if (!id || !pin) return { ok: false, error: 'login_failed' };

  var lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    var emp = findEmployeeById_(id);
    if (!emp) { log_('ログイン', id, 'NG', '社員IDなし'); return { ok: false, error: 'login_failed' }; }
    var sh = sheet_(SH.EMP);
    var now = Date.now();
    if (emp.lockUntil && emp.lockUntil > now) {
      log_('ログイン', id, 'NG', 'ロック中');
      return { ok: false, error: 'locked', minutes: Math.ceil((emp.lockUntil - now) / 60000) };
    }
    if (!emp.pin || emp.pin !== pinHash_(id, pin)) {
      var fails = emp.fails + 1;
      if (fails >= MAX_FAIL) {
        sh.getRange(emp.row, E.FAIL + 1, 1, 2).setValues([[0, new Date(now + LOCK_MIN * 60000)]]);
        log_('ログイン', id, 'NG', '暗証番号違い→' + LOCK_MIN + '分ロック');
        return { ok: false, error: 'locked', minutes: LOCK_MIN };
      }
      sh.getRange(emp.row, E.FAIL + 1, 1, 2).setValues([[fails, '']]);
      log_('ログイン', id, 'NG', '暗証番号違い ' + fails + '回目');
      return { ok: false, error: 'login_failed', left: MAX_FAIL - fails };
    }
    if (emp.fails || emp.lockUntil) sh.getRange(emp.row, E.FAIL + 1, 1, 2).setValues([[0, '']]);
    if (emp.state !== '在籍') { log_('ログイン', id, 'NG', '状態=' + emp.state); return { ok: false, error: 'retired' }; }

    // mode: 'admin'＝管理画面から／'auto'＝打刻画面から（管理者IDなら管理者として入れる）
    var wantAdmin = req.mode === 'admin' || (req.mode === 'auto' && isAdmin_(id));
    if (wantAdmin && !isAdmin_(id)) { log_('管理ログイン', id, 'NG', '管理者でない'); return { ok: false, error: 'forbidden' }; }
    log_(wantAdmin ? '管理ログイン' : 'ログイン', id, 'OK', '');
    var ttl = wantAdmin ? SESSION_HOURS_ADMIN * 3600000 : SESSION_DAYS_STAFF * 86400000;
    var out = { ok: true, token: issue_(emp, wantAdmin, ttl), id: id, name: emp.name, admin: wantAdmin, mustChange: isInitialPin_(emp) };
    // 管理者を兼ねる社員が自分の打刻もできるよう、打刻用（30日）も一緒に返す
    if (wantAdmin) out.staffToken = issue_(emp, false, SESSION_DAYS_STAFF * 86400000);
    return out;
  } finally {
    lock.releaseLock();
  }
}

/** 暗証番号はそのまま保存しない（社員ID＋秘密の鍵で HMAC） */
function pinHash_(id, pin) {
  return 'h1:' + sign_('pin\t' + id + '\t' + pin);
}

function isInitialPin_(emp) {
  return !!emp.pin && emp.pin === pinHash_(emp.id, PIN_INIT);
}

/** 本人が暗証番号を変える（4桁・1111 以外）。変えたら新しいトークンを返す（古いスマホのログインは切れる） */
function changePin_(req, ses) {
  var cur = String(req.current || '').trim(), pin = String(req.pin || '').trim();
  if (!/^\d{4}$/.test(pin)) return { ok: false, error: 'pin_format' };
  if (pin === PIN_INIT) return { ok: false, error: 'pin_same_init' };
  var lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    var emp = findEmployeeById_(ses.id);
    if (!emp || emp.pin !== pinHash_(emp.id, cur)) return { ok: false, error: 'pin_current' };
    var h = pinHash_(emp.id, pin);
    sheet_(SH.EMP).getRange(emp.row, E.PIN + 1, 1, 3).setValues([[h, 0, '']]);
    emp.pin = h;
    log_('暗証番号変更', emp.id, 'OK', '本人');
    var ttl = ses.admin ? SESSION_HOURS_ADMIN * 3600000 : SESSION_DAYS_STAFF * 86400000;
    return { ok: true, token: issue_(emp, ses.admin, ttl) };
  } finally {
    lock.releaseLock();
  }
}

/** 設定画面に出すリンク（シートと Apps Script の場所はここで分かる） */
function links_() {
  return { sheet: SpreadsheetApp.getActiveSpreadsheet().getUrl(),
    script: 'https://script.google.com/home/projects/' + ScriptApp.getScriptId() + '/edit' };
}

/** トークン：社員ID・氏名・種別・期限・暗証番号の指紋。暗証番号を再発行すると古いトークンは無効になる */
function issue_(emp, admin, ttl) {
  var body = [emp.id, emp.name, admin ? 'A' : 'S', Date.now() + ttl, String(emp.pin).slice(-8)].join('\t');
  var payload = Utilities.base64EncodeWebSafe(body, Utilities.Charset.UTF_8);
  return payload + '.' + sign_(payload);
}

function checkSession_(token) {
  if (!token) return null;
  var parts = String(token).split('.');
  if (parts.length !== 2 || sign_(parts[0]) !== parts[1]) return null;
  var b = Utilities.newBlob(Utilities.base64DecodeWebSafe(parts[0])).getDataAsString('UTF-8').split('\t');
  if (Number(b[3]) < Date.now()) return null;
  var emp = findEmployeeById_(b[0]);
  if (!emp || String(emp.pin).slice(-8) !== b[4]) return null;   // 再発行・削除で無効
  return { id: b[0], name: emp.name, admin: b[2] === 'A', emp: emp, exp: Number(b[3]) };
}

function isAdmin_(id) {
  return adminList_().indexOf(String(id).toUpperCase()) >= 0;
}

/** 管理者の社員ID（大文字）の一覧 */
function adminList_() {
  return String(readSettingsRaw_()['管理者の社員ID'] || '').toUpperCase().split(/[,、\s]+/).filter(String);
}

function isInList_(id, list) {
  return String(list).toUpperCase().split(/[,、\s]+/).indexOf(String(id).toUpperCase()) >= 0;
}

/* ============================== 打刻 ============================== */

/** スマホ画面用：自分の名前・今日の状態・直近の記録 */
function me_(ses) {
  var emp = ses.emp;
  if (emp.state !== '在籍') return { ok: false, error: 'retired' };
  var out = meOf_(emp, readSettings_());
  // 使っている間はログインが切れないよう、残りが少なくなったら延ばす（社員のみ）
  if (!ses.admin && ses.exp - Date.now() < RENEW_DAYS * 86400000) out.token = issue_(emp, false, SESSION_DAYS_STAFF * 86400000);
  return out;
}

function meOf_(emp, s) {
  var today = bizDate_(new Date(), s);
  var recent = recentRecordsOf_(sheet_(SH.REC), emp.id, 10);
  recent.forEach(function (r) { staleToMiss_(r, today); });
  // 新しい時刻の順に並べる（手入力や承認で足した古い日の記録が先頭に来ないように）
  recent.sort(function (a, b) { var x = a.in || a.out, y = b.in || b.out; return x < y ? 1 : x > y ? -1 : b.row - a.row; });
  var open = recent.filter(function (r) { return r.state === '勤務中' && r.date === today; })[0] || null;
  // 今日いちばん最後に退勤した記録（「退勤済み」の表示と、押し直しの確認に使う）
  var done = recent.filter(function (r) { return r.date === today && r.out; })[0] || null;
  return { ok: true, id: emp.id, name: emp.name, mustChange: isInitialPin_(emp), admin: isAdmin_(emp.id), today: today,
    working: !!open, openIn: open ? open.in.slice(11) : '', doneOut: done ? done.out.slice(11) : '', recent: recent };
}

/** 前の日から「勤務中」のままの記録は、本人には「退勤漏れ」と見せる（シートは次の打刻で書き換わる） */
function staleToMiss_(r, today) {
  if (r.state === '勤務中' && r.date < today) r.state = '退勤漏れ';
  return r;
}

function punch_(req, ses) {
  var type = req.type;
  if (type !== '出勤' && type !== '退勤') return { ok: false, error: 'bad_request' };

  var lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    var emp = findEmployeeById_(ses.id);
    if (!emp) return { ok: false, error: 'auth' };
    if (emp.state !== '在籍') return { ok: false, error: 'retired' };

    var s = readSettings_();
    var now = new Date();
    var today = bizDate_(now, s);
    var sh = sheet_(SH.REC);
    // この社員の新しいほうの記録を中身で見る（管理者の手入力や承認で、行の並びは日付の順と限らない）
    var open = null, lastOut = null, missed = '';
    rowsOf_(sh, emp.id, 40).forEach(function (x) {
      var st = x.row[R.STATE], d = x.row[R.DATE];
      if (st === '勤務中' && d === today) {
        if (!open) open = x;   // 今日の出勤が開いている
      } else if (st === '勤務中') {
        // 前日以前の出勤が開いたまま → 退勤漏れとして閉じる
        sh.getRange(x.rowNo, R.STATE + 1).setValue('退勤漏れ');
        if (d > missed) missed = d;
      }
      // 今日いちばん遅い退勤（押し直しの判定に使う）
      if (d === today && x.row[R.OUT] instanceof Date && (!lastOut || x.row[R.OUT].getTime() > lastOut.getTime())) lastOut = x.row[R.OUT];
    });
    var openToday = !!open, last = open;

    var res;
    if (type === '出勤') {
      if (openToday) {
        res = { ok: true, result: 'already', type: '出勤', name: emp.name, time: fmt_(last.row[R.IN], 'HH:mm') };
      } else {
        sh.appendRow([newId_(), today, emp.id, emp.name, now, '', '勤務中', '', '', '', '', '', '', '']);
        log_('出勤', emp.id, 'OK', fmt_(now, 'yyyy-MM-dd HH:mm:ss') + (missed ? ' 退勤漏れ:' + missed : ''));
        res = { ok: true, result: 'done', type: '出勤', name: emp.name, time: fmt_(now, 'HH:mm'), missedOut: missed };
      }
    } else if (openToday) {
      // 退勤
      var inTime = last.row[R.IN];
      var calc = calc_(inTime, now, s);
      sh.getRange(last.rowNo, R.OUT + 1, 1, 4).setValues([[now, '完了', calc.work, calc.ot]]);
      log_('退勤', emp.id, 'OK', fmt_(now, 'yyyy-MM-dd HH:mm:ss'));
      res = { ok: true, result: 'done', type: '退勤', name: emp.name, time: fmt_(now, 'HH:mm'),
        inTime: fmt_(inTime, 'HH:mm'), work: calc.work, missedOut: missed };
    } else if (lastOut && now.getTime() - lastOut.getTime() < DOUBLE_OUT_MIN * 60000) {
      // 退勤した直後の押し直し（電波が悪くて2回押した等）→ 出勤漏れの行を増やさない
      res = { ok: true, result: 'already', type: '退勤', name: emp.name, time: fmt_(lastOut, 'HH:mm') };
    } else {
      // 今日の出勤がない → 出勤漏れとして退勤だけ残す（本人の依頼か管理者の修正で出勤時刻を入れる）
      sh.appendRow([newId_(), today, emp.id, emp.name, '', now, '出勤漏れ', '', '', '', '', '', '', '']);
      log_('退勤', emp.id, '出勤漏れ', fmt_(now, 'yyyy-MM-dd HH:mm:ss'));
      res = { ok: true, result: 'done', type: '退勤', name: emp.name, time: fmt_(now, 'HH:mm'),
        missedIn: true, missedOut: missed };
    }
    res.me = meOf_(emp, s);   // 画面の更新用（もう一度問い合わせなくて済む）
    return res;
  } finally {
    lock.releaseLock();
  }
}

/** その社員の記録を、下の行から最大 n 件（シートは下から最大3000行を見る）。取消は飛ばす。日付は 'yyyy-MM-dd' にそろえる */
function rowsOf_(sh, empId, n) {
  var lastRow = sh.getLastRow();
  if (lastRow < 2) return [];
  var m = Math.min(lastRow - 1, 3000);
  var start = lastRow - m + 1;
  var vals = sh.getRange(start, 1, m, REC_H.length).getValues(), out = [];
  for (var i = vals.length - 1; i >= 0 && out.length < n; i--) {
    if (String(vals[i][R.EMP]) === empId && vals[i][R.STATE] !== '取消') {
      vals[i][R.DATE] = ymd_(vals[i][R.DATE]);
      out.push({ rowNo: start + i, row: vals[i] });
    }
  }
  return out;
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
  if (s.clampEarly && fmt_(inTime, 'yyyy-MM-dd') === bizDate_(inTime, s)) {
    // 切替時刻より前（深夜）の出勤は前日の勤務の続きなので、始業には合わせない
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

/** 日付のセル → 'yyyy-MM-dd'。スプレッドシートは '2026-12-15' と書くと日付型に変えてしまうので、読むときにそろえる */
function ymd_(v) { return v instanceof Date ? fmt_(v, 'yyyy-MM-dd') : String(v === null || v === undefined ? '' : v); }

function recToObj_(r, rowNo) {
  return {
    id: String(r[R.ID]), date: ymd_(r[R.DATE]), empId: String(r[R.EMP]), name: r[R.NAME],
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
  var pend = readRequests_(null, 500).filter(function (q) { return q.state === '未対応'; });
  var want = {};
  pend.forEach(function (q) { if (q.recordId) want[q.recordId] = q; });
  if (last >= 2) {
    var vals = sh.getRange(2, 1, last - 1, REC_H.length).getValues();
    vals.forEach(function (r, i) {
      var d = ymd_(r[R.DATE]);
      if (d.indexOf(month) === 0) recs.push(recToObj_(r, i + 2));
      else if (r[R.STATE] === '退勤漏れ' || r[R.STATE] === '出勤漏れ' || r[R.STATE] === '勤務中') other.push(recToObj_(r, i + 2));
      var q = want[String(r[R.ID])];
      if (q) q.cur = recToObj_(r, i + 2);   // 依頼の対象になっている今の記録（別の月でも見えるように）
    });
  }
  return { ok: true, month: month, today: bizDate_(new Date(), readSettings_()), records: recs, otherTodo: other,
    employees: readEmployees_(), pendingRequests: pend };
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
    log_('修正', String(r[R.EMP]), 'OK', req.id + ' ' + req.in + '〜' + (req.out || '') + ' 理由:' + reason + ' by ' + ses.id);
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
    log_('手入力', emp.id, 'OK', req.in + '〜' + req.out + ' 理由:' + reason + ' by ' + ses.id);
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
    log_('取消', String(r[R.EMP]), 'OK', req.id + ' 理由:' + reason + ' by ' + ses.id);
    return { ok: true };
  } finally {
    lock.releaseLock();
  }
}

/* ============================== 社員：月の記録・修正の依頼 ============================== */

function reqSheet_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  return ss.getSheetByName(SH.REQ) || ensureSheet_(ss, SH.REQ, REQ_H);
}

function cellStr_(v, f) { return v instanceof Date ? fmt_(v, f) : String(v === null || v === undefined ? '' : v); }

function reqToObj_(r, rowNo) {
  return { id: String(r[Q.ID]), at: cellStr_(r[Q.AT], 'yyyy-MM-dd HH:mm'), empId: String(r[Q.EMP]), name: r[Q.NAME],
    date: cellStr_(r[Q.DATE], 'yyyy-MM-dd'), recordId: String(r[Q.REC] || ''),
    in: cellStr_(r[Q.IN], 'yyyy-MM-dd HH:mm'), out: cellStr_(r[Q.OUT], 'yyyy-MM-dd HH:mm'),
    reason: r[Q.REASON], state: r[Q.STATE], by: r[Q.BY], done: cellStr_(r[Q.DONE], 'yyyy-MM-dd HH:mm'), note: r[Q.NOTE], row: rowNo };
}

/** 依頼の一覧（新しい順）。empId を渡すとその人の分だけ */
function readRequests_(empId, n) {
  var sh = reqSheet_(), last = sh.getLastRow();
  if (last < 2) return [];
  var vals = sh.getRange(2, 1, last - 1, REQ_H.length).getValues(), out = [];
  for (var i = vals.length - 1; i >= 0 && out.length < n; i--) {
    if (!vals[i][Q.ID]) continue;
    if (empId && String(vals[i][Q.EMP]) !== empId) continue;
    out.push(reqToObj_(vals[i], i + 2));
  }
  return out;
}

/** 社員：自分の1か月分の記録・合計・依頼 */
function myMonth_(req, ses) {
  var month = String(req.month || '');
  if (!/^\d{4}-\d{2}$/.test(month)) return { ok: false, error: 'month' };
  var sh = sheet_(SH.REC), last = sh.getLastRow(), recs = [];
  if (last >= 2) {
    sh.getRange(2, 1, last - 1, REC_H.length).getValues().forEach(function (r, i) {
      if (String(r[R.EMP]) === ses.id && ymd_(r[R.DATE]).indexOf(month) === 0 && r[R.STATE] !== '取消') recs.push(recToObj_(r, i + 2));
    });
  }
  var days = {}, work = 0, ot = 0, miss = 0;
  var today = bizDate_(new Date(), readSettings_());
  recs.forEach(function (r) {
    staleToMiss_(r, today);
    days[r.date] = 1;
    if (r.work !== null) work += r.work;
    if (r.ot !== null) ot += r.ot;
    if (r.state === '退勤漏れ' || r.state === '出勤漏れ') miss++;
  });
  var reqs = readRequests_(ses.id, 300).filter(function (q) { return q.date.indexOf(month) === 0 && q.state !== '取下げ'; });
  return { ok: true, month: month, today: today, records: recs, requests: reqs,
    totals: { days: Object.keys(days).length, work: work, ot: ot, miss: miss } };
}

/** 社員：打刻の修正を依頼する。in/out は 'HH:mm'。退勤が出勤より前なら翌日扱い */
function request_(req, ses) {
  var date = String(req.date || ''), reason = String(req.reason || '').trim();
  var tin = String(req.in || '').trim(), tout = String(req.out || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { ok: false, error: 'bad_request' };
  if (!reason) return { ok: false, error: 'reason_required' };
  if (!/^\d{1,2}:\d{2}$/.test(tin) || (tout && !/^\d{1,2}:\d{2}$/.test(tout))) return { ok: false, error: 'time_format' };
  var s = readSettings_(), today = bizDate_(new Date(), s);
  if (date > today) return { ok: false, error: 'future_date' };
  if (date < fmt_(new Date(Date.now() - 62 * 86400000), 'yyyy-MM-dd')) return { ok: false, error: 'too_old' };
  var recId = String(req.recordId || ''), rec = null;
  if (recId) {
    var rs = sheet_(SH.REC), row = findRecordRow_(rs, recId);
    if (row) rec = rs.getRange(row, 1, 1, REC_H.length).getValues()[0];
    if (!rec || String(rec[R.EMP]) !== ses.id || rec[R.STATE] === '取消') return { ok: false, error: 'not_found' };
  }
  // 退勤なしで依頼できるのは、いま勤務中の記録の「出勤だけ直したい」とき
  var working = rec && rec[R.STATE] === '勤務中' && ymd_(rec[R.DATE]) === today;
  if (!tout && !working) return { ok: false, error: 'out_required' };
  var inT = parseDt_(date + ' ' + tin), outT = tout ? parseDt_(date + ' ' + tout) : null;
  if (!inT || (tout && !outT)) return { ok: false, error: 'time_format' };
  if (outT && outT <= inT) outT = new Date(outT.getTime() + 86400000);   // 夜勤：翌日の退勤
  if (inT.getTime() > Date.now() || (outT && outT.getTime() > Date.now())) return { ok: false, error: 'future_date' };
  var lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    var dup = readRequests_(ses.id, 300).some(function (q) { return q.state === '未対応' && q.date === date && q.recordId === recId; });
    if (dup) return { ok: false, error: 'already_requested' };
    var sh = reqSheet_(), id = 'Q' + Date.now().toString(36).toUpperCase() + rand_(3).toUpperCase();
    sh.appendRow([id, fmt_(new Date(), 'yyyy-MM-dd HH:mm'), ses.id, ses.name, date, recId, dt_(inT), dt_(outT), reason, '未対応', '', '', '']);
    sh.getRange(sh.getLastRow(), 1, 1, REQ_H.length).setNumberFormat('@');
    sh.getRange(sh.getLastRow(), 1, 1, REQ_H.length).setValues([[id, fmt_(new Date(), 'yyyy-MM-dd HH:mm'), ses.id, ses.name, date, recId, dt_(inT), dt_(outT), reason, '未対応', '', '', '']]);
    log_('修正依頼', ses.id, 'OK', date + ' ' + dt_(inT) + '〜' + dt_(outT) + ' 理由:' + reason);
    return { ok: true, id: id };
  } finally {
    lock.releaseLock();
  }
}

/** 社員：まだ対応されていない自分の依頼を取り下げる */
function cancelRequest_(req, ses) {
  var lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    var sh = reqSheet_(), row = req.id ? findRecordRow_(sh, req.id) : 0;
    if (!row) return { ok: false, error: 'not_found' };
    var q = reqToObj_(sh.getRange(row, 1, 1, REQ_H.length).getValues()[0], row);
    if (q.empId !== ses.id) return { ok: false, error: 'not_found' };
    if (q.state !== '未対応') return { ok: false, error: 'already_done' };
    sh.getRange(row, Q.STATE + 1, 1, 4).setNumberFormat('@')
      .setValues([['取下げ', ses.name, fmt_(new Date(), 'yyyy-MM-dd HH:mm'), '本人が取り下げ']]);
    log_('依頼取下げ', ses.id, 'OK', q.id + ' ' + q.date);
    return { ok: true };
  } finally {
    lock.releaseLock();
  }
}

/** 管理：依頼を承認（記録に反映）または却下 */
function adminResolve_(req, ses) {
  var sh = reqSheet_(), row = findRecordRow_(sh, req.id);
  if (!row) return { ok: false, error: 'not_found' };
  var q = reqToObj_(sh.getRange(row, 1, 1, REQ_H.length).getValues()[0], row);
  if (q.state !== '未対応') return { ok: false, error: 'already_done' };
  var note = String(req.note || '').trim();
  if (req.approve) {
    if (q.recordId) {
      var rs = sheet_(SH.REC), rr = findRecordRow_(rs, q.recordId);
      if (!rr || rs.getRange(rr, R.STATE + 1).getValue() === '取消') return { ok: false, error: 'record_gone' };
    }
    var why = '本人依頼：' + q.reason;
    var r = q.recordId ? adminFix_({ id: q.recordId, in: q.in, out: q.out, reason: why }, ses)
      : adminAddRecord_({ empId: q.empId, in: q.in, out: q.out, reason: why }, ses);
    if (!r.ok) return r;
  } else if (!note) {
    return { ok: false, error: 'reason_required' };   // 却下は理由を本人に返す
  }
  sh.getRange(row, Q.STATE + 1, 1, 4).setNumberFormat('@')
    .setValues([[req.approve ? '承認' : '却下', ses.name, fmt_(new Date(), 'yyyy-MM-dd HH:mm'), note]]);
  log_(req.approve ? '依頼承認' : '依頼却下', q.empId, 'OK', q.id + ' ' + q.date + ' ' + note + ' by ' + ses.id);
  return { ok: true };
}

function appendNote_(old, add) {
  var stamp = fmt_(new Date(), 'MM/dd') + ' ' + add;
  return old ? old + ' / ' + stamp : stamp;
}

/* ============================== 管理：社員・設定 ============================== */

function empRows_() {
  var sh = sheet_(SH.EMP);
  var last = sh.getLastRow();
  return last < 2 ? [] : sh.getRange(2, 1, last - 1, EMP_H.length).getValues();
}

function readEmployees_() {
  var admins = adminList_();
  return empRows_().filter(function (r) { return r[E.ID]; }).map(function (r) {
    return { id: String(r[E.ID]), name: r[E.NAME], roma: r[E.ROMA], dept: r[E.DEPT],
      state: r[E.STATE], email: r[E.MAIL], memo: r[E.MEMO], hasPin: !!r[E.PIN],
      pinInitial: !!r[E.PIN] && String(r[E.PIN]) === pinHash_(String(r[E.ID]), PIN_INIT), admin: admins.indexOf(String(r[E.ID]).toUpperCase()) >= 0,
      locked: r[E.LOCK] instanceof Date && r[E.LOCK].getTime() > Date.now() };
  });
}

function toEmp_(r, i) {
  return { row: i + 2, id: String(r[E.ID]), name: r[E.NAME], state: r[E.STATE], pin: String(r[E.PIN] || ''),
    fails: Number(r[E.FAIL]) || 0, lockUntil: r[E.LOCK] instanceof Date ? r[E.LOCK].getTime() : 0 };
}

function findEmployeeById_(id) {
  id = String(id).toUpperCase();
  var vals = empRows_();
  for (var i = 0; i < vals.length; i++) if (String(vals[i][E.ID]).toUpperCase() === id) return toEmp_(vals[i], i);
  return null;
}

function adminSaveEmployee_(req, ses) {
  var e = req.employee || {};
  var name = String(e.name || '').trim();
  var mail = String(e.email || '').trim();
  if (!name) return { ok: false, error: 'name_required' };
  var state = e.state === '退職' ? '退職' : '在籍';
  var lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    var sh = sheet_(SH.EMP);
    if (e.id) {
      var emp = findEmployeeById_(e.id);
      if (!emp) return { ok: false, error: 'not_found' };
      if (emp.id === ses.id && state !== '在籍') return { ok: false, error: 'self_admin' };
      sh.getRange(emp.row, E.NAME + 1, 1, 5).setValues([[name, e.roma || '', e.dept || '', state, mail]]);
      sh.getRange(emp.row, E.MEMO + 1).setValue(e.memo || '');
      if (typeof e.admin === 'boolean' && e.admin !== isAdmin_(emp.id)) {
        if (emp.id === ses.id && !e.admin) return { ok: false, error: 'self_admin' };
        setAdmin_(emp.id, e.admin);
      }
      log_('社員更新', emp.id, 'OK', name + ' ' + state + ' by ' + ses.id);
      return { ok: true, id: emp.id };
    }
    // 番号は使い回さない：これまでの最大番号＋1
    var max = 0;
    empRows_().forEach(function (r) {
      var m = String(r[E.ID]).match(/^E(\d+)$/);
      if (m) max = Math.max(max, Number(m[1]));
    });
    var id = 'E' + String(max + 1).padStart(2, '0');   // 社員は E01, E02 …（管理者は K01）
    var pin = PIN_INIT;
    sh.appendRow([id, name, e.roma || '', e.dept || '', '在籍', mail, fmt_(new Date(), 'yyyy-MM-dd'), e.memo || '',
      pinHash_(id, pin), 0, '']);
    log_('社員追加', id, 'OK', name + ' by ' + ses.id);
    if (e.admin === true) setAdmin_(id, true);
    return { ok: true, id: id, pin: pin };
  } finally {
    lock.releaseLock();
  }
}

/** 管理者の一覧（設定シート）に足す／外す */
function setAdmin_(id, on) {
  var list = String(readSettingsRaw_()['管理者の社員ID'] || '').toUpperCase().split(/[,、\s]+/).filter(String);
  id = String(id).toUpperCase();
  list = list.filter(function (x) { return x !== id; });
  if (on) list.push(id);
  var sh = sheet_(SH.SET), v = sh.getDataRange().getValues();
  for (var i = 1; i < v.length; i++) if (v[i][0] === '管理者の社員ID') { sh.getRange(i + 1, 2).setNumberFormat('@').setValue(list.join(',')); return; }
  sh.appendRow(['管理者の社員ID', list.join(','), '']);
}

/** 暗証番号を初期の 1111 に戻す（忘れた・ロック解除）。古い番号とログイン中のスマホは無効になる */
function adminIssuePin_(req, ses) {
  var lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    var emp = findEmployeeById_(String(req.id || ''));
    if (!emp) return { ok: false, error: 'not_found' };
    var pin = PIN_INIT;
    sheet_(SH.EMP).getRange(emp.row, E.PIN + 1, 1, 3).setValues([[pinHash_(emp.id, pin), 0, '']]);
    log_('暗証番号発行', emp.id, 'OK', 'by ' + ses.id);
    return { ok: true, id: emp.id, name: emp.name, pin: pin };
  } finally {
    lock.releaseLock();
  }
}

function adminSaveSettings_(req, ses) {
  var input = req.settings || {};
  if ('管理者の社員ID' in input && !isInList_(ses.id, input['管理者の社員ID'])) {
    return { ok: false, error: 'self_admin' }; // 自分を管理者から外して締め出されるのを防ぐ
  }
  var bad = badSetting_(input);
  if (bad) return { ok: false, error: 'bad_setting', field: bad };
  var sh = sheet_(SH.SET);
  var last = sh.getLastRow();
  var keys = last >= 2 ? sh.getRange(2, 1, last - 1, 1).getValues().map(function (r) { return r[0]; }) : [];
  SETTINGS_DEFAULT.forEach(function (d) {
    if (!(d[0] in input)) return;
    var v = String(input[d[0]]).trim();
    if (d[0] === '管理者の社員ID') v = v.toUpperCase();
    var i = keys.indexOf(d[0]);
    if (i >= 0) sh.getRange(i + 2, 2).setNumberFormat('@').setValue(v);
    else { sh.appendRow([d[0], v, d[2]]); keys.push(d[0]); }
  });
  log_('設定変更', ses.id, 'OK', JSON.stringify(input));
  return { ok: true, settings: readSettingsRaw_() };
}

/** 設定の値がおかしければ、その項目名を返す（正しければ ''）。まちがった値で計算が静かに狂うのを防ぐ */
function badSetting_(input) {
  function int(k, min, max) {
    if (!(k in input)) return true;
    var v = String(input[k]).trim();
    return /^\d+$/.test(v) && Number(v) >= min && Number(v) <= max;
  }
  if ('始業時刻' in input) {
    var m = String(input['始業時刻']).trim().match(/^(\d{1,2}):(\d{2})$/);
    if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return '始業時刻';
  }
  if (!int('所定労働時間(分)', 1, 1440)) return '所定労働時間(分)';
  if (!int('休憩(分)', 0, 600)) return '休憩(分)';
  if (!int('休憩が入る拘束時間(分)', 0, 1440)) return '休憩が入る拘束時間(分)';
  if (!int('日付の切替時刻', 0, 12)) return '日付の切替時刻';
  var k = '始業前の出勤は始業から数える';
  if (k in input && ['はい', 'いいえ'].indexOf(String(input[k]).trim()) < 0) return k;
  if ('管理者の社員ID' in input) {
    var ids = String(input['管理者の社員ID']).toUpperCase().split(/[,、\s]+/).filter(String);
    if (!ids.length || ids.some(function (id) { return !findEmployeeById_(id); })) return '管理者の社員ID';
  }
  return '';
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
