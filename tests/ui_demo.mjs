/**
 * Drives two real pages in headless Chrome via CDP:
 *   - console (导播台, 1600x1000)  - starts/stops demo runs, switches models, pauses/resumes
 *   - screen  (75寸副屏, 1600x900) - standby, huge captions, insight strip, quote + confetti, term popup
 */
import fs from 'node:fs';
import WebSocket from 'ws';

const CDP = 'http://127.0.0.1:9222';
const OUT = 'tmp';
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const problems = [];

async function newPage(url, width, height) {
  const res = await fetch(`${CDP}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' });
  const target = await res.json();
  const ws = new WebSocket(target.webSocketDebuggerUrl, { perMessageDeflate: false });
  let seq = 0;
  const pending = new Map();
  const errors = [];
  ws.on('message', (data) => {
    const msg = JSON.parse(data.toString());
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(JSON.stringify(msg.error)));
      else resolve(msg.result);
      return;
    }
    if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
      errors.push(msg.params.args.map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 300));
    }
    if (msg.method === 'Runtime.exceptionThrown') {
      errors.push((msg.params.exceptionDetails?.exception?.description || msg.params.exceptionDetails?.text || '').slice(0, 400));
    }
  });
  await new Promise((resolve, reject) => { ws.on('open', resolve); ws.on('error', reject); });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Log.enable');
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  if (url !== 'about:blank') await sleep(600);
  const evalJs = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error('eval error: ' + JSON.stringify(r.exceptionDetails).slice(0, 500));
    return r.result?.value;
  };
  const shot = async (name) => {
    const r = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    fs.writeFileSync(`${OUT}/${name}.png`, Buffer.from(r.data, 'base64'));
  };
  const waitFor = async (expr, timeoutMs, label) => {
    const t0 = Date.now();
    while (Date.now() - t0 < timeoutMs) {
      try { if (await evalJs(expr)) return true; } catch { /* navigating */ }
      await sleep(250);
    }
    throw new Error(`timeout waiting for ${label} (${expr})`);
  };
  return { ws, send, evalJs, shot, waitFor, errors, target };
}

async function consoleState(page) {
  return page.evalJs(`(() => {
    const q = (s) => document.querySelector(s);
    return {
      state: q('#stateText')?.textContent, asr: q('#asrStateText')?.textContent, speaker: q('#speakerTitle')?.textContent,
      segs: document.querySelectorAll('#transcript .seg').length,
      partial: q('.partial-text')?.textContent || '',
      summary: q('#summaryText')?.textContent, topic: q('#topicText')?.textContent,
      points: [...document.querySelectorAll('#pointsList .point-item')].map(li => li.querySelector('strong')?.textContent),
      quote: q('#quoteText')?.textContent,
      terms: [...document.querySelectorAll('#termsList .term-item')].map(li => li.querySelector('.term-name')?.textContent),
      pill: q('#analysisPillText')?.textContent, meta: q('#summaryMeta')?.textContent,
      startLabel: q('#startLabel')?.textContent, pauseLabel: q('#pauseBtn')?.textContent,
      alert: q('#alert')?.hidden ? '' : q('#alertTitle')?.textContent + ' / ' + q('#alertMsg')?.textContent,
      model: q('#modelSelect')?.value, bodyH: document.body.scrollHeight, bodyW: document.body.scrollWidth,
    };
  })()`);
}

async function screenState(page) {
  return page.evalJs(`(() => {
    const q = (s) => document.querySelector(s);
    const cs = (s) => getComputedStyle(q(s));
    const quoteOverlay = q('#quoteOverlay');
    let confettiPixels = 0;
    try {
      const cv = q('#confetti');
      const ctx = cv.getContext('2d');
      if (quoteOverlay && !quoteOverlay.hidden && cv.width) {
        const d = ctx.getImageData(0, 0, cv.width, cv.height).data;
        for (let i = 3; i < d.length; i += 4 * 337) if (d[i] > 20) confettiPixels += 1;
      }
    } catch (e) { confettiPixels = -1; }
    return {
      status: q('#tvStatusText')?.textContent, statusState: q('#tvStatus')?.dataset.state,
      standbyVisible: q('#standby') ? !q('#standby').classList.contains('is-hiding') : false,
      emptyHidden: q('#captionsEmpty')?.hidden, stageHidden: q('#captionsStage')?.hidden,
      emptyTitle: q('#emptyTitle')?.textContent,
      caps: [...document.querySelectorAll('#captionsList .cap-item')].map(n => ({ text: n.textContent, cls: n.className, fs: getComputedStyle(n).fontSize })),
      partial: q('#tvPartial')?.hidden ? '' : q('#tvPartialText')?.textContent,
      partialFs: cs('#tvPartial').fontSize,
      insightText: q('#insightText')?.textContent, insightIndex: q('#insightIndex')?.textContent,
      insightFs: cs('#insightText').fontSize, chip: q('#insightChip')?.textContent,
      mascot: q('#tvMascot')?.className,
      quoteVisible: quoteOverlay ? !quoteOverlay.hidden : false,
      quoteText: q('#quoteBigText')?.textContent || '', quoteFs: q('#quoteBigText') ? cs('#quoteBigText').fontSize : '',
      quoteClass: q('#quoteBigText')?.className || '',
      confettiPixels,
      termVisible: q('#termPopup') ? !q('#termPopup').hidden : false,
      term: q('#termPopTerm')?.textContent || '', termDef: q('#termPopDef')?.textContent || '', termCtx: q('#termPopCtx')?.textContent || '',
      termFs: q('#termPopDef') ? cs('#termPopDef').fontSize : '',
      termRect: q('#termPopup') && !q('#termPopup').hidden ? (() => { const r = q('#termPopup').getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), bottom: Math.round(r.bottom) }; })() : null,
      banner: q('#tvBanner')?.hidden ? '' : q('#tvBannerText')?.textContent,
      vw: innerWidth, vh: innerHeight, scrollW: document.documentElement.scrollWidth, scrollH: document.documentElement.scrollHeight,
    };
  })()`);
}

function check(cond, msg) { if (!cond) problems.push(msg); }

const consolePage = await newPage('about:blank', 1600, 1000);
await consolePage.send('Page.navigate', { url: 'http://127.0.0.1:3000/' });
await sleep(1500);

// open display (sets session id); popup itself is optional in headless
await consolePage.evalJs(`document.querySelector('#screenBtn').click()`);
await sleep(500);
const sid = await consolePage.evalJs(`sessionStorage.getItem('jb_sid')`);
check(Boolean(sid), 'session id was not created by 打开副屏大屏');
const screenPage = await newPage(`http://127.0.0.1:3000/screen.html?sid=${sid}`, 1600, 900);
await sleep(1400);
await screenPage.shot('tv_standby');
const tvStandby = await screenState(screenPage);
check(tvStandby.standbyVisible === true, 'screen should show standby while idle');
check(tvStandby.scrollW <= 1600 && tvStandby.scrollH <= 900, `screen overflows viewport: ${tvStandby.scrollW}x${tvStandby.scrollH}`);

