/* 2026年京博AI大会 · 实时听记 Demo — browser controller */

const $ = (sel) => document.querySelector(sel);

const el = {
  statePill: $('#statePill'),
  stateText: $('#stateText'),
  sourcePill: $('#sourcePill'),
  sourceText: $('#sourceText'),
  clock: $('#clock'),
  modelSelect: $('#modelSelect'),
  screenBtn: $('#screenBtn'),
  screenExit: $('#screenExit'),
  panelSub: $('#panelSub'),
  sourceTabs: $('#sourceTabs'),
  micSelect: $('#micSelect'),
  wave: $('#wave'),
  mascot: $('#mascot'),
  speakerTitle: $('#speakerTitle'),
  speakerHint: $('#speakerHint'),
  asrMeter: $('#asrMeter'),
  asrStateText: $('#asrStateText'),
  inputMeter: $('#inputMeter'),
  inputLevelBar: $('#inputLevelBar'),
  alert: $('#alert'),
  alertIco: $('#alertIco'),
  alertTitle: $('#alertTitle'),
  alertMsg: $('#alertMsg'),
  alertClose: $('#alertClose'),
  transcript: $('#transcript'),
  jumpBottom: $('#jumpBottom'),
  charCount: $('#charCount'),
  segCount: $('#segCount'),
  asrSpec: $('#asrSpec'),
  analysisPill: $('#analysisPill'),
  analysisPillText: $('#analysisPillText'),
  analyzeNow: $('#analyzeNow'),
  summaryCard: $('#summaryCard'),
  summaryMeta: $('#summaryMeta'),
  topicLine: $('#topicLine'),
  topicText: $('#topicText'),
  summaryText: $('#summaryText'),
  summarySkeleton: $('#summarySkeleton'),
  pointsList: $('#pointsList'),
  pointsEmpty: $('#pointsEmpty'),
  pointsCount: $('#pointsCount'),
  quoteCard: $('#quoteCard'),
  quoteMeta: $('#quoteMeta'),
  quoteText: $('#quoteText'),
  quoteMore: $('#quoteMore'),
  termsList: $('#termsList'),
  termsEmpty: $('#termsEmpty'),
  askForm: $('#askForm'),
  askInput: $('#askInput'),
  askBtn: $('#askBtn'),
  explainResult: $('#explainResult'),
  startBtn: $('#startBtn'),
  startLabel: $('#startLabel'),
  pauseBtn: $('#pauseBtn'),
  stopBtn: $('#stopBtn'),
  clearBtn: $('#clearBtn'),
  dockHint: $('#dockHint'),
  netBadge: $('#netBadge'),
  netText: $('#netText'),
  toasts: $('#toasts'),
  qrEnabled: $('#qrEnabled'),
  qrCaption: $('#qrCaption'),
  qrFile: $('#qrFile'),
  qrPreview: $('#qrPreview'),
  qrMeta: $('#qrMeta'),
  kbFile: $('#kbFile'),
  kbFileName: $('#kbFileName'),
  kbExtract: $('#kbExtract'),
  kbDocText: $('#kbDocText'),
  kbHotwords: $('#kbHotwords'),
  kbAliases: $('#kbAliases'),
  kbGlossary: $('#kbGlossary'),
  kbContext: $('#kbContext'),
  kbSave: $('#kbSave'),
  kbStatus: $('#kbStatus'),
  kbMeta: $('#kbMeta'),
  kbToggle: $('#kbToggle'),
  kbBody: $('#kbBody'),
};

const SOURCE_LABEL = { display: '系统音频', mic: '麦克风', demo: '演示模式' };
const PHASE_LABEL = {
  idle: '待机',
  connecting: '接通中',
  listening: '正在聆听',
  pausing: '暂停中',
  paused: '已暂停',
  resuming: '恢复中',
  stopping: '收尾中',
  stopped: '已结束',
};
const CAPTURE_PHASES = new Set(['connecting', 'listening', 'pausing', 'paused', 'resuming', 'stopping']);
const TARGET_SAMPLE_RATE = 16000;
const MAX_PENDING_CHUNKS = 320; // ~32s of 100ms frames

const state = {
  phase: 'idle',
  serverState: 'idle',
  source: 'display',
  acquiring: false,
  micDeviceId: '',
  micLabel: '',
  sessionId: null,
  ws: null,
  wsOpen: false,
  wsManualClose: false,
  wsReconnectTimer: null,
  wsReconnectAttempt: 0,
  pendingChunks: [],
  pendingStart: null,
  controlQueue: [],
  lastServerMsg: 0,
  watchdogTimer: null,
  stopTimer: null,
  lastCtxWarn: 0,
  audio: { ctx: null, stream: null, sourceNode: null, worklet: null, sink: null, sending: false },
  targetLevel: 0,
  level: 0,
  lastAudibleAt: 0,
  transcript: [],
  partial: '',
  speaking: false,
  analysis: null,
  analysisMeta: null,
  analysisStatus: 'idle',
  analysisError: '',
  asr: { state: 'idle', attempt: 0, reconnects: 0 },
  seenTerms: new Set(),
  models: [],
  configLoaded: false,
  model: 'deepseek-v4.1-flash',
  modelLabel: 'DeepSeek 4.1 Flash',
  awaitingFreshStart: false,
  displayWin: null,
  explain: null,
  explainTimer: null,
  alertCode: '',
  lastToast: { text: '', ts: 0 },
  levelBars: [],
};

/* ------------------------------------------------------------------ helpers */
function makeSid() {
  if (crypto?.randomUUID) return crypto.randomUUID().replace(/-/g, '');
  return 'sid' + Math.random().toString(36).slice(2) + Date.now().toString(36);
}
function clockTime(ts) {
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
function fmtSec(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}
function labelForModel(id) {
  return state.models.find((m) => m.id === id)?.label || id;
}
function isCapturePhase(p = state.phase) {
  return CAPTURE_PHASES.has(p);
}
function mediaErrorText(err) {
  const name = err?.name || '';
  if (name === 'NotAllowedError' || name === 'SecurityError') return '权限被拒绝或共享被取消。请重新点击「开始捕获」并在弹窗中允许访问。';
  if (name === 'NotFoundError') return '没有找到可用的音频设备，请检查麦克风或屏幕共享设置。';
  if (name === 'NotReadableError') return '音频设备被其他程序占用或读取失败，请关闭占用程序后重试。';
  if (name === 'OverconstrainedError') return '当前设备不支持所选音频参数，请换一个输入源重试。';
  return err?.message || '未知错误，请重试。';
}

/* ------------------------------------------------------------------- toasts */
function toast(message, level = 'info', ttl = 3600) {
  const now = Date.now();
  if (state.lastToast.text === message && now - state.lastToast.ts < 1500) return;
  state.lastToast = { text: message, ts: now };
  const node = document.createElement('div');
  node.className = `toast ${level}`;
  node.textContent = message;
  el.toasts.appendChild(node);
  while (el.toasts.children.length > 4) el.toasts.firstElementChild.remove();
  setTimeout(() => {
    node.classList.add('leaving');
    setTimeout(() => node.remove(), 280);
  }, ttl);
}

function showAlert(level, title, msg, code = '') {
  state.alertCode = code;
  el.alert.hidden = false;
  el.alert.className = `alert ${level || 'warn'}`;
  el.alertIco.textContent = level === 'ok' ? '✓' : '!';
  el.alertTitle.textContent = title;
  el.alertMsg.textContent = msg || '';
}
function clearAlert(code = '') {
  if (code && state.alertCode && state.alertCode !== code) return;
  el.alert.hidden = true;
  state.alertCode = '';
}

/* ------------------------------------------------------------- websocket io */
function wsSendRaw(ws, payload) {
  try {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(payload);
      return true;
    }
  } catch { /* ignore */ }
  return false;
}

function connectWS(isReconnect) {
  if (!state.sessionId) return;
  clearTimeout(state.wsReconnectTimer);
  state.wsReconnectTimer = null;
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  let ws;
  try {
    ws = new WebSocket(`${proto}//${location.host}/ws/live?sid=${encodeURIComponent(state.sessionId)}`);
  } catch {
    state.ws = null;
    state.wsOpen = false;
    scheduleWSReconnect();
    return;
  }
  ws.binaryType = 'arraybuffer';
  state.ws = ws;
  state.snapshotSeen = false;

  ws.onopen = () => {
    if (ws !== state.ws) return;
    state.wsOpen = true;
    state.wsReconnectAttempt = 0;
    state.lastServerMsg = Date.now();
    renderNet(true);
    // 保险：连上后 6 秒仍没有任何服务端消息（会话已被回收等），换一个新 sid 重建会话。
    clearTimeout(state.snapshotTimer);
    state.snapshotTimer = setTimeout(() => {
      if (ws !== state.ws || state.snapshotSeen) return;
      rotateSid();
    }, 6000);
    if (isReconnect) {
      wsSendRaw(ws, JSON.stringify({ type: 'reattach' }));
      clearAlert('local_ws');
      toast('本地服务已重连，缓存的音频正在续传', 'ok');
    }
    if (state.pendingStart) {
      const msg = state.pendingStart;
      state.pendingStart = null;
      wsSendRaw(ws, JSON.stringify(msg));
    }
    while (state.controlQueue.length) {
      if (!wsSendRaw(ws, JSON.stringify(state.controlQueue.shift()))) break;
    }
    flushPending();
  };

  ws.onmessage = (event) => {
    if (ws !== state.ws) return;
    state.lastServerMsg = Date.now();
    state.snapshotSeen = true;
    clearTimeout(state.snapshotTimer);
    let msg;
    try { msg = JSON.parse(event.data); } catch { return; }
    handleServerMessage(msg);
  };

  ws.onerror = () => { /* close follows */ };

  ws.onclose = () => {
    if (ws !== state.ws) return;
    state.wsOpen = false;
    renderNet(false);
    if (state.wsManualClose) return;
    if (isCapturePhase()) scheduleWSReconnect();
  };
}

