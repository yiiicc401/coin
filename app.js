'use strict';

/* ================= 設定 ================= */
// Binance 公開行情：先用只提供行情資料的鏡像（多數地區可連），失敗再試主站
const REST_BASES = ['https://data-api.binance.vision', 'https://api.binance.com'];
const WS_BASES = ['wss://data-stream.binance.vision/stream?streams=', 'wss://stream.binance.com:9443/stream?streams='];
const QUOTE = 'USDT';
// Binance 沒有上架的幣種改用 CoinGecko（免金鑰，約每分鐘更新）
const GECKO = 'https://api.coingecko.com/api/v3';
// 常見中文名稱
const ALIAS = {
  '比特幣': 'BTC', '比特币': 'BTC', '以太坊': 'ETH', '以太幣': 'ETH', '幣安幣': 'BNB', '狗狗幣': 'DOGE', '狗狗币': 'DOGE',
  '瑞波幣': 'XRP', '瑞波': 'XRP', '索拉納': 'SOL', '艾達幣': 'ADA', '卡爾達諾': 'ADA', '柴犬幣': 'SHIB', '萊特幣': 'LTC',
  '波卡': 'DOT', '波場': 'TRX', '雪崩': 'AVAX', '鏈結': 'LINK', '恆星幣': 'XLM', '比特幣現金': 'BCH', '青蛙幣': 'PEPE',
  '門羅幣': 'XMR', '以太經典': 'ETC', '泰達幣': 'USDT',
};
// 美股：Twelve Data（需免費 API 金鑰，免費方案每分鐘 8 次、每天 800 次）
const TD = 'https://api.twelvedata.com';
const TD_PER_MIN = 8;
// 美股即時報價：Finnhub（需免費 API 金鑰，WebSocket 即時成交 + 每分鐘 60 次 REST）
const FH = 'https://finnhub.io/api/v1';
const FH_WS = 'wss://ws.finnhub.io?token=';
// 美股資料改由網站的 Cloudflare Worker 代查（金鑰存在伺服器端），使用者不需要自己的金鑰
const US_API = (window.API_BASE || '').replace(/\/+$/, '');
const hasUS = () => !!US_API;
const APP_VERSION = '20261221b'; // 與 index.html 的 ?v=、version.json 一致
// 台股：FinMind 公開資料（免金鑰，日線，每日收盤後更新）
const FINMIND = 'https://api.finmindtrade.com/api/v4/data';
// 台股名稱同時有美股 ADR 時，搜尋建議一併列出
const ADR_HINT = { '台積電': 'TSM', '日月光投控': 'ASX', '聯電': 'UMC', '中華電': 'CHT' };
const STOCK_ALIAS = {
  '輝達': 'NVDA', '英偉達': 'NVDA', '英特爾': 'INTC', '超微': 'AMD', '微軟': 'MSFT', '蘋果': 'AAPL',
  '台積電ADR': 'TSM', '特斯拉': 'TSLA', '谷歌': 'GOOGL', '亞馬遜': 'AMZN', '臉書': 'META', '博通': 'AVGO', '美光': 'MU', '高通': 'QCOM',
  '安謀': 'ARM', '網飛': 'NFLX', '甲骨文': 'ORCL', '超微電腦': 'SMCI', '美超微': 'SMCI', 'Anthropic': 'ANT',
};
const DEFAULT_WATCH = ['BTC', 'ETH', 'SOL', 'BNB', 'XRP', 'DOGE'];
const VISIBLE_BARS = 120;
const FORECAST_BARS = 30;

// 登入後會同步到雲端的資料
const SYNC_KEYS = ['watch', 'paper', 'alerts', 'src', 'cur', 'tdKey', 'fhKey', 'manualRate', 'drawings'];
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
  set(k, v) { localStorage.setItem(k, JSON.stringify(v)); if (SYNC_KEYS.includes(k)) cloudDirty(); },
};

const state = {
  watch: store.get('watch', DEFAULT_WATCH),
  paper: store.get('paper', null),     // 模擬交易帳戶（見下方「模擬交易」）
  selected: null,
  tf: '1h',
  tickers: {},      // sym -> { price, change }
  longSignal: {},   // sym -> analysis result
  candles: [],      // 目前圖表的 K 線
  cur: store.get('cur', 'TWD'),          // 顯示幣別：USDT 或 TWD
  conv: store.get('conv', { sym: '$USD', rev: false }), // 換算台幣小工具
  twd: store.get('twdRate', 32),          // 1 USD 兌台幣
  rateTime: store.get('twdRateTime', 0),
  manualRate: store.get('manualRate', null),
  drawings: store.get('drawings', {}),   // sym -> [{ id, type: trend|hline|rect|fib, p: [{ t, price }] }]（畫線，價格用原始幣別）
  alerts: store.get('alerts', []),        // { id, sym, dir: above|below|change, val, active, firedAt, firedPrice }
  src: store.get('src', {}),              // sym -> { type: 'gecko', id } 或 { type: 'stock' }（沒有就是 Binance）
  tdKey: store.get('tdKey', ''),          // Twelve Data API 金鑰（美股 K 線）
  fhKey: store.get('fhKey', ''),          // Finnhub API 金鑰（美股即時報價）
  prevClose: {},                          // 美股前一日收盤價，用來算即時漲跌幅
  usStatus: null,                         // Finnhub 美股市場狀態 { isOpen, session, t }
  binanceSet: null,                       // Binance 上所有 xxx/USDT 交易對
  restBase: null,
  ws: null, wsIdx: 0, wsRetry: 0,
};
state.selected = state.watch[0] || 'BTC';
for (const k in state.src) if (typeof state.src[k] === 'string') state.src[k] = { type: 'gecko', id: state.src[k] }; // 舊版格式

/* ================= 資料 ================= */
async function api(path) {
  const bases = state.restBase ? [state.restBase, ...REST_BASES.filter(b => b !== state.restBase)] : REST_BASES;
  let lastErr;
  for (const base of bases) {
    try {
      const r = await fetch(base + path);
      if (!r.ok) { lastErr = new Error(`HTTP ${r.status}`); if (r.status === 400) throw lastErr; continue; }
      state.restBase = base;
      return await r.json();
    } catch (e) { lastErr = e; if (e.message === 'HTTP 400') throw e; }
  }
  throw lastErr;
}

const srcType = sym => state.src[sym]?.type || 'binance';
const isGecko = sym => srcType(sym) === 'gecko';
const isStock = sym => srcType(sym) === 'stock';
const isTW = sym => srcType(sym) === 'tw';
const isEquity = sym => isStock(sym) || isTW(sym); // 依交易日計算的股票
const twName = sym => state.src[sym]?.name || '';
const geckoId = sym => state.src[sym]?.id;
const TF_MS = { '15m': 900e3, '1h': 3600e3, '4h': 14400e3, '1d': 86400e3, '1w': 7 * 86400e3 };
// 把較短週期的 K 線合併成較長週期（週線以週一為起點）
function bucketOf(t, tf) {
  if (tf === '1w') { const mon = 4 * 86400e3; return Math.floor((t - mon) / TF_MS['1w']) * TF_MS['1w'] + mon; }
  return Math.floor(t / TF_MS[tf]) * TF_MS[tf];
}
function aggregate(candles, tf) {
  const out = [];
  for (const k of candles) {
    const b = bucketOf(k.t, tf), last = out.at(-1);
    if (last && last.t === b) { last.h = Math.max(last.h, k.h); last.l = Math.min(last.l, k.l); last.c = k.c; last.v += k.v || 0; }
    else out.push({ ...k, t: b, v: k.v || 0 });
  }
  return out;
}

async function loadBinanceSymbols() {
  try {
    const all = await api('/api/v3/ticker/price');
    state.binanceSet = new Set(all.filter(x => x.symbol.endsWith(QUOTE)).map(x => x.symbol.slice(0, -QUOTE.length)));
  } catch { /* 之後再試 */ }
}

const geckoCache = new Map();
async function gecko(path, ttl = 60_000) {
  const hit = geckoCache.get(path);
  if (hit && Date.now() - hit.t < ttl) return hit.v;
  const r = await fetch(GECKO + path);
  if (r.status === 429) { if (hit) return hit.v; throw new Error('CoinGecko 請求太頻繁，請稍等一分鐘'); }
  if (!r.ok) throw new Error(`CoinGecko HTTP ${r.status}`);
  const v = await r.json();
  geckoCache.set(path, { t: Date.now(), v });
  return v;
}
async function geckoSearch(q) {
  const j = await gecko(`/search?query=${encodeURIComponent(q)}`, 5 * 60_000);
  return (j.coins || []).map(c => ({ id: c.id, name: c.name, sym: c.symbol.toUpperCase(), rank: c.market_cap_rank }));
}

// 把 CoinGecko 的價格點整理成 K 線（開盤價 = 前一根收盤價）
function toCandles(points, ms, limit) {
  const out = []; let prev = null;
  for (const [t, p] of points) {
    if (p == null) continue;
    const b = Math.floor(t / ms) * ms; let k = out.at(-1);
    if (!k || k.t !== b) { const o = prev ?? p; out.push({ t: b, o, h: Math.max(o, p), l: Math.min(o, p), c: p, v: 0 }); }
    else { k.h = Math.max(k.h, p); k.l = Math.min(k.l, p); k.c = p; }
    prev = p;
  }
  return out.slice(-limit);
}

async function klines(sym, interval, limit = 300) {
  if (isTW(sym)) { // 台股只有日線（週線由日線合併）
    const d = await twSeries(sym);
    return (interval === '1w' ? aggregate(d, '1w') : d).slice(-limit);
  }
  if (isStock(sym)) return stockCandles(sym, interval, limit);
  if (isGecko(sym)) {
    // CoinGecko：1 天內為每 5 分鐘資料、90 天內為每小時資料；days=max 為全部歷史的每日資料
    const days = interval === '15m' ? 1 : interval === '1h' || interval === '4h' ? 90 : 'max';
    const j = await gecko(`/coins/${encodeURIComponent(geckoId(sym))}/market_chart?vs_currency=usd&days=${days}`, 5 * 60_000);
    const vol = new Map((j.total_volumes || []).map(([t, v]) => [bucketOf(t, interval === '1w' ? '1d' : interval), v]));
    const c = toCandles(j.prices || [], TF_MS[interval === '1w' ? '1d' : interval], Infinity);
    if (interval === '1d' || interval === '1w') c.forEach(k => (k.v = vol.get(k.t) || 0));
    return (interval === '1w' ? aggregate(c, '1w') : c).slice(-limit);
  }
  return binanceKlines(sym, interval, Math.min(limit, 1000));
}
async function binanceKlines(sym, interval, limit, endTime) {
  const raw = await api(`/api/v3/klines?symbol=${sym}${QUOTE}&interval=${interval}&limit=${limit}${endTime ? `&endTime=${endTime}` : ''}`);
  return raw.map(k => ({ t: k[0], o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[5] }));
}
// 往前載入更舊的 K 線（拖曳圖表到最左邊時）；沒有更多資料時回傳 []
async function olderKlines(sym, interval, firstT) {
  if (srcType(sym) === 'binance') return binanceKlines(sym, interval, 1000, firstT - 1);
  if (isTW(sym) && interval === '1d') return twOlder(sym, firstT);
  return [];
}

function setTicker(sym, price, change) {
  state.tickers[sym] = { price, change };
  onPrice(sym);
}
// 價格變動時：檢查價格通知與模擬交易的掛單
function onPrice(sym) { checkAlerts(sym); checkOrders(sym); checkLiq(sym); if (sym === state.conv.sym) queueConv(); }
async function binanceTickers(syms) {
  if (!syms.length) return;
  const q = list => `/api/v3/ticker/24hr?symbols=${encodeURIComponent(JSON.stringify(list.map(s => s + QUOTE)))}`;
  let data;
  try { data = await api(q(syms)); }
  catch (e) { // 其中一個代號無效時整批會失敗，改成逐一查詢
    if (syms.length === 1) throw e;
    data = (await Promise.allSettled(syms.map(s => api(q([s]))))).flatMap(r => (r.status === 'fulfilled' ? r.value : []));
  }
  for (const d of data) setTicker(d.symbol.slice(0, -QUOTE.length), +d.lastPrice, +d.priceChangePercent);
}
async function geckoTickers(syms) {
  if (!syms.length) return;
  const ids = [...new Set(syms.map(geckoId))].join(',');
  const j = await gecko(`/simple/price?ids=${encodeURIComponent(ids)}&vs_currencies=usd&include_24hr_change=true`, 30_000);
  for (const s of syms) { const d = j[geckoId(s)]; if (d && d.usd != null) setTicker(s, d.usd, d.usd_24h_change ?? 0); }
}
async function tickers24h(syms) {
  const g = syms.filter(isGecko), st = syms.filter(isStock), tw = syms.filter(isTW), b = syms.filter(s => srcType(s) === 'binance');
  const res = await Promise.allSettled([binanceTickers(b), geckoTickers(g), stockTickers(st), twTickers(tw)]);
  if (res.every(r => r.status === 'rejected')) throw res.find(r => r.status === 'rejected').reason;
}

/* ---------- 台股（FinMind） ---------- */
async function finmind(params) {
  const r = await fetch(`${FINMIND}?${new URLSearchParams(params)}`);
  const j = await r.json().catch(() => ({}));
  if (r.status === 402 || j.status === 402) throw new Error('台股資料請求太頻繁（每小時上限），請稍後再試');
  if (!r.ok || (j.status && j.status !== 200)) throw new Error(j.msg || `FinMind HTTP ${r.status}`);
  return j.data || [];
}
// 上市櫃股票與 ETF 清單（快取一天）
let twListP = null;
function twList() {
  if (!twListP) twListP = (async () => {
    const hit = store.get('twList', null);
    if (hit && Date.now() - hit.t < 86400e3) return hit.list;
    const seen = new Set(), list = [];
    for (const d of await finmind({ dataset: 'TaiwanStockInfo' })) {
      if (seen.has(d.stock_id) || !/^(twse|tpex)$/.test(d.type)) continue;
      seen.add(d.stock_id);
      list.push([d.stock_id, d.stock_name, d.type === 'twse' ? '上市' : '上櫃']);
    }
    try { store.set('twList', { t: Date.now(), list }); } catch { /* 空間不足就不快取 */ }
    return list;
  })().catch(e => { twListP = null; throw e; });
  return twListP;
}
async function twSearch(q) {
  const list = await twList(), Q = q.toUpperCase();
  const score = ([id, name]) => (id === Q || name === q ? 0 : id.startsWith(Q) ? 1 : name.startsWith(q) ? 2 : name.includes(q) ? 3 : 9);
  return list.map(x => [score(x), x]).filter(([sc]) => sc < 9).sort((a, b) => a[0] - b[0] || a[1][0].localeCompare(b[1][0]))
    .map(([, [id, name, market]]) => ({ sym: id, name, market }));
}
// 日線（約 5 年），快取 30 分鐘；價格為台幣，成交量為股數
const twRow = d => [tdTime(d.date), +d.open, +d.max, +d.min, +d.close, +d.Trading_Volume || 0];
const fromRow = ([t, o, h, l, c, v]) => ({ t, o, h, l, c, v: v || 0 });
async function twSeries(sym) {
  const key = `tw:${sym}`, hit = store.get(key, null);
  if (hit && Date.now() - hit.t < 30 * 60_000) return hit.c.map(fromRow);
  const start = new Date(Date.now() - 5 * 365 * 86400e3).toISOString().slice(0, 10);
  const rows = await finmind({ dataset: 'TaiwanStockPrice', data_id: sym, start_date: start });
  const c = rows.filter(d => d.close > 0).map(twRow);
  if (!c.length) throw new Error(`查無 ${sym} 的股價資料`);
  cacheSet(key, { t: Date.now(), c });
  return c.map(fromRow);
}
async function twOlder(sym, firstT) {
  const end = new Date(firstT - 86400e3).toISOString().slice(0, 10);
  const start = new Date(firstT - 5 * 365 * 86400e3).toISOString().slice(0, 10);
  const rows = await finmind({ dataset: 'TaiwanStockPrice', data_id: sym, start_date: start, end_date: end });
  return rows.filter(d => d.close > 0).map(twRow).map(fromRow).filter(k => k.t < firstT);
}
// 寫入快取；瀏覽器空間不足時先清掉其他商品的 K 線快取再試一次
function cacheSet(key, val) {
  try { store.set(key, val); } catch {
    Object.keys(localStorage).filter(k => /^(tw|td):/.test(k) && k !== key).forEach(k => localStorage.removeItem(k));
    try { store.set(key, val); } catch { /* 仍然不足就不快取 */ }
  }
}
async function twTickers(syms) {
  const res = await Promise.allSettled(syms.map(async s => {
    const c = await twSeries(s), last = c.at(-1), prev = c.at(-2);
    setTicker(s, last.c, prev ? (last.c / prev.c - 1) * 100 : 0);
  }));
  const bad = res.find(r => r.status === 'rejected');
  if (bad && res.every(r => r.status === 'rejected')) throw bad.reason;
}

