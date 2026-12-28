/** Fault-injection tests for the ASR bridge: abrupt upstream drop + backend initially unreachable. */
import { WebSocketServer } from 'ws';
import { AsrPipeline } from '../server/asr.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const chunk = Buffer.alloc(3200, 7);

function makeMock(port, { dropAfter = 0 } = {}) {
  const srv = new WebSocketServer({ port });
  const state = { connections: 0, appendCount: 0, bytes: 0, finished: 0, sockets: [] };
  srv.on('connection', (ws) => {
    state.connections += 1;
    state.sockets.push(ws);
    let localAppends = 0;
    ws.send(JSON.stringify({ type: 'session.created', session: {} }));
    ws.on('message', (data) => {
      let msg;
      try { msg = JSON.parse(data.toString()); } catch { return; }
      if (msg.type === 'session.update') {
        ws.send(JSON.stringify({ type: 'session.updated', session: {} }));
      } else if (msg.type === 'input_audio_buffer.append') {
        const buf = Buffer.from(msg.audio, 'base64');
        state.appendCount += 1;
        state.bytes += buf.length;
        localAppends += 1;
        if (state.emitPartial && localAppends === 1) {
          ws.send(JSON.stringify({ type: 'conversation.item.input_audio_transcription.text', item_id: 'i-partial', text: '持续讲话中', stash: '' }));
        }
        if (dropAfter && state.connections === 1 && localAppends >= dropAfter) {
          ws.terminate();
        }
      } else if (msg.type === 'session.finish') {
        state.finished += 1;
        ws.send(JSON.stringify({ type: 'session.finished' }));
        setTimeout(() => { try { ws.close(); } catch {} }, 30);
      } else if (msg.type === 'input_audio_buffer.commit') {
        state.commits = (state.commits || 0) + 1;
      }
    });
  });
  return { srv, state };
}

async function scenarioDrop() {
  const port = 18791;
  const mock = makeMock(port, { dropAfter: 8 });
  const states = [];
  const finals = [];
  let recovered = 0;
  const p = new AsrPipeline({ apiKey: 'test-key', wsUrl: `ws://127.0.0.1:${port}/ws`, model: 'mock-asr', heartbeatMs: 5000 });
  p.on('state', (s) => states.push(s.state));
  p.on('final', (f) => finals.push(f.text));
  p.on('recovered', () => { recovered += 1; });
  p.start();
  await sleep(120);
  const total = 60;
  for (let i = 0; i < total; i += 1) {
    p.sendAudio(chunk);
    await sleep(50);
  }
  await sleep(1600);
  // second connection should exist and have received every byte sent (none lost)
  const bytesOk = mock.state.bytes === total * chunk.length;
  const ok1 = mock.state.connections >= 2 && recovered === 1 && bytesOk;
  // now push one final transcript from the mock, then finish cleanly
  for (const ws of mock.state.sockets) {
    if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'i1', transcript: '重连后继续转写成功' }));
  }
  await sleep(150);
  p.sendAudio(chunk);
  await sleep(60);
  await p.finish(2500);
  const ok2 = finals.includes('重连后继续转写成功') && mock.state.finished >= 1;
  p.destroy();
  mock.srv.close();
  return { scenario: 'upstream-drop', ok: ok1 && ok2, connections: mock.state.connections, recovered, bytesReceived: mock.state.bytes, bytesSent: total * chunk.length + chunk.length, finals, finishedFrames: mock.state.finished, states };
}

async function scenarioBackendDown() {
  const port = 18792;
  let recovered = 0;
  const states = [];
  const p = new AsrPipeline({ apiKey: 'test-key', wsUrl: `ws://127.0.0.1:${port}/ws`, model: 'mock-asr' });
  p.on('state', (s) => states.push(s.state));
  p.on('recovered', () => { recovered += 1; });
  p.start();
  await sleep(200);
  for (let i = 0; i < 12; i += 1) p.sendAudio(chunk);
  await sleep(500);
  const mock = makeMock(port, {});
  // wait for retry to connect and flush
  const t0 = Date.now();
  while (Date.now() - t0 < 8000 && mock.state.bytes < 12 * chunk.length) await sleep(100);
  const ok1 = mock.state.bytes === 12 * chunk.length;
  const ok2 = states.includes('connecting') && states.includes('reconnecting') && states.includes('ready');
  await p.finish(2000);
  p.destroy();
  mock.srv.close();
  return { scenario: 'backend-down-then-up', ok: ok1 && ok2, connections: mock.state.connections, recovered, bytesReceived: mock.state.bytes, expectedBytes: 12 * chunk.length, states: states.slice(0, 12) };
}

async function scenarioForceCommit() {
  const port = 18793;
  const mock = makeMock(port, {});
  mock.state.emitPartial = true;
  const p = new AsrPipeline({ apiKey: 'test-key', wsUrl: `ws://127.0.0.1:${port}/ws`, model: 'mock-asr', forceCommitMs: 1500 });
  const states = [];
  p.on('state', (s) => states.push(s.state));
  p.start();
  await sleep(300);
  for (let i = 0; i < 40; i += 1) {
    p.sendAudio(chunk);
    await sleep(70);
  }
  await sleep(300);
  const ok = mock.state.commits >= 1 && mock.state.bytes === 40 * chunk.length;
  await p.finish(1500);
  p.destroy();
  mock.srv.close();
  return { scenario: 'force-commit-long-utterance', ok, commits: mock.state.commits || 0, bytesReceived: mock.state.bytes };
}

const results = [];
results.push(await scenarioDrop());
results.push(await scenarioBackendDown());
results.push(await scenarioForceCommit());
console.log(JSON.stringify(results, null, 2));
process.exit(results.every((r) => r.ok) ? 0 : 1);
