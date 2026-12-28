import { redact, modelLabel } from './env.mjs';
import { buildPromptBlock } from './knowledge.mjs';

const ANALYSIS_SYSTEM_PROMPT = `你是「2026年京博AI大会」副屏实时听记的分析引擎。你会收到按时间顺序的演讲转写（来自实时语音识别，可能存在少量同音错字、口语重复、断句不准）。请把口语转写提炼成适合大屏展示的结构化中文内容。

必须只输出一个严格合法的 JSON 对象（不要 Markdown 代码块、不要解释文字），结构如下：
{
  "topic": "当前讲话的主题或环节，12 字以内",
  "summary": "截至目前的核心摘要，80-130 字，客观、凝练，不编造未出现的信息",
  "points": [{"title": "知识点标题，8-14 字", "detail": "一到两句话解释，40-70 字"}],
  "quotes": [{"text": "金句原文摘录，20-40 字"}],
  "terms": [{"term": "原文出现的专业术语或缩写", "definition": "面向普通听众的一句话白话解释，40-80 字", "context": "它在本段讲话中的具体含义或作用，25-50 字（直接写内容，不要加“在本段语境”之类前缀）"}]
}

要求：
1. points 输出 3-4 条，讲清“核心观点 / 怎么做 / 为什么重要”，避免空话套话。
2. quotes 输出 1-3 条，必须来自转写原文：可以删去口头禅和重复语气词，但不要改写成书面语；优先挑选观点鲜明、对仗、有比喻或有传播力的原话。不要把开场问候、感谢、流程性语句（如“大家好”“欢迎来到”“接下来”“谢谢大家”）当作金句；如果当前转写里还没有合适的金句，quotes 返回 []，不要硬凑。
3. terms 只提取真正需要解释的陌生概念、缩写或内部术语（如 PTP、FDE、RAG、Agent），普通词汇（如 数据、智能体、数字化）不解释；没有就返回 []，最多 4 个。若用户消息里提供了【术语词表】，讲话中一旦出现词表里的术语，就必须把它放进 terms 并采用词表定义。
4. definition 先给通用、准确的白话含义，再结合本段语境说明；如果是不确定的内部缩写，要注明“在当前语境下指……”。context 必须紧扣本次讲话内容，不要编造事实、数字、人名。
5. 结合“上一次分析”做增量更新：保留仍然成立的内容，用新转写修正和补充，不要重复堆砌；summary、points、quotes 面向“截至目前”的整段讲话，但重点体现最新进展。
6. 如遇语音识别造成的明显同音错字（如“金句”误识别），在提炼时自然修正；不确定的专有名词保留原文。
7. 全部使用简体中文，长度严格控制，适合大屏快速阅读。`;

const TERM_SYSTEM_PROMPT = `你是会议现场的名词解释助手，面向没有专业背景的参会者。只输出一个严格合法的 JSON 对象，不要 Markdown 代码块：
{"term":"术语原文","definition":"40-80 字白话解释：先说明它通常是什么意思，再说明在当前讲话语境下指什么","context":"25-50 字，说明它为什么在这里被提到、起什么作用（直接写内容，不要加“在本段语境”之类前缀）"}
要求：准确、克制；不确定时明确写“根据当前语境，它可能指……”，不要编造具体数据或来源。全部使用简体中文。`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function asText(v) {
  if (typeof v === 'string') return v.trim();
  if (v === null || v === undefined) return '';
  return String(v).trim();
}

function parseJsonLoose(content) {
  let s = String(content || '').trim();
  s = s.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
  const start = s.indexOf('{');
  const end = s.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) throw new Error('no JSON object in model output');
  return JSON.parse(s.slice(start, end + 1));
}

