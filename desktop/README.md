# O-yuan 桌面壳

WinForms + **系统 WebView2** 的轻量桌面壳。**不打包 Chromium**，可执行文件只有 ~12 KB。

## 为什么不是 Electron

Electron 会把一整套 Chromium 塞进安装包，内存占用和用浏览器打开没有区别。这个壳直接调用 Windows 已装的 WebView2 Runtime，安装包小两个数量级。

## 构建

```powershell
cd D:\备份\O-yuan-Agent
powershell -ExecutionPolicy Bypass -File desktop\build.ps1
```

首次构建会自动下载 WebView2 SDK（约 8.7 MB）到 `desktop/.cache/`，之后走缓存。

**前置条件**：

- Windows 自带的 .NET Framework 4.x（`C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe`）
- WebView2 Runtime（Win10/11 通常已自带；没有就装 [Evergreen Runtime](https://developer.microsoft.com/microsoft-edge/webview2/)）
- `node` 在 PATH 里

**不需要 .NET SDK**。

## 运行

双击 `desktop\oyuan-desktop.exe`。它会：

1. 检测 3088 端口是否已有服务
2. 没有就起 `node src/js/server.js`（关窗时一起结束）
3. 用 WebView2 打开 `http://127.0.0.1:3088`

```powershell
# 换端口
.\oyuan-desktop.exe --port 8080
```

## 内存实测

| 项 | 占用 |
|---|---|
| 主进程（WinForms） | 40 MB |
| WebView2 子进程（6 个） | 305 MB |
| **合计** | **345 MB** |

优化前是 386 MB，加 `--disable-gpu` 等参数后降到 345 MB。

**说清楚**：目标定的是 <200 MB，**没做到**。原因很直接——WebView2 和浏览器共用同一个 Chromium 内核，省的是安装体积和启动开销，不是运行时内存。

对比参考（同量级，不是精确测量）：浏览器开同一个页面约 300–400 MB，Electron 壳通常 400–600 MB。

## 还能怎么省

如果目标机器内存真的很紧，按收益排序：

1. **关掉背景模糊**——`style.css` 里的 `backdrop-filter` 是合成层大户，去掉能省几十 MB
2. **不加载 Google Fonts**——`index.html` 里的 Inter 字体 CDN 可以去掉，改用系统字体
3. **关动画**——`prefers-reduced-motion` 已有支持，加个开关强制开启
4. **这些可以做成「轻量模式」**，而不是默认

## 已知限制

- 只编译了 x64（`WebView2Loader.dll` 取自 `runtimes/win-x64`）。ARM64 需要换对应的 loader。
- 没有做单文件打包（需要 ILMerge 或 Costura），所以发布时要带 3 个 DLL。
- 没有做安装程序 / 开机自启。
