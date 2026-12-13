using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using System.Windows.Forms;

internal static class Program
{
    [STAThread]
    static void Main(string[] args)
    {
        ApplicationConfiguration.Initialize();
        Application.Run(new MuseForm(args.Contains("--local-test")));
    }
}

sealed class MuseForm : Form
{
    // Keep the original 352-unit input grid so existing paired clients still work.
    const int W = 800, H = 352, SharedHeight = 424;
    readonly WebView2 view = new() { Dock = DockStyle.Fill };
    readonly Button share = new() { Text = "Share with Car Thing", Width = 190, Dock = DockStyle.Right, Enabled = false };
    readonly Label status = new() { Dock = DockStyle.Fill, TextAlign = ContentAlignment.MiddleLeft, Padding = new Padding(12, 0, 4, 0) };
    readonly StreamWriter output = new(Console.OpenStandardOutput(), new UTF8Encoding(false)) { AutoFlush = true };
    readonly bool localTest;
    readonly NotifyIcon tray = new() { Text = "Muse · Private" };
    readonly ContextMenuStrip menu = new();
    readonly ToolStripMenuItem stop = new("Stop sharing");
    readonly System.Windows.Forms.Timer timer = new() { Interval = 600 };
    bool connected, sharing, capturing, loading = true;
    long epoch, revision, waiting;
    string lastFrame = "";
    Point cursor = new(W / 2, H / 2);
    int burst;
    static readonly string profile = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "RelayDeck", "MuseWebView");

    public MuseForm(bool test)
    {
        localTest = test;
        Text = "Muse · Car Thing";
        AutoScaleMode = AutoScaleMode.None;
        ClientSize = new Size(W, 620 + 52);
        ShowInTaskbar = false;
        FormBorderStyle = FormBorderStyle.FixedToolWindow;
        MinimizeBox = true;
        MaximizeBox = false;
        StartPosition = FormStartPosition.CenterScreen;
        if (test)
        {
            StartPosition = FormStartPosition.Manual;
            Location = new Point(SystemInformation.VirtualScreen.Left - Width - 100, 0);
        }
        menu.Items.Add("Open Muse", null, (_, _) => ShowViewer());
        stop.Click += (_, _) => SetSharing(false);
        stop.Enabled = false;
        menu.Items.Add(stop);
        menu.Items.Add("Exit Muse", null, (_, _) => Close());
        tray.ContextMenuStrip = menu;
        tray.DoubleClick += (_, _) => ShowViewer();
        if (!test)
        {
            tray.Icon = TrayIcon();
            tray.Visible = true;
        }
        var top = new Panel { Dock = DockStyle.Top, Height = 52, Padding = new Padding(0, 6, 8, 6) };
        var hide = new Button { Text = "Hide to tray", Width = 112, Dock = DockStyle.Right };
        hide.Click += (_, _) => Hide();
        top.Controls.Add(status); top.Controls.Add(hide); top.Controls.Add(share);
        Controls.Add(view); Controls.Add(top);
        status.Text = "Opening Muse on this PC…";
        share.Click += (_, _) => SetSharing(!sharing);
        timer.Tick += async (_, _) => await CaptureFrame();
        Resize += (_, _) =>
        {
            if (WindowState != FormWindowState.Minimized) return;
            Hide();
            WindowState = FormWindowState.Normal;
        };
        Shown += async (_, _) => await Start();
        FormClosed += (_, _) =>
        {
            timer.Dispose();
            tray.Visible = false;
            tray.Icon?.Dispose();
            tray.Dispose();
            menu.Dispose();
            view.Dispose();
        };
    }

    [DllImport("user32.dll")] static extern bool DestroyIcon(IntPtr icon);
    static Icon TrayIcon()
    {
        using var image = new Bitmap(32, 32);
        using var canvas = Graphics.FromImage(image);
        canvas.SmoothingMode = System.Drawing.Drawing2D.SmoothingMode.AntiAlias;
        using var background = new SolidBrush(Color.FromArgb(18, 31, 47));
        canvas.FillEllipse(background, 0, 0, 32, 32);
        using var mint = new Pen(Color.FromArgb(113, 245, 199), 3.5f);
        canvas.DrawLines(mint, new Point[] { new(8, 24), new(8, 9), new(16, 18), new(24, 9), new(24, 24) });
        var handle = image.GetHicon();
        try { using var icon = Icon.FromHandle(handle); return (Icon)icon.Clone(); }
        finally { DestroyIcon(handle); }
    }

    protected override bool ShowWithoutActivation => localTest;

    void ShowViewer()
    {
        Show();
        if (!localTest) Activate();
    }

    bool Eligible()
    {
        if (loading || view.CoreWebView2 == null) return false;
        if (localTest) return view.Source?.Scheme == "about";
        var u = view.Source;
        if (u == null || u.Scheme != "https" || u.Host != "muse.ai" || !u.IsDefaultPort) return false;
        return !new[] { "login", "signin", "sign-in", "oauth", "authorize", "challenge", "checkpoint", "recover", "signup", "account", "auth/" }
            .Any(x => u.AbsolutePath.Contains(x, StringComparison.OrdinalIgnoreCase));
    }

    void Publish(object data)
    {
        try { output.WriteLine(JsonSerializer.Serialize(data)); }
        catch (IOException) { Close(); }
    }

    void Notify()
    {
        share.Enabled = sharing || Eligible();
        Text = "Muse · Car Thing   |   " + (view.Source?.Host ?? "Private");
        if (WindowState == FormWindowState.Normal && ClientSize.Height != (sharing ? SharedHeight : 620) + 52)
            ClientSize = new Size(W, (sharing ? SharedHeight : 620) + 52);
        share.Text = sharing ? "Stop sharing" : "Share with Car Thing";
        stop.Enabled = sharing;
        tray.Text = sharing ? (connected ? "Muse · Sharing with Car Thing" : "Muse · Sharing paused") : "Muse · Private";
        status.Text = sharing ? (connected ? "Sharing Muse only  ·  Touch and typing enabled" : "Ready  ·  Open Muse on the Car Thing")
            : Eligible() ? "Private  ·  Share only when your chat is visible." : "Private  ·  Finish signing in on this PC.";
        Publish(new { kind = "state", shared = sharing, connected, epoch });
    }

    void SetSharing(bool enable)
    {
        sharing = enable && Eligible();
        // Ask Muse to lay out at about 711 CSS pixels so its responsive view
        // has larger text on the panel. The private login keeps normal sizing.
        if (view.CoreWebView2 != null) view.ZoomFactor = (sharing ? 1.125 : 1.0) * 96.0 / DeviceDpi;
        epoch++; waiting = 0; lastFrame = "";
        if (connected && sharing) timer.Start(); else timer.Stop();
        Notify();
        if (sharing) Hide();
        if (connected && sharing) RefreshSoon();
    }

    async Task Start()
    {
        try
        {
            var path = localTest ? Path.Combine(Path.GetTempPath(), "CarThing-Muse-LocalTest") : profile;
            var env = await CoreWebView2Environment.CreateAsync(null, path);
            await view.EnsureCoreWebView2Async(env);
            var core = view.CoreWebView2;
            core.Settings.AreDevToolsEnabled = false;
            core.Settings.IsWebMessageEnabled = false;
            core.Settings.IsPasswordAutosaveEnabled = false;
            core.Settings.IsGeneralAutofillEnabled = false;
            core.Settings.IsStatusBarEnabled = false;
            core.Settings.IsZoomControlEnabled = false;
            core.Settings.AreDefaultContextMenusEnabled = false;
            core.NavigationStarting += (_, e) =>
            {
                if (!localTest && !e.Uri.StartsWith("https://", StringComparison.OrdinalIgnoreCase)) { e.Cancel = true; return; }
                loading = true; SetSharing(false);
            };
            core.SourceChanged += (_, _) => { if (sharing && !Eligible()) SetSharing(false); else Notify(); };
            core.NavigationCompleted += async (_, e) =>
            {
                loading = !e.IsSuccess; Notify();
                if (localTest && e.IsSuccess) await CheckLocally();
            };
            core.ProcessFailed += (_, _) => { loading = true; SetSharing(false); };
            core.NewWindowRequested += async (_, e) =>
            {
                // Sign-in dialogs stay on the PC and never enter the display stream.
                SetSharing(false);
                var deferred = e.GetDeferral();
                try
                {
                    if (!e.IsUserInitiated) { e.Handled = true; return; }
                    var popup = new Form { Text = "Muse · Private sign-in", ClientSize = new Size(620, 760), StartPosition = FormStartPosition.CenterParent };
                    var browser = new WebView2 { Dock = DockStyle.Fill };
                    popup.Controls.Add(browser); popup.Show(this);
                    await browser.EnsureCoreWebView2Async(env);
                    browser.CoreWebView2.WindowCloseRequested += (_, _) => popup.Close();
                    browser.CoreWebView2.SourceChanged += (_, _) =>
                    {
                        popup.Text = "Private · " + (browser.Source?.Host ?? "Sign in");
                    };
                    e.NewWindow = browser.CoreWebView2; e.Handled = true;
                }
                catch { e.Handled = true; }
                finally { deferred.Complete(); }
            };
            core.PermissionRequested += (_, e) => { if (sharing) SetSharing(false); };
            core.DownloadStarting += (_, e) => { if (sharing) SetSharing(false); };
            core.ContainsFullScreenElementChanged += (_, _) => { if (sharing) SetSharing(false); };
            view.ZoomFactor = 96.0 / DeviceDpi;
            if (localTest)
            {
                // Local input test uses no network, credentials or user profile.
                core.NavigateToString("""
                    <body style="margin:0;background:white" onscroll="document.title='scrolled'">
                    <input style="width:360px;height:80px;font-size:28px"
                      oninput="document.title=this.value;document.body.style.background='blue'"
                      onclick="document.title='clicked'"><div style="height:1600px"></div></body>
                    """);
                return;
            }
            _ = Commands();
            core.Navigate("https://muse.ai/");
        }
        catch (Exception ex) { Publish(new { kind = "failed", reason = ex.GetType().Name }); Close(); }
    }

    async Task Commands()
    {
        using var reader = new StreamReader(Console.OpenStandardInput(), Encoding.UTF8);
        try
        {
            while (!IsDisposed)
            {
                var line = await Task.Run(() => reader.ReadLine());
                if (line == null) break;
                if (line.Length > 12000) continue;
                try { using var doc = JsonDocument.Parse(line); Command(doc.RootElement); }
                catch (Exception e) when (e is JsonException or InvalidOperationException or KeyNotFoundException or FormatException) { }
            }
        }
        catch (IOException) { }
        if (!IsDisposed) Close();
    }

    void Command(JsonElement msg)
    {
        var op = msg.GetProperty("action").GetString();
        if (op == "join" || op == "leave")
        {
            connected = op == "join";
            epoch++; waiting = 0; lastFrame = "";
            if (connected && sharing) { timer.Start(); RefreshSoon(); } else timer.Stop();
            Notify(); return;
        }
        if (op == "show")
        {
            ShowViewer(); return;
        }
        if (!connected || !sharing || !Eligible() || msg.GetProperty("epoch").GetInt64() != epoch) return;
        if (op == "ack") { if (msg.GetProperty("rev").GetInt64() == waiting) waiting = 0; return; }
        if (op == "tap")
        {
            var x = msg.GetProperty("x").GetInt32(); var y = msg.GetProperty("y").GetInt32();
            if (x < 0 || x >= W || y < 0 || y >= H || msg.GetProperty("rev").GetInt64() != revision) { lastFrame = ""; return; }
            cursor = new Point(x, y); ClickAt(cursor);
        }
        else if (op == "wheel") _ = Wheel(Math.Clamp(msg.GetProperty("delta").GetInt32(), -5, 5));
        else if (op == "insert")
        {
            var s = msg.GetProperty("text").GetString();
            if (string.IsNullOrWhiteSpace(s) || s.Length > 1200) return;
            if (Insert(s)) Publish(new { kind = "inserted", id = msg.GetProperty("id").GetString(), epoch });
        }
        RefreshSoon();
    }

    void RefreshSoon() { burst = 5; timer.Interval = 180; }

    async Task CaptureFrame()
    {
        if (capturing || waiting != 0 || !connected || !sharing || !Eligible()) return;
        var ticket = epoch; capturing = true;
        try
        {
            using var ms = new MemoryStream();
            await view.CoreWebView2.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Jpeg, ms);
            if (ticket != epoch || !connected || !sharing || !Eligible() || ms.Length > 400000) return;
            string frame = Convert.ToBase64String(ms.GetBuffer(), 0, (int)ms.Length);
            if (frame != lastFrame) { lastFrame = frame; revision++; waiting = revision; Publish(new { kind = "view", epoch, rev = revision, frame }); }
            timer.Interval = burst > 0 ? 200 : 800;
            if (burst > 0) burst--;
        }
        catch { SetSharing(false); }
        finally { capturing = false; }
    }

    [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr parent, EnumProc cb, IntPtr data);
    delegate bool EnumProc(IntPtr hwnd, IntPtr data);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder name, int len);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool PostMessage(IntPtr h, uint msg, IntPtr a, IntPtr b);
    IntPtr Renderer()
    {
        IntPtr result = IntPtr.Zero;
        EnumChildWindows(view.Handle, (h, _) =>
        {
            var name = new StringBuilder(100); GetClassName(h, name, name.Capacity);
            if (name.ToString() == "Chrome_RenderWidgetHostHWND") { result = h; return false; }
            return true;
        }, IntPtr.Zero);
        return result;
    }
    static IntPtr Coords(Point p) => new((p.X & 65535) | (p.Y << 16));
    Point ScaleToView(Point p) => new(p.X * view.ClientSize.Width / W, (int)Math.Round(p.Y * (view.ClientSize.Height - 1.0) / (H - 1)));
    void ClickAt(Point p)
    {
        var h = Renderer(); if (h == IntPtr.Zero) return;
        var at = Coords(ScaleToView(p));
        PostMessage(h, 0x200, 0, at); PostMessage(h, 0x201, 1, at); PostMessage(h, 0x202, 0, at);
    }
    async Task Wheel(int delta)
    {
        // A hidden HWND has no screen wheel target. Send only the paired dial
        // input to this WebView, in CSS pixels, without moving the PC pointer.
        var ticket = epoch;
        try
        {
            var pt = ScaleToView(cursor);
            var scale = view.ZoomFactor * DeviceDpi / 96.0;
            await view.CoreWebView2.CallDevToolsProtocolMethodAsync("Input.dispatchMouseEvent",
                JsonSerializer.Serialize(new { type = "mouseWheel", x = pt.X / scale, y = pt.Y / scale,
                    deltaX = 0, deltaY = 120 * delta }));
        }
        catch (Exception e) when (e is COMException or InvalidOperationException or ArgumentException)
        {
            if (!IsDisposed && epoch == ticket) SetSharing(false);
        }
    }
    bool Insert(string text)
    {
        var h = Renderer(); if (h == IntPtr.Zero) return false;
        foreach (char c in text) if (!PostMessage(h, 0x102, (IntPtr)(char.IsControl(c) ? ' ' : c), 1)) return false;
        return true;
    }

    async Task CheckLocally()
    {
        await Task.Delay(650);
        connected = true;
        SetSharing(true);
        timer.Stop();
        bool hidden = !ShowInTaskbar && !Visible;
        await Task.Delay(400);
        await CaptureFrame();
        bool rendered = Pixel().R > 220;
        ClickAt(new Point(55, 40));
        await Task.Delay(250);
        bool clicked = TextForTest() == "clicked";
        bool corners = ScaleToView(new Point(0,0)) == Point.Empty && ScaleToView(new Point(W-1,H-1))==new Point(W-1,SharedHeight-1);
        Insert("CarThing");
        await Task.Delay(350);
        bool typed = TextForTest() == "CarThing";
        waiting = 0;
        await CaptureFrame();
        var color = Pixel();
        bool updated = color.B > 220 && color.R < 30;
        cursor = new Point(55, 40);
        await Wheel(2);
        await Task.Delay(500);
        bool scrolled = TextForTest() == "scrolled";
        Command(JsonSerializer.SerializeToElement(new { action = "leave" }));
        bool paused = !timer.Enabled && !connected && sharing;
        Command(JsonSerializer.SerializeToElement(new { action = "join" }));
        bool resumed = timer.Enabled && connected && sharing && waiting == 0;
        var size = view.ClientSize;
        ShowViewer();
        bool restored = Visible && !ShowInTaskbar && sharing;
        Hide();
        stop.PerformClick();
        bool privacy = !sharing && !timer.Enabled && lastFrame == "";
        Publish(new { kind = "test", hidden, clicked, typed, corners, rendered, updated, scrolled, paused, resumed, restored, privacy, size.Width, size.Height });
        Environment.ExitCode = hidden && clicked && typed && corners && rendered && updated && scrolled && paused && resumed && restored && privacy ? 0 : 1;
        Close();
        string TextForTest() => localTest ? view.CoreWebView2.DocumentTitle : "";
        Color Pixel()
        {
            if (lastFrame.Length == 0) return Color.Empty;
            using var stream = new MemoryStream(Convert.FromBase64String(lastFrame));
            using var bitmap = new Bitmap(stream);
            return bitmap.GetPixel(bitmap.Width / 2, bitmap.Height / 2);
        }
    }
}
