import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { WebSocketServer } from 'ws';
import {
  ANALYSIS_MODELS,
  getConfig,
  isAllowedModel,
  loadEnv,
  redact,
  safeLog,
  saveModelSetting,
} from './env.mjs';
import { LiveSession } from './session.mjs';
import { extractKnowledge } from './analyzer.mjs';
import {
  buildAsrCorpus,
  knowledgeStats,
  loadKnowledge,
  normalizeKnowledge,
  saveKnowledge,
} from './knowledge.mjs';

loadEnv();
const config = getConfig();

if (!config.keyConfigured) {
  console.error('缺少 DASHSCOPE_API_KEY：请在项目根目录的 .env.local 中配置后重启。');
  process.exit(1);
}

const sessions = new Map();
let currentModel = config.defaultModel;

/* ---------------------------------------------------------- 会前知识库 */
const KNOWLEDGE_FILE = path.join(config.root, 'knowledge.json');
let knowledge = loadKnowledge(config.root);
if (!fs.existsSync(KNOWLEDGE_FILE)) {
  // 首次运行给一份最小种子（可在导播台改）：大会名称 + 常见同音错字
  knowledge = normalizeKnowledge({
    hotwords: ['京博', '京小博', '2026年京博AI大会'],
    aliases: { 金箔: '京博', 金伯: '京博', 金博: '京博' },
    glossary: [],
    context: '',
  });
  knowledge.updatedAt = Date.now();
  try { saveKnowledge(config.root, knowledge); } catch { /* ignore */ }
}

function knowledgePublic() {
  return { ...knowledge, stats: knowledgeStats(knowledge), corpusChars: buildAsrCorpus(knowledge).length };
}

const ctx = {
  config,
  log: safeLog,
  getKnowledge: () => knowledge,
  getModel: () => currentModel,
  setModel: (model) => {
    if (!isAllowedModel(model)) return false;
    currentModel = model;
    saveModelSetting(config, model);
    return true;
  },
};

/* ------------------------------------------------------------ big-screen QR */
const QR_SETTINGS_FILE = path.join(config.root, 'qrcode-settings.json');
const QR_UPLOAD_TYPES = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp' };
const qrState = { enabled: true, caption: '扫码查看大会内容', image: 'qrcode.png', updatedAt: 0 };

function loadQrState() {
  try {
    const s = JSON.parse(fs.readFileSync(QR_SETTINGS_FILE, 'utf8'));
    if (typeof s.enabled === 'boolean') qrState.enabled = s.enabled;
    if (typeof s.caption === 'string') qrState.caption = s.caption.slice(0, 40);
    if (typeof s.image === 'string' && /^qrcode[\w.-]*\.(png|jpg|webp)$/.test(s.image)) qrState.image = s.image;
    if (Number.isFinite(s.updatedAt)) qrState.updatedAt = s.updatedAt;
  } catch { /* first run: keep defaults */ }
  if (!fs.existsSync(path.join(config.publicDir, qrState.image))) qrState.image = 'qrcode.png';
  if (!qrState.updatedAt) qrState.updatedAt = Date.now();
}

function saveQrState() {
  try {
    fs.writeFileSync(QR_SETTINGS_FILE, JSON.stringify(qrState, null, 2), 'utf8');
  } catch (err) {
    safeLog('qrcode.save_error', { error: err?.message || String(err) });
  }
}

function qrPublic() {
  return {
    enabled: qrState.enabled,
    caption: qrState.caption,
    url: `/${qrState.image}?v=${qrState.updatedAt}`,
    updatedAt: qrState.updatedAt,
  };
}

loadQrState();

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

