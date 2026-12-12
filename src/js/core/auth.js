// auth.js - 局域网访问鉴权
// 设计：本机（回环地址）免密；绑定 0.0.0.0 后，访问者必须持有登录 token。
// 密码只以 scrypt 哈希落盘，token 仅存内存（重启失效），不写明文。
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('./config');
const logger = require('./logger');

const TOKEN_TTL_MS = 24 * 60 * 60 * 1000; // 24 小时
const MIN_PASSWORD_LEN = 6;

class AuthManager {
  constructor() {
    this.file = null;
    this.data = { salt: '', hash: '', setAt: 0 };
    this.tokens = new Map(); // token -> { createdAt, expiresAt }
  }

  init() {
    this.file = path.join(config.root(), 'config', 'auth.json');
    this.load();
    this.pruneTokens();
  }

  load() {
    try {
      if (fs.existsSync(this.file)) {
        const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
        if (raw && typeof raw === 'object') {
          this.data = { salt: raw.salt || '', hash: raw.hash || '', setAt: raw.setAt || 0 };
        }
      }
    } catch (e) {
      // 鉴权文件损坏时不能静默当成「无密码」放行——那等于安全降级。
      // 备份并保持「已损坏」状态，由下方 hasPassword() 返回 true，强制要求重设。
      try { fs.copyFileSync(this.file, this.file + '.corrupt-' + Date.now()); } catch (_) { /* ignore */ }
      logger.warn('鉴权文件损坏，已备份并进入强制鉴权状态', { error: e.message });
      this.data = { salt: '', hash: '__corrupt__', setAt: 0 };
    }
  }

  save() {
    const tmp = this.file + '.tmp-' + process.pid;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 1), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }

  hasPassword() {
    return !!(this.data && this.data.hash);
  }

  // 当前监听地址是否对外开放（非回环）
  lanEnabled() {
    const host = String(config.get(['server', 'host']) || '127.0.0.1');
    return !['127.0.0.1', 'localhost', '::1', ''].includes(host);
  }

  // 是否需要登录：对外开放 + 已设密码
  needLogin() {
    return this.lanEnabled() && this.hasPassword();
  }

  static isLoopback(addr) {
    const s = String(addr || '');
    return s === '127.0.0.1' || s === '::1' || s === '::ffff:127.0.0.1' || s.startsWith('127.');
  }

  setPassword(password) {
    const pwd = String(password == null ? '' : password);
    if (pwd.length < MIN_PASSWORD_LEN) {
      return { ok: false, error: '密码至少 ' + MIN_PASSWORD_LEN + ' 位' };
    }
    const salt = crypto.randomBytes(16).toString('hex');
    const hash = crypto.scryptSync(pwd, salt, 64).toString('hex');
    this.data = { salt, hash, setAt: Date.now() };
    this.save();
    // 改密码后旧 token 全部作废
    this.tokens.clear();
    logger.info('已设置局域网访问密码');
    return { ok: true, setAt: this.data.setAt };
  }

  verify(password) {
    if (!this.hasPassword()) return false;
    if (this.data.hash === '__corrupt__') return false;
    const salt = this.data.salt;
    const expected = Buffer.from(this.data.hash, 'hex');
    let actual;
    try { actual = crypto.scryptSync(String(password || ''), salt, 64); } catch (e) { return false; }
    if (expected.length !== actual.length) return false;
    return crypto.timingSafeEqual(expected, actual);
  }

  issueToken() {
    const token = crypto.randomBytes(32).toString('hex');
    const now = Date.now();
    this.tokens.set(token, { createdAt: now, expiresAt: now + TOKEN_TTL_MS });
    return { token, expiresAt: now + TOKEN_TTL_MS };
  }

  verifyToken(token) {
    if (!token) return false;
    const rec = this.tokens.get(token);
    if (!rec) return false;
    if (rec.expiresAt < Date.now()) { this.tokens.delete(token); return false; }
    return true;
  }

  pruneTokens() {
    const now = Date.now();
    for (const [t, rec] of this.tokens) if (rec.expiresAt < now) this.tokens.delete(t);
  }

  // 风险评估：对外开放但没设密码，属于危险配置
  riskAck() {
    return !!(config.get(['auth', 'riskAck']) === true);
  }

  status(req) {
    const loopback = req ? AuthManager.isLoopback(req.socket && req.socket.remoteAddress) : true;
    const lan = this.lanEnabled();
    const hasPwd = this.hasPassword();
    return {
      lanEnabled: lan,
      hasPassword: hasPwd,
      needLogin: lan && hasPwd && !loopback,
      needSetup: lan && !hasPwd && !loopback,
      loopback,
      riskAck: this.riskAck(),
      minPasswordLength: MIN_PASSWORD_LEN
    };
  }
}

module.exports = new AuthManager();
module.exports.isLoopback = AuthManager.isLoopback;
