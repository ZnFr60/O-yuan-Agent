#!/usr/bin/env node
// tests/skills-test.js - 技能渐进加载验证
'use strict';
const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '..');
const config = require(path.join(ROOT, 'src/js/core/config'));
config.load();
const skills = require(path.join(ROOT, 'src/js/core/skills'));
skills.init();

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log((ok ? '✓ ' : '✗ ') + name + (detail !== undefined ? '  ' + JSON.stringify(detail).slice(0, 180) : ''));
}

(async () => {
  // 1. 内置技能索引存在
  const idx = skills.index();
  check('索引非空且含内置技能', idx.includes('code-review') && idx.includes('debug'), { head: idx.slice(0, 80) });

  // 2. 索引受预算约束
  const tiny = skills.index(40);
  check('索引受预算约束', tiny.length <= 40, { len: tiny.length, text: tiny });
  const big = skills.index(5000);
  check('预算充足时导出全部技能', (big.match(/^- /gm) || []).length === skills.list().length, { count: (big.match(/^- /gm) || []).length });

  // 3. 未加载时全文为空
  skills.clear();
  check('未加载时没有全文', skills.loadedContent() === '', {});

  // 4. 加载后才有全文
  const r = skills.load('code-review');
  check('load 成功', r.ok === true && r.content.length > 50, { len: r.content && r.content.length });
  const lc = skills.loadedContent();
  check('加载后全文出现', lc.includes('代码审查'), { head: lc.slice(0, 40) });

  // 5. 全文也受预算约束
  const capped = skills.loadedContent(30);
  check('全文受预算约束', capped.length <= 60, { len: capped.length });

  // 6. 索引不因加载而膨胀
  const idx2 = skills.index();
  check('加载后索引长度不变', idx2.length === idx.length, { before: idx.length, after: idx2.length });

  // 7. 路径穿越仍被拦
  const bad = skills.load('../../config/roles/x');
  check('非法技能名被拒', bad.ok === false, bad);

  // 8. 不存在的技能
  const none = skills.load('no-such-skill-xyz');
  check('不存在的技能返回错误', none.ok === false, none);

  skills.clear();

  const failed = results.filter(x => !x.ok);
  console.log('\n' + '='.repeat(50));
  console.log('技能测试: ' + (results.length - failed.length) + ' 通过 / ' + failed.length + ' 失败');
  try { fs.writeFileSync(path.join(__dirname, 'skills-last.json'), JSON.stringify({ results, failed: failed.length }, null, 2), 'utf8'); } catch (e) { /* ignore */ }
  process.exit(failed.length ? 1 : 0);
})();
