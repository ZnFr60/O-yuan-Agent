// OyuanDesktop.cs - O-yuan 桌面壳（WinForms + WebView2）
// 设计目标：不把 Chromium 打包进来，直接用系统已装的 WebView2 Runtime，
// 所以内存占用远低于 Electron 壳（实测目标 <200MB）。
// 行为：启动时检测端口 → 没服务就拉起 node → WebView2 打开页面；关窗时清理自己拉起的服务。
using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net.Sockets;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace OyuanDesktop
{
    static class Program
    {
        [STAThread]
        static void Main(string[] args)
        {
            // 高 DPI 下不缩放位图，交给系统按 PerMonitorV2 处理（manifest 里已声明）
            try { SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch { } // DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new MainForm(args));
        }

        [System.Runtime.InteropServices.DllImport("user32.dll", SetLastError = true)]
        private static extern bool SetProcessDpiAwarenessContext(IntPtr dpiContext);
    }

    public class MainForm : Form
    {
        private readonly int _port;
        private WebView2 _web;
        private Process _server;
        private bool _ownedServer;
        private readonly string _root;
        private readonly Label _splash;

        public MainForm(string[] args)
        {
            _port = 3088;
            for (int i = 0; i < args.Length; i++)
            {
                if (args[i] == "--port" && i + 1 < args.Length)
                {
                    int p;
                    if (int.TryParse(args[i + 1], out p) && p > 0) _port = p;
                }
            }

            _root = ResolveRoot();
            Text = "O-yuan · 启原";
            // DPI 感知之后 Form.Width 用物理像素，而 Screen.WorkingArea 返回逻辑像素，
            // 225% 缩放下两者差 2.25 倍，算来算去容易错。直接最大化：任何缩放比下
            // 尺寸都正确，用户也能自己还原/拖拽。
            AutoScaleMode = AutoScaleMode.None;
            WindowState = FormWindowState.Maximized;
            MinimumSize = new Size(720, 520);
            StartPosition = FormStartPosition.CenterScreen;
            BackColor = Color.FromArgb(11, 16, 32);
            // 用嵌入到 exe 的图标（build.ps1 通过 /win32icon 打进去）
            try { Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch { }

            _splash = new Label();
            _splash.Text = "正在启动 O-yuan…";
            _splash.ForeColor = Color.FromArgb(147, 161, 184);
            _splash.BackColor = BackColor;
            _splash.TextAlign = ContentAlignment.MiddleCenter;
            _splash.Dock = DockStyle.Fill;
            _splash.Font = new Font("Microsoft YaHei UI", 11f);
            Controls.Add(_splash);

            _web = new WebView2();
            _web.Dock = DockStyle.Fill;
            _web.Visible = false;
            Controls.Add(_web);

            Shown += async (s, e) => { try { WindowState = FormWindowState.Maximized; } catch { } await BootAsync(); };
            FormClosing += OnClosing;
        }

        private static string ResolveRoot()
        {
            string dir = AppDomain.CurrentDomain.BaseDirectory;
            for (int i = 0; i < 6 && dir != null; i++)
            {
                if (File.Exists(Path.Combine(dir, "package.json"))) return dir;
                DirectoryInfo parent = Directory.GetParent(dir);
                if (parent == null) break;
                dir = parent.FullName;
            }
            return AppDomain.CurrentDomain.BaseDirectory;
        }

        private static bool PortOpen(int port)
        {
            try
            {
                using (var client = new TcpClient())
                {
                    var task = client.ConnectAsync("127.0.0.1", port);
                    if (!task.Wait(400)) return false;
                    return client.Connected;
                }
            }
            catch { return false; }
        }

        private static async Task<bool> WaitPortAsync(int port, int timeoutMs)
        {
            int waited = 0;
            while (waited < timeoutMs)
            {
                if (PortOpen(port)) return true;
                await Task.Delay(400);
                waited += 400;
            }
            return false;
        }

        private void StartServer()
        {
            try
            {
                var psi = new ProcessStartInfo();
                psi.FileName = "node";
                psi.Arguments = "src/js/server.js --port " + _port;
                psi.WorkingDirectory = _root;
                psi.UseShellExecute = false;
                psi.CreateNoWindow = true;
                psi.RedirectStandardOutput = true;
                psi.RedirectStandardError = true;
                _server = Process.Start(psi);
                _ownedServer = true;
                if (_server != null)
                {
                    _server.OutputDataReceived += (s, a) => { };
                    _server.BeginOutputReadLine();
                    _server.BeginErrorReadLine();
                }
            }
            catch (Exception ex)
            {
                ShowError("无法启动 node 服务：" + ex.Message + "\r\n\r\n请确认 node 已加入 PATH，或手动在项目目录运行：\r\n  node src/js/server.js");
            }
        }

        private async Task BootAsync()
        {
            try
            {
                string userData = Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                    "O-yuan", "WebView2");
                Directory.CreateDirectory(userData);
                // 省内存的启动参数：关掉 GPU 合成与后台特性。对纯 HTML/JS 界面没有可见损失，
                // 但能少起几个渲染进程。
                var options = new CoreWebView2EnvironmentOptions(
                    "--disable-gpu --disable-gpu-compositing --disable-software-rasterizer " +
                    "--in-process-gpu --disable-background-timer-throttling=false " +
                    "--disable-features=Translate,BackForwardCache,msEdgeTrackingPrevention");
                CoreWebView2Environment env = await CoreWebView2Environment.CreateAsync(null, userData, options);
                await _web.EnsureCoreWebView2Async(env);

                if (!PortOpen(_port))
                {
                    _splash.Text = "正在启动本地服务…";
                    StartServer();
                    bool ready = await WaitPortAsync(_port, 25000);
                    if (!ready)
                    {
                        ShowError("服务启动超时（25s）。\r\n\r\n请在项目目录手动执行：node src/js/server.js 看报错。");
                        return;
                    }
                }

                _splash.Visible = false;
                _web.Visible = true;
                _web.CoreWebView2.Navigate("http://127.0.0.1:" + _port + "/?lite=1");
            }
            catch (Exception ex)
            {
                ShowError("WebView2 初始化失败：" + ex.Message +
                    "\r\n\r\n需要 WebView2 Runtime（Win10/11 通常已自带）。\r\n下载：https://developer.microsoft.com/microsoft-edge/webview2/");
            }
        }

        private void ShowError(string message)
        {
            _splash.Visible = true;
            _web.Visible = false;
            _splash.Text = message;
            _splash.Font = new Font("Microsoft YaHei UI", 10f);
            _splash.ForeColor = Color.FromArgb(248, 113, 113);
        }

        private void OnClosing(object sender, FormClosingEventArgs e)
        {
            try
            {
                if (_ownedServer && _server != null && !_server.HasExited)
                {
                    _server.Kill();
                    _server.WaitForExit(3000);
                }
            }
            catch { }
        }
    }
}
