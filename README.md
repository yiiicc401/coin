# 加密貨幣 · 美股 · 台股 看盤與分析

純前端網站（HTML + CSS + JavaScript，不需後端、不需 API 金鑰）。

## 功能
- **自選清單**：即時價格與 24h 漲跌（Binance WebSocket 串流），可自由新增 / 移除幣種
- **幣種搜尋**：可輸入代號、英文名稱或常見中文名稱（如 比特幣、狗狗幣），下拉清單即時建議；Binance 沒上架的幣種自動改用 CoinGecko 資料（約每分鐘更新，標示 CG）
- **美股**：可加入 NVDA、TSM、INTC、AMD、MSFT 等美股（也可輸入 台積電、輝達 等中文名稱），資料來自 Twelve Data，需要免費 API 金鑰（右上角「美股金鑰」）。免費額度每分鐘 8 次、每天 800 次，開盤時每 5 分鐘更新報價；K 線會快取在瀏覽器以節省額度
- **台股**：輸入股票代號（2330、00878、6488）或中文名稱（台積電、鴻海），上市、上櫃、ETF 都可以。資料來自 FinMind（免金鑰），只有日線，每個交易日收盤後更新；以台幣計價，切到 USDT 時換算成美元
- 也可輸入 BTCUSD、BTC/USDT 這類寫法
- **可縮放的 K 線圖**：滑鼠滾輪 / 手機雙指縮放、拖曳平移，拖到最左邊自動載入更早的資料；1 小時 / 4 小時 / 日線 / 週線；顯示成交量與開高低收
- **註冊 / 登入**：Email 密碼或 Google 帳號登入，自選清單、持倉、通知、設定與每日總資產紀錄會同步到帳號，換裝置也看得到
- **總資產走勢**：每天記錄一筆持倉總市值與成本
- **手機版**：適應手機、平板、電腦螢幕
- **K 線圖**：1 小時 / 4 小時 / 日線，含 MA20、MA50 與未來 30 根 K 棒的預測區間
- **短期建議**（1 小時線）與 **長期建議**（日線）：綜合 均線、MACD、RSI、布林通道、趨勢斜率 打分數，並給出參考停損 / 目標（ATR）
- **未來價格統計預測**：24 小時、7 天、30 天、90 天的中位數、68% / 95% 機率區間與上漲機率
- **我的持倉**：輸入數量與平均成本，即時計算市值、損益與比重（只存在你的瀏覽器）
- **台幣計價**：右上角可切換 USDT / 台幣，匯率每 30 分鐘自動更新（open.er-api.com），也可點匯率手動設定
- **價格通知**：設定「漲到 ≥」「跌到 ≤」或「24h 漲跌幅超過 ±%」，觸發時跳出桌面通知 + 提示音 + 頁面提示（網頁需保持開啟）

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

## 第三方元件
- [TradingView Lightweight Charts™](https://www.tradingview.com/)（Apache-2.0，見 `vendor/lightweight-charts.LICENSE`）
