// approval.js - 工具审批
// 用于「需要用户确认」的工具调用（MCP 外部工具、危险命令）。三种模式：
//   auto    - 直接放行（只读类）
//   prompt  - 需要确认，但同一工具可在本次会话内记住「总是允许」
//   approve - 每次都确认（高危）
// 审批请求通过 SSE 事件 approval/request 推给前端，用户在弹窗里决策。
'use strict';
const logger = require('./logger');

const DEFAULT_TIMEOUT = 120000; // 2 分钟没人理就按拒绝处理

class ApprovalManager {
  constructor() {
    this.pending = new Map(); // id -> { resolve, tool, args, createdAt, timer }
    this.emitter = null;
    this.allowlist = new Map(); // toolName -> expiresAt（会话内「总是允许」）
    this.stats = { requested: 0, allowed: 0, denied: 0, timeout: 0 };
  }

  // 由 chat-stream 在每轮开始时挂上当前 SSE 的 emit 函数
  setEmitter(fn) { this.emitter = fn; }
  clearEmitter() { this.emitter = null; }

  // 会话内记住「总是允许」
  rememberAllow(toolName, ttlMs) {
    if (!toolName) return;
    this.allowlist.set(String(toolName), Date.now() + (Number(ttlMs) || 3600000));
  }

  isRemembered(toolName) {
    const exp = this.allowlist.get(String(toolName));
    if (!exp) return false;
    if (exp < Date.now()) { this.allowlist.delete(String(toolName)); return false; }
    return true;
  }

  clearRemembered() { this.allowlist.clear(); }

  // 请求审批，返回 { allowed, note, remembered }
  request({ tool, args, mode, reason }) {
    if (mode === 'auto') return Promise.resolve({ allowed: true, mode });
    if (mode !== 'approve' && this.isRemembered(tool)) {
      return Promise.resolve({ allowed: true, mode, remembered: true });
    }
    const id = 'ap-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
    this.stats.requested++;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (!this.pending.has(id)) return;
        this.pending.delete(id);
        this.stats.timeout++;
        logger.warn('审批超时，按拒绝处理', { id, tool });
        resolve({ allowed: false, reason: '审批超时（' + Math.round(DEFAULT_TIMEOUT / 1000) + 's 未响应）' });
      }, DEFAULT_TIMEOUT);

      this.pending.set(id, { resolve, timer, tool, args, createdAt: Date.now() });

      if (this.emitter) {
        try {
          this.emitter('approval/request', {
            id,
            tool,
            args: args || {},
            mode: mode || 'prompt',
            reason: reason || ('工具 ' + tool + ' 请求执行'),
            timeoutMs: DEFAULT_TIMEOUT
          });
        } catch (e) {
          logger.warn('审批事件推送失败', { error: e.message });
        }
      } else {
        // 没有前端在听：不能静默放行，也不能无限等
        clearTimeout(timer);
        this.pending.delete(id);
        resolve({ allowed: false, reason: '没有可用的审批通道（无前端连接）' });
      }
    });
  }

  // 前端决策：allowed=true/false，remember=true 表示本次会话内不再询问
  decide(id, allowed, note, remember) {
    const rec = this.pending.get(id);
    if (!rec) return { ok: false, error: '审批请求不存在或已过期: ' + id };
    clearTimeout(rec.timer);
    this.pending.delete(id);
    if (allowed) {
      this.stats.allowed++;
      if (remember) this.rememberAllow(rec.tool);
    } else {
      this.stats.denied++;
    }
    rec.resolve({ allowed: !!allowed, note: note || '', remembered: !!remember });
    logger.info('审批决策', { id, tool: rec.tool, allowed: !!allowed, remember: !!remember });
    return { ok: true, id };
  }

  list() {
    return Array.from(this.pending.entries()).map(([id, r]) => ({
      id, tool: r.tool, args: r.args, createdAt: r.createdAt
    }));
  }

  snapshot() {
    return {
      pending: this.pending.size,
      remembered: Array.from(this.allowlist.keys()),
      stats: this.stats
    };
  }

  // 进程退出/会话中断时清理，避免悬挂的 Promise
  cancelAll(reason) {
    for (const [id, rec] of this.pending) {
      clearTimeout(rec.timer);
      try { rec.resolve({ allowed: false, reason: reason || '已取消' }); } catch (e) { /* ignore */ }
    }
    this.pending.clear();
  }
}

module.exports = new ApprovalManager();