function scheduleWSReconnect() {
  if (state.wsReconnectTimer || state.wsManualClose || !state.sessionId) return;
  state.wsReconnectAttempt += 1;
  const delay = Math.min(450 * Math.pow(1.6, Math.min(state.wsReconnectAttempt - 1, 5)), 3000);
  // 第一次抖动静默重连；只有连续失败才提示，避免闪断刷屏。
  if (isCapturePhase() && state.wsReconnectAttempt >= 2) {
    showAlert(
      'warn',
      '本地服务连接中断',
      `正在自动重连（第 ${state.wsReconnectAttempt} 次）· 音频已在本地缓存，恢复后自动续传，不会丢失。`,
      'local_ws',
    );
  }
  state.wsReconnectTimer = setTimeout(() => {
    state.wsReconnectTimer = null;
    connectWS(true);
  }, delay);
}

function forceReconnect(reason) {
  const ws = state.ws;
  state.ws = null;
  state.wsOpen = false;
  renderNet(false);
  try { ws?.close(); } catch { /* ignore */ }
  if (isCapturePhase()) {
    showAlert('warn', '本地服务连接中断', `${reason}，正在自动重连；音频已在本地缓存，恢复后会自动续传。`, 'local_ws');
    scheduleWSReconnect();
  }
}

function sendControl(msg) {
  if (state.wsOpen && state.ws && state.ws.readyState === WebSocket.OPEN) {
    return wsSendRaw(state.ws, JSON.stringify(msg));
  }
  if (state.sessionId) {
    state.controlQueue.push(msg);
    if (state.controlQueue.length > 12) state.controlQueue.shift();
    if (!state.wsReconnectTimer && !state.wsManualClose) scheduleWSReconnect();
  }
  return false;
}

function flushPending() {
  if (!state.wsOpen || !state.ws || state.ws.readyState !== WebSocket.OPEN) return;
  while (state.pendingChunks.length) {
    const buf = state.pendingChunks.shift();
    if (!wsSendRaw(state.ws, buf)) {
      state.pendingChunks.unshift(buf);
      break;
    }
  }
}

function sendChunk(buffer) {
  if (!state.audio.sending) return;
  if (state.wsOpen && state.ws && state.ws.readyState === WebSocket.OPEN) {
    if (!wsSendRaw(state.ws, buffer)) {
      state.pendingChunks.push(buffer);
    }
  } else {
    state.pendingChunks.push(buffer);
    while (state.pendingChunks.length > MAX_PENDING_CHUNKS) state.pendingChunks.shift();
  }
}

function closeWSForNewRun() {
  clearTimeout(state.wsReconnectTimer);
  state.wsReconnectTimer = null;
  state.wsManualClose = true;
  const ws = state.ws;
  state.ws = null;
  state.wsOpen = false;
  try { ws?.close(); } catch { /* ignore */ }
  state.controlQueue = [];
  state.pendingStart = null;
}

/* ---------------------------------------------------------------- audio in */
async function acquireDisplay() {
  if (!navigator.mediaDevices?.getDisplayMedia) {
    showAlert('error', '当前浏览器不支持屏幕音频捕获', '请使用最新版 Chrome 或 Edge 打开本页面（http://127.0.0.1:3000）。');
    return null;
  }
  let stream;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: { ideal: 1, max: 2 } },
      audio: {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
        channelCount: 1,
      },
      systemAudio: 'include',
      selfBrowserSurface: 'include',
      surfaceSwitching: 'include',
      preferCurrentTab: false,
    });
  } catch (err) {
    if (err?.name === 'NotAllowedError' || err?.name === 'AbortError') {
      toast('已取消共享，未开始捕获', 'warn');
    } else {
      showAlert('error', '无法获取屏幕音频', mediaErrorText(err));
    }
    return null;
  }
  if (!stream.getAudioTracks().length) {
    stream.getTracks().forEach((t) => t.stop());
    showAlert(
      'warn',
      '没有捕获到系统音频',
      '请在共享弹窗底部勾选「分享系统音频 / 标签页音频」后重试：Windows 建议选择「整个屏幕」并勾选「分享系统音频」；共享单个标签页时勾选「同时分享标签页音频」。',
    );
    return null;
  }
  return stream;
}

async function refreshMicDevices() {
  if (!navigator.mediaDevices?.enumerateDevices) return;
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const inputs = devices.filter(
      (d) => d.kind === 'audioinput' && d.deviceId && d.deviceId !== 'default' && d.deviceId !== 'communications' && d.label,
    );
    if (!inputs.length) {
      // Labels stay hidden until the page has microphone permission once.
      if (state.source !== 'mic') el.micSelect.hidden = true;
      return;
    }
    el.micSelect.innerHTML = '';
    const def = document.createElement('option');
    def.value = '';
    def.textContent = '默认输入（跟随系统）';
    el.micSelect.appendChild(def);
    for (const d of inputs) {
      const opt = document.createElement('option');
      opt.value = d.deviceId;
      opt.textContent = d.label;
      el.micSelect.appendChild(opt);
    }
    if (state.micDeviceId && !inputs.some((d) => d.deviceId === state.micDeviceId)) {
      state.micDeviceId = '';
      try { localStorage.removeItem('jb_mic'); } catch { /* ignore */ }
    }
    el.micSelect.value = state.micDeviceId;
    updateMicLabel();
    el.micSelect.hidden = state.source !== 'mic';
    el.micSelect.title = state.micLabel ? `当前麦克风：${state.micLabel}` : '使用系统默认输入设备';
  } catch {
    el.micSelect.hidden = true;
  }
}

function updateMicLabel() {
  const opt = el.micSelect && el.micSelect.selectedOptions && el.micSelect.selectedOptions[0];
  state.micLabel = state.micDeviceId && opt ? opt.textContent : '';
  renderMascot();
}

async function acquireMic() {
  if (!navigator.mediaDevices?.getUserMedia) {
    showAlert('error', '当前浏览器不支持麦克风捕获', '请使用最新版 Chrome 或 Edge 打开本页面。');
    return null;
  }
  const baseAudio = { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 };
  const request = (withDevice) => navigator.mediaDevices.getUserMedia({
    audio: withDevice && state.micDeviceId ? { ...baseAudio, deviceId: { exact: state.micDeviceId } } : baseAudio,
    video: false,
  });
  try {
    let stream;
    try {
      stream = await request(true);
    } catch (err) {
      if (state.micDeviceId && (err?.name === 'OverconstrainedError' || err?.name === 'NotFoundError')) {
        toast('选中的麦克风不可用，已改用系统默认输入', 'warn');
        state.micDeviceId = '';
        try { localStorage.removeItem('jb_mic'); } catch { /* ignore */ }
        stream = await request(false);
      } else {
        throw err;
      }
    }
    const label = stream.getAudioTracks()[0]?.label || '';
    if (label) {
      state.micLabel = label;
      toast(`正在使用麦克风：${label}`, 'ok', 3000);
    }
    void refreshMicDevices();
    return stream;
  } catch (err) {
    if (err?.name === 'NotAllowedError' || err?.name === 'SecurityError') toast('麦克风权限被拒绝', 'warn');
    else showAlert('error', '无法获取麦克风', mediaErrorText(err));
    return null;
  }
}

async function setupAudio(stream) {
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC || !window.AudioWorkletNode) throw new Error('浏览器不支持 AudioWorklet');
  const ctx = new AC({ latencyHint: 'interactive' });
  if (ctx.state === 'suspended') await ctx.resume();
  await ctx.audioWorklet.addModule('/worklet-processor.js');

  const sourceNode = ctx.createMediaStreamSource(stream);
  const worklet = new AudioWorkletNode(ctx, 'pcm-downsampler', {
    numberOfInputs: 1,
    numberOfOutputs: 1,
    channelCount: 1,
    processorOptions: { targetSampleRate: TARGET_SAMPLE_RATE, frameSamples: 1600 },
  });
  const sink = ctx.createGain();
  sink.gain.value = 0;
  sourceNode.connect(worklet);
  worklet.connect(sink);
  sink.connect(ctx.destination);

  worklet.port.onmessage = (event) => {
    const data = event.data;
    if (!data || data.type !== 'pcm') return;
    const lvl = Math.min(1, (data.level || 0) * 1.2);
    state.targetLevel = lvl;
    if (lvl > 0.025) state.lastAudibleAt = Date.now();
    if (state.audio.sending && state.audio.worklet === worklet) sendChunk(data.buffer);
  };

  for (const track of stream.getTracks()) {
    track.addEventListener('ended', () => {
      if (state.audio.stream !== stream) return;
      handleSourceEnded();
    });
  }

  state.audio = { ctx, stream, sourceNode, worklet, sink, sending: false };
  ctx.onstatechange = () => {
    if (ctx.state === 'suspended' && state.phase === 'listening' && state.audio.ctx === ctx) {
      ctx.resume().catch(() => {});
    }
  };
}

function cleanupAudio() {
  const old = state.audio;
  state.audio = { ctx: null, stream: null, sourceNode: null, worklet: null, sink: null, sending: false };
  state.targetLevel = 0;
  if (old.worklet) {
    try { old.worklet.port.postMessage({ type: 'stop' }); } catch { /* ignore */ }
    try { old.worklet.port.onmessage = null; } catch { /* ignore */ }
    try { old.worklet.disconnect(); } catch { /* ignore */ }
  }
  try { old.sourceNode?.disconnect(); } catch { /* ignore */ }
  try { old.sink?.disconnect(); } catch { /* ignore */ }
  try { old.stream?.getTracks().forEach((t) => t.stop()); } catch { /* ignore */ }
  try { old.ctx?.close(); } catch { /* ignore */ }
}

function handleSourceEnded() {
  if (!isCapturePhase() || state.phase === 'stopping' || state.phase === 'stopped') {
    cleanupAudio();
    return;
  }
  toast('屏幕共享 / 麦克风已结束，正在收尾并生成最终分析…', 'warn');
  void onStop('sourceEnded');
}

/* ------------------------------------------------------------- run lifecycle */
function resetRunState() {
  state.transcript = [];
  state.partial = '';
  state.speaking = false;
  state.analysis = null;
  state.analysisMeta = null;
  state.analysisStatus = 'idle';
  state.analysisError = '';
  state.asr = { state: 'idle', attempt: 0, reconnects: 0 };
  state.seenTerms = new Set();
  state.explain = null;
  state.explainTimer && clearTimeout(state.explainTimer);
  state.explainTimer = null;
  state.pendingChunks = [];
  state.targetLevel = 0;
  state.awaitingFreshStart = false;
  renderExplain();
}

