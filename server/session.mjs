import { AsrPipeline } from './asr.mjs';
import { analyzeTranscript, buildTranscriptText, explainTerm } from './analyzer.mjs';
import { isAllowedModel, modelLabel, redact, safeLog } from './env.mjs';
import { applyAliases, buildAsrCorpus } from './knowledge.mjs';

const DEMO_SCRIPT = [
  '各位京博的伙伴，大家上午好。欢迎来到2026年京博AI大会。',
  '今天我们只聊一件事：AI 到底怎样真正提升组织的盈利能力。',
  '过去一年，我们把智能体放进生产、供应链和财务的一线场景，让数据多跑路，让员工少跑腿。',
  '第一个变化发生在排产协同。过去计划、执行、异常处理是三套系统，信息要靠人来回搬运。',
  '今年我们引入了 PTP 机制，把计划、执行和异常处理连成一个闭环，异常响应从小时级缩短到分钟级。',
  '第二个变化是知识沉淀。老师傅的经验不再只留在脑子里，而是被记录下来，变成每个人都能调用的助手。',
  '当然，AI 不是一阵风。我们坚持三条原则：先解决真问题，再谈新技术；先小步试点，再规模复制。',
  '第三，让一线员工成为 AI 的使用者和创造者，而不是被替代的人。',
  '接下来，我们会通过 FDE 机制，把业务专家和 AI 工程师编成一个小组，直接扎到车间和项目现场。',
  '衡量转型成功与否，不看做了多少个智能体，而看利润表上有没有变化，看员工是不是真的轻松了。',
  '最后送大家一句话：AI 不会淘汰企业，但会用 AI 的企业，一定会走得更远。',
  '让我们一起，把京博的每一次决策，都建立在真实数据和智能洞察之上。谢谢大家。',
];

