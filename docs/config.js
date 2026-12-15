// 設置するときに書き換える3か所
window.APP_CONFIG = {
  // Apps Script をウェブアプリとしてデプロイしたときの URL（…/exec）
  API_URL: 'ここにウェブアプリのURL（https://script.google.com/macros/s/……/exec）',
  // Google Cloud で作った OAuth クライアントID（スプレッドシートの「設定」シートにも同じものを入れる）
  GOOGLE_CLIENT_ID: 'ここにクライアントID（……apps.googleusercontent.com）',
  // 会社のドメイン（ログイン画面で会社アカウントを優先表示する）
  DOMAIN: 'vietnamtrading.co.jp'
};