async function ensureConfig() {
  try {
    const res = await fetch('/api/config', { cache: 'no-store' });
    if (!res.ok) throw new Error('bad status');
    const cfg = await res.json();
    state.models = cfg.models || [];
    state.model = cfg.defaultModel || state.model;
    el.modelSelect.innerHTML = '';
    for (const m of state.models) {
      const opt = document.createElement('option');
      opt.value = m.id;
      opt.textContent = m.label;
      el.modelSelect.appendChild(opt);
    }
    el.modelSelect.value = state.model;
    state.modelLabel = labelForModel(state.model);
    state.configLoaded = true;
    return true;
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------ QR code */
function renderQrcode(qr) {
  if (!el.qrEnabled) return;
  el.qrEnabled.checked = Boolean(qr.enabled);
  if (document.activeElement !== el.qrCaption) el.qrCaption.value = qr.caption || '';
  if (qr.url) {
    el.qrPreview.src = qr.url;
    el.qrPreview.hidden = false;
  }
  el.qrMeta.textContent = qr.enabled ? '大屏右上角 · 已显示' : '已隐藏';
}

async function loadQrcode() {
  try {
    const res = await fetch('/api/qrcode', { cache: 'no-store' });
    if (!res.ok) return;
    renderQrcode(await res.json());
  } catch { /* 服务未就绪 */ }
}

async function saveQrcode(patch, okMessage) {
  try {
    const res = await fetch('/api/qrcode', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) {
      toast(data.error || '二维码保存失败', 'error', 5000);
      await loadQrcode();
      return;
    }
    renderQrcode(data);
    toast(okMessage, 'info', 2600);
  } catch {
    toast('无法连接本地服务，二维码未保存', 'error', 5000);
  }
}

function onQrFileChange() {
  const file = el.qrFile.files && el.qrFile.files[0];
  if (!file) return;
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
    toast('仅支持 PNG / JPG / WebP 图片', 'error', 5000);
    el.qrFile.value = '';
    return;
  }
  if (file.size > 6 * 1024 * 1024) {
    toast('图片超过 6MB，请压缩后再上传', 'error', 5000);
    el.qrFile.value = '';
    return;
  }
  const reader = new FileReader();
  reader.onerror = () => { toast('读取图片失败', 'error', 5000); el.qrFile.value = ''; };
  reader.onload = () => {
    void saveQrcode({ image: String(reader.result || ''), enabled: true }, '二维码已更新并同步到大屏');
    el.qrFile.value = '';
  };
  reader.readAsDataURL(file);
}

/* ------------------------------------------------------- 术语与文档（知识库） */
const KB_TEXT_TYPES = ['.txt', '.md', '.csv'];

function parseHotwords(text) {
  return String(text || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
}

function parseAliases(text) {
  const out = {};
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = line.match(/^\s*(.+?)\s*(?:=|＝|->|→|=>)\s*(.+?)\s*$/);
    if (!m) continue;
    const wrong = m[1].trim();
    const right = m[2].trim();
    if (wrong && right && wrong !== right) out[wrong] = right;
  }
  return out;
}

function parseGlossary(text) {
  const out = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = line.match(/^\s*(.+?)\s*[：:]\s*(.+?)\s*$/);
    if (!m) continue;
    const term = m[1].trim();
    const definition = m[2].trim();
    if (term && definition) out.push({ term, definition });
  }
  return out;
}

function formatAliases(aliases) {
  return Object.entries(aliases || {}).map(([w, r]) => `${w}=${r}`).join('\n');
}

function formatGlossary(glossary) {
  return (glossary || []).map((g) => `${g.term}：${g.definition}`).join('\n');
}

function setKbStatus(text, dirty = false) {
  if (!el.kbStatus) return;
  el.kbStatus.textContent = text;
  el.kbStatus.classList.toggle('is-dirty', Boolean(dirty));
}

function renderKnowledge(k) {
  if (!el.kbHotwords) return;
  el.kbHotwords.value = (k.hotwords || []).join('\n');
  el.kbAliases.value = formatAliases(k.aliases);
  el.kbGlossary.value = formatGlossary(k.glossary);
  el.kbContext.value = k.context || '';
  const n = (k.hotwords || []).length;
  const a = Object.keys(k.aliases || {}).length;
  const g = (k.glossary || []).length;
  el.kbMeta.textContent = `热词 ${n} · 纠错 ${a} · 名词 ${g}`;
  setKbStatus(k.updatedAt ? '已保存到后台' : '尚未配置');
}

async function loadKnowledge() {
  try {
    const res = await fetch('/api/knowledge', { cache: 'no-store' });
    if (!res.ok) return;
    renderKnowledge(await res.json());
  } catch { /* 服务未就绪 */ }
}

function collectKnowledge() {
  return {
    hotwords: parseHotwords(el.kbHotwords.value),
    aliases: parseAliases(el.kbAliases.value),
    glossary: parseGlossary(el.kbGlossary.value),
    context: el.kbContext.value.trim(),
  };
}

async function saveKnowledge() {
  const payload = collectKnowledge();
  el.kbSave.disabled = true;
  setKbStatus('保存中…');
  try {
    const res = await fetch('/api/knowledge', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) {
      toast(data.error || '词表保存失败', 'error', 5000);
      setKbStatus('保存失败', true);
      return;
    }
    renderKnowledge(data);
    toast('词表已保存：名词解释与纠错立即生效，识别热词下次开始捕获时生效', 'info', 4200);
  } catch {
    toast('无法连接本地服务，词表未保存', 'error', 5000);
    setKbStatus('保存失败', true);
  } finally {
    el.kbSave.disabled = false;
  }
}

function mergeExtracted(candidate) {
  const cur = collectKnowledge();
  const hotwords = [...new Set([...cur.hotwords, ...(candidate.hotwords || [])])];
  const aliases = { ...cur.aliases, ...(candidate.aliases || {}) };
  const seen = new Set(cur.glossary.map((g) => g.term.toLowerCase()));
  const glossary = [...cur.glossary];
  for (const g of candidate.glossary || []) {
    const key = String(g.term || '').toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    glossary.push({ term: g.term, definition: g.definition });
  }
  el.kbHotwords.value = hotwords.join('\n');
  el.kbAliases.value = formatAliases(aliases);
  el.kbGlossary.value = formatGlossary(glossary);
  if (candidate.context) el.kbContext.value = candidate.context;
  return { hotwords: hotwords.length, aliases: Object.keys(aliases).length, glossary: glossary.length };
}

async function extractKnowledge() {
  const text = el.kbDocText.value.trim();
  if (!text) {
    toast('请先上传文档或粘贴文本', 'warn', 4000);
    return;
  }
  el.kbExtract.disabled = true;
  setKbStatus('正在智能提取…');
  try {
    const res = await fetch('/api/knowledge/extract', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) {
      toast(data.error || '智能提取失败，可手动填写后保存', 'error', 5000);
      setKbStatus('提取失败，可手动填写', true);
      return;
    }
    const counts = mergeExtracted(data.candidate || {});
    setKbStatus('已提取，请确认后保存', true);
    toast(`提取完成：热词 ${counts.hotwords} · 纠错 ${counts.aliases} · 名词 ${counts.glossary}，确认后点「保存到后台」`, 'info', 5000);
  } catch {
    toast('无法连接本地服务，提取失败', 'error', 5000);
    setKbStatus('提取失败，可手动填写', true);
  } finally {
    el.kbExtract.disabled = false;
  }
}

function onKbFileChange() {
  const file = el.kbFile.files && el.kbFile.files[0];
  if (!file) return;
  const ext = file.name.slice(file.name.lastIndexOf('.')).toLowerCase();
  if (!KB_TEXT_TYPES.includes(ext)) {
    toast('仅支持 .txt / .md / .csv 文本文件，Word 请先另存为 txt', 'error', 5000);
    el.kbFile.value = '';
    return;
  }
  if (file.size > 2 * 1024 * 1024) {
    toast('文件超过 2MB，请精简后再上传', 'error', 5000);
    el.kbFile.value = '';
    return;
  }
  const reader = new FileReader();
  reader.onerror = () => { toast('读取文件失败', 'error', 5000); el.kbFile.value = ''; };
  reader.onload = () => {
    el.kbDocText.value = String(reader.result || '');
    el.kbFileName.textContent = `${file.name} · ${(file.size / 1024).toFixed(1)} KB`;
    el.kbFile.value = '';
    void extractKnowledge();
  };
  reader.readAsText(file, 'utf-8');
}

function markKbDirty() {
  if (!el.kbStatus) return;
  setKbStatus('有未保存的修改', true);
}

/* ------------------------------------------------------------ 环境体检 */
function runEnvironmentCheck() {
  const ua = navigator.userAgent || '';
  const isChromium = /Chrome|Chromium|Edg/i.test(ua) && !/DingTalk|Feishu|Lark|WeChat|QQBrowser/i.test(ua);
  const canCapture = Boolean(navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia);
  if (!canCapture) {
    showAlert(
      'error',
      '当前浏览器无法捕获系统音频',
      '请用 Chrome 或 Edge 直接打开 http://127.0.0.1:3000 ，不要在内嵌预览窗口里操作；否则只能使用「演示模式」。',
      'env_browser',
    );
    return;
  }
  if (!isChromium) {
    showAlert(
      'warn',
      '建议用 Chrome / Edge 打开导播台',
      '当前窗口可能无法稳定捕获系统音频，也可能在后台被节流导致「本地服务连接中断」误报。请复制 http://127.0.0.1:3000 到 Chrome 或 Edge 打开。',
      'env_browser',
    );
  }
  const narrow = () => {
    if (window.innerWidth < 1100) {
      showAlert('warn', '导播台窗口偏窄', '当前宽度下布局会切换为单列，建议把窗口拉宽到 1280 以上，或把副屏大屏拖到另一块屏幕。', 'env_narrow');
    } else if (state.alertCode === 'env_narrow') {
      clearAlert('env_narrow');
    }
  };
  narrow();
  window.addEventListener('resize', narrow);
}

