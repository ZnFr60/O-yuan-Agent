// hooks.js - 钩子系统（生命周期扩展点）
// 在关键事件点触发内部回调或外部脚本，外部脚本可以返回结构化决策：
//   { "block": true, "reason": "..." }   → 阻断本次操作
//   { "args": { ... } }                  → 修改工具参数（tool:before）
//   { "context": "..." }                 → 往上下文注入附加说明
// 脚本同时会通过 stdin 收到一份完整 JSON（event + ctx），比占位符更灵活。
// 配置：{ event, command, args: ["{tool}"], timeoutMs, onFailure: "block"|"allow", enabled }
//   onFailure 决定「脚本崩溃/超时时」是拦下还是放行；默认 block，避免策略失效后静默放行。
'use strict';
const { execFile } = require('child_process');
const config = require('./config');
const logger = require('./logger');

const EVENTS = [
  'session:start', 'session:end',
  'message:before', 'message:after',
  'tool:before', 'tool:after'
];

class HookRuntime {
  constructor() {
    this.hooks = [];
    this.hookMap = {};
  }

  init() {
    this.hooks = [];
    this.hookMap = {};
    const c = config.get(['hooks']) || {};
    // 兼容两种写法：hooks 直接是数组，或 { hooks: [...] }
    const list = Array.isArray(c) ? c : (Array.isArray(c.hooks) ? c.hooks : []);
    for (const h of list) {
      if (h && EVENTS.includes(h.event)) this.register(h);
    }
    logger.info('钩子系统初始化', { count: this.hooks.length });
  }

  register(hook) {
    if (!hook || !EVENTS.includes(hook.event)) return { ok: false, error: '未知事件: ' + (hook && hook.event) };
    const h = {
      id: hook.id || (hook.event + ':' + (hook.command || 'cb')),
      event: hook.event,
      command: hook.command || null,
      args: hook.args || [],
      callback: hook.callback || null,
      timeoutMs: hook.timeoutMs || hook.timeout || 10000,
      // 脚本崩了默认拦下：策略脚本失效时放行，比没有策略更危险
      onFailure: hook.onFailure === 'allow' ? 'allow' : 'block',
      enabled: hook.enabled !== false
    };
    this.hooks.push(h);
    if (!this.hookMap[h.event]) this.hookMap[h.event] = [];
    this.hookMap[h.event].push(h);
    return { ok: true, event: h.event, id: h.id, hook: h };
  }

  // 注册内部回调钩子，返回退订函数（退订时两份索引都要清）
  on(event, callback) {
    const r = this.register({ event, callback, enabled: true, args: [] });
    const h = r && r.hook;
    if (!h) return () => {};
    return () => {
      this.hooks = this.hooks.filter(x => x !== h);
      if (this.hookMap[event]) this.hookMap[event] = this.hookMap[event].filter(x => x !== h);
    };
  }

  has(event) { return !!(this.hookMap[event] && this.hookMap[event].length); }

  // 触发事件。返回 { blocked, reason, data, context }
  //   data 里 args 可能被外部脚本改写；context 是要注入模型的附加上下文
  async trigger(event, ctx = {}) {
    const hooks = this.hookMap[event] || [];
    if (!hooks.length) return { blocked: false, data: ctx, context: '' };
    logger.info('钩子触发', { event, count: hooks.length });
    let blocked = false;
    let reason = '';
    let contextParts = [];
    let cur = { ...ctx };

    for (const h of hooks) {
      if (!h.enabled) continue;
      const argList = this._buildArgs(h, { ...cur, event });
      try {
        if (h.callback) {
          const r = await h.callback({ event, ctx: cur, args: argList });
          if (r && r.block) { blocked = true; reason = r.reason || reason; break; }
          if (r && r.data) cur = { ...cur, ...r.data };
          if (r && r.context) contextParts.push(String(r.context));
          continue;
        }
        if (h.command) {
          const out = await this._exec(h, argList, { event, ...cur });
          if (out.decision) {
            if (out.decision.block === true) {
              blocked = true;
              reason = String(out.decision.reason || '钩子 ' + h.id + ' 要求阻断');
              break;
            }
            if (out.decision.args && typeof out.decision.args === 'object') {
              cur = { ...cur, args: { ...(cur.args || {}), ...out.decision.args } };
            }
            if (out.decision.context) contextParts.push(String(out.decision.context));
          }
          if (out.isError) {
            blocked = true;
            reason = '钩子执行失败（onFailure=' + h.onFailure + '）: ' + h.id;
            break;
          }
        }
      } catch (e) {
        logger.warn('钩子执行异常', { event, hook: h.id, error: e.message });
        // 内部回调抛异常同样按 onFailure 处理（默认 block 的语义只对外部脚本配置生效）
        if (h.onFailure === 'block' && h.command) { blocked = true; reason = '钩子异常: ' + e.message; break; }
      }
    }
    return { blocked, reason, data: cur, context: contextParts.join('\n') };
  }

  // 构建命令参数（替换占位符）
  _buildArgs(h, ctx) {
    const j = (v, n) => {
      try { return JSON.stringify(v == null ? {} : v).slice(0, n || 2000); } catch (e) { return '{}'; }
    };
    return (h.args || []).map((a) => String(a)
      .replace(/{tool}/g, ctx.tool || '')
      .replace(/{message}/g, String(ctx.message || '').slice(0, 500))
      .replace(/{sessionId}/g, ctx.sessionId || '')
      .replace(/{event}/g, ctx.event || '')
      .replace(/{args}/g, j(ctx.args))
      .replace(/{result}/g, j(ctx.result)));
  }

  // 执行外部脚本：捕获 stdout 解析决策，payload 从 stdin 传入
  _exec(h, args, payload) {
    return new Promise((resolve) => {
      let settled = false;
      const done = (v) => { if (!settled) { settled = true; resolve(v); } };

      let child;
      try {
        child = execFile(h.command, args, {
          timeout: h.timeoutMs,
          windowsHide: true,
          maxBuffer: 1024 * 1024,
          env: { ...process.env, OYUAN_HOOK_EVENT: h.event, OYUAN_HOOK_ID: h.id }
        }, (error, stdout) => {
          const text = String(stdout || '').trim();
          let decision = null;
          if (text) {
            try { decision = JSON.parse(text); } catch (e) {
              logger.debug('钩子输出不是 JSON，忽略', { hook: h.id, head: text.slice(0, 120) });
            }
          }
          if (error) {
            const mode = h.onFailure;
            logger.warn('钩子命令失败', { hook: h.id, code: error.code, onFailure: mode });
            return done({ isError: mode === 'block', failed: true, decision });
          }
          done({ isError: false, decision, raw: text });
        });
      } catch (e) {
        logger.warn('钩子无法启动', { hook: h.id, error: e.message });
        return done({ isError: h.onFailure === 'block', failed: true });
      }

      // 把完整上下文写进 stdin（脚本可读可不读）
      if (child && child.stdin) {
        try {
          child.stdin.on('error', () => { /* 脚本不读 stdin 时会 EPIPE，忽略 */ });
          child.stdin.write(JSON.stringify(payload || {}));
          child.stdin.end();
        } catch (e) { /* ignore */ }
      }
    });
  }

  status() {
    return {
      events: EVENTS,
      registered: this.hooks.map(h => ({
        id: h.id,
        event: h.event,
        command: h.command,
        hasCallback: !!h.callback,
        onFailure: h.onFailure,
        enabled: h.enabled
      }))
    };
  }
}

module.exports = new HookRuntime();
module.exports.EVENTS = EVENTS;