function normalizeAnalysis(raw) {
  const obj = raw && typeof raw === 'object' ? raw : {};
  const points = (Array.isArray(obj.points) ? obj.points : [])
    .map((p) => {
      if (typeof p === 'string') return { title: p.trim(), detail: '' };
      return {
        title: asText(p?.title || p?.name || p?.point),
        detail: asText(p?.detail || p?.description || p?.content || p?.explanation),
      };
    })
    .filter((p) => p.title || p.detail)
    .slice(0, 4);

  const seenQuotes = new Set();
  const quotes = (Array.isArray(obj.quotes) ? obj.quotes : [])
    .map((q) => ({ text: asText(typeof q === 'string' ? q : q?.text || q?.quote || q?.content) }))
    .filter((q) => {
      if (!q.text || seenQuotes.has(q.text)) return false;
      seenQuotes.add(q.text);
      return true;
    })
    .slice(0, 3);

  const seenTerms = new Set();
  const terms = (Array.isArray(obj.terms) ? obj.terms : [])
    .map((t) => ({
      term: asText(t?.term || t?.name || t?.word),
      definition: asText(t?.definition || t?.explain || t?.explanation || t?.meaning),
      context: asText(t?.context || t?.usage || t?.inContext),
    }))
    .filter((t) => {
      const key = t.term.toLowerCase();
      if (!t.term || !t.definition || seenTerms.has(key)) return false;
      seenTerms.add(key);
      return true;
    })
    .slice(0, 4);

  return {
    topic: asText(obj.topic).slice(0, 30),
    summary: asText(obj.summary),
    points,
    quotes,
    terms,
  };
}

function isMeaningful(a) {
  return Boolean(a.summary || a.points.length || a.quotes.length || a.terms.length);
}

async function chatCompletion({
  apiKey,
  baseUrl,
  model,
  messages,
  maxTokens = 1100,
  temperature = 0.3,
  timeoutMs = 30000,
  tries = 2,
  json = true,
}) {
  let lastError;
  for (let attempt = 1; attempt <= tries; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const t0 = Date.now();
    try {
      const body = {
        model,
        messages,
        temperature,
        max_tokens: maxTokens,
        enable_thinking: false,
      };
      if (json) body.response_format = { type: 'json_object' };
      const res = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      const text = await res.text();
      if (!res.ok) {
        const err = new Error(`LLM HTTP ${res.status}: ${redact(text.slice(0, 240))}`);
        err.status = res.status;
        throw err;
      }
      let data;
      try {
        data = JSON.parse(text);
      } catch {
        const err = new Error('LLM returned non-JSON response envelope');
        err.retryable = true;
        throw err;
      }
      const content = data?.choices?.[0]?.message?.content;
      if (!content) {
        const err = new Error('LLM returned empty content');
        err.retryable = true;
        throw err;
      }
      return {
        content,
        usage: data.usage || null,
        elapsedMs: Date.now() - t0,
        model: data.model || model,
      };
    } catch (err) {
      const aborted = err?.name === 'AbortError' || /aborted|timeout/i.test(err?.message || '');
      const status = err?.status;
      const retryable = err?.retryable || aborted || !status || status === 408 || status === 409 || status === 429 || status >= 500;
      lastError = aborted ? new Error(`LLM timeout after ${timeoutMs}ms`) : err;
      if (attempt >= tries || !retryable) break;
      await sleep(350 * Math.pow(2, attempt - 1) + Math.random() * 250);
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError || new Error('LLM request failed');
}

export function buildTranscriptText(segments = []) {
  const fmt = (sec) => {
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
  };
  let text = segments.map((s) => `[${fmt(s.at)}] ${s.text}`).join('\n');
  const MAX = 9000;
  if (text.length > MAX) text = `（更早内容已省略，请结合上一次摘要）\n${text.slice(-MAX)}`;
  return text;
}

export async function analyzeTranscript({ apiKey, baseUrl, model, transcriptText, previous = null, knowledge = null }) {
  const prevTxt = previous ? JSON.stringify(previous) : '无';
  const knowledgeBlock = buildPromptBlock(knowledge);
  const messages = [
    { role: 'system', content: ANALYSIS_SYSTEM_PROMPT },
    {
      role: 'user',
      content: `【会议背景】2026年京博AI大会，主题：用 AI 提升组织盈利能力。${knowledgeBlock ? `\n\n${knowledgeBlock}` : ''}\n\n【上一次分析】\n${prevTxt}\n\n【截至目前的演讲转写】\n${transcriptText}\n\n请基于以上内容输出更新后的 JSON。`,
    },
  ];

  let lastError;
  let lastRaw = '';
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const t0 = Date.now();
    try {
      const res = await chatCompletion({
        apiKey,
        baseUrl,
        model,
        messages: attempt === 1 ? messages : [
          ...messages,
          { role: 'assistant', content: lastRaw.slice(0, 1800) || '（上一次输出格式不合法）' },
          { role: 'user', content: '上一次输出不是合法的 JSON 或缺少有效内容。请只输出符合要求的严格 JSON 对象。' },
        ],
        maxTokens: 1100,
        temperature: 0.25,
        timeoutMs: 16000,
        tries: 1,
        json: true,
      });
      lastRaw = res.content;
      const raw = parseJsonLoose(res.content);
      const analysis = normalizeAnalysis(raw);
      if (!isMeaningful(analysis)) throw new Error('analysis is empty');
      return {
        analysis,
        model,
        modelLabel: modelLabel(model),
        elapsedMs: Date.now() - t0,
        usage: res.usage,
      };
    } catch (err) {
      lastError = err;
      const status = err?.status;
      const fatal = status && status >= 400 && status < 500 && status !== 408 && status !== 429;
      if (attempt >= 2 || fatal) break;
      await sleep(350 + Math.random() * 200);
    }
  }
  throw lastError || new Error('analysis failed');
}

export async function explainTerm({ apiKey, baseUrl, model, term, transcriptText = '', knowledge = null }) {
  const tail = transcriptText.length > 3500 ? transcriptText.slice(-3500) : transcriptText;
  const knowledgeBlock = buildPromptBlock(knowledge);
  const messages = [
    { role: 'system', content: TERM_SYSTEM_PROMPT },
    {
      role: 'user',
      content: `【需要解释的术语】${term}${knowledgeBlock ? `\n\n${knowledgeBlock}` : ''}\n\n【当前讲话的近期转写（供理解语境，可为空）】\n${tail || '（暂无）'}\n\n请输出 JSON。`,
    },
  ];
  let lastError;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      const t0 = Date.now();
      const res = await chatCompletion({
        apiKey,
        baseUrl,
        model,
        messages,
        maxTokens: 360,
        temperature: 0.2,
        timeoutMs: 12000,
        tries: 1,
        json: true,
      });
      const raw = parseJsonLoose(res.content);
      const out = {
        term: asText(raw?.term) || term,
        definition: asText(raw?.definition || raw?.explain || raw?.meaning),
        context: asText(raw?.context || raw?.usage),
      };
      if (!out.definition) throw new Error('empty term definition');
      return { ...out, model, modelLabel: modelLabel(model), elapsedMs: Date.now() - t0 };
    } catch (err) {
      lastError = err;
      if (attempt < 2) await sleep(300);
    }
  }
  throw lastError || new Error('explain failed');
}

