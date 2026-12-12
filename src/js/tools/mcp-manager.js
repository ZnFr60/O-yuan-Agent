// mcp-manager.js - 通用 MCP 客户端管理器
// 支持把外部 MCP server（stdio / HTTP）的工具动态注册进 O-yuan 的工具注册表，
// 让 agent 像调用内置工具一样调用它们。与 mcp-client.js（GUI 专用）互不影响。
'use strict';
const { spawn } = require('child_process');
const http = require('http');
const https = require('https');
const path = require('path');
const config = require('../core/config');
const logger = require('../core/logger');

const INIT_TIMEOUT = 15000;
const CALL_TIMEOUT = 120000;
const PROTOCOL_VERSION = '2025-03-26';

// 工具名要符合 function calling 的命名约束：字母数字下划线连字符
function safeName(s) {
  return String(s || '').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 40);
}

// ---------------- stdio 传输 ----------------
class StdioTransport {
  constructor(cfg) {
    this.cfg = cfg;
    this.proc = null;
    this.buffer = '';
    this.nextId = 1;
    this.pending = new Map();
    this.closed = false;
  }

  start() {
    const isWin = process.platform === 'win32';
    const command = this.cfg.command;
    if (!command) throw new Error('stdio 传输需要 command');
    this.proc = spawn(command, this.cfg.args || [], {
      cwd: this.cfg.cwd ? path.resolve(this.cfg.cwd) : process.cwd(),
      env: { ...process.env, ...(this.cfg.env || {}) },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      // Windows 下 npx/node 这类命令需要 shell 才能解析
      shell: isWin && /^(npx|npm|node|python|python3|uvx)$/i.test(String(command))
    });

    this.proc.stdout.setEncoding('utf8');
    this.proc.stdout.on('data', (chunk) => this._onData(chunk));
    this.proc.stderr.setEncoding('utf8');
    this.proc.stderr.on('data', (chunk) => {
      logger.debug('MCP server stderr', { server: this.cfg.id, line: String(chunk).slice(0, 200) });
    });
    this.proc.on('error', (e) => this._failAll(new Error('MCP 进程启动失败: ' + e.message)));
    this.proc.on('close', (code) => {
      this.closed = true;
      this._failAll(new Error('MCP 进程已退出(code=' + code + ')'));
    });
  }

  _onData(chunk) {
    this.buffer += chunk;
    let idx;
    // MCP stdio 用换行分隔 JSON-RPC 消息
    while ((idx = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, idx).trim();
      this.buffer = this.buffer.slice(idx + 1);
      if (!line) continue;
      let msg;
      try { msg = JSON.parse(line); } catch (e) { continue; }
      this._dispatch(msg);
    }
  }

  _dispatch(msg) {
    if (msg.id != null && this.pending.has(msg.id)) {
      const { resolve, reject } = this.pending.get(msg.id);
      this.pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message || 'MCP error'));
      else resolve(msg.result);
    }
  }

  _failAll(err) {
    for (const [, p] of this.pending) p.reject(err);
    this.pending.clear();
  }

  request(method, params, timeoutMs) {
    if (this.closed) return Promise.reject(new Error('MCP 连接已关闭'));
    const id = this.nextId++;
    const payload = JSON.stringify({ jsonrpc: '2.0', id, method, params: params || {} });
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('MCP 请求超时: ' + method));
      }, timeoutMs || CALL_TIMEOUT);
      this.pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); }
      });
      try {
        this.proc.stdin.write(payload + '\n');
      } catch (e) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(e);
      }
    });
  }

  close() {
    this.closed = true;
    this._failAll(new Error('MCP 连接已主动关闭'));
    try { this.proc.kill(); } catch (e) { /* ignore */ }
  }
}

// ---------------- HTTP 传输 ----------------
class HttpTransport {
  constructor(cfg) {
    this.cfg = cfg;
    this.token = cfg.token || '';
    this.url = cfg.url;
    this.nextId = 1;
  }

  start() {
    if (!this.url) throw new Error('http 传输需要 url');
    new URL(this.url); // 提前校验
  }

  request(method, params, timeoutMs) {
    const u = new URL(this.url);
    const lib = u.protocol === 'https:' ? https : http;
    const payload = JSON.stringify({ jsonrpc: '2.0', id: this.nextId++, method, params: params || {} });
    const headers = {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(payload)
    };
    if (this.token) headers.Authorization = 'Bearer ' + this.token;
    return new Promise((resolve, reject) => {
      const req = lib.request(u, { method: 'POST', headers, timeout: timeoutMs || CALL_TIMEOUT }, (res) => {
        let data = '';
        res.setEncoding('utf8');
        res.on('data', (c) => (data += c));
        res.on('end', () => {
          try {
            const parsed = JSON.parse(data);
            if (parsed.error) reject(new Error(parsed.error.message || 'MCP error'));
            else resolve(parsed.result);
          } catch (e) { reject(new Error('MCP 响应异常: ' + data.slice(0, 160))); }
        });
      });
      req.on('timeout', () => req.destroy(new Error('MCP 请求超时')));
      req.on('error', reject);
      req.write(payload);
      req.end();
    });
  }

  close() { /* 无长连接 */ }
}

// ---------------- 管理器 ----------------
class McpManager {
  constructor() {
    this.servers = new Map(); // id -> { cfg, transport, tools, status, error }
  }

  async init() {
    const list = config.get(['mcpServers']);
    if (!Array.isArray(list) || !list.length) {
      logger.info('未配置外部 MCP server');
      return { ok: true, connected: 0 };
    }
    let connected = 0;
    for (const cfg of list) {
      if (!cfg || cfg.enabled === false) continue;
      const r = await this.connect(cfg);
      if (r.ok) connected++;
    }
    logger.info('MCP 初始化完成', { total: list.length, connected });
    return { ok: true, connected, total: list.length };
  }