async function onStart() {
  if (state.acquiring || !['idle', 'stopped'].includes(state.phase)) return;
  if (!state.configLoaded) {
    const ok = await ensureConfig();
    if (!ok) {
      showAlert('error', '无法连接本地服务', '请确认终端中的服务已启动（npm start），然后刷新本页面。');
      return;
    }
  }
  const source = state.source;

  cleanupAudio();
  resetRunState();
  state.acquiring = true;
  state.phase = 'idle';
  state.serverState = 'idle';
  state.controlQueue = [];
  state.pendingStart = null;
  clearAlert();
  renderAll();

  let stream = null;
  try {
    if (source === 'display') stream = await acquireDisplay();
    else if (source === 'mic') stream = await acquireMic();
  } catch (err) {
    state.acquiring = false;
    showAlert('error', '无法获取音频源', mediaErrorText(err));
    renderAll();
    return;
  }
  if (source !== 'demo' && !stream) {
    state.acquiring = false;
    renderAll();
    return;
  }

  state.acquiring = false;
  ensureSid();
  state.source = source;
  state.lastServerMsg = Date.now();
  state.wsManualClose = false;
  state.wsReconnectAttempt = 0;

  try {
    if (source !== 'demo') {
      await setupAudio(stream);
    }
  } catch (err) {
    cleanupAudio();
    try { stream?.getTracks().forEach((t) => t.stop()); } catch { /* ignore */ }
    showAlert('error', '音频处理初始化失败', `${mediaErrorText(err)} 建议使用最新版 Chrome / Edge，并允许音频自动播放后重试。`);
    renderAll();
    return;
  }

  state.phase = 'connecting';
  state.serverState = 'connecting';
  state.asr = { state: 'connecting', attempt: 0, reconnects: 0 };
  state.awaitingFreshStart = true;
  state.lastAudibleAt = Date.now();
  const startMsg = { type: 'start', source };
  renderAll();

  if (state.wsOpen && state.ws && state.ws.readyState === WebSocket.OPEN) {
    // Send `start` before letting any PCM frames onto the wire, otherwise the
    // first words can arrive while the server still considers the run stopped.
    wsSendRaw(state.ws, JSON.stringify(startMsg));
    state.pendingStart = null;
    if (source !== 'demo' && state.audio.worklet) state.audio.sending = true;
  } else {
    state.pendingStart = startMsg;
    if (source !== 'demo' && state.audio.worklet) state.audio.sending = true;
    if (state.ws && state.ws.readyState === WebSocket.CONNECTING) {
      // onopen will deliver pendingStart before flushing buffered audio
    } else {
      const old = state.ws;
      state.ws = null;
      state.wsOpen = false;
      try { old?.close(); } catch { /* ignore */ }
      connectWS(false);
    }
  }
  ensureWatchdog();
  startStopGuard(false);
  renderStatus();
  renderButtons();
}

function onPauseResume() {
  if (state.phase === 'listening' || state.phase === 'connecting') {
    state.phase = 'pausing';
    state.audio.sending = false;
    state.pendingChunks = [];
    sendControl({ type: 'pause' });
    renderStatus();
    renderButtons();
    renderMascot();
  } else if (state.phase === 'paused') {
    state.phase = 'resuming';
    state.targetLevel = 0;
    state.lastAudibleAt = Date.now();
    if (state.source !== 'demo' && state.audio.worklet) state.audio.sending = true;
    sendControl({ type: 'resume' });
    renderStatus();
    renderButtons();
    renderMascot();
  }
}

function onStop() {
  if (!isCapturePhase() || state.phase === 'stopping' || state.phase === 'stopped') return;
  state.phase = 'stopping';
  state.audio.sending = false;
  state.targetLevel = 0;
  state.pendingChunks = [];
  state.speaking = false;
  sendControl({ type: 'stop' });
  cleanupAudio();
  renderStatus();
  renderButtons();
  renderMascot();
  renderAnalysis(false);
  if (!state.transcript.length) renderEmptyState();
  startStopGuard(true);
}

function onClear() {
  // Keep the session and socket alive so the display window follows along.
  cleanupAudio();
  resetRunState();
  clearTimeout(state.stopTimer);
  state.stopTimer = null;
  state.pendingStart = null;
  state.pendingChunks = [];
  state.controlQueue = [];
  state.acquiring = false;
  state.phase = 'idle';
  state.serverState = 'idle';
  state.speaking = false;
  clearAlert();
  sendControl({ type: 'reset' });
  renderAll();
}

function startStopGuard(enable) {
  clearTimeout(state.stopTimer);
  state.stopTimer = null;
  if (!enable) return;
  state.stopTimer = setTimeout(() => {
    state.stopTimer = null;
    if (state.phase === 'stopping') {
      cleanupAudio();
      resetRunState();
      state.phase = 'idle';
      state.serverState = 'idle';
      state.awaitingFreshStart = false;
      sendControl({ type: 'reset' });
      showAlert('error', '收尾超时，已重置为待机', '本地服务可能没有响应停止指令，请确认终端里的服务仍在运行后重新开始。');
      renderAll();
    }
  }, 10000);
}

function ensureWatchdog() {
  clearInterval(state.watchdogTimer);
  if (!state.visibilityBound) {
    state.visibilityBound = true;
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) return;
      state.lastServerMsg = Date.now();
      if (isCapturePhase() && !state.wsOpen && !state.wsReconnectTimer && !state.wsManualClose) connectWS(true);
    });
  }
  state.watchdogTimer = setInterval(() => {
    if (!isCapturePhase()) {
      if (state.alertCode === 'silence') clearAlert('silence');
      return;
    }
    if (state.alertCode === 'silence' && state.phase !== 'listening') clearAlert('silence');
    // 标签页在后台时浏览器会节流/冻结定时器，此时不判心跳超时，回到前台再检查。
    if (document.hidden) return;
    if (state.wsOpen && Date.now() - state.lastServerMsg > 15000) {
      forceReconnect('服务心跳超时');
      return;
    }
    const ctx = state.audio.ctx;
    if (ctx && ctx.state === 'suspended' && state.phase === 'listening' && state.audio.sending) {
      ctx.resume().catch(() => {});
      if (Date.now() - state.lastCtxWarn > 20000) {
        state.lastCtxWarn = Date.now();
        showAlert('warn', '音频处理被浏览器挂起', '正在自动恢复音频处理，请保持本页面处于打开状态。', 'ctx_suspended');
      }
    }
    // Silent-input detector: bytes are flowing, but the captured audio is all silence.
    if (state.phase === 'listening' && state.source !== 'demo' && state.audio.worklet && state.audio.sending) {
      if (Date.now() - state.lastAudibleAt > 4000) {
        const silentMsg = state.source === 'mic'
          ? '当前麦克风没有收到任何声音。如果你戴着耳机说话，请确认音源选的是「麦克风」而不是「系统音频」，并在音源右侧的下拉里选「耳机（Beats Solo³）」；同时检查耳机麦克风是否被物理静音。你可以观察「输入」电平条是否随说话跳动，或先用「演示模式」验证链路。'
          : '请在共享弹窗里勾选「分享系统音频」并选择「整个屏幕」（Windows 选窗口/标签页通常没有系统声）；确认系统音量未静音且确实在播放声音。如果你戴着耳机对着麦克风说话，请把音源切到「麦克风」——系统音频只录电脑播放出来的声音。如果本页开在内嵌预览窗口里，请改用 Chrome 或 Edge 直接打开 http://127.0.0.1:3000 。';
        showAlert('warn', '没有检测到声音：当前捕获到的音频是静音', silentMsg, 'silence');
      } else if (state.alertCode === 'silence') {
        clearAlert('silence');
      }
    }
  }, 1000);
}

/* ------------------------------------------------------------ server events */
function handleServerMessage(msg) {
  switch (msg.type) {
    case 'snapshot':
      applySnapshot(msg);
      break;
    case 'reset':
      handleReset(msg);
      break;
    case 'status':
      applyServerStatus(msg);
      break;
    case 'transcript.partial':
      state.partial = msg.text || '';
      updatePartialDom(state.partial);
      updateStats();
      break;
    case 'transcript.final':
      if (msg.segment && !state.transcript.some((s) => s.id === msg.segment.id)) {
        state.transcript.push(msg.segment);
        state.partial = '';
        appendFinalDom(msg.segment);
      }
      break;
    case 'speech':
      state.speaking = Boolean(msg.speaking);
      renderMascot();
      break;
    case 'analysis.status':
      applyAnalysisStatus(msg);
      break;
    case 'analysis.update':
      state.analysis = msg.analysis;
      state.analysisMeta = msg.meta;
      state.analysisStatus = 'done';
      state.analysisError = '';
      renderAnalysis(true);
      break;
    case 'model.changed':
      state.model = msg.model;
      state.modelLabel = msg.modelLabel || labelForModel(msg.model);
      syncModelSelect();
      toast(`分析模型已切换为 ${state.modelLabel}${state.transcript.length ? '，正在重新分析' : ''}`, 'info');
      if (!state.analysis) renderAnalysis(false);
      break;
    case 'explain.status':
      if (msg.status === 'thinking') {
        state.explain = { status: 'thinking', term: msg.term };
        renderExplain();
      }
      break;
    case 'explain.result':
      clearTimeout(state.explainTimer);
      state.explain = { status: 'done', ...msg };
      renderExplain();
      toast(`「${msg.term}」的解释已生成`, 'ok');
      break;
    case 'explain.error':
      clearTimeout(state.explainTimer);
      state.explain = { status: 'error', term: msg.term, message: msg.message };
      renderExplain();
      break;
    case 'notice':
      handleNotice(msg);
      break;
    case 'heartbeat':
      // lastServerMsg is already refreshed for any message
      break;
    default:
      break;
  }
}

