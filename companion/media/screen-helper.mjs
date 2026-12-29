// The screen helper's C# source, compiled by Windows PowerShell for each viewer (see screen.mjs).

// Screen sharing (Windows): one helper process per viewer, Windows PowerShell compiling this C# with Add-Type (no install,
// no npm dependency). It captures one monitor (with the cursor), scales it to the viewer's width, and writes only the changed
// rectangle as a JPEG, one per frame credit the companion grants, so a slow link gets fewer frames instead of a growing queue.
// stdout: [u32 LE length][type][payload]; type 1 = u16 LE x,y,w,h,frameWidth,frameHeight + JPEG, type 2 = JSON text:
//   monitors {list:[{w,h,primary}],current} | status {text} (capture trouble; '' when it's gone)
//   | desktop {state: normal|locked|secure|saver} (the sign-in, lock or administrator-prompt screen Windows keeps from apps)
//   | focus {id,app,title,blocked,reason,monitor,x,y,w,h} (the window keys go to; id 0: none) | dropped {what,reason,app,title,id,detail}
//   | cursor {x,y,on,m[,cx,cy]} (0..1 across the shared monitor; m: the monitor it is on; cx,cy: the text caret)
//   | clipboard {op,text,truncated,ok,error} | windows {list:[{id,app,title,blocked,active,min,monitor}]} | window {op,id,ok,text}.
// stdin: one command per line (see screenCommands); EOF releases every key and button it holds down, then exits.
//
// Why input can stop reaching the PC: Windows (User Interface Privilege Isolation) silently discards injected input aimed at
// a window of a process that runs with higher privileges than this helper: an app running as administrator, a protected
// process such as an antivirus's own window (Kaspersky's prompts), or the secure desktop. SendInput still reports success,
// so every press is checked against the window it goes to: dropped input is reported (blocked: the phone says what and why),
// and a release Windows dropped (Ctrl let go while such a window was in front) is sent again once it can arrive, so no key
// or button stays held down on the PC and control comes back by itself when that window goes.
export const SCREEN_HELPER=String.raw`using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

public static class OmpScreenHelper {
  [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx, dy; public uint data, flags, time; public IntPtr extra; }
  [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort vk, scan; public uint flags, time; public IntPtr extra; }
  [StructLayout(LayoutKind.Explicit)] struct UNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public UNION u; }
  [StructLayout(LayoutKind.Sequential)] struct POINT { public int x, y; }
  [StructLayout(LayoutKind.Sequential)] struct RECT { public int l, t, r, b; }
  [StructLayout(LayoutKind.Sequential)] struct MONITORINFO { public int size; public RECT monitor, work; public uint flags; }
  [StructLayout(LayoutKind.Sequential)] struct GUITHREADINFO { public int size; public uint flags; public IntPtr active, focus, capture, menuOwner, moveSize, caret; public RECT caretRect; }
  [StructLayout(LayoutKind.Sequential)] struct CURSORINFO { public int size, flags; public IntPtr cursor; public POINT pos; }
  [StructLayout(LayoutKind.Sequential)] struct ICONINFO { public bool icon; public int hotX, hotY; public IntPtr mask, color; }
  delegate bool MonitorProc(IntPtr monitor, IntPtr hdc, IntPtr rect, IntPtr data);
  delegate bool WindowProc(IntPtr hwnd, IntPtr data);
  [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr value);
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint count, INPUT[] inputs, int size);
  [DllImport("user32.dll")] static extern bool GetCursorInfo(ref CURSORINFO info);
  [DllImport("user32.dll")] static extern bool GetIconInfo(IntPtr icon, out ICONINFO info);
  [DllImport("user32.dll")] static extern bool DrawIconEx(IntPtr hdc, int x, int y, IntPtr icon, int w, int h, int step, IntPtr brush, int flags);
  [DllImport("user32.dll")] static extern uint MapVirtualKey(uint code, uint type);
  [DllImport("user32.dll")] static extern int GetSystemMetrics(int index);
  [DllImport("user32.dll")] static extern bool EnumDisplayMonitors(IntPtr hdc, IntPtr clip, MonitorProc proc, IntPtr data);
  [DllImport("user32.dll")] static extern bool GetMonitorInfo(IntPtr monitor, ref MONITORINFO info);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(POINT p);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr hwnd, uint flags);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr hwnd, StringBuilder text, int max);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr hwnd, StringBuilder name, int max);
  [DllImport("user32.dll")] static extern bool IsWindow(IntPtr hwnd);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hwnd);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hwnd, out RECT rect);
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr hwnd, uint cmd);
  [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr hwnd, int index);
  [DllImport("user32.dll")] static extern bool EnumWindows(WindowProc proc, IntPtr data);
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hwnd);
  [DllImport("user32.dll")] static extern void SwitchToThisWindow(IntPtr hwnd, bool altTab);
  [DllImport("user32.dll")] static extern bool ShowWindowAsync(IntPtr hwnd, int cmd);
  [DllImport("user32.dll", SetLastError = true)] static extern bool PostMessage(IntPtr hwnd, uint msg, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] static extern bool GetGUIThreadInfo(uint thread, ref GUITHREADINFO info);
  [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr hwnd, ref POINT p);
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern bool GetCursorPos(out POINT p);
  [DllImport("user32.dll")] static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
  [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr desk);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool GetUserObjectInformation(IntPtr obj, int index, StringBuilder info, int length, out int needed);
  [DllImport("user32.dll")] static extern uint GetClipboardSequenceNumber();
  [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr obj);
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool QueryFullProcessImageName(IntPtr process, uint flags, StringBuilder name, ref int size);
  [DllImport("kernel32.dll")] static extern bool GetProcessInformation(IntPtr process, int cls, out uint info, int size);
  [DllImport("advapi32.dll")] static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
  [DllImport("advapi32.dll")] static extern bool GetTokenInformation(IntPtr token, int cls, IntPtr info, int length, out int needed);
  [DllImport("advapi32.dll")] static extern IntPtr GetSidSubAuthorityCount(IntPtr sid);
  [DllImport("advapi32.dll")] static extern IntPtr GetSidSubAuthority(IntPtr sid, uint index);
  [DllImport("wtsapi32.dll")] static extern bool WTSQuerySessionInformationW(IntPtr server, int session, int cls, out IntPtr buffer, out int bytes);
  [DllImport("wtsapi32.dll")] static extern void WTSFreeMemory(IntPtr memory);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr hwnd, int attr, out int value, int size);
  [DllImport("oleacc.dll")] static extern int AccessibleObjectFromWindow(IntPtr hwnd, uint id, ref Guid iid, [MarshalAs(UnmanagedType.Interface)] out object obj);

  class Proc { public string app, reason; public long at; }
  // reason: null when input reaches the window; "elevated" (runs as administrator or another account), "protected" (a
  // protected process, which also refuses input from apps running as administrator), "secure" or "locked" (Windows' own screens).
  class Target { public IntPtr hwnd; public string app, title, reason; public bool Blocked { get { return reason != null; } } }

  static readonly object gate = new object(), inputGate = new object();
  static readonly Stopwatch clock = Stopwatch.StartNew();
  static readonly string[] desks = { "normal", "locked", "secure", "saver" };
  static Stream output;
  static volatile bool outputGone, quit, armed, trackCaret, clipWatch;
  static int credits, monitor = -1, primary, maxWidth = 1280, quality = 60, ownIntegrity = 0x2000, lastError, deskState;
  static long lastCommand, deskAt = -1000, caretAt = -1000;
  static bool full = true, caretOk;
  static POINT caretPos;
  static uint clipSeq;
  static string clipSent;
  static Rectangle[] screens = new Rectangle[0];
  static readonly HashSet<int> keysDown = new HashSet<int>(), keysDelivered = new HashSet<int>(), pendingUp = new HashSet<int>();
  static readonly bool[] buttonsDown = new bool[3], buttonsDelivered = new bool[3], pendingButton = new bool[3];
  static readonly uint[] buttonFlags = { 2, 0x20, 8 };
  static readonly Dictionary<uint, Proc> procs = new Dictionary<uint, Proc>();
  static readonly Dictionary<string, long> droppedAt = new Dictionary<string, long>();

  public static void Run() {
    // Physical pixels on scaled displays, for capture bounds, cursor position and input coordinates alike.
    try { if (!SetProcessDpiAwarenessContext(new IntPtr(-4))) SetProcessDPIAware(); } catch (EntryPointNotFoundException) { SetProcessDPIAware(); }
    output = Console.OpenStandardOutput();
    int own = Integrity(GetCurrentProcess());
    if (own > 0) ownIntegrity = own;
    LoadScreens();
    new Thread(CaptureLoop) { IsBackground = true }.Start();
    new Thread(Watch) { IsBackground = true }.Start();
    ReadCommands();
  }

  // ---------- monitors ----------
  // Read fresh from Windows every time (Screen.AllScreens caches): a monitor plugged in, a resolution or scale change
  // mid-session keeps pointer positions on the right pixels.
  static Rectangle[] EnumScreens(out int prim) {
    var list = new List<Rectangle>(); int p = 0;
    MonitorProc proc = (h, dc, r, d) => {
      var mi = new MONITORINFO(); mi.size = Marshal.SizeOf(typeof(MONITORINFO));
      if (GetMonitorInfo(h, ref mi)) { if ((mi.flags & 1) != 0) p = list.Count; list.Add(Rectangle.FromLTRB(mi.monitor.l, mi.monitor.t, mi.monitor.r, mi.monitor.b)); }
      return true;
    };
    EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, proc, IntPtr.Zero);
    GC.KeepAlive(proc);
    if (list.Count == 0) { list.Add(Screen.PrimaryScreen.Bounds); p = 0; }
    prim = p;
    return list.ToArray();
  }

  // True when the layout changed; the next frame is then a full one.
  static bool LoadScreens() {
    int prim; var all = EnumScreens(out prim);
    lock (gate) {
      bool same = all.Length == screens.Length && prim == primary;
      for (int i = 0; same && i < all.Length; i++) same = all[i] == screens[i];
      screens = all; primary = prim;
      if (monitor < 0 || monitor >= screens.Length) monitor = primary;
      if (!same) { full = true; Monitor.PulseAll(gate); }
      return !same;
    }
  }

  static void EmitMonitors() {
    var list = new StringBuilder("{\"t\":\"monitors\",\"list\":[");
    lock (gate) {
      for (int i = 0; i < screens.Length; i++) list.Append(i > 0 ? "," : "").Append("{\"w\":").Append(I(screens[i].Width)).Append(",\"h\":").Append(I(screens[i].Height)).Append(",\"primary\":").Append(B(i == primary)).Append("}");
      list.Append("],\"current\":").Append(I(monitor)).Append("}");
    }
    Json(list.ToString());
  }

  static int MonitorOf(int x, int y) {
    lock (gate) { for (int i = 0; i < screens.Length; i++) if (screens[i].Contains(x, y)) return i; }
    return -1;
  }

  // ---------- output ----------
  static void Emit(byte type, byte[] head, byte[] body) { Emit(type, head, body, body.Length); }
  static void Emit(byte type, byte[] head, byte[] body, int length) {
    if (outputGone) return;
    int total = 1 + (head == null ? 0 : head.Length) + length;
    // The companion may be gone already (the helper outlives it while it releases keys): nothing to report to then.
    try {
      lock (output) {
        output.Write(BitConverter.GetBytes(total), 0, 4);
        output.WriteByte(type);
        if (head != null) output.Write(head, 0, head.Length);
        output.Write(body, 0, length);
        output.Flush();
      }
    } catch (IOException) { outputGone = true; } catch (ObjectDisposedException) { outputGone = true; }
  }
  static void Json(string text) { Emit(2, null, Encoding.UTF8.GetBytes(text)); }
  static string Q(string s) {
    if (s == null) return "null";
    var b = new StringBuilder(s.Length + 2).Append('"');
    foreach (char c in s) { if (c == '"' || c == '\\') b.Append('\\').Append(c); else if (c < ' ') b.Append("\\u").Append(((int)c).ToString("x4", CultureInfo.InvariantCulture)); else b.Append(c); }
    return b.Append('"').ToString();
  }
  static string N(double v) { return v.ToString("0.####", CultureInfo.InvariantCulture); }
  static string I(long v) { return v.ToString(CultureInfo.InvariantCulture); }
  static string B(bool v) { return v ? "true" : "false"; }
  static string Hwnd(IntPtr h) { return I(unchecked((uint)h.ToInt64())); }
  static void Status(string text) { Json("{\"t\":\"status\",\"text\":" + Q(text) + "}"); }

  // ---------- capture ----------
  static void CaptureLoop() {
    Bitmap raw = null, scaled = null; int[] prev = null, cur = null; string lastFail = null;
    var jpeg = Array.Find(ImageCodecInfo.GetImageEncoders(), c => c.FormatID == ImageFormat.Jpeg.Guid);
    var timer = Stopwatch.StartNew(); long lastFrame = -1000; int idle = 0;
    while (true) {
      Rectangle b; int mw, q; bool reset;
      lock (gate) {
        while (credits <= 0 && !quit) Monitor.Wait(gate);
        if (quit) return;
        b = screens[monitor]; mw = maxWidth; q = quality; reset = full; full = false;
      }
      // At most ~30 frames a second; an unchanged screen is checked less often the longer it stays still.
      long wait = Math.Max(33 - (timer.ElapsedMilliseconds - lastFrame), idle);
      if (wait > 0) Thread.Sleep((int)wait);
      int sw = Math.Min(b.Width, mw), sh = Math.Max(1, (int)Math.Round((double)b.Height * sw / b.Width));
      if (raw == null || raw.Width != b.Width || raw.Height != b.Height) { if (scaled != null && scaled != raw) scaled.Dispose(); if (raw != null) raw.Dispose(); raw = new Bitmap(b.Width, b.Height, PixelFormat.Format32bppRgb); scaled = null; reset = true; }
      if (sw == b.Width) { if (scaled != null && scaled != raw) scaled.Dispose(); scaled = raw; }
      else if (scaled == null || scaled == raw || scaled.Width != sw || scaled.Height != sh) { if (scaled != null && scaled != raw) scaled.Dispose(); scaled = new Bitmap(sw, sh, PixelFormat.Format32bppRgb); reset = true; }
      try {
        using (var g = Graphics.FromImage(raw)) { g.CopyFromScreen(b.X, b.Y, 0, 0, b.Size, CopyPixelOperation.SourceCopy); DrawCursor(g, b); }
        if (lastFail != null) Status("");
        lastFail = null;
      } catch (Exception e) {
        // The sign-in, lock and administrator-prompt screens are reported as the desktop state (Watch); anything else here.
        if (lastFail != e.Message && Desk() == 0) Status("This PC's screen can't be captured right now (" + e.Message + ").");
        lastFail = e.Message; lock (gate) full = true; Thread.Sleep(500); continue;
      }
      if (scaled != raw) using (var g = Graphics.FromImage(scaled)) { g.InterpolationMode = InterpolationMode.HighQualityBilinear; g.PixelOffsetMode = PixelOffsetMode.HighSpeed; g.CompositingQuality = CompositingQuality.HighSpeed; g.DrawImage(raw, new Rectangle(0, 0, sw, sh)); }
      int n = sw * sh;
      if (cur == null || cur.Length != n) { cur = new int[n]; prev = new int[n]; reset = true; }
      var data = scaled.LockBits(new Rectangle(0, 0, sw, sh), ImageLockMode.ReadOnly, PixelFormat.Format32bppRgb);
      try { for (int y = 0; y < sh; y++) Marshal.Copy(data.Scan0 + y * data.Stride, cur, y * sw, sw); } finally { scaled.UnlockBits(data); }
      int x0 = 0, y0 = 0, x1 = sw, y1 = sh;
      if (!reset) {
        x0 = sw; y0 = sh; x1 = 0; y1 = 0;
        for (int y = 0; y < sh; y++) {
          int row = y * sw, l = 0, r = sw - 1;
          while (l < sw && cur[row + l] == prev[row + l]) l++;
          if (l == sw) continue;
          while (cur[row + r] == prev[row + r]) r--;
          if (y < y0) y0 = y;
          y1 = y + 1;
          if (l < x0) x0 = l;
          if (r + 1 > x1) x1 = r + 1;
        }
        if (x1 == 0) { idle = Math.Min(100, idle + 10); continue; }
        // JPEG works in 16-pixel blocks: aligned patches leave no seams next to unchanged areas.
        x0 &= ~15; y0 &= ~15; x1 = Math.Min(sw, (x1 + 15) & ~15); y1 = Math.Min(sh, (y1 + 15) & ~15);
      }
      idle = 0;
      var swap = prev; prev = cur; cur = swap;
      var rect = new Rectangle(x0, y0, x1 - x0, y1 - y0);
      var ms = new MemoryStream();
      using (var part = scaled.Clone(rect, PixelFormat.Format24bppRgb)) {
        var ps = new EncoderParameters(1); ps.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, (long)q);
        part.Save(ms, jpeg, ps);
      }
      var head = new byte[12];
      ushort[] fields = { (ushort)x0, (ushort)y0, (ushort)rect.Width, (ushort)rect.Height, (ushort)sw, (ushort)sh };
      for (int i = 0; i < 6; i++) BitConverter.GetBytes(fields[i]).CopyTo(head, i * 2);
      lock (gate) credits--;
      Emit(1, head, ms.GetBuffer(), (int)ms.Length);
      lastFrame = timer.ElapsedMilliseconds;
    }
  }

  static void DrawCursor(Graphics g, Rectangle b) {
    var ci = new CURSORINFO(); ci.size = Marshal.SizeOf(typeof(CURSORINFO));
    if (!GetCursorInfo(ref ci) || (ci.flags & 1) == 0) return;
    ICONINFO ii; if (!GetIconInfo(ci.cursor, out ii)) return;
    if (ii.mask != IntPtr.Zero) DeleteObject(ii.mask);
    if (ii.color != IntPtr.Zero) DeleteObject(ii.color);
    int x = ci.pos.x - b.X - ii.hotX, y = ci.pos.y - b.Y - ii.hotY;
    if (x >= b.Width || y >= b.Height || x < -128 || y < -128) return;
    IntPtr hdc = g.GetHdc();
    try { DrawIconEx(hdc, x, y, ci.cursor, 0, 0, 0, IntPtr.Zero, 3); } finally { g.ReleaseHdc(hdc); }
  }

  // ---------- who gets the input ----------
  // 0 normal, 1 locked, 2 secure (administrator prompt, sign-in), 3 secure screen saver: the input desktop isn't the one this
  // helper runs on, so Windows keeps both the picture and the input from it.
  static int DesktopState() {
    string name = null;
    IntPtr d = OpenInputDesktop(0, false, 1);
    if (d != IntPtr.Zero) { var sb = new StringBuilder(64); int need; if (GetUserObjectInformation(d, 2, sb, sb.Capacity * 2, out need)) name = sb.ToString(); CloseDesktop(d); }
    if (name != null && string.Equals(name, "Default", StringComparison.OrdinalIgnoreCase)) return 0;
    if (SessionLocked()) return 1;
    if (name != null && string.Equals(name, "Screen-saver", StringComparison.OrdinalIgnoreCase)) return 3;
    return 2;
  }
  static int Desk() {
    long now = clock.ElapsedMilliseconds;
    if (now - Interlocked.Read(ref deskAt) > 150) { deskState = DesktopState(); Interlocked.Exchange(ref deskAt, now); }
    return deskState;
  }
  // WTSSessionInfoEx: WTSINFOEXW {Level; union, 8-byte aligned {SessionId, SessionState, SessionFlags ...}}; flags 0 = locked.
  static bool SessionLocked() {
    IntPtr buf; int bytes;
    try { if (!WTSQuerySessionInformationW(IntPtr.Zero, -1, 25, out buf, out bytes)) return false; } catch (DllNotFoundException) { return false; }
    try { return bytes >= 20 && Marshal.ReadInt32(buf, 0) == 1 && Marshal.ReadInt32(buf, 16) == 0; } finally { WTSFreeMemory(buf); }
  }

  static int Integrity(IntPtr process) {
    IntPtr token;
    if (!OpenProcessToken(process, 8, out token)) return -1;
    try {
      int len; GetTokenInformation(token, 25, IntPtr.Zero, 0, out len);
      if (len <= 0) return -1;
      IntPtr buf = Marshal.AllocHGlobal(len);
      try {
        if (!GetTokenInformation(token, 25, buf, len, out len)) return -1;
        IntPtr sid = Marshal.ReadIntPtr(buf);
        int count = Marshal.ReadByte(GetSidSubAuthorityCount(sid));
        return count < 1 ? -1 : Marshal.ReadInt32(GetSidSubAuthority(sid, (uint)(count - 1)));
      } finally { Marshal.FreeHGlobal(buf); }
    } finally { CloseHandle(token); }
  }

  static Proc ProcOf(uint pid) {
    long now = clock.ElapsedMilliseconds; Proc p;
    lock (procs) { if (procs.TryGetValue(pid, out p) && now - p.at < 5000) return p; }
    p = new Proc(); p.at = now;
    IntPtr h = OpenProcess(0x1000, false, pid);
    if (h == IntPtr.Zero) p.reason = "elevated";
    else {
      try {
        var sb = new StringBuilder(1024); int size = sb.Capacity;
        p.app = AppName(QueryFullProcessImageName(h, 0, sb, ref size) ? sb.ToString() : null);
        uint level = 0xFFFFFFFE;
        try { uint v; if (GetProcessInformation(h, 7, out v, 4)) level = v; } catch (EntryPointNotFoundException) { }
        if (level != 0xFFFFFFFE) p.reason = "protected";
        else { int il = Integrity(h); if (il < 0 || il > ownIntegrity) p.reason = "elevated"; }
      } finally { CloseHandle(h); }
    }
    lock (procs) { if (procs.Count > 256) procs.Clear(); procs[pid] = p; }
    return p;
  }

  static string AppName(string path) {
    if (path == null) return null;
    string name = null;
    try { var v = FileVersionInfo.GetVersionInfo(path); name = string.IsNullOrWhiteSpace(v.FileDescription) ? v.ProductName : v.FileDescription; } catch (Exception) { }
    if (string.IsNullOrWhiteSpace(name)) name = Path.GetFileNameWithoutExtension(path);
    name = name.Trim();
    return name.Length > 80 ? name.Substring(0, 80) : name;
  }

  static string Title(IntPtr h) {
    var sb = new StringBuilder(256); GetWindowText(h, sb, sb.Capacity);
    string t = sb.ToString().Trim();
    return t.Length > 120 ? t.Substring(0, 120) : t;
  }

  static IntPtr Root(IntPtr h) { if (h == IntPtr.Zero) return h; IntPtr r = GetAncestor(h, 2); return r == IntPtr.Zero ? h : r; }

  static Target Describe(IntPtr hwnd) {
    var t = new Target();
    int desk = Desk();
    if (desk == 1) { t.reason = "locked"; return t; }
    if (desk != 0) { t.reason = "secure"; return t; }
    hwnd = Root(hwnd);
    if (hwnd == IntPtr.Zero) return t;
    t.hwnd = hwnd; t.title = Title(hwnd);
    uint pid; GetWindowThreadProcessId(hwnd, out pid);
    var p = ProcOf(pid); t.app = p.app; t.reason = p.reason;
    return t;
  }
  static Target KeyTarget() { return Describe(GetForegroundWindow()); }
  static Target PointTarget() { POINT p; return GetCursorPos(out p) ? Describe(WindowFromPoint(p)) : Describe(IntPtr.Zero); }

  static void Dropped(string what, Target t, bool sent) {
    long now = clock.ElapsedMilliseconds;
    lock (droppedAt) { long at; if (droppedAt.TryGetValue(what, out at) && now - at < 600) return; droppedAt[what] = now; }
    string detail = sent ? null : new Win32Exception(lastError).Message;
    Json("{\"t\":\"dropped\",\"what\":" + Q(what) + ",\"reason\":" + Q(t.Blocked ? t.reason : "refused") + ",\"app\":" + Q(t.app) + ",\"title\":" + Q(t.title) + ",\"id\":" + Hwnd(t.hwnd) + ",\"detail\":" + Q(detail) + "}");
  }

  // ---------- input ----------
  static bool Send(INPUT input) {
    if (SendInput(1, new[] { input }, Marshal.SizeOf(typeof(INPUT))) == 1) return true;
    lastError = Marshal.GetLastWin32Error();
    return false;
  }
  static bool Mouse(uint flags, uint data, int dx, int dy) {
    var i = new INPUT(); i.type = 0; i.u.mi.flags = flags; i.u.mi.data = data; i.u.mi.dx = dx; i.u.mi.dy = dy; return Send(i);
  }
  static bool SendKey(int vk, bool ext, bool down) {
    var i = new INPUT(); i.type = 1; i.u.ki.vk = (ushort)vk; i.u.ki.scan = (ushort)MapVirtualKey((uint)vk, 0);
    i.u.ki.flags = (ext ? 1u : 0u) | (down ? 0u : 2u); return Send(i);
  }
  static bool SendUnicode(ushort c) {
    var i = new INPUT(); i.type = 1; i.u.ki.scan = c; i.u.ki.flags = 4; bool ok = Send(i);
    i.u.ki.flags = 6; return Send(i) && ok;
  }

  // A press that reached its window is remembered as delivered; its release, if Windows drops it (a protected window came
  // in front meanwhile), waits in pending until a release can arrive (ResolvePending).
  static void Key(int vk, bool ext, bool down) {
    lock (inputGate) {
      int id = vk | (ext ? 0x10000 : 0);
      var t = KeyTarget(); bool ok = SendKey(vk, ext, down);
      if (down) { keysDown.Add(id); pendingUp.Remove(id); if (ok && !t.Blocked) keysDelivered.Add(id); else Dropped("key", t, ok); }
      else { keysDown.Remove(id); if (keysDelivered.Remove(id) && (t.Blocked || !ok)) pendingUp.Add(id); }
    }
  }
  static void Button(int i, bool down) {
    lock (inputGate) {
      if (buttonsDown[i] == down) return;
      buttonsDown[i] = down;
      var t = PointTarget(); bool ok = Mouse(down ? buttonFlags[i] : buttonFlags[i] << 1, 0, 0, 0);
      if (down) { pendingButton[i] = false; buttonsDelivered[i] = ok && !t.Blocked; if (!buttonsDelivered[i]) Dropped(i == 2 ? "right-click" : i == 1 ? "middle-click" : "click", t, ok); }
      else { if (buttonsDelivered[i] && (t.Blocked || !ok)) pendingButton[i] = true; buttonsDelivered[i] = false; }
    }
  }
  static void Wheel(int dy, int dx) {
    lock (inputGate) {
      var t = PointTarget(); bool ok = true;
      if (dy != 0) ok = Mouse(0x800, unchecked((uint)dy), 0, 0);
      if (dx != 0) ok = Mouse(0x1000, unchecked((uint)dx), 0, 0) && ok;
      if (t.Blocked || !ok) Dropped("scroll", t, ok);
    }
  }
  static void Text(string[] a) {
    lock (inputGate) {
      var t = KeyTarget(); bool ok = true;
      for (int i = 1; i < a.Length; i++) ok = SendUnicode(Convert.ToUInt16(a[i], 16)) && ok;
      if (t.Blocked || !ok) Dropped("typing", t, ok);
    }
  }

  // x and y are 0..65535 across the shared monitor; SendInput wants 0..65535 across the whole virtual desktop. Windows may
  // drop an injected move over a window it protects; the cursor is then placed directly, so the pointer can still leave it.
  static void MoveTo(int nx, int ny) {
    lock (inputGate) {
      Rectangle b; lock (gate) b = screens[monitor];
      int px = b.X + (int)Math.Round((double)nx * (b.Width - 1) / 65535), py = b.Y + (int)Math.Round((double)ny * (b.Height - 1) / 65535);
      int vx = GetSystemMetrics(76), vy = GetSystemMetrics(77), vw = Math.Max(2, GetSystemMetrics(78)), vh = Math.Max(2, GetSystemMetrics(79));
      var at = new POINT(); at.x = px; at.y = py;
      bool ok = Mouse(0x8001 | 0x4000, 0, (int)Math.Round((px - vx) * 65535.0 / (vw - 1)), (int)Math.Round((py - vy) * 65535.0 / (vh - 1)));
      if (!ok || Describe(WindowFromPoint(at)).Blocked) SetCursorPos(px, py);
    }
  }

  static void ReleaseAll() {
    lock (inputGate) {
      for (int i = 0; i < 3; i++) if (buttonsDown[i]) Button(i, false);
      var keys = new int[keysDown.Count]; keysDown.CopyTo(keys);
      foreach (var k in keys) Key(k & 0xffff, (k & 0x10000) != 0, false);
    }
  }
  static bool HasPending() { lock (inputGate) return pendingUp.Count > 0 || pendingButton[0] || pendingButton[1] || pendingButton[2]; }
  static bool AnythingHeld() { lock (inputGate) return keysDown.Count > 0 || buttonsDown[0] || buttonsDown[1] || buttonsDown[2]; }
  // Releases Windows dropped are sent again once the window in front takes input (a second release of a key that is
  // already up does nothing); a key or button pressed again since is left alone.
  static void ResolvePending() {
    lock (inputGate) {
      if (pendingUp.Count > 0 && !KeyTarget().Blocked) {
        var keys = new int[pendingUp.Count]; pendingUp.CopyTo(keys);
        foreach (var k in keys) if (keysDown.Contains(k) || SendKey(k & 0xffff, (k & 0x10000) != 0, false)) pendingUp.Remove(k);
      }
      if ((pendingButton[0] || pendingButton[1] || pendingButton[2]) && !PointTarget().Blocked)
        for (int i = 0; i < 3; i++) if (pendingButton[i] && (buttonsDown[i] || Mouse(buttonFlags[i] << 1, 0, 0, 0))) pendingButton[i] = false;
    }
  }

  // ---------- the window keys go to, the cursor and the caret ----------
  static string FocusJson() {
    if (Desk() != 0) return "{\"t\":\"focus\",\"id\":0}";
    IntPtr fg = GetForegroundWindow();
    if (fg == IntPtr.Zero) return "{\"t\":\"focus\",\"id\":0}";
    var t = Describe(fg);
    RECT r; if (!GetWindowRect(t.hwnd, out r)) return "{\"t\":\"focus\",\"id\":0}";
    int m = MonitorOf((r.l + r.r) / 2, (r.t + r.b) / 2);
    Rectangle b; lock (gate) b = m >= 0 ? screens[m] : screens[monitor];
    return "{\"t\":\"focus\",\"id\":" + Hwnd(t.hwnd) + ",\"app\":" + Q(t.app) + ",\"title\":" + Q(t.title) + ",\"blocked\":" + B(t.Blocked) + ",\"reason\":" + Q(t.reason)
      + ",\"monitor\":" + I(m) + ",\"x\":" + N((r.l - b.X) / (double)b.Width) + ",\"y\":" + N((r.t - b.Y) / (double)b.Height) + ",\"w\":" + N((r.r - r.l) / (double)b.Width) + ",\"h\":" + N((r.b - r.t) / (double)b.Height) + "}";
  }

  static readonly Guid iidAccessible = new Guid("618736E0-3C3D-11CF-810C-00AA00389B71");
  // The text caret in screen pixels: Win32 carets from the window's thread, others (browsers, modern editors) through MSAA,
  // looked up at most four times a second.
  static bool Caret(out POINT c) {
    c = new POINT();
    IntPtr fg = GetForegroundWindow();
    if (fg == IntPtr.Zero) return false;
    uint pid; uint tid = GetWindowThreadProcessId(fg, out pid);
    var gi = new GUITHREADINFO(); gi.size = Marshal.SizeOf(typeof(GUITHREADINFO));
    bool info = GetGUIThreadInfo(tid, ref gi);
    if (info && gi.caret != IntPtr.Zero) { c.x = gi.caretRect.l; c.y = gi.caretRect.b; ClientToScreen(gi.caret, ref c); return true; }
    long now = clock.ElapsedMilliseconds;
    if (now - caretAt < 250) { c = caretPos; return caretOk; }
    caretAt = now; caretOk = false;
    if (Describe(fg).Blocked) return false;
    object o = null;
    try {
      Guid iid = iidAccessible;
      if (AccessibleObjectFromWindow(info && gi.focus != IntPtr.Zero ? gi.focus : fg, 0xFFFFFFF8, ref iid, out o) == 0 && o != null) {
        int l, t, w, h; ((Accessibility.IAccessible)o).accLocation(out l, out t, out w, out h, 0);
        if (w > 0 || h > 0) { caretPos.x = l; caretPos.y = t + h; caretOk = true; }
      }
    } catch (Exception) { } finally { if (o != null && Marshal.IsComObject(o)) Marshal.ReleaseComObject(o); }
    c = caretPos;
    return caretOk;
  }

  static string CursorJson() {
    POINT p; if (!GetCursorPos(out p)) return null;
    Rectangle b; int cur; lock (gate) { b = screens[monitor]; cur = monitor; }
    int m = MonitorOf(p.x, p.y);
    var s = new StringBuilder("{\"t\":\"cursor\",\"x\":").Append(N((p.x - b.X) / (double)b.Width)).Append(",\"y\":").Append(N((p.y - b.Y) / (double)b.Height)).Append(",\"on\":").Append(B(m == cur)).Append(",\"m\":").Append(I(m));
    POINT c;
    if (trackCaret && Caret(out c) && MonitorOf(c.x, c.y) == cur) s.Append(",\"cx\":").Append(N((c.x - b.X) / (double)b.Width)).Append(",\"cy\":").Append(N((c.y - b.Y) / (double)b.Height));
    return s.Append("}").ToString();
  }

  // Reports what changed about the desktop, the window keys go to and the cursor; picks up display changes; sends dropped
  // releases again once they can arrive; and lets go of everything held when the viewer has gone quiet (its phone locked,
  // backgrounded or offline) instead of waiting for the companion to notice.
  static void Watch() {
    long screensAt = 0; string lastFocus = null, lastCursor = null; int lastDesk = -1;
    while (!quit) {
      try {
        long now = clock.ElapsedMilliseconds;
        int desk = DesktopState(); deskState = desk; Interlocked.Exchange(ref deskAt, now);
        if (desk != lastDesk) { lastDesk = desk; Json("{\"t\":\"desktop\",\"state\":" + Q(desks[desk]) + "}"); }
        if (now - screensAt > 1000) { screensAt = now; if (LoadScreens()) EmitMonitors(); }
        string f = FocusJson(); if (f != lastFocus) { lastFocus = f; Json(f); }
        string c = CursorJson(); if (c != null && c != lastCursor) { lastCursor = c; Json(c); }
        if (HasPending()) ResolvePending();
        if (armed && now - Interlocked.Read(ref lastCommand) > 5000 && AnythingHeld()) ReleaseAll();
        if (clipWatch) { uint seq = GetClipboardSequenceNumber(); if (seq != clipSeq) { clipSeq = seq; ClipGet("auto"); } }
      } catch (Exception) { }
      Thread.Sleep(120);
    }
  }

  // ---------- clipboard and windows ----------
  static T Sta<T>(Func<T> f) {
    T result = default(T); Exception error = null;
    var th = new Thread(() => { try { result = f(); } catch (Exception e) { error = e; } });
    th.SetApartmentState(ApartmentState.STA); th.IsBackground = true; th.Start(); th.Join();
    if (error != null) throw error;
    return result;
  }

  static void ClipGet(string op) {
    string text = null, error = null; bool cut = false;
    try { text = Sta(() => Clipboard.ContainsText() ? Clipboard.GetText() : null); } catch (Exception e) { error = "The PC's clipboard is busy (" + e.Message + "). Try again."; }
    if (op == "auto" && (text == null || text == clipSent)) return;
    if (text == null && error == null) error = "The PC's clipboard has no text right now (it may hold a picture or files).";
    if (text != null && text.Length > 100000) { text = text.Substring(0, 100000); cut = true; }
    if (text != null) clipSent = text;
    Json("{\"t\":\"clipboard\",\"op\":" + Q(op) + ",\"text\":" + Q(text) + ",\"truncated\":" + B(cut) + ",\"error\":" + Q(error) + "}");
  }

  static void ClipSet(string b64) {
    string text, error = null;
    try { text = Encoding.UTF8.GetString(Convert.FromBase64String(b64)); } catch (FormatException) { text = null; error = "the text was damaged on the way"; }
    for (int i = 0; text != null && i < 5; i++) {
      try { Sta(() => { if (text.Length == 0) Clipboard.Clear(); else Clipboard.SetText(text); return true; }); error = null; break; }
      catch (Exception e) { error = e.Message; Thread.Sleep(60); }
    }
    if (error == null) { clipSent = text; clipSeq = GetClipboardSequenceNumber(); }
    Json("{\"t\":\"clipboard\",\"op\":\"set\",\"ok\":" + B(error == null) + ",\"error\":" + Q(error == null ? null : "Couldn't put the text on the PC's clipboard (" + error + ").") + "}");
  }

  static void ListWindows() {
    var sb = new StringBuilder("{\"t\":\"windows\",\"list\":["); int n = 0;
    IntPtr fg = Root(GetForegroundWindow());
    WindowProc proc = (h, d) => {
      if (n >= 40 || !IsWindowVisible(h) || GetWindow(h, 4) != IntPtr.Zero || (GetWindowLong(h, -20) & 0x80) != 0) return true;
      int cloaked; if (DwmGetWindowAttribute(h, 14, out cloaked, 4) == 0 && cloaked != 0) return true;
      var cls = new StringBuilder(64); GetClassName(h, cls, cls.Capacity);
      if (cls.ToString() == "Progman" || cls.ToString() == "WorkerW") return true;
      string title = Title(h);
      if (title.Length == 0) return true;
      var t = Describe(h);
      RECT r; GetWindowRect(h, out r);
      sb.Append(n++ > 0 ? "," : "").Append("{\"id\":").Append(Hwnd(h)).Append(",\"app\":").Append(Q(t.app)).Append(",\"title\":").Append(Q(title)).Append(",\"blocked\":").Append(B(t.Blocked))
        .Append(",\"active\":").Append(B(h == fg)).Append(",\"min\":").Append(B(IsIconic(h))).Append(",\"monitor\":").Append(I(MonitorOf((r.l + r.r) / 2, (r.t + r.b) / 2))).Append("}");
      return true;
    };
    EnumWindows(proc, IntPtr.Zero);
    GC.KeepAlive(proc);
    Json(sb.Append("]}").ToString());
  }

  static void WindowOp(string op, uint id) {
    IntPtr h = new IntPtr(unchecked((int)id));
    string name = "That window", text; bool ok = false;
    string label = op == "f" ? "focus" : op == "c" ? "close" : "minimize";
    if (!IsWindow(h)) text = "That window has closed.";
    else {
      var t = Describe(h);
      if (t.app != null) name = t.app;
      if (op == "f") {
        if (IsIconic(h)) ShowWindowAsync(h, 9);
        SetForegroundWindow(h);
        Thread.Sleep(80);
        if (Root(GetForegroundWindow()) != h) { SwitchToThisWindow(h, true); Thread.Sleep(150); }
        ok = Root(GetForegroundWindow()) == h;
        text = ok ? name + " is in front now." : "Windows kept another window in front. Tap " + name + " on the picture to bring it forward.";
      } else if (op == "c") {
        ok = PostMessage(h, 0x10, IntPtr.Zero, IntPtr.Zero);
        if (ok) { Thread.Sleep(400); ok = !IsWindow(h) || !IsWindowVisible(h); }
        text = ok ? name + " closed." : t.Blocked ? name + " doesn't accept remote control, so it can't be closed from here. Answer it at the PC, or switch to another window." : name + " didn't close. It may be asking something first: look at the picture.";
      } else {
        ok = ShowWindowAsync(h, 6);
        if (ok) { Thread.Sleep(200); ok = IsIconic(h); }
        text = ok ? name + " is minimized." : t.Blocked ? name + " doesn't accept remote control, so it can't be minimized from here." : name + " didn't minimize.";
      }
    }
    Json("{\"t\":\"window\",\"op\":" + Q(label) + ",\"id\":" + I(id) + ",\"ok\":" + B(ok) + ",\"text\":" + Q(text) + "}");
  }

  static void ReadCommands() {
    var input = new StreamReader(Console.OpenStandardInput(), Encoding.ASCII);
    string line;
    while ((line = input.ReadLine()) != null && line != "q") {
      Interlocked.Exchange(ref lastCommand, clock.ElapsedMilliseconds);
      var a = line.Split(' ');
      try {
        switch (a[0]) {
          case "m": MoveTo(int.Parse(a[1]), int.Parse(a[2])); break;
          case "b": Button(int.Parse(a[1]), a[2] == "1"); break;
          case "w": Wheel(int.Parse(a[1]), int.Parse(a[2])); break;
          case "k": Key(int.Parse(a[1]), a[2] == "1", a[3] == "1"); break;
          case "t": Text(a); break;
          case "x": ReleaseAll(); break;
          case "z": armed = true; break;
          case "y": trackCaret = a[1] == "1"; break;
          case "f": lock (gate) { credits = Math.Min(4, credits + int.Parse(a[1])); Monitor.PulseAll(gate); } break;
          case "r": lock (gate) { full = true; Monitor.PulseAll(gate); } break;
          case "c":
            LoadScreens();
            lock (gate) { int m = int.Parse(a[1]); monitor = m < 0 || m >= screens.Length ? primary : m; maxWidth = int.Parse(a[2]); quality = int.Parse(a[3]); full = true; Monitor.PulseAll(gate); }
            EmitMonitors(); break;
          case "v":
            if (a[1] == "g") ClipGet("get");
            else if (a[1] == "s") ClipSet(a.Length > 2 ? a[2] : "");
            else if (a[1] == "w") { clipWatch = a[2] == "1"; clipSeq = 0; }
            break;
          case "l": ListWindows(); break;
          case "n": WindowOp(a[1], uint.Parse(a[2], CultureInfo.InvariantCulture)); break;
        }
      } catch (Exception e) { Status("Screen helper: " + e.Message); }
    }
    lock (gate) { quit = true; Monitor.PulseAll(gate); }
    ReleaseAll();
    // A release Windows dropped (a protected window was in front) is sent again as soon as it can arrive, for up to a
    // minute after the viewer left, so no key or button stays held down on the PC.
    for (int i = 0; i < 240 && HasPending(); i++) { Thread.Sleep(250); try { ResolvePending(); } catch (Exception) { } }
  }
}
`;