/* ---------- 美股（Twelve Data） ---------- */
const tdLog = []; // 最近一分鐘用掉的額度
async function tdBudget(cost) {
  for (;;) {
    const now = Date.now();
    while (tdLog.length && now - tdLog[0].t > 61_000) tdLog.shift();
    if (tdLog.reduce((a, x) => a + x.c, 0) + cost <= TD_PER_MIN) { tdLog.push({ t: now, c: cost }); return; }
    tdWaiting(1);
    await new Promise(r => setTimeout(r, 61_000 - (now - tdLog[0].t) + 100));
    tdWaiting(-1);
  }
}
let tdWaitN = 0;
function tdWaiting(d) {
  tdWaitN = Math.max(0, tdWaitN + d);
  const el = $('#td-wait'); if (el) el.hidden = tdWaitN === 0;
}
async function td(path) {
  if (!hasUS()) throw new Error('美股資料服務尚未設定');
  const r = await fetch(`${US_API}/api/td${path}`);
  const j = await r.json().catch(() => ({}));
  if (!r.ok && j.error) throw new Error(j.error);
  if (j.status === 'error') {
    if (j.code === 401) throw new Error('美股資料服務的金鑰無效，請通知網站管理員');
    if (j.code === 429) throw new Error('美股資料今日或本分鐘的免費額度已用完，請稍後再試');
    throw new Error(j.message || `Twelve Data 錯誤 ${j.code}`);
  }
  return j;
}
// 上游偶爾暫時失敗（upstream error / 網路中斷）時自動再試一次；額度用完、金鑰錯誤則不重試
async function tdRetry(path) {
  try { return await td(path); }
  catch (e) {
    if (/額度|金鑰|尚未設定/.test(e.message)) throw e;
    await new Promise(r => setTimeout(r, 1500));
    return td(path);
  }
}
const tdTime = dt => Date.parse(dt.length <= 10 ? dt + 'T00:00:00Z' : dt.replace(' ', 'T') + 'Z');
// K 線快取在瀏覽器裡，避免重新整理就耗掉額度
async function tdSeries(sym, interval, size, ttl) {
  const key = `td:${sym}:${interval}`, hit = store.get(key, null);
  if (hit && Date.now() - hit.t < ttl) return hit.c;
  const path = `/time_series?symbol=${encodeURIComponent(sym)}&interval=${interval}&outputsize=${size}&timezone=UTC&order=ASC`;
  let j;
  try { j = await tdRetry(path); }
  catch (e) { if (hit) return hit.c; throw e; } // 暫時連不上時先用上次的資料
  const c = (j.values || []).map(v => [tdTime(v.datetime), +v.open, +v.high, +v.low, +v.close, +v.volume || 0]).sort((a, b) => a[0] - b[0]);
  cacheSet(key, { t: Date.now(), c });
  return c;
}
async function stockCandles(sym, interval, limit) {
  const daily = interval === '1d' || interval === '1w';
  // 一次請求只算 1 點額度，所以直接抓長一點的歷史：日線約 10 年、小時線約 1 年
  const raw = daily ? await tdSeries(sym, '1day', 2500, 60 * 60_000)
    : interval === '15m' ? await tdSeries(sym, '15min', 1000, 5 * 60_000)
    : await tdSeries(sym, '1h', 2000, 15 * 60_000);
  let out = raw.map(fromRow);
  if (interval === '4h' || interval === '1w') out = aggregate(out, interval);
  // 把最新報價併入最後一根 K 線
  const t = state.tickers[sym], last = out.at(-1);
  if (t && last) { last.c = t.price; last.h = Math.max(last.h, t.price); last.l = Math.min(last.l, t.price); }
  return out.slice(-limit);
}
async function stockTickers(syms) {
  if (!syms.length) return;
  if (!hasUS()) return;
  // 優先用 Finnhub 即時報價，失敗或沒有的再用 Twelve Data
  try { await fhQuotes(syms); } catch { /* 改用 Twelve Data */ }
  syms = syms.filter(s => !state.tickers[s]);
  if (!syms.length) return;
  for (let i = 0; i < syms.length; i += TD_PER_MIN) { // 一次報價每檔算 1 點額度
    const part = syms.slice(i, i + TD_PER_MIN);
    let j = await td(`/quote?symbol=${encodeURIComponent(part.join(','))}`);
    if (j.symbol) j = { [j.symbol]: j };
    for (const s of part) {
      const d = j[s];
      if (d && d.close != null && d.status !== 'error') setTicker(s, +d.close, +d.percent_change || 0);
    }
  }
}
async function stockSearch(q) {
  if (!hasUS()) return [];
  const r = await fetch(`${US_API}/api/td/symbol_search?symbol=${encodeURIComponent(q)}&outputsize=30`);
  const j = await r.json();
  const US = /^(NASDAQ|NYSE|NYSE ARCA|NYSE AMERICAN|AMEX|CBOE|BATS)$/i;
  const seen = new Set();
  return (j.data || [])
    .filter(d => d.country === 'United States' && US.test(d.exchange) && !/[.]/.test(d.symbol))
    .filter(d => !seen.has(d.symbol) && seen.add(d.symbol))
    .map(d => ({ sym: d.symbol.toUpperCase(), name: d.instrument_name, exchange: d.exchange }));
}
function usMarketOpen() {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' })
    .formatToParts(new Date()).map(p => [p.type, p.value]));
  if (parts.weekday === 'Sat' || parts.weekday === 'Sun') return false;
  const m = +parts.hour * 60 + +parts.minute;
  return m >= 570 && m < 960; // 9:30–16:00（美東時間）
}
/* ---------- 美股即時（Finnhub） ---------- */
async function fh(path) {
  if (!hasUS()) throw new Error('美股資料服務尚未設定');
  const r = await fetch(`${US_API}/api/fh${path}`);
  if (r.status === 503) throw new Error((await r.json().catch(() => ({}))).error || '美股資料服務尚未設定');
  if (r.status === 401) throw new Error('美股資料服務的金鑰無效，請通知網站管理員');
  if (r.status === 403) throw new Error('此資料不在 Finnhub 免費方案內');
  if (r.status === 429) throw new Error('Finnhub 請求太頻繁，請稍後再試');
  if (!r.ok) throw new Error(`Finnhub HTTP ${r.status}`);
  return r.json();
}
async function fhQuotes(syms) {
  const res = await Promise.allSettled(syms.map(async s => {
    const q = await fh(`/quote?symbol=${encodeURIComponent(s)}`);
    if (!(q && q.c > 0)) return;
    if (q.pc > 0) state.prevClose[s] = q.pc;
    setTicker(s, q.c, q.dp ?? (q.pc ? (q.c / q.pc - 1) * 100 : 0));
  }));
  if (res.length && res.every(r => r.status === 'rejected')) throw res[0].reason;
}
async function fhStatus() {
  if (!hasUS()) return;
  try { const j = await fh('/stock/market-status?exchange=US'); state.usStatus = { isOpen: !!j.isOpen, session: j.session || null, t: Date.now() }; }
  catch { /* 沿用時間判斷 */ }
}
const usSessionLabel = () => {
  const st = state.usStatus && Date.now() - state.usStatus.t < 15 * 60_000 ? state.usStatus.session : null;
  return { 'pre-market': '盤前', regular: '盤中', 'post-market': '盤後' }[st] || (usMarketOpen() ? '盤中' : '休市');
};
// WebSocket：訂閱自選清單中的美股，收到成交就更新價格
const fhws = { ws: null, subs: new Set(), retry: 0 };
function connectFH() {
  // 改由伺服器代查後不使用瀏覽器直連的 WebSocket（金鑰不能放在網頁上），改為約每 15 秒更新
  const want = state.watch.filter(isStock);
  if (!state.fhKey || !want.length || hasUS()) {
    if (fhws.ws) { fhws.ws.onclose = null; fhws.ws.close(); fhws.ws = null; }
    return;
  }
  if (fhws.ws && fhws.ws.readyState <= 1) { if (fhws.ws.readyState === 1) syncFhSubs(); return; }
  const ws = new WebSocket(FH_WS + encodeURIComponent(state.fhKey));
  fhws.ws = ws; fhws.subs = new Set();
  ws.onopen = () => { fhws.retry = 0; syncFhSubs(); if (isStock(state.selected)) renderDetailPrice(); };
  ws.onmessage = ev => {
    let m; try { m = JSON.parse(ev.data); } catch { return; }
    if (m.type !== 'trade' || !Array.isArray(m.data)) return;
    const last = {}; for (const d of m.data) last[d.s] = d; // 同一批只取每檔最後一筆
    for (const s in last) onStockTrade(s, last[s].p, last[s].t);
  };
  ws.onclose = () => {
    if (fhws.ws !== ws) return;
    fhws.ws = null;
    setTimeout(connectFH, Math.min(60_000, 2000 * 2 ** fhws.retry++));
  };
}
function syncFhSubs() {
  const want = new Set(state.watch.filter(isStock)), ws = fhws.ws;
  for (const s of want) if (!fhws.subs.has(s)) { ws.send(JSON.stringify({ type: 'subscribe', symbol: s })); fhws.subs.add(s); }
  for (const s of fhws.subs) if (!want.has(s)) { ws.send(JSON.stringify({ type: 'unsubscribe', symbol: s })); fhws.subs.delete(s); }
}
const fhLive = () => fhws.ws && fhws.ws.readyState === 1;
function onStockTrade(sym, p, t) {
  if (!isStock(sym) || !(p > 0)) return;
  const prev = state.tickers[sym]?.price, pc = state.prevClose[sym];
  setTicker(sym, p, pc ? (p / pc - 1) * 100 : state.tickers[sym]?.change ?? 0);
  updateWatchRow(sym, prev); scheduleAlertsRender(); scheduleHoldings();
  if (sym === state.selected) { renderDetailPrice(); mergeTick(p, t || Date.now()); }
}
// 把一筆即時成交併入目前圖表的最後一根 K 棒（或開新的一根）
function mergeTick(p, t) {
  const c = state.candles, last = c.at(-1); if (!last || t < last.t) return;
  const ms = TF_MS[effTf()];
  if (t < last.t + ms) { last.c = p; last.h = Math.max(last.h, p); last.l = Math.min(last.l, p); }
  else c.push({ t: last.t + Math.floor((t - last.t) / ms) * ms, o: last.c, h: Math.max(last.c, p), l: Math.min(last.c, p), c: p, v: 0 });
  queueDraw();
}


/* ================= 技術指標 ================= */
function sma(a, n) {
  const out = Array(a.length).fill(null); let s = 0;
  for (let i = 0; i < a.length; i++) { s += a[i]; if (i >= n) s -= a[i - n]; if (i >= n - 1) out[i] = s / n; }
  return out;
}
function ema(a, n) {
  const out = Array(a.length).fill(null); const k = 2 / (n + 1); let e = null;
  for (let i = 0; i < a.length; i++) {
    if (i === n - 1) e = a.slice(0, n).reduce((x, y) => x + y, 0) / n;
    else if (i >= n) e = a[i] * k + e * (1 - k);
    out[i] = e;
  }
  return out;
}
function rsi(a, n = 14) {
  const out = Array(a.length).fill(null); let g = 0, l = 0;
  for (let i = 1; i < a.length; i++) {
    const d = a[i] - a[i - 1], up = Math.max(d, 0), dn = Math.max(-d, 0);
    if (i <= n) { g += up; l += dn; if (i === n) { g /= n; l /= n; out[i] = 100 - 100 / (1 + g / (l || 1e-12)); } }
    else { g = (g * (n - 1) + up) / n; l = (l * (n - 1) + dn) / n; out[i] = 100 - 100 / (1 + g / (l || 1e-12)); }
  }
  return out;
}
function macd(a) {
  const e12 = ema(a, 12), e26 = ema(a, 26);
  const line = a.map((_, i) => (e12[i] != null && e26[i] != null ? e12[i] - e26[i] : null));
  const start = line.findIndex(v => v != null);
  const sig = Array(a.length).fill(null);
  const s = ema(line.slice(start), 9); s.forEach((v, i) => (sig[start + i] = v));
  const hist = line.map((v, i) => (v != null && sig[i] != null ? v - sig[i] : null));
  return { line, sig, hist };
}
function stdev(a) { const m = a.reduce((x, y) => x + y, 0) / a.length; return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1)); }
function atr(c, n = 14) {
  const tr = c.map((k, i) => (i ? Math.max(k.h - k.l, Math.abs(k.h - c[i - 1].c), Math.abs(k.l - c[i - 1].c)) : k.h - k.l));
  return sma(tr, n).at(-1);
}
function linreg(y) { // 回傳斜率（每根 K 棒）
  const n = y.length, mx = (n - 1) / 2, my = y.reduce((a, b) => a + b, 0) / n;
  let num = 0, den = 0;
  for (let i = 0; i < n; i++) { num += (i - mx) * (y[i] - my); den += (i - mx) ** 2; }
  return num / den;
}
function normCdf(x) { // Abramowitz-Stegun 近似
  const t = 1 / (1 + 0.2316419 * Math.abs(x));
  const d = 0.3989423 * Math.exp(-x * x / 2);
  const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
  return x > 0 ? 1 - p : p;
}

/* ================= 統計預測 =================
   對數價格的漂移 μ（近期迴歸斜率，打五折避免過度外推）+ 波動 σ（近期對數報酬標準差）
   第 h 根後：中位數 = P·e^(μh)，區間 = P·e^(μh ± zσ√h) */
function model(candles, lookback = 90) {
  const c = candles.map(k => k.c);
  const logs = c.slice(-lookback).map(Math.log);
  const rets = []; for (let i = 1; i < logs.length; i++) rets.push(logs[i] - logs[i - 1]);
  const n = rets.length;
  // 波動：近期與較長期取大者（避免剛好遇到平靜期就低估）；資料越少越放大，反映不確定性
  let sigma = Math.max(stdev(rets.slice(-60)), n > 60 ? stdev(rets) : 0);
  sigma *= 1 + 15 / Math.max(n, 5);
  // 漂移：打五折，且每根 K 棒最多 0.1σ，避免把暴漲 / 暴跌直接外推成「會一直漲 / 跌」
  const cap = sigma * 0.1, mu = Math.max(-cap, Math.min(cap, linreg(logs) * 0.5));
  return { p: c.at(-1), mu, sigma, n };
}
function project({ p, mu, sigma }, h) {
  // 累積漂移不超過 0.5 個標準差：趨勢只「稍微」影響中位數，不會把短期暴漲暴跌外推成長期結論
  const s = sigma * Math.sqrt(h), m = Math.max(-0.5 * s, Math.min(0.5 * s, mu * h));
  return {
    p, mid: p * Math.exp(m),
    lo1: p * Math.exp(m - s), hi1: p * Math.exp(m + s),
    lo2: p * Math.exp(m - 2 * s), hi2: p * Math.exp(m + 2 * s),
    pUp: normCdf(m / (s || 1e-12)),
  };
}

/* ================= 訊號分析 ================= */
// 每天的波動率（對數報酬標準差 × √每天根數）
function dailyVol(candles, perDay) {
  const c = candles.slice(-61).map(k => Math.log(k.c)), r = [];
  for (let i = 1; i < c.length; i++) r.push(c[i] - c[i - 1]);
  if (r.length < 10) return null;
  if (!perDay) { const d = candles.slice(-31).map((k, i, a) => (i ? k.t - a[i - 1].t : 0)).slice(1).sort((x, y) => x - y); perDay = 86400e3 / (d[d.length >> 1] || 86400e3); }
  return stdev(r) * Math.sqrt(Math.max(1, perDay));
}
const VOL_HIGH = 0.05, VOL_EXTREME = 0.08; // 日波動 5% 以上算高波動、8% 以上算極高（BTC 通常 2～4%）
function analyze(candles, { fast, slow, horizon, dvol, perDay }) {
  const c = candles.map(k => k.c), price = c.at(-1), n = c.length;
  const vol = dvol ?? dailyVol(candles, perDay);
  const volLv = vol == null ? 0 : vol >= VOL_EXTREME ? 2 : vol >= VOL_HIGH ? 1 : 0;
  const thin = n < slow;                       // 資料不夠算慢速均線（多半是新幣）
  const mf = sma(c, fast).at(-1), ms = sma(c, slow).at(-1);
  const r = rsi(c).at(-1);
  const m = macd(c), h1 = m.hist.at(-1), h0 = m.hist.at(-2);
  const mid = sma(c, 20).at(-1), sd = stdev(c.slice(-20)), up = mid + 2 * sd, lo = mid - 2 * sd;
  const slope = linreg(c.slice(-30).map(Math.log));
  const a = atr(candles);
  const reasons = []; let score = 0, max = 0;
  const add = (w, cond, yes, no) => { max += Math.abs(w); if (cond === null) return; score += cond ? w : -w; reasons.push(cond ? yes : no); };

  if (ms != null) add(1, price > ms, `價格在 MA${slow} 之上，趨勢偏多`, `價格在 MA${slow} 之下，趨勢偏空`);
  if (mf != null && ms != null) add(1, mf > ms, `MA${fast} 高於 MA${slow}（多頭排列）`, `MA${fast} 低於 MA${slow}（空頭排列）`);
  if (h1 != null) {
    const cross = h0 != null && Math.sign(h0) !== Math.sign(h1);
    add(1, h1 > 0, `MACD 柱狀體為正${cross ? '，剛出現黃金交叉' : ''}，動能向上`, `MACD 柱狀體為負${cross ? '，剛出現死亡交叉' : ''}，動能向下`);
  }
  // 超買 / 超賣屬於「逆勢」訊號：在高波動幣的單邊行情裡常常失靈（超賣之後還能更超賣），所以順著趨勢打折
  const trendDown = ms != null ? price < ms : slope < 0, trendUp = ms != null ? price > ms : slope > 0;
  max += 1.5;
  if (r == null) reasons.push('RSI：資料不足');
  else if (r < 30) {
    if (volLv && trendDown) reasons.push(`RSI ${r.toFixed(0)}：超賣，但仍在下跌趨勢、波動又大，不當作買點（超賣還可能更超賣）`);
    else { score += 1.5; reasons.push(`RSI ${r.toFixed(0)}：超賣區，可能出現反彈`); }
  } else if (r > 70) {
    if (volLv && trendUp) { score -= 0.5; reasons.push(`RSI ${r.toFixed(0)}：超買，但強勢幣可能長時間維持超買，只小幅扣分`); }
    else { score -= 1.5; reasons.push(`RSI ${r.toFixed(0)}：超買區，留意回檔風險`); }
  } else reasons.push(`RSI ${r.toFixed(0)}：中性區間`);
  max += 1;
  if (price < lo) { if (volLv && trendDown) reasons.push('跌破布林通道下軌，但高波動的下跌趨勢中常沿著下軌繼續跌'); else { score += 1; reasons.push('跌破布林通道下軌，短期偏離過大'); } }
  else if (price > up) { if (volLv && trendUp) reasons.push('突破布林通道上軌，高波動幣的強勢行情常沿著上軌走'); else { score -= 1; reasons.push('突破布林通道上軌，短期過熱'); } }
  add(0.5, slope > 0, `近 30 根 K 棒迴歸斜率向上`, `近 30 根 K 棒迴歸斜率向下`);
  const out = conclude({ score: max ? score / max : 0, n, need: slow, thin, vol, volLv, horizon, price, atr: a, reasons });
  return { ...out, rsi: r, mf, ms, fast, slow, h1, h0, mid, up, lo, slope };
}

/* ===== 短期分析（v2，1 小時線）=====
   和長期用同一套「均線 + RSI」會有兩個問題：1 小時 MA50 只涵蓋 2 天，看方向太短、抓進場又太慢；
   短線最重要的成交量和高低點結構也沒算進去。所以短期另外設計：
   ① 4 小時趨勢當濾網  ② MA7 / 25 / 99  ③ 高低點結構  ④ MACD 動能變化  ⑤ 成交量確認  ⑥ RSI / 布林（權重降低） */
const SHORT_MA = [7, 25, 99];
// 把 1 小時 K 棒合成 4 小時（依 UTC 4 小時區間分組）
function toH4(candles) {
  const out = [];
  for (const k of candles) {
    const t = Math.floor(k.t / 14400e3) * 14400e3, b = out.at(-1);
    if (b && b.t === t) { b.h = Math.max(b.h, k.h); b.l = Math.min(b.l, k.l); b.c = k.c; b.v += k.v || 0; }
    else out.push({ t, o: k.o, h: k.h, l: k.l, c: k.c, v: k.v || 0 });
  }
  return out;
}
// 轉折點：左右各 w 根 K 棒都比它高（低點）或比它低（高點）
function pivots(c, w = 3) {
  const lows = [], highs = [];
  for (let i = w; i < c.length - w; i++) {
    let lo = true, hi = true;
    for (let j = i - w; j <= i + w; j++) { if (j === i) continue; if (c[j].l <= c[i].l) lo = false; if (c[j].h >= c[i].h) hi = false; }
    if (lo) lows.push({ i, p: c[i].l });
    if (hi) highs.push({ i, p: c[i].h });
  }
  return { lows, highs };
}
function analyzeShort(candles, { dvol, perDay = 24 } = {}) {
  const c = candles.map(k => k.c), price = c.at(-1), n = c.length;
  const vol = dvol ?? dailyVol(candles, perDay);
  const volLv = vol == null ? 0 : vol >= VOL_EXTREME ? 2 : vol >= VOL_HIGH ? 1 : 0;
  const [f, m, sl] = SHORT_MA;
  const maF = sma(c, f), maM = sma(c, m);
  const m7 = maF.at(-1), m25 = maM.at(-1), m99 = sma(c, sl).at(-1);
  const thin = n < sl;
  const a = atr(candles);
  const reasons = []; let score = 0, max = 0;
  const add = (w, cond, yes, no) => { max += Math.abs(w); if (cond === null) return; score += cond ? w : -w; reasons.push(cond ? yes : no); };

  // ② 均線：MA7 / MA25 排列（含最近 3 根內的交叉）、價格與 MA25、MA99 的位置
  if (m7 != null && m25 != null) {
    const crossAt = [1, 2, 3].find(j => maF.at(-1 - j) != null && maM.at(-1 - j) != null && Math.sign(maF.at(-1 - j) - maM.at(-1 - j)) !== Math.sign(m7 - m25));
    add(1, m7 > m25, `MA${f} 在 MA${m} 之上（短期多頭排列）${crossAt ? '，剛黃金交叉' : ''}`, `MA${f} 在 MA${m} 之下（短期空頭排列）${crossAt ? '，剛死亡交叉' : ''}`);
  }
  if (m25 != null) add(1, price > m25, `價格站在 MA${m} 之上`, `價格跌破 MA${m}`);
  if (m99 != null) add(0.75, price > m99, `價格在 MA${sl} 之上，1 小時大方向偏多`, `價格在 MA${sl} 之下，1 小時大方向偏空`);

  // ③ 高低點結構：最近兩個轉折低點 / 高點是否墊高
  const pv = pivots(candles.slice(-80));
  const [l0, l1] = pv.lows.slice(-2), [h0p, h1p] = pv.highs.slice(-2);
  let stopL = null, stopS = null;
  if (l1) stopL = l1.p - a * 0.2;
  if (h1p) stopS = h1p.p + a * 0.2;
  max += 1.5;
  if (l0 && l1 && h0p && h1p) {
    const hl = l1.p > l0.p, hh = h1p.p > h0p.p;
    if (hl && hh) { score += 1.5; reasons.push('高點和低點都在墊高（上升結構）'); }
    else if (!hl && !hh) { score -= 1.5; reasons.push('高點和低點都在降低（下降結構）'); }
    else if (hl) { score += 0.5; reasons.push('低點墊高但高點沒有突破（收斂，偏多但還沒確認）'); }
    else { score -= 0.5; reasons.push('高點墊高但低點跌破前低（震盪擴大，方向不明）'); }
    if (price < l1.p) { score -= 0.75; reasons.push(`跌破前波低點 ${fmt(l1.p)}，結構轉弱`); }
    else if (price > h1p.p) { score += 0.75; reasons.push(`突破前波高點 ${fmt(h1p.p)}`); }
  } else reasons.push('高低點結構：轉折點不夠，無法判斷');

  // ④ MACD：方向 + 柱體是否逐漸增強
  const md = macd(c), h1 = md.hist.at(-1), h0 = md.hist.at(-2), hm = md.hist.at(-3);
  if (h1 != null && h0 != null) {
    const cross = Math.sign(h0) !== Math.sign(h1);
    add(1, h1 > 0, `MACD 柱狀體為正${cross ? '，剛出現黃金交叉' : ''}`, `MACD 柱狀體為負${cross ? '，剛出現死亡交叉' : ''}`);
    if (hm != null && !cross) {
      const grow = Math.abs(h1) > Math.abs(h0) && Math.abs(h0) > Math.abs(hm), fade = Math.abs(h1) < Math.abs(h0) && Math.abs(h0) < Math.abs(hm);
      max += 0.5;
      if (grow) { score += h1 > 0 ? 0.5 : -0.5; reasons.push(`MACD 柱體連續放大，${h1 > 0 ? '上漲' : '下跌'}動能增強`); }
      else if (fade) { score += h1 > 0 ? -0.5 : 0.5; reasons.push(`MACD 柱體連續縮小，${h1 > 0 ? '上漲' : '下跌'}動能減弱`); }
    }
  }

  // ⑤ 成交量：用已收盤的 K 棒，跟近 20 根平均比
  const done = candles.slice(0, -1), hasVol = done.slice(-20).some(k => k.v > 0);
  let volRatio = null;
  if (hasVol && done.length > 22) {
    max += 1;
    const avg = done.slice(-22, -2).reduce((x, k) => x + k.v, 0) / 20;
    const last3 = done.slice(-3), big = last3.reduce((b, k) => (k.v > b.v ? k : b), last3[0]);
    volRatio = avg > 0 ? big.v / avg : null;
    const hi20 = Math.max(...done.slice(-23, -3).map(k => k.h)), lo20 = Math.min(...done.slice(-23, -3).map(k => k.l));
    const brokeUp = price > hi20, brokeDn = price < lo20;
    if (volRatio >= 1.5) {
      const up = big.c >= big.o;
      score += up ? 1 : -1;
      reasons.push(`${up ? '放量上漲' : '放量下跌'}（量是均量的 ${volRatio.toFixed(1)} 倍），${up ? '買盤' : '賣壓'}確認`);
    } else if (brokeUp || brokeDn) {
      score += brokeUp ? -0.5 : 0.5;
      reasons.push(`${brokeUp ? '突破近期高點' : '跌破近期低點'}但量能不足（${volRatio?.toFixed(1) ?? '—'} 倍），小心假${brokeUp ? '突破' : '跌破'}`);
    } else reasons.push(`成交量平淡（約均量的 ${volRatio?.toFixed(1) ?? '—'} 倍）`);
  } else reasons.push('成交量：沒有量能資料，略過');

  // ⑥ RSI / 布林：短線常超買再超買，權重降低，並順著趨勢打折
  const r = rsi(c).at(-1);
  const trendUp = m99 != null ? price > m99 : m25 != null && price > m25, trendDown = m99 != null ? price < m99 : m25 != null && price < m25;
  max += 0.75;
  if (r == null) reasons.push('RSI：資料不足');
  else if (r < 30) { if (trendDown) reasons.push(`RSI ${r.toFixed(0)}：超賣，但還在下跌趨勢中，不當作買點`); else { score += 0.75; reasons.push(`RSI ${r.toFixed(0)}：超賣，可能反彈`); } }
  else if (r > 70) { if (trendUp) { score -= 0.25; reasons.push(`RSI ${r.toFixed(0)}：超買，但上升趨勢中常維持超買，只小幅扣分`); } else { score -= 0.75; reasons.push(`RSI ${r.toFixed(0)}：超買，留意回檔`); } }
  else reasons.push(`RSI ${r.toFixed(0)}：中性區間`);
  const mid = sma(c, 20).at(-1), sd = n >= 20 ? stdev(c.slice(-20)) : null, up = sd == null ? null : mid + 2 * sd, lo = sd == null ? null : mid - 2 * sd;
  if (up != null) {
    max += 0.5;
    if (price < lo && !trendDown) { score += 0.5; reasons.push('跌破布林通道下軌，短期偏離過大'); }
    else if (price > up && !trendUp) { score -= 0.5; reasons.push('突破布林通道上軌，短期過熱'); }
  }

  // ① 4 小時趨勢濾網：方向相反時訊號打五折
  let raw = max ? score / max : 0;
  const h4 = toH4(candles), h4c = h4.map(k => k.c), h4ma = sma(h4c, 50), h4now = h4ma.at(-1), h4prev = h4ma.at(-4);
  let htf = 0;
  const extraWarn = [];
  if (h4now != null) {
    htf = price > h4now && (h4prev == null || h4now >= h4prev) ? 1 : price < h4now && (h4prev == null || h4now <= h4prev) ? -1 : 0;
    const dir = htf > 0 ? '向上' : htf < 0 ? '向下' : '盤整';
    if (htf && Math.sign(raw) === -htf && Math.abs(raw) > 0.05) {
      raw *= 0.5;
      reasons.unshift(`4 小時趨勢${dir}，和 1 小時訊號相反，分數打五折（逆勢單容易失敗）`);
      extraWarn.push('與 4 小時趨勢相反');
    } else if (htf) {
      raw = Math.max(-1, Math.min(1, raw * 1.15));
      reasons.unshift(`4 小時趨勢${dir}（價格在 4 小時 MA50 ${htf > 0 ? '之上' : '之下'}），${Math.sign(raw) === htf ? '和 1 小時同方向' : '1 小時還沒跟上'}`);
    } else reasons.unshift('4 小時趨勢：盤整，沒有明確方向');
  } else reasons.unshift('4 小時趨勢：資料不足，略過濾網');

  const out = conclude({ score: raw, n, need: sl, thin, vol, volLv, horizon: 'short', price, atr: a, reasons, stopL, stopS, extraWarn });
  return { ...out, v2: true, rsi: r, mf: m7, ms: m25, m99, fast: f, slow: m, h1, h0, mid, up, lo, slope: linreg(c.slice(-30).map(Math.log)), htf, volRatio, stopL, stopS };
}