// --- Run 1: demo ---
await consolePage.evalJs(`document.querySelector('#sourceTabs button[data-source="demo"]').click()`);
await sleep(150);
await consolePage.evalJs(`document.querySelector('#startBtn').click()`);
await screenPage.waitFor(`document.querySelector('#tvStatusText').textContent.includes('聆听')`, 8000, 'screen listening');
await screenPage.waitFor(`!document.querySelector('#captionsStage').hidden && (!document.querySelector('#tvPartial').hidden || document.querySelectorAll('#captionsList .cap-item').length>0)`, 12000, 'first captions');
await sleep(4200);
await screenPage.shot('tv_captions');
const tvCaps = await screenState(screenPage);
check(tvCaps.standbyVisible === false, 'standby should hide after start');
check(parseFloat(tvCaps.caps[0]?.fs || '0') >= 40, 'caption font too small: ' + tvCaps.caps[0]?.fs);
check(parseFloat(tvCaps.insightFs || '0') >= 28, 'insight font too small: ' + tvCaps.insightFs);
check(tvCaps.scrollW <= 1600 && tvCaps.scrollH <= 900, `screen overflows during captions: ${tvCaps.scrollW}x${tvCaps.scrollH}`);
const run1 = { tvCaps: { status: tvCaps.status, caps: tvCaps.caps.map(c => c.text), partial: tvCaps.partial, insight: tvCaps.insightText, insightIndex: tvCaps.insightIndex } };