const ACTIVE_STATES = new Set(['connecting', 'listening']);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class LiveSession {
  constructor(id, ctx) {
    this.id = id;
    this.ctx = ctx; // { config, getModel, setModel, log }
    this.config = ctx.config;
    this.model = ctx.getModel();
    this.state = 'idle';
    this.source = 'display';
    this.sockets = new Set();
    this.transcript = [];
    this.partial = '';
    this.speaking = false;
    this.analysis = null;
    this.analysisMeta = null;
    this.analysisStatus = 'idle'; // idle | thinking | done | error
    this.analysisError = '';
    this.asrInfo = { state: 'idle', attempt: 0, reconnects: 0 };
    this.asr = null;
    this.finishingPipeline = null;
    this.bytesIn = 0;
    this.segSeq = 0;
    this.startedAt = null;
    this.activeMs = 0;
    this.resumedAt = null;
    this.demoIndex = 0;
    this.demoTimers = [];
    this.demoAutoStop = null;
    this.analysisRunning = false;
    this.analysisPending = false;
    this.analysisPendingForce = false;
    this.analysisTimer = null;
    this.analysisRetryTimer = null;
    this.firstPendingAt = 0;
    this.lastAnalysisStart = 0;
    this.analysisErrors = 0;
    this.lastAnalyzedCount = 0;
    this.explainSeq = 0;
    this.destroyed = false;
    this.runId = 0;
    this.updatedAt = Date.now();
    this.heartbeatTimer = setInterval(() => this._heartbeat(), 2500);
    this.idleTimer = null;
  }

  // ---------------------------------------------------------------- transport
  attach(ws) {
    if (this.destroyed) return;
    clearTimeout(this.idleTimer);
    this.idleTimer = null;
    this.sockets.add(ws);
    this.updatedAt = Date.now();
    this._send(ws, this._snapshot());
  }

  detach(ws) {
    this.sockets.delete(ws);
    this.updatedAt = Date.now();
    if (this.sockets.size === 0) this._armIdleCleanup(90000);
  }

  _send(ws, msg) {
    try {
      if (ws.readyState === 1) ws.send(JSON.stringify(msg));
    } catch {
      /* socket is going away */
    }
  }

  _broadcast(msg) {
    const raw = JSON.stringify(msg);
    for (const ws of this.sockets) {
      try {
        if (ws.readyState === 1) ws.send(raw);
      } catch {
        /* ignore per-socket failure */
      }
    }
  }

  _heartbeat() {
    if (this.destroyed) return;
    // 每 10 秒向每个连接发一次 WS ping：保活中间链路，并及时发现已断开的连接。
    this.heartbeatCount = (this.heartbeatCount || 0) + 1;
    if (this.heartbeatCount % 4 === 0) {
      for (const ws of this.sockets) {
        try { if (ws.readyState === 1) ws.ping(); } catch { /* ignore */ }
      }
    }
    this._broadcast({
      type: 'heartbeat',
      ts: Date.now(),
      state: this.state,
      asrState: this.asrInfo.state,
      bytesIn: this.bytesIn,
      segments: this.transcript.length,
    });
  }

  _armIdleCleanup(ms) {
    clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      if (this.sockets.size === 0) {
        this.ctx.log('session.cleanup', { session: this.id, state: this.state });
        this.destroy();
      }
    }, ms);
  }

  _snapshot() {
    return {
      type: 'snapshot',
      sessionId: this.id,
      state: this.state,
      source: this.source,
      speaking: this.speaking,
      transcript: this.transcript,
      partial: this.partial,
      analysis: this.analysis,
      analysisMeta: this.analysisMeta,
      analysisStatus: this.analysisStatus,
      analysisError: this.analysisError,
      model: this.model,
      modelLabel: modelLabel(this.model),
      asr: this.asrInfo,
      bytesIn: this.bytesIn,
      serverTime: Date.now(),
    };
  }

  // ------------------------------------------------------------------ control
  handleControl(msg) {
    if (!msg || typeof msg !== 'object' || this.destroyed) return;
    this.updatedAt = Date.now();
    switch (msg.type) {
      case 'start':
        this.start(typeof msg.source === 'string' ? msg.source : 'display');
        break;
      case 'reattach':
        clearTimeout(this.idleTimer);
        this.idleTimer = null;
        this._broadcast(this._snapshot());
        break;
      case 'pause':
        void this.pause();
        break;
      case 'resume':
        void this.resume();
        break;
      case 'stop':
        void this.stop();
        break;
      case 'reset':
        this.reset();
        break;
      case 'analyze.now':
        this._runAnalysis(true);
        break;
      case 'explain':
        void this._explain(msg.term);
        break;
      case 'set.model':
        this.setModel(msg.model);
        break;
      case 'ping':
        this._broadcast({ type: 'pong', ts: Date.now() });
        break;
      default:
        break;
    }
  }

  handleAudio(data) {
    if (this.destroyed) return;
    this.updatedAt = Date.now();
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
    if (!buf.length) return;
    if (this.state !== 'listening' && this.state !== 'connecting') return;
    if (this.source === 'demo') return;
    this.bytesIn += buf.length;
    if (this.asr) this.asr.sendAudio(buf);
  }

  // -------------------------------------------------------------- lifecycle
  start(source) {
    if (this.destroyed) return;
    // Starting always begins a fresh run on the same session, so a control
    // console and a display window attached to this session stay in sync.
    this.runId += 1;
    this._teardownActive();

    this.source = ['display', 'mic', 'demo'].includes(source) ? source : 'display';
    this.startedAt = Date.now();
    this.resumedAt = Date.now();
    this.activeMs = 0;
    this.transcript = [];
    this.partial = '';
    this.speaking = false;
    this.analysis = null;
    this.analysisMeta = null;
    this.analysisStatus = 'idle';
    this.analysisError = '';
    this.lastAnalyzedCount = 0;
    this.analysisErrors = 0;
    this.analysisRunning = false;
    this.analysisPending = false;
    this.analysisPendingForce = false;
    this.firstPendingAt = 0;
    this.lastAnalysisStart = 0;
    this.analysisTimer = null;
    this.analysisRetryTimer = null;
    this.bytesIn = 0;
    this.segSeq = 0;
    this.demoIndex = 0;
    this.demoTimers = [];
    this.demoAutoStop = null;
    this.asrInfo = { state: 'connecting', attempt: 0, reconnects: 0 };
    this.updatedAt = Date.now();

    this.ctx.log('session.start', { session: this.id, source: this.source, model: this.model });
    this._broadcast({
      type: 'reset',
      sessionId: this.id,
      state: this.source === 'demo' ? 'listening' : 'connecting',
      source: this.source,
      model: this.model,
      modelLabel: modelLabel(this.model),
      startedAt: this.startedAt,
      serverTime: Date.now(),
    });

    if (this.source === 'demo') {
      this.state = 'listening';
      this.asrInfo = { state: 'demo', attempt: 0, reconnects: 0 };
      this._broadcast({ type: 'status', state: this.state, source: this.source, asr: this.asrInfo });
      this._playDemo();
      return;
    }

    this.state = 'connecting';
    this.asrInfo = { state: 'connecting', attempt: 0, reconnects: 0 };
    this._broadcast({ type: 'status', state: this.state, source: this.source, asr: this.asrInfo });
    this.asr = this._createAsr();
    this.asr.start();
  }

  _teardownActive() {
    clearTimeout(this.analysisTimer);
    clearTimeout(this.analysisRetryTimer);
    this.analysisTimer = null;
    this.analysisRetryTimer = null;
    this._clearDemoTimers();
    const pipelines = [];
    if (this.asr) { pipelines.push(this.asr); this.asr = null; }
    if (this.finishingPipeline) { pipelines.push(this.finishingPipeline); this.finishingPipeline = null; }
    for (const p of pipelines) {
      try { p.removeAllListeners(); } catch { /* ignore */ }
      try { p.destroy(); } catch { /* ignore */ }
    }
  }

  reset() {
    if (this.destroyed) return;
    this.runId += 1;
    this._teardownActive();
    this.state = 'idle';
    this.source = 'display';
    this.startedAt = null;
    this.resumedAt = null;
    this.activeMs = 0;
    this.transcript = [];
    this.partial = '';
    this.speaking = false;
    this.analysis = null;
    this.analysisMeta = null;
    this.analysisStatus = 'idle';
    this.analysisError = '';
    this.asrInfo = { state: 'idle', attempt: 0, reconnects: 0 };
    this.bytesIn = 0;
    this.segSeq = 0;
    this.demoIndex = 0;
    this.analysisRunning = false;
    this.analysisPending = false;
    this.analysisPendingForce = false;
    this.firstPendingAt = 0;
    this.lastAnalysisStart = 0;
    this.analysisErrors = 0;
    this.lastAnalyzedCount = 0;
    this.updatedAt = Date.now();
    this.ctx.log('session.reset', { session: this.id });
    this._broadcast({ type: 'reset', sessionId: this.id, state: 'idle', serverTime: Date.now() });
  }

  _knowledge() {
    return this.ctx.getKnowledge ? this.ctx.getKnowledge() : null;
  }

  _createAsr() {
    const knowledge = this._knowledge();
    const corpusText = buildAsrCorpus(knowledge);
    if (corpusText) this.ctx.log('asr.corpus', { session: this.id, chars: corpusText.length });
    const pipeline = new AsrPipeline({
      apiKey: this.config.apiKey,
      wsUrl: this.config.asrUrl,
      model: this.config.asrModel,
      corpusText,
    });

    pipeline.on('state', (s) => {
      if (this.asr !== pipeline) return;
      this.asrInfo = {
        state: s.state,
        attempt: s.attempt || 0,
        reconnects: s.reconnects || 0,
        delay: s.delay || 0,
        queuedMs: s.queuedMs || 0,
        message: s.message || '',
      };
      if (this.state === 'connecting' && s.state === 'ready') {
        this.state = 'listening';
        this.ctx.log('session.listening', { session: this.id });
      }
      this._broadcast({ type: 'status', state: this.state, source: this.source, asr: this.asrInfo });
    });

    pipeline.on('partial', ({ itemId, text }) => {
      if (this.asr !== pipeline) return;
      if (this.state !== 'listening' && this.state !== 'connecting') return;
      const fixed = applyAliases(text, this._knowledge());
      this.partial = fixed;
      this._broadcast({ type: 'transcript.partial', itemId, text: fixed });
    });

    pipeline.on('final', ({ itemId, text }) => {
      if (this.asr !== pipeline && this.finishingPipeline !== pipeline) return;
      this._onFinal(text, itemId);
    });

    pipeline.on('speech', (speaking) => {
      if (this.asr !== pipeline) return;
      this.speaking = Boolean(speaking);
      this._broadcast({ type: 'speech', speaking: this.speaking });
    });

    pipeline.on('itemFailed', ({ code }) => {
      if (this.asr !== pipeline) return;
      this.partial = '';
      this._broadcast({ type: 'transcript.partial', text: '' });
      this._broadcast({
        type: 'notice',
        level: 'warn',
        code: 'item_failed',
        message: '有一小段语音识别失败，已自动跳过，后续转写继续。',
        detail: code,
      });
    });

    pipeline.on('providerError', ({ code, message }) => {
      this.ctx.log('asr.provider_error', { session: this.id, code, message });
      if (this.asr === pipeline) {
        this._broadcast({
          type: 'notice',
          level: 'warn',
          code: 'provider_error',
          message: '识别服务返回异常，正在自动恢复，请稍候…',
          detail: code,
        });
      }
    });

    pipeline.on('fatal', ({ code, message }) => {
      this.ctx.log('asr.fatal', { session: this.id, code, message });
      if (this.asr !== pipeline) return;
      this.asrInfo = { ...this.asrInfo, state: 'fatal', code, message };
      this._broadcast({ type: 'status', state: this.state, source: this.source, asr: this.asrInfo });
      this._broadcast({
        type: 'notice',
        level: 'error',
        code: 'asr_fatal',
        message: '语音识别服务配置异常，已停止重连。请检查识别模型与密钥配置后重新开始。',
        detail: redact(message || code || ''),
      });
    });

    pipeline.on('recovered', ({ reconnects }) => {
      if (this.asr !== pipeline) return;
      this.ctx.log('asr.recovered', { session: this.id, reconnects });
      this._broadcast({
        type: 'notice',
        level: 'ok',
        code: 'asr_recovered',
        message: '识别连接已自动恢复，转写继续，未完成的语音已补送。',
      });
    });

    pipeline.on('dropped', ({ reason, detail }) => {
      this.ctx.log('asr.dropped', { session: this.id, reason, detail: detail || '' });
    });

    pipeline.on('forceCommit', ({ afterMs }) => {
      this.ctx.log('asr.force_commit', { session: this.id, afterMs });
    });

    return pipeline;
  }

  _accumulateActive() {
    if (this.resumedAt) {
      this.activeMs += Math.max(0, Date.now() - this.resumedAt);
      this.resumedAt = null;
    }
  }

  _elapsedSec() {
    const ms = this.activeMs + (this.resumedAt ? Date.now() - this.resumedAt : 0);
    return Math.floor(ms / 1000);
  }

  async pause() {
    if (this.state !== 'listening' && this.state !== 'connecting') return;
    const rid = this.runId;
    this.ctx.log('session.pause', { session: this.id });
    this._accumulateActive();
    this.state = 'paused';
    this.speaking = false;
    this.partial = '';
    clearTimeout(this.analysisTimer);
    this.analysisTimer = null;
    this.firstPendingAt = 0;
    this._clearDemoTimers();
    this._broadcast({ type: 'status', state: this.state, source: this.source, asr: this.asrInfo });
    this._broadcast({ type: 'transcript.partial', text: '' });

    const pipeline = this.asr;
    this.asr = null;
    if (pipeline) {
      this.finishingPipeline = pipeline;
      pipeline.removeAllListeners('state');
      // Keep final/partial listeners briefly so the last utterance flushes.
      await pipeline.finish(3000);
      pipeline.removeAllListeners();
      pipeline.destroy();
      if (this.finishingPipeline === pipeline) this.finishingPipeline = null;
    }
    if (rid !== this.runId || this.destroyed) return;
    if (this.transcript.length && this.state === 'paused') this._runAnalysis(false);
  }

  async resume() {
    if (this.state !== 'paused') return;
    this.ctx.log('session.resume', { session: this.id });
    this.resumedAt = Date.now();
    if (this.source === 'demo') {
      this.state = 'listening';
      this._broadcast({ type: 'status', state: this.state, source: this.source, asr: this.asrInfo });
      this._playDemo();
      return;
    }
    this.state = 'connecting';
    this.asrInfo = { state: 'connecting', attempt: 0, reconnects: this.asrInfo.reconnects || 0 };
    this._broadcast({ type: 'status', state: this.state, source: this.source, asr: this.asrInfo });
    this.asr = this._createAsr();
    this.asr.start();
  }

  async stop() {
    if (!ACTIVE_STATES.has(this.state) && this.state !== 'paused') return;
    if (this.state === 'stopping') return;
    const rid = this.runId;
    this.ctx.log('session.stop', { session: this.id, segments: this.transcript.length });
    this._accumulateActive();
    this.state = 'stopping';
    this.speaking = false;
    clearTimeout(this.analysisTimer);
    this.analysisTimer = null;
    this._clearDemoTimers();
    this._broadcast({ type: 'status', state: this.state, source: this.source, asr: this.asrInfo });

    const pipeline = this.asr;
    this.asr = null;
    if (pipeline) {
      this.finishingPipeline = pipeline;
      pipeline.removeAllListeners('state');
      await pipeline.finish(4500);
      await sleep(220);
      pipeline.removeAllListeners();
      pipeline.destroy();
      if (this.finishingPipeline === pipeline) this.finishingPipeline = null;
    }

    if (rid !== this.runId || this.destroyed) return;
    this.partial = '';
    this.state = 'stopped';
    this._broadcast({ type: 'status', state: this.state, source: this.source, asr: this.asrInfo });
    this._broadcast({ type: 'transcript.partial', text: '' });

    if (this.transcript.length) {
      this._runAnalysis(true);
    }
  }

  // ---------------------------------------------------------------- transcript
  _onFinal(rawText, itemId) {
    const text = applyAliases(String(rawText || '').replace(/\s+/g, ' ').trim(), this._knowledge());
    if (!text) return;
    // Drop exact duplicate consecutive finals (can happen at reconnect boundary).
    const last = this.transcript[this.transcript.length - 1];
    if (last && last.text === text && Date.now() - last.ts < 4000) return;

    this.segSeq += 1;
    const segment = {
      id: `seg_${this.segSeq}`,
      text,
      at: this._elapsedSec(),
      ts: Date.now(),
      source: this.source,
      itemId: itemId || null,
    };
    this.transcript.push(segment);
    this.partial = '';
    this.updatedAt = Date.now();
    this._broadcast({ type: 'transcript.final', segment, partial: '' });

    if (this.state === 'listening' || this.state === 'connecting') this._scheduleAnalysis();
  }

  _scheduleAnalysis() {
    if (!this.transcript.length) return;
    if (this.state !== 'listening' && this.state !== 'connecting' && this.state !== 'paused') return;
    if (!this.firstPendingAt) this.firstPendingAt = Date.now();
    clearTimeout(this.analysisTimer);
    const maxWait = 6000;
    const waitLeft = maxWait - (Date.now() - this.firstPendingAt);
    const delay = waitLeft <= 0 ? 60 : Math.min(1500, waitLeft);
    this.analysisTimer = setTimeout(() => {
      this.analysisTimer = null;
      this._runAnalysis(false);
    }, delay);
  }

  async _runAnalysis(force = false) {
    if (this.destroyed || !this.transcript.length) return;
    if (this.analysisRunning) {
      this.analysisPending = true;
      if (force) this.analysisPendingForce = true;
      return;
    }
    if (this.state === 'stopping') return;
    const rid = this.runId;
    const forceRun = Boolean(force || this.analysisPendingForce);
    this.analysisPendingForce = false;
    if (!forceRun && this.transcript.length <= this.lastAnalyzedCount) return;

    this.analysisRunning = true;
    this.lastAnalysisStart = Date.now();
    this.firstPendingAt = 0;
    clearTimeout(this.analysisTimer);
    clearTimeout(this.analysisRetryTimer);
    this.analysisTimer = null;
    this.analysisRetryTimer = null;

    const model = this.model;
    this.analysisStatus = 'thinking';
    this.analysisError = '';
    this._broadcast({ type: 'analysis.status', status: 'thinking', model, modelLabel: modelLabel(model) });

    const countAtStart = this.transcript.length;
    try {
      const res = await analyzeTranscript({
        apiKey: this.config.apiKey,
        baseUrl: this.config.llmBaseUrl,
        model,
        transcriptText: buildTranscriptText(this.transcript),
        previous: this.analysis,
        knowledge: this._knowledge(),
      });
      if (this.destroyed || rid !== this.runId) return;
      if (model !== this.model) {
        // Model was switched while this request was in flight: drop the stale
        // result and force an immediate re-run with the newly selected model.
        this.analysisPending = true;
        this.analysisPendingForce = true;
        return;
      }
      this.analysis = res.analysis;
      this.analysisMeta = {
        model: res.model,
        modelLabel: res.modelLabel || modelLabel(model),
        elapsedMs: res.elapsedMs,
        updatedAt: Date.now(),
        versions: (this.analysisMeta?.versions || 0) + 1,
        segments: this.transcript.length,
        usage: res.usage || null,
      };
      this.lastAnalyzedCount = countAtStart;
      this.analysisErrors = 0;
      this.analysisStatus = 'done';
      this.analysisError = '';
      this._broadcast({ type: 'analysis.update', analysis: this.analysis, meta: this.analysisMeta });
      this._broadcast({ type: 'analysis.status', status: 'done', model, modelLabel: modelLabel(model) });
      this.ctx.log('analysis.ok', {
        session: this.id,
        model,
        ms: res.elapsedMs,
        segments: this.transcript.length,
        version: this.analysisMeta.versions,
      });
    } catch (err) {
      if (this.destroyed || rid !== this.runId) return;
      const detail = redact(err?.message || 'analysis failed');
      this.analysisErrors += 1;
      this.analysisStatus = 'error';
      this.analysisError = '分析服务暂时失败，已保留上一次结果，正在自动重试';
      this.ctx.log('analysis.error', { session: this.id, model, error: detail });
      this._broadcast({
        type: 'analysis.status',
        status: 'error',
        model,
        modelLabel: modelLabel(model),
        message: this.analysisError,
        detail: detail.slice(0, 180),
        retrying: true,
      });
      const isFinal = this.state === 'stopped';
      const attemptsLeft = isFinal ? this.analysisErrors < 3 : true;
      if (attemptsLeft) {
        const delay = Math.min(1500 * this.analysisErrors, 6000);
        this.analysisRetryTimer = setTimeout(() => {
          this.analysisRetryTimer = null;
          if (this.destroyed) return;
          if (this.transcript.length > this.lastAnalyzedCount || this.state === 'stopped' || this.state === 'paused') {
            this._runAnalysis(forceRun);
          }
        }, delay);
      } else {
        this._broadcast({ type: 'analysis.status', status: 'error', model, retrying: false, message: '分析服务多次重试仍未成功，请点击「立即分析」手动重试。', detail: detail.slice(0, 180) });
      }
    } finally {
      if (rid !== this.runId || this.destroyed) return;
      this.analysisRunning = false;
      const hasNew = this.transcript.length > this.lastAnalyzedCount;
      const canFollowUp = this.state === 'listening' || this.state === 'connecting' || this.state === 'paused';
      if (!this.destroyed && this.analysisPending && (canFollowUp || this.state === 'stopped')) {
        const nextForce = Boolean(this.analysisPendingForce || model !== this.model);
        this.analysisPending = false;
        this.analysisPendingForce = false;
        this.analysisTimer = setTimeout(() => {
          this.analysisTimer = null;
          this._runAnalysis(nextForce);
        }, 300);
      } else if (!this.destroyed && hasNew && canFollowUp && !this.analysisTimer && !this.analysisRetryTimer) {
        this._scheduleAnalysis();
      }
    }
  }

  async _explain(rawTerm) {
    const term = String(rawTerm || '').trim().slice(0, 40);
    if (!term) return;
    const rid = this.runId;
    const requestId = `ex_${++this.explainSeq}`;
    const model = this.model;
    this._broadcast({ type: 'explain.status', requestId, term, status: 'thinking' });
    try {
      const res = await explainTerm({
        apiKey: this.config.apiKey,
        baseUrl: this.config.llmBaseUrl,
        model,
        term,
        transcriptText: buildTranscriptText(this.transcript),
        knowledge: this._knowledge(),
      });
      if (this.destroyed || rid !== this.runId) return;
      this._broadcast({
        type: 'explain.result',
        requestId,
        term: res.term || term,
        definition: res.definition,
        context: res.context,
        model: res.model,
        modelLabel: res.modelLabel || modelLabel(model),
        elapsedMs: res.elapsedMs,
      });
      this.ctx.log('explain.ok', { session: this.id, model, ms: res.elapsedMs });
    } catch (err) {
      if (this.destroyed || rid !== this.runId) return;
      const detail = redact(err?.message || 'explain failed');
      this.ctx.log('explain.error', { session: this.id, model, error: detail });
      this._broadcast({
        type: 'explain.error',
        requestId,
        term,
        message: '名词解释生成失败，请稍后重试',
        detail: detail.slice(0, 160),
      });
    }
  }

  setModel(next) {
    if (!isAllowedModel(next) || next === this.model) return;
    this.model = next;
    this.ctx.setModel(next);
    this._broadcast({ type: 'model.changed', model: this.model, modelLabel: modelLabel(this.model) });
    this.ctx.log('model.switch', { session: this.id, model: this.model });
    if (this.transcript.length && this.state !== 'idle') this._runAnalysis(true);
  }

  // --------------------------------------------------------------------- demo
  _clearDemoTimers() {
    for (const t of this.demoTimers) clearTimeout(t);
    this.demoTimers = [];
    clearTimeout(this.demoAutoStop);
    this.demoAutoStop = null;
  }

  _playDemo() {
    if (this.state !== 'listening' || this.source !== 'demo') return;
    this._clearDemoTimers();
    if (this.demoIndex >= DEMO_SCRIPT.length) {
      this.demoAutoStop = setTimeout(() => {
        if (this.state === 'listening' && this.source === 'demo') void this.stop();
      }, 900);
      return;
    }
    const idx = this.demoIndex;
    const text = DEMO_SCRIPT[idx];
    const partial = (ratio) => text.slice(0, Math.max(1, Math.floor(text.length * ratio)));
    const t1 = setTimeout(() => {
      if (this.state !== 'listening' || this.source !== 'demo') return;
      this.speaking = true;
      this.partial = partial(0.42);
      this._broadcast({ type: 'speech', speaking: true });
      this._broadcast({ type: 'transcript.partial', itemId: `demo_${idx}`, text: this.partial });
    }, 450);
    const t2 = setTimeout(() => {
      if (this.state !== 'listening' || this.source !== 'demo') return;
      this.partial = partial(0.82);
      this._broadcast({ type: 'transcript.partial', itemId: `demo_${idx}`, text: this.partial });
    }, 1750);
    const t3 = setTimeout(() => {
      if (this.state !== 'listening' || this.source !== 'demo') return;
      this.speaking = false;
      this._broadcast({ type: 'speech', speaking: false });
      this.demoIndex = idx + 1;
      this._onFinal(text, `demo_${idx}`);
      this._playDemo();
    }, 3500);
    this.demoTimers.push(t1, t2, t3);
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.ctx.log('session.destroy', { session: this.id, segments: this.transcript.length });
    clearInterval(this.heartbeatTimer);
    clearTimeout(this.idleTimer);
    clearTimeout(this.analysisTimer);
    clearTimeout(this.analysisRetryTimer);
    this._clearDemoTimers();
    if (this.asr) {
      this.asr.destroy();
      this.asr = null;
    }
    for (const ws of this.sockets) {
      try { ws.close(1001, 'session closed'); } catch { /* ignore */ }
    }
    this.sockets.clear();
  }
}
