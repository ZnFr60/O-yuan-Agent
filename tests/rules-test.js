#!/usr/bin/env node
// tests/rules-test.js - 权限规则引擎验证
'use strict';
const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '..');
const config = require(path.join(ROOT, 'src/js/core/config'));
config.load();
const rules = require(path.join(ROOT, 'src/js/core/rules'));
const toolRunner = require(path.join(ROOT, 'src/js/tools/tool-runner'));

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log((ok ? '✓ ' : '✗ ') + name + (detail !== undefined ? '  ' + JSON.stringify(detail) : ''));
}

function setRules(r) {
  config.set(['permissions', 'rules'], r);
  rules.invalidate();
}

(async () => {
  // 1. 规则解析
  const p1 = rules.parseRule('Bash(git *)');
  check('解析带参数的规则', p1 && p1.tool === 'Bash' && p1.spec === 'git *', p1);
  const p2 = rules.parseRule('read_file');
  check('解析裸工具名规则', p2 && p2.tool === 'read_file' && p2.spec === null, p2);
  check('非法规则返回 null', rules.parseRule('!!!') === null, {});

  // 2. 通配符
  check('* 匹配任意串', rules.wildcard('git *', 'git push origin main') === true);
  check('通配符不误匹配前缀不同的串', rules.wildcard('git *', 'npm install') === false);
  check('? 匹配单字符', rules.wildcard('a?c', 'abc') === true);

  // 3. 工具名别名
  check('Bash 别名匹配 run_command', rules.toolMatches('Bash', 'run_command') === true);
  check('Read 别名匹配 read_file', rules.toolMatches('Read', 'read_file') === true);
  check('大小写不敏感', rules.toolMatches('bash', 'run_command') === true);
  check('不相关工具不匹配', rules.toolMatches('Bash', 'write_file') === false);

  // 4. 求值顺序：deny 优先于 allow
  setRules({ deny: ['run_command(rm -rf *)'], ask: [], allow: ['run_command(*)'] });
  let v = rules.evaluate('run_command', { command: 'rm -rf /tmp/x' });
  check('deny 优先于 allow', v.decision === 'deny' && v.rule.includes('rm -rf'), v);
  v = rules.evaluate('run_command', { command: 'git status' });
  check('未命中 deny 时落到 allow', v.decision === 'allow', v);

  // 5. ask 介于 deny 与 allow 之间
  setRules({ deny: [], ask: ['run_command(git push *)'], allow: ['run_command(*)'] });
  v = rules.evaluate('run_command', { command: 'git push origin main' });
  check('ask 优先于 allow', v.decision === 'ask' && v.rule.includes('git push'), v);

  // 6. 未命中任何规则
  setRules({ deny: [], ask: [], allow: [] });
  v = rules.evaluate('read_file', { path: 'a.txt' });
  check('无规则时回落 default', v.decision === 'default', v);

  // 7. 裸 deny 会把工具从 schema 里摘掉
  setRules({ deny: ['run_command'], ask: [], allow: [] });
  const schemas = toolRunner.toolSchemas();
  const names = schemas.map(s => s.function.name);
  check('裸 deny 后 schema 中不再出现该工具', names.includes('run_command') === false, { count: names.length });
  check('其它工具仍在', names.includes('read_file') === true, {});

  // 8. 带参数的 deny 不摘除工具（只拦截特定调用）
  setRules({ deny: ['run_command(rm -rf *)'], ask: [], allow: [] });
  const names2 = toolRunner.toolSchemas().map(s => s.function.name);
  check('带参数的 deny 不摘除工具', names2.includes('run_command') === true, {});

  const r = await toolRunner.executeTool('run_command', { command: 'rm -rf /tmp/zzz' });
  check('违规调用被拒并给出规则', r.ok === false && /权限规则/.test(r.error) && r.ruleDenied === true, r);

  // 清理：恢复空规则
  setRules({ deny: [], ask: [], allow: [] });

  const failed = results.filter(x => !x.ok);
  console.log('\n' + '='.repeat(50));
  console.log('规则引擎测试: ' + (results.length - failed.length) + ' 通过 / ' + failed.length + ' 失败');
  try { fs.writeFileSync(path.join(__dirname, 'rules-last.json'), JSON.stringify({ results, failed: failed.length }, null, 2), 'utf8'); } catch (e) { /* ignore */ }
  process.exit(failed.length ? 1 : 0);
})();
