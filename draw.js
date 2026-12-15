/* ================= 畫線工具：趨勢線、水平線、區間、斐波那契回撤 =================
   畫在圖表上面一層 canvas；位置用「時間 + 價格」記錄，所以縮放、拖曳、換週期、換幣別都會跟著走。
   依賴 app.js 的 state、cv、store、fx、fmt、effTf、TF_MS、alertHit、renderAlerts 等 */
(function () {
'use strict';
const wrap = document.querySelector('#detail-panel .chart-wrap');
const el = $('#chart'), cvs = $('#draw-layer'), ctx = cvs.getContext('2d');
const bar = $('#draw-bar');
const COLORS = { trend: '#ff9f43', hline: '#56d4dd', rect: '#ff9f43', fib: '#c9d1d9' };
const FIB = [[0, '#8b949e'], [0.236, '#f6465d'], [0.382, '#ff9f43'], [0.5, '#f0b90b'], [0.618, '#2ebd85'], [0.786, '#56d4dd'], [1, '#8b949e']];
const NEED = { trend: 2, hline: 1, rect: 2, fib: 2 };
const HINT = {
  trend: '點兩個點畫趨勢線（例如連接兩個低點）',
  hline: '點一下畫水平線（支撐或壓力的價位）',
  rect: '點兩個對角畫出價格區間',
  fib: '從波段起點點到終點（例如低點 → 高點）',
};
const MAX = 60;

let tool = 'cursor', magnet = store.get('drawMagnet', false);
let draft = null;      // 畫到一半的線：{ type, p: [...], hover }
let sel = null;        // 選取中的線 id
let drag = null;       // 拖曳中：{ d, handle, start, orig }
let ver = 0;           // 資料版本（有變動就重畫）

const list = () => (state.selected ? (state.drawings[state.selected] ||= []) : []);
const save = () => {
  for (const k of Object.keys(state.drawings)) if (!state.drawings[k].length) delete state.drawings[k];
  store.set('drawings', state.drawings); ver++;
};
const ready = () => cv.chart && state.candles.length > 1;

/* ---------- 座標換算 ---------- */
const tfMs = () => TF_MS[effTf()];
function idxToTime(i) {
  const a = state.candles, n = a.length;
  if (i < 0) return a[0].t + i * tfMs();
  if (i > n - 1) return a[n - 1].t + (i - n + 1) * tfMs();
  return a[i].t;
}
function timeToLogical(t) {
  const a = state.candles, n = a.length;
  if (t <= a[0].t) return (t - a[0].t) / tfMs();
  if (t >= a[n - 1].t) return n - 1 + (t - a[n - 1].t) / tfMs();
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (a[m].t <= t) lo = m; else hi = m; }
  return lo + (t - a[lo].t) / (a[hi].t - a[lo].t);
}
const tx = t => cv.chart.timeScale().logicalToCoordinate(timeToLogical(t));
const py = p => cv.candle.priceToCoordinate(p * fx());
function pane() {
  let w = el.clientWidth, h = el.clientHeight;
  try { w -= cv.chart.priceScale('right').width(); h -= cv.chart.timeScale().height(); } catch { /* 尚未建立 */ }
  return { w, h };
}
// 畫面座標 → { t, price }；磁吸時貼齊最近的開高低收
function toPoint(x, y) {
  const lg = cv.chart.timeScale().coordinateToLogical(x);
  if (lg == null) return null;
  const i = Math.round(lg), t = idxToTime(i);
  let price = cv.candle.coordinateToPrice(y);
  if (price == null) return null;
  price /= fx();
  const k = state.candles[i];
  if (magnet && k) {
    let best = null;
    for (const v of [k.o, k.h, k.l, k.c]) { const d = Math.abs(py(v) - y); if (d < 40 && (!best || d < best.d)) best = { v, d }; }
    if (best) price = best.v;
  }
  return { t, price };
}
const xy = e => { const r = el.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };

/* ---------- 畫圖 ---------- */
function fibLevels(d) {
  const [a, b] = d.p;
  return FIB.map(([lv, c]) => ({ lv, c, price: b.price - (b.price - a.price) * lv }));
}
function drawOne(d, active) {
  const W = pane().w, color = COLORS[d.type], lw = active ? 2.5 : 1.5;
  ctx.lineWidth = lw; ctx.strokeStyle = color; ctx.setLineDash([]);
  const pts = d.p.map(p => ({ x: tx(p.t), y: py(p.price) }));
  if (pts.some(p => p.x == null || p.y == null)) return;
  if (d.type === 'trend') {
    ctx.beginPath(); ctx.moveTo(pts[0].x, pts[0].y); ctx.lineTo(pts[1].x, pts[1].y); ctx.stroke();
    if (active && d.p[1]) {
      const ch = (d.p[1].price / d.p[0].price - 1) * 100;
      label(`${ch >= 0 ? '+' : ''}${ch.toFixed(2)}%`, pts[1].x + 6, pts[1].y, color);
    }
  } else if (d.type === 'hline') {
    ctx.beginPath(); ctx.moveTo(0, pts[0].y); ctx.lineTo(W, pts[0].y); ctx.stroke();
    label(fmt(d.p[0].price), W - 4, pts[0].y, color, 'right', true);
  } else if (d.type === 'rect') {
    const x = Math.min(pts[0].x, pts[1].x), y = Math.min(pts[0].y, pts[1].y), w = Math.abs(pts[1].x - pts[0].x), h = Math.abs(pts[1].y - pts[0].y);
    ctx.fillStyle = 'rgba(255,159,67,.12)'; ctx.fillRect(x, y, w, h); ctx.strokeRect(x, y, w, h);
    if (active) { const ch = (Math.max(d.p[0].price, d.p[1].price) / Math.min(d.p[0].price, d.p[1].price) - 1) * 100; label(`區間 ${ch.toFixed(2)}%`, x + 4, y - 9, color); }
  } else if (d.type === 'fib') {
    const x0 = Math.min(pts[0].x, pts[1].x);
    ctx.setLineDash([4, 3]); ctx.lineWidth = 1; ctx.strokeStyle = color;
    ctx.beginPath(); ctx.moveTo(pts[0].x, pts[0].y); ctx.lineTo(pts[1].x, pts[1].y); ctx.stroke(); ctx.setLineDash([]);
    for (const f of fibLevels(d)) {
      const y = py(f.price); if (y == null) continue;
      ctx.strokeStyle = f.c; ctx.lineWidth = active ? 1.6 : 1;
      ctx.beginPath(); ctx.moveTo(x0, y); ctx.lineTo(W, y); ctx.stroke();
      label(`${(f.lv * 100).toFixed(1)}%  ${fmt(f.price)}`, x0 + 4, y - 8, f.c);
    }
  }
  if (active) for (const p of pts) { ctx.fillStyle = '#0e1117'; ctx.strokeStyle = color; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(p.x, p.y, 5, 0, Math.PI * 2); ctx.fill(); ctx.stroke(); }
}
function label(text, x, y, color, align = 'left', boxed = false) {
  ctx.font = '11px -apple-system, "Segoe UI", sans-serif'; ctx.textAlign = align; ctx.textBaseline = 'middle';
  if (boxed) {
    const w = ctx.measureText(text).width + 8, bx = align === 'right' ? x - w : x;
    ctx.fillStyle = color; ctx.fillRect(bx, y - 8, w, 16);
    ctx.fillStyle = '#0e1117'; ctx.fillText(text, align === 'right' ? x - 4 : x + 4, y);
  } else {
    const w = ctx.measureText(text).width;
    ctx.fillStyle = 'rgba(14,17,23,.72)'; ctx.fillRect(align === 'right' ? x - w - 2 : x - 2, y - 7, w + 4, 14);
    ctx.fillStyle = color; ctx.fillText(text, x, y);
  }
}
function render() {
  const dpr = devicePixelRatio || 1, W = el.clientWidth, H = el.clientHeight;
  if (cvs.width !== Math.round(W * dpr) || cvs.height !== Math.round(H * dpr)) { cvs.width = Math.round(W * dpr); cvs.height = Math.round(H * dpr); cvs.style.width = W + 'px'; cvs.style.height = H + 'px'; }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, W, H);
  if (!ready()) return;
  const { w, h } = pane();
  ctx.save(); ctx.beginPath(); ctx.rect(0, 0, w, h); ctx.clip();
  for (const d of list()) drawOne(d, d.id === sel);
  if (draft && draft.p.length) {
    const pts = draft.hover ? [...draft.p, draft.hover] : draft.p;
    if (pts.length >= NEED[draft.type]) drawOne({ ...draft, p: pts }, true);
    else { const x = tx(pts[0].t), y = py(pts[0].price); if (x != null && y != null) { ctx.fillStyle = COLORS[draft.type]; ctx.beginPath(); ctx.arc(x, y, 4, 0, Math.PI * 2); ctx.fill(); } }
  }
  ctx.restore();
}
// 圖表縮放 / 拖曳 / 價格軸改變都沒有完整的事件，所以每個畫面檢查一次狀態，有變才重畫
let sig = '';
function loop() {
  let s = 'empty';
  if (ready()) {
    const r = cv.chart.timeScale().getVisibleLogicalRange(), c = state.candles.at(-1).c;
    s = [state.selected, effTf(), state.candles.length, state.candles[0].t, fx(), r?.from, r?.to, py(c), py(c * 1.1),
      el.clientWidth, el.clientHeight, ver, sel, list().length].join('|');
  }
  if (s !== sig) { sig = s; render(); }
  requestAnimationFrame(loop);
}
requestAnimationFrame(loop);

