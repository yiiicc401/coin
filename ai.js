/* ================= 問 AI =================
   右下角的「🤖 問 AI」：把問題（和目前畫面上的建議、預測、模擬帳戶）送到 Worker，由 Worker 帶金鑰問 Claude，
   回答一段一段串流回來。需要登入；每人每天有次數上限（Worker 端控制）。
   需要 app.js 的 state、cloud、P、paperTotals、fmt、money、pct、rate、curLabel、pairLabel、effTf、orderText、isTW、isStock、isEquity、esc。 */
(() => {
const $ = s => document.querySelector(s);
const panel = $('#ai-panel'), fab = $('#ai-fab');
if (!panel || !fab) return;
const el = s => panel.querySelector(s);
const KEY = 'aiChat';
let chat = [];                  // [{role:'user'|'assistant', content}]
try { chat = JSON.parse(sessionStorage.getItem(KEY)) || []; } catch { chat = []; }
let busy = null, left = null;
const save = () => sessionStorage.setItem(KEY, JSON.stringify(chat.slice(-20)));

/* ---------- 目前畫面的資料（給 AI 參考） ---------- */
const strip = h => String(h).replace(/<[^>]+>/g, '');
function context() {
  const L = [], sym = state.selected, f = rate();
  L.push(`現在時間：${new Date().toLocaleString('zh-TW', { hour12: false })}；顯示幣別：${curLabel()}`);
  if (sym) {
    const t = state.tickers[sym];
    const kind = isTW(sym) ? '台股' : isStock(sym) ? '美股' : '加密貨幣';
    L.push(`正在看：${sym}（${kind}），現價 ${t ? fmt(t.price, sym) : '—'} ${pairLabel(sym)}，24 小時漲跌 ${t?.change != null ? pct(t.change) : '—'}，圖表週期 ${effTf()}`);
    const d = state.ind?.sym === sym ? state.ind : null;
    const CONF = { high: '高', mid: '中', low: '低' };
    if (d) {
      for (const [name, a] of [[isTW(sym) ? '短期建議（日線 5/20）' : '短期建議（1 小時線＋4 小時濾網）', d.short], ['長期建議（日線）', d.long]]) {
        L.push(`${name}：${a.verdict}，分數 ${(a.score * 100).toFixed(0)}（−100～+100），可信度 ${CONF[a.conf]}${a.warn.length ? `（${a.warn.join('、')}）` : ''}`);
        a.reasons.forEach(r => L.push(`  - ${r}`));
        L.push(`  網站建議：${a.action}`);
      }
      const rows = [...document.querySelectorAll('#forecast-card tbody tr')].map(tr => [...tr.cells].map(c => c.innerText.trim()));
      if (rows.length) {
        L.push('統計預測（時間｜中位數｜68% 區間｜95% 區間｜上漲機率）：');
        rows.forEach(r => L.push(`  - ${r.join('｜')}`));
      }
    } else L.push('（這檔的技術分析還沒載入）');
  }
  const p = P();
  if (p) {
    const T = paperTotals();
    L.push(`模擬帳戶（${curLabel()}）：總資產 ${money(T.equity, f)}，現金 ${money(p.cash, f)}，總損益 ${money(T.pl, f)}（${pct((T.equity / p.initial - 1) * 100)}），已實現 ${money(p.realized, f)}`);
    const pos = Object.entries(p.positions || {});
    const mg = Object.entries(p.margin || {});
    if (!pos.length && !mg.length) L.push('  目前沒有持倉');
    for (const [s, x] of pos) {
      const px = state.tickers[s]?.price;
      L.push(`  - 現貨 ${s}：數量 ${x.qty}，成本 ${fmt(x.cost, s)}，現價 ${px != null ? fmt(px, s) : '—'}${px != null ? `，報酬 ${pct((px / x.cost - 1) * 100)}` : ''}`);
    }
    for (const [s, x] of mg) {
      const px = state.tickers[s]?.price, liq = typeof liqPrice === 'function' ? liqPrice(s, x) : null;
      L.push(`  - 合約 ${s}：${x.dir === 'long' ? '做多' : '做空'} ${x.lev}x，數量 ${x.qty}，開倉價 ${fmt(x.entry, s)}，現價 ${px != null ? fmt(px, s) : '—'}，保證金 ${money(x.margin, f)}${liq ? `，強平價約 ${fmt(liq, s)}` : ''}`);
    }
    if (p.orders?.length) { L.push('  掛單：'); p.orders.slice(0, 15).forEach(o => L.push(`  - ${strip(orderText(o))}`)); }
  }
  if (state.watch?.length) {
    L.push(`自選清單（長期建議）：${state.watch.slice(0, 30).map(s => `${s}${state.longSignal?.[s] ? `（${state.longSignal[s].verdict}）` : ''}`).join('、')}`);
  }
  return L.join('\n').slice(0, 7900);
}

/* ---------- 顯示 ---------- */
// 很小的 Markdown：段落、條列、粗體（先跳脫 HTML，避免插入任何標籤）
function md(text) {
  const out = []; let list = null;
  const inline = s => esc(s).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>');
  const close = () => { if (list) { out.push(`</${list}>`); list = null; } };
  for (const raw of String(text).split('\n')) {
    const line = raw.replace(/^#{1,6}\s+/, '');
    const ul = line.match(/^\s*[-*•]\s+(.*)$/), ol = line.match(/^\s*\d+[.)]\s+(.*)$/);
    if (ul || ol) {
      const tag = ul ? 'ul' : 'ol';
      if (list !== tag) { close(); out.push(`<${tag}>`); list = tag; }
      out.push(`<li>${inline((ul || ol)[1])}</li>`);
    } else if (!line.trim()) close();
    else { close(); out.push(`<p>${inline(line)}</p>`); }
  }
  close();
  return out.join('');
}
const SUGGEST = [
  '幫我解釋目前這檔的短期建議',
  '這檔現在適合進場嗎？要注意什麼？',
  '我的模擬帳戶風險高嗎？',
  'RSI 和 MACD 有什麼不同？',
];
function render() {
  const box = el('#ai-msgs');
  if (!chat.length) {
    box.innerHTML = `<div class="ai-empty">
      <p>可以問我看不懂的指標、網站的建議是怎麼來的，或請我幫你檢查模擬帳戶的風險。</p>
      <div class="ai-sugs">${SUGGEST.map(s => `<button type="button" class="ai-sug">${esc(s)}</button>`).join('')}</div>
    </div>`;
  } else {
    box.innerHTML = chat.map((m, i) => `<div class="ai-msg ai-${m.role}${m.error ? ' ai-err' : ''}">${m.role === 'user' ? esc(m.content).replace(/\n/g, '<br>') : md(m.content) || (busy && i === chat.length - 1 ? '<span class="ai-dots"><i></i><i></i><i></i></span>' : '')}</div>`).join('');
  }
  box.scrollTop = box.scrollHeight;
  syncForm();
}
function syncForm() {
  const login = !!cloud.user;
  el('#ai-login').hidden = login;
  el('#ai-form').hidden = !login;
  el('#ai-send').textContent = busy ? '停止' : '送出';
  el('#ai-send').classList.toggle('danger', !!busy);
  el('#ai-left').textContent = left == null ? '' : `今天還可以問 ${left} 次`;
  el('#ai-ctx-sym').textContent = state.selected || '目前商品';
}
let drawQueued = false;
const queueRender = () => { if (drawQueued) return; drawQueued = true; requestAnimationFrame(() => { drawQueued = false; render(); }); };

/* ---------- 送出 ---------- */
// 送給 Worker 的對話：最多 12 則、第一則必須是使用者；助教的長回答截短
function payload() {
  let msgs = chat.filter(m => !m.error).map(m => ({ role: m.role, content: m.role === 'assistant' ? m.content.slice(0, 5900) : m.content }));
  msgs = msgs.slice(-12);
  while (msgs.length && msgs[0].role !== 'user') msgs.shift();
  // 兩則相同角色連在一起時（例如上一題失敗），只留最後一則
  msgs = msgs.filter((m, i) => !(msgs[i + 1] && msgs[i + 1].role === m.role));
  return msgs;
}
async function ask(q) {
  q = q.trim();
  if (!q || busy) return;
  if (!cloud.user) { syncForm(); return; }
  if (q.length > 1000) { toastMsg('問題太長了（最多 1000 字）'); return; }
  chat.push({ role: 'user', content: q });
  const msgs = payload(), ctx = el('#ai-ctx').checked ? context() : null;
  const ans = { role: 'assistant', content: '' };
  chat.push(ans);
  el('#ai-q').value = '';
  const ctrl = new AbortController();
  busy = ctrl; render();
  try {
    const token = await window.cloudApi.idToken();
    const res = await fetch(`${window.API_BASE}/api/ai/chat`, {
      method: 'POST', signal: ctrl.signal,
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ messages: msgs, context: ctx }),
    });
    const l = res.headers.get('x-ai-left'); if (l != null) left = +l;
    if (!res.ok) {
      const j = await res.json().catch(() => ({}));
      if (j.left != null) left = j.left;
      throw new Error(j.error || `連線失敗（${res.status}）`);
    }
    const rd = res.body.getReader(), dec = new TextDecoder();
    for (;;) {
      const { value, done } = await rd.read();
      if (done) break;
      ans.content += dec.decode(value, { stream: true });
      queueRender();
    }
    ans.content += dec.decode();
    if (!ans.content.trim()) throw new Error('沒有收到回答，請再試一次');
    if (/^⚠️/.test(ans.content.trim())) ans.error = true;
  } catch (e) {
    if (e.name === 'AbortError') ans.content += ans.content ? '\n\n（已停止）' : '（已停止）';
    else { ans.content = (ans.content ? ans.content + '\n\n' : '') + `⚠️ ${e.message}`; ans.error = true; }
    if (!ans.content.replace(/（已停止）/, '').trim()) ans.error = true;
  } finally {
    busy = null; save(); render();
  }
}
function toastMsg(t) { el('#ai-left').textContent = t; }

/* ---------- 事件 ---------- */
function open() {
  panel.hidden = false; fab.hidden = true; render();
  if (!matchMedia('(pointer: coarse)').matches) el('#ai-q').focus();
}
function close() { panel.hidden = true; fab.hidden = false; }
fab.addEventListener('click', open);
el('#ai-close').addEventListener('click', close);
el('#ai-new').addEventListener('click', () => { if (busy) busy.abort(); chat = []; save(); render(); });
el('#ai-form').addEventListener('submit', e => { e.preventDefault(); if (busy) busy.abort(); else ask(el('#ai-q').value); });
el('#ai-q').addEventListener('keydown', e => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); if (!busy) ask(el('#ai-q').value); }
});
el('#ai-msgs').addEventListener('click', e => { const b = e.target.closest('.ai-sug'); if (b) ask(b.textContent); });
el('#ai-login-btn').addEventListener('click', () => $('#auth-btn')?.click());
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !panel.hidden && !document.querySelector('.modal:not([hidden])')) close(); });
// 登入狀態改變時更新表單
setInterval(() => { if (!panel.hidden) syncForm(); }, 1500);
window.aiChat = { open, ask, context };
})();
