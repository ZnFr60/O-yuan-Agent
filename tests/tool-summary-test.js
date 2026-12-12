#!/usr/bin/env node
// tests/tool-summary-test.js - 工具状态行摘要验证
'use strict';
const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '..');
const ts = require(path.join(ROOT, 'src/js/core/tool-summary'));

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log((ok ? '✓ ' : '✗ ') + name + (detail !== undefined ? '  ' + JSON.stringify(detail).slice(0, 160) : ''));
}

// 调用阶段摘要
let s = ts.summarizeCall('read_file', { path: '/a/b/app.js', offset: 120, limit: 200 });
check('read_file 带行号区间', s.includes('app.js') && s.includes('120-320'), { s });

s = ts.summarizeCall('write_file', { path: 'x.txt', content: 'a'.repeat(2048) });
check('write_file 显示字节数', s.includes('x.txt') && s.includes('2.0 KB'), { s });

s = ts.summarizeCall('edit_file', { path: 'a.js', old_string: 'a\nb', new_string: 'a\nb\nc\nd' });
check('edit_file 显示改动行数', s.includes('a.js') && s.includes('+2'), { s });

s = ts.summarizeCall('list_dir', { path: 'D:\\备份' });
check('list_dir 显示路径', s === 'D:\\备份', { s });

s = ts.summarizeCall('glob', { pattern: '*.md', path: 'docs' });
check('glob 显示模式与范围', s.includes('*.md') && s.includes('docs'), { s });

s = ts.summarizeCall('run_command', { command: 'git status --short' });
check('run_command 显示命令', s.includes('git status'), { s });

// 结果阶段摘要
check('list_dir 结果显示条数', ts.summarizeResult('list_dir', {}, { ok: true, result: { count: 13 } }).includes('13'), {});
check('write_file 结果显示字节', ts.summarizeResult('write_file', {}, { ok: true, result: { bytesWritten: 18 } }).includes('18'), {});
check('run_command 结果显示退出码', ts.summarizeResult('run_command', {}, { ok: true, result: { exitCode: 0, stdout: 'a\nb' } }).includes('exit 0'), {});
check('失败时结果摘要为空', ts.summarizeResult('list_dir', {}, { ok: false, error: 'x' }) === '', {});

// 组合行
const line = ts.composeLine('read_file', { path: 'app.js', offset: 120, limit: 200 }, { result: { ok: true, result: { size: 4096 } }, elapsedMs: 320 });
check('composeLine 组合出完整一行', line.includes('read_file') && line.includes('120-320') && line.includes('320 ms'), { line });

// 耗时格式化
check('耗时毫秒', ts.formatDuration(320) === '320 ms', {});
check('耗时秒', ts.formatDuration(2345) === '2.3 s', {});
check('耗时分钟', ts.formatDuration(125000).includes('分'), { v: ts.formatDuration(125000) });

// 异常输入不崩
check('未知工具不抛异常', typeof ts.summarizeCall('__nope__', {}) === 'string', {});
check('空参数不抛异常', typeof ts.summarizeCall('read_file', null) === 'string', {});

const failed = results.filter(x => !x.ok);
console.log('\n' + '='.repeat(50));
console.log('状态行测试: ' + (results.length - failed.length) + ' 通过 / ' + failed.length + ' 失败');
try { fs.writeFileSync(path.join(__dirname, 'tool-summary-last.json'), JSON.stringify({ results, failed: failed.length }, null, 2), 'utf8'); } catch (e) { /* ignore */ }
process.exit(failed.length ? 1 : 0);
