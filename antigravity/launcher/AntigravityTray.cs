using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

namespace AntigravitySkin {
    internal static class NativeMethods {
        public const int SW_HIDE = 0;
        public const int SW_SHOWNORMAL = 1;
        public const int SW_SHOWMAXIMIZED = 3;
        public const int SW_SHOW = 5;
        public const int SW_RESTORE = 9;
        public const uint WM_CLOSE = 0x0010;
        public const uint GW_OWNER = 4;
        public const int GWL_STYLE = -16;
        public const int WS_CHILD = 0x40000000;
        public const int WS_CAPTION = 0x00C00000;
        public const int WS_THICKFRAME = 0x00040000;

        public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

        [DllImport("user32.dll")]
        public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

        [DllImport("user32.dll")]
        public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

        [DllImport("user32.dll")]
        public static extern bool IsWindow(IntPtr hWnd);

        [DllImport("user32.dll")]
        public static extern bool IsWindowVisible(IntPtr hWnd);

        [DllImport("user32.dll")]
        public static extern bool IsIconic(IntPtr hWnd);

        [DllImport("user32.dll")]
        public static extern bool IsZoomed(IntPtr hWnd);

        [DllImport("user32.dll")]
        public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

        [DllImport("user32.dll")]
        public static extern bool SetForegroundWindow(IntPtr hWnd);

        [DllImport("user32.dll")]
        public static extern bool BringWindowToTop(IntPtr hWnd);

        [DllImport("user32.dll")]
        public static extern IntPtr GetForegroundWindow();

        [DllImport("user32.dll")]
        public static extern IntPtr GetWindow(IntPtr hWnd, uint uCmd);

        [DllImport("user32.dll", SetLastError = true)]
        public static extern int GetWindowLong(IntPtr hWnd, int nIndex);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        public static extern int GetClassName(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        public static extern int GetWindowTextLength(IntPtr hWnd);

        [DllImport("user32.dll")]
        public static extern bool PostMessage(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);

        [DllImport("user32.dll")]
        public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);

        [DllImport("kernel32.dll")]
        public static extern uint GetCurrentThreadId();
    }

    internal sealed class TrayAppContext : ApplicationContext {
        private readonly int _targetPid;
        private readonly int _sidecarPort;
        private readonly string _exePath;
        private readonly NotifyIcon _notifyIcon;
        private readonly ToolStripMenuItem _toggleVisibleItem;
        private readonly ToolStripMenuItem _closeToTrayItem;
        private readonly System.Windows.Forms.Timer _watchTimer;
        private readonly SynchronizationContext _uiCtx;
        private readonly object _outLock = new object();

        private IntPtr _cachedHwnd = IntPtr.Zero;
        private bool _wasMaximized = false;
        private bool _isHiddenByTray = false;
        private bool _closeToTrayEnabled = true;
        private bool _balloonShown = false;
        private bool _quitting = false;
        private bool _hostQuitRequested = false;

        public TrayAppContext(int targetPid, int sidecarPort, string exePath, bool initialEnabled) {
            _targetPid = targetPid;
            _sidecarPort = sidecarPort;
            _exePath = exePath ?? "";
            _closeToTrayEnabled = initialEnabled;
            _uiCtx = SynchronizationContext.Current ?? new WindowsFormsSynchronizationContext();

            _cachedHwnd = ResolveMainWindow();

            var menu = new ContextMenuStrip();
            menu.ShowImageMargin = true;

            _toggleVisibleItem = new ToolStripMenuItem("隐藏到托盘");
            _toggleVisibleItem.Font = new Font(_toggleVisibleItem.Font, FontStyle.Bold);
            _toggleVisibleItem.Click += (s, e) => ToggleWindowVisibility();

            var openControlItem = new ToolStripMenuItem("打开皮肤控制台");
            openControlItem.Click += (s, e) => OpenControlPanel();

            _closeToTrayItem = new ToolStripMenuItem("点击关闭按钮时缩到托盘");
            _closeToTrayItem.Checked = _closeToTrayEnabled;
            _closeToTrayItem.Click += (s, e) => {
                _closeToTrayEnabled = !_closeToTrayEnabled;
                _closeToTrayItem.Checked = _closeToTrayEnabled;
                EmitJson("{\"event\":\"toggle_enabled\",\"enabled\":" + (_closeToTrayEnabled ? "true" : "false") + "}");
            };

            var quitItem = new ToolStripMenuItem("退出 Antigravity");
            quitItem.Click += (s, e) => RequestQuitHost();

            menu.Items.Add(_toggleVisibleItem);
            menu.Items.Add(openControlItem);
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add(_closeToTrayItem);
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add(quitItem);
            menu.Opening += (s, e) => UpdateMenuLabels();

            _notifyIcon = new NotifyIcon {
                Icon = LoadAppIcon(_exePath),
                Text = "Antigravity（点击恢复/隐藏）",
                ContextMenuStrip = menu,
                Visible = true
            };
            _notifyIcon.MouseUp += (s, e) => {
                if (e.Button == MouseButtons.Left) {
                    HandleLeftClick();
                }
            };
            _notifyIcon.BalloonTipClicked += (s, e) => RestoreWindow();

            _watchTimer = new System.Windows.Forms.Timer { Interval = 1800 };
            _watchTimer.Tick += (s, e) => CheckHostAlive();
            _watchTimer.Start();

            StartCommandReader();

            EmitJson("{\"event\":\"ready\",\"pid\":" + _targetPid + ",\"hwnd\":" + _cachedHwnd.ToInt64() + "}");
        }

