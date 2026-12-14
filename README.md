# 加密貨幣 · 美股 · 台股 模擬交易

純前端網站（HTML + CSS + JavaScript，不需後端、不需 API 金鑰）。

## 功能
- **自選清單**：即時價格與 24h 漲跌（Binance WebSocket 串流），可自由新增 / 移除幣種
- **幣種搜尋**：可輸入代號、英文名稱或常見中文名稱（如 比特幣、狗狗幣），下拉清單即時建議；Binance 沒上架的幣種自動改用 CoinGecko 資料（約每分鐘更新，標示 CG）
- **美股**：可加入 NVDA、TSM、INTC、AMD、MSFT 等美股（也可輸入 輝達、微軟 等中文名稱）。右上角「美股金鑰」可設定兩組免費金鑰：**Finnhub**（即時成交價，WebSocket 串流，顯示盤前 / 盤中 / 盤後 / 休市）與 **Twelve Data**（K 線圖、建議與預測；免費額度每分鐘 8 次、每天 800 次，K 線會快取在瀏覽器）
- **台股**：輸入股票代號（2330、00878、6488）或中文名稱（台積電、鴻海），上市、上櫃、ETF 都可以。資料來自 FinMind（免金鑰），只有日線，每個交易日收盤後更新；以台幣計價，切到 USDT 時換算成美元
- 也可輸入 BTCUSD、BTC/USDT 這類寫法
- **可縮放的 K 線圖**：滑鼠滾輪 / 手機雙指縮放、拖曳平移，拖到最左邊自動載入更早的資料；1 小時 / 4 小時 / 日線 / 週線；顯示成交量與開高低收
- **註冊 / 登入**：Email 密碼或 Google 帳號登入，自選清單、持倉、通知、設定與每日總資產紀錄會同步到帳號，換裝置也看得到
- **手機版**：適應手機、平板、電腦螢幕
- **K 線圖**：1 小時 / 4 小時 / 日線，含 MA20、MA50 與未來 30 根 K 棒的預測區間
- **短期建議**（1 小時線）與 **長期建議**（日線）：綜合 均線、MACD、RSI、布林通道、趨勢斜率 打分數，並給出參考停損 / 目標（ATR）
- **未來價格統計預測**：24 小時、7 天、30 天、90 天的中位數、68% / 95% 機率區間與上漲機率
- **模擬交易**：虛擬資金（預設 10 萬美元，可自訂並重設），以即時 / 最新報價成交。支援市價單、限價單、停損 / 觸價單，可用 25% / 50% / 75% / 全部 快速帶入數量；含手續費設定（加密貨幣 0.1%、美股 0、台股買 0.1425% / 賣 0.4425% 含證交稅）；顯示總資產、現金、未實現 / 已實現損益、持倉、委託中、成交紀錄與每日資產走勢。美股只在正規交易時段成交，台股以最近收盤價成交
- **台幣計價**：右上角可切換 USDT / 台幣，匯率每 30 分鐘自動更新（open.er-api.com），也可點匯率手動設定
- **價格通知**：設定「漲到 ≥」「跌到 ≤」或「24h 漲跌幅超過 ±%」，觸發時跳出桌面通知 + 提示音 + 頁面提示（網頁需保持開啟）
- **LINE 通知**：登入後按「綁定 LINE」，網頁沒開也會在約 1 分鐘內收到價格通知與模擬交易掛單成交的 LINE 訊息；在 LINE 傳「狀態」可查詢帳戶。設定方式見 [LINE_SETUP.md](LINE_SETUP.md)

## 使用方式
本機：
```bash
python3 -m http.server 8000
# 打開 http://localhost:8000
```
上線：在 GitHub 倉庫的 Settings → Pages 選擇此分支的根目錄，即可得到公開網址。

## 重要提醒
建議與預測皆由技術指標與統計模型自動產生，**不構成投資建議**。沒有任何模型能準確預測加密貨幣價格，請自行判斷並控管風險。

## 設定註冊 / 登入（Firebase，免費）

網站用 Firebase 處理帳號與資料同步。沒設定時網站照常運作，只是資料只存在各自的裝置。

1. 到 https://console.firebase.google.com 用 Google 帳號登入，按「建立專案」（Google Analytics 可關閉）。
2. 左側 **Build → Authentication** → 「開始使用」→ 在 **Sign-in method** 啟用「電子郵件/密碼」，以及（可選）「Google」。
3. 同一頁的 **Settings → Authorized domains** → 「新增網域」：`yiiicc401.github.io`。
4. 左側 **Build → Firestore Database** → 「建立資料庫」→ 選離你近的位置（例如 `asia-east1` 台灣）→ 以「正式版模式」建立。
5. 在 Firestore 的 **Rules（規則）** 分頁，貼上本專案 `firestore.rules` 的內容並「發布」（每個人只能讀寫自己的資料）。
6. 回到專案首頁（齒輪 → 專案設定）→ 「您的應用程式」→ 點 `</>`（網頁）註冊一個應用程式，複製畫面上的 `firebaseConfig`。
7. 把那段設定填進 `firebase-config.js`：`window.FIREBASE_CONFIG = { apiKey: "...", authDomain: "...", projectId: "...", ... };`

`firebaseConfig` 不是密碼，放在公開網站上是正常的；資料安全由第 5 步的規則保護。

## 設定 LINE 通知

需要 LINE 官方帳號 + Cloudflare Workers（皆免費），透過 GitHub Actions 自動部署 `worker/` 資料夾。完整步驟見 **[LINE_SETUP.md](LINE_SETUP.md)**。

## 第三方元件
- [TradingView Lightweight Charts™](https://www.tradingview.com/)（Apache-2.0，見 `vendor/lightweight-charts.LICENSE`）
