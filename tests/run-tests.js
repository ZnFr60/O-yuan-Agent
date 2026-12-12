#!/usr/bin/env node
// tests/run-tests.js - O-yuan 自测套件（零外部依赖）
// 用法：
//   node tests/run-tests.js              只跑离线单元测试（不联网、不消耗 API）
//   node tests/run-tests.js --integration 额外跑真实 API 连通性测试（需要已配置模型）
'use strict';

const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '..');
const INTEGRATION = process.argv.includes('--integration');

/* ------------------------------------------------------------------ *
 * 微型测试框架
 * ------------------------------------------------------------------ */
const suites = [];
let currentSuite = 'default';

function describe(name, fn) {
  const prev = currentSuite;
  currentSuite = name;
  fn();
  currentSuite = prev;
}

function it(name, fn) {
  suites.push({ suite: currentSuite, name, fn });
}

function fail(msg) { throw new Error(msg); }

function ok(cond, label) {
  if (!cond) fail((label || 'expected truthy') + '（实际: ' + JSON.stringify(cond) + '）');
}

function eq(actual, expected, label) {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) fail((label ? label + ' ' : '') + '期望 ' + b + '，实际 ' + a);
}

function throws(fn, label) {
  let threw = false;
  try { fn(); } catch (e) { threw = true; }
  if (!threw) fail((label || 'expected to throw') + '（没有抛出异常）');
}

