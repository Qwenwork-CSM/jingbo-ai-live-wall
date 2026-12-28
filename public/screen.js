/* 2026年京博AI大会 · 75 寸副屏（只读展示端） */

const $ = (s) => document.querySelector(s);

const el = {
  status: $('#tvStatus'),
  statusText: $('#tvStatusText'),
  clock: $('#tvClock'),
  captionsEmpty: $('#captionsEmpty'),
  emptyTitle: $('#emptyTitle'),
  emptyHint: $('#emptyHint'),
  captionsStage: $('#captionsStage'),
  captionsList: $('#captionsList'),
  tvPartial: $('#tvPartial'),
  tvPartialText: $('#tvPartialText'),
  insight: $('#tvInsight'),
  insightChip: $('#insightChip'),
  insightIndex: $('#insightIndex'),
  insightLive: $('#insightLive'),
  insightText: $('#insightText'),
  insightWaves: $('#insightWaves'),
  mascot: $('#tvMascot'),
  standby: $('#standby'),
  standbyHint: $('#standbyHint'),
  quoteOverlay: $('#quoteOverlay'),
  quoteCard: $('#quoteCard'),
  quoteBigText: $('#quoteBigText'),
  quoteTimerBar: $('#quoteTimerBar'),
  confetti: $('#confetti'),
  termPopup: $('#termPopup'),
  termPopTerm: $('#termPopTerm'),
  termPopDef: $('#termPopDef'),
  termPopCtx: $('#termPopCtx'),
  termPopFoot: $('#termPopFoot'),
  termTimerBar: $('#termTimerBar'),
  banner: $('#tvBanner'),
  bannerText: $('#tvBannerText'),
  qr: $('#tvQr'),
  qrImg: $('#tvQrImg'),
  qrCaption: $('#tvQrCaption'),
};

const params = new URLSearchParams(location.search);
let paramSid = String(params.get('sid') || '').slice(0, 64);
let savedSid = '';
try {
  if (paramSid) localStorage.setItem('jb_sid', paramSid);
  savedSid = localStorage.getItem('jb_sid') || '';
} catch { /* ignore */ }
const SID = paramSid || savedSid.slice(0, 64);
const QUOTE_MS = 8000;
const TERM_MS = 9000;
const QUOTE_COOLDOWN_MS = 20000;
const REDUCED_MOTION = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const S = {
  phase: 'idle',
  source: 'display',
  transcript: [],
  partial: '',
  analysis: null,
  meta: null,
  analysisStatus: 'idle',
  speaking: false,
  asr: { state: 'idle' },
  ws: null,
  wsOpen: false,
  lastMsg: 0,
  reconnectAttempt: 0,
  reconnectTimer: null,
  watchdogTimer: null,
  // insight
  points: [],
  pointKey: '',
  pointIdx: 0,
  fallback: '',
  pointTimer: null,
  // popup queues
  quoteQueue: [],
  termQueue: [],
  activePopup: null,
  activeStartedAt: 0,
  lastQuoteShownAt: 0,
  popupTimer: null,
  closeTimer: null,
  seenQuotes: new Set(),
  seenTerms: new Set(),
  // banners
  banners: new Map(),
  // wave
  bars: [],
  level: 0,
  speakingSince: 0,
};

/* ------------------------------------------------------------------ clock */
function tickClock() {
  const d = new Date();
  el.clock.textContent = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}
setInterval(tickClock, 1000);
tickClock();

