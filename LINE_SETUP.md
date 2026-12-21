# 設定 LINE 通知（全部免費）

綁定 LINE 後，就算網頁沒開，**價格通知觸發**、**模擬交易限價 / 停損單成交**時，約 1 分鐘內會傳 LINE 訊息給你。

運作方式：

```
網站（GitHub Pages） ──寫入──▶ Firebase（帳號資料）
                                   ▲
                                   │ 每分鐘讀取、檢查、成交
                                   │
LINE 官方帳號 ◀──推播── LINE 小幫手（Cloudflare Workers，免費）
```

> ⚠️ 下面會拿到 4 組**真正的密碼**（Channel secret、Channel access token、Firebase 服務帳戶金鑰、Cloudflare API Token）。
> 它們只能貼進 **GitHub 的 Secrets**，**不要**貼在聊天、Issue 或程式碼裡。
> 有一步要下載 JSON 檔，**用電腦操作會比手機方便很多**。

---

## 第 1 步：建立 LINE 官方帳號並啟用 Messaging API

1. 到 <https://entry.line.biz/start/tw/> →「建立 LINE 官方帳號」，用自己的 LINE 帳號登入並填寫資料（帳號名稱可以取「行情小幫手」之類）。
2. 建好後進入 **LINE Official Account Manager**（<https://manager.line.biz>），選你的帳號。
3. 右上角 **設定** → 左側 **Messaging API** →「啟用 Messaging API」→ 建立或選擇一個「服務提供者」（名稱隨意）→ 確定。
4. 同一個設定頁的左側 **回應設定**：
   - **聊天**：關閉
   - **自動回應訊息**：關閉
   - **Webhook**：開啟
5. 記下帳號名稱下方的 **Basic ID**（`@` 開頭，例如 `@123abcde`），第 6 步會用到。這個不是密碼。
6. 到 **LINE Developers**（<https://developers.line.biz/console/>），點剛才的服務提供者 → 你的頻道：
   - **Basic settings** 分頁最下方的 **Channel secret** → 這是密碼 ①
   - **Messaging API** 分頁最下方的 **Channel access token (long-lived)** → 按「Issue」→ 這是密碼 ②

> 免費方案每個月可主動推播 200 則訊息（同一分鐘內的多個通知會合併成 1 則）。回覆你傳給官方帳號的指令不算在內。

## 第 2 步：建立 Firebase 服務帳戶金鑰

LINE 小幫手要用它讀寫你們在 Firebase 的資料。

1. 到 <https://console.firebase.google.com> → 選專案 `coin-34422`。
2. 左上齒輪 → **專案設定** → **服務帳戶** 分頁 →「產生新的私密金鑰」→ 下載一個 `.json` 檔 → 這是密碼 ③
3. 下載的檔案用記事本打開，第 4 步會把**整個檔案內容**（從 `{` 到 `}`）貼進 GitHub。貼完就可以把檔案刪掉。

## 第 3 步：建立 Cloudflare 帳號與 API Token

1. 到 <https://dash.cloudflare.com/sign-up> 註冊（免費，不用綁信用卡）。
2. 左側 **Workers & Pages**：第一次進來會請你設定 `workers.dev` 子網域（例如 `yiiicc401`），設定好就行，不用建立任何 Worker。
3. Account ID 已寫在 `worker/wrangler.toml` 的 `account_id`（不是密碼）；換帳號時改那裡即可。
4. 右上角頭像 → **My Profile** → **API Tokens** →「Create Token」→ 範本選 **Edit Cloudflare Workers** →「Use template」：
   - Account Resources：Include → 你的帳號
   - Zone Resources：Include → All zones
   - 按「Continue to summary」→「Create Token」→ 複製 Token → 這是密碼 ④（只會顯示一次）

## 第 4 步：把密碼放進 GitHub Secrets

到 <https://github.com/yiiicc401/coin/settings/secrets/actions> →「New repository secret」，一個一個新增（名稱要一模一樣）：

| Name | Secret（值） |
|---|---|
| `LINE_CHANNEL_SECRET` | 密碼 ① |
| `LINE_CHANNEL_ACCESS_TOKEN` | 密碼 ② |
| `FIREBASE_SERVICE_ACCOUNT` | 密碼 ③（JSON 檔的完整內容） |
| `CLOUDFLARE_API_TOKEN` | 密碼 ④ |

## 第 5 步：部署 LINE 小幫手

1. 到 <https://github.com/yiiicc401/coin/actions> → 左側「部署 LINE 通知小幫手」→ 右邊「Run workflow」→「Run workflow」。
2. 等它變成綠色勾勾（約 1 分鐘），點進去看 log，會看到網址：`https://coin-line-bot.<你的子網域>.workers.dev`
   （也可以在 Cloudflare 的 Workers & Pages 裡看到 `coin-line-bot`）。
3. 之後只要 `worker/` 資料夾有修改並合併到 main，就會自動重新部署。

## 第 6 步：設定 Webhook 與網站

