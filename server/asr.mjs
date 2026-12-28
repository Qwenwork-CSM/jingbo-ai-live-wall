import WebSocket from 'ws';
import { EventEmitter } from 'node:events';
import { redact } from './env.mjs';

const OPEN = WebSocket.OPEN;

/**
 * Fault-tolerant bridge to Bailian Qwen-ASR-Realtime.
 *
 * Design goals:
 *  - never silently stall: handshake / ready timeouts, WS ping-pong watchdog,
 *    automatic reconnect with backoff, bounded audio backlog queued while down.
 *  - finish() always flushes with `session.finish` and waits (bounded) for
 *    `session.finished` so the last utterance is not lost.
 */
export class AsrPipeline extends EventEmitter {
  constructor({
    apiKey,
    wsUrl,
    model,
    corpusText = '',
    connectTimeoutMs = 9000,
    readyTimeoutMs = 9000,
    heartbeatMs = 8000,
    heartbeatTimeoutMs = 22000,
    maxQueueSeconds = 45,
    forceCommitMs = Number(process.env.ASR_FORCE_COMMIT_MS || 12000),
  }) {
    super();
    this.apiKey = apiKey;
    this.wsUrl = wsUrl;
    this.model = model;
    this.corpusText = String(corpusText || '');
    this.corpusDisabled = false;
    this.connectTimeoutMs = connectTimeoutMs;
    this.readyTimeoutMs = readyTimeoutMs;
    this.heartbeatMs = heartbeatMs;
    this.heartbeatTimeoutMs = heartbeatTimeoutMs;
    this.maxQueueBytes = 16000 * 2 * maxQueueSeconds;
    this.forceCommitMs = forceCommitMs;
    this.segmentStartedAt = 0;
    this.lastCommitAt = 0;
    this.speaking = false;

    this.ws = null;
    this.gen = 0;
    this.wanted = false;
    this.finishing = false;
    this.ready = false;
    this.state = 'idle';
    this.attempt = 0;
    this.everReady = false;
    this.reconnects = 0;
    this.queue = [];
    this.queuedBytes = 0;
    this.droppedBytes = 0;
    this.sentBytes = 0;
    this.lastPong = 0;
    this.pingAt = 0;

    this.connectTimer = null;
    this.readyTimer = null;
    this.heartbeatTimer = null;
    this.reconnectTimer = null;
    this.finishTimer = null;

    this._finishPromise = null;
    this._resolveFinish = null;
    this._finishDone = false;
  }

  _setState(state, extra = {}) {
    this.state = state;
    this.emit('state', {
      state,
      attempt: this.attempt,
      reconnects: this.reconnects,
      queuedMs: Math.round((this.queuedBytes / 32000) * 1000),
      ...extra,
    });
  }

  start() {
    if (this.wanted || this.finishing) return;
    this.wanted = true;
    this._connect();
  }

  _connect() {
    if (!this.wanted || this.finishing) return;
    this._clearConnectTimers();
    const gen = ++this.gen;
    this.ready = false;
    this.segmentStartedAt = 0;
    this.lastCommitAt = 0;
    this.speaking = false;
    this._setState(this.attempt > 0 || this.everReady ? 'reconnecting' : 'connecting', {
      delay: 0,
    });

    const url = `${this.wsUrl}?model=${encodeURIComponent(this.model)}`;
    let ws;
    try {
      ws = new WebSocket(url, {
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          'OpenAI-Beta': 'realtime=v1',
        },
        handshakeTimeout: this.connectTimeoutMs,
        perMessageDeflate: false,
      });
    } catch (err) {
      this._drop(gen, 'connect_throw', redact(err?.message || err));
      return;
    }
    this.ws = ws;

    this.connectTimer = setTimeout(() => {
      if (gen === this.gen && !this.ready) this._drop(gen, 'connect_timeout');
    }, this.connectTimeoutMs + 500);

    ws.on('open', () => {
      if (gen !== this.gen) {
        try { ws.terminate(); } catch { /* ignore */ }
        return;
      }
      const transcription = { model: this.model, language: 'zh' };
      // 上下文偏置：把会前词表（专有名词/术语/背景）交给识别模型，减少同音错字。
      // 若服务端不接受该字段，onMessage 会自动降级为不带 corpus_text 重连，识别链路不会因此中断。
      if (this.corpusText && !this.corpusDisabled) transcription.corpus_text = this.corpusText;
      this._send(ws, {
        type: 'session.update',
        session: {
          modalities: ['text'],
          input_audio_format: 'pcm',
          sample_rate: 16000,
          input_audio_transcription: transcription,
          turn_detection: { type: 'server_vad', threshold: 0.2, silence_duration_ms: 700 },
        },
      });
      this.readyTimer = setTimeout(() => {
        if (gen === this.gen && !this.ready) this._drop(gen, 'ready_timeout');
      }, this.readyTimeoutMs);
    });

