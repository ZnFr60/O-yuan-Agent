# O-yuan 通宵验收报告

**日期**：2026-11-17 夜 → 2026-11-18 凌晨
**仓库**：`D:\备份\O-yuan-Agent`（v3.1.2）
**提交**：`7b1de70` — feat: 真流式 + 合议与工具共存 + 数据安全修复 + 测试套件
**状态**：本地已提交，**未 push 到 GitHub**

---

## 一句话结论

能跑了，而且工具调用是真的能跑。原来「配了第二个模型就静默失去工具能力」这个设计级缺陷已经修掉，流式从假变真，另修了 20 处真实缺陷（含 5 处高危），补了 36 个测试用例。**没有对外暴露，没碰 GUI 自动化。**

---

## 一、模型侧：AGNES 的实际情况

接入点 `https://apihub.agnes-ai.com/v1`，key 有效。可用模型 10 个，但**只有 1 个适合跑 agent**：

| 模型 | 工具调用 | 实测延迟 | 结论 |
|---|---|---|---|
| `agnes-3.0-flash` | ✅ 原生 `tool_calls`，`auto`/`required` 都正常 | 2–3 s/轮 | **主力，已设为 primary** |
| `agnes-2.5-flash` | ✅ 支持，但同轮会重复发相同调用 | 慢，`required` 模式单轮 57 s | 仅在需要合议时启用 |
| `agnes-2.5-pro` / `-alpha` / `-beta` | ❌ 403 | — | **账户欠费**：`Insufficient user quota, remaining: $-0.022124` |
| `agnes-image-*` / `agnes-video-*` | 未测 | — | 非 agent 用途 |

> 配额提示：2.5-pro 系列是欠费状态，要恢复得先充值。今晚全部验证都跑在 3.0-flash 上。

**最终配置**：`primary = agnes-3.0-flash`（启用），`backup = agnes-2.5-flash`（停用）。停用 backup 后 `canDeliberate=false`，走「单模型 + 工具」也就是最快最稳的那条路。

---

## 二、实测数据（真实 API，非模拟）

`/api/chat/stream` 端到端：

| 场景 | 耗时 | 工具链 | 结果 |
|---|---|---|---|
| 单轮对话「用一句话介绍你自己」 | 2.9 s | 无 | ✅ |
| 「列出 D:\备份 目录」 | 3.0 s | `list_dir` | ✅ 13 项，结构正确 |
| 「创建文件并读回确认」 | 8.8 s | `run_command` + `read_file` | ✅ 落盘 22 字节，内容核对无误 |
| 「先看目录再读文件」 | 7.4 s | `list_dir` → `read_file` | ✅ 两步串联正确 |
| 合议 + 工具（临时启用 2.5-flash） | 15.3 s | 征询 + 工具循环 | ✅ `strategy=deliberation+tool` |

流式验证：`token` 事件首包到末包跨度 300–850 ms（模型边生成边推），不是生成完再一次性吐出。

风控账本实测：4 次请求记 **39,916 tokens**（真实 usage，非估算）。

---

## 三、改动清单

### 架构级（这次的重点）

1. **真流式**（`provider.js` / `agent-loop.js`）
   原实现：非流式请求，拿到完整结果后再按 3 字符一块「假装流式」吐出去。
   现实现：`provider.stream` 累积 `delta.tool_calls` 分片、`reasoning_content`、`usage`，agent-loop 收到 token 立刻转发。

2. **合议不再吞掉工具**（`chat-stream.js`）
   原实现：`canDeliberate=true` 时走纯合议分支，**完全不进 agent loop**。也就是说只要你配了两个带 key 的模型，工具能力就静默消失——这是设计级缺陷，不是 bug。
   现实现：工具开启时，非主模型并行给「参考意见」，主模型带着工具跑完整循环。

3. **风控计量改真**
   原来 `risk.record({tokens: message.length/2})`——拿字符数当 token，日限额形同虚设。现在用供应商返回的真实 `usage`。

4. **自动规划按需触发**
   原来每轮请求固定多调一次模型做任务规划（+2~3 s + 一次额度）。现在默认只对 >60 字符的请求规划，可用 `agentLoop.autoPlan` 强制开/关。

### 高危修复（5）