/* ------------------------------------------------------------------ helpers */
function normQuote(text) {
  return String(text || '').toLowerCase().replace(/[\s，。！？、；：""''“”‘’《》〈〉（）().,!?;:"'\-—…·]/g, '');
}
function normTerm(text) {
  return String(text || '').trim().toLowerCase();
}

/* ------------------------------------------------------------------ banners */
function setBanner(key, level, text) {
  S.banners.set(key, { level, text });
  renderBanners();
}
function clearBanner(key) {
  if (S.banners.delete(key)) renderBanners();
}
function renderBanners() {
  if (!S.banners.size) { el.banner.hidden = true; return; }
  const list = [...S.banners.values()];
  const chosen = list.find((b) => b.level === 'error') || list.find((b) => b.level === 'warn') || list[0];
  el.banner.hidden = false;
  el.banner.className = `tv-banner${chosen.level === 'error' ? ' is-error' : chosen.level === 'ok' ? ' is-ok' : ''}`;
  el.bannerText.textContent = chosen.text;
}

/* ------------------------------------------------------------------ standby */
function renderStandby() {
  const show = S.phase === 'idle';
  el.standby.classList.toggle('is-hiding', !show);
}
if (!SID) {
  el.standbyHint.innerHTML = '<i></i><span>未绑定导播会话 · 请从导播台点击「打开副屏大屏」</span>';
}

/* ---------------------------------------------------------------- websocket */
function connect() {
  if (!SID) return;
  clearTimeout(S.reconnectTimer);
  S.reconnectTimer = null;
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  let ws;
  try {
    ws = new WebSocket(`${proto}//${location.host}/ws/live?sid=${encodeURIComponent(SID)}`);
  } catch {
    scheduleReconnect();
    return;
  }
  S.ws = ws;
  ws.onopen = () => {
    if (ws !== S.ws) return;
    S.wsOpen = true;
    S.reconnectAttempt = 0;
    S.lastMsg = Date.now();
    clearBanner('net');
  };
  ws.onmessage = (event) => {
    if (ws !== S.ws) return;
    S.lastMsg = Date.now();
    let msg;
    try { msg = JSON.parse(event.data); } catch { return; }
    handleMessage(msg);
  };
  ws.onerror = () => { /* close follows */ };
  ws.onclose = () => {
    if (ws !== S.ws) return;
    S.wsOpen = false;
    S.ws = null;
    setBanner('net', 'warn', '大屏连接中断，正在自动重连…');
    scheduleReconnect();
  };
}
function scheduleReconnect() {
  if (!SID || S.reconnectTimer) return;
  S.reconnectAttempt += 1;
  const delay = Math.min(450 * Math.pow(1.5, Math.min(S.reconnectAttempt - 1, 5)), 3000);
  S.reconnectTimer = setTimeout(() => {
    S.reconnectTimer = null;
    connect();
  }, delay);
}
function forceReconnect(reason) {
  const ws = S.ws;
  S.ws = null;
  S.wsOpen = false;
  try { ws?.close(); } catch { /* ignore */ }
  setBanner('net', 'warn', '大屏连接中断，正在自动重连…');
  scheduleReconnect();
}

function startWatchdog() {
  clearInterval(S.watchdogTimer);
  S.watchdogTimer = setInterval(() => {
    if (!SID) return;
    if (S.wsOpen && Date.now() - S.lastMsg > 10000) forceReconnect('heartbeat timeout');
  }, 1000);
}

/* ------------------------------------------------------------------ handlers */
function handleMessage(msg) {
  switch (msg.type) {
    case 'snapshot':
      applySnapshot(msg);
      break;
    case 'reset':
      applyReset(msg);
      break;
    case 'status':
      applyStatus(msg);
      break;
    case 'transcript.partial':
      S.partial = msg.text || '';
      updatePartialOnly();
      break;
    case 'transcript.final':
      if (msg.segment && !S.transcript.some((s) => s.id === msg.segment.id)) {
        S.transcript.push(msg.segment);
        S.partial = '';
        renderCaptionsFull();
      }
      break;
    case 'speech':
      S.speaking = Boolean(msg.speaking);
      renderMascot();
      break;
    case 'analysis.status':
      S.analysisStatus = msg.status;
      if (msg.status === 'error') setBanner('analysis', 'warn', 'AI 分析正在自动重试，上一次结果会继续保留…');
      else if (msg.status === 'done' || msg.status === 'thinking') clearBanner('analysis');
      renderInsightLoading();
      break;
    case 'analysis.update':
      S.analysis = msg.analysis;
      S.meta = msg.meta;
      S.analysisStatus = 'done';
      clearBanner('analysis');
      applyAnalysisToInsight(true);
      queueFromAnalysis(S.analysis);
      break;
    case 'explain.status':
      break;
    case 'explain.result':
      S.termQueue.push({
        term: msg.term,
        definition: msg.definition,
        context: msg.context || '',
        manual: true,
      });
      pumpPopups();
      break;
    case 'notice':
      handleNotice(msg);
      break;
    case 'model.changed':
      break;
    default:
      break;
  }
}

function handleNotice(msg) {
  if (msg.code === 'asr_recovered') {
    clearBanner('asr');
    setBanner('asr-ok', 'ok', '识别已自动恢复，听记继续');
    setTimeout(() => clearBanner('asr-ok'), 2600);
  } else if (msg.code === 'provider_error') {
    setBanner('asr', 'warn', '识别服务波动，正在自动恢复…');
  } else if (msg.code === 'asr_fatal') {
    setBanner('asr', 'error', '语音识别暂时中断，请稍候…');
  }
}

function applySnapshot(msg) {
  S.phase = msg.state || 'idle';
  S.source = msg.source || 'display';
  S.transcript = Array.isArray(msg.transcript) ? msg.transcript : [];
  S.partial = msg.partial || '';
  S.analysis = msg.analysis || null;
  S.meta = msg.analysisMeta || null;
  S.analysisStatus = msg.analysisStatus || (S.analysis ? 'done' : 'idle');
  S.speaking = Boolean(msg.speaking);
  S.asr = msg.asr || { state: 'idle' };
  S.quoteQueue = [];
  S.termQueue = [];
  dismissPopups(true);
  S.seenQuotes = new Set((S.analysis?.quotes || []).map((q) => normQuote(q.text)).filter(Boolean));
  S.seenTerms = new Set((S.analysis?.terms || []).map((t) => normTerm(t.term)).filter(Boolean));
  S.pointKey = '';
  S.points = [];
  S.fallback = '';
  clearBanner('asr');
  renderAll(true);
}

function applyReset(msg) {
  S.transcript = [];
  S.partial = '';
  S.analysis = null;
  S.meta = null;
  S.analysisStatus = 'idle';
  S.speaking = false;
  S.asr = msg.asr || { state: msg.state === 'idle' ? 'idle' : 'connecting' };
  S.quoteQueue = [];
  S.termQueue = [];
  dismissPopups(true);
  S.seenQuotes = new Set();
  S.seenTerms = new Set();
  S.pointKey = '';
  S.points = [];
  S.fallback = '';
  S.pointIdx = 0;
  S.lastQuoteShownAt = 0;
  clearTimeout(S.pointTimer);
  S.pointTimer = null;
  clearBanner('asr');
  clearBanner('analysis');
  if (msg.model) S.model = msg.model;
  if (msg.source) S.source = msg.source;
  if (msg.state === 'idle') {
    S.phase = 'idle';
  } else {
    S.phase = msg.state === 'listening' ? 'connecting' : msg.state;
  }
  renderAll(true);
}

function applyStatus(msg) {
  S.phase = msg.state;
  if (msg.source) S.source = msg.source;
  if (msg.asr) S.asr = msg.asr;

  if (S.phase === 'listening' || S.phase === 'paused' || S.phase === 'stopped') clearBanner('asr');
  if (msg.asr && msg.asr.state === 'reconnecting' && S.phase === 'listening') {
    setBanner('asr', 'warn', `识别服务波动，正在自动恢复（第 ${msg.asr.attempt || 1} 次）…`);
  }
  if (msg.asr && msg.asr.state === 'fatal') setBanner('asr', 'error', '语音识别暂时中断，请稍候…');
  renderStatus();
  renderMascot();
  renderCaptionsEmpty();
  renderInsightLoading();
}

/* ------------------------------------------------------------------ captions */
function emptyCopy() {
  const p = S.phase;
  if (p === 'connecting' || p === 'resuming') {
    return ['京小博正在接通耳朵…', '接通后字幕会实时出现，开头不会漏掉'];
  }
  if (p === 'paused') return ['已暂停', '点击继续后，字幕会重新接上'];
  if (p === 'stopping') return ['正在收尾最后一句…', '马上就好'];
  if (p === 'stopped') return ['本场没有识别到语音', '可以请导播重新开始'];
  if (S.source === 'demo') return ['演示即将开始，第一句马上就来', '看京小博如何边听边记'];
  return ['京小博已就位，正在聆听', '领导开口后，字幕会在这里实时出现'];
}

function renderCaptionsEmpty() {
  if (S.transcript.length || S.partial) return;
  el.captionsEmpty.hidden = false;
  el.captionsStage.hidden = true;
  const [title, hint] = emptyCopy();
  el.emptyTitle.textContent = title;
  el.emptyHint.textContent = hint;
  el.captionsEmpty.classList.toggle('is-connecting', S.phase === 'connecting' || S.phase === 'resuming');
}

function updatePartialOnly() {
  const hasContent = S.transcript.length > 0 || Boolean(S.partial);
  el.captionsEmpty.hidden = hasContent;
  el.captionsStage.hidden = !hasContent;
  if (!hasContent) {
    renderCaptionsEmpty();
    return;
  }
  el.tvPartial.hidden = !S.partial;
  el.tvPartialText.textContent = S.partial || '';
  // While a partial line is showing, dim the newest finalized sentence so the
  // eye stays on the words currently being spoken.
  const now = el.captionsList.querySelector('.cap-item.is-now');
  if (now) {
    if (S.partial) now.classList.replace('is-now', 'is-prev');
    else now.classList.replace('is-prev', 'is-now');
  }
}

function buildCapNode(seg, cls) {
  const div = document.createElement('div');
  div.className = `cap-item ${cls}`;
  div.textContent = seg.text || '';
  return div;
}

function renderCaptionsFull() {
  const hasContent = S.transcript.length > 0 || Boolean(S.partial);
  el.captionsEmpty.hidden = hasContent;
  el.captionsStage.hidden = !hasContent;
  if (!hasContent) {
    el.captionsList.innerHTML = '';
    el.tvPartial.hidden = true;
    el.tvPartialText.textContent = '';
    renderCaptionsEmpty();
    return;
  }
  const recent = S.transcript.slice(-2);
  el.captionsList.innerHTML = '';
  recent.forEach((seg, idx) => {
    const last = idx === recent.length - 1;
    el.captionsList.appendChild(buildCapNode(seg, last && !S.partial ? 'is-now' : 'is-prev'));
  });
  el.tvPartial.hidden = !S.partial;
  el.tvPartialText.textContent = S.partial || '';
}

/* ------------------------------------------------------------------- status */
const STATUS_TEXT = {
  idle: '等待开始',
  connecting: '正在接通识别服务',
  resuming: '正在恢复识别',
  listening: 'LIVE · 正在聆听',
  pausing: '正在暂停',
  paused: '已暂停',
  stopping: '正在收尾',
  stopped: '本场听记已结束',
};

function renderStatus() {
  el.status.dataset.state = S.phase;
  el.statusText.textContent = STATUS_TEXT[S.phase] || S.phase;
  if (el.insightLive && el.insightLive.lastChild) {
    el.insightLive.lastChild.textContent = S.phase === 'stopped' ? '已生成最终观点' : S.phase === 'paused' ? '已暂停提炼' : S.phase === 'idle' ? 'AI 实时提炼' : S.phase === 'listening' || S.phase === 'connecting' ? 'AI 实时提炼' : 'AI 实时提炼';
  }
  renderStandby();
}

function renderMascot() {
  let cls = 'tv-mascot';
  const p = S.phase;
  if (p === 'listening') {
    cls += ' is-listening';
    if (S.speaking) cls += ' is-speaking';
  } else if (p === 'connecting' || p === 'resuming' || p === 'stopping' || p === 'pausing') {
    cls += ' is-thinking';
  } else if (p === 'paused' || p === 'stopped') {
    cls += ' is-paused';
  }
  el.mascot.className = cls;
}

/* ------------------------------------------------------------------- insight */
function setInsightText(parts, animate) {
  el.insightText.innerHTML = '';
  for (const part of parts) {
    if (!part.text) continue;
    if (part.tag) {
      const span = document.createElement(part.tag);
      if (part.cls) span.className = part.cls;
      span.textContent = part.text;
      el.insightText.appendChild(span);
    } else {
      el.insightText.appendChild(document.createTextNode(part.text));
    }
  }
  el.insightText.classList.remove('is-empty', 'stale', 'flip');
  if (animate && !REDUCED_MOTION) {
    void el.insightText.offsetWidth;
    el.insightText.classList.add('flip');
  }
}

function renderInsightLoading() {
  if (S.points.length || S.fallback) return;
  const thinking = S.analysisStatus === 'thinking';
  el.insightIndex.textContent = '';
  el.insightChip.textContent = '核心观点';
  if (thinking && S.phase !== 'idle' && S.phase !== 'stopped') {
    if (el.insightText.textContent !== 'AI 正在提炼核心观点…') {
      el.insightText.textContent = 'AI 正在提炼核心观点…';
    }
  } else if (S.phase === 'idle') {
    el.insightText.textContent = 'AI 正在等待开场…';
  } else {
    el.insightText.textContent = 'AI 正在提炼核心观点…';
  }
  el.insightText.classList.add('is-empty');
  el.insightClassesStale = false;
}

function showPoint(animate) {
  if (!S.points.length) return;
  const idx = S.pointIdx % S.points.length;
  S.pointIdx = idx;
  const p = S.points[idx] || {};
  el.insightChip.textContent = '核心观点';
  el.insightIndex.textContent = `${String(idx + 1).padStart(2, '0')} / ${String(S.points.length).padStart(2, '0')}`;
  const parts = [];
  if (p.title) parts.push({ tag: 'strong', text: p.title });
  if (p.detail) parts.push({ tag: 'span', cls: 'insight-detail', text: (p.title ? '　' : '') + p.detail });
  setInsightText(parts, animate);
}

function schedulePointRotate() {
  clearTimeout(S.pointTimer);
  S.pointTimer = null;
  if (S.points.length <= 1) return;
  S.pointTimer = setTimeout(() => {
    if (S.phase === 'idle') return;
    S.pointIdx = (S.pointIdx + 1) % S.points.length;
    showPoint(true);
    schedulePointRotate();
  }, 7500);
}

function applyAnalysisToInsight(animate) {
  const a = S.analysis;
  const pts = Array.isArray(a?.points) ? a.points.filter((p) => p && (p.title || p.detail)).slice(0, 4) : [];
  if (pts.length) {
    const key = pts.map((p) => `${p.title || ''}｜${p.detail || ''}`).join('§');
    S.fallback = '';
    if (key !== S.pointKey) {
      S.pointKey = key;
      S.points = pts;
      S.pointIdx = 0;
      showPoint(animate);
      schedulePointRotate();
    } else {
      S.points = pts;
      showPoint(false);
    }
    return;
  }
  if (a?.summary) {
    const key = `summary:${a.summary}`;
    S.points = [];
    clearTimeout(S.pointTimer);
    S.pointTimer = null;
    el.insightIndex.textContent = '';
    if (key !== S.pointKey) {
      S.pointKey = key;
      S.fallback = a.summary;
      el.insightChip.textContent = '本段要点';
      setInsightText([{ text: a.summary }], animate);
    }
    return;
  }
  if (S.pointKey) {
    S.pointKey = '';
    S.points = [];
    S.fallback = '';
    renderInsightLoading();
  }
}

/* ---------------------------------------------------------------- popup mgr */
function queueFromAnalysis(analysis) {
  if (!analysis) return;
  const quotes = (analysis.quotes || []).filter((q) => q && q.text);
  let newestQuote = null;
  for (const q of quotes) {
    const key = normQuote(q.text);
    if (!key || S.seenQuotes.has(key)) continue;
    S.seenQuotes.add(key);
    newestQuote = q;
  }
  if (newestQuote) {
    // Keep the wall breathing: at most one golden-quote moment per ~20s, and
    // never stack a backlog of quotes. A quote that arrives while a term card
    // is on screen politely waits for the card to finish.
    const now = Date.now();
    const coolingDown = now - S.lastQuoteShownAt < QUOTE_COOLDOWN_MS;
    const quoteBusy = S.quoteQueue.length > 0 || (S.activePopup && S.activePopup.kind === 'quote');
    if (!coolingDown && !quoteBusy) S.quoteQueue.push({ text: newestQuote.text });
  }
  const terms = (analysis.terms || []).filter((t) => t && t.term && t.definition);
  for (const t of terms) {
    const key = normTerm(t.term);
    if (!key || S.seenTerms.has(key)) continue;
    S.seenTerms.add(key);
    S.termQueue.push({ term: t.term, definition: t.definition, context: t.context || '', manual: false });
  }
  while (S.termQueue.length > 4) S.termQueue.shift();
  pumpPopups();
}

function pumpPopups() {
  if (S.phase === 'idle') return;
  if (S.activePopup) return;
  if (S.quoteQueue.length) {
    showQuote(S.quoteQueue.shift());
    return;
  }
  if (S.termQueue.length) {
    showTerm(S.termQueue.shift());
  }
}

function showQuote(q) {
  S.activePopup = { kind: 'quote', data: q };
  S.activeStartedAt = Date.now();
  S.lastQuoteShownAt = Date.now();
  const text = String(q.text || '').trim();
  el.quoteBigText.className = 'quote-big';
  if (text.length > 46) el.quoteBigText.classList.add('is-xlong');
  else if (text.length > 30) el.quoteBigText.classList.add('is-long');
  el.quoteBigText.textContent = text;

  el.quoteOverlay.hidden = false;
  el.quoteOverlay.classList.remove('is-leaving');
  el.quoteCard.style.animation = 'none';
  void el.quoteCard.offsetWidth;
  el.quoteCard.style.animation = '';
  el.quoteTimerBar.classList.remove('run');
  el.quoteTimerBar.style.setProperty('--dur', `${QUOTE_MS}ms`);
  void el.quoteTimerBar.offsetWidth;
  el.quoteTimerBar.classList.add('run');

  startConfetti();
  clearTimeout(S.popupTimer);
  S.popupTimer = setTimeout(() => closeQuote(), QUOTE_MS);
}

function closeQuote() {
  if (!S.activePopup || S.activePopup.kind !== 'quote') return;
  clearTimeout(S.popupTimer);
  S.popupTimer = null;
  el.quoteOverlay.classList.add('is-leaving');
  stopConfetti();
  clearTimeout(S.closeTimer);
  S.closeTimer = setTimeout(() => {
    el.quoteOverlay.hidden = true;
    el.quoteOverlay.classList.remove('is-leaving');
    S.activePopup = null;
    pumpPopups();
  }, 340);
}

function showTerm(item) {
  S.activePopup = { kind: 'term', data: item };
  S.activeStartedAt = Date.now();
  el.termPopTerm.textContent = item.term || '';
  el.termPopDef.textContent = item.definition || '';
  el.termPopCtx.textContent = item.context ? `在本段语境：${item.context}` : '';
  el.termPopFoot.textContent = `${item.manual ? '现场速查' : 'AI 解读'} · 仅供参考`;
  el.termPopup.hidden = false;
  el.termPopup.classList.remove('is-leaving');
  el.termPopup.style.animation = 'none';
  void el.termPopup.offsetWidth;
  el.termPopup.style.animation = '';
  el.termTimerBar.classList.remove('run');
  el.termTimerBar.style.setProperty('--dur', `${TERM_MS}ms`);
  void el.termTimerBar.offsetWidth;
  el.termTimerBar.classList.add('run');
  clearTimeout(S.popupTimer);
  S.popupTimer = setTimeout(() => finishTerm(true, true), TERM_MS);
}

function finishTerm(animate = true, advance = true) {
  if (!S.activePopup || S.activePopup.kind !== 'term') return;
  clearTimeout(S.popupTimer);
  S.popupTimer = null;
  const end = () => {
    el.termPopup.hidden = true;
    el.termPopup.classList.remove('is-leaving');
    if (S.activePopup && S.activePopup.kind === 'term') S.activePopup = null;
    if (advance) setTimeout(() => pumpPopups(), 650);
  };
  if (animate) {
    el.termPopup.classList.add('is-leaving');
    clearTimeout(S.closeTimer);
    S.closeTimer = setTimeout(end, 380);
  } else {
    end();
  }
}

function dismissPopups(immediate = false) {
  clearTimeout(S.popupTimer);
  clearTimeout(S.closeTimer);
  S.popupTimer = null;
  S.closeTimer = null;
  stopConfetti();
  el.quoteOverlay.hidden = true;
  el.quoteOverlay.classList.remove('is-leaving');
  el.termPopup.hidden = true;
  el.termPopup.classList.remove('is-leaving');
  S.activePopup = null;
  if (!immediate) pumpPopups();
}

/* ----------------------------------------------------------------- confetti */
const confettiCtx = el.confetti.getContext('2d');
const CONFETTI_COLORS = ['#00913c', '#b91e23', '#0b317f', '#f2f5fb', '#35b56a', '#e0454b', '#2a55b8'];
const confetti = { particles: [], raf: 0, until: 0, last: 0, running: false };

function sizeConfetti() {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  el.confetti.width = Math.floor(window.innerWidth * dpr);
  el.confetti.height = Math.floor(window.innerHeight * dpr);
  confettiCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
}
window.addEventListener('resize', () => { if (S.activePopup && S.activePopup.kind === 'quote') sizeConfetti(); });

function spawnConfetti() {
  const w = window.innerWidth;
  const h = window.innerHeight;
  const p = confetti.particles;
  const add = (x, y, vx, vy, size, life) => {
    if (p.length > 320) return;
    p.push({
      x, y, vx, vy,
      size,
      life,
      age: 0,
      rot: Math.random() * Math.PI * 2,
      vr: (Math.random() - 0.5) * 9,
      color: CONFETTI_COLORS[Math.floor(Math.random() * CONFETTI_COLORS.length)],
      shape: Math.random() < 0.26 ? 'circle' : Math.random() < 0.5 ? 'ribbon' : 'rect',
      sway: Math.random() * Math.PI * 2,
      swayAmp: 14 + Math.random() * 30,
      flip: 4 + Math.random() * 7,
    });
  };
  // two side cannons
  for (let i = 0; i < 90; i += 1) {
    const a = (-74 + Math.random() * 42) * (Math.PI / 180);
    const speed = h * (0.82 + Math.random() * 0.72);
    add(w * 0.03 + Math.random() * w * 0.1, h * 0.98, Math.cos(a) * speed, Math.sin(a) * speed, h * (0.009 + Math.random() * 0.012), 3.6 + Math.random() * 1.9);
  }
  for (let i = 0; i < 90; i += 1) {
    const a = (-106 - Math.random() * 42) * (Math.PI / 180);
    const speed = h * (0.82 + Math.random() * 0.72);
    add(w * 0.87 + Math.random() * w * 0.1, h * 0.98, Math.cos(a) * speed, Math.sin(a) * speed, h * (0.009 + Math.random() * 0.012), 3.6 + Math.random() * 1.9);
  }
  // gentle top shower
  for (let i = 0; i < 54; i += 1) {
    add(Math.random() * w, -h * 0.05 * Math.random(), (Math.random() - 0.5) * h * 0.18, h * (0.14 + Math.random() * 0.34), h * (0.008 + Math.random() * 0.011), 3.8 + Math.random() * 1.7);
  }
}

function startConfetti() {
  stopConfetti();
  if (REDUCED_MOTION) return;
  sizeConfetti();
  confetti.particles = [];
  spawnConfetti();
  confetti.until = performance.now() + 3600;
  confetti.last = performance.now();
  confetti.running = true;
  const step = (now) => {
    if (!confetti.running) return;
    const dt = Math.min(0.034, Math.max(0.001, (now - confetti.last) / 1000));
    confetti.last = now;
    const w = window.innerWidth;
    const h = window.innerHeight;
    confettiCtx.clearRect(0, 0, w, h);
    const gravity = h * 1.32;
    const ps = confetti.particles;
    for (let i = ps.length - 1; i >= 0; i -= 1) {
      const c = ps[i];
      c.age += dt;
      if (c.age >= c.life || c.y > h + 80) { ps.splice(i, 1); continue; }
      c.vy += gravity * dt;
      c.vx *= Math.pow(0.5, dt);
      c.x += (c.vx + Math.sin(c.sway + c.age * 5.2) * c.swayAmp) * dt;
      c.y += c.vy * dt;
      c.rot += c.vr * dt;
      const fade = c.age > c.life - 0.8 ? Math.max(0, (c.life - c.age) / 0.8) : 1;
      confettiCtx.save();
      confettiCtx.globalAlpha = fade;
      confettiCtx.translate(c.x, c.y);
      confettiCtx.rotate(c.rot);
      confettiCtx.fillStyle = c.color;
      if (c.shape === 'circle') {
        confettiCtx.beginPath();
        confettiCtx.arc(0, 0, c.size * 0.5, 0, Math.PI * 2);
        confettiCtx.fill();
      } else if (c.shape === 'ribbon') {
        const flip = Math.abs(Math.cos(c.age * c.flip));
        confettiCtx.fillRect(-c.size * 1.2, -c.size * 0.28, c.size * 2.4, c.size * 0.56 * (0.35 + flip * 0.65));
      } else {
        const flip = Math.abs(Math.cos(c.age * c.flip));
        confettiCtx.fillRect(-c.size * 0.55, -c.size * 0.9, c.size * 1.1, c.size * 1.8 * (0.3 + flip * 0.7));
      }
      confettiCtx.restore();
    }
    if (ps.length === 0 && now > confetti.until) {
      confetti.running = false;
      confettiCtx.clearRect(0, 0, w, h);
      return;
    }
    confetti.raf = requestAnimationFrame(step);
  };
  confetti.raf = requestAnimationFrame(step);
}

function stopConfetti() {
  confetti.running = false;
  cancelAnimationFrame(confetti.raf);
  confetti.particles = [];
  try { confettiCtx.clearRect(0, 0, window.innerWidth, window.innerHeight); } catch { /* ignore */ }
}

/* --------------------------------------------------------------- wave bars */
function buildWaves() {
  el.insightWaves.innerHTML = '';
  const weights = [0.45, 0.7, 0.95, 0.6, 1, 0.8, 0.5, 0.85, 0.65, 0.9, 0.55, 0.75, 0.95, 0.6, 0.45, 0.7];
  for (const w of weights) {
    const bar = document.createElement('i');
    bar.dataset.w = String(w);
    el.insightWaves.appendChild(bar);
    S.bars.push(bar);
  }
}

function startWaves() {
  const t0 = performance.now();
  const frame = (now) => {
    const t = (now - t0) / 1000;
    let target = 0;
    if (S.phase === 'listening') {
      if (S.source === 'demo') {
        target = 0.35 + 0.45 * Math.abs(Math.sin(t * 4.6) * Math.sin(t * 1.7 + 0.4));
      } else {
        target = S.speaking ? 0.62 + 0.3 * Math.abs(Math.sin(t * 6.4) * Math.sin(t * 2.1)) : 0.14 + 0.08 * Math.sin(t * 2.2);
      }
    }
    S.level += (target - S.level) * 0.2;
    if (S.level < 0.005) S.level = 0;
    for (let i = 0; i < S.bars.length; i += 1) {
      const bar = S.bars[i];
      const wgt = Number(bar.dataset.w);
      const wobble = 0.55 + 0.45 * Math.sin(t * 8.2 + i * 0.82);
      const h = Math.max(0.12, Math.min(1, 0.12 + S.level * (0.55 + 0.45 * wgt) * wobble));
      bar.style.transform = `scaleY(${h.toFixed(3)})`;
    }
    el.insightWaves.classList.toggle('live', S.phase === 'listening' && S.level > 0.03);
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

/* -------------------------------------------------------------------- render */
function renderAll(full = false) {
  renderStatus();
  renderMascot();
  if (full || !S.transcript.length) renderCaptionsFull();
  else updatePartialOnly();
  applyAnalysisToInsight(false);
  if (S.points.length) schedulePointRotate();
  if (!S.points.length && !S.fallback) renderInsightLoading();
}

/* --------------------------------------------------------------- interactions */
function bindEvents() {
  el.quoteOverlay.addEventListener('click', closeQuote);
  el.termPopup.addEventListener('click', () => finishTerm(true, true));
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' || e.key === ' ' || e.key === 'Enter') {
      if (S.activePopup && S.activePopup.kind === 'quote') {
        e.preventDefault();
        closeQuote();
      } else if (S.activePopup && S.activePopup.kind === 'term') {
        e.preventDefault();
        finishTerm(true, true);
      }
    }
  });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && SID && !S.wsOpen && !S.reconnectTimer) connect();
  });
}