function handleReset(msg) {
  state.awaitingFreshStart = false;
  if (msg.state === 'idle') {
    cleanupAudio();
    resetRunState();
    clearTimeout(state.stopTimer);
    state.stopTimer = null;
    state.phase = 'idle';
    state.serverState = 'idle';
    state.speaking = false;
    renderAll();
    return;
  }
  // A fresh run started on this session (usually initiated by this console).
  state.serverState = msg.state;
  if (msg.source) state.source = msg.source;
  if (msg.model) {
    state.model = msg.model;
    state.modelLabel = msg.modelLabel || labelForModel(msg.model);
    syncModelSelect();
  }
  if (!['connecting', 'resuming', 'listening'].includes(state.phase)) {
    state.phase = 'connecting';
  }
  renderStatus();
  renderButtons();
  renderMascot();
}

function applySnapshot(msg) {
  if (state.awaitingFreshStart) return;
  const localPhase = state.phase;
  if (msg.state === 'idle' && localPhase !== 'idle' && localPhase !== 'stopped') {
    // Stale snapshot arriving before the server processed our pending `start`.
    return;
  }
  let next = msg.state;
  if (localPhase === 'stopping' && ['listening', 'connecting', 'paused'].includes(next)) next = 'stopping';
  if (localPhase === 'pausing' && ['listening', 'connecting'].includes(next)) next = 'pausing';

  state.serverState = msg.state;
  if (msg.source) state.source = msg.source;
  if (msg.model) state.model = msg.model;
  state.modelLabel = msg.modelLabel || labelForModel(state.model);
  syncModelSelect();

  state.transcript = Array.isArray(msg.transcript) ? msg.transcript : [];
  state.partial = msg.partial || '';
  state.analysis = msg.analysis || null;
  state.analysisMeta = msg.analysisMeta || null;
  state.analysisStatus = msg.analysisStatus || (state.analysis ? 'done' : 'idle');
  state.analysisError = msg.analysisError || '';
  state.asr = msg.asr || { state: 'idle' };
  state.speaking = Boolean(msg.speaking);
  state.seenTerms = new Set((state.analysis?.terms || []).map((t) => String(t.term || '').toLowerCase()));

  if (next === 'listening') state.audio.sending = Boolean(state.audio.worklet);
  else if (next === 'paused' || next === 'stopped' || next === 'stopping') state.audio.sending = false;

  state.phase = next;
  if (state.phase !== 'stopping' && state.phase !== 'stopped') startStopGuard(false);
  if (state.phase === 'stopped') startStopGuard(false);

  renderAll();
}

function applyServerStatus(msg) {
  const prev = state.phase;
  state.serverState = msg.state;
  if (msg.source) state.source = msg.source;
  if (msg.asr) state.asr = msg.asr;

  switch (msg.state) {
    case 'connecting':
      state.phase = prev === 'resuming' ? 'resuming' : 'connecting';
      break;
    case 'listening':
      state.phase = 'listening';
      if (state.source !== 'demo' && state.audio.worklet) state.audio.sending = true;
      startStopGuard(false);
      break;
    case 'paused':
      state.phase = 'paused';
      state.audio.sending = false;
      state.pendingChunks = [];
      state.speaking = false;
      state.partial = '';
      if (el.transcript.querySelector('.partial-line')) updatePartialDom('');
      break;
    case 'stopping':
      state.phase = 'stopping';
      break;
    case 'stopped':
      state.phase = 'stopped';
      state.audio.sending = false;
      state.pendingChunks = [];
      state.pendingStart = null;
      state.speaking = false;
      startStopGuard(false);
      break;
    default:
      break;
  }
  if (prev !== state.phase) onPhaseChanged(prev);
  renderStatus();
  renderButtons();
  renderMascot();
}

function onPhaseChanged(prev) {
  if (state.transcript.length === 0) renderEmptyState();
  if (state.phase === 'listening' && prev !== 'listening') {
    // Nothing else; pill refresh below.
  }
  renderAnalysis(false);
}

function applyAnalysisStatus(msg) {
  state.analysisStatus = msg.status;
  if (msg.status === 'thinking') {
    state.analysisError = '';
    el.summaryCard.classList.add('thinking');
    if (!state.analysis) el.summarySkeleton.hidden = false;
  } else if (msg.status === 'done') {
    state.analysisError = '';
    el.summaryCard.classList.remove('thinking');
    el.summarySkeleton.hidden = true;
  } else if (msg.status === 'error') {
    state.analysisError = msg.message || '分析服务暂时失败，已保留上一次结果，正在自动重试';
    el.summaryCard.classList.remove('thinking');
    el.summarySkeleton.hidden = true;
    if (msg.retrying === false) toast(msg.message || '分析服务多次重试仍未成功', 'error', 5000);
  }
  updateAnalysisPill();
  el.analyzeNow.disabled = !state.transcript.length || state.analysisStatus === 'thinking' || state.phase === 'stopping';
  if (!state.analysis) {
    el.summaryText.textContent = state.analysisStatus === 'thinking' && state.transcript.length
      ? 'AI 正在阅读这段讲话，马上给出摘要…'
      : '开始讲话后，AI 会把零散的口语实时整理成一段清晰摘要。';
    el.summaryMeta.textContent = state.analysisStatus === 'thinking' ? '分析中…' : '—';
  }
}

function handleNotice(msg) {
  switch (msg.code) {
    case 'asr_recovered':
      if (state.alertCode === 'provider_error') clearAlert('provider_error');
      toast(msg.message || '识别连接已自动恢复，转写继续', 'ok', 4200);
      break;
    case 'provider_error':
      showAlert('warn', '识别服务波动，正在自动恢复', `${msg.message || '识别服务返回异常'}${msg.detail ? `（${msg.detail}）` : ''}`, 'provider_error');
      break;
    case 'item_failed':
      toast(msg.message || '有一小段语音识别失败，已自动跳过', 'warn');
      break;
    case 'asr_fatal':
      showAlert('error', '语音识别已停止', `${msg.message || '识别服务配置异常'}${msg.detail ? `（${msg.detail}）` : ''}`, 'asr_fatal');
      break;
    default:
      toast(msg.message || '', msg.level || 'info');
      break;
  }
}

/* --------------------------------------------------------------- rendering */
function renderAll() {
  renderStatus();
  renderButtons();
  renderMascot();
  renderNet(state.wsOpen);
  renderTranscriptFull();
  renderAnalysis(false);
  renderExplain();
}

function renderStatus() {
  const phase = state.phase;
  el.statePill.dataset.state = phase;
  el.stateText.textContent = PHASE_LABEL[phase] || phase;
  el.sourcePill.dataset.source = state.source;
  el.sourceText.textContent = SOURCE_LABEL[state.source] || state.source;

  // source tabs
  for (const btn of el.sourceTabs.querySelectorAll('button')) {
    const active = btn.dataset.source === state.source;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', active ? 'true' : 'false');
    btn.disabled = state.acquiring || isCapturePhase();
  }

  if (el.micSelect) {
    el.micSelect.hidden = state.source !== 'mic' || el.micSelect.options.length <= 1;
    el.micSelect.disabled = state.acquiring || isCapturePhase();
  }

  // panel sub
  if (state.acquiring) el.panelSub.textContent = '等待授权音频源…';
  else if (phase === 'idle') el.panelSub.textContent = '等待开始';
  else if (phase === 'connecting') el.panelSub.textContent = '正在接通识别服务…';
  else if (phase === 'listening') el.panelSub.textContent = state.source === 'demo' ? '演示模式 · 模拟演讲' : '实时字幕流 · 自动分段';
  else if (phase === 'pausing') el.panelSub.textContent = '正在暂停并收尾当前语音…';
  else if (phase === 'paused') el.panelSub.textContent = '已暂停 · 可随时继续';
  else if (phase === 'resuming') el.panelSub.textContent = '正在恢复识别连接…';
  else if (phase === 'stopping') el.panelSub.textContent = '正在收尾最后一句…';
  else if (phase === 'stopped') el.panelSub.textContent = `已结束 · 共 ${state.transcript.length} 段`;
  el.panelSub.title = el.panelSub.textContent;

  // asr meter
  let cls = '';
  let text = '识别链路未连接';
  const asr = state.asr || {};
  if (state.acquiring) {
    cls = 'warn';
    text = '等待音频授权…';
  } else if (state.source === 'demo' && phase !== 'idle') {
    cls = phase === 'paused' || phase === 'stopping' ? 'warn' : 'ok';
    text = phase === 'paused' ? '演示已暂停' : phase === 'stopped' ? '演示已结束 · 结果保留' : phase === 'stopping' ? '演示正在收尾…' : '演示模式 · 模拟字幕流';
  } else if (phase === 'idle') {
    text = '识别链路未连接';
  } else if (phase === 'paused') {
    cls = 'warn';
    text = '已暂停 · 识别已安全收尾';
  } else if (phase === 'stopped') {
    cls = 'ok';
    text = '识别已结束 · 结果保留';
  } else if (phase === 'stopping') {
    cls = 'warn';
    text = '正在收尾最后一句…';
  } else if (phase === 'pausing') {
    cls = 'warn';
    text = '正在暂停…';
  } else if (phase === 'resuming') {
    cls = 'warn';
    text = '正在恢复识别连接…';
  } else if (asr.state === 'ready') {
    cls = 'ok';
    text = `识别链路正常${asr.reconnects ? ` · 已自动恢复 ${asr.reconnects} 次` : ''}`;
  } else if (asr.state === 'reconnecting') {
    cls = 'warn';
    text = `识别服务重连中（第 ${asr.attempt || 1} 次）`;
  } else if (asr.state === 'connecting') {
    cls = 'warn';
    text = '正在连接识别服务…';
  } else if (asr.state === 'fatal') {
    cls = 'bad';
    text = '识别服务异常';
  }
  el.asrMeter.className = `asr-meter ${cls}`;
  el.asrStateText.textContent = text;

  // analysis pill
  updateAnalysisPill();
  el.analyzeNow.disabled = !state.transcript.length || state.analysisStatus === 'thinking' || state.phase === 'stopping';

  // hint
  el.dockHint.textContent = hintText();
  renderNet(state.wsOpen);
}

