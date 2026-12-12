// checkpoint.js - 检查点 / 回滚
// 语义对齐 Claude Code 与 Cursor：回滚只还原文件，不撤销对话。
// 快照点挂在「写文件之前」，因此只覆盖经过文件工具（write_file / edit_file）的修改；
// 持久化 shell、run_command、子进程直接改盘的内容不在追踪范围内，这是已知边界。
'use strict';
const fs = require('fs');
const path = require('path');
const config = require('./config');
const logger = require('./logger');

const MAX_FILE_BYTES = 4 * 1024 * 1024; // 单文件快照上限，超过则不追踪
const MAX_CHECKPOINTS = 100;            // 每个会话最多保留的检查点数量

class CheckpointStore {
  constructor() {
    this.dir = null;
    this.active = null; // { id, sessionId, dir, files: Map<absPath, entry> }
  }

  init() {
    this.dir = path.join(config.root(), 'logs', 'checkpoints');
    if (!fs.existsSync(this.dir)) fs.mkdirSync(this.dir, { recursive: true });
  }

  _safeId(id) {
    return String(id || '').replace(/[^A-Za-z0-9_-]/g, '');
  }

  // 一轮对话开始：创建一个检查点容器
  begin(sessionId, meta = {}) {
    if (!this.dir) this.init();
    const id = 'ck-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
    const dir = path.join(this.dir, this._safeId(sessionId || 'default'), id);
    try {
      fs.mkdirSync(path.join(dir, 'files'), { recursive: true });
    } catch (e) {
      logger.warn('检查点目录创建失败', { error: e.message });
      return null;
    }
    this.active = { id, sessionId: sessionId || 'default', dir, files: new Map(), meta };
    this._writeManifest();
    return id;
  }

  // 在写入某个文件之前调用：记录它的「改动前」状态
  snapshot(filePath, opts = {}) {
    if (!this.active) return null;
    let abs;
    try { abs = path.resolve(String(filePath)); } catch (e) { return null; }
    if (this.active.files.has(abs)) return this.active.files.get(abs); // 同一轮内只记第一次

    const entry = { path: abs, existed: false, stored: null, bytes: 0, skipped: null };
    try {
      if (fs.existsSync(abs)) {
        const st = fs.statSync(abs);
        if (!st.isFile()) { entry.skipped = '不是普通文件'; }
        else if (st.size > MAX_FILE_BYTES) { entry.skipped = '超过 ' + (MAX_FILE_BYTES / 1024 / 1024) + 'MB 未快照'; }
        else {
          const seq = this.active.files.size + 1;
          const stored = String(seq).padStart(3, '0') + '_' + path.basename(abs).replace(/[^\w.-]/g, '_');
          fs.copyFileSync(abs, path.join(this.active.dir, 'files', stored));
          entry.stored = stored;
          entry.existed = true;
          entry.bytes = st.size;
        }
      }
      // 文件不存在 = 新建，回滚时删除即可
    } catch (e) {
      entry.skipped = '快照失败: ' + e.message;
      logger.warn('文件快照失败', { path: abs, error: e.message });
    }
    this.active.files.set(abs, entry);
    return entry;
  }

  // 一轮结束：落盘 manifest
  end() {
    if (!this.active) return null;
    const id = this.active.id;
    this._writeManifest();
    this.active = null;
    return id;
  }

  _writeManifest() {
    if (!this.active) return;
    const a = this.active;
    const manifest = {
      id: a.id,
      sessionId: a.sessionId,
      createdAt: Date.now(),
      meta: a.meta || {},
      files: Array.from(a.files.values())
    };
    try {
      fs.writeFileSync(path.join(a.dir, 'manifest.json'), JSON.stringify(manifest, null, 1), 'utf8');
    } catch (e) {
      logger.warn('检查点 manifest 写入失败', { error: e.message });
    }
  }

  _readManifest(sessionId, id) {
    const file = path.join(this.dir, this._safeId(sessionId), this._safeId(id), 'manifest.json');
    if (!fs.existsSync(file)) return null;
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return null; }
  }

  // 列出某会话的检查点（按时间倒序）
  list(sessionId) {
    if (!this.dir) this.init();
    const base = path.join(this.dir, this._safeId(sessionId || 'default'));
    if (!fs.existsSync(base)) return [];
    const out = [];
    for (const name of fs.readdirSync(base)) {
      const m = this._readManifest(sessionId, name);
      if (!m) continue;
      out.push({
        id: m.id,
        createdAt: m.createdAt,
        message: (m.meta && m.meta.message) || '',
        files: (m.files || []).map(f => ({ path: f.path, existed: f.existed, bytes: f.bytes, skipped: f.skipped }))
      });
    }
    out.sort((a, b) => b.createdAt - a.createdAt);
    return out;
  }

  // 回滚到某个检查点：把所有被记录的文件还原到「该检查点创建时」的状态
  restore(sessionId, id) {
    const m = this._readManifest(sessionId, id);
    if (!m) return { ok: false, error: '检查点不存在: ' + id };
    const base = path.join(this.dir, this._safeId(sessionId), this._safeId(id));
    const results = [];
    for (const f of (m.files || [])) {
      try {
        const abs = path.resolve(f.path);
        // 只允许还原 manifest 里记录过的路径，防止被构造的 manifest 指向任意位置
        if (!f.path || abs !== path.resolve(f.path)) { results.push({ path: f.path, ok: false, error: '路径非法' }); continue; }
        if (f.skipped) { results.push({ path: abs, ok: false, error: f.skipped }); continue; }
        if (f.existed) {
          if (!f.stored) { results.push({ path: abs, ok: false, error: '缺少快照文件' }); continue; }
          const src = path.join(base, 'files', f.stored);
          if (!fs.existsSync(src)) { results.push({ path: abs, ok: false, error: '快照文件丢失' }); continue; }
          fs.mkdirSync(path.dirname(abs), { recursive: true });
          fs.copyFileSync(src, abs);
          results.push({ path: abs, ok: true, action: 'restored' });
        } else {
          if (fs.existsSync(abs)) { fs.unlinkSync(abs); results.push({ path: abs, ok: true, action: 'removed' }); }
          else results.push({ path: abs, ok: true, action: 'already-absent' });
        }
      } catch (e) {
        results.push({ path: f.path, ok: false, error: e.message });
      }
    }
    logger.info('检查点回滚', { id, files: results.length, ok: results.filter(r => r.ok).length });
    return { ok: true, id, results, restoredAt: Date.now() };
  }

  // 清理：每个会话只保留最近 MAX_CHECKPOINTS 个
  prune() {
    if (!this.dir) return;
    try {
      for (const sid of fs.readdirSync(this.dir)) {
        const base = path.join(this.dir, sid);
        if (!fs.statSync(base).isDirectory()) continue;
        const items = fs.readdirSync(base)
          .map(name => ({ name, t: (() => { try { return fs.statSync(path.join(base, name)).mtimeMs; } catch (e) { return 0; } })() }))
          .sort((a, b) => b.t - a.t);
        for (const it of items.slice(MAX_CHECKPOINTS)) {
          try { fs.rmSync(path.join(base, it.name), { recursive: true, force: true }); } catch (e) { /* ignore */ }
        }
      }
    } catch (e) { /* ignore */ }
  }
}

module.exports = new CheckpointStore();
