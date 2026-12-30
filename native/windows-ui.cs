// Built with the Windows .NET Framework compiler. One request per process, JSON over stdio.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Automation;
using Microsoft.Win32;

class WindowsUI {
    public class Request {
        public string action, identity, target, text, query, path;
    }
    class Window {
        public int pid;
        public string identity, name, path;
        public IntPtr handle;
    }
    static readonly JavaScriptSerializer Json = new JavaScriptSerializer();
    delegate bool Visitor(IntPtr hwnd, IntPtr arg);
    [DllImport("user32.dll")] static extern bool EnumWindows(Visitor visit, IntPtr arg);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsHungAppWindow(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll")] static extern bool ShowWindowAsync(IntPtr h, int cmd);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern int GetWindowThreadProcessId(IntPtr h, out int pid);
    [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h, uint msg, IntPtr w, IntPtr l);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowTextLength(IntPtr h);

    // Do not expose system surfaces, browsers, command interpreters or credential managers.
    static readonly Regex Blocked = new Regex(
        @"^(Schai|SchaiBrowser|schai-windows-ui|electron|explorer|ShellExperienceHost|StartMenuExperienceHost|ApplicationFrameHost|SystemSettings|Taskmgr|regedit|mmc|consent|SecurityHealth.*|CredentialUIBroker|LogonUI|LockApp|winlogon|lsass|cmd|conhost|powershell.*|pwsh|WindowsTerminal|OpenConsole|wscript|cscript|mshta|rundll32|msiexec|wt|wsl|bash|.*Password.*|KeePass.*|Bitwarden|Dashlane|LastPass|chrome|msedge.*|firefox|browser|opera|brave|vivaldi)$",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
    static bool Allowed(string path) {
        return !String.IsNullOrEmpty(path) && !path.StartsWith(@"\\") &&
            path.EndsWith(".exe", StringComparison.OrdinalIgnoreCase) &&
            !Blocked.IsMatch(Path.GetFileNameWithoutExtension(path));
    }
    static Window Inspect(IntPtr h) {
        if (!IsWindowVisible(h) || GetWindowTextLength(h) == 0) return null;
        int pid;
        GetWindowThreadProcessId(h, out pid);
        try {
            using (var p = Process.GetProcessById(pid)) {
                string path = p.MainModule.FileName;
                if (!Allowed(path)) return null;
                return new Window { handle=h, pid=pid, name=p.ProcessName, path=path,
                    identity=pid + ":" + p.StartTime.ToFileTimeUtc() + ":" + h.ToInt64() };
            }
        } catch (System.ComponentModel.Win32Exception) { return null; }
          catch (InvalidOperationException) { return null; }
          catch (ArgumentException) { return null; }
    }
    static List<Window> Windows() {
        var result = new List<Window>();
        EnumWindows(delegate(IntPtr h, IntPtr ignored) {
            var w = Inspect(h);
            if (w != null) result.Add(w);
            return result.Count < 150;
        }, IntPtr.Zero);
        return result;
    }
    static Exception Changed() { return new Exception("Окно или элемент изменились. Повторите win_apps и win_snapshot."); }
    static void Verify(Window w) {
        var now = Inspect(w.handle);
        if (now == null || now.identity != w.identity || now.path != w.path) throw Changed();
    }

    // Resolve exact application names only. Never interpret model input as a path or a command.
    static string Resolve(string query) {
        if (String.IsNullOrWhiteSpace(query) || !Regex.IsMatch(query, @"^[\p{L}\p{N} ._+-]{1,80}$"))
            throw new Exception("Укажите название установленного приложения.");
        string name = Regex.Replace(query.Trim(), @"(?i)\.exe$", "");
        switch (name.ToLowerInvariant()) {
            case "блокнот": name = "notepad"; break;
            case "калькулятор": case "calculator": name = "calc"; break;
            case "paint": name = "mspaint"; break;
            case "word": name = "winword"; break;
            case "powerpoint": name = "powerpnt"; break;
        }
        string file = name + ".exe";
        if (!Allowed(file)) return null;
        if (Regex.IsMatch(name, "^(notepad|calc|mspaint|charmap|write|snippingtool)$", RegexOptions.IgnoreCase)) {
            string exe = Path.Combine(Environment.SystemDirectory, file);
            if (File.Exists(exe)) return exe;
        }
        foreach (var hive in new[] { Registry.LocalMachine, Registry.CurrentUser }) {
            using (var key = hive.OpenSubKey(@"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\" + file)) {
                string exe = key == null ? null : (key.GetValue("") as string ?? "").Trim('"');
                if (Allowed(exe) && Path.IsPathRooted(exe) && String.Equals(Path.GetFileName(exe), file, StringComparison.OrdinalIgnoreCase) && File.Exists(exe)) return exe;
            }
        }
        return null;
    }
    static object Start(string path) {
        var info = new ProcessStartInfo(path) { UseShellExecute=false, WorkingDirectory=Path.GetDirectoryName(path) };
        using (var p = Process.Start(info)) {
            try { p.WaitForInputIdle(2000); } catch (InvalidOperationException) {}
            return new { started=true, pid=p.Id, running=!p.HasExited };
        }
    }
    static string Limit(string v, int max) { return v == null ? "" : v.Substring(0, Math.Min(max, v.Length)); }
    static bool Pattern(AutomationElement e, AutomationPattern type, out object pattern) {
        return e.TryGetCurrentPattern(type, out pattern);
    }
    static object UI(Request req, Window w) {
        var root = AutomationElement.FromHandle(w.handle);
        var queue = new Queue<AutomationElement>();
        var nodes = new List<object>();
        var walker = TreeWalker.ControlViewWalker;
        queue.Enqueue(root);
        int budget = 450;
        while (queue.Count > 0 && nodes.Count < 220) {
            var e = queue.Dequeue();
            try {
                var c = e.Current;
                if (c.ProcessId != w.pid || c.IsPassword || c.IsOffscreen) continue;
                string role = c.ControlType.ProgrammaticName.Replace("ControlType.", "");
                string label = Limit(c.Name, 180);
                string id = Json.Serialize(new object[] { e.GetRuntimeId(), c.AutomationId, role, label });
                var actions = new List<string>();
                string value = "";
                object invoke=null, toggle=null, select=null, expand=null, field=null, doc=null;
                if (c.IsEnabled) {
                    if (Pattern(e, InvokePattern.Pattern, out invoke) || Pattern(e, TogglePattern.Pattern, out toggle) ||
                        Pattern(e, SelectionItemPattern.Pattern, out select)) actions.Add("press");
                    if (Pattern(e, ExpandCollapsePattern.Pattern, out expand) &&
                        ((ExpandCollapsePattern)expand).Current.ExpandCollapseState != ExpandCollapseState.LeafNode)
                        actions.Add("show_menu");
                }
                if (Pattern(e, ValuePattern.Pattern, out field)) {
                    var v = ((ValuePattern)field).Current;
                    value = Limit(v.Value, 1200);
                    if (c.IsEnabled && !v.IsReadOnly && (role == "Edit" || role == "Document" || role == "ComboBox"))
                        actions.Add("set_text");
                } else if ((role == "Document" || role == "Edit") && Pattern(e, TextPattern.Pattern, out doc)) {
                    value = ((TextPattern)doc).DocumentRange.GetText(1200);
                }
                if (req.action != "snapshot" && req.target == id) {
                    Verify(w);
                    if (!actions.Contains(req.action) || e.Current.IsPassword || e.Current.ProcessId != w.pid) throw Changed();
                    switch (req.action) {
                        case "press":
                            if (invoke != null) ((InvokePattern)invoke).Invoke();
                            else if (toggle != null) ((TogglePattern)toggle).Toggle();
                            else ((SelectionItemPattern)select).Select();
                            break;
                        case "show_menu": ((ExpandCollapsePattern)expand).Expand(); break;
                        case "set_text": ((ValuePattern)field).SetValue(req.text); break;
                        default: throw Changed();
                    }
                    return new { ok=true, role, label };
                }
                if (label != "" || value != "" || actions.Count != 0)
                    nodes.Add(new { target=id, role, label, value, actions });
                if (budget > 0) {
                    for (var child=walker.GetFirstChild(e); child != null && budget-- > 0; child=walker.GetNextSibling(child))
                        queue.Enqueue(child);
                }
            } catch (ElementNotAvailableException) { if (req.action != "snapshot") throw Changed(); }
        }
        if (req.action != "snapshot") throw Changed();
        Verify(w);
        return new { nodes, truncated=budget <= 0 || queue.Count > 0 };
    }
    static object Stats() {
        // Only collect a PID and a responsiveness flag. Never expose handles or window contents.
        var visible = new HashSet<int>();
        var hung = new HashSet<int>();
        bool checkedWindows = EnumWindows(delegate(IntPtr h, IntPtr ignored) {
            if (!IsWindowVisible(h)) return true;
            int pid;
            if (GetWindowThreadProcessId(h, out pid) != 0 && pid > 0) {
                visible.Add(pid);
                if (IsHungAppWindow(h)) hung.Add(pid);
            }
            return true;
        }, IntPtr.Zero);
        var before = new Dictionary<string,double>();
        var clock=Stopwatch.StartNew();
        foreach (var p in Process.GetProcesses()) using (p) {
            try { before[p.Id+":"+p.StartTime.Ticks]=p.TotalProcessorTime.TotalMilliseconds; }
            catch (Exception) { continue; }
        }
        Thread.Sleep(400);
        var rows = new List<object>();
        foreach (var p in Process.GetProcesses()) using (p) {
            try {
                double prev;
                if (!before.TryGetValue(p.Id+":"+p.StartTime.Ticks,out prev)) continue;
                double delta=p.TotalProcessorTime.TotalMilliseconds-prev;
                double cpu=Math.Max(0,100*delta/clock.Elapsed.TotalMilliseconds/Environment.ProcessorCount);
                rows.Add(new {pid=p.Id,name=p.ProcessName,cpu=Math.Round(cpu,1),
                    mb=Math.Round(p.WorkingSet64/1048576.0,1),
                    hung=checkedWindows && visible.Contains(p.Id) ? (bool?)hung.Contains(p.Id) : null});
            } catch (Exception) { continue; }
        }
        return new { rows };
    }
    static object Run(Request req) {
        if (req.action=="stats") return Stats();
        if (req.action == "list") return new { apps=Windows().Select(w => new { w.name, w.pid, w.identity, w.path, hung=IsHungAppWindow(w.handle) }).ToArray() };
        if (req.action == "resolve" || req.action == "start") {
            string path = Resolve(req.query);
            if (req.action == "resolve") return new { path };
            if (path == null || path != req.path) throw Changed();
            return Start(path);
        }
        var window = Windows().FirstOrDefault(w => w.identity == req.identity);
        if (window == null) throw Changed();
        Verify(window);
        if (req.action == "force_quit") {
            using (var p = Process.GetProcessById(window.pid))
            using (var self = Process.GetCurrentProcess()) {
                // Open the handle first and recheck the selected window, process and lifetime.
                var handle=p.Handle;
                Verify(window);
                if (!IsHungAppWindow(window.handle) || p.SessionId != self.SessionId ||
                    p.SessionId == 0 || p.Id == self.Id || p.HasExited ||
                    !window.identity.StartsWith(p.Id+":"+p.StartTime.ToFileTimeUtc()+":") ||
                    window.path.StartsWith(Environment.GetFolderPath(Environment.SpecialFolder.Windows)+@"\",StringComparison.OrdinalIgnoreCase))
                    throw Changed();
                p.Kill();
                if (!p.WaitForExit(3500)) throw new Exception("Завершение не подтверждено.");
                return new { exited=true };
            }
        }
        if (req.action == "focus") {
            if (IsIconic(window.handle)) ShowWindowAsync(window.handle, 9);
            SetForegroundWindow(window.handle);
            Thread.Sleep(200);
            return new { focused=GetForegroundWindow() == window.handle, running=true };
        }
        if (req.action == "quit" || req.action == "restart") {
            using (var p = Process.GetProcessById(window.pid)) {
                Verify(window);
                if (!PostMessage(window.handle, 0x0010, IntPtr.Zero, IntPtr.Zero)) throw Changed();
                bool exited = p.WaitForExit(4500);
                if (req.action == "restart") {
                    if (!exited) throw new Exception("Программа не закрылась. Проверьте запрос о сохранении.");
                    return Start(window.path);
                }
                return new { running=!exited };
            }
        }
        return UI(req, window);
    }
    [MTAThread]
    static void Main() {
        Console.InputEncoding = Console.OutputEncoding = new UTF8Encoding(false);
        try { Console.WriteLine(Json.Serialize(Run(Json.Deserialize<Request>(Console.In.ReadToEnd())))); }
        catch (Exception ex) { Console.WriteLine(Json.Serialize(new { error=Limit(ex.Message, 260) })); }
    }
}
