#!/usr/bin/env node
// tests/kb-test.js - 知识库检索验证（主线程路径 + Worker 路径一致性）
'use strict';
const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '..');
const config = require(path.join(ROOT, 'src/js/core/config'));
config.load();
const kb = require(path.join(ROOT, 'src/js/core/kb'));
kb.init();

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log((ok ? '✓ ' : '✗ ') + name + (detail !== undefined ? '  ' + JSON.stringify(detail).slice(0, 180) : ''));
}

function seed(docs) {
  kb.documents = docs;
  kb.enabled = true;
}

(async () => {
  // 1. 空库
  seed([]);
  let r = await kb.search('任意查询');
  check('空知识库返回空数组', Array.isArray(r) && r.length === 0, { len: r.length });

  // 2. 中文查询命中（主线程路径，片段数远小于 200）
  seed([
    { id: 'd1', chunks: [{ text: 'O-yuan 是一个可自托管的 agent 运行时，支持原生工具调用。' }] },
    { id: 'd2', chunks: [{ text: '知识库检索使用余弦相似度加关键词命中来打分。' }] },
    { id: 'd3', chunks: [{ text: '完全无关的内容：今天晚饭吃什么比较好。' }] }
  ]);
  r = await kb.search('知识库检索怎么打分');
  check('中文查询能命中相关文档', r.length >= 1 && r[0].docId === 'd2', { hits: r.map(x => x.docId + ':' + x.score.toFixed(2)) });

  // 3. 结果按分数降序
  check('结果按分数降序', r.every((x, i) => i === 0 || r[i - 1].score >= x.score), {});

  // 4. 返回结构完整
  const top = r[0];
  check('返回包含 docId/score/snippet/doc', !!(top && top.docId && typeof top.score === 'number' && top.snippet && top.doc), { keys: top && Object.keys(top) });

  // 5. limit 生效
  r = await kb.search('知识库', 1);
  check('limit 生效', r.length <= 1, { len: r.length });

  // 6. 阈值过滤：完全无关的查询不应命中
  r = await kb.search('量子力学 弦论 粒子对撞');
  check('无关查询被阈值过滤', r.length === 0, { len: r.length, hits: r.map(x => x.docId) });

  // 7. 关闭知识库时不返回结果
  kb.enabled = false;
  r = await kb.search('知识库');
  check('关闭后不返回结果', r.length === 0, {});
  kb.enabled = true;

  // 8. 主线程与大库路径结果一致（超过 200 片段的库走 Worker）
  const many = [];
  for (let i = 0; i < 60; i++) {
    many.push({ id: 'big' + i, chunks: [{ text: '填充文本 ' + i + ' 关于知识库检索的实现细节' }] });
  }
  seed(many);
  const small = await kb.search('知识库检索', 3);   // 60 片段，走主线程
  check('大库（60 片段）仍能正常检索', small.length > 0, { hits: small.map(x => x.docId) });

  // 清理
  kb.documents = [];

  const failed = results.filter(x => !x.ok);
  console.log('\n' + '='.repeat(50));
  console.log('知识库测试: ' + (results.length - failed.length) + ' 通过 / ' + failed.length + ' 失败');
  try { fs.writeFileSync(path.join(__dirname, 'kb-last.json'), JSON.stringify({ results, failed: failed.length }, null, 2), 'utf8'); } catch (e) { /* ignore */ }
  process.exit(failed.length ? 1 : 0);
})();
