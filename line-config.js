// LINE 官方帳號的 Basic ID（在 LINE Official Account Manager 帳號名稱下方，@ 開頭，例如 '@123abcde'）
// 這不是密碼，可以公開。留空時「綁定 LINE」仍可使用，只是不會顯示加好友連結。
window.LINE_BOT_ID = '@195fbpvd';

// 美股資料服務（LINE 小幫手 Cloudflare Worker 的網址）：網站透過它查美股報價與 K 線，使用者不用自己申請金鑰。
// 網址可在 Cloudflare → Workers & Pages → coin-line-bot 看到；不是密碼，可以公開。
window.API_BASE = 'https://coin-line-bot.ycen646.workers.dev';