function hintText() {
  const p = state.phase;
  if (state.acquiring) return '请在弹出的窗口中选择要共享的屏幕或标签页，并勾选「分享系统音频」';
  if (p === 'idle' || p === 'stopped') {
    if (state.source === 'demo') return '无需麦克风：自动播放一段模拟演讲，完整体验转写、知识点、金句与名词解释';
    if (state.source === 'mic') return '点击「开始捕获」并允许麦克风权限，适合线下会场直接拾音';
    return '先点「开始捕获」→ 选择「整个屏幕 / 标签页」→ 勾选「分享系统音频」';
  }
  if (p === 'listening') return '正在实时转写 · 可切到 PPT 全屏，本页会在后台持续聆听与分析';
  if (p === 'paused') return '已安全暂停，识别缓冲已收尾；点击「继续」会开启新的识别连接';
  if (p === 'connecting' || p === 'resuming') return '正在接通识别服务，期间的音频会自动缓存并补送';
  if (p === 'pausing') return '正在收尾当前这句话，随后进入暂停状态';
  if (p === 'stopping' || p === 'stopped') return '正在补全最后一句并生成最终分析，结果会保留在当前页面';
  return '';
}

function renderButtons() {
  const p = state.phase;
  const capturing = isCapturePhase(p);
  const startEnabled = !state.acquiring && (p === 'idle' || p === 'stopped');
  el.startBtn.disabled = !startEnabled;
  el.startLabel.textContent = state.acquiring
    ? '等待音频授权…'
    : p === 'stopped'
      ? '重新开始'
      : state.source === 'demo'
        ? '开始演示'
        : '开始捕获';

  const pauseEnabled = !state.acquiring && ['connecting', 'listening', 'paused'].includes(p);
  el.pauseBtn.disabled = !pauseEnabled;
  el.pauseBtn.classList.toggle('resume', p === 'paused');
  el.pauseBtn.textContent = p === 'pausing' ? '暂停中…' : p === 'resuming' ? '恢复中…' : p === 'paused' ? '继续' : '暂停';

  const stopEnabled = !state.acquiring && capturing && p !== 'stopping';
  el.stopBtn.disabled = !stopEnabled;
  el.stopBtn.textContent = p === 'stopping' ? '收尾中…' : '停止';
  el.clearBtn.disabled = state.acquiring;
}

function renderNet(online) {
  const reconnecting = isCapturePhase() && !online && (state.wsReconnectAttempt > 0 || Boolean(state.wsReconnectTimer));
  el.netBadge.classList.toggle('bad', reconnecting);
  el.netText.textContent = reconnecting ? '本地服务重连中…' : '本地服务在线';
}

function renderMascot() {
  const p = state.phase;
  let cls = 'mascot';
  let title = '京小博待命中';
  let hint = '点击下方「开始捕获」，选择屏幕或麦克风';
  if (state.acquiring) {
    cls += ' is-thinking';
    title = '京小博正在找声音…';
    hint = '请在浏览器弹窗中完成共享授权';
  } else if (p === 'idle') {
    title = '京小博待命中';
    hint = state.source === 'demo'
      ? '点击「开始演示」，看 AI 如何边听边懂'
      : state.source === 'mic'
        ? (state.micLabel ? `当前麦克风：${state.micLabel}` : '将使用系统默认麦克风；佩戴耳机说话请确认已选对输入设备')
        : '点击下方「开始捕获」，选择屏幕或麦克风';
  } else if (p === 'connecting' || p === 'resuming') {
    cls += ' is-thinking';
    title = '京小博正在接通耳朵…';
    hint = '正在连接实时识别服务，接通后自动补送缓存音频';
  } else if (p === 'listening') {
    cls += ' is-listening';
    if (state.source === 'demo') {
      cls += state.speaking ? ' is-speaking' : '';
      title = state.speaking ? '演示模式：模拟演讲进行中' : '演示模式：准备下一句…';
      hint = '自动播放模拟演讲，完整体验转写、分析、金句与名词解释';
    } else if (state.speaking) {
      cls += ' is-speaking';
      title = '京小博正在听：有人说话';
      hint = '实时字幕滚动中，段落结束后自动刷新右侧分析';
    } else {
      title = '京小博在听，等你开口';
      hint = '已连接实时识别，支持长时间连续转写';
    }
  } else if (p === 'pausing') {
    cls += ' is-thinking';
    title = '正在暂停…';
    hint = '收尾当前这句话后进入暂停状态';
  } else if (p === 'paused') {
    cls += ' is-paused';
    title = '已暂停';
    hint = '当前识别已安全收尾，点击「继续」或「停止」';
  } else if (p === 'stopping') {
    cls += ' is-thinking';
    title = '正在收尾…';
    hint = '补全最后一句，随后生成最终分析';
  } else if (p === 'stopped') {
    cls += ' is-paused';
    title = '本次听记已结束';
    hint = state.transcript.length ? '右侧为最终分析结果，可「重新开始」或「清空」' : '没有识别到有效语音，可调整音源后重试';
  }
  el.mascot.className = cls;
  el.speakerTitle.textContent = title;
  el.speakerHint.textContent = hint;
}

function updateAnalysisPill() {
  const st = state.analysisStatus;
  const meta = state.analysisMeta;
  let text = '等待分析';
  if (st === 'thinking') text = 'AI 提炼中…';
  else if (st === 'done') {
    text = '已更新';
    if (meta?.elapsedMs) text += ` · ${(meta.elapsedMs / 1000).toFixed(1)}s`;
  } else if (st === 'error') text = '分析重试中，保留上次结果';
  el.analysisPill.className = `analysis-pill ${st}`;
  el.analysisPillText.textContent = text;
  el.analysisPill.title = st === 'error' ? state.analysisError : '';
}

function updateStats() {
  const len = state.transcript.reduce((n, s) => n + (s.text?.length || 0), 0) + (state.partial?.length || 0);
  el.charCount.textContent = `${len} 字`;
  el.segCount.textContent = `${state.transcript.length} 段`;
}

/* ------------------------------------------------------------- transcript */
function nearBottom() {
  const box = el.transcript;
  return box.scrollHeight - box.scrollTop - box.clientHeight < 100;
}
function scrollToBottom(instant) {
  if (instant) el.transcript.scrollTop = el.transcript.scrollHeight;
  else el.transcript.scrollTo({ top: el.transcript.scrollHeight, behavior: 'smooth' });
  el.jumpBottom.hidden = true;
}
function updateJump() {
  const box = el.transcript;
  const overflow = box.scrollHeight - box.clientHeight > 40;
  el.jumpBottom.hidden = !overflow || nearBottom();
}

function emptyStateContent() {
  const p = state.phase;
  if (state.acquiring) {
    return {
      title: '请在弹窗中选择音频来源…',
      desc: '屏幕共享请选择「整个屏幕」或「标签页」，并勾选「分享系统音频 / 同时分享标签页音频」。',
      steps: false,
    };
  }
  if (p === 'connecting' || p === 'resuming') {
    return { title: '正在接通识别服务…', desc: '通常 1 秒内完成；接通前的声音会自动缓存并补送，不会丢字。', steps: false };
  }
  if (p === 'listening') {
    return {
      title: state.source === 'demo' ? '演示即将开始，第一句马上就来…' : '京小博已就位，正在聆听…',
      desc: state.source === 'demo'
        ? '一段模拟演讲会自动播放，右侧知识点、金句和 PTP 名词卡会随讲话自动刷新。'
        : '开口说话约 1–2 秒后开始出字；每段结束后，右侧会自动刷新摘要、知识点、金句与名词解释。',
      steps: false,
    };
  }
  if (p === 'paused') return { title: '已暂停', desc: '当前识别已安全收尾。点击下方「继续」恢复转写，或点击「停止」结束并生成最终分析。', steps: false };
  if (p === 'stopping') return { title: '正在收尾最后一句…', desc: '正在等待识别服务返回最终文本并生成终版分析，请稍候。', steps: false };
  if (p === 'stopped') return { title: '本次没有识别到有效语音', desc: '请检查共享屏幕时是否勾选了「分享系统音频」，或换用麦克风 / 演示模式重试。', steps: false };

  // idle
  if (state.source === 'demo') {
    return {
      title: '点击「开始演示」，看 AI 如何边听边懂',
      desc: '无需麦克风或屏幕共享：一段京博风格的模拟演讲会自动播放，完整演示实时转写、3 条知识点、金句与 PTP 名词解释卡。',
      steps: true,
      customSteps: [
        ['01', '点击开始演示', '自动播放约 40 秒模拟演讲'],
        ['02', '看转写滚动', '像现场字幕一样逐句出现'],
        ['03', '看右侧翻牌', '摘要、知识点、金句、名词卡自动更新'],
      ],
    };
  }
  if (state.source === 'mic') {
    return {
      title: '用麦克风直接听现场',
      desc: '适合线下会场或测试：点击「开始捕获」并允许麦克风权限，浏览器会自动降噪并转为 16kHz 单声道音频送给识别引擎。',
      steps: true,
    };
  }
  return {
    title: '准备好让京小博开始听了吗？',
    desc: '选择「系统音频」可以捕获 PPT 演示、视频会议或播放页面的声音；页面会实时转写，并把知识点、金句和名词解释送上右侧大屏。',
    steps: true,
  };
}

function renderEmptyState() {
  const info = emptyStateContent();
  const steps = info.customSteps || [
    ['01', '开始捕获', '选择屏幕、标签页或麦克风'],
    ['02', '勾选系统音频', '共享弹窗底部勾选「分享系统音频」'],
    ['03', '开口说话', '约 1–2 秒出字，段落结束自动分析'],
  ];
  const wrap = document.createElement('div');
  wrap.className = 'empty-state';
  const visual = document.createElement('div');
  visual.className = 'empty-visual';
  visual.innerHTML = '<span class="ring"></span><span class="ring r2"></span><div class="orb">听</div>';
  wrap.appendChild(visual);

  const h3 = document.createElement('h3');
  h3.textContent = info.title;
  wrap.appendChild(h3);
  const p = document.createElement('p');
  p.textContent = info.desc;
  wrap.appendChild(p);

  if (info.steps) {
    const grid = document.createElement('div');
    grid.className = 'steps';
    for (const [num, strong, small] of steps) {
      const step = document.createElement('div');
      step.className = 'step';
      const b = document.createElement('b');
      b.textContent = num;
      const box = document.createElement('span');
      const st = document.createElement('strong');
      st.textContent = strong;
      const sm = document.createElement('small');
      sm.textContent = small;
      box.append(st, sm);
      step.append(b, box);
      grid.appendChild(step);
    }
    wrap.appendChild(grid);
  }
  el.transcript.innerHTML = '';
  el.transcript.appendChild(wrap);
  el.jumpBottom.hidden = true;
  updateStats();
}