| 文件 | 问题 | 后果 |
|---|---|---|
| `persistent-shell.js` | `changeDir` 引用未定义的 `session` 变量 | `shell_cd` 工具 **100% 失败** |
| `dev-tools.js` | `execSync('git ' + args.join(' '))` | **命令注入**：`git checkout "main; whoami"` 可执行任意命令 |
| `session.js` | `writeFileSync` 非原子 + 解析失败后空数据覆盖 | 崩溃/断电后**会话历史全丢** |
| `config.js` | 同上（非原子 + 静默回退默认） | 损坏后 **API Key 凭空消失** |
| `cache.js` | 在哈希串上算余弦相似度 | **跨请求错误命中**：把别人的答案当成本请求的答案返回 |

### 中危修复（15）

- `editFile` 的 `$& / $1` 被当替换模板展开 → 静默篡改写入内容
- 安全命令白名单只匹配首词 → `echo ok; rm -rf /` 绕过
- 命令输出无上限累加 → 一条 `dir /s` 打满内存（现 300 KB 截断 + pause）
- 持久化 shell 超时不清 interval → 定时器泄漏 + 输出串台；且 PS 5.1 不支持 `&&`
- `web-fetch` 不跟随 3xx 重定向；超大响应 `destroy()` 后 Promise 永不 settle
- `search` 无超时、无响应体上限 → 搜索源不响应时 agent 永久卡住
- Windows 中文乱码：PowerShell / Python 子进程未强制 UTF-8
- `subagent.cancel` 传布尔快照 → 取消完全无效，Promise 永久挂起
- `skills.load` 未过滤 `../` → 可读技能目录外任意 `.md`
- `logger` 体积轮转永不触发（只在跨日检查）、`createWriteStream` 无 error 监听会打死进程
- `credentials` 明文 0644 + 解析失败覆盖 + 非原子写
- `persistent-shell.closeAll` 返回计数恒为 0
- 工具参数 JSON 畸形（尾逗号等）会让整轮请求失败 → 降级解析
- 同一轮内完全相同的工具调用 → 自动拦截（2.5-flash 会重复发）

---

## 四、测试

`npm test` 之前指向**根本不存在的** `tests/` 目录。现在：

```bash
node tests/run-tests.js               # 30 用例，离线，全部通过
node tests/run-tests.js --integration # 额外跑真实 API，通过
node tests/smoke.js                   # 6 项冒烟，全部通过
```

覆盖：配置原子写与损坏恢复、工具参数容错、缓存、权限、文件系统、工具注册表、会话、风控、agent loop（mock 模型下的工具循环 / 重复调用拦截 / maxSteps / 失败重试 / 结果回填）。

**明早自己验：**

```powershell
cd D:\备份\O-yuan-Agent
npm test
node src/js/server.js      # 打开 http://127.0.0.1:3088
```

在聊天框里问「列出 D:\备份 目录下有哪些文件」——应该看到工具卡片 + 带真实文件列表的回答。

---

## 五、明确没做的

1. **没 push**。`git log` 停在本地 `7b1de70`，远端还是 `1c735c3`。要推我再动手。
2. **没在浏览器里点过 UI**。验证全走 `/api/chat/stream`。前端 `public/app.js` 未改动，事件契约没变，但视觉效果没亲眼确认。
3. **没跑 GUI 自动化**。`guiAgent.enabled=false` 保持原样——无人值守时抢鼠标键盘是有害的。
4. **没做权限/鉴权**。项目自述就是「无沙箱、无密码」，这次没改它的安全模型（只反复确认只绑 `127.0.0.1`）。

## 六、已知未修（按优先级）

审计共出 43 条，修了 20 条。剩下的：

- **`session` 无上限**：会话只增不淘汰，`clear()` 还不删 `logs/conversations/*.txt`，退出时不 flush
- **`cache.buildKey` 不含 basePrompt**：不同历史下问同一句话仍会命中同一缓存（模糊命中已停，但精确 key 这层没修）
- **`kb` 每次检索新建 Worker**：把全部文档结构化克隆进去，大知识库会成倍吃内存
- **`roles`**：CRLF frontmatter 不识别、`## system` 段被丢弃、`updateRole` 整文件重建会丢自定义格式
- **`webhook`**：每次投递新建一个会话且永不清理，处理结果也不回填
- **`permissions.computeEffective`** 的 `lanEnabled/hasPassword` 是死参数，局域网鉴权没实现（config 里 `allowLan` 也没人读）
- **`hooks`**：`{args}` / `{result}` 占位符没实现，退订有泄漏

这些都写进了提交说明的依据里，需要的话下一轮接着修。

---

## 七、一句话风险提示

这个项目跑起来 = 一个**没有沙箱、没有密码、能执行任意命令、能读写任意文件**的服务器。现在它绑在 `127.0.0.1`，所以还行。**任何时候把它改成 `0.0.0.0` 之前，先想清楚同网段有谁。**