// 共用的結論：依資料量、波動打折 → 判斷多空 → 產生操作建議
function conclude({ score: raw, n, need, thin, vol, volLv, horizon, price, atr: a, reasons, stopL, stopS, extraWarn = [] }) {
  const slow = need;
  // 可信度：資料太少、波動太大時把分數往中間壓，避免給出過度肯定的建議
  const warn = [...extraWarn];
  let damp = 1, conf = 3 - extraWarn.length;
  if (thin) { damp *= 0.5; conf -= 2; warn.push(`資料只有 ${n} 根 K 棒，算不出 MA${slow}`); }
  else if (n < slow * 1.5) { damp *= 0.8; conf -= 1; warn.push(`資料偏少（${n} 根）`); }
  if (volLv === 2) { damp *= 0.6; conf -= 2; warn.push(`波動極高（日波動約 ${(vol * 100).toFixed(1)}%）`); }
  else if (volLv === 1) { damp *= 0.8; conf -= 1; warn.push(`波動偏高（日波動約 ${(vol * 100).toFixed(1)}%）`); }
  const s = Math.max(-1, Math.min(1, raw)) * damp;
  const confLv = conf >= 3 ? 'high' : conf >= 2 ? 'mid' : 'low';
  let verdict, cls;
  if (s > 0.45) [verdict, cls] = ['強烈偏多', 'buy'];
  else if (s > 0.15) [verdict, cls] = ['偏多', 'buy'];
  else if (s < -0.45) [verdict, cls] = ['強烈偏空', 'sell'];
  else if (s < -0.15) [verdict, cls] = ['偏空', 'sell'];
  else [verdict, cls] = ['中性觀望', 'hold'];

  if (thin && horizon === 'long') [verdict, cls] = ['資料不足', 'hold'];

  let action;
  const k = volLv ? 3 : 2; // 高波動時停損放寬，避免一下就被洗出場
  if (horizon === 'short') {
    // 有前波低點（高點）而且距離合理（1～4 倍 ATR）時，停損放在它外側，比固定 ATR 更貼近市場結構
    const okL = stopL != null && price - stopL >= a && price - stopL <= 4 * a, okS = stopS != null && stopS - price >= a && stopS - price <= 4 * a;
    const stop = okL ? stopL : price - k * a, risk = price - stop, target = price + risk * 1.5;
    const stopTxt = okL ? '前波低點下方' : `約 ${k}×ATR`;
    if (cls === 'buy') action = `短線可考慮小量分批進場；參考停損 ${fmt(stop)}（${stopTxt}），參考目標 ${fmt(target)}（風險報酬比 1:1.5）。`;
    else if (cls === 'sell') action = `短線偏弱，持有者可考慮減碼或把停損上移；不建議追空新手操作。參考壓力 ${fmt(okS ? stopS : price + k * a)}${okS ? '（前波高點）' : ''}。`;
    else action = `方向不明，建議等待突破 ${fmt(price + k * a)} 或跌破 ${fmt(price - k * a)} 再行動。`;
  } else if (thin) {
    action = `上市時間太短（只有 ${n} 根日 K），長期指標還算不出來。新幣常在上市初期大起大落，建議先觀察，或只用很小的部位。`;
  } else {
    if (cls === 'buy') action = '長期趨勢向上，適合定期定額或拉回分批布局，並控制單一幣種比重。';
    else if (cls === 'sell') action = '長期趨勢轉弱，建議暫停加碼、檢視持倉比重；若要布局請拉長分批時間。';
    else action = '長期處於盤整，可維持原本定期定額計畫，不宜重壓。';
  }
  if (volLv) action += ` 波動${volLv === 2 ? '極' : '偏'}高：部位建議${volLv === 2 ? '降到平常的 1/3' : '減半'}，停損已放寬到 ${k}×ATR。`;
  return { score: s, verdict, cls, reasons, action, atr: a, price, vol, volLv, thin, n, conf: confLv, warn };
}

