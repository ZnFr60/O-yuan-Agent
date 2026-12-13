# O-yuan (启原)

[![npm](https://img.shields.io/npm/v/o-yuan?color=22C55E)](https://www.npmjs.com/package/o-yuan)
[![release](https://img.shields.io/github/v/release/ZnFr60/O-yuan-Agent?color=22C55E)](https://github.com/ZnFr60/O-yuan-Agent/releases)
[![license](https://img.shields.io/github/license/ZnFr60/O-yuan-Agent?color=blue)](LICENSE)
[![tests](https://img.shields.io/badge/tests-152%20passed-22C55E)](#测试--tests)

---

## 先选版本 / Pick a build

这个项目有两个版本，装一个就行：

| | **网页版**（npm） | **桌面版**（安装包） |
|---|---|---|
| **安装** | `npm install -g o-yuan` | [下载 O-Yuan-Setup-3.2.5.exe](https://github.com/ZnFr60/O-yuan-Agent/releases/download/v3.2.5/O-Yuan-Setup-3.2.5.exe) |
| **启动** | 终端跑 `oyuan start`，浏览器打开 `127.0.0.1:3088` | 双击桌面图标，独立窗口 |
| **平台** | Windows / macOS / Linux | 仅 Windows 10/11 |
| **适合** | 习惯命令行、远程服务器、想用自己常用的浏览器 | 想要桌面图标，不想每次手动起服务 |

> ### npm 包只提供网页版
>
> **想用桌面版，请到 [Releases](https://github.com/ZnFr60/O-yuan-Agent/releases) 下载安装包。**
> 桌面版不在 npm 上——它是 Windows 原生壳（WinForms + WebView2），装完有桌面和开始菜单图标。
>
> **The desktop build is NOT on npm.** Download the installer from GitHub Releases.

---

> 一个可自托管的 Agent 运行时：原生工具调用、Web 界面、单进程零框架。
>
> A self-hosted agent runtime: native tool calling, a web UI, and a zero-framework single process.

---

## 这是什么 / What it is

O-yuan 是一个跑在自己机器上的 Agent 运行时。它把「模型 + 工具 + 会话」串成一个循环：模型决定调用哪个工具，运行时执行、把结果喂回去，直到任务完成。带一个浏览器界面，所有状态存在本地文件里。

O-yuan is an agent runtime that runs on your own machine. It wires model + tools + session into a loop: the model picks a tool, the runtime executes it, feeds the result back, repeat. Ships with a browser UI; all state lives in local files.

**定位**：它是工具的运行环境，不是模型。模型能力取决于你接哪个供应商。

**Scope**: it is the runtime, not the model. Capability depends entirely on the provider you plug in.

规模（可自行核对）：

| 项 | 数量 |
|---|---|
| 后端 JS | ~8400 行 |
| 前端 CSS / JS | ~1400 / ~1350 行（无框架） |
| C++ 原生扩展 | ~350 行（可选，有 JS 降级） |
| 运行时依赖 | 2 个（`ws`、`node-addon-api`） |
| 内置工具 | 29 个 |
| 测试用例 | 13 套，共 152 项 |

---

## 能做什么 / What it does

### Agent 循环

- 基于 OpenAI 标准 `tool_calls` 的原生工具调用，支持同轮并行调用多个工具
- 默认 50 步上限，可配置；达到上限会明确返回「未完成」而不是静默截断
- 同一轮内参数完全相同的重复工具调用会被拦截（防止模型空转）
- 真正的流式：SSE 分片到达即转发，工具调用在流末尾累积

### 上下文管理

- **压缩**：接近窗口上限时把早期对话压成结构化摘要（摘要 + 涉及文件 + 未完成事项 + 用户约束），保留最近 12 条原文。模型不可用时回退启发式摘要。
- **工具结果落盘**：单条结果超过 8000 字符时写入 `logs/spill/`，只回填 2000 字预览 + 文件路径，模型需要时自己 `read_file`。
- **技能渐进加载**：系统提示里只放技能索引（name + 简述，预算 600 字符），`load_skill` 命中才拉全文（预算 8000）。
- **项目指令**：自动读取工作目录的 `AGENTS.md`（上限 32KB）注入系统提示。

### 安全

- **三级权限**：`none` / `medium` / `full`，默认 `medium`
- **规则引擎**：`Tool` 或 `Tool(参数模式)` 语法，如 `run_command(git *)`、`write_file(./.env)`。求值顺序固定 **deny → ask → allow**；裸工具名被 deny 时，该工具会从模型上下文中移除
- **工具审批**：`auto` / `prompt`（可记住本次会话）/ `approve`（每次问）。拒绝时可以写纠偏说明，模型会据此换做法而不是卡死
- **检查点回滚**：每轮对话前快照将被修改的文件，可回滚到任意一轮之前。**只还原文件，不撤销对话**
- **局域网鉴权**：绑定 `0.0.0.0` 后，非回环访问必须登录。密码用 scrypt 哈希存储；开放但无密码时权限强制降到 `medium`
- **Hooks**：外部脚本可在工具执行前后返回 `{block}` / `{args}` / `{context}` 决策；脚本崩溃默认拦截而非放行

### 扩展

- **MCP 客户端**：支持 stdio / HTTP 两种传输，外部 MCP server 的工具会动态注册为 `mcp_<server>_<tool>`，schema 完整透传
- **子代理 / 工作流**：`subagent` 委派独立任务（支持进程隔离），`workflow` 分阶段编排
- **多模型合议**：`fast` / `equal` / `weighted` / `deep` 四种模式。工具启用时，非主模型只提供参考意见，主模型继续跑完整工具循环

### 界面

- 深色 / 浅色主题，可切换侧边栏位置，支持自定义背景
- 工具卡片显示量化状态行：`read_file · app.js 第 120-320 行 · 4.0 KB · 320 ms`
- 长任务侧栏：显示已做步骤（带耗时）和已用来源，不是百分比
- 选中回复里任意文本 → 浮出「追问」按钮，自动转成引用
- 每条回复可回滚（hover 显示按钮）
- 停止按钮：中断正在运行的 agent loop，保留已生成内容
- 会话导出：Markdown（给人看）/ JSON（含完整事件记录）
- 会话搜索：左侧栏按标题过滤，纯本地缓存过滤，不重复请求
- 快捷键：`Ctrl/Cmd + K` 命令面板、`Ctrl/Cmd + N` 新会话、`Ctrl/Cmd + ,` 设置
- **模型与推理强度**放在输入框右下角，点一下向上弹面板，不用翻设置
- **推理强度滑块**：四档（不思考 / low / high / max），连续拖动、松手吸附到档位；
  max 档整条轨道变绿并喷出马赛克粒子（`prefers-reduced-motion` 下自动关闭）
- **滑块按模型能力显示**：只有模型支持推理参数时才出现，否则显示提示。
  判断依据是模型配置里的 `supports_reasoning` 字段，没写就按模型名推断
  （识别 `o1`/`o3`/`o4`/`deepseek-r1`/`reasoner`/`thinking`/`qwq` 等族）

---

## 不能做什么 / What it does not do

这部分比功能清单更重要：

- **没有 OS 级沙箱**。权限控制只在应用层，`run_command` 一出去就管不住了。`curl | bash`、包的 postinstall 脚本都能绕过去。
- **检查点不追踪 shell 改的文件**。只覆盖 `write_file` / `edit_file`。通过持久化 shell 或 `run_command` 直接改盘的内容不在快照范围。
- **子代理不是真隔离**。默认在同进程内跑，共享同一份内存和权限。`isolated` 模式会起独立进程，但同样是本机权限。
- **配置和 API Key 是明文**。`config/config.json` 里就是明文，没有加密。
- **单进程**。没有多租户，没有请求级资源隔离。
- **GUI 自动化需要额外装 Python**（`pyautogui` + `Pillow`），且它天然在沙箱之外。
- **不内置模型**。你必须自己配一个 OpenAI 兼容的供应商。

---

## 安装 / Installation

### 方式一：Windows 安装包（最简单）

[![Download](https://img.shields.io/badge/下载-O--Yuan--Setup--3.2.5.exe-22C55E?style=for-the-badge)](https://github.com/ZnFr60/O-yuan-Agent/releases/download/v3.2.5/O-Yuan-Setup-3.2.5.exe)

装包 **1.35 MB**，不打包 Chromium，用系统自带的 WebView2 Runtime。双击安装 → 桌面快捷方式 → 完成。
用户级安装（`%LOCALAPPDATA%\Programs\O-yuan`），不需要管理员权限，可在「应用和功能」里卸载。

**只需要 Node.js 在 PATH 里**，其余依赖都打进包里了。

> exe 未做代码签名，首次运行 Windows SmartScreen 可能提示「未知发布者」，点「更多信息 → 仍要运行」。

### 方式二：npm 全局安装

```bash
npm install -g o-yuan@3.2.5
oyuan start              # 默认 127.0.0.1:3088
oyuan start --port 8080
oyuan status
oyuan config             # 查看配置文件路径
```

然后打开 `http://127.0.0.1:3088`。适合 macOS / Linux，或者想用浏览器而不是桌面壳的 Windows 用户。

### 方式三：从源码

```bash
git clone https://github.com/ZnFr60/O-yuan-Agent.git
cd O-yuan-Agent
npm install
npm start
```

### 环境要求

- **Node.js >= 16**（三种方式都需要）
- Python 3.x + `pyautogui` + `Pillow`（仅 GUI 自动化需要，可选）
- WebView2 Runtime（仅桌面壳需要，Win10/11 通常已自带）

### 桌面壳：从源码构建

```powershell
powershell -ExecutionPolicy Bypass -File desktop\build.ps1
.\desktop\oyuan-desktop.exe
```

首次构建会下载 WebView2 SDK（约 8.7 MB）。不需要 .NET SDK，用 Windows 自带的 `csc.exe`。
打包成安装包需要 [NSIS](https://nsis.sourceforge.io/)：`makensis desktop\installer.nsi`。

**内存实测约 314 MB**（主进程 40 + WebView2 276）。和浏览器打开同一页面是一个量级——WebView2 和浏览器共用 Chromium 内核，省的是安装体积和启动开销，不是运行时内存。有轻量模式（`?lite=1`）会关掉模糊、动画和外部字体，但实测只省约 30 MB。

### C++ 原生扩展（可选）

```bash
npm run build:win     # Windows
npm run build         # macOS / Linux
```

不编译也能跑，会自动降级为纯 JS 实现。npm 包里已带 Windows x64 的预编译版本。

---

## 配置 / Configuration

首次启动会从 `config/config.default.json` 生成 `config/config.json`。

配置写入是原子的（临时文件 + rename）；损坏的文件会被备份成 `config.json.corrupt-<时间戳>`，不会静默重置成默认值。

### 模型

在设置页 → API 管理里添加，或直接改 `config/config.json`：

| 字段 | 说明 |
|---|---|
| `model` | 模型 ID，如 `deepseek-chat` |
| `baseUrl` | 供应商地址，需 OpenAI 兼容 |
| `apiKey` | 密钥（**明文存储**） |
| `weight` | 合议时的投票权重（0–2） |
| `primary` | 是否为合议协调者 |
| `vision` | 是否支持图像输入 |

支持任何 OpenAI 兼容接口：DeepSeek、OpenAI、通义千问、智谱、Ollama 等。

**一个实际约束**：只有支持原生 `tool_calls` 的模型才能跑完整 agent 循环。只支持纯文本的模型会退化成单轮对话。

### 权限

| 等级 | 实际能力 |
|---|---|
| `none` | 仅对话。文件读写被拒，只能跑安全只读命令（`ls`/`cat`/`git status`） |
| `medium`（默认） | **任意目录**读写 + 高级 Shell（可执行任意命令）。不含 GUI 控制、不能改配置 |
| `full` | 全部，增加 GUI 控制与配置修改 |

**说清楚**：`medium` 不是「只能改工作区」。能力表里虽然有 `workspaceRead` / `workspaceWrite`，
但目前没有任何工具检查这两个能力，文件工具的判定键是 `fileWrite`——所以 `medium` 实际上能写任意路径。

真正的边界只有三道：**权限等级**（决定能不能用某类工具）、**规则引擎**（deny/ask/allow）、
**审批队列**（运行时确认）。**没有 OS 级沙箱**。

### 规则

在 `config/config.json` 的 `permissions.rules` 里写：

```json
{
  "deny":  ["run_command(rm -rf *)", "write_file(./.env)"],
  "ask":   ["run_command(git push *)"],
  "allow": ["run_command(git *)"]
}
```

工具名支持别名：`Bash` → `run_command`/`shell_exec`，`Read` → `read_file`/`list_dir`，`Write` → `write_file`，`Edit` → `edit_file`。

---

## 工具 / Tools

29 个内置工具：

| 分类 | 工具 |
|---|---|
| 文件系统 | `list_dir`、`read_file`、`write_file`、`edit_file`、`search_files`、`glob` |
| Shell | `shell_exec`、`shell_status`、`shell_cd`、`shell_close`（持久化会话）、`run_command` |
| 代码执行 | `run_code`（Python / JavaScript，隔离进程） |
| 网络 | `web_fetch`（跟随重定向，HTML 转纯文本）、`web_search` |
| 开发 | `git`（status/log/diff/commit/branch/pull/push 等）、`todo` |
| 图像 | `generate_image`（OpenAI 兼容的 `/images/generations`） |
| GUI | `gui_screenshot`、`gui_mouse`、`gui_keyboard`、`gui_screen`、`gui_screencrop` |
| 知识 | `kb_query`（本地 RAG）、`load_skill`、`list_skills` |
| 凭据 | `set_credential`、`get_credential`、`list_credentials` |
| Agent | `subagent`、`workflow`、`exit_plan_mode` |

外接的 MCP 工具会以 `mcp_<server>_<tool>` 的形式出现在同一张表里。

---

## 架构 / Architecture

```
┌──────────────────────────────────────────────┐
│  Frontend  public/                           │
│  HTML + CSS + Vanilla JS（无框架）           │
└─────────────────┬────────────────────────────┘
                  │ HTTP / SSE
┌─────────────────▼────────────────────────────┐
│  server.js   REST + SSE + 静态文件           │
├──────────────────────────────────────────────┤
│  core/   agent-loop · session · config       │
│          checkpoint · compactor · rules      │
│          approval · hooks · auth · skills    │
├──────────────────────────────────────────────┤
│  deliberation/   scheduler · provider        │
├──────────────────────────────────────────────┤
│  tools/   tool-runner · filesystem · shell   │
│           git · code-runtime · gui · mcp     │
├──────────────────────────────────────────────┤
│  native/  C++ 扩展（可选，自动降级）         │
└──────────────────────────────────────────────┘
```

---

## 测试 / Tests

```bash
npm test                              # 30 项离线单元测试
node tests/run-tests.js --integration # 附加真实 API 连通性测试
node tests/smoke.js                   # 6 项冒烟（中文编码 / git 注入 / editFile / shell 切目录）
node tests/mcp-test.js                # 8 项 MCP（本地 mock server）
node tests/checkpoint-test.js         # 7 项检查点
node tests/compactor-test.js          # 11 项压缩
node tests/rules-test.js              # 18 项权限规则
node tests/hooks-test.js              # 12 项 Hooks
node tests/skills-test.js             # 10 项技能加载
node tests/approval-test.js           # 12 项审批
node tests/tool-summary-test.js       # 16 项状态行
node tests/kb-test.js                 # 8 项知识库检索
node tests/roles-test.js              # 8 项角色文件编辑
node tests/webhook-test.js            # 6 项 Webhook 重试
```

共 152 项，默认全部离线运行，不消耗 API 额度。

---

## 已知问题 / Known issues

- 会话只做容量淘汰（默认 300 个），没有按时间清理的策略
- 知识库检索每次新建 Worker，文档量大时内存会成倍增长
- 角色文件更新会重写整个 Markdown，自定义小节会丢失
- Webhook 投递结果会回填，但失败的投递没有重试机制
- 桌面壳只编译了 x64，ARM64 需要换对应的 `WebView2Loader.dll`

---

## License

MIT
