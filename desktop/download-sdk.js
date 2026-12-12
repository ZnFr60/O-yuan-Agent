#!/usr/bin/env node
// download-sdk.js - 下载 WebView2 SDK（供 build.ps1 调用，避免内联 JS 被 PowerShell 误解析）
'use strict';
const fs = require('fs');
const path = require('path');

const url = process.argv[2];
const out = process.argv[3];
if (!url || !out) {
  console.error('用法: node download-sdk.js <url> <output>');
  process.exit(2);
}

(async () => {
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const buf = Buffer.from(await res.arrayBuffer());
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, buf);
    console.log('  ' + buf.length + ' bytes -> ' + out);
  } catch (e) {
    console.error('下载失败: ' + e.message);
    process.exit(1);
  }
})();
