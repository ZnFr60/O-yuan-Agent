#!/usr/bin/env node
// tests/mcp-test.js - 验证 MCP 客户端接入（stdio 传输，使用本地 mock server）
// 用法：node tests/mcp-test.js
'use strict';
const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '..');
const config = require(path.join(ROOT, 'src/js/core/config'));
config.load();

const mcpManager = require(path.join(ROOT, 'src/js/tools/mcp-manager'));
const toolRunner = require(path.join(ROOT, 'src/js/tools/tool-runner'));

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log((ok ? '✓ ' : '✗ ') + name + (detail !== undefined ? '  ' + JSON.stringify(detail) : ''));
}

(async () => {
  const mock = path.join(__dirname, 'fixtures', 'mock-mcp-server.js');

  // 1. 连接 stdio MCP server
  const conn = await mcpManager.connect({
    id: 'mock',
    transport: 'stdio',
    command: process.execPath,
    args: [mock],
    // 测试环境没有前端可弹审批，显式设为 auto；prompt/approve 的行为由 approval-test 覆盖
    defaultToolApproval: 'auto'
  });
  check('连接 stdio MCP server', conn.ok === true && Array.isArray(conn.tools) && conn.tools.length === 2, {
    ok: conn.ok, tools: conn.tools, error: conn.error
  });

  // 2. 工具注册进 registry
  const hasEcho = !!toolRunner.registry['mcp_mock_echo'];
  const hasAdd = !!toolRunner.registry['mcp_mock_add'];
  check('工具已注册到注册表', hasEcho && hasAdd, { mcp_mock_echo: hasEcho, mcp_mock_add: hasAdd });

  // 3. toolSchemas 透传原始 JSON Schema
  const schemas = toolRunner.toolSchemas();
  const echoSchema = schemas.find(s => s.function.name === 'mcp_mock_echo');
  const params = echoSchema && echoSchema.function.parameters;
  check('MCP 工具 schema 透传（含嵌套/默认值）',
    !!params && params.type === 'object' &&
    params.properties && params.properties.text && params.properties.text.type === 'string' &&
    params.properties.times && params.properties.times.default === 1 &&
    Array.isArray(params.required) && params.required.includes('text'),
    params);

  // 4. executeTool 调用 MCP 工具
  const r1 = await toolRunner.executeTool('mcp_mock_echo', { text: 'hello', times: 3 });
  check('调用 echo 工具成功', r1.ok === true && r1.result && r1.result.text === 'hello hello hello', r1.result && { text: r1.result.text });

  const r2 = await toolRunner.executeTool('mcp_mock_add', { a: 19, b: 23 });
  check('调用 add 工具成功', r2.ok === true && r2.result && r2.result.text === '42', r2.result && { text: r2.result.text });

  // 5. 未知工具的错误路径
  const r3 = await toolRunner.executeTool('mcp_mock_nope', {});
  check('未知 MCP 工具返回结构化错误', r3.ok === false && !!r3.error, { error: r3.error });

  // 6. 状态查询
  const st = mcpManager.summary();
  check('状态摘要正确', st.total === 1 && st.ready === 1, st);

  // 7. 断开后工具被清理
  const dis = await mcpManager.disconnect('mock');
  const cleaned = !toolRunner.registry['mcp_mock_echo'];
  check('断开后工具被移除', dis.ok === true && cleaned, { ok: dis.ok, cleaned });

  const failed = results.filter(r => !r.ok);
  console.log('\n' + '='.repeat(50));
  console.log('MCP 测试: ' + (results.length - failed.length) + ' 通过 / ' + failed.length + ' 失败');
  try {
    fs.writeFileSync(path.join(__dirname, 'mcp-last.json'), JSON.stringify({ results, failed: failed.length }, null, 2), 'utf8');
  } catch (e) { /* ignore */ }
  process.exit(failed.length ? 1 : 0);
})();