function readBody(req, limit = 32 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error('body too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function serveStatic(req, res, pathname) {
  const rel = pathname === '/' ? '/index.html' : pathname;
  let decoded;
  try {
    decoded = decodeURIComponent(rel);
  } catch {
    res.writeHead(400).end('bad request');
    return;
  }
  const safeRel = decoded.replace(/\\/g, '/');
  const full = path.normalize(path.join(config.publicDir, safeRel));
  if (!full.startsWith(config.publicDir + path.sep) && full !== config.publicDir) {
    res.writeHead(403).end('forbidden');
    return;
  }
  fs.stat(full, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('not found');
      return;
    }
    const ext = path.extname(full).toLowerCase();
    const headers = {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': ext === '.html' ? 'no-cache' : 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'X-Frame-Options': 'DENY',
      'Content-Security-Policy':
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' ws: wss:; media-src 'self' blob:; font-src 'self'; base-uri 'none'; frame-ancestors 'none'",
    };
    fs.createReadStream(full).on('error', () => res.destroy()).pipe(res.writeHead(200, headers));
  });
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    const { pathname } = url;

    if (pathname === '/api/health' && req.method === 'GET') {
      return sendJson(res, 200, {
        ok: true,
        uptimeSec: Math.round(process.uptime()),
        keyConfigured: config.keyConfigured,
        model: currentModel,
        asrModel: config.asrModel,
        sessions: sessions.size,
        activeSessions: [...sessions.values()].filter((s) => ['connecting', 'listening', 'paused'].includes(s.state)).length,
      });
    }

    if (pathname === '/api/config' && req.method === 'GET') {
      return sendJson(res, 200, {
        models: ANALYSIS_MODELS,
        defaultModel: currentModel,
        asrModel: config.asrModel,
        keyConfigured: config.keyConfigured,
        version: '1.0.0',
      });
    }

    if (pathname === '/api/settings' && req.method === 'POST') {
      const raw = await readBody(req);
      let body;
      try { body = JSON.parse(raw || '{}'); } catch { return sendJson(res, 400, { ok: false, error: 'invalid json' }); }
      if (!isAllowedModel(body.model)) return sendJson(res, 400, { ok: false, error: 'unsupported model' });
      ctx.setModel(body.model);
      for (const s of sessions.values()) {
        if (s.bytesIn === 0 && s.state === 'idle') s.model = body.model;
      }
      return sendJson(res, 200, { ok: true, model: currentModel });
    }

    if (pathname === '/api/knowledge' && req.method === 'GET') {
      return sendJson(res, 200, knowledgePublic());
    }

    if (pathname === '/api/knowledge' && req.method === 'POST') {
      const raw = await readBody(req, 1024 * 1024);
      let body;
      try { body = JSON.parse(raw || '{}'); } catch { return sendJson(res, 400, { ok: false, error: 'invalid json' }); }
      const next = normalizeKnowledge({
        hotwords: body.hotwords,
        aliases: body.aliases,
        glossary: body.glossary,
        context: body.context,
      });
      next.updatedAt = Date.now();
      try {
        saveKnowledge(config.root, next);
      } catch (err) {
        safeLog('knowledge.save_error', { error: err?.message || String(err) });
        return sendJson(res, 500, { ok: false, error: '写入词表失败' });
      }
      knowledge = next;
      safeLog('knowledge.update', knowledgeStats(knowledge));
      return sendJson(res, 200, { ok: true, ...knowledgePublic() });
    }

    if (pathname === '/api/knowledge/extract' && req.method === 'POST') {
      const raw = await readBody(req, 2 * 1024 * 1024);
      let body;
      try { body = JSON.parse(raw || '{}'); } catch { return sendJson(res, 400, { ok: false, error: 'invalid json' }); }
      const text = String(body.text || '').trim();
      if (!text) return sendJson(res, 400, { ok: false, error: '请先上传文档或粘贴文本' });
      if (text.length > 20000) return sendJson(res, 400, { ok: false, error: '文档过长，请精简到 2 万字以内' });
      try {
        const res2 = await extractKnowledge({
          apiKey: config.apiKey,
          baseUrl: config.llmBaseUrl,
          model: currentModel,
          text,
        });
        const candidate = normalizeKnowledge(res2.raw);
        safeLog('knowledge.extract', {
          model: res2.model,
          ms: res2.elapsedMs,
          hotwords: candidate.hotwords.length,
          aliases: Object.keys(candidate.aliases).length,
          glossary: candidate.glossary.length,
        });
        return sendJson(res, 200, { ok: true, candidate, model: res2.modelLabel || res2.model, elapsedMs: res2.elapsedMs });
      } catch (err) {
        safeLog('knowledge.extract_error', { error: redact(err?.message || String(err)) });
        return sendJson(res, 502, { ok: false, error: '智能提取失败，可手动填写后保存' });
      }
    }

    if (pathname === '/api/qrcode' && req.method === 'GET') {
      return sendJson(res, 200, qrPublic());
    }

    if (pathname === '/api/qrcode' && req.method === 'POST') {
      const raw = await readBody(req, 8 * 1024 * 1024);
      let body;
      try { body = JSON.parse(raw || '{}'); } catch { return sendJson(res, 400, { ok: false, error: 'invalid json' }); }

      if (typeof body.image === 'string' && body.image) {
        const m = body.image.match(/^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=\s]+)$/);
        if (!m) return sendJson(res, 400, { ok: false, error: '仅支持 PNG / JPG / WebP 图片' });
        const buf = Buffer.from(m[2].replace(/\s+/g, ''), 'base64');
        if (!buf.length || buf.length > 6 * 1024 * 1024) {
          return sendJson(res, 400, { ok: false, error: '图片为空或超过 6MB' });
        }
        const name = `qrcode-upload${QR_UPLOAD_TYPES[m[1]]}`;
        try {
          fs.writeFileSync(path.join(config.publicDir, name), buf);
        } catch (err) {
          safeLog('qrcode.upload_error', { error: err?.message || String(err) });
          return sendJson(res, 500, { ok: false, error: '写入图片失败' });
        }
        qrState.image = name;
      }

      if (typeof body.enabled === 'boolean') qrState.enabled = body.enabled;
      if (typeof body.caption === 'string') qrState.caption = body.caption.trim().slice(0, 40);
      qrState.updatedAt = Date.now();
      saveQrState();
      safeLog('qrcode.update', { enabled: qrState.enabled, image: qrState.image });
      return sendJson(res, 200, { ok: true, ...qrPublic() });
    }

    if (pathname.startsWith('/api/')) {
      return sendJson(res, 404, { ok: false, error: 'not found' });
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405).end('method not allowed');
      return;
    }
    return serveStatic(req, res, pathname);
  } catch (err) {
    safeLog('http.error', { error: err?.message || String(err) });
    if (!res.headersSent) sendJson(res, 500, { ok: false, error: 'internal error' });
    else res.end();
  }
});

