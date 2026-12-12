#!/usr/bin/env node
// tests/webhook-test.js - Webhook 失败重试与结果回填
'use strict';
const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '..');
const config = require(path.join(ROOT, 'src/js/core/config'));
config.load();

// 劫持 chat-service，用它控制成功/失败
const chatPath = require.resolve(path.join(ROOT, 'src/js/services/chat-service.js'));
const chatService = require(chatPath);
const hook = require(path.join(ROOT, 'src/js/core/webhook.js'));

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log((ok ? '✓ ' : '✗ ') + name + (detail !== undefined ? '  ' + JSON.stringify(detail).slice(0, 200) : ''));
}

function waitFor(fn, timeoutMs = 8000) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const tick = () => {
      let v = null;
      try { v = fn(); } catch (e) { v = null; }
      if (v) return resolve(v);
      if (Date.now() - t0 > timeoutMs) return resolve(null);
      setTimeout(tick, 80);
    };
    tick();
  });
}

(async () => {
  hook.init();
  hook.configure ? hook.configure() : null;

  // 1. 失败一次后成功：验证重试
  let calls = 0;
  chatService.handleMessage = async () => {
    calls++;
    if (calls === 1) throw new Error('模拟瞬时故障');
    return { final: { text: '重试后成功' } };
  };
  hook.deliveries = [];
  const r1 = await hook.handle({ message: '测试投递1', source: 'test', deliveryId: 'wh-t1' });
  check('handle 立即返回 processing', r1.ok === true && r1.processing === true, r1);

  const rec1 = await waitFor(() => hook.deliveries.find(x => x.deliveryId === 'wh-t1' && !x.pending));
  check('失败一次后重试成功', rec1 && rec1.ok === true && rec1.attempts === 2, { ok: rec1 && rec1.ok, attempts: rec1 && rec1.attempts });
  check('成功时记录结果摘要', rec1 && typeof rec1.result === 'string' && rec1.result.includes('重试后成功'), { result: rec1 && rec1.result });

  // 2. 一直失败：验证重试次数上限与最终错误
  let calls2 = 0;
  chatService.handleMessage = async () => { calls2++; throw new Error('持续失败 ' + calls2); };
  hook.deliveries = [];
  await hook.handle({ message: '测试投递2', source: 'test', deliveryId: 'wh-t2' });
  const rec2 = await waitFor(() => hook.deliveries.find(x => x.deliveryId === 'wh-t2' && !x.pending), 12000);
  check('持续失败时用满 3 次尝试', rec2 && rec2.attempts === 3, { attempts: rec2 && rec2.attempts, calls: calls2 });
  check('最终记录 ok=false 与错误信息', rec2 && rec2.ok === false && /持续失败/.test(rec2.error || ''), { ok: rec2 && rec2.ok, error: rec2 && rec2.error });

  // 3. 状态接口能看到投递记录
  const st = hook.status();
  check('status 返回投递记录', Array.isArray(st.deliveries) && st.deliveries.length === 1, { n: st.deliveries.length });

  // 4. 鉴权失败不进入处理
  if (hook.secret) {
    const bad = await hook.handle({ message: 'x', deliveryId: 'wh-t3' }, { headers: { 'x-webhook-secret': 'wrong' } });
    check('密钥错误时拒绝投递', bad.ok === false, bad);
  } else {
    console.log('  ↷ 未配置 webhook 密钥，跳过鉴权用例');
  }

  const failed = results.filter(x => !x.ok);
  console.log('\n' + '='.repeat(50));
  console.log('Webhook 测试: ' + (results.length - failed.length) + ' 通过 / ' + failed.length + ' 失败');
  try { fs.writeFileSync(path.join(__dirname, 'webhook-last.json'), JSON.stringify({ results, failed: failed.length }, null, 2), 'utf8'); } catch (e) {}
  process.exit(failed.length ? 1 : 0);
})();