// quote popup + confetti
await screenPage.waitFor(`!document.querySelector('#quoteOverlay').hidden`, 18000, 'golden quote popup');
await sleep(1100);
await screenPage.shot('tv_quote');
const tvQuote = await screenState(screenPage);
check(tvQuote.quoteVisible === true, 'quote overlay should be visible');
check(parseFloat(tvQuote.quoteFs || '0') >= 55, 'quote font too small: ' + tvQuote.quoteFs);
check(tvQuote.confettiPixels > 0, 'confetti canvas appears empty during quote popup (pixels=' + tvQuote.confettiPixels + ')');
run1.tvQuote = { text: tvQuote.quoteText, fs: tvQuote.quoteFs, cls: tvQuote.quoteClass, confettiPixels: tvQuote.confettiPixels };
// auto dismiss
await screenPage.waitFor(`document.querySelector('#quoteOverlay').hidden`, 12000, 'quote auto dismiss');

// term popup (PTP)
await screenPage.waitFor(`!document.querySelector('#termPopup').hidden`, 30000, 'term popup');
await sleep(900);
await screenPage.shot('tv_term');
const tvTerm = await screenState(screenPage);
check(tvTerm.termVisible === true, 'term popup should be visible');
check(parseFloat(tvTerm.termFs || '0') >= 22, 'term definition font too small: ' + tvTerm.termFs);
check(tvTerm.termRect && tvTerm.termRect.bottom < 900, 'term popup extends below viewport: ' + JSON.stringify(tvTerm.termRect));
run1.tvTerm = { term: tvTerm.term, def: tvTerm.termDef, ctx: tvTerm.termCtx, fs: tvTerm.termFs, rect: tvTerm.termRect };
await screenPage.shot('tv_term_state');
await screenPage.waitFor(`document.querySelector('#termPopup').hidden`, 14000, 'term auto dismiss');

// wait run 1 end + final analysis
await consolePage.waitFor(`document.querySelector('#stateText').textContent === '已结束'`, 60000, 'run1 stopped');
await screenPage.waitFor(`document.querySelector('#tvStatusText').textContent.includes('已结束')`, 10000, 'screen stopped');
await consolePage.waitFor(`document.querySelector('#analysisPillText').textContent.startsWith('已更新') && document.querySelectorAll('#transcript .seg').length >= 12`, 30000, 'run1 final analysis');
// A second final pass can be queued while the previous one was in flight; wait until the pill stays "已更新" for ~2s.
{
  const t0 = Date.now();
  let stable = 0;
  while (stable < 5) {
    await sleep(420);
    const pill = await consolePage.evalJs(`document.querySelector('#analysisPillText').textContent`);
    stable = pill.startsWith('已更新') ? stable + 1 : 0;
    if (Date.now() - t0 > 25000) { problems.push('final analysis never settled'); break; }
  }
}
await sleep(900);
await screenPage.shot('tv_final');
const c1 = await consolePage.evaluate ? null : await consoleState(consolePage);
const tvFinal = await screenState(screenPage);
check(c1.segs >= 12, 'console final segments < 12: ' + c1.segs);
check(c1.terms.some(t => t.includes('PTP')), 'console final terms missing PTP');
check(tvFinal.standbyVisible === false, 'screen should not be standby after run');
check(tvFinal.insightText.length > 4, 'screen insight text empty after final analysis');
check(tvFinal.scrollW <= 1600 && tvFinal.scrollH <= 900, 'screen overflow after final: ' + tvFinal.scrollW + 'x' + tvFinal.scrollH);
check(c1.bodyH <= 1000 && c1.bodyW <= 1600, `console overflow: ${c1.bodyW}x${c1.bodyH}`);
run1.consoleFinal = { segs: c1.segs, pill: c1.pill, summary: c1.summary.slice(0, 60), points: c1.points, quote: c1.quote, terms: c1.terms, meta: c1.meta };
run1.tvFinal = { status: tvFinal.status, caps: tvFinal.caps.map(c => c.text), insight: tvFinal.insightText, insightIndex: tvFinal.insightIndex, banner: tvFinal.banner };

// --- model switch on console (DeepSeek -> back to Qwen) ---
await consolePage.evalJs(`(() => { const s = document.querySelector('#modelSelect'); s.value = 'deepseek-v4.1-flash'; s.dispatchEvent(new Event('change', {bubbles:true})); })()`);
await consolePage.waitFor(`document.querySelector('#summaryMeta').textContent.includes('DeepSeek') && !document.querySelector('#analysisPillText').textContent.includes('提炼')`, 30000, 'deepseek reanalysis');
const ds = await consoleState(consolePage);
check(ds.terms.some(t => t.includes('PTP')), 'deepseek reanalysis missing terms');
await consolePage.evalJs(`(() => { const s = document.querySelector('#modelSelect'); s.value = 'qwen3.8-flash'; s.dispatchEvent(new Event('change', {bubbles:true})); })()`);
await consolePage.waitFor(`document.querySelector('#summaryMeta').textContent.includes('千问') && !document.querySelector('#analysisPillText').textContent.includes('提炼')`, 30000, 'qwen reanalysis');