/* ---------- 選取與拖曳 ---------- */
function segDist(p, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y, l = dx * dx + dy * dy;
  const k = l ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l)) : 0;
  return Math.hypot(p.x - a.x - k * dx, p.y - a.y - k * dy);
}
function hit(p, tol) {
  const W = pane().w;
  for (const d of [...list()].reverse()) {
    const pts = d.p.map(q => ({ x: tx(q.t), y: py(q.price) }));
    if (pts.some(q => q.x == null || q.y == null)) continue;
    if (d.type !== 'hline') { const hi = pts.findIndex(q => Math.hypot(q.x - p.x, q.y - p.y) < tol + 3); if (hi >= 0) return { d, handle: hi }; }
    let ok = false;
    if (d.type === 'trend') ok = segDist(p, pts[0], pts[1]) < tol;
    else if (d.type === 'hline') ok = Math.abs(p.y - pts[0].y) < tol && p.x < W;
    else if (d.type === 'rect') {
      const x0 = Math.min(pts[0].x, pts[1].x) - tol, x1 = Math.max(pts[0].x, pts[1].x) + tol, y0 = Math.min(pts[0].y, pts[1].y) - tol, y1 = Math.max(pts[0].y, pts[1].y) + tol;
      ok = p.x > x0 && p.x < x1 && p.y > y0 && p.y < y1;
    } else if (d.type === 'fib') {
      const x0 = Math.min(pts[0].x, pts[1].x) - tol;
      ok = p.x > x0 && p.x < W && fibLevels(d).some(f => Math.abs(py(f.price) - p.y) < tol);
    }
    if (ok) return { d, handle: -1 };
  }
  return null;
}
function select(id) {
  sel = id; ver++;
  const d = list().find(x => x.id === id);
  $('#draw-sel').hidden = !d;
  $('#draw-alert').hidden = !d || d.type !== 'hline';
}
const lockChart = on => cv.chart?.applyOptions({ handleScroll: !on, handleScale: !on });