/* ================= 格式化 ================= */
const rate = () => (state.cur === 'TWD' ? state.twd : 1);
// 原始價格 → 顯示幣別的倍數：台股原始價格是台幣，其他是美元 / USDT
const fx = (sym = state.selected) => (isTW(sym) ? (state.cur === 'TWD' ? 1 : 1 / state.twd) : rate());
const curLabel = () => (state.cur === 'TWD' ? 'TWD' : 'USDT');
const pairLabel = sym => (state.cur === 'TWD' ? 'TWD' : isEquity(sym) ? 'USD' : 'USDT');
function fmt(p, sym = state.selected) { // 依商品原始幣別換算成目前顯示的幣別
  if (p == null || !isFinite(p)) return '—';
  p *= fx(sym);
  const d = p >= 100 ? 2 : p >= 1 ? 4 : p >= 0.01 ? 5 : 8;
  return p.toLocaleString('en-US', { minimumFractionDigits: Math.min(d, 2), maximumFractionDigits: d });
}
const money = (v, f = 1) => (v == null || !isFinite(v) ? '—' : (v * f).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const pct = v => (v == null || !isFinite(v) ? '—' : (v >= 0 ? '+' : '') + v.toFixed(2) + '%');
const cl = v => (v > 0 ? 'up' : v < 0 ? 'down' : 'muted');
const esc = s => String(s).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
const $ = s => document.querySelector(s);
const badge = sig => (sig ? `<span class="badge b-${sig.cls}">${sig.verdict}</span>` : '<span class="muted">…</span>');

/* ================= 畫面：自選清單 ================= */
function renderWatch() {
  const tb = $('#watch-table tbody');
  tb.innerHTML = state.watch.map(sym => {
    const t = state.tickers[sym] || {};
    return `<tr data-sym="${sym}" class="${sym === state.selected ? 'sel' : ''}">
      <td><b>${sym}</b>${isTW(sym) ? ` <span class="tw-name">${esc(twName(sym))}</span> <span class="tag tag-tw" title="台股日線，資料來自 FinMind">台股</span>` : isGecko(sym) ? ' <span class="tag" title="資料來自 CoinGecko，約每分鐘更新">CG</span>' : isStock(sym) ? ' <span class="tag tag-stock" title="美股，資料來自 Twelve Data">美股</span>' : ''}</td>
      <td class="px">${fmt(t.price, sym)}</td>
      <td class="${cl(t.change)}">${pct(t.change)}</td>
      <td>${badge(state.longSignal[sym])}</td>
      <td><button class="x" data-del="${sym}" title="移除">✕</button></td></tr>`;
  }).join('');
  renderConvOpts();
}
function updateWatchRow(sym, prev) {
  const tr = document.querySelector(`#watch-table tr[data-sym="${sym}"]`);
  if (!tr || !state.tickers[sym]) return;
  const t = state.tickers[sym];
  const px = tr.children[1];
  px.textContent = fmt(t.price, sym);
  if (prev != null && prev !== t.price) {
    px.classList.remove('flash-up', 'flash-down'); void px.offsetWidth;
    px.classList.add(t.price > prev ? 'flash-up' : 'flash-down');
  }
  tr.children[2].className = cl(t.change);
  tr.children[2].textContent = pct(t.change);
}

$('#watch-table').addEventListener('click', e => {
  const del = e.target.closest('[data-del]');
  if (del) {
    const s = del.dataset.del;
    state.watch = state.watch.filter(x => x !== s); store.set('watch', state.watch);
    if (!paperSyms().includes(s) && !state.alerts.some(a => a.sym === s)) { delete state.src[s]; store.set('src', state.src); }
    if (state.selected === s) state.selected = state.watch[0] || null;
    renderWatch(); loadDetail(); connectWS(); return;
  }
  const tr = e.target.closest('tr[data-sym]');
  if (tr) selectSym(tr.dataset.sym);
});

// 加入商品：Binance（即時）→ 美股 → CoinGecko。pick = 從建議清單選到的項目 { sym, type, id }。回傳代號，失敗回傳 null
async function addSymbol(input, pick) {
  const raw = input.trim();
  if (!raw && !pick) return null;
  if (!state.binanceSet) await loadBinanceSymbols();
  if (!pick) { try { pick = await resolveSymbol(raw); } catch (e) { alert(e.message); return null; } }
  if (!pick) { alert(`找不到「${raw}」。請輸入代號或名稱（例如 BTC、bitcoin、NVDA、2330、台積電），並從下拉建議中選擇。`); return null; }
  const sym = pick.sym, src = pick.type === 'binance' ? null : pick.type === 'stock' ? { type: 'stock' }
    : pick.type === 'tw' ? { type: 'tw', name: pick.name || '' } : { type: 'gecko', id: pick.id };
  if (state.watch.includes(sym)) {
    if (srcType(sym) !== (src?.type || 'binance') || (src?.id && src.id !== geckoId(sym))) { alert(`清單裡已經有代號 ${sym}（不同的商品），同代號只能加入一個。`); return null; }
    return sym;
  }
  if (src?.type === 'stock' && !hasUS()) { alert(`${sym} 是美股，但網站的美股資料服務目前無法使用，請稍後再試。`); return null; }
  const old = state.src[sym];
  try {
    if (src) state.src[sym] = src; else delete state.src[sym];
    await tickers24h([sym]);
    if (!state.tickers[sym]) throw new Error('no price');
  } catch (e) {
    if (old) state.src[sym] = old; else delete state.src[sym];
    alert(`無法取得「${raw || sym}」的價格：${e.message === 'no price' ? '目前沒有報價（免費方案可能不支援此商品）' : e.message}`);
    return null;
  }
  store.set('src', state.src);
  state.watch.push(sym); store.set('watch', state.watch);
  renderWatch(); connectWS(); refreshLongSignal(sym);
  return sym;
}
async function resolveSymbol(raw) {
  if (STOCK_ALIAS[raw]) return { sym: STOCK_ALIAS[raw], type: 'stock' };
  // 台股：輸入股票代號（例如 2330、00878）或完整中文名稱（例如 台積電）
  const twq = raw.replace(/\.(TW|TWO)$/i, '').replace(/\s+/g, '');
  if (/^\d{4,6}[A-Z]?$/i.test(twq) || /[\u4e00-\u9fff]/.test(twq)) {
    try {
      const hit = (await twSearch(twq)).find(d => d.sym === twq.toUpperCase() || d.name === twq);
      if (hit) return { sym: hit.sym, type: 'tw', name: hit.name };
    } catch (e) { if (/^\d/.test(twq)) throw e; }
  }
  const up = (ALIAS[raw] || raw).toUpperCase().replace(/\s+/g, '');
  // BTCUSDT、BTC/USDT、BTCUSD、BTC-USD 都視為 BTC
  const m = up.match(/^([A-Z0-9]+?)[/_-]?(USDT|USDC|USD)$/);
  for (const c of [up, m && m[1]]) if (c && state.binanceSet?.has(c)) return { sym: c, type: 'binance' };
  try { // 美股：代號完全相同
    const st = (await stockSearch(up)).find(d => d.sym === up);
    if (st) return { sym: st.sym, type: 'stock' };
  } catch { /* 搜尋失敗就略過 */ }
  try { // CoinGecko：代號或名稱完全相同（依市值排名取第一個）
    const res = await geckoSearch(raw);
    const want = m && !state.binanceSet?.has(up) ? m[1] : up;
    const hit = res.find(c => c.sym === want) || res.find(c => c.name.toLowerCase() === raw.toLowerCase());
    if (!hit) return null;
    // 例如輸入 bitcoin → BTC：若它就是 Binance 上的那個幣，改用 Binance 即時資料
    if (state.binanceSet?.has(hit.sym) && res.find(c => c.sym === hit.sym) === hit) return { sym: hit.sym, type: 'binance' };
    return { sym: hit.sym, type: 'gecko', id: hit.id };
  } catch { return null; }
}
$('#add-form').addEventListener('submit', async e => {
  e.preventDefault(); hideSuggest();
  const sym = await addSymbol($('#add-input').value);
  if (sym) { $('#add-input').value = ''; selectSym(sym); }
});
function selectSym(sym) {
  if (matchMedia('(max-width: 900px)').matches) $('#detail-panel').scrollIntoView({ behavior: 'smooth', block: 'start' });
  if (sym === state.selected) return;
  state.selected = sym; renderWatch(); loadDetail(); connectWS();
}

/* ---------- 搜尋建議 ---------- */
let suggestTimer = null, suggestSeq = 0;
const hideSuggest = () => { $('#suggest').hidden = true; };
$('#add-input').addEventListener('input', () => {
  clearTimeout(suggestTimer);
  suggestTimer = setTimeout(showSuggest, 300);
});
$('#add-input').addEventListener('keydown', e => { if (e.key === 'Escape') hideSuggest(); });
document.addEventListener('click', e => { if (!e.target.closest('#add-form')) hideSuggest(); });
async function showSuggest() {
  const q = $('#add-input').value.trim(), seq = ++suggestSeq, box = $('#suggest');
  if (!q) { hideSuggest(); return; }
  if (!state.binanceSet) await loadBinanceSymbols();
  const Q = (ALIAS[q] || q).toUpperCase().replace(/\s+/g, '').replace(/[/_-]?(USDT|USDC|USD)$/, '') || q.toUpperCase();
  const bnItems = [...(state.binanceSet || [])].filter(x => x.startsWith(Q)).sort((a, b) => a.length - b.length || a.localeCompare(b)).slice(0, 5).map(x => ({ sym: x, name: '' }));
  let stocks = STOCK_ALIAS[q] ? [{ sym: STOCK_ALIAS[q], name: q }] : [], cg = [], tws = [];
  const item = (c, type, tag) => `<div class="sg" data-sym="${esc(c.sym)}" data-type="${type}" data-id="${esc(c.id || '')}"><b>${esc(c.sym)}</b> <span class="muted">${esc(c.name || '')}</span><span class="tag${type === 'stock' ? ' tag-stock' : ''}">${tag}</span></div>`;
  const twItem = c => `<div class="sg" data-sym="${esc(c.sym)}" data-type="tw" data-name="${esc(c.name)}"><b>${esc(c.sym)}</b> <span class="muted">${esc(c.name)}</span><span class="tag tag-tw">台股 · ${c.market}</span></div>`;
  const render = () => {
    const html = tws.map(twItem).join('') + bnItems.map(c => item(c, 'binance', '加密 · Binance 即時')).join('') +
      stocks.map(c => item(c, 'stock', `美股${c.exchange ? ' · ' + c.exchange : ''}`)).join('') +
      cg.map(c => item({ ...c, name: c.name + (c.rank ? ` #${c.rank}` : '') }, 'gecko', '加密 · CoinGecko')).join('');
    box.innerHTML = html || '<div class="sg muted">找不到符合的商品</div>';
    box.hidden = false;
  };
  render();
  if (ALIAS[q] || STOCK_ALIAS[q]) return;
  const hasCJK = /[\u4e00-\u9fff]/.test(q), digits = /^\d/.test(q);
  const [tw, st, gk] = await Promise.allSettled([
    hasCJK || digits ? twSearch(q.replace(/\s+/g, '')) : Promise.resolve([]),
    hasCJK || digits ? Promise.resolve([]) : stockSearch(Q),
    q.length >= 2 && !hasCJK && !digits ? geckoSearch(q) : Promise.resolve([]),
  ]);
  if (seq !== suggestSeq) return;
  if (tw.status === 'fulfilled') {
    tws = tw.value.slice(0, 8);
    for (const t of tws) if (ADR_HINT[t.name] && !stocks.some(x => x.sym === ADR_HINT[t.name])) stocks.push({ sym: ADR_HINT[t.name], name: `${t.name} ADR` });
  } else if (!bnItems.length) { box.innerHTML = `<div class="sg muted">${esc(tw.reason.message)}</div>`; box.hidden = false; return; }
  if (st.status === 'fulfilled' && !hasCJK && !digits) {
    const all = st.value;
    stocks = [...all.filter(d => d.sym === Q), ...all.filter(d => d.sym !== Q)].slice(0, 6);
  }
  if (gk.status === 'fulfilled') {
    // 同代號市值最高的那個若在 Binance 有交易對，就當成 Binance 即時項目顯示
    const seen = new Set();
    for (const c of gk.value) {
      if (state.binanceSet?.has(c.sym) && !seen.has(c.sym)) {
        seen.add(c.sym);
        const b = bnItems.find(x => x.sym === c.sym);
        if (b) b.name = c.name; else bnItems.push({ sym: c.sym, name: c.name });
      } else if (!stocks.some(x => x.sym === c.sym && c.rank == null)) cg.push(c);
    }
    cg = cg.slice(0, 6);
  }
  render();
}
$('#suggest').addEventListener('click', async e => {
  const el = e.target.closest('.sg[data-sym]'); if (!el) return;
  hideSuggest();
  const pick = { sym: el.dataset.sym, type: el.dataset.type, id: el.dataset.id || null, name: el.dataset.name || '' };
  const sym = await addSymbol('', pick);
  if (sym) { $('#add-input').value = ''; selectSym(sym); }
});

/* ================= 畫面：個幣詳情 ================= */
$('#tf').addEventListener('click', e => {
  const b = e.target.closest('button[data-tf]'); if (!b) return;
  state.tf = b.dataset.tf;
  document.querySelectorAll('#tf button').forEach(x => x.classList.toggle('on', x === b));
  loadDetail(); connectWS();
});

// 台股只有日線，選 15 分 / 1 小時 / 4 小時時改顯示日線
const INTRADAY = ['15m', '1h', '4h'];
const effTf = () => (isTW(state.selected) && INTRADAY.includes(state.tf) ? '1d' : state.tf);
function syncTfButtons() {
  const tw = isTW(state.selected);
  document.querySelectorAll('#tf button[data-tf]').forEach(x => {
    x.classList.toggle('on', x.dataset.tf === effTf());
    x.disabled = tw && INTRADAY.includes(x.dataset.tf);
    x.title = x.disabled ? '台股免費資料只有日線' : '';
  });
}
// 分析用：短期看小時線（台股用日線）、長期看日線
async function analysisData(sym) {
  const tf = effTf(), c = state.candles;
  const [hourly, daily] = await Promise.all([
    isTW(sym) ? null : tf === '1h' && c.length >= 300 ? c.slice(-300) : klines(sym, '1h', 300),
    tf === '1d' && c.length >= 400 ? c.slice(-400) : klines(sym, '1d', 400),
  ]);
  state.daily = daily;
  state.hourly = hourly || daily;
}
let detailToken = 0;
async function loadDetail() {
  syncTfButtons();
  const sym = state.selected, token = ++detailToken;
  $('#detail-title').textContent = sym ? `${sym} / ${pairLabel(sym)}` : '—';
  if (!sym) return;
  setChartMsg('載入中…');
  // 換商品時先清掉上一檔的建議與預測，避免把別檔的數字當成這檔的
  if (state.ind?.sym !== sym) {
    state.ind = null; clearTimeout(analysisRetry);
    for (const id of ['#short-card', '#long-card', '#forecast-card']) $(id).innerHTML = '<p class="muted">載入中…</p>';
  }
  try {
    const tf = effTf();
    const chartC = await klines(sym, tf, 1000);
    if (token !== detailToken) return;
    state.candles = chartC; state.hasOlder = true;
    drawChart(true); renderDetailPrice(); setChartMsg('');
    await analysisData(sym);
    if (token !== detailToken) return;
    renderAnalysis(); drawForecast();
  } catch (e) {
    if (token !== detailToken) return;
    setChartMsg('');
    showAnalysisError(e, sym);
  }
}
// 建議 / 預測讀取失敗：清掉舊內容、顯示原因，20 秒後自動重試（也可以手動按）
var analysisRetry = null;
function showAnalysisError(e, sym) {
  if (state.ind?.sym === sym) return; // 已經有這檔的建議，就保留舊的，下次每分鐘更新再試
  state.ind = null;
  const quota = /額度/.test(e.message);
  $('#short-card').innerHTML = `<p class="down">建議讀取失敗：${esc(e.message)}。</p>
    <p class="muted">${quota ? '免費額度用完時要等一分鐘以上；' : '通常是資料來源暫時忙線；'}會自動重試，也可以 <button type="button" class="mini" id="analysis-retry">立即重試</button></p>`;
  $('#long-card').innerHTML = '<p class="muted">等資料載入後顯示。</p>';
  $('#forecast-card').innerHTML = '<p class="muted">等資料載入後顯示。</p>';
  clearTimeout(analysisRetry);
  analysisRetry = setTimeout(() => sym === state.selected && retryAnalysis(), quota ? 65_000 : 20_000);
}
async function retryAnalysis() {
  const sym = state.selected; if (!sym) return;
  clearTimeout(analysisRetry);
  $('#short-card').innerHTML = '<p class="muted">重新讀取中…</p>';
  try {
    if (!state.candles.length) return loadDetail();
    await analysisData(sym);
    if (sym !== state.selected) return;
    renderAnalysis(); drawForecast();
  } catch (e) { if (sym === state.selected) showAnalysisError(e, sym); }
}
document.addEventListener('click', e => { if (e.target.id === 'analysis-retry') retryAnalysis(); });
// 每分鐘重算建議與預測（不重畫整張圖，保留使用者目前看的範圍）
async function refreshAnalysis() {
  const sym = state.selected; if (!sym || !state.candles.length) return;
  try { await analysisData(sym); } catch { return; }
  if (sym !== state.selected) return;
  clearTimeout(analysisRetry);
  renderAnalysis(); drawForecast();
}

function renderDetailPrice() {
  const t = state.tickers[state.selected];
  const p = t?.price ?? state.candles.at(-1)?.c;
  $('#detail-price').textContent = fmt(p);
  const ch = $('#detail-change');
  ch.className = cl(t?.change); ch.textContent = t ? `${isEquity(state.selected) ? '當日' : '24h'} ${pct(t.change)}` : '';
  renderStickyBar(p);
  $('#detail-src').textContent = isTW(state.selected) ? `${twName(state.selected)} · 資料來源：FinMind（日線，每個交易日收盤後更新）`
    : isGecko(state.selected) ? '資料來源：CoinGecko（約每分鐘更新）'
    : isStock(state.selected) ? (fhLive() ? `美股${usSessionLabel()} · 資料來源：Finnhub（即時成交）`
      : hasUS() ? `美股${usSessionLabel()} · 資料來源：Finnhub（約每 15 秒更新）`
      : `美股${usSessionLabel()} · 美股資料服務目前無法使用`) : '資料來源：Binance（即時）';
}

// 頁面往下捲、看不到圖表上方的價格時，在最上方固定顯示目前商品與價格
const sb = { last: null, sym: null };
function renderStickyBar(p) {
  const sym = state.selected, t = state.tickers[sym];
  if (sym !== sb.sym) { sb.sym = sym; sb.last = null; }
  $('#sb-sym').textContent = sym || '—';
  $('#sb-name').textContent = sym && isTW(sym) ? twName(sym) : '';
  $('#sb-pair').textContent = sym ? pairLabel(sym) : '';
  const el = $('#sb-price');
  el.textContent = fmt(p);
  if (sb.last != null && p != null && p !== sb.last) { // 價格跳動時閃一下顏色
    el.classList.remove('flash-up', 'flash-down'); void el.offsetWidth;
    el.classList.add(p > sb.last ? 'flash-up' : 'flash-down');
  }
  sb.last = p;
  const ch = $('#sb-change');
  ch.className = cl(t?.change); ch.textContent = t ? `${isEquity(sym) ? '當日' : '24h'} ${pct(t.change)}` : '';
}
(function initStickyBar() {
  const bar = $('#sticky-bar'), target = document.querySelector('#detail-panel .price-line');
  const show = on => { bar.classList.toggle('show', on); bar.setAttribute('aria-hidden', on ? 'false' : 'true'); };
  if ('IntersectionObserver' in window) {
    // 價格列捲到畫面上方之外時才顯示（往上捲回來或還沒捲到時不顯示）
    new IntersectionObserver(([e]) => show(!e.isIntersecting && e.boundingClientRect.top < 0)).observe(target);
  } else {
    addEventListener('scroll', () => show(target.getBoundingClientRect().bottom < 0), { passive: true });
  }
  const toChart = () => $('#detail-panel').scrollIntoView({ behavior: 'smooth', block: 'start' });
  $('#sb-top').addEventListener('click', toChart);
  $('#sb-chart').addEventListener('click', toChart);
  $('#sb-buy').addEventListener('click', () => state.selected && quickOrder(state.selected, 'buy'));
  $('#sb-sell').addEventListener('click', () => state.selected && quickOrder(state.selected, 'sell'));
})();

// ⓘ 指標說明按鈕（內容在 learn.js）
const ib = (k, label = '') => `<button type="button" class="info" data-learn="${k}" aria-label="說明：${label || k}">ⓘ</button>`;
const reasonKey = r => (/RSI/.test(r) ? 'rsi' : /MACD/.test(r) ? 'macd' : /布林/.test(r) ? 'boll' : /迴歸/.test(r) ? 'slope' : /4 小時/.test(r) ? 'htf' : /量/.test(r) ? 'volume' : /高點|低點|結構/.test(r) ? 'structure' : /MA\d/.test(r) ? 'ma' : '');
function adviceCard(title, a) {
  const pos = ((a.score + 1) / 2) * 100;
  const CONF = { high: '高', mid: '中', low: '低' };
  return `<h3>${title} ${ib('score', '綜合分數')}</h3>
    <div class="verdict-row"><span class="verdict ${a.cls === 'buy' ? 'up' : a.cls === 'sell' ? 'down' : 'muted'}">${a.verdict}</span>
      <span class="conf conf-${a.conf}" title="${esc(a.warn.join('；') || '資料足夠、波動正常')}">可信度 ${CONF[a.conf]}</span> ${ib('conf', '可信度')}</div>
    ${a.warn.length ? `<p class="conf-warn">⚠️ ${a.warn.join('、')}，建議參考價值較低。</p>` : ''}
    <div class="meter"><b style="left:${pos}%"></b></div>
    <p style="margin:0 0 8px">${a.action}${/ATR/.test(a.action) ? ' ' + ib('atr', 'ATR') : ''}</p>
    <ul>${a.reasons.map(r => `<li>${r}${reasonKey(r) ? ' ' + ib(reasonKey(r)) : ''}</li>`).join('')}</ul>`;
}

function renderAnalysis() {
  const sym = state.selected;
  const tw = isTW(sym);
  // 台股沒有小時線，短期改用日線的 5 日 / 20 日均線
  // 波動率用日線算（比較穩）；新幣日線太少時改用小時線推算
  const dvol = dailyVol(state.daily, 1) ?? (tw ? null : dailyVol(state.hourly, isStock(sym) ? 6.5 : 24));
  const short = tw ? analyze(state.daily, { fast: 5, slow: 20, horizon: 'short', dvol }) : analyzeShort(state.hourly, { dvol, perDay: isStock(sym) ? 6.5 : 24 });
  const long = analyze(state.daily, { fast: 50, slow: 200, horizon: 'long', dvol });
  state.longSignal[sym] = long;
  $('#short-card').innerHTML = adviceCard(tw ? '短期建議（日線 5/20 日均線，數天～數週）' : '短期建議（1 小時線＋4 小時濾網，數小時～數天）', short)
    + (tw ? '' : '<p class="bt-link"><button type="button" class="mini" id="bt-open">🧪 回測新舊邏輯</button></p>');
  $('#long-card').innerHTML = adviceCard('長期建議（日線，數週～數月）', long);
  const wr = document.querySelector(`#watch-table tr[data-sym="${sym}"] td:nth-child(4)`);
  if (wr) wr.innerHTML = badge(long);

  const hm = model(state.hourly), dm = model(state.daily);
  state.ind = { sym, short, long, dm };
  if (typeof onIndicators === 'function') onIndicators();
  // 股票一天只交易幾小時、週末休市，所以用「交易日」計算
  const rows = isEquity(sym) ? [
    ['1 個交易日後', project(dm, 1)],
    ['1 週後（5 個交易日）', project(dm, 5)],
    ['1 個月後（21 個交易日）', project(dm, 21)],
    ['3 個月後（63 個交易日）', project(dm, 63)],
  ] : [
    ['24 小時後', project(hm, 24)],
    ['7 天後', project(dm, 7)],
    ['30 天後', project(dm, 30)],
    ['90 天後', project(dm, 90)],
  ];
  $('#forecast-card').innerHTML = `<h3>未來價格統計預測 ${ib('forecast', '預測')}</h3>
    <div class="tbl"><table class="fc-table">
      <thead><tr><th>時間</th><th>預估中位數</th><th>68% 機率區間 ${ib('band', '機率區間')}</th><th>95% 機率區間</th><th>上漲機率</th></tr></thead>
      <tbody>${rows.map(([n, f]) => `<tr><td>${n}</td>
        <td class="${cl(f.mid - f.p)}">${fmt(f.mid)} <span class="muted">(${pct((f.mid / f.p - 1) * 100)})</span></td>
        <td>${fmt(f.lo1)} ～ ${fmt(f.hi1)}</td>
        <td>${fmt(f.lo2)} ～ ${fmt(f.hi2)}</td>
        <td>${(f.pUp * 100).toFixed(0)}%</td></tr>`).join('')}</tbody>
    </table></div>
    ${long.volLv || dm.n < 60 ? `<p class="conf-warn">⚠️ ${dm.n < 60 ? `日線資料只有 ${dm.n + 1} 根，` : ''}${long.volLv ? `這檔波動${long.volLv === 2 ? '極' : '偏'}高，` : ''}區間已經放寬，實際走勢仍可能超出 95% 區間。</p>` : ''}
    <p class="note">模型：以近 90 根 K 棒的對數價格趨勢（打五折，累積幅度不超過半個標準差）加上波動率推算，日波動率約 ${(dm.sigma * 100).toFixed(2)}%；資料越少區間越寬。
    區間越寬代表不確定性越高；突發新聞、監管、資金流動都無法被模型預見，請把它當作「風險範圍」而不是目標價。</p>`;
}

/* ================= K 線圖（可縮放、拖曳） =================
   使用 TradingView Lightweight Charts（Apache-2.0）。滑鼠滾輪 / 雙指縮放、拖曳平移，拖到最左邊會自動載入更舊的資料 */
const LWC = window.LightweightCharts;
const TZ = -new Date().getTimezoneOffset() * 60;   // 圖表時間軸以 UTC 顯示，加上時差改成當地時間
const T = ms => Math.floor(ms / 1000) + TZ;
function fmtNum(p) {
  if (p == null || !isFinite(p)) return '—';
  const a = Math.abs(p), d = a >= 100 ? 2 : a >= 1 ? 4 : a >= 0.01 ? 5 : 8;
  return p.toLocaleString('en-US', { minimumFractionDigits: Math.min(d, 2), maximumFractionDigits: d });
}
const fmtVol = v => (v >= 1e9 ? (v / 1e9).toFixed(2) + 'B' : v >= 1e6 ? (v / 1e6).toFixed(2) + 'M' : v >= 1e3 ? (v / 1e3).toFixed(1) + 'K' : v.toFixed(0));
const cv = { chart: null };
function initChart() {
  if (cv.chart || !LWC) return;
  const el = $('#chart');
  const chart = LWC.createChart(el, {
    autoSize: true,
    layout: { background: { type: 'solid', color: 'transparent' }, textColor: '#8b949e', fontSize: 11, attributionLogo: true },
    grid: { vertLines: { color: 'rgba(42,49,60,.5)' }, horzLines: { color: 'rgba(42,49,60,.5)' } },
    rightPriceScale: { borderColor: '#2a313c', scaleMargins: { top: 0.08, bottom: 0.2 } },
    timeScale: { borderColor: '#2a313c', timeVisible: true, secondsVisible: false, rightOffset: 4 },
    crosshair: { mode: LWC.CrosshairMode.Normal },
    localization: { locale: 'zh-TW', priceFormatter: fmtNum },
  });
  const line = (color, style, width = 1) => chart.addLineSeries({ color, lineWidth: width, lineStyle: style, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
  Object.assign(cv, {
    chart,
    candle: chart.addCandlestickSeries({ upColor: '#2ebd85', downColor: '#f6465d', borderVisible: false, wickUpColor: '#2ebd85', wickDownColor: '#f6465d' }),
    vol: chart.addHistogramSeries({ priceScaleId: 'vol', priceFormat: { type: 'volume' }, lastValueVisible: false, priceLineVisible: false }),
    ma: [line('#f0b90b', LWC.LineStyle.Solid), line('#4aa3ff', LWC.LineStyle.Solid), line('#e377c2', LWC.LineStyle.Solid)],
    fc2h: line('rgba(160,120,255,.45)', LWC.LineStyle.Dotted), fc2l: line('rgba(160,120,255,.45)', LWC.LineStyle.Dotted),
    fc1h: line('rgba(170,135,255,.8)', LWC.LineStyle.Dashed), fc1l: line('rgba(170,135,255,.8)', LWC.LineStyle.Dashed),
    fcm: line('#c4a8ff', LWC.LineStyle.Dashed, 2),
  });
  chart.priceScale('vol').applyOptions({ scaleMargins: { top: 0.84, bottom: 0 } });
  chart.subscribeCrosshairMove(p => renderLegend(p?.time != null ? p.seriesData.get(cv.candle) : null, p?.time));
  chart.timeScale().subscribeVisibleLogicalRangeChange(r => { if (r && r.from < 15) loadOlder(); });
}
function setChartMsg(t) { const el = $('#chart-msg'); el.textContent = t; el.hidden = !t; }
const toBar = (k, f) => ({ time: T(k.t), open: k.o * f, high: k.h * f, low: k.l * f, close: k.c * f });
const toVol = k => ({ time: T(k.t), value: k.v, color: k.c >= k.o ? 'rgba(46,189,133,.35)' : 'rgba(246,70,93,.35)' });
// 圖上的均線跟著分析走：分 / 小時線畫短期分析用的 MA7 / 25 / 99，日 / 週線畫 MA20 / 50 / 200
const chartMAs = () => (INTRADAY.includes(effTf()) ? SHORT_MA : [20, 50, 200]);
function syncMaLegend() {
  chartMAs().forEach((n, i) => { const el = document.getElementById('ma-lg' + i); if (el) el.textContent = 'MA' + n; });
}
function maData(all, n, f) {
  return sma(all.map(k => k.c), n).flatMap((v, i) => (v == null ? [] : [{ time: T(all[i].t), value: v * f }]));
}
// 重畫整張圖；reset = true 時把視窗移到最新的 120 根 K 棒
function drawChart(reset = false) {
  initChart();
  const all = state.candles; if (!cv.chart || !all.length) return;
  const range = reset ? null : cv.chart.timeScale().getVisibleLogicalRange();
  const f = fx();
  cv.candle.setData(all.map(k => toBar(k, f)));
  cv.vol.setData(all.some(k => k.v > 0) ? all.map(toVol) : []);
  chartMAs().forEach((n, i) => cv.ma[i].setData(maData(all, n, f)));
  syncMaLegend();
  drawForecast();
  if (reset) {
    // 使用者拖過價格軸後圖表會關掉自動縮放；換商品 / 週期或按 ⟲ 時恢復，讓價格回到畫面中
    cv.chart.priceScale('right').applyOptions({ autoScale: true });
    cv.chart.timeScale().setVisibleLogicalRange({ from: all.length - 120, to: all.length + FORECAST_BARS / 2 });
  }
  else if (range) cv.chart.timeScale().setVisibleLogicalRange(range);
  renderLegend();
}
// 預測區間：中位數（粗虛線）、68%（虛線）、95%（點線）
function drawForecast() {
  const all = state.candles; if (!cv.chart || all.length < 30) return;
  const m = model(all), ms = TF_MS[effTf()], last = all.at(-1), f = fx();
  const fc = Array.from({ length: FORECAST_BARS }, (_, i) => project(m, i + 1));
  const pts = key => [{ time: T(last.t), value: last.c * f }, ...fc.map((p, i) => ({ time: T(last.t + (i + 1) * ms), value: p[key] * f }))];
  cv.fcm.setData(pts('mid')); cv.fc1h.setData(pts('hi1')); cv.fc1l.setData(pts('lo1')); cv.fc2h.setData(pts('hi2')); cv.fc2l.setData(pts('lo2'));
}
// 即時更新最後一根 K 棒（不重設使用者的縮放 / 位置）
let drawQueued = false;
function queueDraw() {
  if (drawQueued) return; drawQueued = true;
  requestAnimationFrame(() => {
    drawQueued = false;
    const all = state.candles, k = all.at(-1); if (!cv.chart || !k) return;
    const f = fx();
    try {
      cv.candle.update(toBar(k, f));
      if (k.v > 0) cv.vol.update(toVol(k));
      for (const [i, n] of chartMAs().entries()) if (all.length >= n) cv.ma[i].update({ time: T(k.t), value: all.slice(-n).reduce((a, x) => a + x.c, 0) / n * f });
    } catch { drawChart(); }
    renderLegend();
  });
}
// 圖表左上角：游標所在（或最新）K 棒的開高低收
function renderLegend(bar, time) {
  const el = $('#chart-legend'), all = state.candles; if (!all.length) { el.innerHTML = ''; return; }
  let i = all.length - 1;
  if (bar && time != null) { const t = (time - TZ) * 1000; i = all.findIndex(k => k.t === t); if (i < 0) i = all.length - 1; }
  const k = all[i], prev = all[i - 1], f = fx(), ch = prev ? (k.c / prev.c - 1) * 100 : 0;
  const d = new Date(k.t), daily = effTf() === '1d' || effTf() === '1w';
  const ds = `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}${daily ? '' : ' ' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0')}`;
  const c = k.c >= k.o ? 'up' : 'down';
  try { el.style.right = cv.chart.priceScale('right').width() + 8 + 'px'; } catch { /* 圖表尚未建立 */ }
  el.innerHTML = `<span class="muted">${ds}</span> 開<b class="${c}">${fmtNum(k.o * f)}</b> 高<b class="${c}">${fmtNum(k.h * f)}</b> 低<b class="${c}">${fmtNum(k.l * f)}</b> 收<b class="${c}">${fmtNum(k.c * f)}</b> <span class="${cl(ch)}">${pct(ch)}</span>${k.v ? ` <span class="muted">量 ${fmtVol(k.v)}</span>` : ''}`;
}
// 拖到最左邊時往前載入更舊的資料
async function loadOlder() {
  if (state.loadingOlder || !state.hasOlder || !state.candles.length) return;
  const sym = state.selected, tf = effTf(), first = state.candles[0].t;
  state.loadingOlder = true; setChartMsg('載入更早的資料…');
  try {
    const older = (await olderKlines(sym, tf, first)).filter(k => k.t < first);
    if (sym !== state.selected || tf !== effTf()) return;
    if (!older.length) { state.hasOlder = false; return; }
    const r = cv.chart.timeScale().getVisibleLogicalRange();
    state.candles = [...older, ...state.candles];
    drawChart();
    if (r) cv.chart.timeScale().setVisibleLogicalRange({ from: r.from + older.length, to: r.to + older.length });
  } catch { state.hasOlder = false; }
  finally { state.loadingOlder = false; setChartMsg(''); }
}
$('#chart-reset').addEventListener('click', () => drawChart(true));

/* ================= 模擬交易 =================
   虛擬資金以美元記帳；台股成交金額按當下匯率換算。價格一律用網站上的即時 / 最新報價成交。 */
const PAPER_FEES = { crypto: 0.1, us: 0, twBuy: 0.1425, twSell: 0.4425, fut: 0.05 }; // 百分比；台股賣出含 0.3% 證交稅；fut = 加密貨幣合約
const newPaper = (initial = 100000) => ({ initial, cash: initial, positions: {}, margin: {}, orders: [], trades: [], hist: {}, realized: 0, fees: { ...PAPER_FEES }, created: Date.now() });
const usdFx = sym => (isTW(sym) ? 1 / state.twd : 1);   // 原始幣別 → 美元
const P = () => state.paper;
function ensurePaper() {
  if (state.paper) { state.paper.margin ||= {}; state.paper.fees.fut ??= PAPER_FEES.fut; return; }
  // 舊版「我的持倉」轉成模擬帳戶的初始部位：初始資金 = 10 萬美元 + 舊持倉成本
  const p = newPaper(), old = store.get('holdings', {});
  for (const [sym, h] of Object.entries(old)) {
    if (!(h.qty > 0)) continue;
    p.positions[sym] = { qty: h.qty, cost: h.cost };
    p.initial += h.qty * h.cost * usdFx(sym);
  }
  state.paper = p; savePaper();
}
const savePaper = () => store.set('paper', state.paper);
const paperSyms = () => [...Object.keys(P()?.positions || {}), ...Object.keys(P()?.margin || {}), ...(P()?.orders || []).map(o => o.sym)];
const inPaper = sym => !!(P()?.positions[sym] || P()?.margin?.[sym] || P()?.orders.some(o => o.sym === sym));
const feeRate = (sym, side) => (isTW(sym) ? (side === 'buy' ? P().fees.twBuy : P().fees.twSell) : isEquity(sym) ? P().fees.us : P().fees.crypto) / 100;
const qtyStep = sym => (isEquity(sym) ? 1 : 1e-6);  // 股票以「股」為單位，加密貨幣到小數 6 位
const roundQty = (sym, q) => (isEquity(sym) ? Math.floor(q + 1e-9) : Math.floor(q * 1e6 + 1e-6) / 1e6);
const sideText = side => (side === 'buy' ? '買進' : '賣出');
// 美股正規交易時段外不成交（價格不會變動、模擬券商也不收市價單）
function tradable(sym) {
  if (!isStock(sym)) return true;
  const st = state.usStatus && Date.now() - state.usStatus.t < 15 * 60_000 ? state.usStatus : null;
  return st ? st.isOpen && (st.session === 'regular' || st.session == null) : usMarketOpen();
}
// 成交：price 為原始幣別價格
function fill(sym, side, qty, price, type = 'market') {
  const p = P(), uf = usdFx(sym), notional = qty * price * uf, fee = notional * feeRate(sym, side);
  const pos = p.positions[sym] || { qty: 0, cost: 0 };
  let realized = null;
  if (side === 'buy') {
    if (notional + fee > p.cash + 1e-6) throw new Error(`現金不足：需要 ${money(notional + fee, rate())}，可用 ${money(p.cash, rate())}`);
    p.cash -= notional + fee;
    pos.cost = (pos.cost * pos.qty + price * qty + fee / uf) / (pos.qty + qty); // 成本含手續費
    pos.qty += qty;
    p.positions[sym] = pos;
  } else {
    if (qty > pos.qty + 1e-9) throw new Error(`持有數量不足：目前持有 ${pos.qty}`);
    p.cash += notional - fee;
    realized = (price - pos.cost) * qty * uf - fee;
    p.realized += realized;
    pos.qty -= qty;
    if (pos.qty <= 1e-9) delete p.positions[sym]; else p.positions[sym] = pos;
  }
  p.trades.unshift({ id: Date.now().toString(36) + Math.random().toString(36).slice(2, 5), t: Date.now(), sym, side, qty, price, fee, realized, type });
  if (p.trades.length > 2000) p.trades.length = 2000;
  pruneStops(sym);
  savePaper();
  return { notional, fee, realized };
}
/* ---------- 合約 / 槓桿（逐倉）----------
   加密貨幣：永續合約，1–100 倍，維持保證金率 0.5%
   美股：信用交易（融資做多 / 融券放空），1–2 倍，維持保證金率 做多 25%、放空 30%
   每個商品一個倉位；價格碰到強平價時強制平倉，該倉位保證金歸零 */
const LEV_OPTS = sym => (isStock(sym) ? [1, 2] : [1, 2, 3, 5, 10, 20, 50, 100]);
const maxLev = sym => Math.max(...LEV_OPTS(sym));
const mmRate = (sym, dir) => (isStock(sym) ? (dir === 'long' ? 0.25 : 0.30) : 0.005);
const mFeeRate = sym => (isStock(sym) ? P().fees.us : P().fees.fut ?? PAPER_FEES.fut) / 100;
const dirText = d => (d === 'long' ? '多' : '空');
const sideDir = side => (side === 'buy' ? 'long' : 'short');
// 強平價：倉位權益（保證金 + 未實現損益）跌到 維持保證金率 × 倉位市值 時
function liqPrice(sym, pos) {
  const m = pos.margin / (pos.qty * usdFx(sym)), mm = mmRate(sym, pos.dir);
  const px = pos.dir === 'long' ? (pos.entry - m) / (1 - mm) : (pos.entry + m) / (1 + mm);
  return px > 0 ? px : null;
}
const mPnl = (sym, pos, px) => (pos.dir === 'long' ? px - pos.entry : pos.entry - px) * pos.qty * usdFx(sym);
function addTrade(t) {
  const p = P();
  p.trades.unshift({ id: Date.now().toString(36) + Math.random().toString(36).slice(2, 5), t: Date.now(), ...t });
  if (p.trades.length > 2000) p.trades.length = 2000;
}
// 合約成交：同方向 = 開倉 / 加倉；反方向 = 減倉 / 平倉（不能超過持倉數量）
function fillMargin(sym, dir, qty, price, type = 'market', lev = 1) {
  const p = P(), uf = usdFx(sym), notional = qty * price * uf, fee = notional * mFeeRate(sym);
  const pos = p.margin[sym];
  if (!pos || pos.dir === dir) {
    const m = notional / lev;
    if (m + fee > p.cash + 1e-6) throw new Error(`現金不足：需要保證金 ${money(m, rate())} + 手續費 ${money(fee, rate())}，可用 ${money(p.cash, rate())}`);
    p.cash -= m + fee; p.realized -= fee;
    if (pos) { pos.entry = (pos.entry * pos.qty + price * qty) / (pos.qty + qty); pos.qty += qty; pos.margin += m; pos.lev = +(pos.qty * pos.entry * uf / pos.margin).toFixed(2); }
    else p.margin[sym] = { dir, qty, entry: price, margin: m, lev, opened: Date.now() };
    addTrade({ sym, side: dir === 'long' ? 'buy' : 'sell', qty, price, fee, realized: -fee || 0, type, mode: 'margin', act: 'open', dir, lev });
  } else {
    if (qty > pos.qty + 1e-9) throw new Error(`超過目前${dirText(pos.dir)}單數量 ${+pos.qty.toFixed(6)}；請先平倉再反向開倉`);
    const part = Math.min(1, qty / pos.qty), mPart = pos.margin * part;
    const pnl = Math.max(-mPart, mPnl(sym, pos, price) * part); // 逐倉：最多賠掉這部分的保證金
    p.cash += mPart + pnl - fee;
    const realized = pnl - fee; p.realized += realized;
    pos.qty -= qty; pos.margin -= mPart;
    if (pos.qty <= 1e-9) delete p.margin[sym];
    addTrade({ sym, side: pos.dir === 'long' ? 'sell' : 'buy', qty, price, fee, realized, type, mode: 'margin', act: 'close', dir: pos.dir, lev: pos.lev });
  }
  pruneStops(sym);
  savePaper();
  return { notional, fee };
}
// 強制平倉檢查
function checkLiq(sym) {
  const p = P(), pos = p?.margin?.[sym], t = state.tickers[sym];
  if (!pos || !t || !tradable(sym)) return;
  const liq = liqPrice(sym, pos);
  if (liq == null || (pos.dir === 'long' ? t.price > liq : t.price < liq)) return;
  delete p.margin[sym];
  p.realized -= pos.margin;
  addTrade({ sym, side: pos.dir === 'long' ? 'sell' : 'buy', qty: pos.qty, price: t.price, fee: 0, realized: -pos.margin, type: 'liq', mode: 'margin', act: 'liq', dir: pos.dir, lev: pos.lev });
  pruneStops(sym);
  savePaper(); scheduleHoldings();
  notify('💥 強制平倉', `${sym} ${pos.lev}x ${dirText(pos.dir)}單 ${+pos.qty.toFixed(6)} 在 ${fmt(t.price, sym)} 觸及強平價 ${fmt(liq, sym)}，損失保證金 ${money(pos.margin, rate())}`);
}

// 下單：市價單立即成交；限價單 / 停損單掛著，價格到了才成交
function placeOrder({ sym, side, type, qty, price, mode = 'spot', lev = 1, sl = null }) {
  const t = state.tickers[sym];
  if (!t || !(t.price > 0)) throw new Error(`目前沒有 ${sym} 的報價，請稍後再試`);
  qty = roundQty(sym, qty);
  if (!(qty > 0)) throw new Error(isEquity(sym) ? '數量至少 1 股' : '請輸入數量');
  if (sl != null) checkSl(sym, sideDir(side), type === 'market' ? t.price : price, sl, mode === 'margin' ? lev : 1, qty);
  if (mode === 'margin') return placeMargin({ sym, side, type, qty, price, lev, t, sl });
  if (sl != null && side !== 'buy') sl = null;
  const pos = P().positions[sym]?.qty || 0;
  // 自動停損單只會平倉（數量不超過持有），所以不佔用可賣數量
  const pendingSell = P().orders.filter(o => o.sym === sym && o.side === 'sell' && !o.reduceOnly).reduce((a, o) => a + o.qty, 0);
  if (side === 'sell' && qty > pos - pendingSell + 1e-9) throw new Error(`可賣數量不足：持有 ${pos}${pendingSell ? `，其中 ${pendingSell} 已掛單` : ''}`);
  if (type === 'market') {
    if (!tradable(sym)) throw new Error('美股目前不在正規交易時段（美東 9:30–16:00），市價單無法成交；可改掛限價單，開盤後依價格成交');
    const r = fill(sym, side, qty, t.price, 'market');
    const st = sl != null ? attachStop({ sym, side, qty, sl }) : null;
    return `${sideText(side)} ${sym} ${qty} @ ${fmt(t.price, sym)}，成交金額 ${money(r.notional, rate())}${r.fee ? `、手續費 ${money(r.fee, rate())}` : ''}${st ? `；已自動掛停損單 @ ${fmt(sl, sym)}` : ''}`;
  }
  if (!(price > 0)) throw new Error('請輸入價格');
  if (side === 'buy') {
    const need = qty * price * usdFx(sym) * (1 + feeRate(sym, 'buy'));
    if (need > P().cash + 1e-6) throw new Error(`現金不足：需要約 ${money(need, rate())}`);
  }
  // 掛單時就已滿足條件的限價單，直接以市價成交（停損單則不行，避免誤觸）
  const o = { id: Date.now().toString(36), sym, side, type, qty, price, created: Date.now(), ...(sl != null ? { sl } : {}) };
  if (type === 'stop' && orderHit(o, t.price)) throw new Error(`目前價格 ${fmt(t.price, sym)} 已經${side === 'sell' ? '低於' : '高於'}觸發價，請改用市價單`);
  P().orders.push(o); savePaper();
  checkOrders(sym);
  return P().orders.includes(o) ? `已掛單：${orderText(o)}` : `限價單已立即成交`;
}
function placeMargin({ sym, side, type, qty, price, lev, t, sl = null }) {
  if (isTW(sym)) throw new Error('台股暫不支援合約 / 信用交易模擬，請用現貨');
  lev = Math.min(maxLev(sym), Math.max(1, Math.round(lev) || 1));
  const dir = sideDir(side), pos = P().margin[sym];
  if (pos && pos.dir !== dir) sl = null; // 平倉單不用再掛停損
  const label = pos && pos.dir !== dir ? `平${dirText(pos.dir)}` : `開${dirText(dir)}`;
  if (pos && pos.dir !== dir && qty > pos.qty + 1e-9) throw new Error(`超過目前${dirText(pos.dir)}單數量 ${+pos.qty.toFixed(6)}；請先平倉再反向開倉`);
  if (type === 'market') {
    if (!tradable(sym)) throw new Error('美股目前不在正規交易時段（美東 9:30–16:00），市價單無法成交；可改掛限價單');
    const r = fillMargin(sym, dir, qty, t.price, 'market', lev);
    const st = sl != null ? attachStop({ sym, side, qty, sl, mode: 'margin', lev }) : null;
    return `${label} ${sym} ${qty} @ ${fmt(t.price, sym)}${label.startsWith('開') ? `（${lev}x）` : ''}，手續費 ${money(r.fee, rate())}${st ? `；已自動掛停損單 @ ${fmt(sl, sym)}` : ''}`;
  }
  if (!(price > 0)) throw new Error('請輸入價格');
  if (!pos || pos.dir === dir) {
    const need = qty * price * usdFx(sym) * (1 / lev + mFeeRate(sym));
    if (need > P().cash + 1e-6) throw new Error(`現金不足：需要約 ${money(need, rate())}`);
  }
  const o = { id: Date.now().toString(36), sym, side, type, qty, price, created: Date.now(), mode: 'margin', lev, ...(sl != null ? { sl } : {}) };
  if (type === 'stop' && orderHit(o, t.price)) throw new Error(`目前價格 ${fmt(t.price, sym)} 已經${side === 'sell' ? '低於' : '高於'}觸發價，請改用市價單`);
  P().orders.push(o); savePaper();
  checkOrders(sym);
  return P().orders.includes(o) ? `已掛單：${orderText(o)}` : `限價單已立即成交`;
}
const orderHit = (o, px) => (o.type === 'limit' ? (o.side === 'buy' ? px <= o.price : px >= o.price) : (o.side === 'buy' ? px >= o.price : px <= o.price));
const orderKind = o => (o.reduceOnly ? `停損${o.mode === 'margin' ? `平${o.side === 'buy' ? '空' : '多'}（${o.lev}x）` : sideText(o.side)}`
  : (o.type === 'limit' ? '限價' : '停損 / 觸價') + (o.mode === 'margin' ? `${o.side === 'buy' ? '做多' : '做空'}（${o.lev}x）` : sideText(o.side)));
const orderText = o => `${orderKind(o)} ${o.sym} ${o.qty} @ ${fmt(o.price, o.sym)}${o.sl ? `，成交後停損 @ ${fmt(o.sl, o.sym)}` : ''}`;

/* ---------- 成交後自動掛停損 ----------
   下單時填了停損價：成交後自動掛一張「只平倉」的停損單（reduceOnly）。
   只平倉：數量不超過當時的持倉、方向相反；倉位已經平掉就自動取消，不會反向開倉 */
function checkSl(sym, dir, ref, sl, lev, qty) {
  if (!(sl > 0)) throw new Error('停損價要大於 0');
  if (ref > 0 && (dir === 'long' ? sl >= ref : sl <= ref)) throw new Error(dir === 'long' ? '買進 / 做多的停損價要低於進場價' : '做空的停損價要高於進場價');
  if (lev > 1 && ref > 0) {
    const liq = liqPrice(sym, { dir, qty, entry: ref, margin: qty * ref * usdFx(sym) / lev });
    if (liq && (dir === 'long' ? liq >= sl : liq <= sl)) throw new Error(`這個槓桿的強平價約 ${fmt(liq, sym)}，比停損價更早碰到：請降低槓桿或把停損設近一點`);
  }
}
function attachStop({ sym, side, qty, sl, mode = 'spot', lev = 1 }) {
  const o = { id: Date.now().toString(36) + 's', sym, side: side === 'buy' ? 'sell' : 'buy', type: 'stop', qty, price: sl, created: Date.now(), reduceOnly: true, ...(mode === 'margin' ? { mode, lev } : {}) };
  P().orders.push(o); savePaper();
  setTimeout(() => checkOrders(sym), 0); // 若價格已經穿過停損價，馬上以市價平倉
  return o;
}
// 只平倉的單：依目前持倉調整數量；沒有可平的倉位就回傳 false（取消）
function fitReduce(o) {
  const p = P();
  if (o.mode === 'margin') { const pos = p.margin[o.sym]; if (!pos || pos.dir === sideDir(o.side)) return false; o.qty = Math.min(o.qty, pos.qty); }
  else { const h = p.positions[o.sym]?.qty || 0; if (o.side !== 'sell' || h <= 1e-9) return false; o.qty = Math.min(o.qty, h); }
  return o.qty > 0;
}
// 倉位平掉後，清掉已經沒有倉位可平的自動停損單
function pruneStops(sym) {
  const p = P(); if (!p?.orders) return;
  p.orders = p.orders.filter(o => !(o.reduceOnly && o.sym === sym && !fitReduce(o)));
}
function checkOrders(sym) {
  const p = P(); if (!p || !p.orders.length) return;
  const t = state.tickers[sym]; if (!t || !tradable(sym)) return;
  let changed = false;
  for (const o of [...p.orders]) {
    if (o.sym !== sym || !orderHit(o, t.price)) continue;
    p.orders = p.orders.filter(x => x !== o); changed = true;
    if (o.reduceOnly && !fitReduce(o)) continue; // 倉位已經不在了
    try {
      // 限價單以「現價與限價較有利者」成交；停損 / 觸價單以現價成交
      const px = o.type === 'limit' ? (o.side === 'buy' ? Math.min(t.price, o.price) : Math.max(t.price, o.price)) : t.price;
      if (o.mode === 'margin') fillMargin(sym, sideDir(o.side), o.qty, px, o.type, o.lev); else fill(sym, o.side, o.qty, px, o.type);
      // 開倉的掛單成交後，依下單時填的停損價自動掛停損
      const opened = o.sl && (o.mode === 'margin' ? P().margin[sym]?.dir === sideDir(o.side) : o.side === 'buy');
      if (opened) attachStop({ sym, side: o.side, qty: o.qty, sl: o.sl, mode: o.mode, lev: o.lev });
      notify(`${o.reduceOnly ? '🛑 停損成交' : '✅ 模擬交易成交'}`, `${orderText(o)} 已成交，成交價 ${fmt(px, sym)} ${pairLabel(sym)}${opened ? `；已自動掛停損單 @ ${fmt(o.sl, sym)}` : ''}`);
    } catch (e) { notify('⚠️ 掛單已取消', `${orderText(o)}：${e.message}`); }
  }
  if (changed) { savePaper(); scheduleHoldings(); }
}

/* ---------- 帳戶畫面 ---------- */
function paperTotals() {
  const p = P(); let mv = 0, unreal = 0, ok = true;
  for (const [sym, pos] of Object.entries(p.positions)) {
    const px = state.tickers[sym]?.price; if (px == null) { ok = false; continue; }
    mv += pos.qty * px * usdFx(sym); unreal += (px - pos.cost) * pos.qty * usdFx(sym);
  }
  for (const [sym, pos] of Object.entries(p.margin || {})) { // 合約倉位價值 = 保證金 + 未實現損益（最多賠光保證金）
    const px = state.tickers[sym]?.price; if (px == null) { ok = false; mv += pos.margin; continue; }
    const pl = Math.max(-pos.margin, mPnl(sym, pos, px));
    mv += pos.margin + pl; unreal += pl;
  }
  const equity = p.cash + mv;
  return { mv, unreal, equity, pl: equity - p.initial, ok };
}
let paperTab = 'pos';
const tradeKind = t => (t.mode !== 'margin' ? sideText(t.side)
  : t.act === 'liq' ? `💥 強平${dirText(t.dir)}單 ${t.lev}x` : `${t.act === 'open' ? '開' : '平'}${dirText(t.dir)} <span class="lev">${t.lev}x</span>`);
function renderHoldings() { // 名稱沿用舊版，實際畫的是模擬交易帳戶
  ensurePaper();
  if (typeof renderRisk === 'function') renderRisk();
  const p = P(), T = paperTotals(), f = rate(), ms = Object.entries(p.margin || {});
  $('#pa-equity').textContent = money(T.equity, f);
  $('#pa-cash').textContent = money(p.cash, f);
  $('#pa-mv').textContent = money(T.mv, f);
  $('#pa-pl').innerHTML = `<span class="${cl(T.pl)}">${money(T.pl, f)} (${pct((T.equity / p.initial - 1) * 100)})</span>`;
  $('#pa-real').innerHTML = `<span class="${cl(p.realized)}">${money(p.realized, f)}</span>`;
  $('#pa-unreal').innerHTML = `<span class="${cl(T.unreal)}">${money(T.unreal, f)}</span>`;
  document.querySelectorAll('.cur-acct').forEach(x => (x.textContent = state.cur === 'TWD' ? 'TWD' : 'USD'));
  // 持倉
  const rows = Object.entries(p.positions).map(([sym, pos]) => {
    const px = state.tickers[sym]?.price, val = px != null ? px * pos.qty : null;
    return { sym, ...pos, px, val, pl: val != null ? (px - pos.cost) * pos.qty : null, plPct: px != null ? (px / pos.cost - 1) * 100 : null };
  });
  $('#pos-table tbody').innerHTML = rows.length ? rows.map(r => `<tr>
      <td><b>${r.sym}</b>${isTW(r.sym) ? ` <span class="tw-name">${esc(twName(r.sym))}</span>` : ''}</td>
      <td>${+r.qty.toFixed(6)}</td><td>${fmt(r.cost, r.sym)}</td><td>${fmt(r.px, r.sym)}</td><td>${money(r.val, fx(r.sym))}</td>
      <td class="${cl(r.pl)}">${money(r.pl, fx(r.sym))} <span class="muted">(${pct(r.plPct)})</span></td>
      <td>${T.equity ? ((r.val || 0) * usdFx(r.sym) / T.equity * 100).toFixed(1) + '%' : '—'}</td>
      <td class="act"><button class="mini buy" data-quick="buy" data-sym="${r.sym}">買</button><button class="mini sell" data-quick="sell" data-sym="${r.sym}">賣</button></td></tr>`).join('')
    : `<tr><td colspan="8" class="muted center">${ms.length ? '沒有現貨持倉' : '目前沒有持倉。在上方輸入商品與數量，按「買進」開始模擬交易；切到「合約」可以槓桿做多 / 做空'}</td></tr>`;
  // 合約 / 信用交易持倉
  $('#mpos-box').hidden = !ms.length;
  $('#mpos-table tbody').innerHTML = ms.map(([sym, pos]) => {
    const px = state.tickers[sym]?.price, liq = liqPrice(sym, pos);
    const pl = px != null ? Math.max(-pos.margin, mPnl(sym, pos, px)) : null, roe = pl != null ? pl / pos.margin * 100 : null;
    const near = px != null && liq != null && Math.abs(px - liq) / px < 0.05;
    return `<tr>
      <td><b>${sym}</b></td><td class="${pos.dir === 'long' ? 'up' : 'down'}">${pos.dir === 'long' ? '做多' : '做空'} <span class="lev">${pos.lev}x</span></td>
      <td>${+pos.qty.toFixed(6)}</td><td>${fmt(pos.entry, sym)}</td><td>${fmt(px, sym)}</td>
      <td class="${near ? 'down liq-near' : 'muted'}">${liq == null ? '—' : fmt(liq, sym)}${near ? ' ⚠' : ''}</td>
      <td>${money(pos.margin, rate())}</td>
      <td class="${cl(pl)}">${money(pl, rate())} <span class="muted">(${pct(roe)})</span></td>
      <td class="act"><button class="mini" data-mquick="${sym}">加減倉</button><button class="mini sell" data-mclose="${sym}">平倉</button></td></tr>`;
  }).join('');
  // 委託中
  $('#ord-table tbody').innerHTML = p.orders.length ? p.orders.map(o => `<tr>
      <td><b>${o.sym}</b></td><td class="${o.side === 'buy' ? 'up' : 'down'}">${orderKind(o)}</td>
      <td>${o.qty}</td><td>${fmt(o.price, o.sym)}</td><td>${fmt(state.tickers[o.sym]?.price, o.sym)}</td>
      <td class="muted">${new Date(o.created).toLocaleString('zh-TW', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</td>
      <td><button class="x" data-cancel="${o.id}" title="取消">✕</button></td></tr>`).join('')
    : '<tr><td colspan="7" class="muted center">沒有委託中的掛單</td></tr>';
  // 成交紀錄
  $('#trade-table tbody').innerHTML = p.trades.length ? p.trades.slice(0, 200).map(t => `<tr>
      <td class="muted">${new Date(t.t).toLocaleString('zh-TW', { year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</td>
      <td><b>${t.sym}</b></td><td class="${t.act === 'liq' ? 'down' : t.side === 'buy' ? 'up' : 'down'}">${tradeKind(t)}${t.type !== 'market' && t.type !== 'liq' ? `<span class="muted">（${t.type === 'limit' ? '限價' : '停損'}）</span>` : ''}</td>
      <td>${+t.qty.toFixed(6)}</td><td>${fmt(t.price, t.sym)}</td><td>${money(t.fee, rate())}</td>
      <td class="${cl(t.realized)}">${t.realized == null ? '—' : money(t.realized, rate())}</td></tr>`).join('')
    : '<tr><td colspan="7" class="muted center">還沒有成交紀錄</td></tr>';
  $('#tab-ord').textContent = `委託中${p.orders.length ? `（${p.orders.length}）` : ''}`;
  if (T.ok) recordEquity(T.equity);
  if (paperTab === 'perf') renderPerf();
  renderHistory();
  updateEstimate();
}
document.querySelectorAll('#paper-tabs button').forEach(b => b.addEventListener('click', () => {
  paperTab = b.dataset.tab;
  document.querySelectorAll('#paper-tabs button').forEach(x => x.classList.toggle('on', x === b));
  ['pos', 'ord', 'trade', 'perf'].forEach(k => ($(`#tab-${k}-box`).hidden = k !== paperTab));
  if (paperTab === 'perf') { renderPerf(); loadBench(); }
}));
$('#ord-table').addEventListener('click', e => {
  const b = e.target.closest('[data-cancel]'); if (!b) return;
  P().orders = P().orders.filter(o => o.id !== b.dataset.cancel); savePaper(); renderHoldings();
});


/* ---------- 績效分析 ---------- */
const DAY = 86_400_000;
const isClose = t => (t.mode === 'margin' ? t.act === 'close' || t.act === 'liq' : t.side === 'sell' && t.realized != null);
function perfStats() {
  const p = P(), T = paperTotals(), now = Date.now();
  const closed = p.trades.filter(isClose);
  const wins = closed.filter(t => t.realized > 0), losses = closed.filter(t => t.realized < 0);
  const sumW = wins.reduce((a, t) => a + t.realized, 0), sumL = losses.reduce((a, t) => a + t.realized, 0);
  const byR = [...closed].sort((a, b) => b.realized - a.realized);
  // 每日總資產：初始資金 → 每天的紀錄 → 現在
  const days = Object.keys(p.hist).sort(), eq = [p.initial, ...days.map(d => p.hist[d])];
  if (T.ok) { if (days.at(-1) === today()) eq[eq.length - 1] = T.equity; else eq.push(T.equity); }
  let peak = eq[0], maxDD = 0;
  for (const v of eq) { peak = Math.max(peak, v); maxDD = Math.max(maxDD, peak > 0 ? (peak - v) / peak : 0); }
  const rets = eq.slice(1).map((v, i) => v / eq[i] - 1);
  const mean = rets.reduce((a, r) => a + r, 0) / (rets.length || 1);
  const sd = Math.sqrt(rets.reduce((a, r) => a + (r - mean) ** 2, 0) / Math.max(1, rets.length - 1));
  const elapsed = Math.max(0, (now - (p.created || now)) / DAY), total = T.equity / p.initial - 1;
  // 各商品
  const per = {};
  const row = sym => (per[sym] ||= { sym, real: 0, unreal: 0, n: 0, w: 0 });
  for (const t of p.trades) {
    if (t.realized != null) row(t.sym).real += t.realized;
    if (isClose(t)) { row(t.sym).n++; if (t.realized > 0) row(t.sym).w++; }
  }
  for (const [sym, pos] of Object.entries(p.positions)) { const px = state.tickers[sym]?.price; if (px != null) row(sym).unreal += (px - pos.cost) * pos.qty * usdFx(sym); }
  for (const [sym, pos] of Object.entries(p.margin || {})) { const px = state.tickers[sym]?.price; if (px != null) row(sym).unreal += Math.max(-pos.margin, mPnl(sym, pos, px)); }
  return {
    T, total, elapsed, annual: elapsed >= 30 ? (1 + total) ** (365 / elapsed) - 1 : null,
    maxDD, nDays: rets.length, vol: rets.length >= 7 ? sd * Math.sqrt(365) : null, sharpe: rets.length >= 7 && sd > 0 ? (mean / sd) * Math.sqrt(365) : null,
    closed: closed.length, wins: wins.length, losses: losses.length, winRate: wins.length + losses.length ? wins.length / (wins.length + losses.length) : null,
    avgW: wins.length ? sumW / wins.length : null, avgL: losses.length ? sumL / losses.length : null,
    pf: losses.length ? sumW / -sumL : wins.length ? Infinity : null,
    best: byR[0], worst: byR.at(-1), fees: p.trades.reduce((a, t) => a + (t.fee || 0), 0), nTrades: p.trades.length,
    exposure: T.equity > 0 ? T.mv / T.equity : 0,
    per: Object.values(per).map(r => ({ ...r, total: r.real + r.unreal })).sort((a, b) => b.total - a.total),
  };
}
// 比較基準：BTC（Binance 日線）、S&P 500（SPY，需要 Twelve Data 金鑰）
const bench = { data: {}, t: 0, loading: false, err: {} };
async function loadBench() {
  if (bench.loading || Date.now() - bench.t < 60 * 60_000) return;
  bench.loading = true;
  const start = P().created || Date.now(), n = Math.min(1000, Math.ceil((Date.now() - start) / DAY) + 3);
  try { bench.data.BTC = (await binanceKlines('BTC', '1d', n)).map(k => [k.t, k.o, k.c]); delete bench.err.BTC; } catch (e) { bench.err.BTC = e.message; }
  if (hasUS()) {
    try { bench.data.SPY = (await tdSeries('SPY', '1day', Math.max(n, 30), 60 * 60_000)).map(r => [r[0], r[1], r[4]]); delete bench.err.SPY; } catch (e) { bench.err.SPY = e.message; }
  }
  bench.t = Date.now(); bench.loading = false; hv.key = null;
  if (paperTab === 'perf') renderPerf();
  renderHistory();
}
// 從帳戶建立那天開始持有基準的報酬率
function benchBase(name) {
  const rows = bench.data[name], start = P().created || Date.now();
  if (!rows?.length) return null;
  const r = rows.find(x => x[0] + DAY > start) || rows[0];
  return r[1];
}
function benchReturn(name) {
  const base = benchBase(name), rows = bench.data[name]; if (!base) return null;
  const live = state.tickers[name === 'SPY' ? 'SPY' : 'BTC']?.price;
  return (live && name === 'BTC' ? live : rows.at(-1)[2]) / base - 1;
}
// 走勢圖用：某一天（YYYY-MM-DD）若把初始資金全部買進基準會值多少
function benchValue(name, day) {
  const base = benchBase(name), rows = bench.data[name]; if (!base) return null;
  const t = Date.parse(day + 'T00:00:00Z');
  let px = null;
  for (const r of rows) { if (r[0] <= t) px = r[2]; else break; }
  return px == null ? null : P().initial * px / base;
}
function renderPerf() {
  try { renderPerfInner(); }
  catch (e) { console.error(e); $('#perf-stats').innerHTML = `<p class="note err">績效分析計算失敗：${esc(e.message)}（請截圖給網站管理員）</p>`; }
}
function renderPerfInner() {
  const S = perfStats(), f = rate();
  const PK = { 最大回撤: 'mdd', 夏普值: 'sharpe', 年化波動: 'vol', 勝率: 'winrate', 獲利因子: 'pf', '平均獲利 / 虧損': 'rr', 持倉比例: 'size' };
  const card = (label, val, cls = '', sub = '') => `<div class="stat"><span>${label}${PK[label] ? ' ' + ib(PK[label], label) : ''}</span><b class="${cls}">${val}</b>${sub ? `<small class="muted">${sub}</small>` : ''}</div>`;
  const pctv = v => (v == null ? '—' : pct(v * 100));
  const few = '資料不足（需 7 天以上）';
  $('#perf-stats').innerHTML = [
    card('總報酬率', pctv(S.total), cl(S.total), `${money(S.T.equity - P().initial, f)} · 開戶 ${Math.floor(S.elapsed)} 天`),
    card('年化報酬', S.annual == null ? '—' : pctv(S.annual), cl(S.annual), S.annual == null ? '開戶滿 30 天後計算' : ''),
    card('最大回撤', S.maxDD ? pct(-S.maxDD * 100) : '0.00%', S.maxDD > 0.2 ? 'down' : '', '從最高點最多跌了多少'),
    card('夏普值', S.sharpe == null ? '—' : S.sharpe.toFixed(2), S.sharpe == null ? '' : S.sharpe >= 1 ? 'up' : S.sharpe < 0 ? 'down' : '', S.sharpe == null ? few : '> 1 算不錯，> 2 很優秀'),
    card('年化波動', S.vol == null ? '—' : pct(S.vol * 100).replace('+', ''), '', S.vol == null ? few : `${S.nDays} 天資料`),
    card('勝率', S.winRate == null ? '—' : (S.winRate * 100).toFixed(1) + '%', '', `${S.wins} 勝 ${S.losses} 敗（共平倉 ${S.closed} 次）`),
    card('獲利因子', S.pf == null ? '—' : S.pf === Infinity ? '∞' : S.pf.toFixed(2), S.pf == null ? '' : S.pf >= 1 ? 'up' : 'down', '總獲利 ÷ 總虧損，> 1 代表賺錢'),
    card('平均獲利 / 虧損', `<span class="up">${money(S.avgW, f)}</span> / <span class="down">${money(S.avgL, f)}</span>`, '', S.avgW && S.avgL ? `賺賠比 ${(S.avgW / -S.avgL).toFixed(2)}` : ''),
    card('最佳一筆', S.best && S.best.realized > 0 ? money(S.best.realized, f) : '—', 'up', S.best && S.best.realized > 0 ? `${S.best.sym} · ${new Date(S.best.t).toLocaleDateString('zh-TW')}` : ''),
    card('最差一筆', S.worst && S.worst.realized < 0 ? money(S.worst.realized, f) : '—', 'down', S.worst && S.worst.realized < 0 ? `${S.worst.sym} · ${new Date(S.worst.t).toLocaleDateString('zh-TW')}` : ''),
    card('總手續費', money(S.fees, f), '', `共 ${S.nTrades} 筆成交`),
    card('持倉比例', (S.exposure * 100).toFixed(1) + '%', '', '持倉價值 ÷ 總資產'),
  ].join('');
  // 大盤比較
  const rows = [['你的帳戶', S.total, 'mine']];
  const btc = benchReturn('BTC'), spy = benchReturn('SPY');
  rows.push(['比特幣 BTC', btc, 'btc']);
  rows.push(['S&P 500（SPY）', spy, 'spy']);
  const maxAbs = Math.max(0.01, ...rows.map(r => Math.abs(r[1] ?? 0)));
  $('#perf-bench').innerHTML = rows.map(([name, v, k]) => {
    const w = v == null ? 0 : Math.abs(v) / maxAbs * 50;
    const why = k === 'spy' && !hasUS() ? '美股資料服務無法使用' : bench.loading && v == null ? '載入中…' : v == null ? (bench.err[k.toUpperCase()] ? '無法取得資料' : '載入中…') : '';
    return `<div class="bench-row ${k}"><span class="bn">${name}</span>
      <span class="bar"><i class="${v >= 0 ? 'pos' : 'neg'}" style="${v >= 0 ? 'left:50%' : `left:${50 - w}%`};width:${w}%"></i></span>
      <b class="${cl(v)}">${v == null ? `<span class="muted">${why}</span>` : pct(v * 100)}</b>
      ${k !== 'mine' && v != null ? `<span class="muted ex">你${S.total - v >= 0 ? '多賺' : '少賺'} ${pct(Math.abs(S.total - v) * 100).replace('+', '')}</span>` : '<span class="ex"></span>'}</div>`;
  }).join('');
  // 各商品
  $('#perf-table tbody').innerHTML = S.per.length ? S.per.map(r => `<tr>
      <td><b>${r.sym}</b>${isTW(r.sym) ? ` <span class="tw-name">${esc(twName(r.sym))}</span>` : ''}</td>
      <td class="${cl(r.real)}">${money(r.real, f)}</td><td class="${cl(r.unreal)}">${money(r.unreal, f)}</td>
      <td class="${cl(r.total)}"><b>${money(r.total, f)}</b></td><td>${r.n}</td><td>${r.n ? (r.w / r.n * 100).toFixed(0) + '%' : '—'}</td></tr>`).join('')
    : '<tr><td colspan="6" class="muted center">還沒有交易紀錄</td></tr>';
  $('#perf-note').textContent = `報酬率以初始資金 ${money(P().initial, f)} 計算；已實現損益含手續費。最大回撤、夏普值、波動率依每天記錄的總資產計算（網頁有開的日子才會記錄）；大盤比較是假設開戶當天把全部資金買進該基準並持有至今。`;
}

/* ---------- 下單 ---------- */
let ordSide = 'buy', ordMode = 'spot';
function ordSym() { const v = $('#ord-sym').value.trim().toUpperCase(); return state.watch.find(s => s === v) || null; }
// 合約模式下，反方向的單是「平倉」
function marginLabel(side, sym = ordSym()) {
  const pos = sym && P().margin[sym], dir = sideDir(side);
  return pos && pos.dir !== dir ? `平${dirText(pos.dir)}` : side === 'buy' ? '做多' : '做空';
}
function setSide(side) {
  ordSide = side;
  document.querySelectorAll('#ord-side button').forEach(b => {
    b.classList.toggle('on', b.dataset.side === side);
    b.textContent = ordMode === 'margin' ? (b.dataset.side === 'buy' ? '做多' : '做空') : sideText(b.dataset.side);
  });
  $('#ord-submit').textContent = ordMode === 'margin' ? marginLabel(side) : sideText(side);
  $('#ord-submit').className = side === 'buy' ? 'primary' : 'danger';
  updateEstimate();
}
function setMode(mode) {
  ordMode = mode;
  document.querySelectorAll('#ord-mode button').forEach(b => b.classList.toggle('on', b.dataset.mode === mode));
  $('#ord-lev').hidden = mode !== 'margin';
  syncLev(); setSide(ordSide);
}
// 槓桿選項依商品而定：加密貨幣 1–100 倍、美股 1–2 倍
function syncLev() {
  const sel = $('#ord-lev'), sym = ordSym(), opts = sym ? LEV_OPTS(sym) : [1, 2, 3, 5, 10, 20, 50, 100];
  const cur = +sel.value || 10, key = opts.join();
  if (sel.dataset.key !== key) {
    sel.dataset.key = key;
    sel.innerHTML = opts.map(v => `<option value="${v}">${v}x</option>`).join('');
    sel.value = opts.includes(cur) ? cur : opts.filter(v => v <= cur).at(-1) || opts[0];
  }
}
const ordLev = () => +$('#ord-lev').value || 1;
function syncOrdType() {
  const type = $('#ord-type').value;
  $('#ord-price').hidden = type === 'market';
  $('#ord-price').placeholder = type === 'limit' ? '限價' : '觸發價';
  updateEstimate();
}
function updateEstimate() { syncSl(); estimate(); if (typeof renderRisk === 'function') renderRisk(); }
// 「成交後停損」只在開倉 / 加倉時顯示（現貨買進、合約同方向）
function syncSl() {
  const sym = ordSym(), el = $('#ord-sl-wrap');
  const pos = sym && P().margin[sym];
  const opening = ordMode === 'margin' ? !(pos && pos.dir !== sideDir(ordSide)) : ordSide === 'buy';
  el.hidden = !opening || (sym && isTW(sym) && ordMode === 'margin');
  $('#ord-sl').placeholder = ordMode === 'margin' && ordSide === 'sell' ? '成交後自動掛（高於進場價）' : '成交後自動掛（選填）';
}
function estimate() {
  const el = $('#ord-est'), sym = ordSym(), qty = parseFloat($('#ord-qty').value);
  if (ordMode === 'margin') { syncLev(); $('#ord-submit').textContent = marginLabel(ordSide, sym); }
  if (!sym) { el.textContent = ordMode === 'margin' ? '合約模式：選方向與槓桿後下單。加密貨幣最高 100 倍、美股最高 2 倍；價格碰到強平價會強制平倉' : '輸入代號，或在圖表上方按「模擬買進 / 模擬賣出」'; return; }
  const t = state.tickers[sym], type = $('#ord-type').value;
  const px = type === 'market' ? t?.price : parseFloat($('#ord-price').value) / fx(sym);
  if (ordMode === 'margin') { el.textContent = marginEstimate(sym, t, px, qty); return; }
  const hold = P().positions[sym]?.qty || 0;
  let txt = `現價 ${fmt(t?.price, sym)} ${pairLabel(sym)} · 持有 ${+hold.toFixed(6)}`;
  if (qty > 0 && px > 0) {
    const n = qty * px * usdFx(sym), fee = n * feeRate(sym, ordSide);
    txt += ` · 預估金額 ${money(n, rate())}、手續費 ${money(fee, rate())}`;
  }
  if (isStock(sym) && !tradable(sym)) txt += ' · 美股非正規交易時段，市價單無法成交';
  el.textContent = txt;
}
function marginEstimate(sym, t, px, qty) {
  if (isTW(sym)) return '台股暫不支援合約 / 信用交易模擬，請切回現貨';
  const pos = P().margin[sym], dir = sideDir(ordSide), lev = ordLev();
  let txt = `現價 ${fmt(t?.price, sym)} ${pairLabel(sym)}`;
  if (pos) txt += ` · 目前${dirText(pos.dir)}單 ${+pos.qty.toFixed(6)}（${pos.lev}x，強平價 ${fmt(liqPrice(sym, pos), sym)}）`;
  if (qty > 0 && px > 0) {
    const n = qty * px * usdFx(sym), fee = n * mFeeRate(sym);
    if (pos && pos.dir !== dir) txt += ` · 平倉後預估損益 ${money(Math.max(-pos.margin, mPnl(sym, pos, px)) * Math.min(1, qty / pos.qty) - fee, rate())}`;
    else {
      const sim = pos ? { dir, qty: pos.qty + qty, entry: (pos.entry * pos.qty + px * qty) / (pos.qty + qty), margin: pos.margin + n / lev }
        : { dir, qty, entry: px, margin: n / lev };
      txt += ` · 倉位價值 ${money(n, rate())}、保證金 ${money(n / lev, rate())}、手續費 ${money(fee, rate())} · 預估強平價 ${fmt(liqPrice(sym, sim), sym) || '—'}`;
    }
  }
  if (isStock(sym) && !tradable(sym)) txt += ' · 美股非正規交易時段，市價單無法成交';
  return txt;
}
['#ord-qty', '#ord-price', '#ord-sym', '#ord-sl'].forEach(id => $(id).addEventListener('input', updateEstimate));
$('#ord-lev').addEventListener('change', updateEstimate);
$('#ord-mode').addEventListener('click', e => { const b = e.target.closest('button[data-mode]'); if (b) setMode(b.dataset.mode); });
$('#ord-type').addEventListener('change', syncOrdType);
$('#ord-side').addEventListener('click', e => { const b = e.target.closest('button[data-side]'); if (b) setSide(b.dataset.side); });
$('#ord-pct').addEventListener('click', e => {
  const b = e.target.closest('button[data-pct]'); if (!b) return;
  const sym = ordSym(); if (!sym) { updateEstimate(); return; }
  const k = +b.dataset.pct / 100, type = $('#ord-type').value;
  const px = type === 'market' ? state.tickers[sym]?.price : parseFloat($('#ord-price').value) / fx(sym);
  let q;
  const mpos = P().margin[sym];
  if (ordMode === 'margin') {
    if (mpos && mpos.dir !== sideDir(ordSide)) q = mpos.qty * k;
    else { if (!(px > 0)) return; q = (P().cash * k) / (px * usdFx(sym) * (1 / ordLev() + mFeeRate(sym))); }
  } else if (ordSide === 'sell') q = (P().positions[sym]?.qty || 0) * k;
  else { if (!(px > 0)) return; q = (P().cash * k) / (px * usdFx(sym) * (1 + feeRate(sym, 'buy'))); }
  $('#ord-qty').value = roundQty(sym, q) || '';
  updateEstimate();
});
// 從圖表或持倉快速帶入商品
function quickOrder(sym, side, mode = 'spot') {
  $('#ord-sym').value = sym; setMode(mode); setSide(side);
  $('#ord-type').value = 'market'; syncOrdType();
  if (mode === 'spot' && side === 'sell') $('#ord-qty').value = P().positions[sym]?.qty || '';
  if (mode === 'margin') { const m = P().margin[sym]; $('#ord-qty').value = ''; if (m) { $('#ord-lev').value = LEV_OPTS(sym).includes(m.lev) ? m.lev : $('#ord-lev').value; } }
  $('#portfolio-panel').scrollIntoView({ behavior: 'smooth', block: 'start' });
  updateEstimate(); setTimeout(() => $('#ord-qty').focus({ preventScroll: true }), 400);
}
$('#pos-table').addEventListener('click', e => { const b = e.target.closest('[data-quick]'); if (b) quickOrder(b.dataset.sym, b.dataset.quick); });
$('#mpos-table').addEventListener('click', e => {
  const q = e.target.closest('[data-mquick]'), c = e.target.closest('[data-mclose]');
  if (q) { const pos = P().margin[q.dataset.mquick]; if (pos) quickOrder(q.dataset.mquick, pos.dir === 'long' ? 'buy' : 'sell', 'margin'); }
  if (c) {
    const sym = c.dataset.mclose, pos = P().margin[sym]; if (!pos) return;
    if (!confirm(`以市價平掉 ${sym} ${dirText(pos.dir)}單 ${+pos.qty.toFixed(6)}？`)) return;
    const msg = $('#ord-msg');
    try { msg.className = 'note ok'; msg.textContent = '✓ ' + placeOrder({ sym, side: pos.dir === 'long' ? 'sell' : 'buy', type: 'market', qty: pos.qty, mode: 'margin', lev: pos.lev }); renderHoldings(); }
    catch (err) { msg.className = 'note err'; msg.textContent = err.message; }
  }
});
$('#detail-buy').addEventListener('click', () => state.selected && quickOrder(state.selected, 'buy'));
$('#detail-sell').addEventListener('click', () => state.selected && quickOrder(state.selected, 'sell'));
$('#order-form').addEventListener('submit', async e => {
  e.preventDefault();
  const msg = $('#ord-msg'); msg.className = 'note'; msg.textContent = '';
  let sym = ordSym();
  if (!sym) sym = await addSymbol($('#ord-sym').value);
  if (!sym) return;
  $('#ord-sym').value = sym;
  try {
    const type = $('#ord-type').value;
    const slv = parseFloat($('#ord-sl').value), sl = !$('#ord-sl-wrap').hidden && slv > 0 ? slv / fx(sym) : null;
    const res = placeOrder({ sym, side: ordSide, type, qty: parseFloat($('#ord-qty').value), price: parseFloat($('#ord-price').value) / fx(sym), mode: ordMode, lev: ordLev(), sl });
    msg.className = 'note ok'; msg.textContent = '✓ ' + res;
    $('#ord-qty').value = ''; $('#ord-sl').value = '';
    renderHoldings();
  } catch (err) { msg.className = 'note err'; msg.textContent = err.message; }
});

/* ---------- 帳戶設定 ---------- */
$('#paper-settings').addEventListener('click', () => {
  const p = P(), f = p.fees;
  $('#ps-initial').value = Math.round(p.initial); $('#ps-crypto').value = f.crypto; $('#ps-us').value = f.us;
  $('#ps-twbuy').value = f.twBuy; $('#ps-twsell').value = f.twSell; $('#ps-fut').value = f.fut ?? PAPER_FEES.fut;
  $('#paper-modal').hidden = false;
});
$('#paper-close').addEventListener('click', () => ($('#paper-modal').hidden = true));
$('#paper-modal').addEventListener('click', e => { if (e.target.id === 'paper-modal') e.target.hidden = true; });
$('#paper-form').addEventListener('submit', e => {
  e.preventDefault();
  const num = id => Math.max(0, parseFloat($(id).value) || 0);
  P().fees = { crypto: num('#ps-crypto'), us: num('#ps-us'), twBuy: num('#ps-twbuy'), twSell: num('#ps-twsell'), fut: num('#ps-fut') };
  savePaper(); $('#paper-modal').hidden = true; renderHoldings();
});
$('#paper-reset').addEventListener('click', () => {
  const init = Math.max(100, parseFloat($('#ps-initial').value) || 100000);
  if (!confirm(`確定要重設模擬帳戶嗎？\n所有持倉、掛單、成交紀錄與資產走勢都會清除，並以 ${init.toLocaleString()} 美元重新開始。`)) return;
  const fees = P().fees; state.paper = newPaper(init); state.paper.fees = fees;
  savePaper(); hv.key = null; $('#paper-modal').hidden = true; renderHoldings();
});

/* ---------- 資產走勢（每天記錄一筆總資產） ---------- */
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
let histSavedAt = 0;
function recordEquity(eq) { // 美元
  const p = P(), d = today(), had = p.hist[d] != null;
  p.hist[d] = +eq.toFixed(2);
  if (!had || Date.now() - histSavedAt > 10 * 60_000) { histSavedAt = Date.now(); savePaper(); }
}
const hv = { chart: null };
function renderHistory() {
  const p = P(), days = Object.keys(p.hist).sort();
  $('#history-note').textContent = days.length < 2
    ? '每天會記錄一筆總資產，累積兩天以上就會顯示走勢。登入後換裝置也看得到。'
    : `共 ${days.length} 天的紀錄（${days[0]} 起）。紫線為總資產、灰線為初始資金；橘線 / 藍線是同樣的錢開戶當天全買 BTC / S&P 500 的價值；台幣金額以目前匯率換算。`;
  $('#history-chart').hidden = days.length < 2;
  if (!LWC || days.length < 2) return;
  if (!hv.chart) {
    hv.chart = LWC.createChart($('#history-chart'), {
      autoSize: true,
      layout: { background: { type: 'solid', color: 'transparent' }, textColor: '#8b949e', fontSize: 11, attributionLogo: false },
      grid: { vertLines: { visible: false }, horzLines: { color: 'rgba(42,49,60,.5)' } },
      rightPriceScale: { borderColor: '#2a313c' }, timeScale: { borderColor: '#2a313c' },
      localization: { locale: 'zh-TW', priceFormatter: v => money(v) },
    });
    hv.val = hv.chart.addAreaSeries({ lineColor: '#a078ff', topColor: 'rgba(160,120,255,.35)', bottomColor: 'rgba(160,120,255,0)', lineWidth: 2, priceLineVisible: false });
    hv.base = hv.chart.addLineSeries({ color: '#8b949e', lineWidth: 1, lineStyle: LWC.LineStyle.Dashed, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
    hv.btc = hv.chart.addLineSeries({ color: '#f7931a', lineWidth: 1, priceLineVisible: false, lastValueVisible: false, title: 'BTC' });
    hv.spy = hv.chart.addLineSeries({ color: '#4aa3ff', lineWidth: 1, priceLineVisible: false, lastValueVisible: false, title: 'S&P 500' });
  }
  const f = rate(), key = `${days.length}|${days[0]}|${p.hist[days.at(-1)]}|${p.initial}|${state.cur}|${bench.t}`;
  if (hv.key === key) return; hv.key = key;
  hv.val.setData(days.map(d => ({ time: d, value: p.hist[d] * f })));
  hv.base.setData(days.map(d => ({ time: d, value: p.initial * f })));
  for (const [s, name] of [[hv.btc, 'BTC'], [hv.spy, 'SPY']]) {
    s.setData(days.map(d => ({ time: d, v: benchValue(name, d) })).filter(x => x.v != null).map(x => ({ time: x.time, value: x.v * f })));
  }
  hv.chart.timeScale().fitContent();
}

/* ================= 註冊 / 登入與雲端同步 =================
   登入功能由 auth.js（Firebase）提供；這裡負責把資料合併、套用與上傳 */
const cloud = { user: null, applying: false, timer: null };
function cloudPayload() {
  return { watch: state.watch, paper: state.paper, alerts: state.alerts, src: state.src, cur: state.cur,
    tdKey: state.tdKey, fhKey: state.fhKey, manualRate: state.manualRate, drawings: state.drawings };
}
function cloudDirty() {
  if (!cloud.user || cloud.applying) return;
  clearTimeout(cloud.timer);
  setSync('saving');
  cloud.timer = setTimeout(async () => {
    try { await window.cloudApi.save(cloudPayload()); setSync('ok'); } catch (e) { setSync('error', e.message); }
  }, 1500);
}
function setSync(st, msg) {
  const el = $('#sync-status');
  el.textContent = { ok: '☁ 已同步', saving: '☁ 同步中…', error: '⚠ 同步失敗', off: '' }[st] || '';
  el.title = msg || '';
  el.className = 'sync ' + st;
}
// 把雲端資料套用到畫面上；merge = true 時與這台裝置原本的資料合併（第一次登入時）
async function applyCloud(d, merge) {
  const L = cloudPayload();
  const next = merge ? {
    watch: [...new Set([...(d.watch || []), ...L.watch])],
    paper: d.paper || L.paper, // 模擬帳戶無法合併，以帳號裡的為準（帳號裡還沒有時用這台裝置的）
    alerts: [...(d.alerts || []), ...L.alerts.filter(a => !(d.alerts || []).some(x => x.id === a.id))],
    src: { ...L.src, ...(d.src || {}) },
    drawings: { ...(L.drawings || {}), ...(d.drawings || {}) },
    cur: d.cur || L.cur, tdKey: d.tdKey || L.tdKey, fhKey: d.fhKey || L.fhKey, manualRate: d.manualRate ?? L.manualRate,
  } : { ...L, ...d };
  cloud.applying = true;
  for (const k of SYNC_KEYS) { state[k] = next[k] ?? state[k]; store.set(k, state[k]); }
  cloud.applying = false;
  ensurePaper();
  for (const s of [...paperSyms(), ...state.alerts.map(a => a.sym)]) if (!state.watch.includes(s)) state.watch.push(s);
  if (state.manualRate) state.twd = state.manualRate;
  if (!state.watch.includes(state.selected)) state.selected = state.watch[0] || null;
  hv.key = null;
  applyCurrency();
  try { await tickers24h(state.watch); } catch { /* 個別商品失敗不影響 */ }
  rerenderAll(); connectWS(); refreshAllSignals();
  if (merge || JSON.stringify(L.watch) !== JSON.stringify(state.watch)) loadDetail();
}
window.cloudHooks = {
  // 登入成功：這台裝置第一次登入這個帳號時，合併雲端與本機資料；之後以雲端資料為準
  async onSignIn(user, data) {
    cloud.user = user; renderAuth();
    const first = localStorage.getItem('cloudUid') !== user.uid;
    await applyCloud(data || {}, first || !data);
    localStorage.setItem('cloudUid', user.uid);
    watchLine();
    try { await window.cloudApi.save(cloudPayload()); setSync('ok'); } catch (e) { setSync('error', e.message); }
  },
  // 其他裝置改了資料
  onRemote(data) { if (cloud.user) applyCloud(data, false); },
  onSignOut() {
    const was = cloud.user; cloud.user = null; renderAuth(); setSync('off');
    if (was) { // 登出後清除這台裝置上的個人資料，避免共用電腦外洩
      SYNC_KEYS.forEach(k => localStorage.removeItem(k));
      localStorage.removeItem('cloudUid');
      Object.keys(localStorage).filter(k => /^(td|tw):/.test(k)).forEach(k => localStorage.removeItem(k));
      localStorage.removeItem('holdings'); localStorage.removeItem('history');
      location.reload();
    }
  },
  onError(msg) { setSync('error', msg); },
};
function renderAuth() {
  const b = $('#auth-btn');
  if (cloud.user) { b.textContent = '👤 ' + (cloud.user.displayName || cloud.user.email || '已登入'); b.classList.add('in'); }
  else { b.textContent = '登入 / 註冊'; b.classList.remove('in'); }
}

/* ---------- LINE 通知綁定 ---------- */
const line = { link: null, unsub: null, timer: null, code: null };
function watchLine() {
  if (line.unsub) line.unsub();
  line.unsub = window.cloudApi?.watchLink ? window.cloudApi.watchLink(l => {
    const was = line.link; line.link = l;
    if (l && !was && line.code) { line.code = null; notify('✅ LINE 綁定成功', '之後價格通知與模擬交易成交會同時傳到 LINE'); }
    renderLine();
  }) : null;
  renderLine();
}
function renderLine() {
  const st = $('#line-status'), bind = $('#line-bind'), un = $('#line-unbind'), box = $('#line-code-box');
  if (!cloud.user) {
    st.textContent = '登入後可綁定 LINE，網頁沒開也能收到通知'; st.className = 'muted';
    bind.hidden = false; un.hidden = true; box.hidden = true; return;
  }
  if (line.link) {
    const d = line.link.linkedAt ? new Date(line.link.linkedAt) : null;
    st.innerHTML = `<span class="up">● 已綁定</span> <span class="muted">${d ? `${d.getMonth() + 1}/${d.getDate()} 綁定，` : ''}觸發時約 1 分鐘內傳到 LINE</span>`;
    st.className = '';
    bind.hidden = true; un.hidden = false; box.hidden = true; return;
  }
  st.textContent = '尚未綁定：綁定後網頁沒開也能收到價格通知與掛單成交'; st.className = 'muted';
  bind.hidden = false; un.hidden = true;
  box.hidden = !line.code;
  if (line.code) {
    const left = Math.max(0, Math.round((line.code.exp - Date.now()) / 1000));
    $('#line-code').textContent = line.code.code;
    $('#line-exp').textContent = left ? `綁定碼 ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} 後失效。傳送後這裡會自動顯示「已綁定」。` : '綁定碼已過期，請再按一次「綁定 LINE」';
    const id = (window.LINE_BOT_ID || '').trim();
    const a = $('#line-add');
    if (id) { a.href = `https://line.me/R/ti/p/${encodeURIComponent(id.startsWith('@') ? id : '@' + id)}`; a.hidden = false; $('#line-id').textContent = `（ID：${id}）`; }
    else { a.removeAttribute('href'); $('#line-id').textContent = '（請向網站管理員索取官方帳號 ID）'; }
  }
}
$('#line-bind').addEventListener('click', async () => {
  if (!cloud.user) { openAuth(); return; }
  const b = $('#line-bind'); b.disabled = true;
  try {
    line.code = await window.cloudApi.createLinkCode();
    clearInterval(line.timer);
    line.timer = setInterval(() => { renderLine(); if (!line.code || Date.now() > line.code.exp) clearInterval(line.timer); }, 1000);
    renderLine();
  } catch (e) { alert('產生綁定碼失敗：' + (e.message || e)); }
  finally { b.disabled = false; }
});
$('#line-unbind').addEventListener('click', async () => {
  if (!confirm('確定要解除 LINE 綁定？之後不會再收到 LINE 通知。')) return;
  try { await window.cloudApi.unlink(); } catch (e) { alert('解除失敗：' + (e.message || e)); }
});
$('#line-copy').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText(line.code?.code || ''); $('#line-copy').textContent = '已複製'; setTimeout(() => ($('#line-copy').textContent = '複製'), 1500); }
  catch { /* 不支援剪貼簿時使用者可以手動輸入 */ }
});
renderLine();

/* ---------- 登入視窗 ---------- */
const authMsgs = {
  'auth/invalid-email': 'Email 格式不正確', 'auth/missing-password': '請輸入密碼',
  'auth/email-already-in-use': '這個 Email 已經註冊過，請直接登入', 'auth/weak-password': '密碼至少需要 6 個字元',
  'auth/invalid-credential': 'Email 或密碼錯誤', 'auth/wrong-password': 'Email 或密碼錯誤', 'auth/user-not-found': '找不到這個帳號，請先註冊',
  'auth/too-many-requests': '嘗試次數太多，請稍後再試', 'auth/network-request-failed': '網路連線失敗，請稍後再試',
  'auth/popup-blocked': '瀏覽器擋住了登入視窗，請允許彈出視窗後再試', 'auth/popup-closed-by-user': '登入視窗已關閉',
  'auth/operation-not-allowed': '網站尚未啟用這種登入方式（請到 Firebase 主控台啟用）',
  'auth/unauthorized-domain': '這個網址尚未加入 Firebase 的授權網域',
};
const authErr = e => authMsgs[e?.code] || e?.message || '發生錯誤，請稍後再試';
let authMode = 'in';
function openAuth() {
  const m = $('#auth-modal'); m.hidden = false;
  const ready = !!window.cloudApi?.ready;
  $('#auth-form').hidden = !ready || !!cloud.user;
  $('#auth-user').hidden = !cloud.user;
  $('#auth-off').hidden = ready || !!cloud.user;
  if (cloud.user) $('#auth-who').textContent = cloud.user.email || cloud.user.displayName || '';
  $('#auth-err').textContent = '';
  setAuthMode(authMode);
}
function setAuthMode(mode) {
  authMode = mode;
  document.querySelectorAll('#auth-tabs button').forEach(b => b.classList.toggle('on', b.dataset.mode === mode));
  $('#auth-submit').textContent = mode === 'in' ? '登入' : '註冊';
  $('#auth-pw').autocomplete = mode === 'in' ? 'current-password' : 'new-password';
  $('#auth-forgot').hidden = mode !== 'in';
}
$('#auth-btn').addEventListener('click', openAuth);
$('#auth-close').addEventListener('click', () => ($('#auth-modal').hidden = true));
$('#auth-modal').addEventListener('click', e => { if (e.target.id === 'auth-modal') e.target.hidden = true; });
$('#auth-tabs').addEventListener('click', e => { const b = e.target.closest('button[data-mode]'); if (b) setAuthMode(b.dataset.mode); });
async function authRun(fn, okMsg) {
  const err = $('#auth-err'); err.textContent = ''; err.className = 'auth-err';
  document.querySelectorAll('#auth-modal button').forEach(b => (b.disabled = true));
  try {
    await fn();
    if (okMsg) { err.textContent = okMsg; err.className = 'auth-err ok'; } else $('#auth-modal').hidden = true;
  } catch (e) { err.textContent = authErr(e); }
  finally { document.querySelectorAll('#auth-modal button').forEach(b => (b.disabled = false)); }
}
$('#auth-form').addEventListener('submit', e => {
  e.preventDefault();
  const email = $('#auth-email').value.trim(), pw = $('#auth-pw').value;
  authRun(() => (authMode === 'in' ? window.cloudApi.signIn(email, pw) : window.cloudApi.signUp(email, pw)));
});
$('#auth-google').addEventListener('click', () => authRun(() => window.cloudApi.google()));
$('#auth-forgot').addEventListener('click', () => {
  const email = $('#auth-email').value.trim();
  if (!email) { $('#auth-err').textContent = '請先輸入 Email，再按「忘記密碼」'; return; }
  authRun(() => window.cloudApi.reset(email), '已寄出重設密碼的信，請到信箱查看');
});
$('#auth-logout').addEventListener('click', () => authRun(() => window.cloudApi.signOut()));

/* ================= 即時串流（WebSocket） ================= */
function connectWS() {
  connectFH();
  if (state.ws) { state.ws.onclose = null; state.ws.close(); }
  const streams = state.watch.filter(s => srcType(s) === 'binance').map(s => `${s.toLowerCase()}${QUOTE.toLowerCase()}@miniTicker`);
  if (state.selected && srcType(state.selected) === 'binance') streams.push(`${state.selected.toLowerCase()}${QUOTE.toLowerCase()}@kline_${state.tf}`);
  if (!streams.length) return;
  const ws = new WebSocket(WS_BASES[state.wsIdx % WS_BASES.length] + streams.join('/'));
  state.ws = ws;
  ws.onopen = () => { state.wsRetry = 0; setConn(true); };
  ws.onmessage = ev => {
    const { data } = JSON.parse(ev.data);
    if (data.e === '24hrMiniTicker') {
      const sym = data.s.slice(0, -QUOTE.length), prev = state.tickers[sym]?.price;
      state.tickers[sym] = { price: +data.c, change: ((+data.c - +data.o) / +data.o) * 100 };
      updateWatchRow(sym, prev);
      onPrice(sym);
      scheduleAlertsRender();
      if (sym === state.selected) renderDetailPrice();
      if (inPaper(sym)) scheduleHoldings();
    } else if (data.e === 'kline' && data.s === state.selected + QUOTE && data.k.i === state.tf) {
      const k = data.k, bar = { t: k.t, o: +k.o, h: +k.h, l: +k.l, c: +k.c, v: +k.v };
      const c = state.candles;
      if (c.length && c.at(-1).t === bar.t) c[c.length - 1] = bar;
      else if (c.length && bar.t > c.at(-1).t) c.push(bar);
      queueDraw();
    }
  };
  ws.onclose = () => {
    setConn(false);
    state.wsIdx++; // 換另一個端點重試
    const delay = Math.min(30000, 1000 * 2 ** state.wsRetry++);
    setTimeout(() => { if (state.ws === ws) connectWS(); }, delay);
  };
}
function setConn(on) {
  const el = $('#conn'); el.className = 'conn ' + (on ? 'on' : 'off');
  el.textContent = on ? '● 即時連線中' : '● 重新連線中…';
}
let holdTimer = null;
function scheduleHoldings() { if (!holdTimer) holdTimer = setTimeout(() => { holdTimer = null; renderHoldings(); }, 1000); }

/* ================= 長期訊號（自選清單） ================= */
async function refreshLongSignal(sym) {
  try {
    const d = await klines(sym, '1d', 400);
    state.longSignal[sym] = analyze(d, { fast: 50, slow: 200, horizon: 'long' });
    const td = document.querySelector(`#watch-table tr[data-sym="${sym}"] td:nth-child(4)`);
    if (td) td.innerHTML = badge(state.longSignal[sym]);
    renderHoldings();
  } catch { /* 忽略單一幣種錯誤 */ }
}
async function refreshAllSignals() {
  for (const s of state.watch) await refreshLongSignal(s);
}

/* ================= 台幣計價 ================= */
async function loadRate() {
  if (state.manualRate) { state.twd = state.manualRate; renderRateInfo(); return; }
  try {
    const j = await (await fetch('https://open.er-api.com/v6/latest/USD')).json();
    if (j.rates && j.rates.TWD > 0) {
      state.twd = j.rates.TWD; state.rateTime = Date.now();
      store.set('twdRate', state.twd); store.set('twdRateTime', state.rateTime);
      if (state.cur === 'TWD') rerenderAll();
    }
  } catch { /* 沿用上次的匯率 */ }
  renderRateInfo();
}
function renderRateInfo() {
  queueConv();
  const t = state.rateTime ? new Date(state.rateTime) : null;
  $('#rate-info').textContent = `1 USD ≈ ${state.twd.toFixed(2)} TWD` +
    (state.manualRate ? '（手動）' : t ? `（${t.getMonth() + 1}/${t.getDate()} ${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}）` : '（預設值）');
}
$('#rate-info').addEventListener('click', () => {
  const v = prompt('手動設定 1 美元兌台幣匯率（留空 = 自動抓取最新匯率）', state.manualRate ?? '');
  if (v === null) return;
  const n = parseFloat(v);
  state.manualRate = n > 0 ? n : null; store.set('manualRate', state.manualRate);
  if (state.manualRate) state.twd = n;
  loadRate(); rerenderAll();
});
$('#cur-toggle').addEventListener('click', e => {
  const b = e.target.closest('button[data-cur]'); if (!b) return;
  state.cur = b.dataset.cur; store.set('cur', state.cur); applyCurrency();
});
function applyCurrency() {
  document.querySelectorAll('#cur-toggle button').forEach(x => x.classList.toggle('on', x.dataset.cur === state.cur));
  document.querySelectorAll('.cur').forEach(x => (x.textContent = curLabel()));
  updateAlertPlaceholder();
  rerenderAll();
}
function rerenderAll() {
  hv.key = null;
  renderWatch(); renderHoldings(); renderAlerts(); renderRateInfo();
  if (state.selected) $('#detail-title').textContent = `${state.selected} / ${pairLabel(state.selected)}`;
  if (state.candles.length) { renderDetailPrice(); drawChart(); }
  if (state.hourly && state.daily) renderAnalysis();
}

/* ================= 換算台幣 ================= */
// 把任一自選商品（或美元）換算成台幣，也可以反過來算台幣能換多少
var CONV_USD = '$USD'; // var：renderWatch 可能在這段執行前就被呼叫
function renderConvOpts() {
  const sel = $('#conv-sym'); if (!sel || !CONV_USD) return; // 這段程式還沒執行到時先跳過
  const syms = state.watch.filter(s => !isTW(s)); // 台股本來就是台幣計價
  if (state.conv.sym !== CONV_USD && !syms.includes(state.conv.sym)) state.conv.sym = CONV_USD;
  const html = `<option value="${CONV_USD}">美元 USD / USDT</option>` + syms.map(s => `<option value="${esc(s)}">${esc(s)}</option>`).join('');
  if (sel.dataset.h !== html) { sel.innerHTML = html; sel.dataset.h = html; }
  sel.value = state.conv.sym;
  queueConv();
}
var convQueued = false;
function queueConv() { if (convQueued) return; convQueued = true; requestAnimationFrame(() => { convQueued = false; renderConv(); }); }
const twdFmt = v => (v == null || !isFinite(v) ? '—' : v.toLocaleString('en-US', { maximumFractionDigits: Math.abs(v) >= 100 ? 0 : 2 }));
const unitFmt = v => (v == null || !isFinite(v) ? '—' : v.toLocaleString('en-US', { maximumFractionDigits: v >= 1000 ? 2 : v >= 1 ? 4 : 8 }));
function renderConv() {
  const out = $('#conv-out'); if (!out) return;
  const { sym, rev } = state.conv, usd = sym === CONV_USD;
  const px = usd ? 1 : state.tickers[sym]?.price;           // 1 單位 = 多少美元
  const amt = parseFloat($('#conv-amt').value), twd = state.twd;
  $('#conv-from-tw').hidden = !rev; $('#conv-to-tw').hidden = rev;
  $('#conv-rate').textContent = `1 USD ≈ ${twd.toFixed(2)} TWD`;
  const name = usd ? 'USD' : sym;
  if (!(amt >= 0)) { out.innerHTML = '<span class="muted">請輸入數量</span>'; return; }
  if (!(px > 0)) { out.innerHTML = '<span class="muted">等待價格…</span>'; return; }
  const unitTwd = px * twd;
  if (!rev) {
    out.innerHTML = `<b>NT$ ${twdFmt(amt * unitTwd)}</b>` +
      `<small class="muted">${usd ? '' : `≈ US$ ${fmtNum(amt * px)}，`}1 ${esc(name)} ≈ NT$ ${twdFmt(unitTwd)}</small>`;
  } else {
    out.innerHTML = `<b>${unitFmt(amt / unitTwd)} ${esc(name)}</b>` +
      `<small class="muted">NT$ ${twdFmt(amt)}${usd ? '' : ` ≈ US$ ${fmtNum(amt / twd)}`}，1 ${esc(name)} ≈ NT$ ${twdFmt(unitTwd)}</small>`;
  }
}
const saveConv = () => store.set('conv', state.conv);
$('#conv-sym').addEventListener('change', e => { state.conv.sym = e.target.value; saveConv(); renderConv(); });
if (state.conv.amt != null) $('#conv-amt').value = state.conv.amt;
$('#conv-amt').addEventListener('input', () => { state.conv.amt = $('#conv-amt').value; saveConv(); renderConv(); });
$('#conv-swap').addEventListener('click', () => {
  // 反轉方向時把目前結果帶進輸入框，方便來回對照
  const { sym } = state.conv, px = sym === CONV_USD ? 1 : state.tickers[sym]?.price, amt = parseFloat($('#conv-amt').value);
  if (px > 0 && amt >= 0) { const v = state.conv.rev ? amt / (px * state.twd) : amt * px * state.twd; $('#conv-amt').value = state.conv.amt = +v.toPrecision(8); }
  state.conv.rev = !state.conv.rev; saveConv(); renderConv();
});

/* ================= 價格通知 ================= */
function updateAlertPlaceholder() {
  $('#alert-val').placeholder = $('#alert-dir').value === 'change' ? '漲跌幅 %' : `價格 (${curLabel()})`;
}
$('#alert-dir').addEventListener('change', updateAlertPlaceholder);

function alertText(a) {
  if (a.dir === 'change') return `24h 漲跌幅超過 ±${a.val}%`;
  return `價格${a.dir === 'above' ? '漲到 ≥' : '跌到 ≤'} ${fmt(a.val, a.sym)} ${pairLabel(a.sym)}`;
}
function alertHit(a, t) {
  if (!t) return false;
  if (a.dir === 'above') return t.price >= a.val;
  if (a.dir === 'below') return t.price <= a.val;
  return Math.abs(t.change) >= a.val;
}
function checkAlerts(sym) {
  const t = state.tickers[sym]; let fired = false;
  for (const a of state.alerts) {
    if (a.sym !== sym || !a.active || !alertHit(a, t)) continue;
    a.active = false; a.firedAt = Date.now(); a.firedPrice = t.price; fired = true;
    notify(`🔔 ${sym} 價格通知`, `${alertText(a)} 已觸發，現價 ${fmt(t.price, sym)} ${pairLabel(sym)}（${isEquity(sym) ? '當日' : '24h'} ${pct(t.change)}）`);
  }
  if (fired) { store.set('alerts', state.alerts); renderAlerts(); }
}

let audioCtx = null;
function beep() {
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    [0, 0.25].forEach(d => {
      const o = audioCtx.createOscillator(), g = audioCtx.createGain();
      o.frequency.value = 880; o.connect(g); g.connect(audioCtx.destination);
      g.gain.setValueAtTime(0.15, audioCtx.currentTime + d);
      g.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + d + 0.2);
      o.start(audioCtx.currentTime + d); o.stop(audioCtx.currentTime + d + 0.2);
    });
  } catch { /* 瀏覽器不支援音效 */ }
}
function notify(title, body) {
  beep();
  const el = document.createElement('div');
  el.className = 'toast'; el.innerHTML = `<b>${esc(title)}</b>${esc(body)}`;
  el.addEventListener('click', () => el.remove());
  $('#toasts').appendChild(el);
  setTimeout(() => el.remove(), 15000);
  if ('Notification' in window && Notification.permission === 'granted') {
    try { new Notification(title, { body }); } catch { /* 部分手機瀏覽器只支援 Service Worker 通知 */ }
  }
  if (document.hidden) document.title = '🔔 ' + document.title.replace(/^🔔 /, '');
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) document.title = document.title.replace(/^🔔 /, ''); });

