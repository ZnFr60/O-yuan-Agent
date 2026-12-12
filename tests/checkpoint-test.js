#!/usr/bin/env node
// tests/checkpoint-test.js - 检查点 / 回滚验证
'use strict';
const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '..');
const config = require(path.join(ROOT, 'src/js/core/config'));
config.load();
const checkpoint = require(path.join(ROOT, 'src/js/core/checkpoint'));
checkpoint.init();

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log((ok ? '✓ ' : '✗ ') + name + (detail !== undefined ? '  ' + JSON.stringify(detail) : ''));
}

(async () => {
  const tmpDir = path.join(ROOT, 'tests', '.tmp-ck');
  fs.mkdirSync(tmpDir, { recursive: true });
  const f1 = path.join(tmpDir, 'existing.txt');
  const f2 = path.join(tmpDir, 'created.txt');
  fs.writeFileSync(f1, '原始内容 A', 'utf8');
  try { fs.unlinkSync(f2); } catch (e) { /* 确保不存在 */ }

  const sid = 'test-' + Date.now();

  // 1. 一轮：快照已有文件 + 快照不存在的文件
  const ckId = checkpoint.begin(sid, { message: '测试一轮' });
  check('begin 返回检查点 id', typeof ckId === 'string' && ckId.startsWith('ck-'), { ckId });

  checkpoint.snapshot(f1);
  checkpoint.snapshot(f2);

  // 模拟 agent 改盘
  fs.writeFileSync(f1, '被 agent 改坏了', 'utf8');
  fs.writeFileSync(f2, 'agent 新建的文件', 'utf8');

  checkpoint.end();

  // 2. 列表能看到这个检查点
  const list = checkpoint.list(sid);
  check('list 能列出检查点', list.length === 1 && list[0].id === ckId, { count: list.length });

  // 3. 回滚：已有文件还原、新建文件删除
  const r = checkpoint.restore(sid, ckId);
  const f1Now = fs.readFileSync(f1, 'utf8');
  const f2Exists = fs.existsSync(f2);
  check('回滚成功', r.ok === true, { ok: r.ok, files: r.results && r.results.length });
  check('已有文件已还原', f1Now === '原始内容 A', { content: f1Now });
  check('agent 新建的文件已删除', f2Exists === false, { exists: f2Exists });

  // 4. 不存在的检查点返回错误
  const bad = checkpoint.restore(sid, 'ck-not-exist');
  check('不存在的检查点返回错误', bad.ok === false, bad);

  // 5. 同一轮重复快照同一文件只记一次
  const ck2 = checkpoint.begin(sid, { message: '重复快照' });
  checkpoint.snapshot(f1);
  checkpoint.snapshot(f1);
  checkpoint.end();
  const m = checkpoint.list(sid).find(c => c.id === ck2);
  check('同一轮内同一文件只快照一次', m && m.files.length === 1, { files: m && m.files.length });

  // 清理
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  try {
    fs.rmSync(path.join(config.root(), 'logs', 'checkpoints', sid), { recursive: true, force: true });
  } catch (e) { /* ignore */ }

  const failed = results.filter(r => !r.ok);
  console.log('\n' + '='.repeat(50));
  console.log('检查点测试: ' + (results.length - failed.length) + ' 通过 / ' + failed.length + ' 失败');
  try { fs.writeFileSync(path.join(__dirname, 'checkpoint-last.json'), JSON.stringify({ results, failed: failed.length }, null, 2), 'utf8'); } catch (e) { /* ignore */ }
  process.exit(failed.length ? 1 : 0);
})();