const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });

function getSession(sid) {
  let s = sessions.get(sid);
  // 会话被回收后必须重建：否则导播台用同一个 sid 重连会拿到一个已销毁的会话，
  // 表现为「一直收不到心跳、开始捕获没反应」。
  if (s && s.destroyed) {
    sessions.delete(sid);
    s = null;
  }
  if (!s) {
    s = new LiveSession(sid, ctx);
    sessions.set(sid, s);
  }
  return s;
}

server.on('upgrade', (req, socket, head) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname !== '/ws/live') {
      socket.destroy();
      return;
    }
    // Only allow same-origin local pages.
    const origin = req.headers.origin;
    if (origin) {
      const o = new URL(origin);
      if (!['127.0.0.1', 'localhost', '[::1]'].includes(o.hostname)) {
        socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
        socket.destroy();
        return;
      }
    }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  } catch {
    socket.destroy();
  }
});

wss.on('connection', (ws, req) => {
  let sid;
  try {
    const url = new URL(req.url, 'http://localhost');
    sid = String(url.searchParams.get('sid') || '').slice(0, 64);
  } catch {
    sid = '';
  }
  if (!/^[a-zA-Z0-9_-]{8,64}$/.test(sid)) {
    try { ws.close(1008, 'bad session id'); } catch { /* ignore */ }
    return;
  }
  let session;
  try {
    session = getSession(sid);
  } catch (err) {
    safeLog('ws.session_error', { error: err?.message || String(err) });
    ws.close(1011, 'session error');
    return;
  }
  session.attach(ws);

  ws.on('message', (data, isBinary) => {
    try {
      if (isBinary) {
        const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
        session.handleAudio(buf);
      } else {
        let msg;
        try { msg = JSON.parse(data.toString()); } catch { return; }
        session.handleControl(msg);
      }
    } catch (err) {
      safeLog('ws.message_error', { session: sid, error: err?.message || String(err) });
    }
  });
  ws.on('close', () => {
    session.detach(ws);
    if (session.destroyed) sessions.delete(sid);
  });
  ws.on('error', () => { /* close follows */ });
});

// Periodic cleanup of stale, socket-less sessions.
setInterval(() => {
  const now = Date.now();
  for (const [sid, s] of sessions.entries()) {
    if (s.destroyed) { sessions.delete(sid); continue; }
    const staleIdle = s.sockets.size === 0 && now - s.updatedAt > 10 * 60 * 1000;
    const staleStopped = s.state === 'stopped' && now - s.updatedAt > 30 * 60 * 1000;
    if (staleIdle || staleStopped) {
      s.destroy();
      sessions.delete(sid);
    }
  }
}, 60000).unref();

server.listen(config.port, config.host, () => {
  safeLog('server.start', {
    url: `http://${config.host}:${config.port}`,
    model: currentModel,
    asrModel: config.asrModel,
    keyConfigured: config.keyConfigured,
  });
});

server.on('error', (err) => {
  console.error(`[server.error] ${redact(err?.message || err)}`);
  process.exit(1);
});

function shutdown() {
  safeLog('server.shutdown');
  for (const s of sessions.values()) s.destroy();
  sessions.clear();
  wss.close();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
process.on('uncaughtException', (err) => {
  safeLog('uncaught_exception', { error: err?.stack || err?.message || String(err) });
});
process.on('unhandledRejection', (err) => {
  safeLog('unhandled_rejection', { error: err?.stack || err?.message || String(err) });
});
