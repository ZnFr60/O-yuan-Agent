#!/usr/bin/env node
// tests/roles-test.js - 角色文件更新不丢自定义小节
'use strict';
const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '..');
const config = require(path.join(ROOT, 'src/js/core/config'));
config.load();
const roles = require(path.join(ROOT, 'src/js/core/roles'));
roles.init();

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log((ok ? '✓ ' : '✗ ') + name + (detail !== undefined ? '  ' + JSON.stringify(detail).slice(0, 200) : ''));
}

(async () => {
  const rid = '__test_role__';
  const file = path.join(roles.dir, rid + '.md');
  const bak = file + '.bak';

  // 清理旧残留
  try { fs.unlinkSync(file); } catch (e) {}
  try { fs.unlinkSync(bak); } catch (e) {}

  // 1. 写一个含自定义小节的角色文件
  const original = [
    '# 测试角色',
    '',
    '## 形象',
    '一位夜间开发伙伴',
    '',
    '## 口头禅',
    '先看接口。',
    '',
    '## 备忘录',
    '- 不要在周五发布',
    ''
  ].join('\n');
  fs.writeFileSync(file, original, 'utf8');
  roles.reload();

  const role = roles.roles.find(r => r.id === rid);
  check('角色可被解析', !!role, { id: role && role.id, name: role && role.name });

  // 2. 更新已知字段
  roles.updateRole(rid, { tone: '简洁、先结论' });
  const after = fs.readFileSync(file, 'utf8');

  check('已知字段已更新', after.includes('## 语气') && after.includes('简洁、先结论'), {});
  check('自定义小节「口头禅」保留', after.includes('## 口头禅') && after.includes('先看接口。'), {});
  check('自定义小节「备忘录」保留', after.includes('## 备忘录') && after.includes('不要在周五发布'), {});
  check('原有已知小节未被清空', after.includes('## 形象') && after.includes('夜间开发伙伴'), {});
  check('已生成备份文件', fs.existsSync(bak), { bak });
  check('备份内容是更新前的原文', fs.existsSync(bak) && fs.readFileSync(bak, 'utf8') === original, {});

  // 3. 没有自定义小节时也能正常更新
  const rid2 = '__test_role2__';
  const file2 = path.join(roles.dir, rid2 + '.md');
  try { fs.unlinkSync(file2); } catch (e) {}
  fs.writeFileSync(file2, '# 简单角色\n\n## 形象\n简洁\n', 'utf8');
  roles.reload();
  roles.updateRole(rid2, { background: '测试背景' });
  const after2 = fs.readFileSync(file2, 'utf8');
  check('无自定义小节时正常更新', after2.includes('## 背景设定') && after2.includes('测试背景'), {});

  // 清理
  for (const f of [file, bak, file2, file2 + '.bak']) {
    try { fs.unlinkSync(f); } catch (e) {}
  }
  roles.reload();

  const failed = results.filter(x => !x.ok);
  console.log('\n' + '='.repeat(50));
  console.log('角色测试: ' + (results.length - failed.length) + ' 通过 / ' + failed.length + ' 失败');
  try { fs.writeFileSync(path.join(__dirname, 'roles-last.json'), JSON.stringify({ results, failed: failed.length }, null, 2), 'utf8'); } catch (e) {}
  process.exit(failed.length ? 1 : 0);
})();