function buildSegNode(seg, latest) {
  const node = document.createElement('div');
  node.className = `seg${latest ? ' latest' : ''}`;
  node.dataset.id = seg.id || '';
  const time = document.createElement('span');
  time.className = 'seg-time';
  time.textContent = fmtSec(seg.at);
  const text = document.createElement('p');
  text.textContent = seg.text || '';
  node.append(time, text);
  return node;
}

function buildPartialNode(text) {
  const node = document.createElement('div');
  node.className = 'partial-line';
  const time = document.createElement('span');
  time.className = 'seg-time partial-time';
  time.textContent = '识别中';
  const p = document.createElement('p');
  p.className = 'partial-text';
  p.textContent = text;
  node.append(time, p);
  return node;
}

function renderTranscriptFull() {
  if (!state.transcript.length && !state.partial) {
    renderEmptyState();
    return;
  }
  el.transcript.innerHTML = '';
  const frag = document.createDocumentFragment();
  state.transcript.forEach((seg, idx) => {
    frag.appendChild(buildSegNode(seg, idx === state.transcript.length - 1 && !state.partial));
  });
  if (state.partial) frag.appendChild(buildPartialNode(state.partial));
  el.transcript.appendChild(frag);
  scrollToBottom(true);
  updateStats();
}

function markLatest() {
  const nodes = el.transcript.querySelectorAll('.seg');
  nodes.forEach((n, idx) => n.classList.toggle('latest', idx === nodes.length - 1 && !el.transcript.querySelector('.partial-line')));
}

function appendFinalDom(seg) {
  const stick = nearBottom();
  const empty = el.transcript.querySelector('.empty-state');
  if (empty) empty.remove();
  const partial = el.transcript.querySelector('.partial-line');
  if (partial) partial.remove();
  el.transcript.querySelectorAll('.seg.latest').forEach((n) => n.classList.remove('latest'));
  const node = buildSegNode(seg, true);
  el.transcript.appendChild(node);
  updateStats();
  if (stick) scrollToBottom(false);
  else updateJump();
}

function updatePartialDom(text) {
  let line = el.transcript.querySelector('.partial-line');
  const stick = nearBottom();
  if (!text) {
    if (line) line.remove();
    if (!state.transcript.length) renderEmptyState();
    markLatest();
    updateStats();
    return;
  }
  const empty = el.transcript.querySelector('.empty-state');
  if (empty) empty.remove();
  if (!line) {
    line = buildPartialNode(text);
    el.transcript.appendChild(line);
    el.transcript.querySelectorAll('.seg.latest').forEach((n) => n.classList.remove('latest'));
  } else {
    const p = line.querySelector('.partial-text');
    if (p) p.textContent = text;
  }
  updateStats();
  if (stick) scrollToBottom(false);
  else updateJump();
}

/* ------------------------------------------------------------- analysis UI */
function flashCard(card) {
  card.classList.remove('flash');
  // force reflow so the animation can replay
  void card.offsetWidth;
  card.classList.add('flash');
}

function renderAnalysis(animate) {
  const a = state.analysis;
  const meta = state.analysisMeta;
  const has = Boolean(a);
  if (animate && has) flashCard(el.summaryCard);

  el.summaryCard.classList.toggle('thinking', state.analysisStatus === 'thinking');
  el.summarySkeleton.hidden = !(state.analysisStatus === 'thinking' && !has);

  if (has) {
    el.summaryText.textContent = a.summary || '（本段暂无摘要，继续听听看）';
    el.topicLine.hidden = !a.topic;
    el.topicText.textContent = a.topic || '';
    const when = meta?.updatedAt ? ` · ${clockTime(meta.updatedAt)}` : '';
    el.summaryMeta.textContent = `${meta?.modelLabel || labelForModel(meta?.model || state.model)}${when}`;
  } else {
    el.topicLine.hidden = true;
    el.summaryText.textContent = state.analysisStatus === 'thinking' && state.transcript.length
      ? 'AI 正在阅读这段讲话，马上给出摘要…'
      : '开始讲话后，AI 会把零散的口语实时整理成一段清晰摘要。';
    el.summaryMeta.textContent = state.analysisStatus === 'thinking' ? '分析中…' : '—';
  }

  // points
  el.pointsList.innerHTML = '';
  const points = has ? (a.points || []) : [];
  if (points.length) {
    el.pointsEmpty.hidden = true;
    el.pointsCount.textContent = `${points.length} 条`;
    points.forEach((p, idx) => {
      const li = document.createElement('li');
      li.className = 'point-item';
      li.style.animationDelay = `${Math.min(idx * 50, 180)}ms`;
      const num = document.createElement('span');
      num.className = 'point-num';
      num.textContent = String(idx + 1).padStart(2, '0');
      const box = document.createElement('div');
      const strong = document.createElement('strong');
      strong.textContent = p.title || '';
      box.appendChild(strong);
      if (p.detail) {
        const desc = document.createElement('p');
        desc.textContent = p.detail;
        box.appendChild(desc);
      }
      li.append(num, box);
      el.pointsList.appendChild(li);
    });
    if (animate) flashCard(el.pointsList.parentElement);
  } else {
    el.pointsEmpty.hidden = false;
    el.pointsCount.textContent = '';
  }

  // quotes
  const quotes = has ? (a.quotes || []).filter((q) => q && q.text) : [];
  el.quoteMore.innerHTML = '';
  if (quotes.length) {
    el.quoteText.textContent = quotes[0].text;
    el.quoteMeta.textContent = quotes.length > 1 ? `共 ${quotes.length} 句` : '1 句';
    const extras = quotes.slice(1);
    el.quoteMore.hidden = extras.length === 0;
    for (const q of extras) {
      const div = document.createElement('div');
      div.className = 'quote-extra';
      div.textContent = q.text;
      el.quoteMore.appendChild(div);
    }
    if (animate) flashCard(el.quoteCard);
  } else {
    el.quoteText.textContent = '值得被记住的那句话，会在这里被高亮。';
    el.quoteMeta.textContent = '';
    el.quoteMore.hidden = true;
  }

  // terms
  const terms = has ? (a.terms || []) : [];
  el.termsList.innerHTML = '';
  if (terms.length) {
    el.termsEmpty.hidden = true;
    const versions = meta?.versions || 1;
    for (const t of terms) {
      const key = String(t.term || '').toLowerCase();
      const isNew = animate && versions > 1 && !state.seenTerms.has(key);
      const item = document.createElement('div');
      item.className = 'term-item';
      const head = document.createElement('div');
      head.className = 'term-head';
      const tag = document.createElement('span');
      tag.className = 'term-tag';
      tag.textContent = 'TERM';
      const name = document.createElement('span');
      name.className = 'term-name';
      name.textContent = t.term || '';
      head.append(tag, name);
      if (isNew) {
        const badge = document.createElement('span');
        badge.className = 'term-new';
        badge.textContent = 'NEW';
        head.appendChild(badge);
      }
      const def = document.createElement('p');
      def.className = 'term-def';
      def.textContent = t.definition || '';
      item.append(head, def);
      if (t.context) {
        const ctx = document.createElement('p');
        ctx.className = 'term-ctx';
        ctx.textContent = `在本段语境：${t.context}`;
        item.appendChild(ctx);
      }
      el.termsList.appendChild(item);
    }
    for (const t of terms) state.seenTerms.add(String(t.term || '').toLowerCase());
  } else {
    el.termsEmpty.hidden = false;
  }

  updateAnalysisPill();
  el.analyzeNow.disabled = !state.transcript.length || state.analysisStatus === 'thinking' || state.phase === 'stopping';
}

function renderExplain() {
  const ex = state.explain;
  if (!ex) {
    el.explainResult.hidden = true;
    el.explainResult.innerHTML = '';
    el.askBtn.disabled = false;
    return;
  }
  el.explainResult.hidden = false;
  el.explainResult.className = `explain-result ${ex.status}`;
  el.explainResult.innerHTML = '';
  if (ex.status === 'thinking') {
    el.explainResult.textContent = `正在结合现场语境解释「${ex.term}」，稍等片刻…`;
    el.askBtn.disabled = true;
    return;
  }
  if (ex.status === 'error') {
    el.explainResult.textContent = `「${ex.term}」解释生成失败：${ex.message || '请稍后重试'}`;
    el.askBtn.disabled = false;
    return;
  }
  const head = document.createElement('div');
  head.className = 'explain-head';
  const tag = document.createElement('span');
  tag.className = 'term-tag';
  tag.textContent = 'MANUAL';
  const strong = document.createElement('strong');
  strong.textContent = ex.term;
  head.append(tag, strong);
  const def = document.createElement('p');
  def.textContent = ex.definition || '';
  el.explainResult.append(head, def);
  if (ex.context) {
    const ctx = document.createElement('p');
    ctx.className = 'explain-ctx';
    ctx.textContent = `在本段语境：${ex.context}`;
    el.explainResult.appendChild(ctx);
  }
  const meta = document.createElement('p');
  meta.className = 'explain-meta';
  meta.textContent = `${ex.modelLabel || labelForModel(ex.model || state.model)} · ${ex.elapsedMs ? (ex.elapsedMs / 1000).toFixed(1) + 's' : '已生成'} · AI 解读仅供参考`;
  el.explainResult.appendChild(meta);
  el.askBtn.disabled = false;
}

function syncModelSelect() {
  if (el.modelSelect.value !== state.model) el.modelSelect.value = state.model;
}

