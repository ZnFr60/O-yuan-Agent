#!/usr/bin/env node
// tests/compactor-test.js - 上下文压缩验证（mock 模型，不联网）
'use strict';
const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '..');
const config = require(path.join(ROOT, 'src/js/core/config'));
config.load();

const sessionStore = require(path.join(ROOT, 'src/js/core/session'));
sessionStore.init();
const provider = require(path.join(ROOT, 'src/js/deliberation/provider'));
const compactor = require(path.join(ROOT, 'src/js/core/compactor'));

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log((ok ? '✓ ' : '✗ ') + name + (detail !== undefined ? '  ' + JSON.stringify(detail).slice(0, 220) : ''));
}

const origCall = provider.call;
const MODEL = { id: 'mock', model: 'mock-model', timeoutMs: 5000, maxTokens: 1000, contextWindow: 2000 };

function seed(sid, n) {
  sessionStore.clear(sid);
  for (let i = 0; i < n; i++) {
    sessionStore.push(sid, '用户第 ' + i + ' 句话，' + 'x'.repeat(200), '助手第 ' + i + ' 个回复，' + 'y'.repeat(300));
  }
}

(async () => {
  const sid = 'compact-test-' + Date.now();

  // 1. 短历史不压缩
  seed(sid, 3);
  let r = await compactor.compact(sid, MODEL);
  check('历史太短时拒绝压缩', r.ok === false, r);

  // 2. 长历史触发自动压缩判定
  seed(sid, 20);
  const st = compactor.status(sid, MODEL);
  check('status 能估算占用', st.messages === 40 && st.ratio > 0, { messages: st.messages, ratio: st.ratio });
  check('shouldCompact 在接近窗口时返回 true', compactor.shouldCompact(sid, MODEL) === true, { ratio: st.ratio });

  // 3. 模型返回合法 JSON 时按结构化摘要压缩
  provider.call = async () => ({
    content: JSON.stringify({
      text: '用户在做上下文压缩功能的验证，已经确认了会话存储与摘要注入。',
      files: ['/tmp/a.js', '/tmp/b.md'],
      openTasks: ['补充压缩后的重建清单'],
      constraints: ['不要丢用户约束']
    })
  });
  r = await compactor.compact(sid, MODEL);
  const afterCount = sessionStore.getHistory(sid).length;
  check('压缩成功', r.ok === true, { ok: r.ok, dropped: r.dropped });
  check('保留最近的消息', afterCount === 12, { count: afterCount });
  check('摘要已写入会话', !!(sessionStore.get(sid).summary && sessionStore.get(sid).summary.text), sessionStore.get(sid).summary);

  // 4. buildHistoryPrompt 注入摘要与关键状态
  const prompt = sessionStore.buildHistoryPrompt(sid);
  check('历史提示包含摘要', prompt.includes('会话摘要') && prompt.includes('上下文压缩'), { head: prompt.slice(0, 80) });
  check('历史提示包含涉及文件', prompt.includes('涉及文件'), {});
  check('历史提示包含未完成事项', prompt.includes('未完成'), {});

  // 5. 模型失败时回退启发式摘要（不抛异常、不丢历史）
  const sid2 = 'compact-fallback-' + Date.now();
  seed(sid2, 20);
  provider.call = async () => { throw new Error('模型不可达'); };
  r = await compactor.compact(sid2, MODEL);
  check('模型失败时仍能压缩（启发式兜底）', r.ok === true && r.summary.text.includes('启发式摘要'), { textHead: r.summary.text.slice(0, 40) });
  check('兜底后仍保留最近消息', sessionStore.getHistory(sid2).length === 12, { count: sessionStore.getHistory(sid2).length });

  // 清理
  provider.call = origCall;
  sessionStore.clear(sid);
  sessionStore.clear(sid2);

  const failed = results.filter(x => !x.ok);
  console.log('\n' + '='.repeat(50));
  console.log('压缩测试: ' + (results.length - failed.length) + ' 通过 / ' + failed.length + ' 失败');
  try { fs.writeFileSync(path.join(__dirname, 'compactor-last.json'), JSON.stringify({ results, failed: failed.length }, null, 2), 'utf8'); } catch (e) { /* ignore */ }
  process.exit(failed.length ? 1 : 0);
})();