1. LINE Developers → 你的頻道 → **Messaging API** 分頁 → **Webhook settings**：
   - Webhook URL 填 `https://coin-line-bot.<你的子網域>.workers.dev/webhook`（最後要有 `/webhook`）→ Update
   - 按「Verify」應顯示 Success
   - 打開「Use webhook」
2. Firebase → **Firestore Database** → **規則** 分頁 → 貼上本專案最新的 `firestore.rules` 內容 →「發布」。
   （新增了 LINE 綁定用的 `lineLinks`、`linkCodes` 兩個集合的規則）
3. 把第 1 步的 Basic ID 填進 `line-config.js`：`window.LINE_BOT_ID = '@123abcde';`
   （或直接把 ID 告訴 Claude 幫你改。這樣網站上就會出現「加入好友」連結）

## 第 7 步：綁定

1. 打開網站並登入 → 「價格通知」區塊按 **綁定 LINE**。
2. 點「加入 LINE 官方帳號好友」，把畫面上的 6 碼綁定碼傳給官方帳號。
3. 收到「✅ 綁定成功」，網站上也會變成「● 已綁定」。

在 LINE 裡可以傳這些指令：

| 指令 | 作用 |
|---|---|
| 6 碼綁定碼 | 綁定網站帳號 |
| `狀態` | 查看監控中的通知、掛單、模擬帳戶總資產 |
| `解除綁定` | 停止 LINE 通知 |
| `說明` | 顯示指令說明 |

---

## 限制與注意事項

- **約 1 分鐘延遲**：小幫手每分鐘檢查一次，不是逐筆即時。網頁開著時，網頁上的通知仍是即時的。
- **美股**價格使用網站的 `FINNHUB_API_KEY`（見下方「美股資料」）；台股每 30 分鐘查一次收盤價。
- **免費額度**：LINE 每月 200 則推播；Firebase 每天 5 萬次讀取，大約夠 **15 位**綁定 LINE 的使用者；Cloudflare 免費方案每次排程最多 50 個外部請求，大約夠 **10 位**使用者。超過時需要升級方案。
- 網頁和小幫手剛好同時修改同一個帳號時，小幫手會讓步、下一分鐘再檢查，不會蓋掉你的操作。
- 模擬交易規則與網頁相同：限價單以現價與限價較有利者成交、停損單以現價成交，美股只在正規交易時段成交。

---

## 美股資料（網站提供，使用者不用金鑰）

網站的美股報價與 K 線由 LINE 小幫手（同一個 Cloudflare Worker）代查，金鑰只存在伺服器端。

1. 到 <https://finnhub.io/register> 免費註冊 → Dashboard 複製 **API Key**。
2. 到 <https://twelvedata.com/register> 免費註冊 → **API Keys** 複製。
3. GitHub → Settings → Secrets and variables → Actions → New repository secret，新增：

| Name | Secret |
|---|---|
| `FINNHUB_API_KEY` | Finnhub 的 API Key |
| `TWELVEDATA_API_KEY` | Twelve Data 的 API Key |

4. Actions →「部署 LINE 通知小幫手」→ Run workflow。
5. 打開小幫手網址（不加 `/webhook`），確認兩項都是 ✅。
6. `line-config.js` 裡的 `window.API_BASE` 要是小幫手的網址（例如 `https://coin-line-bot.xxx.workers.dev`）。

免費額度是**所有使用者共用**：Finnhub 每分鐘 60 次（報價暫存 10 秒）、Twelve Data 每分鐘 8 次 / 每天 800 次（日線暫存 30 分鐘、小時線 5 分鐘）。使用者多、看的美股種類很多時可能偶爾讀不到，稍後會自動恢復。

## 問 AI（Claude，網站提供，使用者不用金鑰）

網站右下角的「🤖 問 AI」由同一個 Cloudflare Worker 代為呼叫 Claude API，金鑰只存在伺服器端。使用者要**登入**才能問，每人每天 20 次、全站每天 300 次（在 `worker/src/index.js` 的 `AI_PER_USER`、`AI_PER_DAY` 調整）。

1. 到 Claude Console（<https://platform.claude.com>）登入 → **API Keys** → Create Key，複製以 `sk-ant-` 開頭的金鑰。Claude API 是**另外計費**的，跟 Claude 的訂閱方案分開，需要先在 Console 的 Billing 儲值。
2. 建議在 Console 的 **Limits** 設定每月花費上限，避免被大量使用時費用失控。
3. GitHub → Settings → Secrets and variables → Actions → New repository secret，新增：

| Name | Secret |
|---|---|
| `ANTHROPIC_API_KEY` | Claude 的 API 金鑰（`sk-ant-...`） |

4. Actions →「部署 LINE 通知小幫手」→ Run workflow。
5. 打開小幫手網址（不加 `/webhook`），確認「ANTHROPIC_API_KEY（問 AI）」是 ✅。

使用的模型是 Claude Opus 5.5（低思考強度，回得快）。每題大約花費新台幣 1 元（依問題長度與是否附上畫面資料而定）；全站每天上限 300 題，最多約新台幣 300 元／天，所以第 2 步的花費上限很重要。實際用量可以在 Console 的 Usage 頁面查看。
