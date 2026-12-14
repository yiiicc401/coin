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
const DEFAULT_WATCH = ['BTC', 'ETH', 'SOL', 'BNB', 'XRP', 'DOGE'];
const VISIBLE_BARS = 120;
const FORECAST_BARS = 30;

const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
  set(k, v) { localStorage.setItem(k, JSON.stringify(v)); },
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
  src: store.get('src', {}),              // sym -> CoinGecko id（沒有就是 Binance）
  binanceSet: null,                       // Binance 上所有 xxx/USDT 交易對
  restBase: null,
  ws: null, wsIdx: 0, wsRetry: 0,
};
state.selected = state.watch[0] || 'BTC';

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

const isGecko = sym => !!state.src[sym];
const TF_MS = { '1h': 3600e3, '4h': 14400e3, '1d': 86400e3 };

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
  if (isGecko(sym)) {
    const days = { '1h': 14, '4h': 90, '1d': 365 }[interval]; // 90 天內為每小時資料，超過為每日資料
    const j = await gecko(`/coins/${encodeURIComponent(state.src[sym])}/market_chart?vs_currency=usd&days=${days}`, 5 * 60_000);
    return toCandles(j.prices || [], TF_MS[interval], limit);
  }
  const raw = await api(`/api/v3/klines?symbol=${sym}${QUOTE}&interval=${interval}&limit=${limit}`);
  return raw.map(k => ({ t: k[0], o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[5] }));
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
  const ids = [...new Set(syms.map(s => state.src[s]))].join(',');
  const j = await gecko(`/simple/price?ids=${encodeURIComponent(ids)}&vs_currencies=usd&include_24hr_change=true`, 30_000);
  for (const s of syms) { const d = j[state.src[s]]; if (d && d.usd != null) setTicker(s, d.usd, d.usd_24h_change ?? 0); }
}
async function tickers24h(syms) {
  const g = syms.filter(isGecko), b = syms.filter(s => !isGecko(s));
  const res = await Promise.allSettled([binanceTickers(b), geckoTickers(g)]);
  if (res.every(r => r.status === 'rejected')) throw res[0].reason;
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
const curLabel = () => (state.cur === 'TWD' ? 'TWD' : 'USDT');
function fmt(p) { // 輸入一律是 USDT，依目前幣別換算後顯示
  if (p == null || !isFinite(p)) return '—';
  p *= rate();
  const d = p >= 1000 ? 2 : p >= 1 ? 4 : p >= 0.01 ? 5 : 8;
  return p.toLocaleString('en-US', { minimumFractionDigits: Math.min(d, 2), maximumFractionDigits: d });
}
const money = v => (v == null || !isFinite(v) ? '—' : (v * rate()).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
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
      <td><b>${sym}</b>${isGecko(sym) ? ' <span class="tag" title="資料來自 CoinGecko，約每分鐘更新">CG</span>' : ''}</td>
      <td class="px">${fmt(t.price)}</td>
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
  px.textContent = fmt(t.price);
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

// 加入幣種：先找 Binance（即時），沒有再找 CoinGecko。pick = 從建議清單選到的項目。回傳代號，失敗回傳 null
async function addSymbol(input, pick) {
  const raw = input.trim();
  if (!raw && !pick) return null;
  let sym = pick ? pick.sym : (ALIAS[raw] || raw).toUpperCase().replace(/[\s/_-]*USDT$/, '');
  let id = pick ? pick.id : null;
  if (state.watch.includes(sym)) {
    if (id && state.src[sym] !== id && (state.src[sym] || state.binanceSet?.has(sym))) { alert(`自選清單裡已經有代號 ${sym}，同代號的幣種只能加入一個。`); return null; }
    return sym;
  }
  try {
    if (!id) {
      if (!state.binanceSet) await loadBinanceSymbols();
      if (!state.binanceSet?.has(sym)) {
        // Binance 沒有 → 用 CoinGecko 找代號或名稱完全相同的幣（依市值排名取第一個）
        const res = await geckoSearch(raw);
        const hit = res.find(c => c.sym === sym) || res.find(c => c.name.toLowerCase() === raw.toLowerCase());
        if (!hit) { alert(`找不到「${raw}」。請輸入幣種代號或英文名稱，並從下拉建議中選擇。`); return null; }
        sym = hit.sym;
        // 例如輸入 bitcoin → BTC：若它就是 Binance 上的那個幣，改用 Binance 即時資料
        id = state.binanceSet?.has(sym) && res.find(c => c.sym === sym) === hit ? null : hit.id;
        if (state.watch.includes(sym)) return sym;
      }
    }
    if (id) state.src[sym] = id; else delete state.src[sym];
    await tickers24h([sym]);
    if (!state.tickers[sym]) throw new Error('no price');
  } catch (e) {
    delete state.src[sym];
    alert(`無法取得「${raw || sym}」的價格：${e.message === 'no price' ? '此幣種目前沒有報價' : e.message}`);
    return null;
  }
  store.set('src', state.src);
  state.watch.push(sym); store.set('watch', state.watch);
  renderWatch(); connectWS(); refreshLongSignal(sym);
  return sym;
}
$('#add-form').addEventListener('submit', async e => {
  e.preventDefault(); hideSuggest();
  const sym = await addSymbol($('#add-input').value);
  if (sym) { $('#add-input').value = ''; selectSym(sym); }
});
function selectSym(sym) {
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
  const Q = (ALIAS[q] || q).toUpperCase();
  const bn = [...(state.binanceSet || [])].filter(s => s.startsWith(Q)).sort((a, b) => a.length - b.length || a.localeCompare(b)).slice(0, 6);
  const item = (sym, id, name, src) => `<div class="sg" data-sym="${esc(sym)}" data-id="${esc(id || '')}"><b>${esc(sym)}</b> <span class="muted">${esc(name)}</span><span class="tag">${src}</span></div>`;
  const binItems = bn.map(sym => ({ sym, name: '' }));
  const render = cg => {
    const html = binItems.map(c => item(c.sym, '', c.name, 'Binance 即時')).join('') +
      cg.map(c => item(c.sym, c.id, c.name + (c.rank ? ` #${c.rank}` : ''), 'CoinGecko')).join('');
    box.innerHTML = html || '<div class="sg muted">找不到符合的幣種</div>';
    box.hidden = false;
  };
  render([]);
  if (q.length < 2 || ALIAS[q]) return;
  try {
    // CoinGecko 結果中，同代號市值最高的那個若在 Binance 有交易對，就當成 Binance 即時項目顯示
    const seen = new Set(), cg = [];
    for (const c of await geckoSearch(q)) {
      if (state.binanceSet?.has(c.sym) && !seen.has(c.sym)) {
        seen.add(c.sym);
        const b = binItems.find(x => x.sym === c.sym);
        if (b) b.name = c.name; else binItems.push({ sym: c.sym, name: c.name });
      } else cg.push(c);
    }
    if (seq === suggestSeq) render(cg.slice(0, 8));
  } catch (e) { if (seq === suggestSeq && !bn.length) box.innerHTML = `<div class="sg muted">${esc(e.message)}</div>`; }
}
$('#suggest').addEventListener('click', async e => {
  const el = e.target.closest('.sg[data-sym]'); if (!el) return;
  hideSuggest();
  const pick = { sym: el.dataset.sym, id: el.dataset.id || null };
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

let detailToken = 0;
async function loadDetail() {
  const sym = state.selected, token = ++detailToken;
  $('#detail-title').textContent = sym ? `${sym} / ${curLabel()}` : '—';
  if (!sym) return;
  try {
    const [chartC, hourly, daily] = await Promise.all([
      klines(sym, state.tf, 300),
      state.tf === '1h' ? null : klines(sym, '1h', 300),
      state.tf === '1d' ? null : klines(sym, '1d', 400),
    ]);
    if (token !== detailToken) return;
    state.candles = chartC;
    state.hourly = hourly || chartC;
    state.daily = daily || chartC;
    renderAnalysis(); drawChart(); renderDetailPrice();
  } catch (e) {
    $('#short-card').innerHTML = `<p class="down">讀取資料失敗：${esc(e.message)}。請稍後再試。</p>`;
  }
}

function renderDetailPrice() {
  const t = state.tickers[state.selected];
  const p = t?.price ?? state.candles.at(-1)?.c;
  $('#detail-price').textContent = fmt(p);
  const ch = $('#detail-change');
  ch.className = cl(t?.change); ch.textContent = t ? `24h ${pct(t.change)}` : '';
  $('#detail-src').textContent = isGecko(state.selected) ? '資料來源：CoinGecko（約每分鐘更新）' : '資料來源：Binance（即時）';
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
  const short = analyze(state.hourly, { fast: 20, slow: 50, horizon: 'short' });
  const long = analyze(state.daily, { fast: 50, slow: 200, horizon: 'long' });
  state.longSignal[sym] = long;
  $('#short-card').innerHTML = adviceCard('短期建議（1 小時線，數小時～數天）', short);
  $('#long-card').innerHTML = adviceCard('長期建議（日線，數週～數月）', long);
  const wr = document.querySelector(`#watch-table tr[data-sym="${sym}"] td:nth-child(4)`);
  if (wr) wr.innerHTML = badge(long);

  const hm = model(state.hourly), dm = model(state.daily);
  const rows = [
    ['24 小時後', project(hm, 24)],
    ['7 天後', project(dm, 7)],
    ['30 天後', project(dm, 30)],
    ['90 天後', project(dm, 90)],
  ];
  $('#forecast-card').innerHTML = `<h3>未來價格統計預測</h3>
    <table class="fc-table">
      <thead><tr><th>時間</th><th>預估中位數</th><th>68% 機率區間</th><th>95% 機率區間</th><th>上漲機率</th></tr></thead>
      <tbody>${rows.map(([n, f]) => `<tr><td>${n}</td>
        <td class="${cl(f.mid - f.p)}">${fmt(f.mid)} <span class="muted">(${pct((f.mid / f.p - 1) * 100)})</span></td>
        <td>${fmt(f.lo1)} ～ ${fmt(f.hi1)}</td>
        <td>${fmt(f.lo2)} ～ ${fmt(f.hi2)}</td>
        <td>${(f.pUp * 100).toFixed(0)}%</td></tr>`).join('')}</tbody>
    </table>
    <p class="note">模型：以近 90 根 K 棒的對數價格趨勢（打五折）加上近期波動率推算，日波動率約 ${(dm.sigma * 100).toFixed(2)}%。
    區間越寬代表不確定性越高；突發新聞、監管、資金流動都無法被模型預見，請把它當作「風險範圍」而不是目標價。</p>`;
}

/* ================= K 線圖 ================= */
const canvas = $('#chart'), ctx = canvas.getContext('2d');
let drawQueued = false;
function queueDraw() { if (!drawQueued) { drawQueued = true; requestAnimationFrame(() => { drawQueued = false; drawChart(); }); } }
window.addEventListener('resize', queueDraw);

function drawChart() {
  const all = state.candles; if (!all.length) return;
  const dpr = window.devicePixelRatio || 1;
  const W = canvas.clientWidth, H = canvas.clientHeight;
  canvas.width = W * dpr; canvas.height = H * dpr; ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);

  const closes = all.map(k => k.c);
  const ma20 = sma(closes, 20), ma50 = sma(closes, 50);
  const off = Math.max(0, all.length - VISIBLE_BARS);
  const vis = all.slice(off);
  const m = model(all);
  const fc = Array.from({ length: FORECAST_BARS }, (_, i) => project(m, i + 1));

  const padR = 70, padB = 22, padT = 10, plotW = W - padR, plotH = H - padB - padT;
  let lo = Infinity, hi = -Infinity;
  vis.forEach(k => { lo = Math.min(lo, k.l); hi = Math.max(hi, k.h); });
  fc.forEach(f => { lo = Math.min(lo, f.lo2); hi = Math.max(hi, f.hi2); });
  const padY = (hi - lo) * 0.05; lo -= padY; hi += padY;
  const n = vis.length + FORECAST_BARS, bw = plotW / n;
  const X = i => i * bw + bw / 2, Y = v => padT + plotH - ((v - lo) / (hi - lo)) * plotH;

  // 格線與價格刻度
  ctx.font = '11px sans-serif'; ctx.fillStyle = '#8b949e'; ctx.strokeStyle = '#21262d'; ctx.lineWidth = 1;
  for (let i = 0; i <= 5; i++) {
    const v = lo + ((hi - lo) * i) / 5, y = Y(v);
    ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(plotW, y); ctx.stroke();
    ctx.fillText(fmt(v), plotW + 6, y + 4);
  }
  // 時間刻度
  const tfMs = { '1h': 3600e3, '4h': 14400e3, '1d': 86400e3 }[state.tf];
  const step = Math.ceil(n / 6);
  for (let i = 0; i < n; i += step) {
    const t = i < vis.length ? vis[i].t : vis.at(-1).t + (i - vis.length + 1) * tfMs;
    const d = new Date(t);
    const s = state.tf === '1d' ? `${d.getMonth() + 1}/${d.getDate()}` : `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:00`;
    ctx.fillText(s, X(i) - 20, H - 6);
  }

  // 預測區間
  const last = vis.length - 1, x0 = X(last), p0 = vis.at(-1).c;
  const cone = (loK, hiK, color) => {
    ctx.beginPath(); ctx.moveTo(x0, Y(p0));
    fc.forEach((f, i) => ctx.lineTo(X(last + i + 1), Y(f[hiK])));
    for (let i = fc.length - 1; i >= 0; i--) ctx.lineTo(X(last + i + 1), Y(fc[i][loK]));
    ctx.closePath(); ctx.fillStyle = color; ctx.fill();
  };
  cone('lo2', 'hi2', 'rgba(160,120,255,.12)');
  cone('lo1', 'hi1', 'rgba(160,120,255,.25)');
  ctx.setLineDash([4, 4]); ctx.strokeStyle = 'rgba(190,160,255,.9)';
  ctx.beginPath(); ctx.moveTo(x0, Y(p0)); fc.forEach((f, i) => ctx.lineTo(X(last + i + 1), Y(f.mid))); ctx.stroke();
  ctx.setLineDash([]);

  // K 線
  const cw = Math.max(1, bw * 0.65);
  vis.forEach((k, i) => {
    const col = k.c >= k.o ? '#2ebd85' : '#f6465d';
    ctx.strokeStyle = col; ctx.fillStyle = col;
    ctx.beginPath(); ctx.moveTo(X(i), Y(k.h)); ctx.lineTo(X(i), Y(k.l)); ctx.stroke();
    const y1 = Y(Math.max(k.o, k.c)), y2 = Y(Math.min(k.o, k.c));
    ctx.fillRect(X(i) - cw / 2, y1, cw, Math.max(1, y2 - y1));
  });

  // 均線
  const line = (arr, color) => {
    ctx.strokeStyle = color; ctx.lineWidth = 1.5; ctx.beginPath(); let started = false;
    vis.forEach((_, i) => { const v = arr[off + i]; if (v == null) return; started ? ctx.lineTo(X(i), Y(v)) : ctx.moveTo(X(i), Y(v)); started = true; });
    ctx.stroke(); ctx.lineWidth = 1;
  };
  line(ma20, '#f0b90b'); line(ma50, '#4aa3ff');

  // 現價線
  ctx.setLineDash([2, 3]); ctx.strokeStyle = '#8b949e';
  ctx.beginPath(); ctx.moveTo(0, Y(p0)); ctx.lineTo(plotW, Y(p0)); ctx.stroke(); ctx.setLineDash([]);
  ctx.fillStyle = p0 >= vis.at(-1).o ? '#2ebd85' : '#f6465d';
  ctx.fillRect(plotW, Y(p0) - 9, padR, 18);
  ctx.fillStyle = '#fff'; ctx.fillText(fmt(p0), plotW + 6, Y(p0) + 4);
}

/* ================= 持倉 ================= */
function renderHoldings() {
  const rows = Object.entries(state.holdings).map(([sym, h]) => {
    const price = state.tickers[sym]?.price;
    const val = price != null ? price * h.qty : null;
    const costV = h.cost * h.qty;
    return { sym, ...h, price, val, pl: val != null ? val - costV : null, plPct: val != null && costV ? (val / costV - 1) * 100 : null };
  });
  const total = rows.reduce((s, r) => s + (r.val || 0), 0);
  const totalCost = rows.reduce((s, r) => s + r.cost * r.qty, 0);
  $('#hold-table tbody').innerHTML = rows.length ? rows.map(r => `<tr>
      <td><b>${r.sym}</b> ${badge(state.longSignal[r.sym])}</td>
      <td>${r.qty}</td><td>${fmt(r.cost)}</td><td>${fmt(r.price)}</td><td>${money(r.val)}</td>
      <td class="${cl(r.pl)}">${money(r.pl)} <span class="muted">(${pct(r.plPct)})</span></td>
      <td>${total ? ((r.val / total) * 100).toFixed(1) + '%' : '—'}</td>
      <td><button class="x" data-hdel="${r.sym}" title="刪除">✕</button></td></tr>`).join('')
    : '<tr><td colspan="8" class="muted" style="text-align:center">尚未新增持倉，請在上方輸入代號、數量與平均成本</td></tr>';
  const pl = total - totalCost;
  $('#tot-val').textContent = rows.length ? money(total) : '—';
  $('#tot-pl').innerHTML = rows.length ? `<span class="${cl(pl)}">${money(pl)} (${pct(totalCost ? (total / totalCost - 1) * 100 : 0)})</span>` : '—';
}
$('#hold-form').addEventListener('submit', async e => {
  e.preventDefault();
  const qty = parseFloat($('#hold-qty').value), cost = parseFloat($('#hold-cost').value);
  if (!(qty > 0) || !(cost >= 0)) { alert('請輸入正確的數量與成本'); return; }
  const sym = await addSymbol($('#hold-sym').value); if (!sym) return;
  state.holdings[sym] = { qty, cost: cost / rate() }; store.set('holdings', state.holdings);
  e.target.reset(); renderHoldings();
});
$('#hold-table').addEventListener('click', e => {
  const b = e.target.closest('[data-hdel]'); if (!b) return;
  delete state.holdings[b.dataset.hdel]; store.set('holdings', state.holdings); renderHoldings();
});

/* ================= 即時串流（WebSocket） ================= */
function connectWS() {
  if (state.ws) { state.ws.onclose = null; state.ws.close(); }
  const streams = state.watch.filter(s => !isGecko(s)).map(s => `${s.toLowerCase()}${QUOTE.toLowerCase()}@miniTicker`);
  if (state.selected && !isGecko(state.selected)) streams.push(`${state.selected.toLowerCase()}${QUOTE.toLowerCase()}@kline_${state.tf}`);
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
      else if (c.length && bar.t > c.at(-1).t) { c.push(bar); c.shift(); }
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
  renderWatch(); renderHoldings(); renderAlerts(); renderRateInfo();
  if (state.selected) $('#detail-title').textContent = `${state.selected} / ${curLabel()}`;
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
  return `價格${a.dir === 'above' ? '漲到 ≥' : '跌到 ≤'} ${fmt(a.val)} ${curLabel()}`;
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
    notify(`🔔 ${sym} 價格通知`, `${alertText(a)} 已觸發，現價 ${fmt(t.price)} ${curLabel()}（24h ${pct(t.change)}）`);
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
      : `<span class="st-done">✓ 已觸發</span> <span class="muted">${f.getMonth() + 1}/${f.getDate()} ${String(f.getHours()).padStart(2, '0')}:${String(f.getMinutes()).padStart(2, '0')} @ ${fmt(a.firedPrice)}</span>`;
    return `<tr><td><b>${a.sym}</b></td><td>${alertText(a)}</td>
      <td>${fmt(t.price)} <span class="${cl(t.change)}">${pct(t.change)}</span></td>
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
  const a = { id: Date.now().toString(36), sym, dir, val: dir === 'change' ? raw : raw / rate(), active: true };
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
  setInterval(() => { if (state.selected) loadDetail(); }, 60_000);       // 每分鐘重算建議與預測
  setInterval(refreshAllSignals, 10 * 60_000);                             // 每 10 分鐘更新清單訊號
  setInterval(loadRate, 30 * 60_000);
  // CoinGecko 幣種：每分鐘更新價格，並把最新價併入目前的 K 線
  setInterval(async () => {
    const g = state.watch.filter(isGecko); if (!g.length) return;
    const prev = Object.fromEntries(g.map(s => [s, state.tickers[s]?.price]));
    try { await geckoTickers(g); } catch { return; }
    g.forEach(s => updateWatchRow(s, prev[s]));
    renderHoldings(); renderAlerts();
    const sel = state.selected, t = state.tickers[sel], c = state.candles;
    if (isGecko(sel) && t && c.length) {
      const ms = TF_MS[state.tf], b = Math.floor(Date.now() / ms) * ms, last = c.at(-1);
      if (last.t === b) { last.c = t.price; last.h = Math.max(last.h, t.price); last.l = Math.min(last.l, t.price); }
      else if (b > last.t) { c.push({ t: b, o: last.c, h: Math.max(last.c, t.price), l: Math.min(last.c, t.price), c: t.price, v: 0 }); c.shift(); }
      renderDetailPrice(); queueDraw();
    }
  }, 60_000);                                      // 每 30 分鐘更新匯率
  // 即時串流斷線時改用輪詢，確保通知仍會觸發
  setInterval(async () => {
    if (state.ws && state.ws.readyState === WebSocket.OPEN) return;
    try { await tickers24h(state.watch); state.watch.forEach(s => updateWatchRow(s)); renderDetailPrice(); renderHoldings(); renderAlerts(); } catch { /* 下次再試 */ }
  }, 15_000);
})();