/* ------------------------------------------------------------- interactions */
async function onModelChange() {
  const model = el.modelSelect.value;
  state.model = model;
  state.modelLabel = labelForModel(model);
  try {
    if (state.sessionId && state.wsOpen) {
      sendControl({ type: 'set.model', model });
    } else {
      const res = await fetch('/api/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model }),
      });
      if (!res.ok) throw new Error('bad status');
    }
    toast(`已切换分析模型：${state.modelLabel}${state.transcript.length ? '，正在重新分析' : ''}`, 'info');
    if (!state.analysis) renderAnalysis(false);
  } catch {
    toast('模型切换失败，请稍后重试', 'error');
  }
}

function submitAsk() {
  const term = el.askInput.value.trim();
  if (!term) { el.askInput.focus(); return; }
  if (!state.sessionId) { toast('先开始一次听记，再来查术语', 'warn'); return; }
  if (state.explain?.status === 'thinking') return;
  state.explain = { status: 'thinking', term };
  clearTimeout(state.explainTimer);
  state.explainTimer = setTimeout(() => {
    if (state.explain?.status === 'thinking') {
      state.explain = { status: 'error', term, message: '请求超时，请稍后重试' };
      renderExplain();
    }
  }, 20000);
  renderExplain();
  sendControl({ type: 'explain', term });
}

function readSavedSid() {
  try {
    return localStorage.getItem('jb_sid') || sessionStorage.getItem('jb_sid') || '';
  } catch {
    return '';
  }
}

function ensureSid() {
  if (!state.sessionId) {
    state.sessionId = makeSid();
  }
  try { localStorage.setItem('jb_sid', state.sessionId); } catch { /* ignore */ }
  try { sessionStorage.setItem('jb_sid', state.sessionId); } catch { /* ignore */ }
  return state.sessionId;
}

function rotateSid() {
  state.sidRotations = (state.sidRotations || 0) + 1;
  if (state.sidRotations > 3) {
    showAlert('error', '本地服务没有响应', '请确认终端里的服务仍在运行（npm start），然后刷新本页面。', 'local_ws');
    return;
  }
  try { state.ws?.close(); } catch { /* ignore */ }
  state.ws = null;
  state.wsOpen = false;
  state.sessionId = makeSid();
  try { localStorage.setItem('jb_sid', state.sessionId); } catch { /* ignore */ }
  try { sessionStorage.setItem('jb_sid', state.sessionId); } catch { /* ignore */ }
  // 副屏窗口如果还开着，跟随到新会话
  try {
    if (state.displayWin && !state.displayWin.closed) {
      state.displayWin.location.href = `${location.origin}/screen.html?sid=${encodeURIComponent(state.sessionId)}`;
    }
  } catch { /* ignore */ }
  toast('会话已重建，正在重新连接本地服务', 'info', 3000);
  connectWS(false);
}

function openDisplayWindow() {
  ensureSid();
  // Attach the console socket now so the display window has a session to join.
  if (!state.wsOpen && !state.ws && state.phase === 'idle') {
    connectWS(false);
  }
  const url = `${location.origin}/screen.html?sid=${encodeURIComponent(state.sessionId)}`;
  let win = null;
  try {
    win = window.open(url, 'jingbo_screen', 'popup=yes,width=1600,height=900,left=80,top=60');
  } catch { win = null; }
  if (!win) {
    showAlert('warn', '副屏窗口被浏览器拦截', `请允许本站弹出窗口后重试，或在新窗口手动打开：${url}`);
    toast('新窗口被拦截：请允许弹窗后重试', 'warn');
    return;
  }
  state.displayWin = win;
  try { win.focus(); } catch { /* ignore */ }
  toast('已打开副屏大屏：可拖到 75 寸电视所在屏幕，按 F11 全屏', 'ok', 4500);
  const t = setInterval(() => {
    if (!state.displayWin || state.displayWin.closed) {
      clearInterval(t);
      state.displayWin = null;
    }
  }, 1500);
}

function bindEvents() {
  el.sourceTabs.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-source]');
    if (!btn || btn.disabled) return;
    if (isCapturePhase() || state.acquiring) {
      toast('请先停止当前录制，再切换音频源', 'warn');
      return;
    }
    state.source = btn.dataset.source;
    clearAlert();
    if (state.source === 'mic') void refreshMicDevices();
    else el.micSelect.hidden = true;
    renderAll();
  });

  if (el.micSelect) {
    el.micSelect.addEventListener('change', () => {
      state.micDeviceId = el.micSelect.value;
      try {
        if (state.micDeviceId) localStorage.setItem('jb_mic', state.micDeviceId);
        else localStorage.removeItem('jb_mic');
      } catch { /* ignore */ }
      updateMicLabel();
      renderStatus();
      const opt = el.micSelect.selectedOptions[0];
      toast(state.micDeviceId ? `已选择麦克风：${opt?.textContent || ''}` : '麦克风：使用系统默认输入设备', 'info', 2600);
    });
  }
  el.startBtn.addEventListener('click', () => { void onStart(); });
  el.pauseBtn.addEventListener('click', onPauseResume);
  el.stopBtn.addEventListener('click', onStop);
  el.clearBtn.addEventListener('click', onClear);
  el.analyzeNow.addEventListener('click', () => {
    if (!state.transcript.length) { toast('还没有识别到内容，先开始聆听吧', 'warn'); return; }
    if (!sendControl({ type: 'analyze.now' })) toast('正在重连本地服务，稍后自动发起分析', 'info');
    else el.analysisStatus = 'thinking';
    renderAnalysis(false);
  });

  el.alertClose.addEventListener('click', () => clearAlert());

  el.transcript.addEventListener('scroll', updateJump);
  el.jumpBottom.addEventListener('click', () => scrollToBottom(false));

  el.askForm.addEventListener('submit', (e) => { e.preventDefault(); submitAsk(); });

  el.modelSelect.addEventListener('change', () => { void onModelChange(); });

  el.screenBtn.addEventListener('click', openDisplayWindow);

  if (el.qrEnabled) {
    el.qrEnabled.addEventListener('change', () => {
      void saveQrcode({ enabled: el.qrEnabled.checked }, el.qrEnabled.checked ? '大屏二维码已显示' : '大屏二维码已隐藏');
    });
  }
  if (el.qrCaption) {
    let captionTimer = null;
    el.qrCaption.addEventListener('input', () => {
      clearTimeout(captionTimer);
      captionTimer = setTimeout(() => {
        void saveQrcode({ caption: el.qrCaption.value }, '二维码文案已更新');
      }, 600);
    });
  }
  if (el.qrFile) el.qrFile.addEventListener('change', onQrFileChange);

  if (el.kbToggle && el.kbBody) {
    el.kbToggle.addEventListener('click', () => {
      const open = el.kbBody.hidden;
      el.kbBody.hidden = !open;
      el.kbToggle.textContent = open ? '收起' : '展开';
      el.kbToggle.setAttribute('aria-expanded', String(open));
    });
  }
  if (el.kbFile) el.kbFile.addEventListener('change', onKbFileChange);
  if (el.kbExtract) el.kbExtract.addEventListener('click', () => { void extractKnowledge(); });
  if (el.kbSave) el.kbSave.addEventListener('click', () => { void saveKnowledge(); });
  for (const node of [el.kbHotwords, el.kbAliases, el.kbGlossary, el.kbContext]) {
    if (node) node.addEventListener('input', markKbDirty);
  }

  window.addEventListener('beforeunload', () => {
    cleanupAudio();
    try { state.ws?.close(); } catch { /* ignore */ }
  });
}

/* ------------------------------------------------------------- level / wave */
function buildWave() {
  el.wave.innerHTML = '';
  const weights = [0.45, 0.7, 0.9, 0.6, 1, 0.8, 0.5, 0.75, 0.95, 0.65, 0.85, 0.55, 0.9, 0.7, 0.5, 0.8, 1, 0.6, 0.45, 0.75];
  for (const w of weights) {
    const bar = document.createElement('i');
    bar.dataset.w = String(w);
    el.wave.appendChild(bar);
    state.levelBars.push(bar);
  }
}

function startLevelLoop() {
  const t0 = performance.now();
  const frame = (now) => {
    const t = (now - t0) / 1000;
    const live = state.phase === 'listening';
    let target = state.targetLevel || 0;
    if (!live) target = 0;
    if (live && state.source === 'demo') {
      target = 0.32 + 0.42 * Math.abs(Math.sin(t * 4.6) * Math.sin(t * 1.7 + 0.4));
    }
    if (!state.audio.sending && state.source !== 'demo') target = 0;
    state.level += (target - state.level) * 0.22;
    if (state.level < 0.004) state.level = 0;
    const lv = state.level;
    for (let i = 0; i < state.levelBars.length; i += 1) {
      const bar = state.levelBars[i];
      const w = Number(bar.dataset.w);
      const wobble = 0.62 + 0.38 * Math.sin(t * 8.5 + i * 0.85);
      const h = Math.max(0.1, Math.min(1, 0.1 + lv * (0.55 + 0.45 * w) * wobble));
      bar.style.transform = `scaleY(${h.toFixed(3)})`;
    }
    el.wave.classList.toggle('live', live && (lv > 0.015 || state.source === 'demo'));
    if (el.inputMeter && el.inputLevelBar) {
      const silent = live && state.source !== 'demo' && Boolean(state.audio.worklet) && state.audio.sending && Date.now() - state.lastAudibleAt > 4000;
      el.inputMeter.classList.toggle('active', live && lv > 0.02);
      el.inputMeter.classList.toggle('silent', silent);
      el.inputLevelBar.style.width = `${Math.min(100, Math.round(lv * 190))}%`;
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

/* --------------------------------------------------------------------- init */
async function init() {
  bindEvents();
  buildWave();
  startLevelLoop();
  try { state.micDeviceId = localStorage.getItem('jb_mic') || ''; } catch { state.micDeviceId = ''; }
  const saved = readSavedSid();
  if (saved && /^[a-zA-Z0-9_-]{8,64}$/.test(saved)) state.sessionId = saved;
  setInterval(() => { el.clock.textContent = clockTime(Date.now()); }, 1000);
  el.clock.textContent = clockTime(Date.now());
  await ensureConfig();
  if (!state.configLoaded) toast('无法连接本地服务，请确认终端里的服务已启动', 'error', 6000);
  runEnvironmentCheck();
  await loadQrcode();
  await loadKnowledge();
  renderAll();
}

void init();
