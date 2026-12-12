// permissions.js - 三级系统执行权限控制（O-yuan 启原）
// none(无权限) / medium(中等权限) / full(完全访问)
// 开发者导向：仅权限等级控制，无系统路径保护、无沙箱。
'use strict';
const config = require('./config');
const logger = require('./logger');

const LEVELS = { none: 0, medium: 1, full: 2 };

// 各权限对应的能力矩阵：
//   none   - 仅工作区内操作；可执行不涉及系统底层的安全命令
//   medium - 可访问所有目录；可运行高级 Shell；可增删文件
//   full   - 最高级别：任意命令、任意文件读写、修改系统配置
//
// ⚠ 注意：workspaceRead / workspaceWrite 目前是**预留能力**，没有任何工具检查它们。
//   文件工具（write_file / edit_file / read_file）判定用的是 fileRead / fileWrite，
//   所以 medium 实际上能读写任意路径。要实现真正的工作区隔离，需要在
//   permissions.canWritePath() 与文件工具里接上路径判定。
const CAPABILITIES = {
  none: {
    llmChat: true,
    fileRead: false,
    workspaceRead: true,
    fileWrite: false,
    workspaceWrite: true,
    execCommand: false,
    execSafeCommand: true,
    execAdvancedShell: false,
    readSysInfo: false,
    modifyConfig: false,
    guiControl: false
  },
  medium: {
    llmChat: true,
    fileRead: true,
    workspaceRead: true,
    fileWrite: true,
    workspaceWrite: true,
    execCommand: false,
    execSafeCommand: true,
    execAdvancedShell: true,
    readSysInfo: true,
    modifyConfig: false,
    guiControl: false
  },
  full: {
    llmChat: true,
    fileRead: true,
    workspaceRead: true,
    fileWrite: true,
    workspaceWrite: true,
    execCommand: true,
    execSafeCommand: true,
    execAdvancedShell: true,
    readSysInfo: true,
    modifyConfig: true,
    guiControl: true
  }
};

class PermissionManager {
  constructor() {
    this.effective = 'medium';
  }

  // 计算生效权限档位。
  // 规则：对外开放（绑定 0.0.0.0）却没设局域网密码时，强制把 full 压到 medium——
  // 否则同网段任何人都能拿到命令执行权。
  computeEffective(opts = {}) {
    const configured = config.get(['permissions', 'global']) || 'medium';
    let lan = opts.lanEnabled;
    let hasPwd = opts.hasPassword;
    if (lan == null || hasPwd == null) {
      try {
        const auth = require('./auth'); // 懒加载，避免模块初始化顺序问题
        if (lan == null) lan = auth.lanEnabled();
        if (hasPwd == null) hasPwd = auth.hasPassword();
      } catch (e) {
        lan = false;
        hasPwd = true;
      }
    }
    let level = configured;
    let downgraded = false;
    if (lan && !hasPwd && level === 'full') {
      level = 'medium';
      downgraded = true;
    }
    this.effective = level;
    return { effective: level, configured, downgraded };
  }

  getLevel() { return this.effective; }

  can(permission) {
    const caps = CAPABILITIES[this.effective] || CAPABILITIES.none;
    return !!caps[permission];
  }

  // 文件写入检查：开发者导向，无系统路径保护，仅看权限等级
  canWritePath(targetPath) {
    return this.can('fileWrite');
  }

  require(permission, targetPath) {
    if (!this.can(permission)) {
      throw new Error('权限不足：当前权限档位 [' + this.effective + '] 不允许操作 [' + permission + ']');
    }
    return true;
  }

  capabilities() {
    return CAPABILITIES[this.effective];
  }

  // 平台感知的 shell 名称
  shellName() {
    return process.platform === 'win32' ? 'PowerShell' : 'Shell (bash/zsh)';
  }

  describe() {
    const shell = this.shellName();
    const map = {
      none: '仅工作区内操作 + 安全命令（不涉及系统底层）',
      medium: '访问所有目录 + ' + shell + ' + 增删文件',
      full: '完全访问：任意命令 / 任意文件 / 系统配置'
    };
    return map[this.effective] || this.effective;
  }
}

module.exports = new PermissionManager();
