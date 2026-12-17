/* ================= 倉位計算器 =================
   依「帳戶資金 × 單筆風險比例 ÷ 停損距離」算出建議數量：看錯碰到停損時，最多只虧預先決定的金額。
   需要 app.js 的 state、P、paperTotals、LEV_OPTS、liqPrice、usdFx、fx、rate、money、fmt、roundQty、ordSym 等。 */
(() => {
const $ = s => document.querySelector(s);
const modal = $('#calc-modal');
if (!modal) return;
const el = id => modal.querySelector(id);
let dir = 'long';

// 參考停損：目前圖表上的商品用 2×ATR，其他用 5%
function defaultStop(sym, d, entry) {
  const ind = state.ind && state.ind.sym === sym ? state.ind : null;
  const k = ind?.short?.volLv ? 3 : 2;
  const dist = ind?.short?.atr > 0 ? k * ind.short.atr : entry * 0.05;
  return d === 'long' ? entry - dist : entry + dist;
}
const dispPx = (sym, v) => +(v * fx(sym)).toPrecision(6);     // 原始價格 → 顯示幣別
const rawPx = (sym, v) => v / fx(sym);                        // 顯示幣別 → 原始價格

function open() {
  const sym = ordSym() || state.selected;
  el('#calc-syms').innerHTML = state.watch.map(s => `<option value="${s}"></option>`).join('');
  el('#calc-sym').value = sym || '';
  dir = ordMode === 'margin' && ordSide === 'sell' ? 'short' : 'long';
  el('#calc-mode').value = ordMode;
  fill(sym, true);
  modal.hidden = false;
}
// 換商品或第一次打開時帶入：資金 = 總資產、進場價 = 現價、停損 = 2×ATR
function fill(sym, first) {
  const T = paperTotals(), px = state.tickers[sym]?.price;
  if (first || !el('#calc-funds').value) el('#calc-funds').value = +(T.equity * rate()).toFixed(2);
  if (sym && px > 0) {
    el('#calc-entry').value = dispPx(sym, px);
    el('#calc-stop').value = dispPx(sym, defaultStop(sym, dir, px));
  }
  calcLev(sym);
  render();
}
function calcLev(sym) {
  const sel = el('#calc-lev'), opts = sym ? LEV_OPTS(sym) : [1, 2, 3, 5, 10, 20];
  const cur = +sel.value || (ordMode === 'margin' ? +$('#ord-lev').value : 5) || 5;
  sel.innerHTML = opts.map(v => `<option value="${v}">${v}x</option>`).join('');
  sel.value = opts.includes(cur) ? cur : opts.filter(v => v <= cur).at(-1) || opts[0];
}
function calcSym() { const v = el('#calc-sym').value.trim().toUpperCase(); return state.watch.includes(v) ? v : null; }

function render() {
  const sym = calcSym(), out = el('#calc-out'), margin = el('#calc-mode').value === 'margin';
  modal.querySelectorAll('#calc-dir button').forEach(b => {
    b.classList.toggle('on', b.dataset.dir === dir);
    b.textContent = b.dataset.dir === 'long' ? (margin ? '做多' : '買進') : '做空';
    b.hidden = !margin && b.dataset.dir === 'short';
  });
  if (!margin && dir === 'short') dir = 'long';
  el('#calc-lev-row').hidden = !margin;
  const r = +el('#calc-risk').value;
  el('#calc-risk-v').textContent = r + '%';
  el('#calc-cur').textContent = el('#calc-cur2').textContent = curLabel();
  if (!sym) { out.innerHTML = '<p class="muted">輸入自選清單裡的代號（例如 BTC、NVDA）。</p>'; return; }
  if (margin && isTW(sym)) { out.innerHTML = '<p class="down">台股暫不支援合約，請改用現貨。</p>'; return; }
  el('#calc-px-unit').textContent = el('#calc-px-unit2').textContent = pairLabel(sym);
  const funds = parseFloat(el('#calc-funds').value) / rate();            // 美元
  const entry = rawPx(sym, parseFloat(el('#calc-entry').value)), stop = rawPx(sym, parseFloat(el('#calc-stop').value));
  const lev = margin ? +el('#calc-lev').value : 1, uf = usdFx(sym), f = rate();
  if (!(funds > 0) || !(entry > 0) || !(stop > 0)) { out.innerHTML = '<p class="muted">請填入資金、進場價與停損價。</p>'; return; }
  if (dir === 'long' ? stop >= entry : stop <= entry) {
    out.innerHTML = `<p class="down">${dir === 'long' ? '做多 / 買進的停損要低於進場價' : '做空的停損要高於進場價'}。</p>`; return;
  }
  const budget = funds * r / 100, dist = Math.abs(entry - stop);
  let qty = roundQty(sym, budget / (dist * uf));
  const notes = [];
  // 現貨不能買超過可用現金；合約的保證金也不能超過可用現金
  const cash = P().cash, cap = margin ? cash * lev / (entry * uf) : cash / (entry * uf);
  if (qty > cap) { qty = roundQty(sym, cap * 0.98); notes.push(['warn', `可用現金只有 ${money(cash, f)}，數量已降到買得起的 ${qty}；實際風險會小於設定。`]); }
  if (!(qty > 0)) { out.innerHTML = `<p class="down">${isEquity(sym) ? '股票最少 1 股，' : ''}以這個停損距離算出的數量太小。可以提高風險比例，或把停損設近一點。</p>`; return; }
  const notional = qty * entry * uf, need = notional / lev, loss = qty * dist * uf;
  const fee = notional * (margin ? mFeeRate(sym) : feeRate(sym, 'buy')) * 2;
  let liq = null;
  if (margin) {
    liq = liqPrice(sym, { dir, qty, entry, margin: need });
    if (liq && (dir === 'long' ? liq >= stop : liq <= stop)) notes.push(['danger', `強平價 ${fmt(liq, sym)} 比停損價更早碰到：還沒停損就會被強平。請降低槓桿。`]);
    else if (liq && Math.abs(liq - stop) / entry < 0.01) notes.push(['warn', `強平價 ${fmt(liq, sym)} 離停損很近，價格跳動時可能先被強平，建議降低槓桿。`]);
  }
  if (dist / entry < 0.003) notes.push(['warn', `停損距離只有 ${(dist / entry * 100).toFixed(2)}%，一點正常波動就會被掃到，數量也會變得很大。`]);
  if (fee > loss * 0.2) notes.push(['warn', `來回手續費約 ${money(fee, f)}，佔風險預算的 ${(fee / loss * 100).toFixed(0)}%，停損時實際虧損會更多。`]);
  if (r > 1) notes.push(['tip', '單筆風險超過 1%：連續看錯 5 次就會虧掉 5% 以上，新手建議 0.5～1%。']);
  const stat = (k, v, u = '', cls = '') => `<div class="calc-stat"><span>${k}</span><b class="${cls}">${v}</b>${u ? `<small class="muted">${u}</small>` : ''}</div>`;
  out.innerHTML = `<div class="calc-grid">
      ${stat('單筆風險預算', money(budget, f), curLabel(), 'down')}
      ${stat('建議數量', qty, isEquity(sym) ? '股' : sym)}
      ${stat('部位價值', money(notional, f), curLabel())}
      ${stat(margin ? '需要保證金' : '需要資金', money(need, f), curLabel())}
      ${stat('停損時虧損', money(loss, f), `${curLabel()}（未含手續費 ${money(fee, f)}）`)}
      ${margin ? stat('預估強平價', liq ? fmt(liq, sym) : '—', pairLabel(sym)) : stat('停損距離', (dist / entry * 100).toFixed(2) + '%')}
    </div>
    ${notes.map(([c, t]) => `<div class="risk ${c}">${t}</div>`).join('')}
    <div class="calc-act"><button type="button" class="primary" id="calc-apply">帶入下單</button>
      <span class="muted">會帶入商品、方向、${margin ? '槓桿、' : ''}數量與停損價；成交後自動掛停損單。</span></div>`;
  out.dataset.qty = qty;
}

function apply() {
  const sym = calcSym(), qty = +el('#calc-out').dataset.qty; if (!sym || !(qty > 0)) return;
  const margin = el('#calc-mode').value === 'margin';
  $('#ord-sym').value = sym; setMode(margin ? 'margin' : 'spot'); setSide(dir === 'long' ? 'buy' : 'sell');
  if (margin) { syncLev(); $('#ord-lev').value = el('#calc-lev').value; }
  $('#ord-type').value = 'market'; syncOrdType();
  $('#ord-qty').value = qty;
  $('#ord-sl').value = el('#calc-stop').value; // 成交後自動掛停損
  updateEstimate();
  modal.hidden = true;
  const m = $('#ord-msg'); m.className = 'note ok';
  m.textContent = `已帶入：${sym} ${margin ? (dir === 'long' ? '做多' : '做空') + ' ' + el('#calc-lev').value + 'x' : '買進'} ${qty}。成交後會自動掛停損單 @ ${el('#calc-stop').value}，確認後按下單。`;
  $('#order-form').scrollIntoView({ behavior: 'smooth', block: 'center' });
}

document.addEventListener('click', e => { if (e.target.closest('#calc-open')) open(); });
el('#calc-close').addEventListener('click', () => (modal.hidden = true));
modal.addEventListener('click', e => {
  if (e.target === modal) modal.hidden = true;
  const b = e.target.closest('#calc-dir button[data-dir]');
  if (b) { dir = b.dataset.dir; const sym = calcSym(), px = parseFloat(el('#calc-entry').value); if (sym && px > 0) el('#calc-stop').value = dispPx(sym, defaultStop(sym, dir, rawPx(sym, px))); render(); }
  if (e.target.id === 'calc-apply') apply();
});
el('#calc-sym').addEventListener('change', () => fill(calcSym()));
el('#calc-mode').addEventListener('change', () => { calcLev(calcSym()); render(); });
['#calc-funds', '#calc-entry', '#calc-stop', '#calc-risk', '#calc-lev'].forEach(id => el(id).addEventListener('input', render));
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !modal.hidden) modal.hidden = true; });
})();
