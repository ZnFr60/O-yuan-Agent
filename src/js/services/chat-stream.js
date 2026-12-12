// chat-stream.js - 流式聊天服务（SSE）
// 事件协议：
//   plan       → {phases:[...], current:0}         工作流规划
//   todo       → {steps:[{id,text,status}], current}  计划表
//   status     → {phase, message, progress}        阶段状态
//   tool_call  → {tool, status:'running'|'done', detail}  工具调用
//   token      → {delta}                           模型流式输出
//   think      → {text}                            模型思考
//   done       → {text, mode, strategy, ...}       完成
'use strict';
const config = require('../core/config');
const logger = require('../core/logger');
const roles = require('../core/roles');
const kb = require('../core/kb');
const scheduler = require('../deliberation/scheduler');
const provider = require('../deliberation/provider');
const features = require('../core/features');
const sessionStore = require('../core/session');
const toolRunner = require('../tools/tool-runner');
const risk = require('../tools/risk');
const permissions = require('../core/permissions');
const agentLoop = require('../core/agent-loop');
const planMode = require('../core/plan-mode');
const skills = require('../core/skills');
const checkpoint = require('../core/checkpoint');
const compactor = require('../core/compactor');
const approval = require('../core/approval');
const toolSummary = require('../core/tool-summary');

class ChatStreamService {
  planWorkflow({ useRag, useSearch, hasRole, canDeliberate }) {
    const phases = ['规划'];
    if (useRag) phases.push('知识检索');
    if (useSearch) phases.push('联网搜索');
    if (hasRole) phases.push('角色装配');
    phases.push(canDeliberate ? '多模型合议' : '模型生成');
    phases.push('输出');
    return phases;
  }

  // 让模型自动规划任务步骤（快速调用，只输出 JSON 步骤列表）
  async autoPlanSteps(modelCfg, userMessage) {
    try {
      const planPrompt = '你是一个任务规划器。请分析用户任务，将其分解为 3-6 个清晰的执行步骤。' +
        '只返回 JSON 数组，每个元素是一个步骤描述字符串，不要有其他文字。' +
        '例如：["分析需求","搜索资料","整理结果"]\n\n用户任务：' + userMessage;
      const res = await provider.call(modelCfg, [
        { role: 'user', content: planPrompt }
      ], { temperature: 0.3, maxTokens: 500, timeoutMs: 30000 });
      let text = (res.content || '').trim();
      // 提取 JSON 数组
      const match = text.match(/\[[\s\S]*?\]/);
      if (match) {
        const steps = JSON.parse(match[0]);
        if (Array.isArray(steps) && steps.length > 0) {
          return steps.slice(0, 8).map((s, i) => ({ id: i, text: String(s).slice(0, 100), status: 'pending' }));
        }
      }
    } catch (e) {
      logger.warn('自动规划失败', { error: e.message });
    }
    return null;
  }

  // 合议 + 工具共存：让非主模型并行给出意见，供带工具的主模型参考
  // （原实现里合议模式会完全绕过 agent loop，一旦配了第二个模型就静默失去工具能力）
  async collectAdvice(primaryModel, message, basePrompt, kbSnippets, searchResults, thinkLevel, emit, phaseName) {
    const others = scheduler.eligibleModels().filter(m => m.id !== primaryModel.id);
    if (!others.length) return '';
    emit('status', { phase: phaseName, message: '征询 ' + others.length + ' 个模型的意见…', progress: 60 });
    const advices = await Promise.all(others.map(async (m) => {
      try {
        const msgs = scheduler.buildMessages(basePrompt, message, m, '', kbSnippets, searchResults, thinkLevel);
        const p = scheduler.thinkParams(m, thinkLevel);
        const res = await provider.call(m, msgs, {
          temperature: p.temperature, topP: p.topP,
          timeoutMs: Math.min(m.timeoutMs || 60000, 60000),
          maxTokens: 1024
        });
        scheduler.recordSuccess(m.id);
        return { name: m.name || m.id, text: String(res.content || '').trim() };
      } catch (e) {
        scheduler.recordFailure(m.id);
        logger.warn('合议征询失败', { model: m.id, error: e.message });
        return null;
      }
    }));
    const ok = advices.filter(a => a && a.text);
    if (!ok.length) return '';
    emit('status', { phase: phaseName, message: '已收集 ' + ok.length + ' 份参考意见', progress: 63 });
    return '[其他模型的参考意见，仅供借鉴，最终由你决策]\n' +
      ok.map(a => '【' + a.name + '】\n' + a.text.slice(0, 1500)).join('\n\n');
  }

