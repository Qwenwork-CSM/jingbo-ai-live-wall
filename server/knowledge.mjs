import fs from 'node:fs';
import path from 'node:path';

/**
 * 会前知识库：热词 / 同音纠错 / 名词解释 / 背景资料。
 * 由导播台上传文档后提取并保存，供语音识别与内容分析使用。
 */

export const LIMITS = {
  hotwords: 300,
  aliases: 300,
  glossary: 200,
  context: 6000,
  corpus: 8000,
};

const clean = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

export function emptyKnowledge() {
  return { hotwords: [], aliases: {}, glossary: [], context: '', updatedAt: 0 };
}

export function normalizeKnowledge(input = {}) {
  const out = emptyKnowledge();

  const hotwords = Array.isArray(input.hotwords) ? input.hotwords : [];
  const seen = new Set();
  for (const w of hotwords) {
    const word = clean(w, 30);
    if (!word || seen.has(word)) continue;
    seen.add(word);
    out.hotwords.push(word);
    if (out.hotwords.length >= LIMITS.hotwords) break;
  }

  const aliasSrc = input.aliases && typeof input.aliases === 'object' ? input.aliases : {};
  for (const [rawWrong, rawRight] of Object.entries(aliasSrc)) {
    const wrong = clean(rawWrong, 20);
    const right = clean(rawRight, 30);
    if (!wrong || !right || wrong === right) continue;
    out.aliases[wrong] = right;
    if (Object.keys(out.aliases).length >= LIMITS.aliases) break;
  }

  const glossary = Array.isArray(input.glossary) ? input.glossary : [];
  const seenTerms = new Set();
  for (const g of glossary) {
    const term = clean(g?.term ?? g?.name, 30);
    const definition = clean(g?.definition ?? g?.explain ?? g?.meaning, 220);
    if (!term || !definition || seenTerms.has(term.toLowerCase())) continue;
    seenTerms.add(term.toLowerCase());
    out.glossary.push({ term, definition });
    if (out.glossary.length >= LIMITS.glossary) break;
  }

  out.context = String(input.context ?? '').trim().slice(0, LIMITS.context);
  out.updatedAt = Number.isFinite(input.updatedAt) ? input.updatedAt : 0;
  return out;
}

export function loadKnowledge(root) {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(root, 'knowledge.json'), 'utf8'));
    return normalizeKnowledge(raw);
  } catch {
    return emptyKnowledge();
  }
}

export function saveKnowledge(root, knowledge) {
  const file = path.join(root, 'knowledge.json');
  fs.writeFileSync(file, JSON.stringify(knowledge, null, 2), 'utf8');
}

/** 语音识别上下文偏置文本（corpus_text），控制在上限内。 */
export function buildAsrCorpus(knowledge) {
  const k = knowledge || emptyKnowledge();
  const parts = [];
  if (k.hotwords.length) parts.push(`专有名词与热词：${k.hotwords.join('、')}。`);
  if (k.glossary.length) parts.push(`术语：${k.glossary.map((g) => g.term).join('、')}。`);
  if (k.context) parts.push(`背景：${k.context}`);
  return parts.join('\n').slice(0, LIMITS.corpus);
}

/** 同音纠错：把识别结果里的错词替换成正确写法（长词优先）。 */
export function applyAliases(text, knowledge) {
  const k = knowledge || emptyKnowledge();
  const keys = Object.keys(k.aliases).sort((a, b) => b.length - a.length);
  let out = String(text ?? '');
  for (const wrong of keys) {
    if (!wrong || !out.includes(wrong)) continue;
    out = out.split(wrong).join(k.aliases[wrong]);
  }
  return out;
}

/** 注入分析提示词的词表说明。 */
export function buildPromptBlock(knowledge) {
  const k = knowledge || emptyKnowledge();
  const blocks = [];
  if (k.hotwords.length) {
    blocks.push(`【专有名词表】语音识别可能把下列名词识别成同音错字，提炼时请按此表修正：${k.hotwords.join('、')}`);
  }
  const aliasPairs = Object.entries(k.aliases);
  if (aliasPairs.length) {
    blocks.push(`【已知错词对照】${aliasPairs.map(([w, r]) => `${w}→${r}`).join('；')}`);
  }
  if (k.glossary.length) {
    blocks.push(
      `【术语词表】讲话中若出现下列术语，terms 必须优先采用词表给出的定义（可结合语境补充 context），不要自行编造：\n${k.glossary.map((g) => `- ${g.term}：${g.definition}`).join('\n')}`,
    );
  }
  if (k.context) {
    blocks.push(`【大会背景资料】\n${k.context}`);
  }
  return blocks.join('\n\n');
}

export function knowledgeStats(knowledge) {
  const k = knowledge || emptyKnowledge();
  return {
    hotwords: k.hotwords.length,
    aliases: Object.keys(k.aliases).length,
    glossary: k.glossary.length,
    contextChars: k.context.length,
    updatedAt: k.updatedAt,
  };
}
