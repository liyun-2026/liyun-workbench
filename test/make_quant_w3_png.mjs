/**
 * 第三周量化 → A4 竖版 PNG（上：班级量化 · 下：个人量化）
 *   node test/make_quant_w3_png.mjs [json] [outPng]
 */
import { readFile, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';

const SRC = process.argv[2] || '/tmp/quant_w3.json';
const OUT = process.argv[3] || '/Users/xielihui/Desktop/砺蕴教务系统/第三周量化.png';
const HTML = '/tmp/quant-w3.html';
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

const J = JSON.parse(await readFile(SRC, 'utf8'));
const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;' }[c]));
const cls = J.classes.slice().sort((a, b) => String(a.name).localeCompare(String(b.name), 'zh'));
const sgn = n => (n > 0 ? '+' : '') + n;
const md = d => `${+d.slice(5, 7)} 月 ${+d.slice(8, 10)} 日`;
const madeOn = (() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`; })();

const clsCard = c => `
      <section class="cc">
        <div class="cc-hd"><span class="cc-name serif">考前 ${esc(String(c.name).replace(/^考前\s*/, '').replace(/\s*班$/, ''))} 班</span>
          <span class="cc-meta">${c.n} 笔 · 净 <b class="${c.delta > 0 ? 'up' : 'dn'}">${sgn(c.delta)}</b></span></div>
        <div class="cc-score"><b class="serif">${c.score}</b><span>本周班分</span><i>历史累计 ${c.allScore}</i></div>
        <div class="cc-why">${c.agg.map(a => `<span class="r">${esc(a.label)}${a.n > 1 ? `<em>×${a.n}</em>` : ''}<b class="${a.total > 0 ? 'up' : 'dn'}">${sgn(a.total)}</b></span>`).join('')}</div>
      </section>`;

const stuTable = c => {
  const rows = c.rows.slice().sort((a, b) => b.week - a.week || b.all - a.all || String(a.name).localeCompare(String(b.name), 'zh'));
  const sum = rows.reduce((a, r) => a + r.week, 0);
  const got = rows.filter(r => r.week).length;
  let lastV = null, lastR = 0;
  const body = rows.map((r, i) => {
    if (r.week === lastV) r.rank = lastR; else { r.rank = i + 1; lastV = r.week; lastR = r.rank; }
    return `<div class="sr${r.rank <= 3 && r.week > 0 ? ' top' : ''}">
        <div class="no">${r.rank}</div>
        <div class="nm">${esc(r.name)}</div>
        <div class="sc ${r.week > 0 ? 'up' : r.week < 0 ? 'dn' : 'ze'}">${r.week ? sgn(r.week) : '—'}</div>
      </div>`;
  }).join('');
  return `
      <section class="st">
        <div class="st-hd"><span class="serif">考前 ${esc(String(c.name).replace(/^考前\s*/, '').replace(/\s*班$/, ''))} 班</span>
          <span>${got} / ${rows.length} 人有分 · 合计 <b class="${sum >= 0 ? 'up' : 'dn'}">${sgn(sum)}</b></span></div>
        <div class="th"><i>名次</i><i>姓名</i><i>本周个人分</i></div>
        ${body}
      </section>`;
};

const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>第三周量化</title>
<style>
  @page{size:A4 portrait;margin:0}
  *{box-sizing:border-box;margin:0;padding:0}
  html,body{width:1240px;height:1754px}
  body{background:#FBF7EF;color:#20201C;font-family:"PingFang SC","Helvetica Neue","Microsoft YaHei",sans-serif;
       padding:60px 64px 44px;display:flex;flex-direction:column;-webkit-font-smoothing:antialiased}
  .serif{font-family:"Songti SC","Noto Serif SC","SimSun",serif}
  .up{color:#C25650}.dn{color:#2E7D4F}.ze{color:#B9B0A0}

  .hd{position:relative;padding-bottom:20px;border-bottom:2px solid #20201C}
  .brand b{font-size:17px;letter-spacing:.34em;font-weight:600}
  .brand span{margin-left:12px;font-size:12.5px;letter-spacing:.2em;color:#8C8578}
  h1{margin-top:14px;font-size:54px;line-height:1.08;letter-spacing:.06em;font-weight:600}
  h1 em{font-style:normal;color:#B08A4A}
  .sub{margin-top:10px;font-size:14.5px;color:#57534B;letter-spacing:.03em}
  .sub i{font-style:normal;color:#C9BFAC;margin:0 10px}
  .seal{position:absolute;right:0;top:2px;width:82px;height:82px;border:2px solid #C25650;border-radius:6px;
        color:#C25650;display:flex;align-items:center;justify-content:center;flex-direction:column;
        font-family:"Songti SC",serif;letter-spacing:.16em;font-size:13px;line-height:1.35;opacity:.82;transform:rotate(-2deg)}

  .sec{margin-top:22px}
  .sec-hd{display:flex;align-items:baseline;gap:12px}
  .sec-hd h2{font-size:21px;letter-spacing:.14em;font-weight:600}
  .sec-hd .ln{flex:1;height:1px;background:#E3DACB}
  .sec-hd .n{font-size:12px;color:#8C8578;letter-spacing:.08em}

  .cgrid{display:grid;grid-template-columns:1fr 1fr;gap:26px;margin-top:12px}
  .cc{border-top:1.5px solid #20201C;padding-top:10px;display:flex;flex-direction:column;min-height:0}
  .cc-hd{display:flex;justify-content:space-between;align-items:baseline}
  .cc-name{font-size:19px;font-weight:600;letter-spacing:.06em}
  .cc-meta{font-size:11.5px;color:#8C8578}
  .cc-meta b{font-weight:600}
  .cc-score{display:flex;align-items:baseline;gap:8px;margin-top:6px}
  .cc-score b{font-size:58px;line-height:1;font-weight:600;letter-spacing:.01em;font-variant-numeric:tabular-nums}
  .cc-score span{font-size:12.5px;color:#57534B;letter-spacing:.1em}
  .cc-score i{margin-left:auto;font-style:normal;font-size:11px;color:#A79E8D}
  .cc-why{margin-top:8px;display:flex;flex-wrap:wrap;gap:4px 12px;font-size:11.5px;line-height:1.65;color:#57534B}
  .cc-why .r{white-space:nowrap}
  .cc-why em{font-style:normal;color:#A79E8D;margin-left:2px}
  .cc-why b{font-weight:600;margin-left:3px}

  .sgrid{display:grid;grid-template-columns:1fr 1fr;gap:26px;margin-top:10px;flex:1;min-height:0}
  .st{display:flex;flex-direction:column;min-height:0}
  .st-hd{display:flex;justify-content:space-between;align-items:baseline;border-top:1.5px solid #20201C;padding:9px 0 8px}
  .st-hd span:first-child{font-size:18px;font-weight:600;letter-spacing:.06em}
  .st-hd span:last-child{font-size:11px;color:#8C8578}
  .st-hd b{font-weight:600}
  .th,.sr{display:grid;grid-template-columns:44px 1fr 92px;align-items:center}
  .th{border-bottom:1px solid #DDD3C2;padding-bottom:6px}
  .th i{font-style:normal;font-size:10.5px;letter-spacing:.16em;color:#8C8578}
  .th i:first-child{text-align:center}.th i:last-child{text-align:right}
  .sr{height:47px;border-bottom:1px solid #EDE5D7}
  .sr .no{text-align:center;font-size:12px;color:#A79E8D;font-family:"Baskerville","Songti SC",serif}
  .sr.top .no{color:#B08A4A;font-weight:700}
  .sr .nm{font-size:16.5px;letter-spacing:.03em}
  .sr.top .nm{font-weight:600}
  .sr .sc{text-align:right;font-family:"Baskerville","Songti SC",serif;font-size:20px;font-weight:600;font-variant-numeric:tabular-nums}

  .ft{margin-top:auto;padding-top:14px;border-top:1px solid #E3DACB;display:flex;justify-content:space-between;align-items:flex-end;
      font-size:11px;color:#8C8578;line-height:1.8}
  .ft b{color:#57534B;font-weight:600}
</style></head><body>
  <div class="hd">
    <div class="seal">博艺<br>教务</div>
    <div class="brand"><b>博艺教育</b><span>2027 届考前集训</span></div>
    <h1 class="serif">第 ${J.weekNo} 周 <em>量化</em></h1>
    <div class="sub">${md(J.from)} – ${md(J.to)}<i>|</i>班分每周一 100 分起<i>|</i>个人分不归零</div>
  </div>

  <div class="sec">
    <div class="sec-hd"><h2 class="serif">班级量化</h2><span class="ln"></span><span class="n">本周加减分合计</span></div>
    <div class="cgrid">${cls.map(clsCard).join('')}
    </div>
  </div>

  <div class="sec" style="flex:1;display:flex;flex-direction:column;min-height:0">
    <div class="sec-hd"><h2 class="serif">个人量化</h2><span class="ln"></span><span class="n">本周每人得分 · 同分并列</span></div>
    <div class="sgrid">${cls.map(stuTable).join('')}
    </div>
  </div>

  <div class="ft">
    <div>
      <div>① <b>班分</b>＝100 分 ＋ 本周老师手动加减（周一 0 点回到 100）；<b>个人分</b>只记个人表现，不动班分。</div>
      <div>② 个人分不归零、可累计兑换班级分；本周有分的同学才列名次，未得分为「—」。</div>
    </div>
    <div style="text-align:right;letter-spacing:.06em">砺蕴教务系统 · 制表 ${madeOn}</div>
  </div>
</body></html>`;

await writeFile(HTML, html);

const sleep = ms => new Promise(r => setTimeout(r, ms));
const jf = u => fetch(u, { signal: AbortSignal.timeout(15000) });
const chrome = spawn(CHROME, ['--headless=new','--no-sandbox','--disable-gpu','--hide-scrollbars',
  '--remote-debugging-port=5621','--user-data-dir=/tmp/q3shot-'+Date.now(),'--no-first-run','--no-proxy-server','about:blank'], { stdio: 'ignore' });
try {
  let t = null;
  for (let i = 0; i < 50; i++) { try { const l = await (await jf('http://127.0.0.1:5621/json/list')).json(); t = l.find(x => x.type === 'page' && x.webSocketDebuggerUrl); if (t) break; } catch {} await sleep(400); }
  if (!t) throw new Error('起不来 Chrome');
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = () => j(new Error('ws')); });
  let id = 0; const w = {};
  ws.onmessage = ev => { const m = JSON.parse(ev.data); if (m.id && w[m.id]) { const { res, rej } = w[m.id]; delete w[m.id]; m.error ? rej(new Error(m.error.message)) : res(m.result); } };
  const send = (method, params = {}) => { const i = ++id; ws.send(JSON.stringify({ id: i, method, params })); return new Promise((res, rej) => w[i] = { res, rej }); };
  const evalx = async x => { const r = await send('Runtime.evaluate', { expression: x, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.text); return r.result.value; };
  await send('Runtime.enable'); await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1240, height: 1754, deviceScaleFactor: 2, mobile: false });
  const ld = new Promise(r => { const h = ev => { const m = JSON.parse(ev.data); if (m.method === 'Page.loadEventFired') { ws.removeEventListener('message', h); r(); } }; ws.addEventListener('message', h); });
  await send('Page.navigate', { url: 'file://' + HTML }); await ld; await sleep(1000);
  const box = await evalx(`(()=>{const b=document.body.getBoundingClientRect();
    return {w:Math.round(b.width),h:Math.round(b.height),sh:document.documentElement.scrollHeight,
            sw:document.documentElement.scrollWidth, rows:document.querySelectorAll('.sr').length,
            why:[...document.querySelectorAll('.cc-why')].map(e=>Math.round(e.getBoundingClientRect().height))};})()`);
  console.log('版面：', JSON.stringify(box));
  if (box.sh > 1754 || box.sw > 1240) console.log('⚠️ 溢出，可能截断');
  const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width: 1240, height: 1754, scale: 1 } });
  await writeFile(OUT, Buffer.from(shot.data, 'base64'));
  console.log('✅ 出图：', OUT);
} finally { try { chrome.kill(); } catch {} }