  async handleStream(message, session, emit, signal) {
    const sessionId = (session && session.sessionId) || 'default';
    // 审批请求要通过当前这条 SSE 推给前端
    approval.setEmitter(emit);
    const thinkLevel = config.get(['think', 'level']) != null ? config.get(['think', 'level']) : 5;
    const useRag = config.get(['rag', 'enabled']) && kb.enabled;
    const useSearch = config.get(['search', 'enabled']);
    const hasRole = roles.enabled && !!roles.selectedRole;
    const canDeliberate = scheduler.canDeliberate();
    const phases = this.planWorkflow({ useRag, useSearch, hasRole, canDeliberate });

    emit('plan', { phases, current: 0 });
    emit('status', { phase: '规划', message: '正在分析任务…', progress: 5 });

    // ---- SSE 心跳：长时间工具执行时保持连接 ----
    let heartbeatTimer = setInterval(() => {
      emit('heartbeat', { t: Date.now() });
    }, 15000);

    // ---- 自动任务规划 ----
    // 每次都规划会固定多花一次模型调用；默认只对较长/多步的请求规划，可配置强制开关
    let todoSteps = null;
    const autoPlanCfg = config.get(['agentLoop', 'autoPlan']);
    const shouldPlan = autoPlanCfg === true || (autoPlanCfg !== false && String(message || '').length > 60);
    const primaryModel = scheduler.eligibleModels()[0];
    if (primaryModel && toolRunner.isEnabled() && shouldPlan) {
      emit('status', { phase: '规划', message: '正在生成执行计划…', progress: 8 });
      todoSteps = await this.autoPlanSteps(primaryModel, message);
      if (todoSteps) {
        emit('todo', { steps: todoSteps, current: 0 });
        emit('status', { phase: '规划', message: '已生成 ' + todoSteps.length + ' 步计划', progress: 12 });
      }
    }

    // ---- 知识检索 ----
    let kbSnippets = [];
    if (useRag) {
      emit('status', { phase: '知识检索', message: '正在检索本地知识库…', progress: 15 });
      try {
        kbSnippets = await kb.search(message, config.get(['rag','maxRefs']));
        emit('status', { phase: '知识检索', message: '检索到 ' + kbSnippets.length + ' 个相关片段', progress: 25 });
      } catch (e) {
        emit('status', { phase: '知识检索', message: '检索失败: ' + e.message, progress: 25 });
      }
    }

    // ---- 联网搜索 ----
    let searchResults = [];
    if (useSearch) {
      emit('status', { phase: '联网搜索', message: '正在联网搜索…', progress: 35 });
      try {
        const st = require('../tools/search');
        searchResults = await st.search(message);
        emit('status', { phase: '联网搜索', message: '获得 ' + searchResults.length + ' 条结果', progress: 40 });
      } catch (e) {
        emit('status', { phase: '联网搜索', message: '搜索失败: ' + e.message, progress: 40 });
      }
    }

    // ---- 角色装配 ----
    let rolePrompt = '';
    if (hasRole) {
      rolePrompt = roles.renderSystemPrompt(roles.selectedRole);
      emit('status', { phase: '角色装配', message: '已装配角色「' + roles.selectedRole.name + '」', progress: 45 });
    }

    // ---- 历史上下文 ----
    // 接近窗口上限时先自动压缩，否则长任务会在中途直接断
    try {
      const compactModel = scheduler.getPrimaryModel() || scheduler.eligibleModels()[0];
      if (compactModel && compactor.shouldCompact(sessionId, compactModel)) {
        emit('status', { phase: '规划', message: '上下文接近上限，正在压缩历史…', progress: 50 });
        const cr = await compactor.compact(sessionId, compactModel);
        if (cr.ok) emit('status', { phase: '规划', message: '已压缩 ' + cr.dropped + ' 条早期对话', progress: 52 });
      }
    } catch (e) {
      logger.warn('自动压缩失败', { error: e.message });
    }
    const historyPrompt = features.isEnabled('sessionMemory') ? sessionStore.buildHistoryPrompt(sessionId) : '';
    const roleId = hasRole ? roles.selectedRole.id : '';
    const toolNote = toolRunner.isEnabled() ? toolRunner.toolDescription() : '';
    const basePrompt = (historyPrompt ? historyPrompt + '\n\n' : '') + rolePrompt + (toolNote ? '\n\n' + toolNote : '');

    const phaseName = canDeliberate ? '多模型合议' : '模型生成';
    let finalText = '';
    let strategy = 'single';
    let turnTokens = 0;
    let lastCheckpointId = null;
    let turnSources = [];
    let contributors = [];
    let toolCalls = [];
    let reasoningText = '';
    let streamedByLoop = false;
    emit('status', { phase: phaseName, message: canDeliberate ? '并行调度 ' + scheduler.effectiveApiCount() + ' 个模型' : '单模型生成中…', progress: 55 });

    // ---- 自动截图注入 ----
    let autoScreenshotB64 = null;
    const guiCfg = config.get(['guiAgent']) || {};
    const guiOn = !!guiCfg.enabled && guiCfg.mode !== 'none';
    const screenIntent = /(屏幕|截屏|截图|看(看|一下)?(屏幕|桌面)|桌面|显示器|当前(屏幕|页面)|screen|screenshot|desktop)/i.test(message || '');
    if (guiOn && screenIntent && permissions.can('guiControl')) {
      try {
        const gui = require('../tools/gui-automation');
        const s = await gui.screenshot();
        if (s.ok && s.png_base64) {
          autoScreenshotB64 = s.png_base64;
          emit('status', { phase: phaseName, message: '已自动截取屏幕', progress: 60 });
          emit('tool_call', { tool: 'gui_screenshot', status: 'running', detail: '自动截屏' });
          emit('tool_call', { tool: 'gui_screenshot', status: 'done', detail: '截屏完成' });
          toolCalls.push({ tool: 'gui_screenshot', args: {}, result: { ok: true, width: s.width, height: s.height, image: true } });
        }
      } catch (e) {
        logger.warn('自动截屏失败', { error: e.message });
      }
    }

    const runSingle = async (modelCfg, retry = 0) => {
      let msgs;
      if (autoScreenshotB64 && retry === 0) {
        msgs = [
          { role: 'system', content: '你是O-yuan助手，可以查看图像。请基于屏幕截图内容直接回答用户，不要输出任何JSON或工具调用。' },
          { role: 'user', content: [
            { type: 'text', text: message },
            { type: 'image_url', image_url: { url: 'data:image/png;base64,' + autoScreenshotB64 } }
          ] }
        ];
      } else {
        msgs = scheduler.buildMessages(basePrompt, message, modelCfg, rolePrompt, kbSnippets, searchResults, thinkLevel);
      }
      const p = scheduler.thinkParams(modelCfg, thinkLevel);
      let firstTokenSent = false;
      const _r1 = await provider.stream(modelCfg, msgs, {
        temperature: p.temperature, topP: p.topP, timeoutMs: modelCfg.timeoutMs,
        maxTokens: Math.max(modelCfg.maxTokens || 2048, 2048),
        onToken: (delta) => {
          finalText += delta;
          if (!firstTokenSent) { emit('token', { delta, first: true }); firstTokenSent = true; }
          else emit('token', { delta });
        }
      });
      turnTokens += (_r1 && _r1.usage && _r1.usage.total_tokens) || 0;
      scheduler.recordSuccess(modelCfg.id);
      if (!finalText && retry < 1) {
        logger.warn('模型空输出，重试', { model: modelCfg.id });
        const simpleMsgs = [{ role: 'system', content: '你是O-yuan助手，请直接自然语言回答用户。' }, { role: 'user', content: message }];
        const sp = scheduler.thinkParams(modelCfg, thinkLevel);
        finalText = '';
        firstTokenSent = false;
        const _r2 = await provider.stream(modelCfg, simpleMsgs, {
          temperature: sp.temperature, topP: sp.topP, timeoutMs: modelCfg.timeoutMs,
          maxTokens: 2048,
          onToken: (delta) => {
            finalText += delta;
            if (!firstTokenSent) { emit('token', { delta, first: true }); firstTokenSent = true; }
            else emit('token', { delta });
          }
        });
        turnTokens += (_r2 && _r2.usage && _r2.usage.total_tokens) || 0;
      }
      strategy = 'single';
      contributors = [modelCfg.id];
    };

    // Agent 闭环：模型可多轮调用工具
    const agentLoopStep = async (modelCfg, extraSystem = '') => {
      if (!toolRunner.isEnabled() || !toolRunner.toolSchemas().length) return false;

      const loadedSkills = skills.loadedContent ? skills.loadedContent() : '';
      // 渐进加载第一层：只把技能索引（name + 简述）放进上下文，全文等 load_skill 按需拉取
      const skillIndex = skills.index ? skills.index() : '';
      // 项目指令文件（AGENTS.md 兼容）：写进系统提示，避免每次重复交代规范
      const projectDoc = readProjectInstructions();
      // 工具优先级必须写明：否则模型写文件也会去 run_command 拼 PowerShell，既脆弱又难排查
      const sysContent = [
        '你是 O-yuan（启原），一个可以调用工具完成实际任务的智能体。',
        '',
        '【工作方式】',
        '- 先了解现状再动手：不确定文件内容就 read_file 读，不确定目录结构就 list_dir/glob 看。',
        '- 改代码要最小化：优先用 edit_file 精确替换，不要整文件覆盖。',
        '- 多步任务先列计划再执行；每步做完就验证，不要攒到最后。',
        '- 命令执行后检查 exitCode 与 stderr；失败先读错误信息再决定怎么改，不要重复同一条命令。',
        '- 不要编造文件内容、命令输出或执行结果。没验证过的，就明说没验证。',
        '',
        '【工具选择（严格按此优先级）】',
        '1. 写文件 → write_file；改文件 → edit_file；读文件 → read_file（大文件用 offset/limit 分块）',
        '2. 列目录 → list_dir；按模式找文件 → glob；搜文件内容 → search_files',
        '3. 只有上面做不了的事（运行脚本、查系统状态、调外部程序）才用 run_command',
        '4. 看屏幕 → gui_screenshot；联网搜索 → web_search；查知识库 → kb_query',
        '5. 生成图片 → generate_image；委派独立任务 → subagent；分阶段编排 → workflow；加载技能 → load_skill',
        '6. 外部 MCP 工具名为 mcp_<server>_<tool>，能力由外部 server 提供，调用前先确认参数',
        '',
        '【输出规范】',
        '- 直接给结论，不要复述用户提问。',
        '- 代码块标注语言；文件路径用反引号包裹。',
        '- 不要用 emoji 当结构标记。',
        '- 失败时写清「哪一步失败、错误是什么、下一步建议」。',
        '',
        '【边界】',
        '- 操作受三级权限管控；被拒绝的操作不要尝试绕过。',
        '- 工具结果被截断时会给出落盘路径，需要全文就自己 read_file 读，不要靠猜测补全。',
        projectDoc ? '\n【项目指令（来自 ' + projectDoc.path + '）】\n' + projectDoc.text : '',
        extraSystem ? '\n' + extraSystem : '',
        basePrompt ? '\n' + basePrompt : '',
        skillIndex ? '\n[可用技能] 需要时用 load_skill 加载全文（初始只给索引，避免占满上下文）：\n' + skillIndex : '',
        loadedSkills ? '\n[已加载技能指令]\n' + loadedSkills : '',
        planMode.isActive() ? '\n' + planMode.guidance() : ''
      ].filter(Boolean).join('\n');

      let firstToken = true;
      let stepIdx = 0;
      let checkpointId = null;
      let loopResult;
      const toolTrack = new Map(); // toolName -> { args, at }，用于算耗时和补结果摘要
      try {
        // 本轮开始：建检查点，后续 write_file / edit_file 会在写入前快照
        checkpointId = checkpoint.begin(sessionId, { message: String(message || '').slice(0, 120) });
        loopResult = await agentLoop.run({
        modelCfg,
        systemPrompt: sysContent,
        userMessage: message,
        maxSteps: config.get(['agentLoop', 'maxSteps']) || 50,
        maxTokens: config.get(['agentLoop', 'maxTokens']) || 4096,
        stream: true,
        onToken: (delta) => {
          streamedByLoop = true;
          emit('token', { delta, first: firstToken });
          firstToken = false;
        },
        onToolStart: (toolName, args) => {
          toolTrack.set(toolName, { args: args || {}, at: Date.now() });
          emit('tool_call', { tool: toolName, status: 'running', detail: toolSummary.composeLine(toolName, args) });
          // 更新计划表状态
          if (todoSteps && stepIdx < todoSteps.length) {
            todoSteps[stepIdx].status = 'active';
            emit('todo', { steps: todoSteps, current: stepIdx });
            stepIdx++;
          }
        },
        onToolEnd: (toolName, result) => {
          const rec = toolTrack.get(toolName);
          const elapsedMs = rec ? (Date.now() - rec.at) : undefined;
          let detail;
          if (result && result.ok) {
            detail = toolSummary.composeLine(toolName, rec && rec.args, { result, elapsedMs });
          } else {
            const err = String((result && result.error) || '失败').slice(0, 80);
            detail = toolName + ' 失败: ' + err + (elapsedMs != null ? ' · ' + toolSummary.formatDuration(elapsedMs) : '');
          }
          // 收集「已用来源」：搜索结果的 URL、抓取过的页面、知识库片段
          try {
            const srcs = extractSources(toolName, result);
            if (srcs.length) {
              let changed = false;
              for (const s of srcs) {
                if (!turnSources.some(x => x.url === s.url)) { turnSources.push(s); changed = true; }
              }
              if (changed) emit('sources', { items: turnSources.slice(0, 30) });
            }
          } catch (e) { /* 来源提取失败不影响主流程 */ }
          emit('tool_call', { tool: toolName, status: 'done', detail, error: result && !result.ok ? result.error : undefined, elapsedMs });
        },
        onThink: (text) => {
          if (!reasoningText) {
            reasoningText = text;
            emit('think', { text });
          }
        },
        onHeartbeat: (phase) => {
          emit('heartbeat', { phase, t: Date.now() });
        },
        signal: signal || null
        });
      } finally {
        checkpoint.end();
      }

      // 检查错误
      if (loopResult.error && !loopResult.text) {
        finalText = '抱歉，处理过程中出现错误: ' + loopResult.error;
      } else if (loopResult.text) {
        finalText = loopResult.text;
      }
      toolCalls = loopResult.toolCalls || [];
      if (loopResult.reasoning && !reasoningText) reasoningText = loopResult.reasoning;

      // 标记剩余步骤完成
      if (todoSteps) {
        todoSteps.forEach((s, i) => {
          if (s.status === 'pending' || s.status === 'active') s.status = 'done';
        });
        emit('todo', { steps: todoSteps, current: todoSteps.length });
      }

      return { used: toolCalls.length > 0 || !!loopResult.text, tokens: loopResult.usageTotal || 0, checkpointId };
    };

    try {
      const toolsOn = toolRunner.isEnabled() && toolRunner.toolSchemas().length > 0;
      if (!canDeliberate || toolsOn) {
        // 工具优先：工具可用时必须走 agent loop，合议降级为「其他模型出意见」
        let m = null;
        if (session && session.modelId) {
          m = scheduler.eligibleModels().find(x => x.id === session.modelId);
        }
        if (!m) m = scheduler.getPrimaryModel() || scheduler.eligibleModels()[0];
        if (!m) throw new Error('没有可用模型');
        let advice = '';
        if (canDeliberate) {
          advice = await this.collectAdvice(m, message, basePrompt, kbSnippets, searchResults, thinkLevel, emit, phaseName);
        }
        emit('tool_call', { tool: 'model:' + m.id, status: 'running', detail: '开始生成…' });
        const stepRes = await agentLoopStep(m, advice);
        const usedTools = !!(stepRes && stepRes.used);
        if (stepRes && stepRes.tokens) turnTokens += stepRes.tokens;
        if (stepRes && stepRes.checkpointId) lastCheckpointId = stepRes.checkpointId;
        contributors = [m.id];
        strategy = canDeliberate ? 'deliberation+tool' : 'single+tool';
        if (!usedTools && !finalText) await runSingle(m);
        emit('tool_call', { tool: 'model:' + m.id, status: 'done' });
      } else {
        emit('status', { phase: phaseName, message: '合议调度中…', progress: 65 });
        const eligible = scheduler.eligibleModels();
        const results = await Promise.all(eligible.map(async (m) => {
          try {
            const msgs = scheduler.buildMessages(basePrompt, message, m, rolePrompt, kbSnippets, searchResults, thinkLevel);
            const p = scheduler.thinkParams(m, thinkLevel);
            const res = await provider.call(m, msgs, { temperature: p.temperature, topP: p.topP, timeoutMs: m.timeoutMs, maxTokens: m.maxTokens });
            scheduler.recordSuccess(m.id);
            return { modelId: m.id, weight: m.weight || 1, content: res.content, ok: true };
          } catch (e) {
            scheduler.recordFailure(m.id);
            return { modelId: m.id, weight: m.weight || 1, error: e.message, ok: false };
          }
        }));
        const ok = results.filter(r => r.ok);
        if (!ok.length) throw new Error('所有模型调用失败');
        const agg = await scheduler._aggregate(ok, { basePrompt, userMsg: message, rolePrompt, kbSnippets, searchResults, thinkLevel });
        finalText = agg.text;
        strategy = agg.strategy;
        contributors = agg.contributors || [];
        emit('status', { phase: phaseName, message: '合议完成（' + strategy + '）', progress: 80 });
      }
    } catch (e) {
      logger.error('聊天处理异常', { error: e.message });
      finalText = finalText || '处理失败: ' + e.message;
      emit('status', { phase: phaseName, message: '出错了: ' + e.message, progress: 55 });
    }

    // ---- 输出阶段 ----
    emit('status', { phase: '输出', message: '整理输出…', progress: 90 });
    if (!streamedByLoop && finalText) {
      const chunks = chunkText(finalText, 6);
      for (const c of chunks) {
        emit('token', { delta: c });
        await sleep(8);
      }
    }
    emit('status', { phase: '输出', message: '完成', progress: 100 });

    // 清理心跳
    clearInterval(heartbeatTimer);

    // 记录历史（token 用量优先取模型返回的真实 usage，取不到才退回估算）
    const recordedTokens = turnTokens || Math.max(1, Math.round(message.length / 2));
    risk.record({ tokens: recordedTokens, modelId: contributors[0], cost: risk.estimateCost(recordedTokens, contributors[0]) });
    if (toolCalls.length) sessionStore.recordEvent(sessionId, 'turn/tool_calls', { toolCalls });
    if (features.isEnabled('sessionMemory')) sessionStore.push(sessionId, message, finalText, { meta: toolCalls.length ? { toolCalls } : undefined });

    emit('done', { text: finalText, strategy, contributors, mode: canDeliberate ? 'deliberation' : 'single', sessionId, toolCalls, reasoning: reasoningText || undefined, todoSteps: todoSteps || undefined, checkpointId: lastCheckpointId || undefined });
    approval.clearEmitter();
  }
}