        private static Icon LoadAppIcon(string exePath) {
            try {
                if (!string.IsNullOrEmpty(exePath) && File.Exists(exePath)) {
                    Icon extracted = Icon.ExtractAssociatedIcon(exePath);
                    if (extracted != null) return extracted;
                }
            } catch { }
            try {
                string localIco = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "SkinPanel-v2.ico");
                if (File.Exists(localIco)) return new Icon(localIco);
            } catch { }
            return SystemIcons.Application;
        }

        private IntPtr ResolveMainWindow() {
            if (_cachedHwnd != IntPtr.Zero && NativeMethods.IsWindow(_cachedHwnd)) {
                return _cachedHwnd;
            }
            try {
                using (var proc = Process.GetProcessById(_targetPid)) {
                    if (proc.MainWindowHandle != IntPtr.Zero && NativeMethods.IsWindow(proc.MainWindowHandle)) {
                        _cachedHwnd = proc.MainWindowHandle;
                        return _cachedHwnd;
                    }
                }
            } catch {
                return IntPtr.Zero;
            }

            IntPtr found = IntPtr.Zero;
            IntPtr fallback = IntPtr.Zero;
            uint target = (uint)_targetPid;
            NativeMethods.EnumWindows((hWnd, lParam) => {
                uint pid;
                NativeMethods.GetWindowThreadProcessId(hWnd, out pid);
                if (pid != target) return true;
                if (NativeMethods.GetWindow(hWnd, NativeMethods.GW_OWNER) != IntPtr.Zero) return true;
                int style = NativeMethods.GetWindowLong(hWnd, NativeMethods.GWL_STYLE);
                if ((style & NativeMethods.WS_CHILD) != 0) return true;

                var cls = new StringBuilder(128);
                NativeMethods.GetClassName(hWnd, cls, cls.Capacity);
                string className = cls.ToString();
                if (className == "Chrome_WidgetWin_1") {
                    if (NativeMethods.GetWindowTextLength(hWnd) > 0 || (style & NativeMethods.WS_CAPTION) != 0 || (style & NativeMethods.WS_THICKFRAME) != 0) {
                        found = hWnd;
                        return false;
                    }
                    if (fallback == IntPtr.Zero) fallback = hWnd;
                }
                return true;
            }, IntPtr.Zero);

            _cachedHwnd = found != IntPtr.Zero ? found : fallback;
            return _cachedHwnd;
        }

        private void UpdateMenuLabels() {
            IntPtr hwnd = ResolveMainWindow();
            bool visible = hwnd != IntPtr.Zero && NativeMethods.IsWindowVisible(hwnd) && !NativeMethods.IsIconic(hwnd);
            _toggleVisibleItem.Text = visible ? "隐藏到系统托盘" : "显示 Antigravity";
            _closeToTrayItem.Checked = _closeToTrayEnabled;
        }

        private void HandleLeftClick() {
            IntPtr hwnd = ResolveMainWindow();
            if (hwnd == IntPtr.Zero) return;
            if (!NativeMethods.IsWindowVisible(hwnd) || NativeMethods.IsIconic(hwnd)) {
                RestoreWindow();
                return;
            }
            if (NativeMethods.GetForegroundWindow() != hwnd) {
                ForceForeground(hwnd);
                EmitJson("{\"event\":\"shown\",\"hwnd\":" + hwnd.ToInt64() + "}");
                return;
            }
            HideWindow(false);
        }

        private void ToggleWindowVisibility() {
            IntPtr hwnd = ResolveMainWindow();
            if (hwnd == IntPtr.Zero) return;
            if (!NativeMethods.IsWindowVisible(hwnd) || NativeMethods.IsIconic(hwnd)) {
                RestoreWindow();
            } else {
                HideWindow(false);
            }
        }