/* ------------------------------------------------------------------ QR code */
const QR_POLL_MS = 3000;
let qrStamp = '';

async function pollQrcode() {
  try {
    const res = await fetch('/api/qrcode', { cache: 'no-store' });
    if (!res.ok) return;
    const qr = await res.json();
    const stamp = `${qr.enabled}|${qr.caption}|${qr.url}`;
    if (stamp === qrStamp) return;
    qrStamp = stamp;
    if (!qr.enabled) {
      el.qr.hidden = true;
      document.body.classList.remove('has-qr');
      return;
    }
    el.qrImg.src = qr.url;
    // 跑马灯：轨道里放两段完全相同的文案，循环平移 -50% 时无缝衔接
    const text = qr.caption || '扫码查看大会纪要';
    el.qrCaption.textContent = '';
    for (let i = 0; i < 2; i += 1) {
      const span = document.createElement('span');
      span.textContent = text;
      el.qrCaption.appendChild(span);
    }
    el.qr.hidden = false;
    document.body.classList.add('has-qr');
  } catch { /* 服务未就绪时保持现状 */ }
}

function init() {
  el.insightChip = document.getElementById('insightChip');
  bindEvents();
  buildWaves();
  startWaves();
  renderCaptionsEmpty();
  renderInsightLoading();
  renderStandby();
  void pollQrcode();
  setInterval(() => { void pollQrcode(); }, QR_POLL_MS);
  if (SID) {
    connect();
    startWatchdog();
  }
}

init();