// --- screen reload resumes from snapshot ---
await screenPage.send('Page.reload');
await sleep(1800);
const tvReload = await screenState(screenPage);
check(tvReload.caps.length > 0 && tvReload.standbyVisible === false, 'screen did not restore session after reload');
run1.tvReload = { status: tvReload.status, caps: tvReload.caps.length, insight: tvReload.insightText, standbyVisible: tvReload.standbyVisible };

// --- Run 2: restart same session, pause / resume / stop, then clear ---
await consolePage.evalJs(`document.querySelector('#startBtn').click()`);
await screenPage.waitFor(`document.querySelector('#tvStatusText').textContent.includes('聆听')`, 8000, 'screen listening run2');
await sleep(8200);
const cRun2Mid = await consoleState(consolePage);
await consolePage.evalJs(`document.querySelector('#pauseBtn').click()`);
await consolePage.waitFor(`document.querySelector('#stateText').textContent === '已暂停'`, 6000, 'console paused');
await screenPage.waitFor(`document.querySelector('#tvStatusText').textContent === '已暂停'`, 6000, 'screen paused');
await sleep(500);
await screenPage.shot('tv_paused');
const pausedTv = await screenState(screenPage);
const pausedConsole = await consoleState(consolePage);
await consolePage.evalJs(`document.querySelector('#pauseBtn').click()`);
await consolePage.waitFor(`document.querySelector('#stateText').textContent === '正在聆听'`, 12000, 'console resumed');
await screenPage.waitFor(`document.querySelector('#tvStatusText').textContent.includes('聆听')`, 8000, 'screen resumed');
await sleep(6500);
const resumedConsole = await consoleState(consolePage);
const resumedTv = await screenState(screenPage);
await consolePage.evalJs(`document.querySelector('#stopBtn').click()`);
await consolePage.waitFor(`document.querySelector('#stateText').textContent === '已结束'`, 12000, 'console stopped run2');
await screenPage.waitFor(`document.querySelector('#tvStatusText').textContent.includes('已结束')`, 8000, 'screen stopped run2');
await sleep(400);
const cRun2End = await consoleState(consolePage);
check(pausedConsole.segs >= 2 && pausedConsole.state === '已暂停', 'run2 pause failed');
check(resumedConsole.segs > pausedConsole.segs && resumedConsole.state === '正在聆听', 'run2 resume did not continue transcript');
check(pausedTv.standbyVisible === false && pausedTv.status === '已暂停', 'screen pause state mismatch');
check(cRun2End.segs >= 3, 'run2 should have >=3 segments after resume: ' + cRun2End.segs);

await consolePage.evalJs(`document.querySelector('#clearBtn').click()`);
await sleep(900);
const clearedConsole = await consoleState(consolePage);
const clearedTv = await screenState(screenPage);
check(clearedConsole.state === '待机' && clearedConsole.segs === 0, 'console clear failed');
check(clearedTv.standbyVisible === true && clearedTv.caps.length === 0, 'screen should return to standby after clear');
await screenPage.shot('tv_standby_after_clear');

check(consolePage.errors.length === 0, 'console console errors: ' + consolePage.errors.join(' | '));
check(screenPage.errors.length === 0, 'screen console errors: ' + screenPage.errors.join(' | '));

const report = {
  ok: problems.length === 0,
  problems,
  sid,
  tvStandby: { standbyVisible: tvStandby.standbyVisible },
  run1,
  modelSwitch: { deepseekMeta: ds.meta, deepseekTerms: ds.terms, deepseekPill: ds.pill },
  run2: { midSegs: cRun2Mid.segs, pausedSegs: pausedConsole.segs, pausedTv: pausedTv.status, resumedSegs: resumedConsole.segs, endSegs: cRun2End.segs },
  cleared: { consoleState: clearedConsole.state, tvStandby: clearedTv.standbyVisible },
  errors: { console: consolePage.errors, screen: screenPage.errors },
};
fs.writeFileSync(`${OUT}/ui_demo_result.json`, JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
process.exit(problems.length ? 1 : 0);
