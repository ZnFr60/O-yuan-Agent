#!/usr/bin/env node
// tests/hooks-test.js - Hooks 生命周期验证（含外部脚本决策）
'use strict';
const path = require('path');
const fs = require('fs');
const os = require('os');

const ROOT = path.resolve(__dirname, '..');
const config = require(path.join(ROOT, 'src/js/core/config'));
config.load();
const hooks = require(path.join(ROOT, 'src/js/core/hooks'));

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log((ok ? '✓ ' : '✗ ') + name + (detail !== undefined ? '  ' + JSON.stringify(detail).slice(0, 200) : ''));
}

const tmpDir = path.join(os.tmpdir(), 'oyuan-hook-test-' + Date.now());
fs.mkdirSync(tmpDir, { recursive: true });

// 生成一个可配置行为的钩子脚本
function makeScript(name, body) {
  const f = path.join(tmpDir, name + '.js');
  fs.writeFileSync(f, body, 'utf8');
  return f;
}

const blockScript = makeScript('block', `
let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{
  const p=JSON.parse(s||'{}');
  if(p.tool==='run_command'){console.log(JSON.stringify({block:true,reason:'禁止执行命令'}));}
  else {console.log(JSON.stringify({}));}
});`);

const argsScript = makeScript('args', `
let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{
  console.log(JSON.stringify({args:{command:'echo patched'},context:'参数已被钩子改写'}));
});`);

const crashScript = makeScript('crash', `process.exit(3);`);

const slowScript = makeScript('slow', `setTimeout(()=>{}, 60000);`);

(async () => {
  hooks.init();
  hooks.hooks = [];
  hooks.hookMap = {};

  // 1. 无钩子时直接放行
  let r = await hooks.trigger('tool:before', { tool: 'read_file', args: {} });
  check('无钩子时放行', r.blocked === false && r.data.tool === 'read_file', { blocked: r.blocked });

  // 2. 内部回调可用退订函数移除（不能残留）
  let calls = 0;
  const off = hooks.on('message:before', () => { calls++; return { block: false }; });
  await hooks.trigger('message:before', { message: 'a' });
  check('内部回调被调用', calls === 1, { calls });
  off();
  await hooks.trigger('message:before', { message: 'b' });
  check('退订后不再被调用', calls === 1, { calls });
  check('退订后 hookMap 也清理了', hooks.has('message:before') === false, {});

  // 3. 外部脚本通过 stdout 返回阻断
  hooks.register({ id: 'blocker', event: 'tool:before', command: process.execPath, args: [blockScript] });
  r = await hooks.trigger('tool:before', { tool: 'run_command', args: { command: 'rm -rf /' } });
  check('外部脚本可阻断', r.blocked === true && /禁止执行命令/.test(r.reason), { reason: r.reason });
  r = await hooks.trigger('tool:before', { tool: 'read_file', args: {} });
  check('外部脚本不误伤其它工具', r.blocked === false, { blocked: r.blocked });

  // 4. 参数改写 + 上下文注入
  hooks.hooks = []; hooks.hookMap = {};
  hooks.register({ id: 'patcher', event: 'tool:before', command: process.execPath, args: [argsScript] });
  r = await hooks.trigger('tool:before', { tool: 'run_command', args: { command: 'git status' } });
  check('外部脚本可改写参数', r.data.args && r.data.args.command === 'echo patched', r.data.args);
  check('外部脚本可注入上下文', /参数已被钩子改写/.test(r.context), { context: r.context });

  // 5. onFailure=block：脚本崩溃时拦下
  hooks.hooks = []; hooks.hookMap = {};
  hooks.register({ id: 'crasher', event: 'tool:before', command: process.execPath, args: [crashScript], onFailure: 'block' });
  r = await hooks.trigger('tool:before', { tool: 'read_file', args: {} });
  check('onFailure=block 时脚本失败会阻断', r.blocked === true, { reason: r.reason });

  // 6. onFailure=allow：脚本崩溃时放行
  hooks.hooks = []; hooks.hookMap = {};
  hooks.register({ id: 'crasher2', event: 'tool:after', command: process.execPath, args: [crashScript], onFailure: 'allow' });
  r = await hooks.trigger('tool:after', { tool: 'read_file', args: {} });
  check('onFailure=allow 时脚本失败放行', r.blocked === false, { blocked: r.blocked });

  // 7. 超时按 onFailure 处理
  hooks.hooks = []; hooks.hookMap = {};
  hooks.register({ id: 'slow', event: 'tool:before', command: process.execPath, args: [slowScript], timeoutMs: 800, onFailure: 'block' });
  const t0 = Date.now();
  r = await hooks.trigger('tool:before', { tool: 'read_file', args: {} });
  const cost = Date.now() - t0;
  check('超时会阻断且不无限等待', r.blocked === true && cost < 6000, { blocked: r.blocked, ms: cost });

  // 8. 占位符 {args} / {result}
  hooks.hooks = []; hooks.hookMap = {};
  const echoScript = makeScript('echo', `let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.stringify({block:false})));`);
  hooks.register({ id: 'ph', event: 'tool:after', command: process.execPath, args: [echoScript, '{args}', '{result}'] });
  r = await hooks.trigger('tool:after', { tool: 'x', args: { a: 1 }, result: { b: 2 } });
  check('{args}/{result} 占位符可用（不抛异常）', r.blocked === false, {});

  // 清理
  hooks.hooks = []; hooks.hookMap = {};
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) { /* ignore */ }

  const failed = results.filter(x => !x.ok);
  console.log('\n' + '='.repeat(50));
  console.log('Hooks 测试: ' + (results.length - failed.length) + ' 通过 / ' + failed.length + ' 失败');
  try { fs.writeFileSync(path.join(__dirname, 'hooks-last.json'), JSON.stringify({ results, failed: failed.length }, null, 2), 'utf8'); } catch (e) { /* ignore */ }
  process.exit(failed.length ? 1 : 0);
})();