function renderAlerts() {
  const tb = $('#alert-table tbody');
  tb.innerHTML = state.alerts.length ? state.alerts.map(a => {
    const t = state.tickers[a.sym] || {};
    const f = a.firedAt ? new Date(a.firedAt) : null;
    const status = a.active ? '<span class="st-on">● 監控中</span>'
      : `<span class="st-done">✓ 已觸發</span> <span class="muted">${f.getMonth() + 1}/${f.getDate()} ${String(f.getHours()).padStart(2, '0')}:${String(f.getMinutes()).padStart(2, '0')} @ ${fmt(a.firedPrice, a.sym)}</span>`;
    return `<tr><td><b>${a.sym}</b></td><td>${alertText(a)}</td>
      <td>${fmt(t.price, a.sym)} <span class="${cl(t.change)}">${pct(t.change)}</span></td>
      <td>${status}</td>
      <td>${a.active ? '' : `<button class="link" data-re="${a.id}">重新啟用</button>`}<button class="x" data-adel="${a.id}" title="刪除">✕</button></td></tr>`;
  }).join('') : '<tr><td colspan="5" class="muted" style="text-align:center">尚未設定通知，例如：BTC 價格跌到 ≤ 某個價位時提醒我</td></tr>';
}
let alertsTimer = null;
function scheduleAlertsRender() { if (!alertsTimer && state.alerts.length) alertsTimer = setTimeout(() => { alertsTimer = null; renderAlerts(); }, 1000); }

