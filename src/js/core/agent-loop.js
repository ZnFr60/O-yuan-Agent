// agent-loop.js - 核心 Agent Loop（原生 function calling）
// 统一的工具调用循环：模型请求工具 → 执行 → 回填 → 继续推理，直到模型输出最终文本。
// 特性：任意深度循环（可配置上限）、并行工具调用、智能结果截断、工具钩子、图像工具多模态回填、错误恢复。
'use strict';
const logger = require('./logger');
const config = require('./config');
const fs = require('fs');
const path = require('path');
const provider = require('../deliberation/provider');
const toolRunner = require('../tools/tool-runner');
const hooks = require('./hooks');

const DEFAULT_MAX_STEPS = 50;
const DEFAULT_MAX_TOKENS = 4096;
const MAX_TOOL_RESULT_CHARS = 8000; // 单条工具结果回填模型的最大字符数
const SPILL_PREVIEW_CHARS = 2000;   // 落盘后仍回填给模型的预览长度
const MAX_RETRY_ON_ERROR = 1; // 模型调用失败时重试次数

class AgentLoop {
  // 超长工具结果：落盘 + 只回填预览，避免一次 web_fetch 吃掉半个上下文窗口。
  // 模型需要全文时可以用 read_file 自己分段读——这比直接截断丢弃信息更可靠。
  _spill(text) {
    try {
      const dir = path.join(config.root(), 'logs', 'spill');
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, 'tool-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8) + '.txt');
      fs.writeFileSync(file, text, 'utf8');
      return { file, bytes: Buffer.byteLength(text, 'utf8') };
    } catch (e) {
      logger.warn('工具结果落盘失败', { error: e.message });
      return null;
    }
  }

  // 截断工具结果，防止上下文爆炸（超限则落盘）
  _truncate(text, maxLen = MAX_TOOL_RESULT_CHARS) {
    if (!text) return text;
    const s = String(text);
    if (s.length <= maxLen) return s;
    const spilled = this._spill(s);
    if (spilled) {
      return s.slice(0, SPILL_PREVIEW_CHARS) +
        '\n\n...[输出过长，完整内容已落盘] 共 ' + spilled.bytes + ' 字节，文件: ' + spilled.file +
        '\n需要完整内容时，用 read_file 分段读取该文件（每次读 200 行以内）。';
    }
    return s.slice(0, maxLen) + '\n...[结果过长，已截断，共 ' + s.length + ' 字符]';
  }