// 游標模式：在圖表上按住線條就拖曳，沒按到線條就照常拖曳圖表
wrap.addEventListener('pointerdown', e => {
  if (tool !== 'cursor' || !ready() || e.button > 0) return;
  const p = xy(e), h = hit(p, e.pointerType === 'touch' ? 14 : 7);
  if (!h) { if (sel) select(null); return; }
  e.preventDefault(); e.stopPropagation();
  select(h.d.id);
  lockChart(true);
  drag = { d: h.d, handle: h.handle, start: p, orig: h.d.p.map(q => ({ ...q })), moved: false };
}, true);
addEventListener('pointermove', e => {
  if (!drag) return;
  const p = xy(e), { d, handle, orig, start } = drag;
  if (Math.hypot(p.x - start.x, p.y - start.y) > 3) drag.moved = true;
  if (!drag.moved) return;
  if (handle >= 0) { const q = toPoint(p.x, p.y); if (q) d.p[handle] = q; }
  else {
    const ts = cv.chart.timeScale();
    const dl = Math.round((ts.coordinateToLogical(p.x) ?? 0) - (ts.coordinateToLogical(start.x) ?? 0));
    const p0 = cv.candle.coordinateToPrice(start.y), p1 = cv.candle.coordinateToPrice(p.y);
    if (p0 == null || p1 == null) return;
    const dp = (p1 - p0) / fx();
    d.p = orig.map(q => ({ t: d.type === 'hline' ? q.t : idxToTime(Math.round(timeToLogical(q.t)) + dl), price: Math.max(1e-12, q.price + dp) }));
  }
  ver++;
});
addEventListener('pointerup', () => {
  if (!drag) return;
  if (drag.moved) save();
  drag = null; lockChart(false);
});