$('#alert-form').addEventListener('submit', async e => {
  e.preventDefault();
  const dir = $('#alert-dir').value, raw = parseFloat($('#alert-val').value);
  if (!(raw > 0)) { alert('請輸入大於 0 的數值'); return; }
  if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission();
  beep(); // 在使用者點擊時先啟用音效，之後才能自動播放
  const sym = await addSymbol($('#alert-sym').value); if (!sym) return;
  const a = { id: Date.now().toString(36), sym, dir, val: dir === 'change' ? raw : raw / fx(sym), active: true };
  if (alertHit(a, state.tickers[sym])) {
    alert(`目前 ${sym} 已經符合「${alertText(a)}」，請設定一個尚未達到的條件。`);
    return;
  }
  state.alerts.push(a); store.set('alerts', state.alerts);
  $('#alert-val').value = '';
  renderAlerts();
});
$('#alert-table').addEventListener('click', e => {
  const re = e.target.closest('[data-re]'), del = e.target.closest('[data-adel]');
  if (re) {
    const a = state.alerts.find(x => x.id === re.dataset.re);
    if (alertHit(a, state.tickers[a.sym])) { alert('目前仍符合條件，重新啟用會立刻再觸發；請先刪除後設定新的價位。'); return; }
    a.active = true; delete a.firedAt; delete a.firedPrice;
  }
  if (del) state.alerts = state.alerts.filter(x => x.id !== del.dataset.adel);
  if (re || del) { store.set('alerts', state.alerts); renderAlerts(); }
});

