#!/usr/bin/env node
// tests/approval-test.js - 工具审批验证
'use strict';
const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '..');
const approval = require(path.join(ROOT, 'src/js/core/approval'));

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log((ok ? '✓ ' : '✗ ') + name + (detail !== undefined ? '  ' + JSON.stringify(detail).slice(0, 180) : ''));
}

(async () => {
  approval.clearRemembered();
  approval.cancelAll();

  // 1. auto 模式直接放行
  let r = await approval.request({ tool: 'x', args: {}, mode: 'auto' });
  check('auto 模式直接放行', r.allowed === true, r);

  // 2. 没有 emitter 时不能静默放行
  approval.clearEmitter();
  r = await approval.request({ tool: 'mcp_a_b', args: {}, mode: 'prompt' });
  check('无审批通道时拒绝（不静默放行）', r.allowed === false && /没有可用的审批通道/.test(r.reason), r);

  // 3. 有 emitter：挂起 → 允许
  const events = [];
  approval.setEmitter((ev, data) => events.push({ ev, data }));
  const p1 = approval.request({ tool: 'mcp_a_b', args: { q: 1 }, mode: 'prompt' });
  check('审批事件已推送给前端', events.length === 1 && events[0].ev === 'approval/request', { count: events.length, tool: events[0] && events[0].data.tool });
  const id1 = events[0].data.id;
  check('挂起中', approval.snapshot().pending === 1, { pending: approval.snapshot().pending });
  approval.decide(id1, true);
  r = await p1;
  check('允许决策生效', r.allowed === true, r);

  // 4. 拒绝带说明
  const p2 = approval.request({ tool: 'mcp_a_c', args: {}, mode: 'prompt' });
  const id2 = events[events.length - 1].data.id;
  approval.decide(id2, false, '应该用 write_file');
  r = await p2;
  check('拒绝决策生效并带回说明', r.allowed === false && r.note === '应该用 write_file', r);

  // 5. remember 生效：下次同工具不再问
  approval.clearRemembered();
  const p3 = approval.request({ tool: 'mcp_a_d', args: {}, mode: 'prompt' });
  const id3 = events[events.length - 1].data.id;
  approval.decide(id3, true, '', true);
  await p3;
  const before = events.length;
  r = await approval.request({ tool: 'mcp_a_d', args: {}, mode: 'prompt' });
  check('记住后不再询问', r.allowed === true && r.remembered === true && events.length === before, { allowed: r.allowed, newEvents: events.length - before });

  // 6. approve 模式不受 remember 影响
  const p4 = approval.request({ tool: 'mcp_a_d', args: {}, mode: 'approve' });
  check('approve 模式仍会询问', events.length === before + 1, { events: events.length - before });
  approval.decide(events[events.length - 1].data.id, false);
  r = await p4;
  check('approve 可被拒绝', r.allowed === false, r);

  // 7. 不存在的审批 id
  const bad = approval.decide('ap-not-exist', true);
  check('无效 id 返回错误', bad.ok === false, bad);

  // 8. cancelAll 清理挂起项
  approval.clearRemembered();
  const p5 = approval.request({ tool: 'mcp_a_e', args: {}, mode: 'prompt' });
  approval.cancelAll('会话中断');
  r = await p5;
  check('cancelAll 结束挂起的请求', r.allowed === false && /会话中断/.test(r.reason), r);
  check('取消后队列清空', approval.snapshot().pending === 0, approval.snapshot());

  approval.clearEmitter();
  const failed = results.filter(x => !x.ok);
  console.log('\n' + '='.repeat(50));
  console.log('审批测试: ' + (results.length - failed.length) + ' 通过 / ' + failed.length + ' 失败');
  try { fs.writeFileSync(path.join(__dirname, 'approval-last.json'), JSON.stringify({ results, failed: failed.length }, null, 2), 'utf8'); } catch (e) { /* ignore */ }
  process.exit(failed.length ? 1 : 0);
})();
