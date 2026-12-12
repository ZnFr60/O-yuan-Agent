// rules.js - 权限规则引擎
// 语义对齐 Claude Code：规则语法 `Tool` 或 `Tool(specifier)`，求值顺序固定 deny → ask → allow，
// 首个命中的规则决定结果；裸工具名被 deny 时，该工具会从模型上下文中被摘除。
// 未命中任何规则时回落到传统三级权限（permissions.effective）。
'use strict';
const config = require('./config');

// 规则里的工具名别名（兼容 Claude Code / Codex 的习惯写法）
const ALIASES = {
  bash: ['run_command', 'shell_exec', 'shell_cd', 'shell_close'],
  read: ['read_file', 'list_dir', 'glob', 'search_files'],
  write: ['write_file'],
  edit: ['edit_file'],
  webfetch: ['web_fetch'],
  websearch: ['web_search'],
  glob: ['glob'],
  grep: ['search_files'],
  ls: ['list_dir'],
  task: ['subagent'],
  image: ['generate_image']
};

function normalize(s) {
  return String(s || '').trim().toLowerCase();
}

// 工具名是否匹配规则里的工具名（含别名）
function toolMatches(ruleTool, actualTool) {
  const r = normalize(ruleTool);
  const a = normalize(actualTool);
  if (r === a) return true;
  const list = ALIASES[r];
  return Array.isArray(list) && list.map(normalize).includes(a);
}

// 通配符匹配：* 匹配任意串，? 匹配单字符
function wildcard(pattern, text) {
  const p = String(pattern == null ? '' : pattern);
  const t = String(text == null ? '' : text);
  // 先把正则元字符转义，再把通配符换成对应正则
  const rx = p
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '\u0000')
    .replace(/\?/g, '.')
    .replace(/\u0000/g, '.*');
  try { return new RegExp('^' + rx + '$', 'i').test(t); } catch (e) { return false; }
}

// 解析规则字符串：`Bash(git *)` -> { tool: 'Bash', spec: 'git *' }
function parseRule(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  const m = s.match(/^([A-Za-z_][\w-]*)(?:\((.*)\))?$/);
  if (!m) return null;
  return { raw: s, tool: m[1], spec: m[2] != null ? m[2].trim() : null };
}

// 取出用于匹配的参数候选值
function candidateValues(args) {
  const out = [];
  if (!args || typeof args !== 'object') {
    if (args != null) out.push(String(args));
    return out;
  }
  for (const k of ['command', 'path', 'pattern', 'query', 'url', 'prompt', 'name', 'id']) {
    if (args[k] != null) out.push(String(args[k]));
  }
  try { out.push(JSON.stringify(args)); } catch (e) { /* ignore */ }
  return out;
}

function ruleMatches(rule, toolName, args) {
  if (!rule) return false;
  if (!toolMatches(rule.tool, toolName)) return false;
  if (!rule.spec) return true; // 裸工具名：匹配该工具的所有调用
  const values = candidateValues(args);
  return values.some(v => wildcard(rule.spec, v));
}

class RuleEngine {
  constructor() {
    this.cache = null;
  }

  // 规则配置变化后调用，强制重新解析
  invalidate() { this.cache = null; }

  _compiled() {
    if (this.cache) return this.cache;
    const cfg = config.get(['permissions', 'rules']) || {};
    const build = (list) => (Array.isArray(list) ? list : []).map(parseRule).filter(Boolean);
    this.cache = {
      deny: build(cfg.deny),
      ask: build(cfg.ask),
      allow: build(cfg.allow)
    };
    return this.cache;
  }

  // 求值：deny → ask → allow，未命中返回 default
  evaluate(toolName, args) {
    const r = this._compiled();
    for (const rule of r.deny) {
      if (ruleMatches(rule, toolName, args)) return { decision: 'deny', rule: rule.raw };
    }
    for (const rule of r.ask) {
      if (ruleMatches(rule, toolName, args)) return { decision: 'ask', rule: rule.raw };
    }
    for (const rule of r.allow) {
      if (ruleMatches(rule, toolName, args)) return { decision: 'allow', rule: rule.raw };
    }
    return { decision: 'default', rule: null };
  }

  // 该工具是否被「裸规则」整体禁止（决定要不要从模型上下文里摘掉）
  isToolBlocked(toolName) {
    const r = this._compiled();
    return r.deny.some(rule => rule.spec == null && toolMatches(rule.tool, toolName));
  }

  // 从工具 schema 列表里摘除被整体禁止的工具
  filterSchemas(schemas) {
    if (!Array.isArray(schemas)) return schemas;
    return schemas.filter(s => {
      const name = s && s.function && s.function.name;
      return name ? !this.isToolBlocked(name) : true;
    });
  }

  // 给状态接口用的可读摘要
  summary() {
    const r = this._compiled();
    return {
      deny: r.deny.map(x => x.raw),
      ask: r.ask.map(x => x.raw),
      allow: r.allow.map(x => x.raw)
    };
  }
}

module.exports = new RuleEngine();
module.exports.parseRule = parseRule;
module.exports.wildcard = wildcard;
module.exports.toolMatches = toolMatches;
