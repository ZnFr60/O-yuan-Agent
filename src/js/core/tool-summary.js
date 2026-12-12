// tool-summary.js - 工具调用的一行量化摘要
// 参考 Devin 的状态行写法：动词 + 对象 + 数字（行号区间 / 改动行数 / 字节数 / 耗时）。
// 目的：不展开卡片也能判断「这一步对不对、大不大」。
'use strict';
const path = require('path');

function base(p) {
  if (!p) return '';
  try { return path.basename(String(p)); } catch (e) { return String(p); }
}

function bytes(n) {
  const v = Number(n) || 0;
  if (v < 1024) return v + ' B';
  if (v < 1024 * 1024) return (v / 1024).toFixed(1) + ' KB';
  return (v / 1024 / 1024).toFixed(1) + ' MB';
}

function lineCount(text) {
  if (text == null) return 0;
  const s = String(text);
  if (!s) return 0;
  return s.split('\n').length;
}

// 调用阶段的摘要（还不知道结果）
function summarizeCall(name, args) {
  const a = args || {};
  switch (name) {
    case 'read_file': {
      const off = Number(a.offset) || 0;
      const lim = Number(a.limit) || 200;
      return String(a.path || '') + (off > 0 ? ' 第 ' + off + '-' + (off + lim) + ' 行' : '');
    }
    case 'write_file':
      return String(a.path || '') + ' (' + bytes(Buffer.byteLength(String(a.content || ''), 'utf8')) + ')';
    case 'edit_file': {
      const oldLines = lineCount(a.old_string);
      const newLines = lineCount(a.new_string);
      const d = newLines - oldLines;
      return String(a.path || '') + ' ' + (d >= 0 ? '+' + d : String(d)) + ' 行';
    }
    case 'list_dir':
      return String(a.path || '.');
    case 'glob':
      return String(a.pattern || '') + (a.path ? ' in ' + a.path : '');
    case 'search_files':
      return String(a.pattern || '') + (a.path ? ' in ' + a.path : '');
    case 'run_command':
    case 'shell_exec':
      return String(a.command || '').slice(0, 70);
    case 'web_fetch':
      return String(a.url || '').slice(0, 80);
    case 'web_search':
      return String(a.query || '').slice(0, 60);
    case 'generate_image':
      return String(a.prompt || '').slice(0, 60);
    default:
      try { return base(a.path || a.name || a.id || '') || JSON.stringify(a).slice(0, 60); }
      catch (e) { return ''; }
  }
}

// 结果阶段的补充（成功时最有信息量的那一个数）
function summarizeResult(name, args, result) {
  const a = args || {};
  const r = (result && result.result != null) ? result.result : result;
  if (!result || result.ok === false) return '';
  switch (name) {
    case 'read_file': {
      if (typeof r === 'string') return lineCount(r) + ' 行';
      const size = r && r.size;
      return size != null ? bytes(size) : (r && r.content ? lineCount(r.content) + ' 行' : '');
    }
    case 'write_file':
      return r && r.bytesWritten != null ? bytes(r.bytesWritten) : bytes(Buffer.byteLength(String(a.content || ''), 'utf8'));
    case 'list_dir':
      return r && r.count != null ? r.count + ' 项' : '';
    case 'glob':
      return Array.isArray(r) ? r.length + ' 个匹配' : (r && r.count != null ? r.count + ' 个匹配' : '');
    case 'search_files':
      return Array.isArray(r) ? r.length + ' 处' : (r && r.count != null ? r.count + ' 处' : '');
    case 'run_command':
    case 'shell_exec': {
      const code = r && r.exitCode;
      const out = r && typeof r.stdout === 'string' ? lineCount(r.stdout) : 0;
      return (code != null ? 'exit ' + code : '') + (out ? ' · ' + out + ' 行输出' : '');
    }
    case 'web_fetch':
      return r && r.contentLength != null ? bytes(r.contentLength) : '';
    case 'generate_image':
      return r && r.url ? '已生成' : '';
    default:
      return '';
  }
}

// 组合：`read_file app.js 第 120-320 行 · 0.3s`
function composeLine(name, args, opts = {}) {
  const parts = [name, summarizeCall(name, args)];
  const result = summarizeResult(name, args, opts.result);
  if (result) parts.push(result);
  if (opts.elapsedMs != null) parts.push(formatDuration(opts.elapsedMs));
  return parts.filter(Boolean).join(' · ');
}

function formatDuration(ms) {
  const v = Number(ms) || 0;
  if (v < 1000) return v + ' ms';
  if (v < 60000) return (v / 1000).toFixed(1) + ' s';
  return Math.floor(v / 60000) + ' 分 ' + Math.round((v % 60000) / 1000) + ' 秒';
}

module.exports = { summarizeCall, summarizeResult, composeLine, formatDuration, bytes, lineCount };
