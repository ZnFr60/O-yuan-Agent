// web-fetch.js - 网页获取工具
// 获取网页内容，支持 HTML 转纯文本、JSON API 调用。
// 参考 DSH web + web-fetch-http 设计。
'use strict';
const https = require('https');
const http = require('http');
const { URL } = require('url');
const permissions = require('../core/permissions');
const logger = require('../core/logger');

const DEFAULT_TIMEOUT = 15000;
const MAX_CONTENT = 100000; // 最大内容长度

// 简单的 HTML 转纯文本（去除标签，保留结构）
function htmlToText(html) {
  if (!html) return '';
  let text = html;
  // 移除 script 和 style 内容
  text = text.replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '');
  text = text.replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '');
  // 块级元素换行
  text = text.replace(/<(br|p|div|h[1-6]|li|tr|article|section|header|footer|nav|main|aside)[^>]*>/gi, '\n');
  text = text.replace(/<\/(p|div|h[1-6]|li|tr|article|section|header|footer|nav|main|aside)>/gi, '\n');
  // 移除所有标签
  text = text.replace(/<[^>]+>/g, '');
  // 解码 HTML 实体
  text = text.replace(/&nbsp;/g, ' ');
  text = text.replace(/&amp;/g, '&');
  text = text.replace(/&lt;/g, '<');
  text = text.replace(/&gt;/g, '>');
  text = text.replace(/&quot;/g, '"');
  text = text.replace(/&#39;/g, "'");
  text = text.replace(/&#(\d+);/g, (_, n) => String.fromCharCode(n));
  // 清理多余空白
  text = text.replace(/[ \t]+/g, ' ');
  text = text.replace(/\n\s*\n\s*\n/g, '\n\n');
  return text.trim();
}

// HTTP 请求（自动跟随 3xx 重定向）
function request(urlStr, opts = {}) {
  const maxRedirects = opts.maxRedirects != null ? opts.maxRedirects : 5;
  return requestOnce(urlStr, opts, 0, maxRedirects);
}

function requestOnce(urlStr, opts, depth, maxRedirects) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(urlStr); } catch (e) { return reject(new Error('无效 URL: ' + urlStr)); }
    const lib = u.protocol === 'https:' ? https : http;
    const timeout = opts.timeoutMs || DEFAULT_TIMEOUT;
    const method = opts.method || 'GET';
    const headers = {
      'User-Agent': 'O-yuan-Agent/3.0',
      'Accept': opts.raw ? '*/*' : 'text/html,application/json,text/plain;q=0.9,*/*;q=0.8',
      ...(opts.headers || {})
    };
    if (opts.body) headers['Content-Type'] = opts.contentType || 'application/json';

    const req = lib.request(u, { method, headers, timeout }, (res) => {
      const code = res.statusCode;
      // 重定向：跟随 Location；常见于 http→https、短链、站点迁移
      if ([301, 302, 303, 307, 308].includes(code) && res.headers.location && depth < maxRedirects) {
        res.resume(); // 丢弃当前响应体，避免连接挂着
        let nextUrl;
        try { nextUrl = new URL(res.headers.location, urlStr).toString(); } catch (e) { nextUrl = null; }
        if (!nextUrl) { reject(new Error('重定向目标无效: ' + res.headers.location)); return; }
        const nextOpts = { ...opts };
        if (code === 303) { nextOpts.method = 'GET'; nextOpts.body = null; }
        resolve(requestOnce(nextUrl, nextOpts, depth + 1, maxRedirects));
        return;
      }

      let data = '';
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        resolve({
          statusCode: code,
          headers: res.headers,
          body: data.slice(0, MAX_CONTENT),
          truncated: data.length > MAX_CONTENT,
          url: urlStr,
          finalUrl: urlStr,
          redirected: depth > 0,
          rawLength: data.length
        });
      };
      res.setEncoding('utf8');
      res.on('data', (c) => {
        if (data.length > MAX_CONTENT * 2) {
          // 超大内容：截断连接，但仍要把已收内容交回去（否则 Promise 永不 settle）
          try { req.destroy(); } catch (e) { /* ignore */ }
          return;
        }
        data += c;
      });
      res.on('end', done);
      // destroy() 之后部分 Node 版本不会触发 end，用 close 兜底
      res.on('close', done);
      res.on('error', (e) => { if (!settled) { settled = true; reject(e); } });
    });
    req.on('timeout', () => { req.destroy(new Error('请求超时(' + (timeout / 1000) + 's)')); });
    req.on('error', reject);
    if (opts.body) req.write(typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body));
    req.end();
  });
}

// 获取网页并转纯文本
async function fetch(urlStr, opts = {}) {
  permissions.require('fileRead');
  logger.info('web_fetch', { url: urlStr, raw: opts.raw });
  try {
    const res = await request(urlStr, opts);
    const contentType = (res.headers['content-type'] || '').toLowerCase();
    let content = res.body;
    let isJson = false;
    let isHtml = false;

    if (contentType.includes('json') || (content.startsWith('{') || content.startsWith('['))) {
      isJson = true;
      try {
        const parsed = JSON.parse(content);
        content = JSON.stringify(parsed, null, 2);
      } catch (e) { /* 保持原样 */ }
    } else if (contentType.includes('html') && !opts.raw) {
      isHtml = true;
      content = htmlToText(content);
    }

    return {
      ok: res.statusCode >= 200 && res.statusCode < 300,
      url: urlStr,
      statusCode: res.statusCode,
      contentType,
      isJson,
      isHtml,
      content: content.slice(0, MAX_CONTENT),
      contentLength: content.length,
      truncated: res.truncated || content.length >= MAX_CONTENT,
      finalUrl: res.finalUrl || urlStr
    };
  } catch (e) {
    return { ok: false, url: urlStr, error: e.message };
  }
}

module.exports = { fetch, request, htmlToText };