  async connect(cfg) {
    const id = String(cfg.id || cfg.name || '').trim();
    if (!id) return { ok: false, error: 'MCP server 缺少 id' };
    if (this.servers.has(id)) return { ok: false, error: 'MCP server 已连接: ' + id };

    const entry = { cfg, transport: null, tools: [], status: 'connecting', error: null };
    this.servers.set(id, entry);
    try {
      const transport = cfg.transport === 'http' ? new HttpTransport(cfg) : new StdioTransport(cfg);
      transport.start();
      entry.transport = transport;

      const info = await transport.request('initialize', {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: 'oyuan-agent', version: '1.0.0' }
      }, INIT_TIMEOUT);

      // 通知已初始化（部分 server 需要）
      try { await transport.request('notifications/initialized', {}, 5000); } catch (e) { /* 可选 */ }

      const listed = await transport.request('tools/list', {}, INIT_TIMEOUT);
      const tools = (listed && listed.tools) || [];
      entry.tools = tools;
      entry.status = 'ready';
      entry.serverInfo = info && info.serverInfo;

      this._registerTools(id, tools);
      logger.info('MCP server 已连接', { id, tools: tools.length, server: entry.serverInfo && entry.serverInfo.name });
      return { ok: true, id, tools: tools.map(t => t.name), serverInfo: entry.serverInfo };
    } catch (e) {
      entry.status = 'error';
      entry.error = e.message;
      try { if (entry.transport) entry.transport.close(); } catch (_) { /* ignore */ }
      logger.warn('MCP server 连接失败', { id, error: e.message });
      return { ok: false, id, error: e.message };
    }
  }

  _registerTools(serverId, tools) {
    const { registry } = require('./tool-runner'); // 懒加载，避免循环依赖
    const entry = this.servers.get(serverId);
    const defApproval = (entry && entry.cfg && entry.cfg.defaultToolApproval) || 'prompt';
    const perTool = (entry && entry.cfg && entry.cfg.tools) || {};
    for (const t of tools) {
      const toolName = 'mcp_' + safeName(serverId) + '_' + safeName(t.name);
      const override = perTool[t.name] && perTool[t.name].approval;
      registry[toolName] = {
        desc: '[MCP:' + serverId + '] ' + (t.description || t.name || ''),
        params: {},
        rawSchema: t.inputSchema && typeof t.inputSchema === 'object'
          ? t.inputSchema
          : { type: 'object', properties: {} },
        // MCP 工具能力由外部 server 决定，按最高权限要求校验
        needsPermission: 'execAdvancedShell',
        // 工具级审批：auto 直接放行 / prompt 可记住 / approve 每次都问
        approval: override || t.approval || defApproval,
        run: async (args) => {
          const r = await this.callTool(serverId, t.name, args);
          // executeTool 会统一包一层 { ok, result }，这里返回裸结果；
          // 失败走抛异常路径，让 agent-loop 拿到结构化错误。
          if (!r.ok) throw new Error(r.error || ('MCP 工具返回错误: ' + t.name));
          if (r.result && r.result.isError) throw new Error(r.result.text || 'MCP 工具执行失败');
          return r.result;
        }
      };
    }
  }

  // 查某个工具的审批模式（供 tool-runner 使用）
  approvalFor(toolName) {
    const { registry } = require('./tool-runner');
    const t = registry[toolName];
    return t && t.approval ? t.approval : null;
  }

  async callTool(serverId, toolName, args) {
    const entry = this.servers.get(serverId);
    if (!entry) return { ok: false, error: 'MCP server 不存在: ' + serverId };
    if (entry.status !== 'ready') return { ok: false, error: 'MCP server 未就绪: ' + (entry.error || entry.status) };
    try {
      const r = await entry.transport.request('tools/call', {
        name: toolName,
        arguments: args && typeof args === 'object' ? args : {}
      });
      const isError = r && r.isError === true;
      const content = (r && r.content) || [];
      // 把 MCP 的 content 数组压成文本，便于模型阅读
      const text = content.map(c => {
        if (c && c.type === 'text') return c.text;
        if (c && c.type === 'image') return '[图像 ' + (c.mimeType || '') + ']';
        if (c && c.type === 'resource') return '[资源 ' + (c.resource && c.resource.uri || '') + ']';
        return JSON.stringify(c);
      }).join('\n');
      return { ok: !isError, result: { text, content, isError } };
    } catch (e) {
      return { ok: false, error: 'MCP 调用失败: ' + e.message };
    }
  }

  async disconnect(id) {
    const entry = this.servers.get(id);
    if (!entry) return { ok: false, error: '未连接: ' + id };
    try { if (entry.transport) entry.transport.close(); } catch (e) { /* ignore */ }
    const { registry } = require('./tool-runner');
    for (const key of Object.keys(registry)) {
      if (key.startsWith('mcp_' + safeName(id) + '_')) delete registry[key];
    }
    this.servers.delete(id);
    logger.info('MCP server 已断开', { id });
    return { ok: true };
  }

  async reload() {
    for (const id of Array.from(this.servers.keys())) await this.disconnect(id);
    return this.init();
  }

  status() {
    return Array.from(this.servers.entries()).map(([id, e]) => ({
      id,
      status: e.status,
      error: e.error,
      transport: e.cfg.transport || 'stdio',
      tools: e.tools.map(t => t.name),
      serverInfo: e.serverInfo || null
    }));
  }

  // 供状态接口使用
  summary() {
    const list = this.status();
    return {
      total: list.length,
      ready: list.filter(s => s.status === 'ready').length,
      servers: list
    };
  }
}

module.exports = new McpManager();
