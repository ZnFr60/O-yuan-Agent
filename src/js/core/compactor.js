// compactor.js - 上下文压缩
// 对齐 Claude Code / DSH 的做法：把较早的对话压成结构化摘要并重建关键状态，
// 而不是简单截断。触发条件有二：接近窗口上限（自动）、用户主动（手动 /compact）。
'use strict';
const config = require('./config');
const logger = require('./logger');
const sessionStore = require('./session');
const provider = require('../deliberation/provider');
const checkpoint = require('./checkpoint');

const KEEP_RECENT = 12;        // 压缩后保留最近多少条原始消息（约 6 轮）
const MIN_HISTORY = 16;        // 少于这个条数不压缩，压了反而丢信息
const CHARS_PER_TOKEN = 3.2;   // 中英文混排的粗略换算
const TRIGGER_RATIO = 0.72;    // 占可用窗口的比例达到此值触发自动压缩

// 估算会话当前占用的 token（含系统提示的粗估）
function estimateTokens(sessionId) {
  const s = sessionStore.get(sessionId);
  let chars = 0;
  if (s.summary && s.summary.text) chars += s.summary.text.length;
  for (const h of (s.history || [])) chars += String(h.content || '').length;
  return Math.round(chars / CHARS_PER_TOKEN);
}

// 模型可用窗口（拿不到就用保守默认值）
function windowFor(modelCfg) {
  const fromCfg = Number(modelCfg && modelCfg.contextWindow);
  if (fromCfg > 0) return fromCfg;
  return 32000;
}

class Compactor {
  // 是否该自动压缩
  shouldCompact(sessionId, modelCfg) {
    if (config.get(['compaction', 'enabled']) === false) return false;
    const s = sessionStore.get(sessionId);
    if (!s.history || s.history.length < MIN_HISTORY) return false;
    const used = estimateTokens(sessionId);
    const limit = windowFor(modelCfg) - (Number(modelCfg && modelCfg.maxTokens) || 4096);
    if (limit <= 0) return false;
    return used / limit >= TRIGGER_RATIO;
  }

  status(sessionId, modelCfg) {
    const s = sessionStore.get(sessionId);
    const used = estimateTokens(sessionId);
    const limit = windowFor(modelCfg);
    return {
      messages: (s.history || []).length,
      estimatedTokens: used,
      window: limit,
      ratio: limit ? Number((used / limit).toFixed(3)) : 0,
      hasSummary: !!(s.summary && s.summary.text),
      summaryAt: s.summaryAt || null
    };
  }

  // 生成结构化摘要。返回 { ok, summary, dropped }
  async compact(sessionId, modelCfg) {
    const s = sessionStore.get(sessionId);
    const history = s.history || [];
    if (history.length < MIN_HISTORY) {
      return { ok: false, error: '历史太短（' + history.length + ' 条），无需压缩' };
    }
    const splitAt = history.length - KEEP_RECENT;
    const old = history.slice(0, splitAt);
    const dialogue = old.map(h => (h.role === 'user' ? '用户: ' : '助手: ') + String(h.content || '').slice(0, 1200)).join('\n');

    // 关键状态：最近碰过的文件（来自检查点）+ 当前计划
    let touchedFiles = [];
    try {
      const cks = checkpoint.list(sessionId).slice(0, 6);
      const set = new Set();
      for (const c of cks) for (const f of c.files || []) if (!f.skipped) set.add(f.path);
      touchedFiles = Array.from(set).slice(0, 20);
    } catch (e) { /* 忽略 */ }

    const prompt = [
      '把下面这段对话压缩成结构化摘要，供后续继续工作时参考。',
      '要求：保留用户的目标与约束、已做出的决定、关键结论、未完成事项；丢弃寒暄和重复内容。',
      '只输出 JSON，不要其他文字，格式：',
      '{"text":"150-300字的中文摘要","files":["涉及的文件路径"],"openTasks":["未完成的事项"],"constraints":["用户明确提出的要求或限制"]}',
      '',
      '对话内容：',
      dialogue.slice(0, 24000)
    ].join('\n');

    let summary = null;
    try {
      const res = await provider.call(modelCfg, [{ role: 'user', content: prompt }], {
        temperature: 0.2,
        maxTokens: 1200,
        timeoutMs: 60000
      });
      const raw = String(res.content || '').trim();
      const match = raw.match(/\{[\s\S]*\}/);
      if (match) {
        const parsed = JSON.parse(match[0]);
        summary = {
          text: String(parsed.text || '').slice(0, 4000),
          files: Array.isArray(parsed.files) ? parsed.files.map(String).slice(0, 20) : touchedFiles,
          openTasks: Array.isArray(parsed.openTasks) ? parsed.openTasks.map(String).slice(0, 10) : [],
          constraints: Array.isArray(parsed.constraints) ? parsed.constraints.map(String).slice(0, 10) : []
        };
      }
    } catch (e) {
      logger.warn('摘要模型调用失败，回退为启发式摘要', { error: e.message });
    }

    // 模型不可用或输出不合法时的兜底：启发式摘要，至少不丢关键信息
    if (!summary || !summary.text) {
      const lines = [];
      for (const h of old.slice(-40)) {
        const t = String(h.content || '').replace(/\s+/g, ' ').trim();
        if (!t) continue;
        lines.push((h.role === 'user' ? '问: ' : '答: ') + t.slice(0, 200));
      }
      summary = {
        text: '[启发式摘要]\n' + lines.join('\n').slice(0, 3000),
        files: touchedFiles,
        openTasks: [],
        constraints: []
      };
    }
    if (!summary.files || !summary.files.length) summary.files = touchedFiles;

    sessionStore.applySummary(sessionId, summary);
    const dropped = sessionStore.dropOldHistory(sessionId, splitAt);
    logger.info('上下文已压缩', { sessionId, dropped, kept: KEEP_RECENT, summaryLen: summary.text.length });
    return { ok: true, dropped, kept: KEEP_RECENT, summary };
  }
}

module.exports = new Compactor();