/* ================= 啟動 ================= */
// 自動更新：GitHub Pages 會讓瀏覽器暫存網頁約 10 分鐘，發現有新版時自動重新載入一次
async function checkVersion() {
  try {
    const j = await (await fetch(`version.json?t=${Date.now()}`, { cache: 'no-store' })).json();
    if (j.v && j.v !== APP_VERSION && sessionStorage.getItem('reloadedFor') !== j.v) {
      sessionStorage.setItem('reloadedFor', j.v); location.reload();
    }
  } catch { /* 離線或本機測試時略過 */ }
}
(async function init() {
  checkVersion(); setInterval(checkVersion, 10 * 60_000);
  // 持倉中的幣種也一併放進自選清單
  ensurePaper();
  for (const s of [...paperSyms(), ...state.alerts.map(a => a.sym)]) if (!state.watch.includes(s)) state.watch.push(s);
  applyCurrency();
  loadRate();
  await loadBinanceSymbols();
  fhStatus();
  try { await tickers24h(state.watch); } catch (e) { setConn(false); }
  renderWatch(); renderHoldings();
  loadDetail();
  connectWS();
  refreshAllSignals();
  if (Object.keys(P().hist).length >= 2) loadBench();                      // 資產走勢圖上的大盤比較線
  setInterval(() => { if (paperTab === 'perf' || Object.keys(P().hist).length >= 2) loadBench(); }, 60 * 60_000);
  setInterval(refreshAnalysis, 60_000);                                   // 每分鐘重算建議與預測
  setInterval(refreshAllSignals, 10 * 60_000);                             // 每 10 分鐘更新清單訊號
  setInterval(loadRate, 30 * 60_000);                                      // 每 30 分鐘更新匯率
  // CoinGecko 幣種每分鐘、美股開盤時每 5 分鐘更新價格，並把最新價併入目前的 K 線
  const pollSlow = async (syms, fetcher) => {
    if (!syms.length) return;
    const prev = Object.fromEntries(syms.map(s => [s, state.tickers[s]?.price]));
    try { await fetcher(syms); } catch { return; }
    syms.forEach(s => updateWatchRow(s, prev[s]));
    renderHoldings(); renderAlerts();
    const sel = state.selected, t = state.tickers[sel], c = state.candles;
    if (syms.includes(sel) && t && c.length) {
      const b = bucketOf(Date.now(), effTf()), last = c.at(-1);
      if (last.t === b || isEquity(sel)) { last.c = t.price; last.h = Math.max(last.h, t.price); last.l = Math.min(last.l, t.price); }
      else if (b > last.t) c.push({ t: b, o: last.c, h: Math.max(last.c, t.price), l: Math.min(last.c, t.price), c: t.price, v: 0 });
      renderDetailPrice(); queueDraw();
    }
  };
  setInterval(() => pollSlow(state.watch.filter(isGecko), geckoTickers), 60_000);
  // 美股：有 Finnhub 金鑰時以 WebSocket 即時更新，斷線時每 30 秒補抓；只有 Twelve Data 時開盤中每 5 分鐘更新
  // 美股：交易時段（含盤前盤後）約每 15 秒更新，其他時間每 5 分鐘
  const usActive = () => usMarketOpen() || (state.usStatus && Date.now() - state.usStatus.t < 15 * 60_000 && state.usStatus.isOpen);
  setInterval(() => { if (hasUS() && usActive()) pollSlow(state.watch.filter(isStock), fhQuotes); }, 15_000);
  setInterval(() => { if (hasUS()) { fhStatus(); if (!usActive()) pollSlow(state.watch.filter(isStock), fhQuotes); } }, 5 * 60_000);
  setInterval(() => pollSlow(state.watch.filter(isTW), twTickers), 30 * 60_000); // 台股日線收盤後更新
  // 即時串流斷線時改用輪詢，確保通知仍會觸發
  setInterval(async () => {
    if (state.ws && state.ws.readyState === WebSocket.OPEN) return;
    try { await binanceTickers(state.watch.filter(s => srcType(s) === 'binance')); state.watch.forEach(s => updateWatchRow(s)); renderDetailPrice(); renderHoldings(); renderAlerts(); } catch { /* 下次再試 */ }
  }, 15_000);
})();
