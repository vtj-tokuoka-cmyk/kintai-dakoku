// Apps Script のモック。gas/Code.gs をブラウザでそのまま動かす（テスト専用・本番では読み込まない）
// /mock/ 経由で開いたページは、初回だけ setup()＋テスト用クライアントIDを自動で入れる
(function () {
  // ---------- 時計（window.__now を入れると現在時刻を固定） ----------
  var RealDate = Date;
  if (!window.__fakeDate) {
    window.__now = null;
    var FakeDate = function () {
      var a = Array.prototype.slice.call(arguments);
      if (!(this instanceof FakeDate)) return new RealDate(window.__now !== null ? window.__now : RealDate.now()).toString();
      var d = a.length === 0 ? new RealDate(window.__now !== null ? window.__now : RealDate.now()) : new (Function.prototype.bind.apply(RealDate, [null].concat(a)))();
      Object.setPrototypeOf(d, FakeDate.prototype);
      return d;
    };
    FakeDate.prototype = Object.create(RealDate.prototype);
    FakeDate.prototype.constructor = FakeDate;
    FakeDate.now = function () { return window.__now !== null ? window.__now : RealDate.now(); };
    FakeDate.UTC = RealDate.UTC; FakeDate.parse = RealDate.parse;
    window.Date = FakeDate;
    window.__fakeDate = true;
  }

  // ---------- 保存（localStorage。打刻画面と管理画面のタブで共有） ----------
  var KEY = 'dk_mock_store';
  function load() {
    try {
      return JSON.parse(localStorage.getItem(KEY) || 'null', function (k, v) {
        return v && typeof v === 'object' && v.__d ? new Date(v.__d) : v;
      }) || { sheets: {}, order: [], props: {}, cache: {} };
    } catch (e) { return { sheets: {}, order: [], props: {}, cache: {} }; }
  }
  function save() {
    localStorage.setItem(KEY, JSON.stringify(store, function (k, v) {
      var raw = this[k];
      return raw instanceof RealDate ? { __d: raw.toISOString() } : v;
    }));
  }
  var store = load();
  window.__mockStore = function () { return store; };
  window.__mockReset = function () { store = { sheets: {}, order: [], props: {}, cache: {} }; save(); };

  // ---------- Sheet / Range ----------
  function colNum(s) { var n = 0; for (var i = 0; i < s.length; i++) n = n * 26 + (s.charCodeAt(i) - 64); return n; }
  function Sheet(name) { this.name = name; }
  Sheet.prototype._d = function () { return store.sheets[this.name]; };
  Sheet.prototype.getName = function () { return this.name; };
  Sheet.prototype.getLastRow = function () {
    var d = this._d();
    for (var i = d.length - 1; i >= 0; i--) if (d[i].some(function (v) { return v !== '' && v !== null && v !== undefined; })) return i + 1;
    return 0;
  };
  Sheet.prototype.getLastColumn = function () { return this._d().reduce(function (m, r) { return Math.max(m, r.length); }, 0); };
  Sheet.prototype.getMaxRows = function () { return 1000; };
  Sheet.prototype.getRange = function (a, b, c, d) {
    if (typeof a === 'string') {
      var m;
      if ((m = a.match(/^([A-Z]+):([A-Z]+)$/))) return new Range(this, 1, colNum(m[1]), 1000, colNum(m[2]) - colNum(m[1]) + 1);
      if ((m = a.match(/^(\d+):(\d+)$/))) return new Range(this, Number(m[1]), 1, Number(m[2]) - Number(m[1]) + 1, 26);
      throw new Error('mock getRange 未対応: ' + a);
    }
    if (a < 1 || b < 1 || (c !== undefined && c < 1) || (d !== undefined && d < 1)) throw new Error('範囲外 getRange(' + [a, b, c, d] + ')');
    return new Range(this, a, b, c || 1, d || 1);
  };
  Sheet.prototype.getDataRange = function () { return new Range(this, 1, 1, Math.max(1, this.getLastRow()), Math.max(1, this.getLastColumn())); };
  Sheet.prototype.appendRow = function (row) {
    var d = this._d(); var at = this.getLastRow();
    d[at] = row.map(function (v) { return v === undefined ? '' : v; }); save(); return this;
  };
  Sheet.prototype.setFrozenRows = function () { return this; };

  function Range(sh, r, c, nr, nc) { this.sh = sh; this.r = r; this.c = c; this.nr = nr; this.nc = nc; }
  Range.prototype.getValues = function () {
    var d = this.sh._d(), out = [];
    for (var i = 0; i < this.nr; i++) {
      var row = [];
      for (var j = 0; j < this.nc; j++) {
        var v = d[this.r - 1 + i] ? d[this.r - 1 + i][this.c - 1 + j] : '';
        row.push(v === undefined || v === null ? '' : (v instanceof RealDate ? new Date(v.getTime()) : v));
      }
      out.push(row);
    }
    return out;
  };
  Range.prototype.getDisplayValues = function () {
    return this.getValues().map(function (r) { return r.map(function (v) { return v instanceof RealDate ? v.toISOString() : String(v); }); });
  };
  Range.prototype.getValue = function () { return this.getValues()[0][0]; };
  Range.prototype.setValues = function (vals) {
    if (vals.length !== this.nr || vals.some(function (r) { return r.length !== this.nc; }, this)) {
      throw new Error('setValues の大きさが範囲と違います ' + vals.length + 'x' + (vals[0] || []).length + ' vs ' + this.nr + 'x' + this.nc);
    }
    var d = this.sh._d();
    for (var i = 0; i < this.nr; i++) {
      var ri = this.r - 1 + i; d[ri] = d[ri] || [];
      for (var j = 0; j < this.nc; j++) {
        var v = vals[i][j];
        d[ri][this.c - 1 + j] = v instanceof RealDate ? new Date(v.getTime()) : (v === undefined ? '' : v);
      }
      for (var k = 0; k < d[ri].length; k++) if (d[ri][k] === undefined) d[ri][k] = '';
    }
    save(); return this;
  };
  Range.prototype.setValue = function (v) { var a = []; for (var i = 0; i < this.nr; i++) { var r = []; for (var j = 0; j < this.nc; j++) r.push(v); a.push(r); } return this.setValues(a); };
  ['setNumberFormat', 'setFontWeight', 'setBackground'].forEach(function (f) { Range.prototype[f] = function () { return this; }; });
  Range.prototype.getRow = function () { return this.r; };
  Range.prototype.createTextFinder = function (text) {
    var self = this, whole = false;
    return {
      matchEntireCell: function (b) { whole = b; return this; },
      findNext: function () {
        var v = self.getValues();
        for (var i = 0; i < v.length; i++) for (var j = 0; j < v[i].length; j++) {
          var s = String(v[i][j]);
          if (whole ? s === text : s.indexOf(text) >= 0) return new Range(self.sh, self.r + i, self.c + j, 1, 1);
        }
        return null;
      }
    };
  };

  var SS = {
    getSheetByName: function (n) { return store.sheets[n] ? new Sheet(n) : null; },
    insertSheet: function (n) { store.sheets[n] = []; store.order.push(n); save(); return new Sheet(n); },
    getSheets: function () { return store.order.map(function (n) { return new Sheet(n); }); },
    deleteSheet: function (sh) { delete store.sheets[sh.name]; store.order = store.order.filter(function (n) { return n !== sh.name; }); save(); }
  };
  window.SpreadsheetApp = { getActiveSpreadsheet: function () { return SS; } };

  // ---------- SHA-256 / HMAC（同期版） ----------
  var K = [0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2];
  function sha256(bytes) {
    var h = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    var l = bytes.length, msg = bytes.slice(); msg.push(0x80);
    while (msg.length % 64 !== 56) msg.push(0);
    var bits = l * 8; for (var i = 7; i >= 0; i--) msg.push(i > 3 ? 0 : (bits >>> (i * 8)) & 255);
    var w = new Array(64);
    for (var o = 0; o < msg.length; o += 64) {
      for (i = 0; i < 16; i++) w[i] = (msg[o + 4 * i] << 24) | (msg[o + 4 * i + 1] << 16) | (msg[o + 4 * i + 2] << 8) | msg[o + 4 * i + 3];
      for (i = 16; i < 64; i++) {
        var s0 = ror(w[i - 15], 7) ^ ror(w[i - 15], 18) ^ (w[i - 15] >>> 3), s1 = ror(w[i - 2], 17) ^ ror(w[i - 2], 19) ^ (w[i - 2] >>> 10);
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
      }
      var a = h[0], b = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], hh = h[7];
      for (i = 0; i < 64; i++) {
        var t1 = (hh + (ror(e, 6) ^ ror(e, 11) ^ ror(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0;
        var t2 = ((ror(a, 2) ^ ror(a, 13) ^ ror(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
        hh = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
      }
      h[0] = (h[0] + a) | 0; h[1] = (h[1] + b) | 0; h[2] = (h[2] + c) | 0; h[3] = (h[3] + d) | 0;
      h[4] = (h[4] + e) | 0; h[5] = (h[5] + f) | 0; h[6] = (h[6] + g) | 0; h[7] = (h[7] + hh) | 0;
    }
    var out = []; h.forEach(function (x) { out.push((x >>> 24) & 255, (x >>> 16) & 255, (x >>> 8) & 255, x & 255); });
    return out;
  }
  function ror(x, n) { return (x >>> n) | (x << (32 - n)); }
  function utf8(s) { return Array.from(new TextEncoder().encode(String(s))); }
  function toBytes(v) { return typeof v === 'string' ? utf8(v) : Array.from(v).map(function (b) { return b & 255; }); }
  function hmac(msg, key) {
    var k = toBytes(key); if (k.length > 64) k = sha256(k); while (k.length < 64) k.push(0);
    var ip = k.map(function (b) { return b ^ 0x36; }), op = k.map(function (b) { return b ^ 0x5c; });
    return sha256(op.concat(sha256(ip.concat(toBytes(msg)))));
  }
  function b64(bytes) { var s = ''; toBytes(bytes).forEach(function (b) { s += String.fromCharCode(b); }); return btoa(s); }
  function signed(bytes) { return bytes.map(function (b) { return b > 127 ? b - 256 : b; }); }

  window.Utilities = {
    Charset: { UTF_8: 'UTF-8' },
    DigestAlgorithm: { SHA_256: 'SHA_256' },
    getUuid: function () { return crypto.randomUUID(); },
    formatDate: function (d, tz, f) {
      if (tz !== 'Asia/Tokyo') throw new Error('mock formatDate は Asia/Tokyo のみ');
      var t = new RealDate(d.getTime() + 9 * 3600000);
      var p = function (n, l) { return ('000' + n).slice(-(l || 2)); };
      return f.replace('yyyy', t.getUTCFullYear()).replace('MM', p(t.getUTCMonth() + 1)).replace('dd', p(t.getUTCDate()))
        .replace('HH', p(t.getUTCHours())).replace('H', String(t.getUTCHours())).replace('mm', p(t.getUTCMinutes())).replace('ss', p(t.getUTCSeconds()));
    },
    base64Encode: function (v) { return b64(v); },
    base64EncodeWebSafe: function (v) { return b64(v).replace(/\+/g, '-').replace(/\//g, '_'); },
    base64DecodeWebSafe: function (s) { var bin = atob(s.replace(/-/g, '+').replace(/_/g, '/')); var out = []; for (var i = 0; i < bin.length; i++) out.push(bin.charCodeAt(i)); return signed(out); },
    newBlob: function (bytes) { return { getDataAsString: function () { return new TextDecoder().decode(new Uint8Array(toBytes(bytes))); } }; },
    computeHmacSha256Signature: function (v, k) { return signed(hmac(v, k)); },
    computeDigest: function (alg, v) { return signed(sha256(toBytes(v))); }
  };

  window.PropertiesService = { getScriptProperties: function () { return {
    getProperty: function (k) { return k in store.props ? store.props[k] : null; },
    setProperty: function (k, v) { store.props[k] = String(v); save(); return this; }
  }; } };
  window.CacheService = { getScriptCache: function () { return {
    get: function (k) { var e = store.cache[k]; return e && e.exp > Date.now() ? e.v : null; },
    put: function (k, v, sec) { store.cache[k] = { v: String(v), exp: Date.now() + (sec || 600) * 1000 }; save(); }
  }; } };
  window.LockService = { getScriptLock: function () { return { waitLock: function () {}, releaseLock: function () {} }; } };
  window.ContentService = { MimeType: { JSON: 'json' }, createTextOutput: function (s) { return { setMimeType: function () { return this; }, getContent: function () { return s; } }; } };

  window.Session = { getEffectiveUser: function () { return { getEmail: function () { return window.__mockOwner || 'admin@vietnamtrading.co.jp'; } }; } };

  // Google tokeninfo のモック：IDトークン "mock:メール" を本物の応答の形にして返す
  window.__mockAud = 'test-client.apps.googleusercontent.com';
  window.UrlFetchApp = { fetch: function (url) {
    var m = String(url).match(/id_token=([^&]+)/);
    var tok = m ? decodeURIComponent(m[1]) : '';
    var mm = tok.match(/^mock:(.+@.+)$/);
    if (!mm) return { getResponseCode: function () { return 400; }, getContentText: function () { return '{"error":"invalid_token"}'; } };
    var claims = { iss: 'https://accounts.google.com', aud: window.__mockAud, email: mm[1], email_verified: 'true',
      exp: String(Math.floor(Date.now() / 1000) + 3600), name: mm[1].split('@')[0] };
    return { getResponseCode: function () { return 200; }, getContentText: function () { return JSON.stringify(claims); } };
  } };

  // ---------- Code.gs を読み込む ----------
  var xhr = new XMLHttpRequest();
  xhr.open('GET', '/gas/Code.gs?' + Date.now(), false);
  xhr.send();
  (0, eval)(xhr.responseText);

  window.MOCK_API = function (data) {
    var res = doPost({ postData: { contents: JSON.stringify(data) } });
    return JSON.parse(res.getContent());
  };

  // 画面確認用（/mock/）：空ならシートを作り、クライアントIDとデモ社員を入れる
  if (location.pathname.indexOf('/mock/') === 0 && !store.sheets['設定']) {
    setup();
    var set = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('設定');
    var keys = set.getRange(2, 1, set.getLastRow() - 1, 1).getValues().map(function (r) { return r[0]; });
    set.getRange(keys.indexOf('GoogleクライアントID') + 2, 2).setValue(window.__mockAud);
    var emp = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('社員');
    emp.appendRow(['E0001', 'NGUYEN VAN AN', 'NGUYEN VAN AN', '本社', '在籍', 'nguyen@vietnamtrading.co.jp', '2026-12-01', '']);
    emp.appendRow(['E0002', '管理 太郎', 'KANRI TARO', '本社', '在籍', 'admin@vietnamtrading.co.jp', '2026-12-01', '']);
  }
})();