const EXTRACT_SYSTEM_PROMPT = `你是大会直播前的资料整理助手。用户会给你一份文档（讲话稿、议程、术语表、公司简介等），请从中提取用于实时语音识别与名词解释的结构化信息。

只输出一个严格合法的 JSON 对象，不要 Markdown 代码块、不要解释文字：
{
  "hotwords": ["专有名词、公司名、产品名、人名、缩写，每项 2-15 字"],
  "aliases": {"识别时容易出现的同音错词": "正确写法"},
  "glossary": [{"term": "需要向听众解释的术语或内部名词", "definition": "40-120 字白话解释，必须依据文档内容，不得编造"}],
  "context": "这份文档的背景要点，300 字以内，供后续分析理解语境"
}

要求：
1. hotwords 只收文档里真实出现的专有名词与缩写，最多 60 个；普通词（数据、智能体、数字化）不要收。
2. aliases 只写有把握的同音误识别（例如把「京博」听成「金箔」就写 {"金箔":"京博"}），最多 40 组；不确定就不要写。
3. glossary 只收听众可能听不懂、需要解释的术语，最多 40 条；definition 必须来自文档，文档没解释清楚的不要收。
4. 全部使用简体中文；文档里没有的内容一律不要编造。`;

export async function extractKnowledge({ apiKey, baseUrl, model, text }) {
  const doc = String(text || '').trim().slice(0, 20000);
  if (!doc) throw new Error('文档内容为空');
  const res = await chatCompletion({
    apiKey,
    baseUrl,
    model,
    messages: [
      { role: 'system', content: EXTRACT_SYSTEM_PROMPT },
      { role: 'user', content: `【文档内容】\n${doc}\n\n请输出 JSON。` },
    ],
    maxTokens: 2400,
    temperature: 0.2,
    timeoutMs: 45000,
    tries: 2,
    json: true,
  });
  const raw = parseJsonLoose(res.content);
  return {
    raw,
    model,
    modelLabel: modelLabel(model),
    elapsedMs: res.elapsedMs,
  };
}
