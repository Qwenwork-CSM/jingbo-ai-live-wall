import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(HERE, '..');

export const ANALYSIS_MODELS = [
  { id: 'qwen3.8-flash', label: '千问 3.8 Flash', short: 'Qwen 3.8 Flash' },
  { id: 'deepseek-v4.1-flash', label: 'DeepSeek 4.1 Flash', short: 'DS 4.1 Flash' },
];

let loaded = false;

export function loadEnv() {
  if (loaded) return;
  loaded = true;
  const file = path.join(ROOT, '.env.local');
  if (!fs.existsSync(file)) return;
  const raw = fs.readFileSync(file, 'utf8');
  for (const line of raw.split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z][A-Z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!m) continue;
    if (process.env[m[1]] === undefined) {
      process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  }
}

export function redact(input) {
  let s = typeof input === 'string' ? input : String(input ?? '');
  const secrets = [process.env.DASHSCOPE_API_KEY, process.env.API_KEY].filter(Boolean);
  for (const secret of secrets) {
    if (secret) s = s.split(secret).join('[REDACTED]');
  }
  s = s.replace(/sk-[A-Za-z0-9._\-]{8,}/g, '[REDACTED]');
  s = s.replace(/Bearer\s+[A-Za-z0-9._\-]+/gi, 'Bearer [REDACTED]');
  return s;
}

export function safeLog(event, meta = {}) {
  let extra = '';
  try {
    extra = Object.keys(meta).length ? ' ' + JSON.stringify(meta, (k, v) => {
      if (typeof v === 'string') return redact(v).slice(0, 400);
      return v;
    }) : '';
  } catch {
    extra = '';
  }
  const stamp = new Date().toISOString();
  console.log(`${stamp} [${event}]${extra}`);
}

export function isAllowedModel(model) {
  return ANALYSIS_MODELS.some((m) => m.id === model);
}

export function modelLabel(model) {
  return ANALYSIS_MODELS.find((m) => m.id === model)?.label || model;
}

export function getConfig() {
  loadEnv();
  const apiKey = process.env.DASHSCOPE_API_KEY || '';
  const settingsFile = path.join(ROOT, 'runtime-settings.json');
  let savedModel = '';
  try {
    if (fs.existsSync(settingsFile)) {
      const s = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
      if (isAllowedModel(s.model)) savedModel = s.model;
    }
  } catch {
    savedModel = '';
  }
  const envModel = process.env.ANALYSIS_MODEL;
  const defaultModel = savedModel || (isAllowedModel(envModel) ? envModel : ANALYSIS_MODELS[0].id);
  return {
    root: ROOT,
    publicDir: path.join(ROOT, 'public'),
    apiKey,
    keyConfigured: Boolean(apiKey),
    llmBaseUrl: (process.env.LLM_BASE_URL || 'https://dashscope.aliyuncs.com/compatible-mode/v1').replace(/\/+$/, ''),
    asrUrl: process.env.ASR_WS_URL || 'wss://dashscope.aliyuncs.com/api-ws/v1/realtime',
    asrModel: process.env.ASR_MODEL || 'qwen3-asr-flash-realtime',
    defaultModel,
    settingsFile,
    port: Number(process.env.PORT || 3000),
    host: process.env.HOST || '127.0.0.1',
  };
}

export function saveModelSetting(config, model) {
  if (!isAllowedModel(model)) return false;
  try {
    fs.writeFileSync(config.settingsFile, JSON.stringify({ model }, null, 2), 'utf8');
  } catch {
    // non-fatal: runtime still switches model for this process
  }
  return true;
}