/* ---------- 畫線模式 ---------- */
function setTool(t) {
  tool = t; draft = null;
  bar.querySelectorAll('[data-tool]').forEach(b => b.classList.toggle('on', b.dataset.tool === t));
  cvs.classList.toggle('active', t !== 'cursor');
  lockChart(t !== 'cursor');
  $('#draw-hint').textContent = HINT[t] ? HINT[t] + (matchMedia('(pointer: coarse)').matches ? '' : '，Esc 取消') : '';
  if (t !== 'cursor') select(null);
  ver++;
}
function finish() {
  const d = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 5), type: draft.type, p: draft.p };
  const L = list();
  if (L.length >= MAX) L.shift();
  L.push(d); save(); setTool('cursor'); select(d.id);
}
let downAt = null;
cvs.addEventListener('pointerdown', e => {
  if (tool === 'cursor' || !ready()) return;
  e.preventDefault();
  const p = xy(e), q = toPoint(p.x, p.y); if (!q) return;
  downAt = p;
  draft ||= { type: tool, p: [] };
  draft.p.push(q); draft.hover = null;
  if (draft.p.length >= NEED[tool]) finish();
  else cvs.setPointerCapture?.(e.pointerId);
});
cvs.addEventListener('pointermove', e => {
  if (!draft || tool === 'cursor') return;
  const p = xy(e), q = toPoint(p.x, p.y); if (q) { draft.hover = q; ver++; }
});
cvs.addEventListener('pointerup', e => {
  // 按住拖曳放開也算完成第二個點（手機上比較順手）
  if (!draft || !downAt || tool === 'cursor') return;
  const p = xy(e);
  if (Math.hypot(p.x - downAt.x, p.y - downAt.y) > 12) { const q = toPoint(p.x, p.y); if (q) { draft.p.push(q); finish(); } }
  downAt = null;
});

/* ---------- 工具列 ---------- */
bar.addEventListener('click', e => {
  const b = e.target.closest('[data-tool]');
  if (b) { setTool(tool === b.dataset.tool && b.dataset.tool !== 'cursor' ? 'cursor' : b.dataset.tool); return; }
});
function syncMagnet() { $('#draw-magnet').classList.toggle('on', magnet); }
$('#draw-magnet').addEventListener('click', () => { magnet = !magnet; store.set('drawMagnet', magnet); syncMagnet(); });
syncMagnet();
function delSel() {
  if (!sel || !state.selected) return;
  state.drawings[state.selected] = list().filter(d => d.id !== sel);
  select(null); save();
}
$('#draw-del').addEventListener('click', delSel);
$('#draw-clear').addEventListener('click', () => {
  if (!state.selected || !list().length) return;
  if (!confirm(`清除 ${state.selected} 的全部 ${list().length} 條畫線？`)) return;
  state.drawings[state.selected] = []; select(null); save();
});
$('#draw-alert').addEventListener('click', () => {
  const d = list().find(x => x.id === sel), sym = state.selected; if (!d || d.type !== 'hline') return;
  const t = state.tickers[sym]; if (!t) { alert('還沒有報價，請稍後再試'); return; }
  const val = d.p[0].price, a = { id: Date.now().toString(36), sym, dir: val > t.price ? 'above' : 'below', val, active: true };
  if (alertHit(a, t)) { alert('目前價格已經在這條線上，請把線拉開一點再設定'); return; }
  if (state.alerts.some(x => x.sym === sym && x.active && x.dir === a.dir && Math.abs(x.val / val - 1) < 1e-6)) { alert('這個價位已經有通知了'); return; }
  if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission();
  beep();
  state.alerts.push(a); store.set('alerts', state.alerts); renderAlerts();
  $('#draw-hint').textContent = `🔔 已設定：${sym} ${a.dir === 'above' ? '漲到 ≥' : '跌到 ≤'} ${fmt(val)} 時通知你`;
});
addEventListener('keydown', e => {
  if (/INPUT|SELECT|TEXTAREA/.test(document.activeElement?.tagName)) return;
  if (e.key === 'Escape') { if (tool !== 'cursor') setTool('cursor'); else if (sel) select(null); }
  if ((e.key === 'Delete' || e.key === 'Backspace') && sel) { e.preventDefault(); delSel(); }
});
// 換商品時取消選取
let lastSym = state.selected;
setInterval(() => { if (state.selected !== lastSym) { lastSym = state.selected; select(null); if (tool !== 'cursor') setTool('cursor'); } }, 300);
window.drawApi = { setTool, list, toPoint, tx, py };
})();