        private void HideWindow(bool showFirstBalloon) {
            IntPtr hwnd = ResolveMainWindow();
            if (hwnd == IntPtr.Zero) {
                EmitJson("{\"event\":\"error\",\"message\":\"window_not_found\"}");
                return;
            }
            if (NativeMethods.IsWindowVisible(hwnd)) {
                _wasMaximized = NativeMethods.IsZoomed(hwnd);
            }
            NativeMethods.ShowWindow(hwnd, NativeMethods.SW_HIDE);
            _isHiddenByTray = true;
            _notifyIcon.Text = "Antigravity（已最小化到托盘，点击恢复）";
            if (showFirstBalloon && !_balloonShown) {
                _balloonShown = true;
                try {
                    _notifyIcon.ShowBalloonTip(
                        2400,
                        "Antigravity 已最小化到托盘",
                        "点击托盘图标可恢复窗口，右键托盘图标可彻底退出。",
                        ToolTipIcon.Info
                    );
                } catch { }
            }
            EmitJson("{\"event\":\"hidden\",\"hwnd\":" + hwnd.ToInt64() + "}");
        }

        private void RestoreWindow() {
            IntPtr hwnd = ResolveMainWindow();
            if (hwnd == IntPtr.Zero) return;
            if (_wasMaximized) {
                NativeMethods.ShowWindow(hwnd, NativeMethods.SW_SHOWMAXIMIZED);
            } else if (NativeMethods.IsIconic(hwnd)) {
                NativeMethods.ShowWindow(hwnd, NativeMethods.SW_RESTORE);
            } else {
                NativeMethods.ShowWindow(hwnd, NativeMethods.SW_SHOW);
            }
            ForceForeground(hwnd);
            _isHiddenByTray = false;
            _notifyIcon.Text = "Antigravity（点击恢复/隐藏）";
            EmitJson("{\"event\":\"shown\",\"hwnd\":" + hwnd.ToInt64() + "}");
        }

        private static void ForceForeground(IntPtr hwnd) {
            try {
                IntPtr fg = NativeMethods.GetForegroundWindow();
                uint fgPid;
                uint fgThread = fg != IntPtr.Zero ? NativeMethods.GetWindowThreadProcessId(fg, out fgPid) : 0;
                uint curThread = NativeMethods.GetCurrentThreadId();
                if (fgThread != 0 && fgThread != curThread) {
                    NativeMethods.AttachThreadInput(curThread, fgThread, true);
                    NativeMethods.BringWindowToTop(hwnd);
                    NativeMethods.SetForegroundWindow(hwnd);
                    NativeMethods.AttachThreadInput(curThread, fgThread, false);
                } else {
                    NativeMethods.BringWindowToTop(hwnd);
                    NativeMethods.SetForegroundWindow(hwnd);
                }
            } catch {
                NativeMethods.SetForegroundWindow(hwnd);
            }
        }

