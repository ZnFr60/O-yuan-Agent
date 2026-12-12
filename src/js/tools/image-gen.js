// image-gen.js - 图像生成工具
// 调用 AGNES 图像生成接口（实测免费可用，1024x1024 约 11.5 秒出一张）：
//   POST {baseUrl}/images/generations
//   body: { model, prompt, n: 1, size }
//   返回: { data: [{ url, b64_json, revised_prompt }] }
// 配置：优先 config.imageGen，未配置时复用 models 里第一个带 apiKey 的模型（baseUrl + apiKey）。
'use strict';
const fs = require('fs');
const path = require('path');
const https = require('https');
const http = require('http');
const { URL } = require('url');
const config = require('../core/config');
const permissions = require('../core/permissions');
const logger = require('../core/logger');

const DEFAULT_MODEL = 'agnes-image-2.0-flash';
const DEFAULT_SIZE = '1024x1024';
const DEFAULT_TIMEOUT = 120000;                                   // 出图约 11.5s，留足余量
const MAX_RESPONSE = 64 * 1024 * 1024;                            // 返回里可能带几 MB 的 b64，不能按网页大小截断
const MAX_PROMPT_LEN = 4000;

// 解析生效配置：config.imageGen > models 第一个带 key 的模型 > 环境变量兜底
function resolveConfig() {
  const c = config.get(['imageGen']) || {};
  const models = config.get(['models']) || [];
  const base = models.find((m) => m && m.enabled !== false && m.apiKey) || models[0] || {};
  const baseUrl = String(c.baseUrl || base.baseUrl || 'https://apihub.agnes-ai.com/v1').replace(/\/+$/, '');
  const apiKey = c.apiKey || base.apiKey || process.env.AGNES_API_KEY || '';
  return {
    baseUrl,
    apiKey,
    model: c.model || DEFAULT_MODEL,
    size: c.size || DEFAULT_SIZE,
    timeoutMs: c.timeoutMs || DEFAULT_TIMEOUT,
    saveDir: c.saveDir ? config.resolveDir(c.saveDir) : config.resolveDir(path.join('logs', 'images'))
  };
}

// 尺寸只接受 WxH 形式，避免把奇怪的值透传给接口
function normalizeSize(size) {
  const s = String(size || '').trim().toLowerCase().replace(/\s+/g, '');
  return /^\d{2,4}x\d{2,4}$/.test(s) ? s : DEFAULT_SIZE;
}

// 发一个 JSON POST（自己实现而不复用 web-fetch：w-f 的响应体按 100KB 截断，会把 b64 图片截坏）
function postJson(urlStr, payload, { apiKey, timeoutMs }) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(urlStr); } catch (e) { return reject(new Error('无效的图像接口地址: ' + urlStr)); }
    const lib = u.protocol === 'https:' ? https : http;
    const body = JSON.stringify(payload);
    const headers = {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(body),
      'Accept': 'application/json',
      'User-Agent': 'O-yuan-Agent/3.1'
    };
    if (apiKey) headers['Authorization'] = 'Bearer ' + apiKey;
    const req = lib.request(u, { method: 'POST', headers, timeout: timeoutMs }, (res) => {
      let data = '';
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        resolve({ statusCode: res.statusCode, body: data });
      };
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        if (data.length + chunk.length > MAX_RESPONSE) {
          // 超过上限：截断连接，但把已收到的内容交回去，避免 Promise 永不 settle
          data = (data + chunk).slice(0, MAX_RESPONSE);
          try { req.destroy(); } catch (_) { /* ignore */ }
          done();
          return;
        }
        data += chunk;
      });
      res.on('end', done);
      res.on('close', done);
      res.on('error', (e) => { if (!settled) { settled = true; reject(e); } });
    });
    req.on('timeout', () => req.destroy(new Error('图像生成超时(' + Math.round(timeoutMs / 1000) + 's)')));
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

// 生成图片：返回 { ok, url, revised_prompt, model, size, elapsedMs, savedPath? }
async function generate(prompt, opts = {}) {
  permissions.require('fileRead');
  const text = String(prompt == null ? '' : prompt).trim();
  if (!text) return { ok: false, error: 'prompt 不能为空' };
  if (text.length > MAX_PROMPT_LEN) return { ok: false, error: 'prompt 过长（上限 ' + MAX_PROMPT_LEN + ' 字符）' };
  const c = resolveConfig();
  if (!c.apiKey) {
    return { ok: false, error: '未配置图像生成 API Key（config.imageGen.apiKey 或 models[0].apiKey）' };
  }
  const size = normalizeSize(opts.size || c.size);
  const url = c.baseUrl + '/images/generations';
  const started = Date.now();
  logger.info('图像生成开始', { model: c.model, size, promptLen: text.length });
  try {
    const res = await postJson(url, { model: c.model, prompt: text, n: 1, size }, { apiKey: c.apiKey, timeoutMs: c.timeoutMs });
    let json = null;
    try { json = JSON.parse(res.body); } catch (e) {
      return { ok: false, statusCode: res.statusCode, error: '图像接口返回非 JSON（HTTP ' + res.statusCode + '）: ' + String(res.body).slice(0, 300) };
    }
    if (res.statusCode < 200 || res.statusCode >= 300) {
      const errObj = json && json.error;
      const detail = (errObj && (errObj.message || errObj)) || (json && json.message) || '';
      return { ok: false, statusCode: res.statusCode, error: '图像接口错误 HTTP ' + res.statusCode + (detail ? ': ' + String(detail).slice(0, 300) : '') };
    }
    const item = Array.isArray(json.data) && json.data.length ? json.data[0] : null;
    if (!item) return { ok: false, statusCode: res.statusCode, error: '图像接口未返回 data' };
    const out = {
      ok: true,
      url: item.url || '',
      revised_prompt: item.revised_prompt || text,
      model: c.model,
      size,
      elapsedMs: Date.now() - started
    };
    // 接口偶尔只回 b64_json：落盘，绝不把几 MB base64 塞进模型上下文
    if (!out.url && item.b64_json) {
      try {
        if (!fs.existsSync(c.saveDir)) fs.mkdirSync(c.saveDir, { recursive: true });
        const file = path.join(c.saveDir, 'gen-' + Date.now() + '.png');
        fs.writeFileSync(file, Buffer.from(String(item.b64_json), 'base64'));
        out.savedPath = file;
        out.note = '接口只返回了 b64_json，已保存到本地文件；url 为空';
      } catch (e) {
        out.note = 'b64_json 保存失败: ' + e.message;
      }
    }
    logger.info('图像生成完成', { model: c.model, elapsedMs: out.elapsedMs, hasUrl: !!out.url });
    return out;
  } catch (e) {
    logger.warn('图像生成失败', { error: e.message });
    return { ok: false, error: e.message };
  }
}

module.exports = { generate, resolveConfig, normalizeSize };