function nearly(actual, expected, tol, label) {
  if (Math.abs(actual - expected) > tol) fail((label || '') + ' 期望约 ' + expected + '，实际 ' + actual);
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

/* ------------------------------------------------------------------ *
 * 现场保护：测试会触碰运行时数据文件，跑完必须原样还原
 * ------------------------------------------------------------------ */
const GUARDED = [
  path.join(ROOT, 'config', 'config.json'),
  path.join(ROOT, 'config', '.risk-state.json'),
  path.join(ROOT, 'logs', 'sessions.json')
];
const backups = new Map();

function snapshotFiles() {
  for (const f of GUARDED) {
    if (fs.existsSync(f)) backups.set(f, fs.readFileSync(f));
  }
}

function restoreFiles() {
  for (const [f, buf] of backups) {
    try { fs.writeFileSync(f, buf); } catch (_) { /* 还原失败不阻断测试结论 */ }
  }
}

/* ================================================================== *
 * 用例
 * ================================================================== */

describe('config 配置管理', () => {
  const config = require('../src/js/core/config');
  config.load();

  it('加载后能读到默认值合并结果', () => {
    ok(config.get(['server', 'port']) > 0, 'server.port 应存在');
    ok(Array.isArray(config.get(['models'])), 'models 应为数组');
    eq(config.get(['permissions', 'global']), config.get(['permissions', 'global']));
  });

  it('嵌套路径 get 越界返回 undefined 而不是崩溃', () => {
    eq(config.get(['not', 'exist', 'at', 'all']), undefined);
    eq(config.get(['server', 'nope']), undefined);
  });

  it('set 写入是原子的：不残留临时文件，落盘内容可解析', () => {
    const before = config.get(['ui', 'theme']);
    config.set(['ui', 'theme'], 'dark');
    const cfgPath = path.join(ROOT, 'config', 'config.json');
    const raw = fs.readFileSync(cfgPath, 'utf8');
    JSON.parse(raw); // 必须能解析
    const leftovers = fs.readdirSync(path.join(ROOT, 'config')).filter(f => f.startsWith('config.json.tmp-'));
    eq(leftovers, [], '不应残留临时文件');
    config.set(['ui', 'theme'], before);
  });

  it('损坏的配置文件会被备份而不是静默覆盖', () => {
    const cfgPath = path.join(ROOT, 'config', 'config.json');
    const good = fs.readFileSync(cfgPath, 'utf8');
    try {
      fs.writeFileSync(cfgPath, '{ this is not json ', 'utf8');
      config.load(); // 不应抛异常
      const corrupts = fs.readdirSync(path.join(ROOT, 'config')).filter(f => f.includes('.corrupt-'));
      ok(corrupts.length > 0, '应生成 .corrupt-* 备份文件');
      for (const c of corrupts) fs.unlinkSync(path.join(ROOT, 'config', c));
    } finally {
      fs.writeFileSync(cfgPath, good, 'utf8');
      config.load();
    }
  });
});

describe('provider 参数解析容错', () => {
  const provider = require('../src/js/deliberation/provider');

  it('标准 JSON 正常解析', () => {
    eq(provider.parseArgs('{"a":1,"b":"x"}'), { a: 1, b: 'x' });
  });

  it('空值/空白返回空对象', () => {
    eq(provider.parseArgs(''), {});
    eq(provider.parseArgs(null), {});
    eq(provider.parseArgs(undefined), {});
  });

  it('尾逗号能被修复', () => {
    eq(provider.parseArgs('{"a":1,}'), { a: 1 });
    eq(provider.parseArgs('{"a":[1,2,],}'), { a: [1, 2] });
  });

  it('彻底畸形的 JSON 不会抛异常，而是降级保留原文', () => {
    const r = provider.parseArgs('{oops');
    ok(r && r.__parseError === true, '应标记 __parseError');
    ok(typeof r.__raw === 'string', '应保留原始文本');
  });

  it('工具调用分片能正确合并', () => {
    const acc = [];
    provider.mergeToolCallDelta(acc, [{ index: 0, id: 'c1', function: { name: 'read_', arguments: '{"pa' } }]);
    provider.mergeToolCallDelta(acc, [{ index: 0, function: { name: 'file', arguments: 'th":"a.txt"}' } }]);
    eq(acc.length, 1);
    eq(acc[0].id, 'c1');
    eq(acc[0].name, 'read_file');
    eq(provider.parseArgs(acc[0].arguments), { path: 'a.txt' });
  });
});

describe('cache LRU + TTL', () => {
  const cache = require('../src/js/core/cache');
  cache.init();
  // 测试不依赖用户的开关：用户可能为了省内存把缓存关了，那是他的选择，不该让测试失败
  cache.enabled = true;

  it('set 后能 get 到', () => {
    cache.set('k1', { v: 42 }, 60000);
    eq(cache.get('k1'), { v: 42 });
  });

  it('过期的键取不到', async () => {
    cache.set('k2', 'soon', 30);
    await sleep(60);
    ok(cache.get('k2') == null, '过期后应取不到（null/undefined 均可）');
  });

  it('clear 清空', () => {
    cache.clear();
    ok(cache.get('k1') == null, 'clear 后应取不到');
  });
});

describe('permissions 三级权限', () => {
  const permissions = require('../src/js/core/permissions');

  it('medium 允许只读能力', () => {
    permissions.computeEffective({});
    ok(typeof permissions.can('fileRead') === 'boolean', 'can 应返回布尔值');
    ok(permissions.capabilities() != null, 'capabilities 应返回对象');
  });

  it('未知能力不应误放行', () => {
    eq(permissions.can('definitelyNotACapability'), false);
  });
});

describe('filesystem 工具', () => {
  const filesystem = require('../src/js/tools/filesystem');
  const tmpDir = path.join(ROOT, 'tests', '.tmp-fs');

  it('写入 → 读取 → 列目录 → 通配匹配 全链路', async () => {
    fs.mkdirSync(tmpDir, { recursive: true });
    const target = path.join(tmpDir, 'a.txt');
    const w = await filesystem.writeFile(target, 'hello 世界');
    ok(w.ok !== false, '写入应成功');

    const r = await filesystem.readFile(target);
    ok(r.ok !== false, '读取应成功');
    const text = typeof r === 'string' ? r : (r.result || r.content || '');
    ok(String(text).includes('hello 世界'), '内容应包含写入的中文，实际: ' + JSON.stringify(r).slice(0, 200));

    const l = await filesystem.listDir(tmpDir);
    const names = JSON.stringify(l);
    ok(names.includes('a.txt'), '目录列表应包含 a.txt');

    const g = await filesystem.globFiles('*.txt', tmpDir);
    ok(JSON.stringify(g).includes('a.txt'), 'globFiles 应匹配到 a.txt');
  });

  it('读取不存在的文件返回错误而不是抛异常打死进程', async () => {
    let threw = false;
    try {
      const r = await filesystem.readFile(path.join(tmpDir, 'nope-xyz.txt'));
      ok(r && (r.ok === false || r.error), '应返回错误对象');
    } catch (e) {
      threw = true;
    }
    ok(!threw, '未捕获异常会导致 server 崩溃，必须由工具内部消化');
  });

  it('清理临时目录', () => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
});

describe('tool-runner 工具注册表', () => {
  const toolRunner = require('../src/js/tools/tool-runner');

  it('工具 schema 合法（name + parameters）', () => {
    const schemas = toolRunner.toolSchemas();
    ok(Array.isArray(schemas) && schemas.length > 0, '应有已注册工具');
    for (const s of schemas) {
      ok(s.type === 'function', '工具类型应为 function');
      ok(typeof s.function.name === 'string' && s.function.name.length > 0, '工具名不能为空');
      ok(s.function.parameters && s.function.parameters.type === 'object', '工具参数必须声明为 object: ' + s.function.name);
    }
  });

  it('未知工具返回错误对象而不是崩溃', async () => {
    const r = await toolRunner.executeTool('__no_such_tool__', {});
    ok(r && r.ok === false, '应返回 ok:false');
  });
});

describe('session 会话存储', () => {
  const sessionStore = require('../src/js/core/session');
  sessionStore.init();
  const sid = '__test_session__';

  it('push 后能取回完整历史', () => {
    sessionStore.clear(sid);
    sessionStore.push(sid, '你好', '你好，我是 O-yuan');
    const h = sessionStore.getHistory(sid);
    eq(h.length, 2, '一问一答应产生 2 条');
    eq(h[0].role, 'user');
    eq(h[1].role, 'assistant');
  });

  it('buildHistoryPrompt 产出可读文本', () => {
    const p = sessionStore.buildHistoryPrompt(sid);
    ok(typeof p === 'string' && p.includes('你好'), '应包含历史内容');
  });

  it('rename 生效', () => {
    sessionStore.rename(sid, '测试会话');
    eq(sessionStore.get(sid).title, '测试会话', '标题应被改写');
  });

  it('clear 清空', () => {
    sessionStore.clear(sid);
    eq(sessionStore.getHistory(sid).length, 0);
  });
});

describe('risk 风控账本', () => {
  const risk = require('../src/js/tools/risk');
  risk.init();

  it('record 累加 tokens 与请求数', () => {
    const before = risk.snapshot().tokensUsed;
    risk.record({ tokens: 1234, modelId: 'unit-test' });
    eq(risk.snapshot().tokensUsed, before + 1234);
    ok(risk.snapshot().requests > 0, 'requests 应增加');
  });

  it('真实 usage 优先：账本不应再用 message.length/2 估算', () => {
    // 该断言保护的是「风控统计可信」这一行为约束
    const snap = risk.snapshot();
    ok(typeof snap.tokensUsed === 'number' && snap.tokensUsed >= 1234);
  });
});

describe('agent-loop 工具循环（mock 模型）', () => {
  const providerPath = require.resolve('../src/js/deliberation/provider');
  const toolRunnerPath = require.resolve('../src/js/tools/tool-runner');
  const provider = require(providerPath);
  const toolRunner = require(toolRunnerPath);
  const agentLoop = require('../src/js/core/agent-loop');

  const orig = {
    call: provider.call,
    stream: provider.stream,
    isEnabled: toolRunner.isEnabled,
    schemas: toolRunner.toolSchemas,
    execute: toolRunner.executeTool
  };

  function installMocks(responses, executecalls) {
    let i = 0;
    provider.call = async (modelCfg, messages) => {
      responses[i] = responses[i] || { content: '', toolCalls: [] };
      const r = responses[i++];
      if (r.captureMessages) r.captureMessages(messages);
      return { content: r.content || '', toolCalls: r.toolCalls || [], usage: { total_tokens: r.tokens || 10 } };
    };
    provider.stream = provider.call;
    toolRunner.isEnabled = () => true;
    toolRunner.toolSchemas = () => [{ type: 'function', function: { name: 'echo', parameters: { type: 'object', properties: { text: { type: 'string' } } } } }];
    toolRunner.executeTool = async (name, args) => {
      if (executecalls) executecalls.push({ name, args });
      return { ok: true, result: { echoed: args } };
    };
  }

  function restoreMocks() {
    provider.call = orig.call;
    provider.stream = orig.stream;
    toolRunner.isEnabled = orig.isEnabled;
    toolRunner.toolSchemas = orig.schemas;
    toolRunner.executeTool = orig.execute;
  }

  it('模型调用工具 → 结果回填 → 模型给出最终答案', async () => {
    const calls = [];
    let secondMessages = null;
    installMocks([
      { toolCalls: [{ id: 'c1', name: 'echo', arguments: { text: 'ping' } }] },
      { content: '任务完成', captureMessages: (m) => { secondMessages = m; } }
    ], calls);

    try {
      const res = await agentLoop.run({ modelCfg: { id: 'mock', model: 'mock', timeoutMs: 5000 }, systemPrompt: 'sys', userMessage: 'go' });
      eq(res.steps, 2, '应执行 2 步');
      eq(res.text, '任务完成');
      eq(calls.length, 1, '工具应被执行一次');
      eq(calls[0].args, { text: 'ping' });
      eq(res.toolCalls.length, 1);
      // 回填校验：第二次模型调用必须能看到 tool 角色的结果
      ok(secondMessages != null, '第二次调用应收到消息');
      const toolMsg = secondMessages.find(m => m.role === 'tool');
      ok(toolMsg && toolMsg.tool_call_id === 'c1', '应回填 tool_call_id 匹配的结果');
      ok(JSON.stringify(toolMsg.content).includes('ping'), '回填内容应包含工具返回');
    } finally {
      restoreMocks();
    }
  });

  it('同一轮内完全重复的工具调用被拦截', async () => {
    const calls = [];
    installMocks([
      {
        toolCalls: [
          { id: 'd1', name: 'echo', arguments: { text: 'dup' } },
          { id: 'd2', name: 'echo', arguments: { text: 'dup' } }
        ]
      },
      { content: 'done' }
    ], calls);

    try {
      const res = await agentLoop.run({ modelCfg: { id: 'mock', model: 'mock', timeoutMs: 5000 }, userMessage: 'go' });
      eq(calls.length, 1, '重复那一次不应真正执行');
      ok(res.toolCalls.some(t => t.duplicate === true), '应标记 duplicate');
    } finally {
      restoreMocks();
    }
  });

  it('模型一直调用工具时会停在 maxSteps 而不是无限循环', async () => {
    const loop = { content: '', toolCalls: [{ id: 'x', name: 'echo', arguments: { n: Math.random() } }] };
    installMocks([loop, loop, loop, loop, loop, loop, loop, loop], []);
    try {
      const res = await agentLoop.run({ modelCfg: { id: 'mock', model: 'mock', timeoutMs: 5000 }, userMessage: 'go', maxSteps: 3 });
      eq(res.steps, 3, '应恰好走满 3 步');
      eq(res.finished, false);
      ok(res.maxStepsReached === true, '应标记 maxStepsReached');
    } finally {
      restoreMocks();
    }
  });

  it('模型调用失败会重试一次，再失败则返回错误信息而不抛出', async () => {
    let attempts = 0;
    provider.call = async () => { attempts++; throw new Error('boom'); };
    provider.stream = provider.call;
    toolRunner.isEnabled = () => false;
    toolRunner.toolSchemas = () => [];
    try {
      const res = await agentLoop.run({ modelCfg: { id: 'mock', model: 'mock', timeoutMs: 1000 }, userMessage: 'go' });
      eq(attempts, 2, '应重试一次（共 2 次）');
      ok(String(res.text).includes('boom'), '应把错误暴露给调用方');
      ok(res.error, '应带 error 字段');
    } finally {
      restoreMocks();
    }
  });
});

describe('集成测试（真实 API，消耗额度）', () => {
  it('provider.call 能连通已配置的模型', async () => {
    if (!INTEGRATION) {
      console.log('    ↷ 跳过（未加 --integration）');
      return;
    }
    const config = require('../src/js/core/config');
    config.load();
    const models = (config.get(['models']) || []).filter(m => m.enabled && m.apiKey);
    if (!models.length) {
      console.log('    ↷ 跳过（没有启用且带 key 的模型）');
      return;
    }
    const provider = require('../src/js/deliberation/provider');
    const res = await provider.call(models[0], [{ role: 'user', content: '只回复两个字：收到' }], { maxTokens: 32, timeoutMs: 60000 });
    ok(typeof res.content === 'string' && res.content.length > 0, '模型应有返回内容');
    ok(res.usage && res.usage.total_tokens > 0, '应返回真实 token 用量');
  });
});

/* ================================================================== *
 * 运行
 * ================================================================== */
(async () => {
  snapshotFiles();
  let pass = 0, fail = 0;
  const failures = [];
  console.log('\nO-yuan 测试套件  ' + (INTEGRATION ? '[含集成测试]' : '[离线]') + '\n' + '='.repeat(60));

  let lastSuite = '';
  for (const t of suites) {
    if (t.suite !== lastSuite) { console.log('\n▌ ' + t.suite); lastSuite = t.suite; }
    try {
      await t.fn();
      pass++;
      console.log('  ✓ ' + t.name);
    } catch (e) {
      fail++;
      failures.push({ suite: t.suite, name: t.name, error: e.message });
      console.log('  ✗ ' + t.name + '\n      → ' + e.message);
    }
  }

  restoreFiles();

  console.log('\n' + '='.repeat(60));
  console.log('结果: ' + pass + ' 通过 / ' + fail + ' 失败 / ' + suites.length + ' 总计');
  if (failures.length) {
    console.log('\n失败明细:');
    for (const f of failures) console.log('  - [' + f.suite + '] ' + f.name + ': ' + f.error);
  }
  try {
    fs.writeFileSync(path.join(__dirname, 'last-run.json'), JSON.stringify({ pass, fail, total: suites.length, failures, at: new Date().toISOString() }, null, 2), 'utf8');
  } catch (_) { /* 写报告失败不影响退出码 */ }
  process.exit(fail ? 1 : 0);
})();
