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
const SYNC_KEYS = ['watch', 'holdings', 'alerts', 'src', 'cur', 'tdKey', 'manualRate', 'history'];
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
  set(k, v) { localStorage.setItem(k, JSON.stringify(v)); if (SYNC_KEYS.includes(k)) cloudDirty(); },
};

const state = {
  watch: store.get('watch', DEFAULT_WATCH),
  holdings: store.get('holdings', {}), // { BTC: { qty, cost } }
  selected: null,
  tf: '1h',
  tickers: {},      // sym -> { price, change }
  longSignal: {},   // sym -> analysis result
  candles: [],      // 目前圖表的 K 線
  cur: store.get('cur', 'TWD'),          // 顯示幣別：USDT 或 TWD
  twd: store.get('twdRate', 32),          // 1 USD 兌台幣
  rateTime: store.get('twdRateTime', 0),
  manualRate: store.get('manualRate', null),
  alerts: store.get('alerts', []),        // { id, sym, dir: above|below|change, val, active, firedAt, firedPrice }
  history: store.get('history', {}),      // 每日總資產（美元）：{ '2026-12-14': { v: 市值, c: 成本 } }
  src: store.get('src', {}),              // sym -> { type: 'gecko', id } 或 { type: 'stock' }（沒有就是 Binance）
  tdKey: store.get('tdKey', ''),          // Twelve Data API 金鑰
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
const TF_MS = { '1h': 3600e3, '4h': 14400e3, '1d': 86400e3, '1w': 7 * 86400e3 };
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
    // CoinGecko：90 天內為每小時資料；days=max 為全部歷史的每日資料
    const days = interval === '1h' || interval === '4h' ? 90 : 'max';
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
  checkAlerts(sym);
}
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
async function td(path, cost = 1) {
  if (!state.tdKey) throw new Error('尚未設定美股金鑰，請按右上角「美股金鑰」');
  if (cost) await tdBudget(cost);
  const r = await fetch(`${TD}${path}&apikey=${encodeURIComponent(state.tdKey)}`);
  const j = await r.json();
  if (j.status === 'error') {
    if (j.code === 401) throw new Error('Twelve Data 金鑰無效，請按右上角「美股金鑰」重新設定');
    if (j.code === 429) throw new Error('美股資料今日或本分鐘的免費額度已用完，請稍後再試');
    throw new Error(j.message || `Twelve Data 錯誤 ${j.code}`);
  }
  return j;
}
const tdTime = dt => Date.parse(dt.length <= 10 ? dt + 'T00:00:00Z' : dt.replace(' ', 'T') + 'Z');
// K 線快取在瀏覽器裡，避免重新整理就耗掉額度
async function tdSeries(sym, interval, size, ttl) {
  const key = `td:${sym}:${interval}`, hit = store.get(key, null);
  if (hit && Date.now() - hit.t < ttl) return hit.c;
  const j = await td(`/time_series?symbol=${encodeURIComponent(sym)}&interval=${interval}&outputsize=${size}&timezone=UTC&order=ASC`);
  const c = (j.values || []).map(v => [tdTime(v.datetime), +v.open, +v.high, +v.low, +v.close, +v.volume || 0]).sort((a, b) => a[0] - b[0]);
  cacheSet(key, { t: Date.now(), c });
  return c;
}
async function stockCandles(sym, interval, limit) {
  const daily = interval === '1d' || interval === '1w';
  // 一次請求只算 1 點額度，所以直接抓長一點的歷史：日線約 10 年、小時線約 1 年
  const raw = daily ? await tdSeries(sym, '1day', 2500, 60 * 60_000) : await tdSeries(sym, '1h', 2000, 15 * 60_000);
  let out = raw.map(fromRow);
  if (interval === '4h' || interval === '1w') out = aggregate(out, interval);
  // 把最新報價併入最後一根 K 線
  const t = state.tickers[sym], last = out.at(-1);
  if (t && last) { last.c = t.price; last.h = Math.max(last.h, t.price); last.l = Math.min(last.l, t.price); }
  return out.slice(-limit);
}
async function stockTickers(syms) {
  if (!syms.length) return;
  for (let i = 0; i < syms.length; i += TD_PER_MIN) { // 一次報價每檔算 1 點額度
    const part = syms.slice(i, i + TD_PER_MIN);
    let j = await td(`/quote?symbol=${encodeURIComponent(part.join(','))}`, part.length);
    if (j.symbol) j = { [j.symbol]: j };
    for (const s of part) {
      const d = j[s];
      if (d && d.close != null && d.status !== 'error') setTicker(s, +d.close, +d.percent_change || 0);
    }
  }
}
async function stockSearch(q) {
  const k = state.tdKey ? `&apikey=${encodeURIComponent(state.tdKey)}` : '';
  const r = await fetch(`${TD}/symbol_search?symbol=${encodeURIComponent(q)}&outputsize=30${k}`);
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
function askKey(reason) {
  const msg = (reason ? reason + '\n\n' : '') +
    '美股資料使用 Twelve Data，需要一組免費的 API 金鑰：\n1. 到 twelvedata.com 免費註冊\n2. 在 Dashboard → API Keys 複製金鑰\n3. 貼到下方（只存在你的瀏覽器）';
  const v = prompt(msg, state.tdKey);
  if (v === null) return false;
  state.tdKey = v.trim(); store.set('tdKey', state.tdKey);
  return !!state.tdKey;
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
  const mu = linreg(logs) * 0.5;
  const sigma = stdev(rets.slice(-60));
  return { p: c.at(-1), mu, sigma };
}
function project({ p, mu, sigma }, h) {
  const m = mu * h, s = sigma * Math.sqrt(h);
  return {
    p, mid: p * Math.exp(m),
    lo1: p * Math.exp(m - s), hi1: p * Math.exp(m + s),
    lo2: p * Math.exp(m - 2 * s), hi2: p * Math.exp(m + 2 * s),
    pUp: normCdf(m / (s || 1e-12)),
  };
}

/* ================= 訊號分析 ================= */
function analyze(candles, { fast, slow, horizon }) {
  const c = candles.map(k => k.c), price = c.at(-1);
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
  max += 1.5;
  if (r < 30) { score += 1.5; reasons.push(`RSI ${r.toFixed(0)}：超賣區，可能出現反彈`); }
  else if (r > 70) { score -= 1.5; reasons.push(`RSI ${r.toFixed(0)}：超買區，留意回檔風險`); }
  else reasons.push(`RSI ${r.toFixed(0)}：中性區間`);
  max += 1;
  if (price < lo) { score += 1; reasons.push('跌破布林通道下軌，短期偏離過大'); }
  else if (price > up) { score -= 1; reasons.push('突破布林通道上軌，短期過熱'); }
  add(0.5, slope > 0, `近 30 根 K 棒迴歸斜率向上`, `近 30 根 K 棒迴歸斜率向下`);

  const s = Math.max(-1, Math.min(1, score / max));
  let verdict, cls;
  if (s > 0.45) [verdict, cls] = ['強烈偏多', 'buy'];
  else if (s > 0.15) [verdict, cls] = ['偏多', 'buy'];
  else if (s < -0.45) [verdict, cls] = ['強烈偏空', 'sell'];
  else if (s < -0.15) [verdict, cls] = ['偏空', 'sell'];
  else [verdict, cls] = ['中性觀望', 'hold'];

  let action;
  if (horizon === 'short') {
    const stop = price - 2 * a, target = price + 3 * a;
    if (cls === 'buy') action = `短線可考慮小量分批進場；參考停損 ${fmt(stop)}（約 2×ATR），參考目標 ${fmt(target)}。`;
    else if (cls === 'sell') action = `短線偏弱，持有者可考慮減碼或把停損上移；不建議追空新手操作。參考壓力 ${fmt(price + 2 * a)}。`;
    else action = `方向不明，建議等待突破 ${fmt(price + 2 * a)} 或跌破 ${fmt(price - 2 * a)} 再行動。`;
  } else {
    if (cls === 'buy') action = '長期趨勢向上，適合定期定額或拉回分批布局，並控制單一幣種比重。';
    else if (cls === 'sell') action = '長期趨勢轉弱，建議暫停加碼、檢視持倉比重；若要布局請拉長分批時間。';
    else action = '長期處於盤整，可維持原本定期定額計畫，不宜重壓。';
  }
  return { score: s, verdict, cls, reasons, action, rsi: r, atr: a };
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
    if (!state.holdings[s] && !state.alerts.some(a => a.sym === s)) { delete state.src[s]; store.set('src', state.src); }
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
  if (src?.type === 'stock' && !state.tdKey && !askKey(`${sym} 是美股。`)) return null;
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

// 台股只有日線，選 1 小時 / 4 小時時改顯示日線
const effTf = () => (isTW(state.selected) && (state.tf === '1h' || state.tf === '4h') ? '1d' : state.tf);
function syncTfButtons() {
  const tw = isTW(state.selected);
  document.querySelectorAll('#tf button[data-tf]').forEach(x => {
    x.classList.toggle('on', x.dataset.tf === effTf());
    x.disabled = tw && (x.dataset.tf === '1h' || x.dataset.tf === '4h');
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
    $('#short-card').innerHTML = `<p class="down">讀取資料失敗：${esc(e.message)}。請稍後再試。</p>`;
  }
}
// 每分鐘重算建議與預測（不重畫整張圖，保留使用者目前看的範圍）
async function refreshAnalysis() {
  const sym = state.selected; if (!sym || !state.candles.length) return;
  try { await analysisData(sym); } catch { return; }
  if (sym !== state.selected) return;
  renderAnalysis(); drawForecast();
}

function renderDetailPrice() {
  const t = state.tickers[state.selected];
  const p = t?.price ?? state.candles.at(-1)?.c;
  $('#detail-price').textContent = fmt(p);
  const ch = $('#detail-change');
  ch.className = cl(t?.change); ch.textContent = t ? `${isEquity(state.selected) ? '當日' : '24h'} ${pct(t.change)}` : '';
  $('#detail-src').textContent = isTW(state.selected) ? `${twName(state.selected)} · 資料來源：FinMind（日線，每個交易日收盤後更新）`
    : isGecko(state.selected) ? '資料來源：CoinGecko（約每分鐘更新）'
    : isStock(state.selected) ? `資料來源：Twelve Data（${usMarketOpen() ? '開盤中，約每 5 分鐘更新' : '已收盤，顯示最近收盤價'}）` : '資料來源：Binance（即時）';
}

function adviceCard(title, a) {
  const pos = ((a.score + 1) / 2) * 100;
  return `<h3>${title}</h3>
    <div class="verdict ${a.cls === 'buy' ? 'up' : a.cls === 'sell' ? 'down' : 'muted'}">${a.verdict}</div>
    <div class="meter"><b style="left:${pos}%"></b></div>
    <p style="margin:0 0 8px">${a.action}</p>
    <ul>${a.reasons.map(r => `<li>${r}</li>`).join('')}</ul>`;
}

function renderAnalysis() {
  const sym = state.selected;
  const tw = isTW(sym);
  // 台股沒有小時線，短期改用日線的 5 日 / 20 日均線
  const short = analyze(tw ? state.daily : state.hourly, tw ? { fast: 5, slow: 20, horizon: 'short' } : { fast: 20, slow: 50, horizon: 'short' });
  const long = analyze(state.daily, { fast: 50, slow: 200, horizon: 'long' });
  state.longSignal[sym] = long;
  $('#short-card').innerHTML = adviceCard(tw ? '短期建議（日線 5/20 日均線，數天～數週）' : '短期建議（1 小時線，數小時～數天）', short);
  $('#long-card').innerHTML = adviceCard('長期建議（日線，數週～數月）', long);
  const wr = document.querySelector(`#watch-table tr[data-sym="${sym}"] td:nth-child(4)`);
  if (wr) wr.innerHTML = badge(long);

  const hm = model(state.hourly), dm = model(state.daily);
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
  $('#forecast-card').innerHTML = `<h3>未來價格統計預測</h3>
    <div class="tbl"><table class="fc-table">
      <thead><tr><th>時間</th><th>預估中位數</th><th>68% 機率區間</th><th>95% 機率區間</th><th>上漲機率</th></tr></thead>
      <tbody>${rows.map(([n, f]) => `<tr><td>${n}</td>
        <td class="${cl(f.mid - f.p)}">${fmt(f.mid)} <span class="muted">(${pct((f.mid / f.p - 1) * 100)})</span></td>
        <td>${fmt(f.lo1)} ～ ${fmt(f.hi1)}</td>
        <td>${fmt(f.lo2)} ～ ${fmt(f.hi2)}</td>
        <td>${(f.pUp * 100).toFixed(0)}%</td></tr>`).join('')}</tbody>
    </table></div>
    <p class="note">模型：以近 90 根 K 棒的對數價格趨勢（打五折）加上近期波動率推算，日波動率約 ${(dm.sigma * 100).toFixed(2)}%。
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
    ma20: line('#f0b90b', LWC.LineStyle.Solid), ma50: line('#4aa3ff', LWC.LineStyle.Solid),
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
  cv.ma20.setData(maData(all, 20, f)); cv.ma50.setData(maData(all, 50, f));
  drawForecast();
  if (reset) cv.chart.timeScale().setVisibleLogicalRange({ from: all.length - 120, to: all.length + FORECAST_BARS / 2 });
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
      for (const [s, n] of [[cv.ma20, 20], [cv.ma50, 50]]) if (all.length >= n) s.update({ time: T(k.t), value: all.slice(-n).reduce((a, x) => a + x.c, 0) / n * f });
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

/* ================= 持倉 ================= */
function renderHoldings() {
  const rows = Object.entries(state.holdings).map(([sym, h]) => {
    const price = state.tickers[sym]?.price;
    const val = price != null ? price * h.qty : null;
    const costV = h.cost * h.qty;
    return { sym, ...h, price, val, pl: val != null ? val - costV : null, plPct: val != null && costV ? (val / costV - 1) * 100 : null };
  });
  // 合計一律換算成目前顯示的幣別再加總
  const total = rows.reduce((s, r) => s + (r.val || 0) * fx(r.sym), 0);
  const totalCost = rows.reduce((s, r) => s + r.cost * r.qty * fx(r.sym), 0);
  $('#hold-table tbody').innerHTML = rows.length ? rows.map(r => `<tr>
      <td><b>${r.sym}</b>${isTW(r.sym) ? ` <span class="tw-name">${esc(twName(r.sym))}</span>` : ''} ${badge(state.longSignal[r.sym])}</td>
      <td>${r.qty}</td><td>${fmt(r.cost, r.sym)}</td><td>${fmt(r.price, r.sym)}</td><td>${money(r.val, fx(r.sym))}</td>
      <td class="${cl(r.pl)}">${money(r.pl, fx(r.sym))} <span class="muted">(${pct(r.plPct)})</span></td>
      <td>${total ? ((r.val * fx(r.sym) / total) * 100).toFixed(1) + '%' : '—'}</td>
      <td><button class="x" data-hdel="${r.sym}" title="刪除">✕</button></td></tr>`).join('')
    : '<tr><td colspan="8" class="muted" style="text-align:center">尚未新增持倉，請在上方輸入代號、數量與平均成本</td></tr>';
  const pl = total - totalCost;
  if (rows.length && rows.every(r => r.price != null)) recordHistory(total / rate(), totalCost / rate());
  renderHistory();
  $('#tot-val').textContent = rows.length ? money(total) : '—';
  $('#tot-pl').innerHTML = rows.length ? `<span class="${cl(pl)}">${money(pl)} (${pct(totalCost ? (total / totalCost - 1) * 100 : 0)})</span>` : '—';
}
$('#hold-form').addEventListener('submit', async e => {
  e.preventDefault();
  const qty = parseFloat($('#hold-qty').value), cost = parseFloat($('#hold-cost').value);
  if (!(qty > 0) || !(cost >= 0)) { alert('請輸入正確的數量與成本'); return; }
  const sym = await addSymbol($('#hold-sym').value); if (!sym) return;
  state.holdings[sym] = { qty, cost: cost / fx(sym) }; store.set('holdings', state.holdings);
  e.target.reset(); renderHoldings();
});
$('#hold-table').addEventListener('click', e => {
  const b = e.target.closest('[data-hdel]'); if (!b) return;
  delete state.holdings[b.dataset.hdel]; store.set('holdings', state.holdings); renderHoldings();
});

/* ---------- 總資產走勢（每天記錄一筆） ---------- */
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
let histSavedAt = 0;
function recordHistory(v, c) { // v、c 以美元記錄
  const d = today(), had = !!state.history[d];
  state.history[d] = { v: +v.toFixed(2), c: +c.toFixed(2) };
  if (!had || Date.now() - histSavedAt > 10 * 60_000) { histSavedAt = Date.now(); store.set('history', state.history); }
}
const hv = { chart: null };
function renderHistory() {
  const days = Object.keys(state.history).sort(), box = $('#history-box');
  if (!days.length) { box.hidden = true; return; }
  box.hidden = false;
  $('#history-note').textContent = days.length < 2
    ? '已開始記錄總資產，每天記錄一筆，之後就能看到走勢。登入後換裝置也看得到。'
    : `共 ${days.length} 天的紀錄（${days[0]} 起）。紫線為市值、灰線為投入成本；台幣金額以目前匯率換算。`;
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
    hv.cost = hv.chart.addLineSeries({ color: '#8b949e', lineWidth: 1, lineStyle: LWC.LineStyle.Dashed, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
  }
  const f = rate(), key = `${days.length}|${days[0]}|${JSON.stringify(state.history[days.at(-1)])}|${state.cur}`;
  if (hv.key === key) return; hv.key = key;
  hv.val.setData(days.map(d => ({ time: d, value: state.history[d].v * f })));
  hv.cost.setData(days.map(d => ({ time: d, value: state.history[d].c * f })));
  hv.chart.timeScale().fitContent();
}

/* ================= 註冊 / 登入與雲端同步 =================
   登入功能由 auth.js（Firebase）提供；這裡負責把資料合併、套用與上傳 */
const cloud = { user: null, applying: false, timer: null };
function cloudPayload() {
  return { watch: state.watch, holdings: state.holdings, alerts: state.alerts, src: state.src, cur: state.cur,
    tdKey: state.tdKey, manualRate: state.manualRate, history: state.history };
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
    holdings: { ...L.holdings, ...(d.holdings || {}) },
    alerts: [...(d.alerts || []), ...L.alerts.filter(a => !(d.alerts || []).some(x => x.id === a.id))],
    src: { ...L.src, ...(d.src || {}) },
    cur: d.cur || L.cur, tdKey: d.tdKey || L.tdKey, manualRate: d.manualRate ?? L.manualRate,
    history: { ...L.history, ...(d.history || {}) },
  } : { ...L, ...d };
  cloud.applying = true;
  for (const k of SYNC_KEYS) { state[k] = next[k] ?? state[k]; store.set(k, state[k]); }
  cloud.applying = false;
  for (const s of [...Object.keys(state.holdings), ...state.alerts.map(a => a.sym)]) if (!state.watch.includes(s)) state.watch.push(s);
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
      checkAlerts(sym);
      scheduleAlertsRender();
      if (sym === state.selected) renderDetailPrice();
      if (state.holdings[sym]) scheduleHoldings();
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
$('#key-btn').addEventListener('click', () => {
  if (askKey()) { tickers24h(state.watch.filter(isStock)).then(() => rerenderAll(), e => alert(e.message)); refreshAllSignals(); if (isStock(state.selected)) loadDetail(); }
});
$('#cur-toggle').addEventListener('click', e => {
  const b = e.target.closest('button[data-cur]'); if (!b) return;
  state.cur = b.dataset.cur; store.set('cur', state.cur); applyCurrency();
});
function applyCurrency() {
  document.querySelectorAll('#cur-toggle button').forEach(x => x.classList.toggle('on', x.dataset.cur === state.cur));
  document.querySelectorAll('.cur').forEach(x => (x.textContent = curLabel()));
  $('#hold-cost').placeholder = `平均成本 (${curLabel()})`;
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
(async function init() {
  // 持倉中的幣種也一併放進自選清單
  for (const s of [...Object.keys(state.holdings), ...state.alerts.map(a => a.sym)]) if (!state.watch.includes(s)) state.watch.push(s);
  applyCurrency();
  loadRate();
  await loadBinanceSymbols();
  try { await tickers24h(state.watch); } catch (e) { setConn(false); }
  renderWatch(); renderHoldings();
  loadDetail();
  connectWS();
  refreshAllSignals();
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
  setInterval(() => { if (usMarketOpen() && state.tdKey) pollSlow(state.watch.filter(isStock), stockTickers); }, 5 * 60_000);
  setInterval(() => pollSlow(state.watch.filter(isTW), twTickers), 30 * 60_000); // 台股日線收盤後更新
  // 即時串流斷線時改用輪詢，確保通知仍會觸發
  setInterval(async () => {
    if (state.ws && state.ws.readyState === WebSocket.OPEN) return;
    try { await binanceTickers(state.watch.filter(s => srcType(s) === 'binance')); state.watch.forEach(s => updateWatchRow(s)); renderDetailPrice(); renderHoldings(); renderAlerts(); } catch { /* 下次再試 */ }
  }, 15_000);
})();
