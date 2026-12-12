#!/usr/bin/env node
// tests/fixtures/mock-mcp-server.js
// 一个最小的 stdio MCP server，用于验证 O-yuan 的 MCP 客户端接入。
// 协议：换行分隔的 JSON-RPC 2.0。
'use strict';

let buffer = '';

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + '\n');
}

function handle(msg) {
  const { id, method, params } = msg;
  // 通知类消息没有 id，不需要回复
  if (id == null) return;

  if (method === 'initialize') {
    send({
      jsonrpc: '2.0', id,
      result: {
        protocolVersion: '2025-03-26',
        capabilities: { tools: {} },
        serverInfo: { name: 'mock-mcp', version: '0.0.1' }
      }
    });
    return;
  }

  if (method === 'tools/list') {
    send({
      jsonrpc: '2.0', id,
      result: {
        tools: [
          {
            name: 'echo',
            description: '回显输入文本',
            inputSchema: {
              type: 'object',
              properties: {
                text: { type: 'string', description: '要回显的文本' },
                times: { type: 'integer', description: '重复次数', default: 1 }
              },
              required: ['text']
            }
          },
          {
            name: 'add',
            description: '两个整数相加',
            inputSchema: {
              type: 'object',
              properties: { a: { type: 'number' }, b: { type: 'number' } },
              required: ['a', 'b']
            }
          }
        ]
      }
    });
    return;
  }

  if (method === 'tools/call') {
    const name = params && params.name;
    const args = (params && params.arguments) || {};
    if (name === 'echo') {
      const times = Math.max(1, Math.min(10, Number(args.times) || 1));
      send({
        jsonrpc: '2.0', id,
        result: { content: [{ type: 'text', text: Array(times).fill(String(args.text || '')).join(' ') }] }
      });
      return;
    }
    if (name === 'add') {
      const sum = Number(args.a || 0) + Number(args.b || 0);
      send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: String(sum) }] } });
      return;
    }
    send({ jsonrpc: '2.0', id, result: { isError: true, content: [{ type: 'text', text: '未知工具: ' + name }] } });
    return;
  }

  send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found: ' + method } });
}

process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let idx;
  while ((idx = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, idx).trim();
    buffer = buffer.slice(idx + 1);
    if (!line) continue;
    try { handle(JSON.parse(line)); } catch (e) { /* 忽略非法行 */ }
  }
});
