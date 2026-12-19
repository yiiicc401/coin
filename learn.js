/* ================= 教學：新手導覽、ⓘ 指標說明、指標教室、下單風險檢查 =================
   依賴 app.js 的全域函式（state、P、fmt、money、pct、paperTotals、perfStats…），必須在 app.js 之後載入 */
(function () {
'use strict';

// 目前選取商品的指標數值（renderAnalysis 會更新 state.ind）
const I = () => (state.ind && state.ind.sym === state.selected ? state.ind : null);
const p1 = v => (v * 100).toFixed(1) + '%';
const zone = r => (r < 30 ? '<b class="up">超賣區</b>' : r > 70 ? '<b class="down">超買區</b>' : '中性區');
const shortTf = () => (isTW(state.selected) ? '日線' : '1 小時線');

/* ---------- 內容 ---------- */
const CATS = [
  ['chart', '看懂圖表'],
  ['momentum', '動能與超買超賣'],
  ['vol', '波動與趨勢'],
  ['site', '本站的建議與預測'],
  ['order', '下單與合約'],
  ['risk', '風險控管（最重要）'],
  ['perf', '檢討績效'],
];

const L = {
  candle: {
    cat: 'chart', t: 'K 線（蠟燭圖）',
    what: '每一根 K 棒代表一段時間（1 小時、1 天…）的開盤、最高、最低、收盤價。收盤高於開盤是綠色（漲），低於開盤是紅色（跌）。上下的細線叫影線，代表這段時間曾經到過的價格。',
    how: '實體越長代表買方或賣方越強勢；長上影線代表上漲被賣壓壓回、長下影線代表下跌有人承接。看 K 線要看「一段」而不是一根：連續創高、低點墊高才是上升趨勢。',
    trap: '只看一根 K 棒就下結論。1 小時線上的一根大紅 K，放到日線可能只是小波動——先看大週期（日線、週線）的方向，再用小週期找進場點。',
    practice: '把圖表切到「週線」看大方向，再切回「1 小時」，比較兩者的趨勢是否一致。',
  },
  volume: {
    cat: 'chart', t: '成交量',
    what: '圖表下方的柱狀圖，代表每根 K 棒期間成交了多少。綠色是那根 K 棒收漲、紅色是收跌。',
    how: '價漲量增＝上漲有人追，比較可信；價漲量縮＝追價意願不足，容易回落。突破重要價位時如果量明顯放大，突破比較可靠。',
    trap: '把「爆量」直接當買點。爆量也可能是主力出貨或恐慌拋售，要配合價格位置一起看。台股與美股的量只算交易時段，跨商品不能直接比較。',
    practice: '找一根成交量特別大的 K 棒，看看之後幾根價格是延續還是反轉。',
    live: () => {
      const all = state.candles; if (all.length < 21 || !all.at(-1).v) return '';
      const avg = all.slice(-21, -1).reduce((a, k) => a + k.v, 0) / 20, r = all.at(-1).v / avg;
      return `最新一根 K 棒的成交量是近 20 根平均的 <b>${r.toFixed(2)} 倍</b>${r > 1.8 ? '（明顯放量，留意是否為突破或恐慌）' : r < 0.5 ? '（量縮，市場觀望）' : ''}。`;
    },
  },
  ma: {
    cat: 'chart', t: '移動平均線（MA）',
    what: '把過去 N 根 K 棒的收盤價平均後連成一條線。MA7 是近 7 根的平均，MA99 是近 99 根。均線越長越平滑、反應越慢。本站在 15 分、1 小時、4 小時圖畫 MA7 / 25 / 99（和幣安 App 一樣），日線、週線畫 MA20 / 50 / 200。',
    how: '價格在均線之上＝偏多；短均線在長均線之上（多頭排列）＝趨勢向上。短均線由下往上穿過長均線叫「黃金交叉」，反之叫「死亡交叉」。長期的 MA200 常被當作牛熊分界。',
    trap: '盤整時均線會一直交叉，照著交叉買賣會反覆停損（被「洗」）。均線是落後指標，交叉出現時往往已經漲了一段。',
    practice: '在 1 小時線上數一數最近的黃金交叉，有幾次之後真的漲了？幾次是假訊號？',
    live: () => {
      const d = I(); if (!d) return '';
      const s = d.short, l = d.long, row = (a, name) => (a.ms == null ? '' : `<br>${name}：價格 ${fmt(a.price)} ${a.price > a.ms ? '<b class="up">高於</b>' : '<b class="down">低於</b>'} MA${a.slow} ${fmt(a.ms)}${a.mf == null ? '' : `，MA${a.fast} ${a.mf > a.ms ? '在上（<span class="up">多頭排列</span>）' : '在下（<span class="down">空頭排列</span>）'}`}`);
      return `${state.selected} 的均線狀態：${row(s, '短期（' + shortTf() + '）')}${row(l, '長期（日線）') || '<br>長期（日線）：資料不足 200 天，無法計算 MA200'}`;
    },
  },
  structure: {
    cat: 'chart', t: '高低點結構',
    what: '把 K 線上的轉折低點、轉折高點連起來看：高點和低點都一個比一個高，叫上升結構；都一個比一個低，叫下降結構。本站的轉折點是「左右各 3 根 K 棒都比它高（或低）」的那一根。',
    how: '上升結構中，價格跌破最近一個轉折低點，代表結構被破壞，常是趨勢轉弱的第一個訊號；反過來，下降結構中突破前一個轉折高點，代表空方開始失去控制。做多的停損常放在最近轉折低點下方一點點。',
    trap: '轉折點要等後面幾根 K 棒走完才看得出來，所以永遠會慢幾根。盤整時高低點會來回交錯，這時結構沒有參考價值。',
    practice: '在 1 小時圖上用水平線標出最近兩個低點和兩個高點，判斷現在是上升、下降，還是盤整。',
    live: () => {
      const s = I()?.short; if (!s?.v2) return '';
      return `${state.selected} 最近的轉折低點約 ${s.stopL == null ? '—' : fmt(s.stopL)}、轉折高點約 ${s.stopS == null ? '—' : fmt(s.stopS)}（已各留一點 ATR 緩衝）。`;
    },
  },
  htf: {
    cat: 'chart', t: '大週期濾網（4 小時趨勢）',
    what: '短期建議會先看 4 小時圖的方向（價格在 4 小時 MA50 之上、而且 MA50 往上＝向上），再看 1 小時的訊號。4 小時線是把 1 小時 K 棒每 4 根合成一根算出來的。',
    how: '1 小時訊號跟 4 小時趨勢同方向時，分數小幅加強；方向相反時（例如 4 小時在跌、1 小時出現反彈訊號），分數打五折，可信度也會降一級。順著大方向做，勝率通常比逆勢高。',
    trap: '大週期剛要轉向的時候，濾網會晚一點才跟上，這段期間的好訊號也會被打折。濾網是讓你「少做錯」，不是保證做對。',
    practice: '把圖切到 4 小時看方向，再切回 1 小時，看看短期建議的第一條理由是不是跟你判斷的一樣。',
    live: () => {
      const s = I()?.short; if (!s?.v2) return '';
      return `${state.selected} 的 4 小時趨勢：<b class="${s.htf > 0 ? 'up' : s.htf < 0 ? 'down' : ''}">${s.htf > 0 ? '向上' : s.htf < 0 ? '向下' : '盤整'}</b>。`;
    },
  },
  backtest: {
    cat: 'site', t: '回測',
    what: '拿過去的資料，假裝回到當時、只看得到那個時間點以前的 K 線，照規則算出建議，再看之後價格怎麼走。短期建議卡下方的「🧪 回測新舊邏輯」會用最近幾個月的 1 小時 K 線，比較舊版（MA20 / 50）和新版短期邏輯。',
    how: '先看勝率有沒有明顯高於 50%、高於同期「隨便猜」的上漲比例，再看照著做、扣完手續費之後累積報酬是不是正的。多換幾個商品和持有時間，結果一致才比較可信。',
    trap: '回測好不代表未來好。行情從趨勢變成盤整時，同一套規則的表現可能完全相反；調整規則讓某一段回測變得很漂亮（過度擬合），實戰通常會失靈。',
    practice: '用 BTC、ETH 和一檔美股各跑一次 12 小時的回測，比較新舊版的勝率差距是不是每一檔都一樣。',
  },
  draw: {
    cat: 'chart', t: '畫線：支撐、壓力與趨勢線',
    what: '圖表上方的工具列可以畫趨勢線、水平線、區間和 Fib 回撤。線會跟著圖表縮放、拖曳，換週期也看得到。用游標點一下線條可以拖曳、刪除；水平線還可以直接設成價格通知。',
    how: '水平線：畫在價格好幾次跌不下去（支撐）或漲不上去（壓力）的位置。趨勢線：上漲時連接兩個以上的低點，下跌時連接高點。區間：框出價格來回盤整的範圍。Fib 回撤：從一段漲勢的低點拉到高點，看回檔時 38.2%、50%、61.8% 附近有沒有撐住。',
    trap: '同一張圖畫太多線，最後每個價位都像支撐。另外線是人畫的，每個人畫的不一樣，價格常常會「稍微穿過去再回來」，所以停損不要剛好設在線上，要留一點空間。',
    practice: '在日線找一條明顯的支撐畫水平線，點「🔔 設通知」，等價格回到這裡時看看它有沒有撐住。',
  },
  macd: {
    cat: 'momentum', t: 'MACD',
    what: '用快線（12 期 EMA）減慢線（26 期 EMA）得到 MACD 線，再取它的 9 期平均當訊號線；兩者的差畫成柱狀體。它衡量的是「趨勢的力道」。',
    how: '柱狀體由負轉正（黃金交叉）＝上漲動能增強；由正轉負（死亡交叉）＝動能轉弱。柱狀體越來越短，代表原本的趨勢正在減速。',
    trap: '在盤整區間 MACD 會頻繁交叉；而且它是落後指標。另外「價格創新高、MACD 卻沒創新高」（背離）只是警訊，不代表馬上反轉。',
    practice: '觀察柱狀體縮短後，價格是否也跟著轉彎，練習分辨「減速」和「反轉」。',
    live: () => {
      const d = I(); if (!d || d.short.h1 == null) return '';
      const s = d.short, cross = s.h0 != null && Math.sign(s.h0) !== Math.sign(s.h1), grow = s.h0 != null && Math.abs(s.h1) > Math.abs(s.h0);
      return `${state.selected} ${shortTf()} MACD 柱狀體為 <b class="${s.h1 > 0 ? 'up' : 'down'}">${s.h1 > 0 ? '正' : '負'}</b>${cross ? `，<b>剛出現${s.h1 > 0 ? '黃金' : '死亡'}交叉</b>` : `，而且正在${grow ? '放大（動能增強）' : '縮小（動能減弱）'}`}。`;
    },
  },
  rsi: {
    cat: 'momentum', t: 'RSI 相對強弱指標',
    what: '比較最近 14 根 K 棒「上漲幅度」和「下跌幅度」，算出 0～100 的數值。數值越高代表近期漲得越兇。',
    how: '高於 70 叫超買（漲多了，可能回檔），低於 30 叫超賣（跌多了，可能反彈），50 上下代表多空平衡。RSI 從 30 以下回升到 30 以上，比單純「低於 30」更有參考價值。',
    trap: '最常見的虧損：「RSI 超賣就抄底」。強烈的下跌趨勢裡 RSI 可以在 30 以下待很久，價格繼續跌；強勢上漲中 RSI 也能一直 70 以上。RSI 要搭配趨勢（均線）一起看。',
    practice: '找一次 RSI 跌破 30 的時候，看看接下來 10 根 K 棒是反彈還是續跌，並注意當時均線是不是空頭排列。',
    live: () => {
      const d = I(); if (!d) return '';
      const s = d.short.rsi, l = d.long.rsi; if (s == null) return '';
      return `${state.selected} ${shortTf()} RSI <b>${s.toFixed(0)}</b>（${zone(s)}）${l == null ? '，日線資料還不夠算 RSI' : `，日線 RSI <b>${l.toFixed(0)}</b>（${zone(l)}）`}。${s > 70 ? '短線偏熱，追價前先想好停損。' : s < 30 && d.short.ms != null && d.short.price < d.short.ms ? '雖然超賣，但價格在均線之下，小心「接刀」。' : ''}`;
    },
  },
  boll: {
    cat: 'momentum', t: '布林通道',
    what: '以 20 期均線為中軌，往上下各加減 2 個標準差畫出上軌和下軌。統計上大部分時間價格會落在通道裡。',
    how: '碰到上軌＝短期偏熱、碰到下軌＝短期偏冷；通道突然變窄（收斂）常是大行情前的平靜，之後的突破方向值得注意。',
    trap: '強勢趨勢中價格會「沿著上軌走」，碰上軌就放空會被軋。突破通道不是反轉訊號，而是波動放大的訊號。',
    practice: '找出通道最窄的一段，觀察之後價格往哪邊突破、走了多遠。',
    live: () => {
      const d = I(); if (!d) return '';
      const s = d.short, b = (s.price - s.lo) / (s.up - s.lo), w = (s.up - s.lo) / s.mid;
      return `${state.selected} 目前位在${shortTf()}通道的 <b>${(b * 100).toFixed(0)}%</b> 位置（0% = 下軌、100% = 上軌），通道寬度約 ${p1(w)}。`;
    },
  },
  atr: {
    cat: 'vol', t: 'ATR 平均真實波幅',
    what: '近 14 根 K 棒「平均每根會波動多少」，單位就是價格。ATR 越大代表這個商品越會跳。',
    how: '最實用的用途是設停損：停損放在進場價減 1.5～3 倍 ATR，才不會被正常波動洗出場。本站短期建議的「參考停損」就是 2×ATR，「參考目標」是 3×ATR（風險報酬比 1:1.5）。',
    trap: '用固定百分比（例如一律 3%）設停損。對波動大的幣種太窄、對大型股又太寬。用 ATR 讓停損跟著商品的個性調整。',
    practice: '下單前在風險檢查按「照 1% 風險法則」，看看停損距離（2×ATR）如何決定你該買多少。',
    live: () => {
      const d = I(); if (!d) return '';
      const s = d.short, l = d.long;
      return `${state.selected} ${shortTf()} ATR ≈ ${fmt(s.atr)}（價格的 ${p1(s.atr / s.price)}），日線 ATR ≈ ${fmt(l.atr)}（${p1(l.atr / l.price)}）。<br>做多參考停損：${fmt(s.price - 2 * s.atr)}，參考目標：${fmt(s.price + 3 * s.atr)}。`;
    },
  },
  slope: {
    cat: 'vol', t: '趨勢斜率（線性迴歸）',
    what: '把最近 30 根 K 棒的價格（取對數）畫一條最貼近的直線，看這條線是往上還是往下斜。',
    how: '斜率向上＝這段期間整體在漲，向下＝整體在跌。它比單看最後幾根 K 棒更不容易被雜訊影響。',
    trap: '斜率只描述「過去 30 根」，趨勢隨時可能改變；斜率很小時其實等於盤整，不要硬解讀方向。',
    practice: '切換 1 小時和日線，比較兩個週期的斜率方向是否一致。',
    live: () => {
      const d = I(); if (!d || !isFinite(d.short.slope)) return '';
      const s = d.short.slope, l = d.long.slope;
      return `${shortTf()}：平均每根 K 棒 <b class="${cl(s)}">${pct(s * 100)}</b>；日線：平均每天 <b class="${cl(l)}">${pct(l * 100)}</b>。`;
    },
  },
  score: {
    cat: 'site', t: '綜合分數與建議',
    what: '本站把各項指標各自「投票」，加權後換算成 −100～+100 的分數：+45 以上強烈偏多、+15 以上偏多、−15～+15 中性、更低則偏空。長期看日線的 MA50 / 200、MACD、RSI、布林通道和斜率；短期另外設計，看 4 小時趨勢、MA7 / 25 / 99、高低點結構、MACD 動能變化和成交量。',
    how: '短期建議用小週期、適合數小時～數天；長期建議用日線、適合數週～數月。兩者方向一致時訊號比較可信；短期偏多但長期偏空，代表可能只是空頭中的反彈。',
    trap: '把分數當成「會漲的機率」。所有指標都是由過去價格算出來的，常常同時對、同時錯。分數只告訴你目前的技術面狀態，不能取代停損與部位控管。',
    practice: '記錄 5 次「強烈偏多」時進場的結果，再到績效分析看勝率——你會發現風險控管比訊號更重要。',
    live: () => {
      const d = I(); if (!d) return '';
      const f = a => `<b class="${cl(a.score)}">${(a.score * 100 >= 0 ? '+' : '') + (a.score * 100).toFixed(0)} 分</b>（${a.verdict}）`;
      return `${state.selected}：短期 ${f(d.short)}，長期 ${f(d.long)}。${Math.sign(d.short.score) !== Math.sign(d.long.score) && Math.abs(d.short.score) > 0.15 && Math.abs(d.long.score) > 0.15 ? '<br>短期與長期方向相反，訊號較不可靠。' : ''}`;
    },
  },
  conf: {
    cat: 'site', t: '建議的可信度',
    what: '同樣的指標，用在資料充足、波動正常的商品上比較有參考價值；用在剛上市的新幣、或一天動輒漲跌 10% 的幣上就容易失準。所以每個建議旁邊會標「可信度 高 / 中 / 低」。',
    how: '資料太少（算不出慢速均線）或日波動超過 5% 時會降低可信度，分數也會往中間壓。另外在高波動的單邊行情裡，「超賣就反彈、超買就回檔」這類逆勢訊號很常失靈，所以會改成不計分或少扣分。停損也會放寬到 3×ATR，並建議把部位縮小。',
    trap: '看到「強烈偏多」就忽略旁邊的「可信度 低」。可信度低的時候，最重要的是把部位縮小、停損設好，而不是猜方向。',
    practice: '把一檔主流幣（例如 BTC）和一檔剛上市的新幣放進自選清單，比較兩者的可信度和日波動，再用風險檢查看看同樣金額下停損會差多少。',
    live: () => {
      const d = I(); if (!d) return '';
      const L = { high: '高', mid: '中', low: '低' }, f = a => `<b>${L[a.conf]}</b>${a.warn.length ? `（${a.warn.join('、')}）` : ''}`;
      return `${state.selected}：短期可信度 ${f(d.short)}；長期可信度 ${f(d.long)}。${d.long.vol != null ? `日波動約 <b>${(d.long.vol * 100).toFixed(1)}%</b>。` : ''}`;
    },
  },
  forecast: {
    cat: 'site', t: '統計預測',
    what: '用近 90 根 K 棒的趨勢（打五折，且累積幅度不超過半個標準差，避免把暴漲暴跌直接外推）和波動率，推算未來價格的機率分布：中位數、68% 和 95% 區間、上漲機率。',
    how: '重點是「區間有多寬」而不是中位數。區間很寬代表接下來可能大漲也可能大跌，部位就要放小。',
    trap: '把中位數當目標價。模型看不到新聞、財報、監管、駭客事件；95% 區間代表大約每 20 次就有 1 次會跑出去。',
    practice: '記下今天「7 天後 68% 區間」，一週後回來看價格有沒有落在裡面。',
    live: () => {
      const d = I(); if (!d?.dm) return '';
      const s = d.dm.sigma, n = isEquity(state.selected) ? 5 : 7;
      return `${state.selected} 日波動率約 <b>${p1(s)}</b>：一天內約 68% 機率在 ±${p1(s)} 以內，${n} 天後大約在 ±${p1(s * Math.sqrt(n))} 以內（未計趨勢）。`;
    },
  },
  band: {
    cat: 'site', t: '68% / 95% 機率區間',
    what: '根據常態分布：價格約有 68% 的機率落在 ±1 個標準差（虛線）內、約 95% 的機率落在 ±2 個標準差（點線）內。時間越久，區間越寬（約與時間的平方根成正比）。',
    how: '可以用 95% 區間的下緣評估「最壞情況大概跌到哪」，再回推這筆最多能買多少。',
    trap: '市場的極端行情比常態分布更常見（肥尾）。暴跌時價格常常直接穿過 95% 區間，所以永遠要有停損，不能只靠區間。',
    practice: '看看圖上過去的價格，有多少比例真的落在這種寬度的範圍裡。',
    live: () => L.forecast.live(),
  },
  ordtype: {
    cat: 'order', t: '市價單、限價單、停損單',
    what: '市價單：用現在的價格立刻成交。限價單：指定價格，買單要價格跌到這裡、賣單要漲到這裡才成交。停損 / 觸價單：價格「跌破」（賣出）或「漲破」（買進）觸發價時，用市價成交。',
    how: '進場可以用限價單在支撐附近等；進場後馬上掛一張停損單，把「看錯時要出場的價格」先決定好。',
    trap: '只掛進場單不掛停損，等虧損擴大才想處理，最後往往凹單到更大的虧損。真實市場中停損單在跳空時會以更差的價格成交（滑價）。',
    practice: '下一筆練習單成交後，立刻在風險檢查按「幫我掛停損單」。',
  },
  lev: {
    cat: 'order', t: '槓桿',
    what: '只拿出一部分錢（保證金）就能操作更大的部位。10 倍槓桿：拿 100 元保證金操作 1,000 元的部位，價格漲跌 1%，你的保證金就賺賠 10%。',
    how: '槓桿決定了「價格反向多少就被強制平倉」：大約是 1 ÷ 槓桿倍數。新手練習建議 ≤ 3 倍，而且停損價必須在強平價之前。',
    trap: '以為高槓桿＝賺更多。高槓桿最常見的結局是正常波動就把你強平，連看對方向的機會都沒有。真正控制風險的是「這筆最多虧多少」，不是槓桿。',
    practice: '同樣的部位分別用 2x、20x 開倉，看看預估強平價差多少。',
    live: () => {
      const rows = [2, 3, 5, 10, 20, 50, 100].map(x => `${x}x：約 ${p1(Math.max(0, 1 - (1 - 1 / x) / (1 - 0.005)))}`);
      return `加密貨幣做多時，價格反向多少會強平（不含手續費）：<br>${rows.join('、')}`;
    },
  },
  margin: {
    cat: 'order', t: '保證金',
    what: '開合約倉位時押在交易所的錢，等於「倉位價值 ÷ 槓桿」。本站是逐倉：每個商品的倉位只用自己的保證金，被強平最多賠掉這筆保證金。',
    how: '保證金加上未實現損益，就是這個倉位現在還值多少。跌到低於「維持保證金」（加密貨幣 0.5%、美股 25～30%）就會被強制平倉。',
    trap: '一被強平就再開更高槓桿想「凹回來」。連續強平是帳戶歸零最快的方式。',
    practice: '把單筆保證金控制在總資產 5～10% 以內，觀察績效分析的最大回撤變化。',
    live: () => marginLive(),
  },
  liq: {
    cat: 'order', t: '強制平倉價（強平價）',
    what: '價格碰到這裡時，系統會自動把你的合約倉位平掉，保證金全部賠光。做多的強平價在現價下方、做空在上方。',
    how: '強平價離現價越近越危險。一定要在碰到強平價之前，先用自己的停損出場。',
    trap: '以為「再等一下就會回來」。強平不會等你，而且在真實交易所，急跌時可能還沒到強平價就被平倉。',
    practice: '開倉時看風險檢查顯示的「反向多少會強平」，練習讓它大於 2×ATR 的停損距離。',
    live: () => marginLive(),
  },
  roe: {
    cat: 'order', t: 'ROE（保證金報酬率）',
    what: '未實現損益 ÷ 保證金。10 倍槓桿下價格漲 2%，ROE 就是 +20%。',
    how: 'ROE 看起來很大，但對整個帳戶的影響要看保證金占總資產多少。判斷績效請看「總資產」的變化。',
    trap: '被 ROE 的大數字影響情緒：+50% 就捨不得停利、−50% 就不敢停損。',
    practice: '比較一筆倉位的 ROE 和它讓總資產變動了多少 %。',
    live: () => marginLive(true),
  },
  size: {
    cat: 'risk', t: '部位大小與 1% 風險法則',
    what: '一筆交易「看錯、停損出場時」最多虧掉總資產的 1%（積極者最多 2%）。先決定停損價，再回推能買多少：數量 = 總資產 × 1% ÷（進場價 − 停損價）。',
    how: '停損距離越遠（波動越大的商品），能買的數量就越少；這樣不管交易什麼，每次看錯的代價都差不多。另外單一商品最好不超過總資產 20～30%，避免一個利空重傷整個帳戶。',
    trap: '看好就重壓、全押。連錯 5 次：每次虧 1% 只少約 5%；每次虧 20% 會少掉 67%。',
    practice: '下單時在風險檢查按「照 1% 風險法則」，讓系統幫你算數量，連續練習 10 筆。',
    live: () => {
      if (!P()) return '';
      const T = paperTotals(), S = perfStats();
      return `你的總資產 ${money(T.equity, rate())}，1% ＝ <b>${money(T.equity * 0.01, rate())}</b>：這就是每一筆交易看錯時建議的最大虧損。目前持倉占總資產 ${p1(S.exposure)}。`;
    },
  },
  stop: {
    cat: 'risk', t: '停損',
    what: '事先決定好「價格到哪裡就代表我看錯了」，並掛單執行。停損是交易成本，不是失敗。',
    how: '停損放在「技術上看錯」的位置：跌破前低、跌破均線、或 2×ATR 之外。進場同時就掛停損單，之後只能往有利的方向移動（例如獲利後上移到成本），不要往不利的方向放寬。',
    trap: '①不設停損；②設了但價格快到時取消；③停損設太近，正常波動就被洗掉。三種都會讓虧損大於計畫。',
    practice: '每一筆練習交易都掛停損單，到成交紀錄裡檢查：有沒有任何一筆虧損大於計畫的 1%？',
    live: () => {
      const d = I(); if (!d) return '';
      const s = d.short;
      return `${state.selected} 依 2×ATR 的參考停損：做多 ${fmt(s.price - 2 * s.atr)}（${pct(-2 * s.atr / s.price * 100)}）、做空 ${fmt(s.price + 2 * s.atr)}。`;
    },
  },
  rr: {
    cat: 'risk', t: '風險報酬比與勝率',
    what: '風險報酬比＝預期賺的 ÷ 可能賠的。1:2 代表賭賠 1 元、賺 2 元。',
    how: '只要賺賠比夠好，勝率不到一半也能賺錢：賺賠比 1:2 時，勝率只要超過 33% 就能打平（未計手續費）。損益兩平勝率 ＝ 1 ÷（1 ＋ 賺賠比）。',
    trap: '小賺就跑、大賠卻凹著——勝率很高卻還是虧錢，這是新手最常見的績效型態。',
    practice: '在績效分析看「平均獲利 / 虧損」的賺賠比，再對照你的勝率是否高於損益兩平勝率。',
    live: () => {
      if (!P()) return '';
      const S = perfStats(); if (!S.avgW || !S.avgL) return '平倉後至少要有 1 筆獲利、1 筆虧損，才能計算你的賺賠比。';
      const rr = S.avgW / -S.avgL, be = 1 / (1 + rr);
      return `你的賺賠比 <b>${rr.toFixed(2)}</b>，損益兩平需要勝率 ${p1(be)}；你的實際勝率 <b class="${S.winRate >= be ? 'up' : 'down'}">${p1(S.winRate)}</b>${S.winRate >= be ? '，目前有正期望值。' : '，要嘛提高賺賠比（讓獲利跑）、要嘛提高勝率。'}`;
    },
  },
  checklist: {
    cat: 'risk', t: '進場前檢查清單',
    list: [
      '大方向：日線 / 長期建議是什麼？我是順勢還是逆勢？',
      '進場理由：哪幾個指標支持？有沒有互相矛盾（例如 RSI 超賣但均線空頭）？',
      '停損價：看錯時要在哪裡出場？（例如 2×ATR 之外、前低之下）',
      '數量：照 1% 風險法則算過了嗎？單一商品有沒有超過總資產 20～30%？',
      '合約：停損價在強平價之前嗎？槓桿是不是 ≤ 3 倍？',
      '出場計畫：目標價在哪？風險報酬比至少 1:1.5 嗎？',
      '事後檢討：交易後到績效分析記錄這筆做對 / 做錯了什麼。',
    ],
    trap: '有寫在計畫裡的交易，才是練習；憑感覺的交易，只是在模擬賭博。',
  },
  mdd: {
    cat: 'perf', t: '最大回撤',
    what: '總資產從歷史最高點最多跌了多少 %。它衡量「最糟的時候有多痛」。',
    how: '虧損越大，要回本越難：−10% 需要 +11% 才回本；−20% 需要 +25%；−30% 需要 +43%；−50% 需要 +100%；−80% 需要 +400%。所以控制回撤比追求報酬更重要。',
    trap: '只看總報酬不看回撤。同樣賺 30%，回撤 10% 和回撤 60% 是完全不同等級的風險。',
    practice: '設定一個自己的上限（例如 15%），回撤接近時先降低部位、停下來檢討。',
    live: () => {
      if (!P()) return ''; const S = perfStats();
      return `你的帳戶最大回撤 <b class="${S.maxDD > 0.2 ? 'down' : ''}">${p1(S.maxDD)}</b>${S.maxDD > 0 ? `，要漲 ${p1(1 / (1 - S.maxDD) - 1)} 才能回到高點` : ''}。`;
    },
  },
  sharpe: {
    cat: 'perf', t: '夏普值',
    what: '平均報酬 ÷ 報酬的波動（年化）。代表「每承擔 1 單位的波動，換到多少報酬」。',
    how: '> 1 算不錯、> 2 很優秀、< 0 代表承擔了風險卻在虧錢。兩個策略報酬一樣時，夏普值高的比較穩。',
    trap: '交易天數太少時夏普值不可靠；短期運氣好也可能出現很漂亮的數字。',
    practice: '持續練習 30 天以上再看夏普值，並和 BTC、S&P 500 比較。',
    live: () => { if (!P()) return ''; const S = perfStats(); return S.sharpe == null ? '需要 7 天以上的帳戶紀錄才會計算。' : `你的夏普值 <b>${S.sharpe.toFixed(2)}</b>。`; },
  },
  vol: {
    cat: 'perf', t: '年化波動率',
    what: '總資產每天漲跌幅的標準差，換算成一年。數字越大代表帳戶起伏越劇烈。',
    how: '比特幣的年化波動常在 50～80%、S&P 500 約 15～20%。如果你的帳戶波動遠大於你交易的商品，通常是槓桿或部位太大。',
    trap: '以為波動大才賺得多。高波動常伴隨大回撤，心理上也更容易做出衝動決定。',
    practice: '試著把波動壓在你能睡得著覺的程度。',
    live: () => { if (!P()) return ''; const S = perfStats(); return S.vol == null ? '需要 7 天以上的帳戶紀錄才會計算。' : `你的帳戶年化波動 <b>${p1(S.vol)}</b>。`; },
  },
  winrate: {
    cat: 'perf', t: '勝率',
    what: '平倉的交易中，賺錢的比例。',
    how: '勝率要和賺賠比一起看（見「風險報酬比與勝率」）。趨勢策略勝率常常只有 35～45%，靠少數大賺撐起績效。',
    trap: '追求高勝率而小賺就跑，結果幾次大賠就吃掉所有獲利。',
    practice: '同時看勝率和平均獲利 / 虧損，算出你的期望值。',
    live: () => L.rr.live(),
  },
  pf: {
    cat: 'perf', t: '獲利因子',
    what: '所有獲利交易的總和 ÷ 所有虧損交易的總和。',
    how: '> 1 代表整體賺錢；1.5 以上算穩健；< 1 代表策略正在虧錢，應該停下來檢討而不是加碼。',
    trap: '交易次數太少（例如 5 筆）時，數字只是運氣。至少累積 20～30 筆再評估。',
    practice: '累積 20 筆以上平倉紀錄後，看看獲利因子是否大於 1。',
    live: () => { if (!P()) return ''; const S = perfStats(); return S.pf == null ? '還沒有平倉紀錄。' : `你的獲利因子 <b class="${S.pf >= 1 ? 'up' : 'down'}">${S.pf === Infinity ? '∞' : S.pf.toFixed(2)}</b>（平倉 ${S.closed} 次${S.closed < 20 ? '，樣本還太少' : ''}）。`; },
  },
};

function marginLive(roe) {
  if (!P()) return '';
  const ms = Object.entries(P().margin || {});
  if (!ms.length) return '你目前沒有合約倉位。';
  return ms.map(([sym, pos]) => {
    const px = state.tickers[sym]?.price, liq = liqPrice(sym, pos);
    if (px == null) return `${sym}：等待報價…`;
    const dist = liq ? Math.abs(px - liq) / px : null, r = mPnl(sym, pos, px) / pos.margin;
    return `${sym} ${pos.lev}x ${dirText(pos.dir)}單：${roe ? `ROE <b class="${cl(r)}">${pct(r * 100)}</b>` : `距離強平價 ${fmt(liq, sym)} 還有 <b class="${dist < 0.05 ? 'down' : ''}">${dist == null ? '—' : p1(dist)}</b>`}`;
  }).join('<br>');
}

/* ---------- ⓘ 說明卡 ---------- */
function entryHtml(k, full) {
  const e = L[k]; if (!e) return '';
  let live = '';
  try { live = e.live ? e.live() : ''; } catch (err) { console.warn(err); }
  return `${live ? `<div class="lp-live">📍 ${live}</div>` : ''}
    ${e.what ? `<p><b>這是什麼</b>${e.what}</p>` : ''}
    ${e.how ? `<p><b>怎麼看</b>${e.how}</p>` : ''}
    ${e.list ? `<ol class="lp-list">${e.list.map(x => `<li>${x}</li>`).join('')}</ol>` : ''}
    ${e.trap ? `<p class="lp-trap"><b>⚠ 常見誤區</b>${e.trap}</p>` : ''}
    ${e.practice ? `<p class="lp-practice"><b>🎯 練習</b>${e.practice}</p>` : ''}
    ${full ? '' : `<button type="button" class="link" data-learn-full="${k}">📘 在指標教室看全部 →</button>`}`;
}
const pop = $('#learn-pop');
let popKey = null, popAnchor = null;
function openPop(k, anchor) {
  if (!L[k]) return;
  popKey = k; popAnchor = anchor;
  pop.innerHTML = `<div class="lp-head"><b>${L[k].t}</b><button type="button" class="x" data-pop-close aria-label="關閉">✕</button></div><div class="lp-body">${entryHtml(k)}</div>`;
  pop.hidden = false;
  placePop();
}
function placePop() {
  if (pop.hidden) return;
  const narrow = innerWidth < 640;
  pop.classList.toggle('sheet', narrow);
  if (narrow || !popAnchor?.isConnected) { pop.style.left = pop.style.top = ''; return; }
  const r = popAnchor.getBoundingClientRect(), w = pop.offsetWidth, h = pop.offsetHeight;
  let top = r.bottom + 6;
  if (top + h > innerHeight - 8 && r.top - h - 6 > 8) top = r.top - h - 6;
  pop.style.left = Math.max(8, Math.min(innerWidth - w - 8, r.left - 20)) + scrollX + 'px';
  pop.style.top = Math.max(8, top) + scrollY + 'px';
}
function closePop() { pop.hidden = true; popKey = popAnchor = null; }
addEventListener('resize', placePop);

document.addEventListener('click', e => {
  const b = e.target.closest('[data-learn]');
  if (b) { e.preventDefault(); e.stopPropagation(); if (popKey === b.dataset.learn && !pop.hidden) closePop(); else openPop(b.dataset.learn, b); return; }
  const f = e.target.closest('[data-learn-full]');
  if (f) { closePop(); openClass(f.dataset.learnFull); return; }
  if (e.target.closest('[data-pop-close]') || (!pop.hidden && !pop.contains(e.target))) closePop();
}, true);
addEventListener('keydown', e => { if (e.key === 'Escape') { closePop(); $('#learn-modal').hidden = true; } });

// 指標數值更新時，開著的說明卡也跟著更新
window.onIndicators = () => {
  if (!pop.hidden && popKey) { const body = pop.querySelector('.lp-body'); if (body) body.innerHTML = entryHtml(popKey); }
};

/* ---------- 指標教室 ---------- */
function openClass(k) {
  $('#learn-toc').innerHTML = CATS.map(([c, n]) => `<button type="button" data-goto="${c}">${n}</button>`).join('');
  $('#learn-body').innerHTML = CATS.map(([c, n]) => `<h3 class="lc-cat" id="lc-cat-${c}">${n}</h3>` +
    Object.entries(L).filter(([, e]) => e.cat === c).map(([key, e]) =>
      `<details class="lc" id="lc-${key}"${key === k ? ' open' : ''}><summary>${e.t}</summary><div class="lc-body">${entryHtml(key, true)}</div></details>`).join('')).join('') +
    '<p class="note">所有說明都是一般教育內容，不是投資建議。模擬交易沒有滑價、流動性與心理壓力，真實交易前請先用小金額驗證。</p>';
  $('#learn-modal').hidden = false;
  const box = $('#learn-modal .modal-box');
  if (k) requestAnimationFrame(() => { const el = $('#lc-' + k); if (el) box.scrollTop = el.offsetTop - $('#learn-toc').offsetHeight - 16; });
  else box.scrollTop = 0;
}
$('#learn-btn').addEventListener('click', () => openClass());
$('#learn-close').addEventListener('click', () => ($('#learn-modal').hidden = true));
$('#learn-modal').addEventListener('click', e => {
  if (e.target.id === 'learn-modal') e.target.hidden = true;
  const g = e.target.closest('[data-goto]');
  if (g) { const el = $('#lc-cat-' + g.dataset.goto); $('#learn-modal .modal-box').scrollTop = el.offsetTop - $('#learn-toc').offsetHeight - 16; }
});
$('#tour-start').addEventListener('click', () => { $('#learn-modal').hidden = true; startTour(); });

/* ---------- 新手導覽 ---------- */
const STEPS = [
  ['#learn-btn', '歡迎來到模擬交易練習網', '用虛擬資金練習「讀懂指標、風險管控、下單流程」就算失敗了也沒有任何損失。接下來看看這個網站可以做什麼'],
  ['#watch-panel', '① 自選清單', '輸入代號加入加密貨幣（BTC）、美股（NVDA）或台股（2330），點一下就會顯示圖表。「長期訊號」是日線指標的綜合判斷。'],
  ['#detail-panel .chart-wrap', '② K 線圖', '滾輪或雙指縮放、拖曳看過去的資料，上方工具列可以畫趨勢線、水平線。黃、藍、粉紅三條是均線（小時圖 MA7 / 25 / 99，日線 MA20 / 50 / 200）；右側紫色虛線是統計預測的「可能範圍」，不是目標價。'],
  ['#detail-panel .advice-grid', '③ 短期 / 長期建議', '由均線、MACD、RSI、布林通道、趨勢斜率投票算出分數。ⓘ：看這個指標是什麼、怎麼看、目前數值代表什麼、新手常犯的錯。'],
  ['#forecast-card', '④ 機率預測', '區間越寬代表風險越大。用它來決定停損和部位大小。'],
  ['#order-form', '⑤ 模擬下單', '現貨、合約（槓桿 / 做空）、市價 / 限價 / 停損單都能練習。輸入數量後，下方的「🛡 風險檢查」會提醒槓桿過高、部位太大、沒有停損，還能一鍵用 1% 風險法則算數量、幫你掛停損單。'],
  ['#paper-tabs', '⑥ 持倉與績效分析', '練習一段時間後到「績效分析」檢討：最大回撤、夏普值、勝率、獲利因子，並和 BTC、S&P 500 比較。'],
  ['#alert-panel', '⑦ 價格通知', '設定到價提醒，也能綁定 LINE：掛單成交、強制平倉都會推播。'],
  ['#learn-btn', '📘 隨時回來複習', '所有指標和風險觀念都整理在「指標教室」，導覽也能從這裡重看。建議流程：看懂指標 → 小部位進場並同時設停損 → 定期看績效檢討。'],
];
const tour = $('#tour'), hole = $('#tour-hole'), card = $('#tour-card');
let step = -1;
function startTour() { closePop(); step = 0; tour.hidden = false; document.body.classList.add('touring'); showStep(); }
function endTour() {
  tour.hidden = true; step = -1; document.body.classList.remove('touring');
  try { localStorage.setItem('tourDone', '1'); } catch { /* 無痕模式 */ }
}
function showStep() {
  const [sel, title, text] = STEPS[step], el = document.querySelector(sel);
  if (!el || !el.getClientRects().length) { if (step < STEPS.length - 1) { step++; showStep(); } else endTour(); return; }
  const r0 = el.getBoundingClientRect();
  el.scrollIntoView({ block: r0.height > innerHeight * 0.55 ? 'start' : 'center', behavior: 'auto' });
  card.innerHTML = `<div class="tc-step">${step + 1} / ${STEPS.length}</div><h3>${title}</h3><p>${text}</p>
    <div class="tc-btns"><button type="button" data-tour="skip" class="link">${step === STEPS.length - 1 ? '' : '跳過導覽'}</button>
    <span>${step ? '<button type="button" data-tour="prev">上一步</button>' : ''}
    <button type="button" data-tour="next" class="primary">${step === STEPS.length - 1 ? '開始練習' : '下一步'}</button></span></div>`;
  requestAnimationFrame(placeTour);
  card.querySelector('[data-tour="next"]').focus({ preventScroll: true });
}
function placeTour() {
  if (step < 0) return;
  const el = document.querySelector(STEPS[step][0]); if (!el) return;
  const r = el.getBoundingClientRect(), pad = 6;
  const top = Math.max(4, r.top - pad), bottom = Math.min(innerHeight - 4, r.bottom + pad);
  Object.assign(hole.style, { left: Math.max(4, r.left - pad) + 'px', top: top + 'px', width: Math.min(innerWidth - 8, r.width + pad * 2) + 'px', height: Math.max(0, bottom - top) + 'px' });
  const w = card.offsetWidth, h = card.offsetHeight;
  let y;
  if (innerHeight - bottom >= h + 16) y = bottom + 10;
  else if (top >= h + 16) y = top - h - 10;
  else y = innerHeight - h - 12;
  card.style.top = Math.max(8, y) + 'px';
  card.style.left = Math.max(8, Math.min(innerWidth - w - 8, r.left)) + 'px';
}
card.addEventListener('click', e => {
  const a = e.target.closest('[data-tour]')?.dataset.tour; if (!a) return;
  if (a === 'skip') endTour();
  else if (a === 'prev') { step = Math.max(0, step - 1); showStep(); }
  else if (step >= STEPS.length - 1) endTour();
  else { step++; showStep(); }
});
addEventListener('resize', () => requestAnimationFrame(placeTour));
addEventListener('scroll', () => step >= 0 && requestAnimationFrame(placeTour), { passive: true });
addEventListener('keydown', e => {
  if (step < 0) return;
  if (e.key === 'Escape') endTour();
  else if (e.key === 'ArrowRight') card.querySelector('[data-tour="next"]')?.click();
  else if (e.key === 'ArrowLeft' && step) { step--; showStep(); }
});
window.startTour = startTour;
// 第一次來的使用者自動開始導覽
let seen = '1';
try { seen = localStorage.getItem('tourDone'); } catch { /* 無痕模式 */ }
if (!seen) setTimeout(() => { if (step < 0 && document.querySelector('.modal:not([hidden])') == null) startTour(); }, 1500);

/* ---------- 下單前風險檢查 ---------- */
const riskBox = $('#ord-risk');
let riskAct = {}, riskHtml = null;
// 參考停損：選取中的商品用 2×ATR；其他商品用 5%
function stopFor(sym, dir, ref) {
  const d = I();
  const dist = d && d.sym === sym && d.short.atr > 0 ? 2 * d.short.atr : ref * 0.05;
  const basis = d && d.sym === sym && d.short.atr > 0 ? '2×ATR' : '5%';
  const price = dir === 'long' ? ref - dist : ref + dist;
  return price > 0 ? { price, basis } : null;
}
const hasStop = (sym, margin, side) => P().orders.some(o => o.sym === sym && o.type === 'stop' && o.side === side && (o.mode === 'margin') === margin);
window.renderRisk = function renderRisk() {
  if (!riskBox) return;
  const sym = ordSym(), p = P();
  const out = (items, act = {}) => {
    riskAct = act;
    const html = items.length ? `<div class="risk-head">🛡 風險檢查 ${ib('size', '部位大小')}</div>` + items.map(([lv, t]) => `<div class="risk ${lv}">${t}</div>`).join('') : '';
    if (riskHtml !== html) riskBox.innerHTML = riskHtml = html;
    riskBox.hidden = !html;
  };
  if (!sym || !p) return out([]);
  const margin = ordMode === 'margin';
  if (margin && isTW(sym)) return out([]);
  const t = state.tickers[sym], type = $('#ord-type').value, uf = usdFx(sym);
  const qty = parseFloat($('#ord-qty').value);
  const px = type === 'market' ? t?.price : parseFloat($('#ord-price').value) / fx(sym);
  const E = paperTotals().equity;
  const mpos = p.margin?.[sym], spos = p.positions[sym];
  const dir = margin ? sideDir(ordSide) : 'long';
  const opening = margin ? !(mpos && mpos.dir !== dir) : ordSide === 'buy';
  const items = [], act = {};
  const ok = E > 0 && px > 0;

  if (opening && ok) {
    // 有填「成交後停損價」就用它；沒填就用參考停損，並提供一鍵帶入
    const mySl = parseFloat($('#ord-sl').value) / fx(sym);
    const validSl = mySl > 0 && (dir === 'long' ? mySl < px : mySl > px);
    const ref = stopFor(sym, dir, px);
    const st = validSl ? { price: mySl, basis: '你設的停損' } : ref;
    if (mySl > 0 && !validSl) items.push(['danger', `成交後停損價 ${fmt(mySl, sym)} 要${dir === 'long' ? '低' : '高'}於進場價，否則一成交就會被停損。`]);
    else if (validSl) items.push(['ok', `成交後會自動掛停損單 @ ${fmt(mySl, sym)}（只平倉，倉位平掉會自動取消）。`]);
    else if (ref) { act.sl = ref.price; items.push(['tip', `成交後自動停損：<button type="button" class="mini" data-risk="sl">🛑 帶入參考停損 ${fmt(ref.price, sym)}（${ref.basis}）</button>`]); }
    if (qty > 0) {
      const n = qty * px * uf;
      if (margin) {
        const lev = ordLev();
        const sim = mpos ? { dir, qty: mpos.qty + qty, entry: (mpos.entry * mpos.qty + px * qty) / (mpos.qty + qty), margin: mpos.margin + n / lev } : { dir, qty, entry: px, margin: n / lev };
        const liq = liqPrice(sym, sim), dist = liq ? Math.abs(px - liq) / px : null;
        if (dist != null) items.push([dist < 0.05 ? 'danger' : dist < 0.15 ? 'warn' : 'ok',
          `${lev}x 槓桿：價格反向約 <b>${p1(dist)}</b> 就會強制平倉（強平價 ${fmt(liq, sym)}）${lev >= 20 ? '。新手建議 ≤ 3 倍' : ''} ${ib('liq', '強平價')}`]);
        if (st && liq && (dir === 'long' ? st.price <= liq : st.price >= liq))
          items.push(['danger', `參考停損 ${fmt(st.price, sym)}（${st.basis}）在強平價之外：停損還沒到就會先被強平。請降低槓桿或減少數量。`]);
        const m = n / lev;
        if (m / E > 0.1) items.push(['warn', `這筆保證金佔總資產 <b>${p1(m / E)}</b>，一旦強平帳戶就少掉這麼多。建議單筆保證金 ≤ 5～10%。`]);
        if (n / E > 3) items.push(['warn', `倉位價值是總資產的 <b>${(n / E).toFixed(1)} 倍</b>，價格每動 1%，總資產就動 ${(n / E).toFixed(1)}%。`]);
      } else {
        const share = (n + (spos ? spos.qty * (t?.price || px) * uf : 0)) / E;
        if (share > 0.3) items.push([share > 0.6 ? 'danger' : 'warn', `買進後 ${sym} 佔總資產 <b>${p1(share)}</b>。建議單一商品 ≤ 20～30%，避免一個利空就重傷帳戶。`]);
      }
      if (st) {
        const per = Math.abs(px - st.price) * uf, loss = qty * per, r = loss / E;
        let q = roundQty(sym, E * 0.01 / per);
        const cap = roundQty(sym, p.cash / (px * uf * (margin ? 1 / ordLev() + mFeeRate(sym) : 1 + feeRate(sym, 'buy'))));
        q = Math.min(q, cap);
        act.size = q;
        items.push([r > 0.02 ? 'warn' : 'ok', `若在參考停損 ${fmt(st.price, sym)}（${st.basis}）出場，這筆約虧 <b>${money(loss, rate())}</b>（總資產 ${p1(r)}）。${r > 0.02 ? '超過 2%，建議減少數量。' : ''}
          ${q > 0 && Math.abs(q - qty) / qty > 0.02 ? `<button type="button" class="mini" data-risk="size">📐 照 1% 風險法則改成 ${q}</button>` : ''}`]);
      }
    } else if (st) {
      const per = Math.abs(px - st.price) * uf;
      let q = roundQty(sym, E * 0.01 / per);
      const cap = roundQty(sym, p.cash / (px * uf * (margin ? 1 / ordLev() + mFeeRate(sym) : 1 + feeRate(sym, 'buy'))));
      q = Math.min(q, cap); act.size = q;
      items.push(['tip', `下單前先決定「看錯時在哪出場」。參考停損 ${fmt(st.price, sym)}（${st.basis}）${q > 0 ? `，依 1% 風險法則建議數量 <b>${q}</b> <button type="button" class="mini" data-risk="size">📐 帶入</button>` : ''} ${ib('stop', '停損')}`]);
    }
  }
  // 已有部位但沒有停損單
  const fillingStop = type === 'stop' && !opening;
  if (!fillingStop) {
    if (spos?.qty > 0 && !hasStop(sym, false, 'sell')) {
      const st = t?.price && stopFor(sym, 'long', t.price);
      if (st) { act.spot = st.price; items.push(['warn', `你的 ${sym} 現貨部位還沒有停損單。 <button type="button" class="mini" data-risk="spot">🛑 幫我掛停損單（${fmt(st.price, sym)}，${st.basis}）</button>`]); }
    }
    if (mpos && !hasStop(sym, true, mpos.dir === 'long' ? 'sell' : 'buy')) {
      const st = t?.price && stopFor(sym, mpos.dir, t.price), liq = liqPrice(sym, mpos);
      if (st) {
        const beyond = liq && (mpos.dir === 'long' ? st.price <= liq : st.price >= liq);
        const sp = beyond ? (mpos.dir === 'long' ? liq + (t.price - liq) * 0.3 : liq - (liq - t.price) * 0.3) : st.price;
        act.margin = sp;
        items.push(['warn', `你的 ${sym} 合約${dirText(mpos.dir)}單還沒有停損單${beyond ? '（2×ATR 已超過強平價，改設在強平價之前）' : ''}。 <button type="button" class="mini" data-risk="margin">🛑 幫我掛停損單（${fmt(sp, sym)}）</button>`]);
      }
    }
  }
  out(items, act);
};
riskBox?.addEventListener('click', e => {
  const b = e.target.closest('[data-risk]'); if (!b) return;
  const sym = ordSym(), k = b.dataset.risk; if (!sym) return;
  const setPrice = v => { $('#ord-type').value = 'stop'; syncOrdType(); $('#ord-price').value = +(v * fx(sym)).toPrecision(6); };
  if (k === 'size') $('#ord-qty').value = riskAct.size;
  else if (k === 'sl') $('#ord-sl').value = +(riskAct.sl * fx(sym)).toPrecision(6);
  else if (k === 'spot') {
    const pos = P().positions[sym]; if (!pos) return;
    const pend = P().orders.filter(o => o.sym === sym && o.side === 'sell' && o.mode !== 'margin').reduce((a, o) => a + o.qty, 0);
    setMode('spot'); setSide('sell'); setPrice(riskAct.spot);
    $('#ord-qty').value = roundQty(sym, pos.qty - pend);
    showMsg('已帶入停損單：確認觸發價與數量後按「賣出」。之後價格跌破觸發價就會自動以市價賣出。');
  } else if (k === 'margin') {
    const pos = P().margin[sym]; if (!pos) return;
    setMode('margin'); setSide(pos.dir === 'long' ? 'sell' : 'buy'); setPrice(riskAct.margin);
    $('#ord-qty').value = pos.qty;
    showMsg(`已帶入停損單：確認觸發價與數量後按「${$('#ord-submit').textContent}」。`);
  }
  updateEstimate();
});
function showMsg(t) { const m = $('#ord-msg'); m.className = 'note ok'; m.textContent = t; }
})();