  // 执行一次完整的 Agent Loop。
  async run(opts) {
    const {
      modelCfg,
      systemPrompt = '',
      userMessage,
      history = [],
      tools = null,
      maxSteps = config.get(['agentLoop', 'maxSteps']) || DEFAULT_MAX_STEPS,
      maxTokens = config.get(['agentLoop', 'maxTokens']) || DEFAULT_MAX_TOKENS,
      temperature,
      topP,
      stream = false,
      onToken = () => {},
      onToolStart = () => {},
      onToolEnd = () => {},
      onThink = () => {},
      onHeartbeat = () => {},
      signal = null
    } = opts;

    const toolDefs = tools || (toolRunner.isEnabled() ? toolRunner.toolSchemas() : []);
    const hasTools = toolDefs && toolDefs.length > 0;

    const messages = [];
    if (systemPrompt) messages.push({ role: 'system', content: systemPrompt });
    if (history && Array.isArray(history)) messages.push(...history);
    if (userMessage != null) {
      if (Array.isArray(userMessage)) {
        messages.push({ role: 'user', content: userMessage });
      } else {
        messages.push({ role: 'user', content: String(userMessage) });
      }
    }

    const toolCalls = [];
    let reasoningText = '';
    let steps = 0;
    let finalText = '';
    let lastError = null;
    let usageTotal = 0;
    let roundText = '';
    let roundStreamed = false;

    while (steps < maxSteps) {
      if (signal && signal.aborted) {
        return { text: finalText, toolCalls, reasoning: reasoningText, steps, finished: false, aborted: true };
      }

      steps++;
      let res;
      let retryCount = 0;
      while (true) {
        try {
          const callOpts = {
            temperature: temperature != null ? temperature : (modelCfg.temperature || 0.7),
            topP: topP != null ? topP : (modelCfg.topP || 1.0),
            timeoutMs: (modelCfg.timeoutMs || 120000) + 30000,
            maxTokens
          };
          if (hasTools) callOpts.tools = toolDefs;
          onHeartbeat('model_call');
          roundText = '';
          roundStreamed = false;
          if (stream) {
            // 真流式：token 边生成边吐出；工具调用分片在流末累积
            callOpts.onToken = (delta) => {
              roundText += delta;
              roundStreamed = true;
              onToken(delta);
            };
            callOpts.onThink = (text) => {
              if (!reasoningText) reasoningText = text;
            };
            res = await provider.stream(modelCfg, messages, callOpts);
          } else {
            res = await provider.call(modelCfg, messages, callOpts);
            roundText = res.content || '';
          }
          if (res && res.usage && res.usage.total_tokens) usageTotal += res.usage.total_tokens;
          break;
        } catch (e) {
          lastError = e;
          logger.warn('AgentLoop 模型调用失败', { error: e.message, step: steps, retry: retryCount });
          if (retryCount < MAX_RETRY_ON_ERROR) {
            retryCount++;
            onHeartbeat('retry:' + retryCount);
            await new Promise(r => setTimeout(r, 1000));
            continue;
          }
          if (!finalText) finalText = '模型调用失败: ' + e.message;
          return { text: finalText, toolCalls, reasoning: reasoningText, steps, finished: false, error: e.message, usageTotal };
        }
      }

      // 捕获模型思考
      if (res.reasoning && !reasoningText) {
        reasoningText = String(res.reasoning);
        onThink(reasoningText);
      }

      const calls = res.toolCalls || [];
      const text = roundText || res.content || '';

      // 本轮无工具调用：有内容则作为最终输出
      if (calls.length === 0) {
        finalText = text;
        // 兜底：流式模式下若模型未吐 token（服务端不支持流式），按块补吐，避免前端空白
        if (stream && finalText && !roundStreamed) {
          const chunkSize = 3;
          for (let i = 0; i < finalText.length; i += chunkSize) {
            if (signal && signal.aborted) break;
            onToken(finalText.slice(i, i + chunkSize));
            if (i % 30 === 0) await new Promise(r => setTimeout(r, 1));
          }
        }
        return { text: finalText, toolCalls, reasoning: reasoningText, steps, finished: true, usageTotal };
      }

      // 记录本轮 assistant 的 tool_calls
      messages.push({
        role: 'assistant',
        content: text,
        tool_calls: calls.map((c, ci) => ({
          id: c.id || ('call_' + steps + '_' + ci),
          type: 'function',
          function: { name: c.name, arguments: JSON.stringify(c.arguments || {}) }
        }))
      });

      // 并行执行工具（同一轮内完全相同的重复调用直接拦截，防止模型空转烧 token）
      const callIds = calls.map((c, ci) => c.id || ('call_' + steps + '_' + ci));
      const seenSigs = new Set();
      const results = await Promise.all(calls.map(async (tc, ci) => {
        const callId = callIds[ci];
        const toolName = tc.name;
        let toolArgs = tc.arguments || {};
        const sig = toolName + ':' + JSON.stringify(toolArgs);
        if (seenSigs.has(sig)) {
          const dupRes = { ok: false, error: '同一轮内重复调用 ' + toolName + '（参数完全相同），已跳过。请换一种方式或直接给出结论。' };
          toolCalls.push({ tool: toolName, args: toolArgs, result: dupRes, callId, duplicate: true });
          onToolEnd(toolName, dupRes);
          return { callId, result: dupRes, toolName, toolArgs };
        }
        seenSigs.add(sig);

        onToolStart(toolName, toolArgs);
        onHeartbeat('tool_start:' + toolName);

        const before = await hooks.trigger('tool:before', { tool: toolName, args: toolArgs });
        if (before.blocked) {
          const blockedRes = { ok: false, error: '工具被钩子拦截: ' + (before.reason || ''), hookBlocked: true };
          toolCalls.push({ tool: toolName, args: toolArgs, result: blockedRes, callId });
          onToolEnd(toolName, blockedRes);
          return { callId, result: blockedRes, toolName, toolArgs };
        }
        // 钩子可以改写工具参数（例如自动补上 --yes）
        if (before.data && before.data.args && typeof before.data.args === 'object') {
          toolArgs = before.data.args;
        }

        let toolRes;
        try {
          toolRes = await toolRunner.executeTool(toolName, toolArgs);
        } catch (e) {
          toolRes = { ok: false, error: '工具执行异常: ' + e.message };
        }

        // tool:after 可以追加一段上下文说明，会随工具结果一起回填给模型
        const after = await hooks.trigger('tool:after', { tool: toolName, args: toolArgs, result: toolRes });
        if (after && after.context) {
          toolRes = (toolRes && typeof toolRes === 'object')
            ? { ...toolRes, hookContext: after.context }
            : { ok: true, result: toolRes, hookContext: after.context };
        }

        toolCalls.push({ tool: toolName, args: toolArgs, result: toolRes, callId });
        onToolEnd(toolName, toolRes);
        return { callId, result: toolRes, toolName, toolArgs };
      }));

      // 回填工具结果（智能截断）
      for (const { callId, result, toolName } of results) {
        if (result.ok && result.result && result.result.png_base64) {
          messages.push({
            role: 'tool',
            tool_call_id: callId,
            content: [
              { type: 'text', text: '[工具 ' + toolName + ' 返回了屏幕截图，尺寸 ' + (result.result.width || '?') + 'x' + (result.result.height || '?') + '，请查看图像内容]' },
              { type: 'image_url', image_url: { url: 'data:image/png;base64,' + result.result.png_base64 } }
            ]
          });
        } else {
          const inner = (result.result && result.result.result != null) ? result.result.result : result.result;
          let toolText;
          if (result.ok && inner && inner.stdout != null) {
            toolText = '命令退出码 ' + inner.exitCode + '，stdout:\n' + this._truncate(inner.stdout) + (inner.stderr ? '\nstderr:\n' + this._truncate(inner.stderr) : '');
          } else if (result.ok) {
            toolText = this._truncate(JSON.stringify(result.result));
          } else {
            toolText = this._truncate(result.error || '工具调用失败');
          }
          messages.push({ role: 'tool', tool_call_id: callId, content: toolText });
        }
      }

      logger.info('AgentLoop 步骤完成', { step: steps, tools: calls.map(c => c.name).join(',') });
    }

    if (!finalText && messages.length) {
      const lastAssistant = [...messages].reverse().find(m => m.role === 'assistant' && m.content);
      if (lastAssistant) finalText = lastAssistant.content;
    }
    logger.warn('AgentLoop 达到最大步数', { maxSteps, toolCalls: toolCalls.length });
    return { text: finalText || '（已达到最大工具调用步数 ' + maxSteps + '，任务未完成）', toolCalls, reasoning: reasoningText, steps, finished: false, maxStepsReached: true, error: lastError ? lastError.message : undefined, usageTotal };
  }
}

module.exports = new AgentLoop();
