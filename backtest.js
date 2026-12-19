/* ================= 短期邏輯回測 =================
   用真實的歷史 1 小時 K 線，從過去某一根開始「假裝只看得到那根以前的資料」，
   分別用舊版（MA20 / 50 那一套）和新版（4 小時濾網 + MA7 / 25 / 99 + 結構 + 量能）算出短期建議，
   再看 N 小時後價格往哪走，統計兩套邏輯的勝率和照著做的報酬。
   需要 app.js 的 state、klines、olderKlines、srcType、analyze、analyzeShort、dailyVol、isTW、isStock、isEquity、P、esc。 */
(() => {
const $ = s => document.querySelector(s);
const modal = $('#bt-modal');
if (!modal) return;
const el = id => modal.querySelector(id);
const WIN = 300;            // 每次分析看的 K 棒數，跟網站即時分析一樣
let runId = 0;

async function loadBars(sym) {
  let bars = await klines(sym, '1h', 1000);
  // 幣安一次最多 1000 根，再往前補兩次（約 4 個月）
  if (srcType(sym) === 'binance') {
    for (let k = 0; k < 2 && bars.length; k++) {
      const older = (await olderKlines(sym, '1h', bars[0].t)).filter(x => x.t < bars[0].t);
      if (!older.length) break;
      bars = [...older, ...bars];
    }
  }
  // 最後一根還沒收盤，不拿來回測
  return bars.slice(0, -1);
}

function stats(list, fee) {
  const n = list.length;
  if (!n) return null;
  const win = list.filter(x => x.ret > 0).length;
  const longs = list.filter(x => x.side > 0), shorts = list.filter(x => x.side < 0);
  const wr = a => (a.length ? a.filter(x => x.ret > 0).length / a.length : null);
  // 照訊號操作：有訊號就進場、持有 N 小時出場，期間不重複進場；扣來回手續費
  let eq = 1, trades = 0, busyUntil = -1;
  for (const x of list) {
    if (x.i < busyUntil) continue;
    eq *= 1 + x.ret - fee * 2; trades++; busyUntil = x.i + x.h;
  }
  return { n, win: win / n, avg: list.reduce((s, x) => s + x.ret, 0) / n, lwr: wr(longs), ln: longs.length, swr: wr(shorts), sn: shorts.length, eq: eq - 1, trades };
}

async function run() {
  const id = ++runId, sym = state.selected, H = +el('#bt-h').value;
  const out = el('#bt-out');
  el('#bt-sym').textContent = sym;
  if (!sym || isTW(sym)) { out.innerHTML = '<p class="muted">台股免費資料只有日線，短期分析用的是日線均線，無法做小時線回測。</p>'; return; }
  out.innerHTML = '<p class="muted">下載歷史 1 小時 K 線中…</p>';
  let bars;
  try { bars = await loadBars(sym); } catch (e) { if (id === runId) out.innerHTML = `<p class="down">資料讀取失敗：${esc(e.message || e)}</p>`; return; }
  if (id !== runId) return;
  if (bars.length < WIN + H + 50) { out.innerHTML = `<p class="muted">歷史資料只有 ${bars.length} 根，不夠回測（至少要 ${WIN + H + 50} 根）。</p>`; return; }

  const perDay = isStock(sym) ? 6.5 : 24;
  const fee = (isEquity(sym) ? P().fees.us : P().fees.crypto) / 100;
  const sig = { old: [], neo: [] };
  let up = 0, total = 0, sumRet = 0;
  const last = bars.length - H - 1;
  for (let i = WIN - 1; i <= last; i++) {
    const win = bars.slice(i - WIN + 1, i + 1), p0 = bars[i].c, r = bars[i + H].c / p0 - 1;
    const dvol = dailyVol(win, perDay);
    const a = analyze(win, { fast: 20, slow: 50, horizon: 'short', dvol });
    const b = analyzeShort(win, { dvol, perDay });
    for (const [k, s] of [['old', a], ['neo', b]]) if (s.cls !== 'hold') {
      const side = s.cls === 'buy' ? 1 : -1;
      sig[k].push({ i, h: H, side, ret: side * r });
    }
    total++; sumRet += r; if (r > 0) up++;
    if ((i - WIN) % 150 === 0) {
      out.innerHTML = `<p class="muted">回測中… ${Math.round(((i - WIN + 1) / (last - WIN + 2)) * 100)}%</p>`;
      await new Promise(res => setTimeout(res));
      if (id !== runId) return;
    }
  }
  const o = stats(sig.old, fee), nw = stats(sig.neo, fee);
  const d = t => { const x = new Date(t); return `${x.getFullYear()}/${x.getMonth() + 1}/${x.getDate()}`; };
  const pc = v => (v == null ? '—' : (v * 100).toFixed(1) + '%');
  const sp = v => (v == null ? '—' : `<span class="${v > 0 ? 'up' : v < 0 ? 'down' : ''}">${v > 0 ? '+' : ''}${(v * 100).toFixed(2)}%</span>`);
  const better = (x, y, k) => (x && y && x[k] != null && y[k] != null ? (y[k] > x[k] ? ' class="bt-win"' : '') : '');
  const row = (name, k, f, sub) => `<tr><td>${name}${sub ? `<br><small class="muted">${sub}</small>` : ''}</td><td>${o ? f(o) : '—'}</td><td${better(o, nw, k)}>${nw ? f(nw) : '—'}</td></tr>`;
  out.innerHTML = `
    <p class="note" style="margin:0 0 8px">期間 ${d(bars[WIN - 1].t)} ～ ${d(bars[last].t)}，共 ${total} 個時間點；同期 ${H} 小時後上漲的比例 ${pc(up / total)}，平均漲跌 ${sp(sumRet / total)}（這是「隨便猜」的基準）。</p>
    <div class="tbl"><table class="bt-table">
      <thead><tr><th></th><th>舊版<br><small class="muted">MA20 / 50</small></th><th>新版<br><small class="muted">4H＋MA7/25/99</small></th></tr></thead>
      <tbody>
        ${row('出現訊號次數', 'n', s => s.n, '偏多或偏空，不含觀望')}
        ${row('勝率', 'win', s => pc(s.win), `${H} 小時後方向猜對的比例`)}
        ${row('做多勝率', 'lwr', s => `${pc(s.lwr)} <small class="muted">(${s.ln})</small>`)}
        ${row('做空勝率', 'swr', s => `${pc(s.swr)} <small class="muted">(${s.sn})</small>`)}
        ${row('平均每次報酬', 'avg', s => sp(s.avg), '未扣手續費')}
        ${row('照訊號操作累積報酬', 'eq', s => `${sp(s.eq)} <small class="muted">(${s.trades} 筆)</small>`, `每筆持有 ${H} 小時、扣來回手續費`)}
      </tbody>
    </table></div>
    <p class="note">綠底＝新版比較好。勝率要明顯高於 50%、而且累積報酬扣完手續費還是正的，才算真的有用。
    回測結果只代表這段期間，行情型態改變（盤整 ↔ 趨勢）時表現可能完全不同；多換幾個商品、持有時間比較看看。</p>`;
}

function open() {
  el('#bt-sym').textContent = state.selected || '';
  modal.hidden = false;
  run();
}
document.addEventListener('click', e => { if (e.target.closest('#bt-open')) open(); });
el('#bt-close').addEventListener('click', () => { modal.hidden = true; runId++; });
modal.addEventListener('click', e => { if (e.target === modal) { modal.hidden = true; runId++; } });
el('#bt-h').addEventListener('change', run);
})();