// 从工具结果中提取「已用来源」，用于长任务侧栏
function extractSources(toolName, result) {
  const out = [];
  const r = result && (result.result != null ? result.result : result);
  if (!r) return out;
  if (toolName === 'web_search' && Array.isArray(r)) {
    for (const item of r.slice(0, 10)) {
      if (item && item.url) out.push({ type: 'web', title: String(item.title || item.url).slice(0, 120), url: String(item.url) });
    }
  } else if (toolName === 'web_fetch' && r.url) {
    out.push({ type: 'page', title: String(r.finalUrl || r.url).slice(0, 120), url: String(r.finalUrl || r.url) });
  } else if (toolName === 'kb_query' && Array.isArray(r)) {
    for (const item of r.slice(0, 10)) {
      if (item) out.push({ type: 'kb', title: String(item.docId || item.snippet || '知识库片段').slice(0, 80), url: 'kb:' + (item.docId || '') });
    }
  }
  return out;
}

// 读取项目指令文件（兼容 AGENTS.md 约定）：仓库根 / 当前工作目录，上限 32KB
const MAX_PROJECT_DOC_BYTES = 32 * 1024;
function readProjectInstructions() {
  try {
    const fs = require('fs');
    const path = require('path');
    const candidates = [
      path.join(process.cwd(), 'AGENTS.md'),
      path.join(config.root(), 'AGENTS.md')
    ];
    for (const f of candidates) {
      if (!fs.existsSync(f)) continue;
      let text = fs.readFileSync(f, 'utf8');
      if (Buffer.byteLength(text, 'utf8') > MAX_PROJECT_DOC_BYTES) {
        text = text.slice(0, MAX_PROJECT_DOC_BYTES) + '\n...[AGENTS.md 超过 32KB，已截断]';
      }
      return { path: f, text };
    }
  } catch (e) { /* 读不到就当没有项目指令 */ }
  return null;
}

function chunkText(text, size) {
  const out = [];
  for (let i = 0; i < text.length; i += size) out.push(text.slice(i, i + size));
  return out;
}
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

module.exports = new ChatStreamService();