        private void OpenControlPanel() {
            try {
                if (_sidecarPort > 0) {
                    string url = "http://127.0.0.1:" + _sidecarPort + "/?desktop";
                    string edge = Path.Combine(
                        Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86),
                        @"Microsoft\Edge\Application\msedge.exe"
                    );
                    if (File.Exists(edge)) {
                        Process.Start(edge, "--app=" + url);
                    } else {
                        Process.Start(url);
                    }
                }
            } catch { }
        }

        private void RequestQuitHost() {
            if (_hostQuitRequested) return;
            _hostQuitRequested = true;
            EmitJson("{\"event\":\"quit_requested\"}");

            // Fallback: if sidecar/CDP didn't close the host within 1.5s, send standard WM_CLOSE directly.
            var fallbackTimer = new System.Windows.Forms.Timer { Interval = 1500 };
            fallbackTimer.Tick += (s, e) => {
                fallbackTimer.Stop();
                fallbackTimer.Dispose();
                if (_quitting) return;
                try {
                    using (var proc = Process.GetProcessById(_targetPid)) {
                        if (!proc.HasExited) {
                            IntPtr hwnd = ResolveMainWindow();
                            if (hwnd != IntPtr.Zero) {
                                NativeMethods.PostMessage(hwnd, NativeMethods.WM_CLOSE, IntPtr.Zero, IntPtr.Zero);
                            }
                        }
                    }
                } catch {
                    ShutdownHelper(false);
                }
            };
            fallbackTimer.Start();
        }

        private void CheckHostAlive() {
            if (_quitting) return;
            try {
                using (var proc = Process.GetProcessById(_targetPid)) {
                    if (proc.HasExited) {
                        ShutdownHelper(false);
                        return;
                    }
                }
                if (_cachedHwnd == IntPtr.Zero || !NativeMethods.IsWindow(_cachedHwnd)) {
                    _cachedHwnd = ResolveMainWindow();
                }
            } catch {
                ShutdownHelper(false);
            }
        }

        private void StartCommandReader() {
            var thread = new Thread(() => {
                try {
                    string line;
                    while ((line = Console.ReadLine()) != null) {
                        string trimmed = line.Trim();
                        if (trimmed.Length == 0) continue;
                        _uiCtx.Post(_ => HandleCommand(trimmed), null);
                    }
                } catch { }
                // Stdin closed (sidecar stopped). If host window is hidden, restore it so user is never locked out!
                _uiCtx.Post(_ => ShutdownHelper(!_hostQuitRequested), null);
            });
            thread.IsBackground = true;
            thread.Start();
        }

        private void HandleCommand(string raw) {
            if (_quitting) return;
            if (raw.Contains("\"cmd\":\"hide\"")) {
                bool balloon = raw.Contains("\"balloon\":true");
                HideWindow(balloon);
            } else if (raw.Contains("\"cmd\":\"show\"")) {
                RestoreWindow();
            } else if (raw.Contains("\"cmd\":\"toggle\"")) {
                ToggleWindowVisibility();
            } else if (raw.Contains("\"cmd\":\"set_enabled\"")) {
                _closeToTrayEnabled = raw.Contains("\"enabled\":true");
                _closeToTrayItem.Checked = _closeToTrayEnabled;
            } else if (raw.Contains("\"cmd\":\"status\"")) {
                IntPtr hwnd = ResolveMainWindow();
                bool visible = hwnd != IntPtr.Zero && NativeMethods.IsWindowVisible(hwnd);
                EmitJson("{\"event\":\"status\",\"hwnd\":" + hwnd.ToInt64() + ",\"visible\":" + (visible ? "true" : "false") + ",\"hiddenByTray\":" + (_isHiddenByTray ? "true" : "false") + ",\"enabled\":" + (_closeToTrayEnabled ? "true" : "false") + "}");
            } else if (raw.Contains("\"cmd\":\"quit_helper\"")) {
                bool restore = raw.Contains("\"restore\":true");
                ShutdownHelper(restore);
            }
        }

        private void EmitJson(string json) {
            try {
                lock (_outLock) {
                    Console.WriteLine(json);
                    Console.Out.Flush();
                }
            } catch { }
        }

        private void ShutdownHelper(bool restoreHiddenWindow) {
            if (_quitting) return;
            _quitting = true;
            try { _watchTimer.Stop(); _watchTimer.Dispose(); } catch { }
            if (restoreHiddenWindow && _isHiddenByTray) {
                try {
                    IntPtr hwnd = ResolveMainWindow();
                    if (hwnd != IntPtr.Zero && !NativeMethods.IsWindowVisible(hwnd)) {
                        NativeMethods.ShowWindow(hwnd, _wasMaximized ? NativeMethods.SW_SHOWMAXIMIZED : NativeMethods.SW_SHOW);
                    }
                } catch { }
            }
            try {
                _notifyIcon.Visible = false;
                _notifyIcon.Dispose();
            } catch { }
            ExitThread();
        }
    }

    internal static class Program {
        [STAThread]
        private static void Main(string[] args) {
            int pid = 0;
            int port = 0;
            string exePath = "";
            bool enabled = true;

            for (int i = 0; i < args.Length; i++) {
                if (args[i] == "--pid" && i + 1 < args.Length) int.TryParse(args[++i], out pid);
                else if (args[i] == "--port" && i + 1 < args.Length) int.TryParse(args[++i], out port);
                else if (args[i] == "--exe" && i + 1 < args.Length) exePath = args[++i];
                else if (args[i] == "--disabled") enabled = false;
            }

            if (pid <= 0) {
                try {
                    foreach (var p in Process.GetProcessesByName("Antigravity")) {
                        if (p.MainWindowHandle != IntPtr.Zero) {
                            pid = p.Id;
                            try { exePath = p.MainModule.FileName; } catch { }
                            break;
                        }
                    }
                } catch { }
            }
            if (pid <= 0) return;

            bool createdNew;
            using (var mutex = new Mutex(true, "Local\\AntigravitySkinTray_" + pid, out createdNew)) {
                if (!createdNew) return;
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                Application.Run(new TrayAppContext(pid, port, exePath, enabled));
            }
        }
    }
}