    ws.on('message', (data) => {
      if (gen !== this.gen) return;
      this._onMessage(gen, data);
    });

    ws.on('pong', () => {
      if (gen === this.gen) this.lastPong = Date.now();
    });

    ws.on('error', (err) => {
      if (gen !== this.gen) return;
      this.lastError = redact(err?.message || err);
    });

    ws.on('close', (code, reason) => {
      if (gen !== this.gen) return;
      this._drop(gen, `closed_${code}`, redact(reason?.toString?.() || ''));
    });

    ws.on('unexpected-response', (_req, res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => {
        if (gen === this.gen) {
          this._drop(gen, `handshake_${res.statusCode}`, redact(body.slice(0, 240)));
        }
      });
    });
  }

  _send(ws, obj) {
    if (ws && ws.readyState === OPEN) {
      try {
        ws.send(JSON.stringify(obj));
        return true;
      } catch {
        return false;
      }
    }
    return false;
  }

  _onMessage(gen, data) {
    let evt;
    try {
      evt = JSON.parse(typeof data === 'string' ? data : data.toString());
    } catch {
      return;
    }
    if (!evt || !evt.type) return;
    this.lastEventAt = Date.now();

    switch (evt.type) {
      case 'session.created':
        return;
      case 'session.updated': {
        if (this.ready) return;
        this.ready = true;
        this.attempt = 0;
        this._clearConnectTimers();
        const recovered = this.everReady;
        if (recovered) this.reconnects += 1;
        this.everReady = true;
        this._startHeartbeat(gen);
        this._flushQueue();
        this._setState('ready', { recovered });
        if (recovered) this.emit('recovered', { reconnects: this.reconnects });
        return;
      }
      case 'session.finished':
        this.emit('sessionFinished');
        if (this.finishing && this._resolveFinish) {
          setTimeout(() => this._resolveFinish?.(), 80);
        }
        return;
      case 'input_audio_buffer.speech_started':
        this.speaking = true;
        if (!this.segmentStartedAt) this.segmentStartedAt = Date.now();
        this.emit('speech', true);
        return;
      case 'input_audio_buffer.speech_stopped':
        this.speaking = false;
        this.emit('speech', false);
        return;
      case 'input_audio_buffer.committed':
      case 'conversation.item.created':
        return;
      case 'conversation.item.input_audio_transcription.text':
        if (!this.segmentStartedAt) this.segmentStartedAt = Date.now();
        this.emit('partial', {
          itemId: evt.item_id,
          text: `${evt.text ?? ''}${evt.stash ?? ''}`,
        });
        return;
      case 'conversation.item.input_audio_transcription.completed': {
        this.segmentStartedAt = 0;
        this.lastCommitAt = 0;
        this.speaking = false;
        this.emit('final', {
          itemId: evt.item_id,
          text: String(evt.transcript ?? evt.text ?? '').trim(),
        });
        return;
      }
      case 'conversation.item.input_audio_transcription.failed':
        this.emit('itemFailed', {
          itemId: evt.item_id,
          code: evt?.error?.code || 'item_failed',
        });
        return;
      case 'error': {
        const code = evt?.error?.code || evt?.code || 'provider_error';
        const message = redact(evt?.error?.message || evt?.message || 'ASR provider error');
        const rawMessage = String(evt?.error?.message || evt?.message || '');
        // 词表（corpus_text）不被接受时：关闭词表后重连，绝不因可选的偏置参数让识别链路中断。
        if (this.corpusText && !this.corpusDisabled && /corpus/i.test(rawMessage)) {
          this.corpusDisabled = true;
          this.emit('providerError', { code: 'corpus_disabled', message: '词表偏置未被识别服务接受，已自动关闭并重连' });
          this._drop(gen, 'corpus_rejected', message);
          return;
        }
        this.emit('providerError', { code, message });
        if (/invalid|unsupported|unauthor|forbidden|not_found/i.test(String(code))) {
          this._failFatal(gen, code, message);
        } else if (this.ready) {
          this._drop(gen, `provider_${code}`, message);
        }
        return;
      }
      default:
        return;
    }
  }

  _startHeartbeat(gen) {
    clearInterval(this.heartbeatTimer);
    this.lastPong = Date.now();
    this.pingAt = 0;
    this.heartbeatTimer = setInterval(() => {
      if (gen !== this.gen || !this.ready || !this.ws || this.ws.readyState !== OPEN) return;
      const now = Date.now();
      if (now - this.lastPong > this.heartbeatTimeoutMs) {
        this._drop(gen, 'heartbeat_timeout');
        return;
      }
      if (!this.pingAt || now - this.pingAt >= this.heartbeatMs) {
        this.pingAt = now;
        try {
          this.ws.ping();
        } catch {
          this._drop(gen, 'ping_failed');
          return;
        }
      }
      this._maybeForceCommit(gen);
    }, 1000);
  }

  _maybeForceCommit(gen) {
    if (!this.forceCommitMs || !this.ready || this.finishing || !this.segmentStartedAt) return;
    const now = Date.now();
    if (now - this.segmentStartedAt < this.forceCommitMs) return;
    if (this.lastCommitAt && now - this.lastCommitAt < 2500) return;
    if (!this.ws || this.ws.readyState !== OPEN) return;
    try {
      this.ws.send(JSON.stringify({ type: 'input_audio_buffer.commit' }));
      this.lastCommitAt = now;
      this.segmentStartedAt = now;
      this.emit('forceCommit', { afterMs: this.forceCommitMs });
    } catch {
      /* drop handler will reconnect if the socket is broken */
    }
  }

  _flushQueue() {
    if (!this.ready || !this.ws) return;
    while (this.queue.length) {
      const buf = this.queue.shift();
      this.queuedBytes -= buf.length;
      if (!this._sendAppend(buf)) {
        this.queue.unshift(buf);
        this.queuedBytes += buf.length;
        return;
      }
    }
  }

  _sendAppend(buf) {
    if (!this.ws || this.ws.readyState !== OPEN) return false;
    const ok = this._send(this.ws, {
      type: 'input_audio_buffer.append',
      audio: Buffer.from(buf).toString('base64'),
    });
    if (ok) this.sentBytes += buf.length;
    return ok;
  }

  _enqueue(buf) {
    this.queue.push(buf);
    this.queuedBytes += buf.length;
    while (this.queuedBytes > this.maxQueueBytes && this.queue.length > 1) {
      const old = this.queue.shift();
      this.queuedBytes -= old.length;
      this.droppedBytes += old.length;
    }
  }

  sendAudio(buf) {
    if (!this.wanted || this.finishing) return;
    const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
    if (!b.length) return;
    if (this.ready && this.ws && this.ws.readyState === OPEN) {
      if (this.ws.bufferedAmount > 2 * 1024 * 1024) {
        this._enqueue(b);
        return;
      }
      if (!this._sendAppend(b)) this._enqueue(b);
    } else {
      this._enqueue(b);
      if (!this.ws && !this.reconnectTimer) this._connect();
    }
  }

  _clearConnectTimers() {
    clearTimeout(this.connectTimer);
    clearTimeout(this.readyTimer);
    this.connectTimer = null;
    this.readyTimer = null;
  }

  _clearAllTimers() {
    this._clearConnectTimers();
    clearTimeout(this.reconnectTimer);
    clearInterval(this.heartbeatTimer);
    this.reconnectTimer = null;
    this.heartbeatTimer = null;
  }

  _failFatal(gen, code, message) {
    if (gen !== this.gen) return;
    this.gen += 1;
    this.wanted = false;
    this.ready = false;
    this._clearAllTimers();
    const ws = this.ws;
    this.ws = null;
    try { ws?.terminate(); } catch { /* ignore */ }
    this._setState('fatal', { code, message });
    this.emit('fatal', { code, message });
  }

  _drop(gen, reason, detail = '') {
    if (gen !== this.gen) return;
    this.gen += 1;
    this.ready = false;
    this._clearAllTimers();
    const ws = this.ws;
    this.ws = null;
    try { ws?.terminate(); } catch { /* ignore */ }
    this.emit('dropped', { reason, detail });

    if (this.finishing || !this.wanted) {
      this._resolveFinish?.();
      return;
    }

    this.attempt += 1;
    const delay = Math.min(400 * Math.pow(1.8, Math.min(this.attempt - 1, 6)), 5000);
    this._setState('reconnecting', { delay, reason });
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this._connect();
    }, delay);
  }

  finish(timeoutMs = 4500) {
    if (this._finishPromise) return this._finishPromise;
    this.finishing = true;
    this.wanted = false;
    this._clearAllTimers();
    this.queue = [];
    this.queuedBytes = 0;

    this._finishPromise = new Promise((resolve) => {
      this._resolveFinish = () => {
        if (this._finishDone) return;
        this._finishDone = true;
        clearTimeout(this.finishTimer);
        this.gen += 1;
        this.ready = false;
        const ws = this.ws;
        this.ws = null;
        try { ws?.terminate(); } catch { /* ignore */ }
        resolve();
      };
      const ws = this.ws;
      if (ws && ws.readyState === OPEN && this.ready) {
        try {
          ws.send(JSON.stringify({ type: 'session.finish' }));
        } catch {
          this._resolveFinish();
          return;
        }
        this.finishTimer = setTimeout(() => this._resolveFinish(), timeoutMs);
      } else {
        this._resolveFinish();
      }
    });
    return this._finishPromise;
  }

  destroy() {
    this.wanted = false;
    this.finishing = true;
    this.gen += 1;
    this._clearAllTimers();
    clearTimeout(this.finishTimer);
    this.queue = [];
    this.queuedBytes = 0;
    this.ready = false;
    const ws = this.ws;
    this.ws = null;
    try { ws?.terminate(); } catch { /* ignore */ }
    this.removeAllListeners();
  }
}
