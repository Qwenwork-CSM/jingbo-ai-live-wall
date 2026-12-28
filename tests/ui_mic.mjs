/** Real browser audio path: fake microphone (WAV playback) -> AudioWorklet -> WS -> Qwen ASR -> analysis. */
import fs from 'node:fs';
import WebSocket from 'ws';
const CDP = 'http://127.0.0.1:9223';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const res = await fetch(`${CDP}/json/new?${encodeURIComponent('about:blank')}`, { method: 'PUT' });
const target = await res.json();
const ws = new WebSocket(target.webSocketDebuggerUrl, { perMessageDeflate: false });
let seq = 0; const pending = new Map(); const errors = [];
ws.on('message', (data) => {
  const m = JSON.parse(data.toString());
  if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result); return; }
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push(m.params.args.map(a => a.value ?? a.description ?? '').join(' ').slice(0, 300));
  if (m.method === 'Runtime.exceptionThrown') errors.push((m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text || '').slice(0, 400));
});
await new Promise((r, j) => { ws.on('open', r); ws.on('error', j); });
const send = (method, params = {}) => new Promise((resolve, reject) => { const id = ++seq; pending.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params })); });
const evalJs = async (expression) => { const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 400)); return r.result?.value; };
fs.mkdirSync('tmp', { recursive: true });
const shot = async (name) => { const r = await send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(`tmp/${name}.png`, Buffer.from(r.data, 'base64')); };
const snap = () => evalJs(`(() => { const q = s => document.querySelector(s); return {
  state: q('#stateText')?.textContent, asr: q('#asrStateText')?.textContent, speaker: q('#speakerTitle')?.textContent,
  segs: document.querySelectorAll('#transcript .seg').length, partial: q('.partial-text')?.textContent || '',
  summary: q('#summaryText')?.textContent?.slice(0, 80), pill: q('#analysisPillText')?.textContent,
  alert: q('#alert')?.hidden ? '' : (q('#alertTitle')?.textContent + ' / ' + q('#alertMsg')?.textContent),
  chars: q('#charCount')?.textContent, pauseDisabled: q('#pauseBtn')?.disabled, net: q('#netText')?.textContent,
}; })()`);
await send('Page.enable'); await send('Runtime.enable'); await send('Log.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false });
await send('Page.navigate', { url: 'http://127.0.0.1:3000/' });
await sleep(1600);
await evalJs(`document.querySelector('#sourceTabs button[data-source="mic"]').click()`);
await sleep(200);
await evalJs(`document.querySelector('#startBtn').click()`);
const out = { steps: [] };
let ok = false;
try {
  const t0 = Date.now();
  while (Date.now() - t0 < 12000) {
    const s = await snap();
    if (s.state === '正在聆听') break;
    if (s.alert) { out.alertEarly = s.alert; break; }
    await sleep(300);
  }
  out.steps.push({ at: 'after-start', ...(await snap()) });
  // wait for first transcript and at least one analysis update
  let firstSegAt = null; const t1 = Date.now();
  while (Date.now() - t1 < 20000) {
    const s = await snap();
    if (!firstSegAt && s.segs > 0) firstSegAt = Date.now() - t1;
    if (s.segs >= 1 && s.pill.startsWith('已更新')) break;
    await sleep(400);
  }
  out.firstSegAfterMs = firstSegAt;
  out.steps.push({ at: 'first-analysis', ...(await snap()) });
  await sleep(6500);
  out.steps.push({ at: 'mid', ...(await snap()) });
  await shot('console_mic_running');
  await evalJs(`document.querySelector('#stopBtn').click()`);
  const t2 = Date.now();
  while (Date.now() - t2 < 15000) { const s = await snap(); if (s.state === '已结束') break; await sleep(300); }
  const t3 = Date.now();
  while (Date.now() - t3 < 25000) { const s = await snap(); if (s.pill.startsWith('已更新') && s.segs >= 2) break; await sleep(500); }
  await sleep(1500);
  out.steps.push({ at: 'final', ...(await snap()) });
  await shot('console_mic_final');
  const fin = out.steps[out.steps.length - 1];
  ok = fin.state === '已结束' && fin.segs >= 2 && fin.pill.startsWith('已更新') && !fin.alert && errors.length === 0 && fin.net.includes('在线');
} catch (e) {
  out.error = e.message;
  out.steps.push({ at: 'exception', ...(await snap().catch(() => ({}))) });
}
out.ok = ok; out.consoleErrors = errors;
console.log(JSON.stringify(out, null, 2));
ws.close();
process.exit(ok ? 0 : 1);
