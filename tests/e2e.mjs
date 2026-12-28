/**
 * End-to-end check against a running local server:
 *  - opens /ws/live, starts a session, streams PCM16/16k mono in real time
 *  - verifies ASR partial/final events, live analysis updates, stop flush and final analysis
 * Usage: node tests/e2e.mjs [pcmFile] [--fast]
 */
import fs from 'node:fs';
import WebSocket from 'ws';

const file = process.argv[2] || 'tests/fixtures/sample_16k.pcm';
const fast = process.argv.includes('--fast');
const pcm = fs.readFileSync(file);
const sid = 'e2e' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

const summary = { partials: 0, finals: [], analysisUpdates: [], statuses: [], notices: [], errors: [] };
let firstPartialAt = null;
let streamStartAt = null;
let lastAnalysisAt = null;
let finalAnalysisAfterStop = false;
let stopping = false;

const ws = new WebSocket(`ws://127.0.0.1:3000/ws/live?sid=${sid}`);
const hardTimeout = setTimeout(() => {
  console.error('FAIL: hard timeout. summary=', JSON.stringify({ finals: summary.finals.length, analysisUpdates: summary.analysisUpdates.length, phase: lastPhase }));
  try { ws.close(); } catch {}
  process.exit(1);
}, 90000);

let lastPhase = 'idle';
let finished = false;

function finish(code) {
  if (finished) return;
  finished = true;
  clearTimeout(hardTimeout);
  try { ws.close(); } catch {}
  const ok = code === 0;
  console.log(ok ? 'PASS' : 'FAIL');
  console.log(JSON.stringify({
    sid,
    statuses: summary.statuses,
    partialEvents: summary.partials,
    firstPartialAfterMs: firstPartialAt && streamStartAt ? firstPartialAt - streamStartAt : null,
    finals: summary.finals,
    analysisUpdates: summary.analysisUpdates,
    notices: summary.notices,
    errors: summary.errors,
  }, null, 2));
  process.exit(code);
}

function startStreaming() {
  if (streamStartAt) return;
  streamStartAt = Date.now();
  const chunk = 3200; // 100ms @16k mono pcm16
  let offset = 0;
  const interval = fast ? 30 : 100;
  const sendNext = () => {
    if (ws.readyState !== WebSocket.OPEN) return;
    if (offset >= pcm.length) {
      console.log('audio stream sent', pcm.length, 'bytes in', Date.now() - streamStartAt, 'ms');
      setTimeout(() => {
        stopping = true;
        console.log('sending stop');
        ws.send(JSON.stringify({ type: 'stop' }));
      }, 1200);
      return;
    }
    const slice = pcm.subarray(offset, Math.min(offset + chunk, pcm.length));
    offset += chunk;
    ws.send(slice);
    setTimeout(sendNext, interval);
  };
  sendNext();
}

ws.on('open', () => {
  console.log('ws open; starting session');
  ws.send(JSON.stringify({ type: 'start', source: 'mic' }));
});

ws.on('message', (data, isBinary) => {
  if (isBinary) return;
  let msg;
  try { msg = JSON.parse(data.toString()); } catch { return; }
  const t = Date.now();
  switch (msg.type) {
    case 'snapshot':
      lastPhase = msg.state;
      break;
    case 'status': {
      lastPhase = msg.state;
      const key = `${msg.state}/${msg.asr?.state || '-'}`;
      if (summary.statuses[summary.statuses.length - 1] !== key) summary.statuses.push(key);
      if (msg.state === 'listening' && !streamStartAt) startStreaming();
      if (msg.state === 'stopped') {
        if (!stopping) summary.errors.push('stopped before stop was requested');
      }
      break;
    }
    case 'transcript.partial':
      summary.partials += 1;
      if (firstPartialAt === null && msg.text) firstPartialAt = t;
      break;
    case 'transcript.final':
      summary.finals.push({ at: msg.segment.at, text: msg.segment.text, afterStop: stopping });
      console.log('FINAL:', msg.segment.text);
      break;
    case 'analysis.status':
      if (msg.status === 'error') summary.errors.push(msg.detail || msg.message);
      if (msg.status === 'done' && stopping) finalAnalysisAfterStop = true;
      break;
    case 'analysis.update': {
      lastAnalysisAt = t;
      const a = msg.analysis;
      summary.analysisUpdates.push({
        version: msg.meta?.versions,
        model: msg.meta?.model,
        ms: msg.meta?.elapsedMs,
        afterStop: stopping,
        topic: a.topic,
        summary: a.summary,
        points: a.points?.length,
        quotes: a.quotes?.map((q) => q.text),
        terms: a.terms?.map((x) => `${x.term}:${x.definition}`),
      });
      console.log('ANALYSIS v' + msg.meta?.versions, 'afterStop=' + stopping, 'ms=' + msg.meta?.elapsedMs, JSON.stringify({ points: a.points?.length, quotes: a.quotes?.length, terms: a.terms?.map((x) => x.term) }));
      if (stopping) {
        setTimeout(() => finish(summary.finals.length && finalAnalysisAfterStop ? 0 : 1), 300);
      }
      break;
    }
    case 'notice':
      summary.notices.push({ level: msg.level, code: msg.code, message: msg.message });
      break;
    case 'error':
      summary.errors.push(msg.message);
      break;
    default:
      break;
  }
});

ws.on('error', (e) => { summary.errors.push('ws error: ' + e.message); });
ws.on('close', () => {
  if (!finished) {
    console.error('ws closed before completion; phase=', lastPhase);
    finish(1);
  }
});

// safety: if stopped but no afterStop analysis update arrives within 25s, fail
setInterval(() => {
  if (stopping && lastPhase === 'stopped' && !finalAnalysisAfterStop) {
    if (!finish._t) finish._t = Date.now();
    if (Date.now() - finish._t > 25000) {
      summary.errors.push('final analysis did not arrive within 25s after stop');
      finish(1);
    }
  }
}, 1000);
