// Aieyra with — Native Windows 11 DWM Luxury Monochrome Animated Installer & Uninstaller
// Zero jagged edges (hardware DWM rounded corners + native elevation shadow, no layered GDI bitmap).
// Compiles cleanly with Windows .NET Framework 4.8 csc.exe (zero external runtime dependencies).
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Documents;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Media.Animation;
using System.Windows.Media.Imaging;
using System.Windows.Shapes;
using System.Windows.Shell;
using System.Windows.Threading;
using Microsoft.Win32;
using Path = System.Windows.Shapes.Path;

namespace AieyraSetup
{
    internal static class BuildMeta
    {
        public const string ProductName = "Aieyra with";
        public const string Publisher = "Aieyra";
        public const string AppId = "cn.aieyra.with";
        public const string Version = "__AIEYRA_VERSION__";
        public const string SevenZaSha256 = "__AIEYRA_7ZA_SHA256__";
        public const string MainExeName = "Aieyra with.exe";
        public const string UninstallExeName = "Uninstall Aieyra with.exe";
        public const string FooterMagic = "AYWSET01";
        public const int FooterSize = 64;
        public const long RequiredFreeBytes = 420L * 1024 * 1024;
    }

    internal static class NativeDwm
    {
        [StructLayout(LayoutKind.Sequential)]
        public struct MARGINS
        {
            public int Left, Right, Top, Bottom;
        }

        [DllImport("dwmapi.dll")]
        private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int attrValue, int attrSize);

        [DllImport("dwmapi.dll")]
        private static extern int DwmExtendFrameIntoClientArea(IntPtr hwnd, ref MARGINS margins);

        [StructLayout(LayoutKind.Sequential)]
        public struct RECT
        {
            public int Left, Top, Right, Bottom;
        }

        [DllImport("dwmapi.dll")]
        private static extern int DwmGetWindowAttribute(IntPtr hwnd, int dwAttribute, out RECT pvAttribute, int cbAttribute);

        public static void ApplyNativeChrome(IntPtr hwnd)
        {
            if (hwnd == IntPtr.Zero) return;
            try
            {
                int dark = 1;
                DwmSetWindowAttribute(hwnd, 20, ref dark, sizeof(int)); // DWMWA_USE_IMMERSIVE_DARK_MODE
                int round = 2; // DWMWCP_ROUND
                DwmSetWindowAttribute(hwnd, 33, ref round, sizeof(int)); // DWMWA_WINDOW_CORNER_PREFERENCE
                int borderColor = 0x002B2727; // subtle dark neutral hairline rim (BGR: #27272B)
                DwmSetWindowAttribute(hwnd, 34, ref borderColor, sizeof(int)); // DWMWA_BORDER_COLOR
                var m = new MARGINS { Left = 0, Right = 0, Top = 0, Bottom = 1 };
                DwmExtendFrameIntoClientArea(hwnd, ref m);
            }
            catch { }
        }

        public static bool TryGetExtendedBounds(IntPtr hwnd, out RECT rect)
        {
            rect = new RECT();
            try { return DwmGetWindowAttribute(hwnd, 9, out rect, Marshal.SizeOf(typeof(RECT))) == 0; }
            catch { return false; }
        }
    }

    internal sealed class PayloadFooter
    {
        public long PayloadOffset;
        public long PayloadLength;
        public byte[] PayloadSha256;
        public long StubLength;
    }

    internal sealed class InstallOptions
    {
        public string TargetDir;
        public bool DesktopShortcut = true;
        public bool StartMenuShortcut = true;
        public bool RegisterUninstall = true;
        public bool Silent;
        public bool UninstallMode;
        public bool KeepUserData = true;
        public string PreviewMode;
        public string ScreenshotPath;
        public string ExtractDir;
        public bool VerifyPayloadOnly;
    }

    internal static class PayloadEngine
    {
        public static PayloadFooter ReadFooter(string exePath)
        {
            using (var fs = new FileStream(exePath, FileMode.Open, FileAccess.Read, FileShare.Read))
            {
                if (fs.Length < BuildMeta.FooterSize) return null;
                fs.Seek(-BuildMeta.FooterSize, SeekOrigin.End);
                var buf = new byte[BuildMeta.FooterSize];
                if (fs.Read(buf, 0, buf.Length) != buf.Length) return null;
                if (Encoding.ASCII.GetString(buf, 0, 8) != BuildMeta.FooterMagic) return null;
                var payloadOffset = BitConverter.ToInt64(buf, 8);
                var payloadLength = BitConverter.ToInt64(buf, 16);
                var sha = new byte[32];
                Buffer.BlockCopy(buf, 24, sha, 0, 32);
                var stubLength = BitConverter.ToInt64(buf, 56);
                if (payloadOffset <= 0 || payloadLength <= 0 || stubLength <= 0 || stubLength > payloadOffset) return null;
                if (payloadOffset + payloadLength + BuildMeta.FooterSize > fs.Length) return null;
                return new PayloadFooter
                {
                    PayloadOffset = payloadOffset,
                    PayloadLength = payloadLength,
                    PayloadSha256 = sha,
                    StubLength = stubLength
                };
            }
        }

        public static BitmapImage LoadEmbeddedImage(string suffix)
        {
            try
            {
                var asm = Assembly.GetExecutingAssembly();
                var name = asm.GetManifestResourceNames().FirstOrDefault(n => n.EndsWith(suffix, StringComparison.OrdinalIgnoreCase));
                if (name == null) return null;
                using (var stream = asm.GetManifestResourceStream(name))
                {
                    if (stream == null) return null;
                    var img = new BitmapImage();
                    img.BeginInit();
                    img.CacheOption = BitmapCacheOption.OnLoad;
                    img.StreamSource = stream;
                    img.EndInit();
                    img.Freeze();
                    return img;
                }
            }
            catch { return null; }
        }

        public static string BytesToHex(byte[] data)
        {
            var sb = new StringBuilder(data.Length * 2);
            for (int i = 0; i < data.Length; i++) sb.Append(data[i].ToString("x2"));
            return sb.ToString();
        }

        public static bool ConstantTimeEquals(byte[] a, byte[] b)
        {
            if (a == null || b == null || a.Length != b.Length) return false;
            int diff = 0;
            for (int i = 0; i < a.Length; i++) diff |= a[i] ^ b[i];
            return diff == 0;
        }

        public static string Extract7za(string workDir)
        {
            var asm = Assembly.GetExecutingAssembly();
            string resName = asm.GetManifestResourceNames().FirstOrDefault(n => n.EndsWith("7za.exe.gz", StringComparison.OrdinalIgnoreCase));
            if (resName == null) throw new InvalidOperationException("安装包内部解压组件缺失。");
            var outPath = System.IO.Path.Combine(workDir, "7za.exe");
            using (var raw = asm.GetManifestResourceStream(resName))
            using (var gz = new GZipStream(raw, CompressionMode.Decompress))
            using (var dest = new FileStream(outPath, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            {
                gz.CopyTo(dest);
            }
            if (!string.IsNullOrEmpty(BuildMeta.SevenZaSha256) && !BuildMeta.SevenZaSha256.StartsWith("__"))
            {
                using (var sha = SHA256.Create())
                using (var fs = File.OpenRead(outPath))
                {
                    var actual = BytesToHex(sha.ComputeHash(fs));
                    if (!string.Equals(actual, BuildMeta.SevenZaSha256, StringComparison.OrdinalIgnoreCase))
                        throw new InvalidOperationException("解压组件校验未通过，已终止安装。");
                }
            }
            return outPath;
        }

        public static string ExtractAndVerifyArchive(string exePath, PayloadFooter footer, string workDir, Action<double> onProgress, CancellationToken ct)
        {
            var archivePath = System.IO.Path.Combine(workDir, "payload.7z");
            var buf = new byte[1024 * 1024];
            long remaining = footer.PayloadLength;
            long copied = 0;
            using (var src = new FileStream(exePath, FileMode.Open, FileAccess.Read, FileShare.Read))
            using (var dst = new FileStream(archivePath, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            using (var sha = SHA256.Create())
            {
                src.Seek(footer.PayloadOffset, SeekOrigin.Begin);
                while (remaining > 0)
                {
                    ct.ThrowIfCancellationRequested();
                    int toRead = (int)Math.Min(buf.Length, remaining);
                    int n = src.Read(buf, 0, toRead);
                    if (n <= 0) throw new IOException("安装包不完整，请重新下载。");
                    sha.TransformBlock(buf, 0, n, null, 0);
                    dst.Write(buf, 0, n);
                    remaining -= n;
                    copied += n;
                    if (onProgress != null) onProgress((double)copied / footer.PayloadLength);
                }
                sha.TransformFinalBlock(new byte[0], 0, 0);
                if (!ConstantTimeEquals(sha.Hash, footer.PayloadSha256))
                    throw new InvalidDataException("安装包完整性校验失败。");
            }
            return archivePath;
        }

        public static void Run7zaExtract(string sevenZa, string archivePath, string targetDir, Action<int> onProgress, CancellationToken ct)
        {
            Directory.CreateDirectory(targetDir);
            var psi = new ProcessStartInfo
            {
                FileName = sevenZa,
                Arguments = string.Format("x -y -bsp1 -o\"{0}\" \"{1}\"", targetDir.TrimEnd('\\'), archivePath),
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                StandardOutputEncoding = Encoding.UTF8,
                StandardErrorEncoding = Encoding.UTF8
            };
            var errBuf = new StringBuilder();
            using (var proc = new Process { StartInfo = psi })
            {
                proc.Start();
                var reg = ct.Register(() => { try { if (!proc.HasExited) proc.Kill(); } catch { } });
                try
                {
                    var errTask = Task.Run(() =>
                    {
                        string line;
                        while ((line = proc.StandardError.ReadLine()) != null)
                            if (errBuf.Length < 4000) errBuf.AppendLine(line);
                    });
                    var pctRegex = new Regex(@"(\d{1,3})%", RegexOptions.Compiled);
                    var buffer = new char[256];
                    var lineBuf = new StringBuilder();
                    int read;
                    while ((read = proc.StandardOutput.Read(buffer, 0, buffer.Length)) > 0)
                    {
                        for (int i = 0; i < read; i++)
                        {
                            char c = buffer[i];
                            if (c == '\r' || c == '\n')
                            {
                                var text = lineBuf.ToString().Trim();
                                lineBuf.Clear();
                                if (text.Length == 0) continue;
                                var m = pctRegex.Match(text);
                                int pct;
                                if (m.Success && int.TryParse(m.Groups[1].Value, out pct) && onProgress != null)
                                    onProgress(Math.Min(100, Math.Max(0, pct)));
                            }
                            else lineBuf.Append(c);
                        }
                    }
                    proc.WaitForExit();
                    errTask.Wait(2000);
                    ct.ThrowIfCancellationRequested();
                    if (proc.ExitCode != 0)
                        throw new IOException("解压失败（" + proc.ExitCode + "）：" + errBuf.ToString().Trim());
                }
                finally { reg.Dispose(); }
            }
        }

        public static void WriteUninstallerStub(string exePath, PayloadFooter footer, string targetDir)
        {
            var destPath = System.IO.Path.Combine(targetDir, BuildMeta.UninstallExeName);
            if (string.Equals(System.IO.Path.GetFullPath(exePath), System.IO.Path.GetFullPath(destPath), StringComparison.OrdinalIgnoreCase))
                return;
            var tmpPath = destPath + ".tmp";
            try
            {
                using (var src = new FileStream(exePath, FileMode.Open, FileAccess.Read, FileShare.Read))
                using (var dst = new FileStream(tmpPath, FileMode.Create, FileAccess.Write, FileShare.None))
                {
                    var buf = new byte[256 * 1024];
                    long rem = footer.StubLength;
                    while (rem > 0)
                    {
                        int n = src.Read(buf, 0, (int)Math.Min(buf.Length, rem));
                        if (n <= 0) break;
                        dst.Write(buf, 0, n);
                        rem -= n;
                    }
                }
                if (File.Exists(destPath)) File.Delete(destPath);
                File.Move(tmpPath, destPath);
            }
            finally { try { if (File.Exists(tmpPath)) File.Delete(tmpPath); } catch { } }
        }
    }

    internal static class SystemIntegration
    {
        private const string UninstallRegPath = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\" + BuildMeta.AppId;

        public static string DefaultInstallDir()
        {
            var local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            return System.IO.Path.Combine(local, "Programs", BuildMeta.ProductName);
        }

        public static string ReadRegisteredInstallDir()
        {
            try
            {
                using (var key = Registry.CurrentUser.OpenSubKey(UninstallRegPath))
                {
                    var val = key != null ? key.GetValue("InstallLocation") as string : null;
                    if (!string.IsNullOrWhiteSpace(val)) return val.Trim();
                }
            }
            catch { }
            return DefaultInstallDir();
        }

        public static string ReadMigratedDataDir(string targetDir)
        {
            try
            {
                var ptr = System.IO.Path.Combine(targetDir, "data-location.json");
                if (!File.Exists(ptr)) return null;
                var txt = File.ReadAllText(ptr, Encoding.UTF8);
                var m = Regex.Match(txt, "\"dir\"\\s*:\\s*\"([^\"]+)\"");
                if (m.Success) return Regex.Unescape(m.Groups[1].Value);
            }
            catch { }
            return null;
        }

        public static string CompactPath(string full)
        {
            if (string.IsNullOrWhiteSpace(full)) return "";
            var norm = full.TrimEnd('\\');
            if (norm.Length <= 38) return norm;
            var parts = norm.Split(new[] { '\\' }, StringSplitOptions.RemoveEmptyEntries);
            if (parts.Length >= 3)
                return parts[0] + @"\…\" + parts[parts.Length - 2] + @"\" + parts[parts.Length - 1];
            return "…" + norm.Substring(norm.Length - 36);
        }

        public static string ValidateTargetDir(string raw)
        {
            if (string.IsNullOrWhiteSpace(raw)) return "请选择有效目录";
            string full;
            try { full = System.IO.Path.GetFullPath(raw.Trim()); }
            catch { return "路径格式无效"; }
            if (full.Length > 180) return "路径过长";
            if (full.StartsWith(@"\\", StringComparison.Ordinal)) return "请选择本地磁盘";
            var root = System.IO.Path.GetPathRoot(full);
            if (string.IsNullOrEmpty(root) || string.Equals(full.TrimEnd('\\'), root.TrimEnd('\\'), StringComparison.OrdinalIgnoreCase))
                return "请勿直接安装到磁盘根目录";
            var winDir = Environment.GetFolderPath(Environment.SpecialFolder.Windows).TrimEnd('\\');
            var usersDir = System.IO.Path.GetDirectoryName(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile).TrimEnd('\\')) ?? "";
            var trimmed = full.TrimEnd('\\');
            if (string.Equals(trimmed, winDir, StringComparison.OrdinalIgnoreCase) ||
                trimmed.StartsWith(winDir + "\\", StringComparison.OrdinalIgnoreCase) ||
                string.Equals(trimmed, usersDir, StringComparison.OrdinalIgnoreCase))
                return "不能安装到系统保护目录";
            try
            {
                var drive = new DriveInfo(root);
                if (!drive.IsReady) return "目标磁盘未就绪";
                if (drive.AvailableFreeSpace < BuildMeta.RequiredFreeBytes)
                    return string.Format("磁盘空间不足（需 {0} MB）", BuildMeta.RequiredFreeBytes / (1024 * 1024));
            }
            catch { }
            return null;
        }

        public static List<Process> FindRunningInstances(string targetDir)
        {
            var list = new List<Process>();
            var names = new[] { "Aieyra with", "with-host" };
            var normTarget = string.IsNullOrWhiteSpace(targetDir) ? "" : System.IO.Path.GetFullPath(targetDir).TrimEnd('\\') + "\\";
            foreach (var name in names)
            {
                try
                {
                    foreach (var p in Process.GetProcessesByName(name))
                    {
                        try
                        {
                            if (p.HasExited) { p.Dispose(); continue; }
                            if (!string.IsNullOrEmpty(normTarget))
                            {
                                string path = null;
                                try { path = p.MainModule != null ? p.MainModule.FileName : null; } catch { }
                                if (!string.IsNullOrEmpty(path) && !path.StartsWith(normTarget, StringComparison.OrdinalIgnoreCase))
                                {
                                    p.Dispose();
                                    continue;
                                }
                            }
                            list.Add(p);
                        }
                        catch { p.Dispose(); }
                    }
                }
                catch { }
            }
            return list;
        }

        public static void CloseRunningInstances(string targetDir)
        {
            var procs = FindRunningInstances(targetDir);
            foreach (var p in procs) { try { p.CloseMainWindow(); } catch { } }
            var deadline = DateTime.UtcNow.AddSeconds(4);
            while (DateTime.UtcNow < deadline && procs.Any(p => { try { return !p.HasExited; } catch { return false; } }))
                Thread.Sleep(120);
            foreach (var p in procs)
            {
                try { if (!p.HasExited) p.Kill(); } catch { }
                try { p.Dispose(); } catch { }
            }
            Thread.Sleep(250);
        }

        public static void CreateShortcut(string linkPath, string targetExe, string workDir, string description)
        {
            CreateShortcut(linkPath, targetExe, null, workDir, targetExe + ",0", description);
        }

        public static void CreateShortcut(string linkPath, string targetExe, string arguments, string workDir, string iconLocation, string description)
        {
            try
            {
                var dir = System.IO.Path.GetDirectoryName(linkPath);
                if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
                var shellType = Type.GetTypeFromProgID("WScript.Shell");
                if (shellType == null) return;
                dynamic shell = Activator.CreateInstance(shellType);
                try
                {
                    dynamic sc = shell.CreateShortcut(linkPath);
                    sc.TargetPath = targetExe;
                    if (!string.IsNullOrEmpty(arguments)) sc.Arguments = arguments;
                    sc.WorkingDirectory = workDir;
                    sc.IconLocation = !string.IsNullOrEmpty(iconLocation) ? iconLocation : targetExe + ",0";
                    sc.Description = description;
                    sc.Save();
                    Marshal.FinalReleaseComObject(sc);
                }
                finally { Marshal.FinalReleaseComObject(shell); }
            }
            catch { }
        }

        public static string DesktopShortcutPath()
        {
            return System.IO.Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), BuildMeta.ProductName + ".lnk");
        }

        public static string DesktopWebUiShortcutPath()
        {
            return System.IO.Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), BuildMeta.ProductName + " WebUI.lnk");
        }

        public static string StartMenuShortcutPath()
        {
            return System.IO.Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), BuildMeta.ProductName + ".lnk");
        }

        public static string StartMenuWebUiShortcutPath()
        {
            return System.IO.Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), BuildMeta.ProductName + " WebUI.lnk");
        }

        public static void CreateAllShortcuts(string targetDir, bool desktop, bool startMenu)
        {
            var appExe = System.IO.Path.Combine(targetDir, BuildMeta.MainExeName);
            var hostExe = System.IO.Path.Combine(targetDir, "resources", "with-host.exe");
            var appIcon = appExe + ",0";
            if (desktop)
            {
                CreateShortcut(DesktopShortcutPath(), appExe, null, targetDir, appIcon, "Aieyra with 桌面程序");
                if (File.Exists(hostExe))
                    CreateShortcut(DesktopWebUiShortcutPath(), hostExe, "--web", targetDir, System.IO.Path.Combine(targetDir, "WebUI.ico") + ",0", "Aieyra with WebUI");
            }
            if (startMenu)
            {
                CreateShortcut(StartMenuShortcutPath(), appExe, null, targetDir, appIcon, "Aieyra with 桌面程序");
                if (File.Exists(hostExe))
                    CreateShortcut(StartMenuWebUiShortcutPath(), hostExe, "--web", targetDir, System.IO.Path.Combine(targetDir, "WebUI.ico") + ",0", "Aieyra with WebUI");
            }
        }

        public static void RegisterUninstallEntry(string targetDir, long installedBytes)
        {
            var exePath = System.IO.Path.Combine(targetDir, BuildMeta.MainExeName);
            var uninstPath = System.IO.Path.Combine(targetDir, BuildMeta.UninstallExeName);
            using (var key = Registry.CurrentUser.CreateSubKey(UninstallRegPath))
            {
                if (key == null) return;
                key.SetValue("DisplayName", BuildMeta.ProductName);
                key.SetValue("DisplayVersion", BuildMeta.Version);
                key.SetValue("Publisher", BuildMeta.Publisher);
                key.SetValue("DisplayIcon", exePath + ",0");
                key.SetValue("InstallLocation", targetDir);
                key.SetValue("UninstallString", "\"" + uninstPath + "\" --uninstall");
                key.SetValue("QuietUninstallString", "\"" + uninstPath + "\" --uninstall /S");
                key.SetValue("EstimatedSize", (int)Math.Max(1, installedBytes / 1024), RegistryValueKind.DWord);
                key.SetValue("NoModify", 1, RegistryValueKind.DWord);
                key.SetValue("NoRepair", 1, RegistryValueKind.DWord);
                key.SetValue("InstallDate", DateTime.Now.ToString("yyyyMMdd"));
            }
        }

        public static void RemoveUninstallEntry()
        {
            try { Registry.CurrentUser.DeleteSubKeyTree(UninstallRegPath, false); } catch { }
        }

        public static void RemoveShortcuts()
        {
            foreach (var p in new[] { DesktopShortcutPath(), DesktopWebUiShortcutPath(), StartMenuShortcutPath(), StartMenuWebUiShortcutPath() })
            {
                try { if (File.Exists(p)) File.Delete(p); } catch { }
            }
        }

        public static long DirectorySize(string dir)
        {
            long sum = 0;
            try
            {
                foreach (var f in Directory.EnumerateFiles(dir, "*", SearchOption.AllDirectories))
                    try { sum += new FileInfo(f).Length; } catch { }
            }
            catch { }
            return sum;
        }

        public static void PerformUninstallFiles(string targetDir, string selfExe, bool keepData)
        {
            var selfFull = System.IO.Path.GetFullPath(selfExe);
            var dataDir = System.IO.Path.GetFullPath(System.IO.Path.Combine(targetDir, "data"));
            var pointerFile = System.IO.Path.GetFullPath(System.IO.Path.Combine(targetDir, "data-location.json"));
            var migratedDir = !keepData ? ReadMigratedDataDir(targetDir) : null;

            if (Directory.Exists(targetDir))
            {
                foreach (var file in Directory.EnumerateFiles(targetDir, "*", SearchOption.AllDirectories).ToList())
                {
                    var full = System.IO.Path.GetFullPath(file);
                    if (string.Equals(full, selfFull, StringComparison.OrdinalIgnoreCase)) continue;
                    if (keepData)
                    {
                        if (string.Equals(full, pointerFile, StringComparison.OrdinalIgnoreCase)) continue;
                        if (full.StartsWith(dataDir + "\\", StringComparison.OrdinalIgnoreCase)) continue;
                    }
                    try { File.Delete(file); } catch { }
                }
                foreach (var dir in Directory.EnumerateDirectories(targetDir, "*", SearchOption.AllDirectories).OrderByDescending(d => d.Length).ToList())
                {
                    var full = System.IO.Path.GetFullPath(dir);
                    if (keepData && (string.Equals(full, dataDir, StringComparison.OrdinalIgnoreCase) || full.StartsWith(dataDir + "\\", StringComparison.OrdinalIgnoreCase)))
                        continue;
                    try { if (!Directory.EnumerateFileSystemEntries(dir).Any()) Directory.Delete(dir, false); } catch { }
                }
            }

            if (!keepData)
            {
                if (!string.IsNullOrWhiteSpace(migratedDir) && Directory.Exists(migratedDir))
                    try { Directory.Delete(migratedDir, true); } catch { }
                var legacyRoaming = System.IO.Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), BuildMeta.ProductName);
                try { if (Directory.Exists(legacyRoaming)) Directory.Delete(legacyRoaming, true); } catch { }
            }

            // Schedule self-cleanup: if keeping data inside <targetDir>\data, ONLY delete the uninstaller exe!
            try
            {
                var safeSelf = selfFull.Replace("\"", "");
                var safeDir = System.IO.Path.GetFullPath(targetDir).Replace("\"", "");
                var cmd = keepData
                    ? "/C ping -n 2 127.0.0.1 >nul & del /f /q \"" + safeSelf + "\" & rmdir \"" + safeDir + "\" 2>nul"
                    : "/C ping -n 2 127.0.0.1 >nul & rmdir /s /q \"" + safeDir + "\"";
                Process.Start(new ProcessStartInfo
                {
                    FileName = System.IO.Path.Combine(Environment.SystemDirectory, "cmd.exe"),
                    Arguments = cmd,
                    UseShellExecute = false,
                    CreateNoWindow = true,
                    WindowStyle = ProcessWindowStyle.Hidden
                });
            }
            catch { }
        }
    }

    internal sealed class DustMote
    {
        public Ellipse Dot;
        public double X, Y, Vx, Vy, Phase, BaseAlpha, Size;
    }

    internal sealed class SetupWindow : Window
    {
        private readonly InstallOptions _opts;
        private readonly string _selfExe;
        private readonly PayloadFooter _footer;
        private CancellationTokenSource _cts;

        private readonly Canvas _dustLayer;
        private readonly List<DustMote> _motes = new List<DustMote>();
        private readonly Image _planaImg;
        private readonly ScaleTransform _planaScale;
        private readonly TranslateTransform _planaPan;

        private readonly Grid _welcomeView;
        private readonly Border _welcomeBottomBar;
        private readonly Border _settingsBackdrop;
        private readonly TextBlock _pathButtonLabel;
        private readonly TextBlock _errorText;
        private readonly Border _settingsOverlay;
        private readonly TranslateTransform _settingsSlide;
        private readonly TextBox _pathBox;
        private readonly CheckBox _chkDesktop;
        private readonly CheckBox _chkStartMenu;
        private readonly TranslateTransform _ctaSheen;

        private readonly Grid _runningView;
        private readonly Grid _installingView;
        private readonly TextBlock _bigPercent;
        private readonly TextBlock _stageLabel;
        private readonly Border _railTrack;
        private readonly Border _railFill;
        private readonly TranslateTransform _railGlint;

        private readonly Grid _doneView;
        private readonly Path _doneCheck;
        private readonly TextBlock _doneTitle;
        private readonly Button _launchBtn;

        private readonly Grid _uninstallView;
        private readonly TextBlock _uninstallPath;
        private readonly CheckBox _chkKeepData;

        private readonly Stopwatch _clock = Stopwatch.StartNew();
        private double _lastTick;
        private double _targetProgress;
        private double _smoothProgress;
        private string _activeMode = "welcome";
        private bool _settingsOpen;
        private bool _isWorking;
        private double _checkDraw;

        private static Color C(byte a, byte r, byte g, byte b) { return Color.FromArgb(a, r, g, b); }
        private static SolidColorBrush B(byte a, byte r, byte g, byte b)
        {
            var br = new SolidColorBrush(Color.FromArgb(a, r, g, b));
            br.Freeze();
            return br;
        }

        public SetupWindow(InstallOptions opts, string selfExe, PayloadFooter footer)
        {
            _opts = opts;
            _selfExe = selfExe;
            _footer = footer;

            Title = opts.UninstallMode ? "卸载 " + BuildMeta.ProductName : BuildMeta.ProductName;
            Width = 620;
            Height = 360;
            WindowStyle = WindowStyle.None;
            AllowsTransparency = false; // Native DWM hardware compositing -> ZERO jagged edges!
            ResizeMode = ResizeMode.NoResize;
            Background = B(255, 8, 8, 10);
            WindowStartupLocation = WindowStartupLocation.CenterScreen;
            UseLayoutRounding = true;
            SnapsToDevicePixels = true;
            TextOptions.SetTextFormattingMode(this, TextFormattingMode.Ideal);
            TextOptions.SetTextRenderingMode(this, TextRenderingMode.ClearType);
            FontFamily = new FontFamily("Segoe UI Variable Display, Segoe UI Variable Text, Microsoft YaHei UI, Segoe UI");

            WindowChrome.SetWindowChrome(this, new WindowChrome
            {
                CaptionHeight = 0,
                CornerRadius = new CornerRadius(0),
                GlassFrameThickness = new Thickness(0),
                ResizeBorderThickness = new Thickness(0),
                UseAeroCaptionButtons = false
            });

            var root = new Grid { Background = B(255, 8, 8, 10), ClipToBounds = true };
            root.MouseLeftButtonDown += (s, e) =>
            {
                if (e.ButtonState == MouseButtonState.Pressed && (e.OriginalSource is Grid || e.OriginalSource is Image || e.OriginalSource is Canvas))
                    try { DragMove(); } catch { }
            };

            // === LAYER 1: Real Aieyra Plana Monochrome Cinema Backdrop ===
            var planaSource = PayloadEngine.LoadEmbeddedImage("plana.png");
            _planaScale = new ScaleTransform(1.02, 1.02, 410, 175);
            _planaPan = new TranslateTransform(0, 0);
            var planaTransform = new TransformGroup();
            planaTransform.Children.Add(_planaScale);
            planaTransform.Children.Add(_planaPan);

            _planaImg = new Image
            {
                Source = planaSource,
                Stretch = Stretch.UniformToFill,
                HorizontalAlignment = HorizontalAlignment.Right,
                VerticalAlignment = VerticalAlignment.Center,
                Width = 520,
                Height = 360,
                Opacity = 0.42,
                RenderTransform = planaTransform,
                IsHitTestVisible = false
            };
            RenderOptions.SetBitmapScalingMode(_planaImg, BitmapScalingMode.HighQuality);
            root.Children.Add(_planaImg);

            // Editorial cinema vignette: pure obsidian left & bottom so Swiss typography floats cleanly
            var hMask = new Rectangle
            {
                IsHitTestVisible = false,
                Fill = new LinearGradientBrush(
                    new GradientStopCollection
                    {
                        new GradientStop(C(255, 8, 8, 10), 0.0),
                        new GradientStop(C(246, 8, 8, 10), 0.34),
                        new GradientStop(C(128, 8, 8, 10), 0.65),
                        new GradientStop(C(68, 8, 8, 10), 1.0)
                    },
                    new Point(0, 0.5),
                    new Point(1, 0.5))
            };
            root.Children.Add(hMask);

            var vMask = new Rectangle
            {
                IsHitTestVisible = false,
                Fill = new LinearGradientBrush(
                    new GradientStopCollection
                    {
                        new GradientStop(C(130, 8, 8, 10), 0.0),
                        new GradientStop(C(20, 8, 8, 10), 0.35),
                        new GradientStop(C(175, 8, 8, 10), 0.78),
                        new GradientStop(C(252, 8, 8, 10), 1.0)
                    },
                    new Point(0.5, 0),
                    new Point(0.5, 1))
            };
            root.Children.Add(vMask);

            // Subtle architectural hairline top light catch
            root.Children.Add(new Border
            {
                Height = 1,
                VerticalAlignment = VerticalAlignment.Top,
                IsHitTestVisible = false,
                Background = new LinearGradientBrush(
                    new GradientStopCollection
                    {
                        new GradientStop(C(0, 255, 255, 255), 0),
                        new GradientStop(C(44, 255, 255, 255), 0.32),
                        new GradientStop(C(18, 255, 255, 255), 0.75),
                        new GradientStop(C(0, 255, 255, 255), 1)
                    }, 0)
            });

            // === LAYER 2: Quiet Floating Monochrome Silver Dust (60 FPS) ===
            _dustLayer = new Canvas { IsHitTestVisible = false };
            var rng = new Random(20261222);
            for (int i = 0; i < 20; i++)
            {
                double sz = 1.2 + rng.NextDouble() * 1.6;
                var dot = new Ellipse { Width = sz, Height = sz, Fill = B(255, 238, 238, 242), IsHitTestVisible = false };
                _dustLayer.Children.Add(dot);
                _motes.Add(new DustMote
                {
                    Dot = dot,
                    X = rng.NextDouble() * 620,
                    Y = rng.NextDouble() * 360,
                    Vx = -4.5 - rng.NextDouble() * 7.0,
                    Vy = -2.0 + rng.NextDouble() * 4.0,
                    Phase = rng.NextDouble() * Math.PI * 2,
                    BaseAlpha = 0.08 + rng.NextDouble() * 0.24,
                    Size = sz
                });
            }
            root.Children.Add(_dustLayer);

            // === LAYER 3: Clean Drag Strip + Minimal Top-Right Controls ONLY (Zero Left Clutter!) ===
            var dragStrip = new Grid { Height = 44, VerticalAlignment = VerticalAlignment.Top, Background = Brushes.Transparent };
            dragStrip.MouseLeftButtonDown += (s, e) => { if (e.ButtonState == MouseButtonState.Pressed) try { DragMove(); } catch { } };
            var controls = new StackPanel
            {
                Orientation = Orientation.Horizontal,
                HorizontalAlignment = HorizontalAlignment.Right,
                VerticalAlignment = VerticalAlignment.Center,
                Margin = new Thickness(0, 6, 12, 0)
            };
            var minBtn = MakeChromeIconButton("M 0,0 L 9,0", "最小化", false);
            minBtn.Click += (s, e) => WindowState = WindowState.Minimized;
            var closeBtn = MakeChromeIconButton("M 0,0 L 8,8 M 8,0 L 0,8", "关闭", true);
            closeBtn.Margin = new Thickness(4, 0, 0, 0);
            closeBtn.Click += (s, e) => AttemptClose();
            controls.Children.Add(minBtn);
            controls.Children.Add(closeBtn);
            dragStrip.Children.Add(controls);
            Panel.SetZIndex(dragStrip, 30);
            root.Children.Add(dragStrip);

            // === VIEW 1: WELCOME (Pure Luxury Editorial Monochrome) ===
            _welcomeView = new Grid();
            _welcomeView.RowDefinitions.Add(new RowDefinition { Height = new GridLength(1, GridUnitType.Star) });
            _welcomeView.RowDefinitions.Add(new RowDefinition { Height = new GridLength(74) });

            var heroLeft = new StackPanel
            {
                VerticalAlignment = VerticalAlignment.Center,
                HorizontalAlignment = HorizontalAlignment.Left,
                Margin = new Thickness(44, 16, 44, 0)
            };
            var brandRow = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
            var sealSrc = PayloadEngine.LoadEmbeddedImage("seal.png");
            if (sealSrc != null)
            {
                var sealImg = new Image
                {
                    Source = sealSrc,
                    Width = 38,
                    Height = 38,
                    Margin = new Thickness(0, 0, 15, 0),
                    VerticalAlignment = VerticalAlignment.Center
                };
                RenderOptions.SetBitmapScalingMode(sealImg, BitmapScalingMode.HighQuality);
                brandRow.Children.Add(sealImg);
            }
            var wordmark = new TextBlock { VerticalAlignment = VerticalAlignment.Center };
            wordmark.Inlines.Add(new Run("Aieyra")
            {
                FontSize = 30,
                FontWeight = FontWeights.SemiBold,
                Foreground = B(255, 248, 248, 250)
            });
            wordmark.Inlines.Add(new Run(" with")
            {
                FontSize = 30,
                FontWeight = FontWeights.Light,
                Foreground = B(255, 156, 156, 166)
            });
            brandRow.Children.Add(wordmark);
            heroLeft.Children.Add(brandRow);

            _errorText = new TextBlock
            {
                Foreground = B(255, 232, 134, 126),
                FontSize = 12,
                Margin = new Thickness(2, 14, 0, 0),
                Visibility = Visibility.Collapsed
            };
            heroLeft.Children.Add(_errorText);
            Grid.SetRow(heroLeft, 0);
            _welcomeView.Children.Add(heroLeft);

            // Bottom Architectural Bar
            _welcomeBottomBar = new Border
            {
                BorderBrush = B(22, 255, 255, 255),
                BorderThickness = new Thickness(0, 1, 0, 0),
                Background = B(186, 8, 8, 10),
                Padding = new Thickness(44, 0, 44, 0)
            };
            var bottomGrid = new Grid();
            bottomGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            bottomGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

            // Quiet path trigger on bottom-left
            var pathBtn = new Button
            {
                HorizontalAlignment = HorizontalAlignment.Left,
                VerticalAlignment = VerticalAlignment.Center,
                Cursor = Cursors.Hand,
                Foreground = B(176, 204, 204, 212),
                Padding = new Thickness(0, 6, 10, 6)
            };
            var pathBtnRow = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
            pathBtnRow.Children.Add(new Path
            {
                Data = Geometry.Parse("M 1,2.5 C 1,1.7 1.7,1 2.5,1 L 5.6,1 L 7,2.6 L 12.5,2.6 C 13.3,2.6 14,3.3 14,4.1 L 14,10.5 C 14,11.3 13.3,12 12.5,12 L 2.5,12 C 1.7,12 1,11.3 1,10.5 Z"),
                Stroke = B(162, 204, 204, 214),
                StrokeThickness = 1.15,
                Margin = new Thickness(0, 0, 8, 0),
                VerticalAlignment = VerticalAlignment.Center
            });
            _pathButtonLabel = new TextBlock
            {
                Text = SystemIntegration.CompactPath(_opts.TargetDir),
                FontSize = 11.5,
                VerticalAlignment = VerticalAlignment.Center,
                TextTrimming = TextTrimming.CharacterEllipsis,
                MaxWidth = 320
            };
            pathBtnRow.Children.Add(_pathButtonLabel);
            pathBtn.Content = pathBtnRow;
            pathBtn.Template = MakeGhostLinkTemplate();
            pathBtn.ToolTip = "更改安装位置与选项";
            pathBtn.Click += (s, e) => SetSettingsOverlay(true);
            Grid.SetColumn(pathBtn, 0);
            bottomGrid.Children.Add(pathBtn);

            // Crisp monochrome primary CTA on bottom-right
            _ctaSheen = new TranslateTransform(-120, 0);
            var installBtn = MakePrimaryButton("安装", _ctaSheen);
            installBtn.Width = 112;
            installBtn.Height = 36;
            installBtn.Click += (s, e) => BeginInstallFlow();
            Grid.SetColumn(installBtn, 1);
            bottomGrid.Children.Add(installBtn);

            _welcomeBottomBar.Child = bottomGrid;
            Grid.SetRow(_welcomeBottomBar, 1);
            _welcomeView.Children.Add(_welcomeBottomBar);
            root.Children.Add(_welcomeView);

            // === SLIDE-UP INSTALL SETTINGS TRAY (100% opaque — zero bleed-through, click outside to dismiss) ===
            _settingsBackdrop = new Border
            {
                Visibility = Visibility.Collapsed,
                Background = B(115, 4, 4, 6)
            };
            _settingsBackdrop.MouseLeftButtonDown += (s, e) => SetSettingsOverlay(false);
            Panel.SetZIndex(_settingsBackdrop, 18);
            root.Children.Add(_settingsBackdrop);

            _settingsSlide = new TranslateTransform(0, 210);
            _settingsOverlay = new Border
            {
                Visibility = Visibility.Collapsed,
                VerticalAlignment = VerticalAlignment.Bottom,
                Background = B(255, 13, 13, 16),
                BorderBrush = B(32, 255, 255, 255),
                BorderThickness = new Thickness(0, 1, 0, 0),
                Padding = new Thickness(44, 22, 44, 24),
                RenderTransform = _settingsSlide
            };
            Panel.SetZIndex(_settingsOverlay, 20);
            var setStack = new StackPanel();
            var setHead = new Grid { Margin = new Thickness(0, 0, 0, 14) };
            setHead.Children.Add(new TextBlock
            {
                Text = "安装位置",
                FontSize = 13,
                FontWeight = FontWeights.Medium,
                Foreground = B(240, 244, 244, 248),
                VerticalAlignment = VerticalAlignment.Center
            });
            var setDoneBtn = new Button
            {
                Content = "完成",
                HorizontalAlignment = HorizontalAlignment.Right,
                Cursor = Cursors.Hand,
                Foreground = B(220, 230, 230, 238),
                FontSize = 12,
                Padding = new Thickness(8, 3, 0, 3)
            };
            setDoneBtn.Template = MakeGhostLinkTemplate();
            setDoneBtn.Click += (s, e) => SetSettingsOverlay(false);
            setHead.Children.Add(setDoneBtn);
            setStack.Children.Add(setHead);

            var pathEditRow = new Grid();
            pathEditRow.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            pathEditRow.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            var pathFieldBorder = new Border
            {
                CornerRadius = new CornerRadius(8),
                Background = B(255, 20, 20, 24),
                BorderBrush = B(34, 255, 255, 255),
                BorderThickness = new Thickness(1),
                Padding = new Thickness(12, 0, 12, 0),
                Height = 36
            };
            _pathBox = new TextBox
            {
                Text = _opts.TargetDir,
                Background = Brushes.Transparent,
                BorderThickness = new Thickness(0),
                Foreground = B(242, 240, 240, 245),
                CaretBrush = Brushes.White,
                FontSize = 12,
                VerticalContentAlignment = VerticalAlignment.Center
            };
            _pathBox.TextChanged += (s, e) =>
            {
                _opts.TargetDir = _pathBox.Text.Trim();
                _pathButtonLabel.Text = SystemIntegration.CompactPath(_opts.TargetDir);
                _errorText.Visibility = Visibility.Collapsed;
            };
            pathFieldBorder.Child = _pathBox;
            Grid.SetColumn(pathFieldBorder, 0);
            pathEditRow.Children.Add(pathFieldBorder);

            var browseBtn = MakeSecondaryButton("更改");
            browseBtn.Height = 36;
            browseBtn.Padding = new Thickness(16, 0, 16, 0);
            browseBtn.Margin = new Thickness(8, 0, 0, 0);
            browseBtn.Click += (s, e) => BrowseInstallFolder();
            Grid.SetColumn(browseBtn, 1);
            pathEditRow.Children.Add(browseBtn);
            setStack.Children.Add(pathEditRow);

            var checks = new StackPanel { Orientation = Orientation.Horizontal, Margin = new Thickness(0, 14, 0, 0) };
            _chkDesktop = MakeCheck("桌面快捷方式", _opts.DesktopShortcut);
            _chkDesktop.Checked += (s, e) => _opts.DesktopShortcut = true;
            _chkDesktop.Unchecked += (s, e) => _opts.DesktopShortcut = false;
            _chkStartMenu = MakeCheck("开始菜单", _opts.StartMenuShortcut);
            _chkStartMenu.Margin = new Thickness(24, 0, 0, 0);
            _chkStartMenu.Checked += (s, e) => _opts.StartMenuShortcut = true;
            _chkStartMenu.Unchecked += (s, e) => _opts.StartMenuShortcut = false;
            checks.Children.Add(_chkDesktop);
            checks.Children.Add(_chkStartMenu);
            setStack.Children.Add(checks);

            setStack.Children.Add(new TextBlock
            {
                Text = "数据与缓存默认保存在安装目录 data\\，装完后可在应用内迁移",
                FontSize = 11,
                Foreground = B(125, 182, 182, 192),
                Margin = new Thickness(0, 12, 0, 0)
            });
            _settingsOverlay.Child = setStack;
            root.Children.Add(_settingsOverlay);

            // === VIEW 2: RUNNING INSTANCE ===
            _runningView = new Grid { Visibility = Visibility.Collapsed };
            _runningView.RowDefinitions.Add(new RowDefinition { Height = new GridLength(1, GridUnitType.Star) });
            _runningView.RowDefinitions.Add(new RowDefinition { Height = new GridLength(74) });
            var runBody = new StackPanel { VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(44, 16, 44, 0) };
            runBody.Children.Add(new TextBlock
            {
                Text = "Aieyra with 正在运行",
                FontSize = 22,
                FontWeight = FontWeights.Medium,
                Foreground = B(255, 248, 248, 250)
            });
            runBody.Children.Add(new TextBlock
            {
                Text = "关闭后自动继续，本地数据保留",
                FontSize = 12.5,
                Foreground = B(168, 188, 188, 198),
                Margin = new Thickness(0, 8, 0, 0)
            });
            Grid.SetRow(runBody, 0);
            _runningView.Children.Add(runBody);

            var runFoot = new Border
            {
                BorderBrush = B(22, 255, 255, 255),
                BorderThickness = new Thickness(0, 1, 0, 0),
                Background = B(175, 8, 8, 10),
                Padding = new Thickness(44, 0, 44, 0)
            };
            var runBtns = new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Right, VerticalAlignment = VerticalAlignment.Center };
            var backRunBtn = MakeSecondaryButton("返回");
            backRunBtn.Height = 36;
            backRunBtn.Padding = new Thickness(18, 0, 18, 0);
            backRunBtn.Click += (s, e) => SwitchView("welcome");
            var closeContBtn = MakePrimaryButton("关闭并继续", null);
            closeContBtn.Width = 124;
            closeContBtn.Height = 36;
            closeContBtn.Margin = new Thickness(10, 0, 0, 0);
            closeContBtn.Click += (s, e) => StartInstallWorker(true);
            runBtns.Children.Add(backRunBtn);
            runBtns.Children.Add(closeContBtn);
            runFoot.Child = runBtns;
            Grid.SetRow(runFoot, 1);
            _runningView.Children.Add(runFoot);
            root.Children.Add(_runningView);

            // === VIEW 3: INSTALLING (Ultra-Minimal Editorial Progress) ===
            _installingView = new Grid { Visibility = Visibility.Collapsed };
            _installingView.RowDefinitions.Add(new RowDefinition { Height = new GridLength(1, GridUnitType.Star) });
            _installingView.RowDefinitions.Add(new RowDefinition { Height = new GridLength(64) });

            var progCenter = new StackPanel
            {
                VerticalAlignment = VerticalAlignment.Center,
                HorizontalAlignment = HorizontalAlignment.Left,
                Margin = new Thickness(44, 18, 44, 0)
            };
            _bigPercent = new TextBlock
            {
                Text = "0%",
                FontSize = 50,
                FontWeight = FontWeights.Light,
                Foreground = B(255, 250, 250, 252)
            };
            Typography.SetNumeralAlignment(_bigPercent, FontNumeralAlignment.Tabular);
            _stageLabel = new TextBlock
            {
                Text = "校验中",
                FontSize = 12.5,
                Foreground = B(178, 198, 198, 208),
                Margin = new Thickness(3, 6, 0, 0)
            };
            progCenter.Children.Add(_bigPercent);
            progCenter.Children.Add(_stageLabel);
            Grid.SetRow(progCenter, 0);
            _installingView.Children.Add(progCenter);

            // Razor-thin 2px full-width luminous monochrome rail
            var railWrap = new Grid { VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(44, 0, 44, 0) };
            _railTrack = new Border
            {
                Height = 2,
                Background = B(32, 255, 255, 255),
                ClipToBounds = true
            };
            var railHost = new Grid { HorizontalAlignment = HorizontalAlignment.Left };
            _railFill = new Border
            {
                Height = 2,
                Width = 0,
                Background = B(255, 246, 246, 250),
                ClipToBounds = true
            };
            _railGlint = new TranslateTransform(-90, 0);
            _railFill.Child = new Border
            {
                Width = 96,
                Height = 2,
                HorizontalAlignment = HorizontalAlignment.Left,
                RenderTransform = _railGlint,
                Background = new LinearGradientBrush(
                    new GradientStopCollection
                    {
                        new GradientStop(C(0, 255, 255, 255), 0),
                        new GradientStop(C(255, 255, 255, 255), 0.5),
                        new GradientStop(C(0, 255, 255, 255), 1)
                    }, 0)
            };
            railHost.Children.Add(_railFill);
            _railTrack.Child = railHost;
            railWrap.Children.Add(_railTrack);
            Grid.SetRow(railWrap, 1);
            _installingView.Children.Add(railWrap);
            root.Children.Add(_installingView);

            // === VIEW 4: DONE ===
            _doneView = new Grid { Visibility = Visibility.Collapsed };
            _doneView.RowDefinitions.Add(new RowDefinition { Height = new GridLength(1, GridUnitType.Star) });
            _doneView.RowDefinitions.Add(new RowDefinition { Height = new GridLength(74) });

            var doneHero = new StackPanel
            {
                Orientation = Orientation.Horizontal,
                VerticalAlignment = VerticalAlignment.Center,
                Margin = new Thickness(44, 16, 44, 0)
            };
            var checkWrap = new Grid { Width = 34, Height = 34, Margin = new Thickness(0, 0, 14, 0), VerticalAlignment = VerticalAlignment.Center };
            checkWrap.Children.Add(new Ellipse { Stroke = B(72, 255, 255, 255), StrokeThickness = 1.25 });
            _doneCheck = new Path
            {
                Data = Geometry.Parse("M 10.2,16.8 L 14.8,21.4 L 24.0,12.2"),
                Stroke = B(255, 250, 250, 252),
                StrokeThickness = 1.9,
                StrokeStartLineCap = PenLineCap.Round,
                StrokeEndLineCap = PenLineCap.Round,
                StrokeLineJoin = PenLineJoin.Round,
                StrokeDashArray = new DoubleCollection { 36, 36 },
                StrokeDashOffset = 36
            };
            checkWrap.Children.Add(_doneCheck);
            doneHero.Children.Add(checkWrap);
            _doneTitle = new TextBlock
            {
                Text = "已就绪",
                FontSize = 26,
                FontWeight = FontWeights.Medium,
                Foreground = B(255, 248, 248, 250),
                VerticalAlignment = VerticalAlignment.Center
            };
            doneHero.Children.Add(_doneTitle);
            Grid.SetRow(doneHero, 0);
            _doneView.Children.Add(doneHero);

            var doneFoot = new Border
            {
                BorderBrush = B(22, 255, 255, 255),
                BorderThickness = new Thickness(0, 1, 0, 0),
                Background = B(175, 8, 8, 10),
                Padding = new Thickness(44, 0, 44, 0)
            };
            var doneBtns = new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Right, VerticalAlignment = VerticalAlignment.Center };
            var finishBtn = MakeSecondaryButton("关闭");
            finishBtn.Height = 36;
            finishBtn.Padding = new Thickness(18, 0, 18, 0);
            finishBtn.Click += (s, e) => Close();
            _launchBtn = MakePrimaryButton("启动", null);
            _launchBtn.Width = 112;
            _launchBtn.Height = 36;
            _launchBtn.Margin = new Thickness(10, 0, 0, 0);
            _launchBtn.Click += (s, e) => LaunchAndClose();
            doneBtns.Children.Add(finishBtn);
            doneBtns.Children.Add(_launchBtn);
            doneFoot.Child = doneBtns;
            Grid.SetRow(doneFoot, 1);
            _doneView.Children.Add(doneFoot);
            root.Children.Add(_doneView);

            // === VIEW 5: UNINSTALL ===
            _uninstallView = new Grid { Visibility = Visibility.Collapsed };
            _uninstallView.RowDefinitions.Add(new RowDefinition { Height = new GridLength(1, GridUnitType.Star) });
            _uninstallView.RowDefinitions.Add(new RowDefinition { Height = new GridLength(74) });

            var unBody = new StackPanel { VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(44, 16, 44, 0) };
            unBody.Children.Add(new TextBlock
            {
                Text = "卸载 Aieyra with",
                FontSize = 24,
                FontWeight = FontWeights.Medium,
                Foreground = B(255, 248, 248, 250)
            });
            _uninstallPath = new TextBlock
            {
                Text = SystemIntegration.CompactPath(_opts.TargetDir),
                FontSize = 11.5,
                Foreground = B(135, 178, 178, 188),
                Margin = new Thickness(0, 8, 0, 18)
            };
            unBody.Children.Add(_uninstallPath);
            _chkKeepData = MakeCheck("保留本地数据与缓存", _opts.KeepUserData);
            _chkKeepData.Checked += (s, e) => _opts.KeepUserData = true;
            _chkKeepData.Unchecked += (s, e) => _opts.KeepUserData = false;
            unBody.Children.Add(_chkKeepData);
            Grid.SetRow(unBody, 0);
            _uninstallView.Children.Add(unBody);

            var unFoot = new Border
            {
                BorderBrush = B(22, 255, 255, 255),
                BorderThickness = new Thickness(0, 1, 0, 0),
                Background = B(175, 8, 8, 10),
                Padding = new Thickness(44, 0, 44, 0)
            };
            var unBtns = new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Right, VerticalAlignment = VerticalAlignment.Center };
            var cancelUnBtn = MakeSecondaryButton("取消");
            cancelUnBtn.Height = 36;
            cancelUnBtn.Padding = new Thickness(18, 0, 18, 0);
            cancelUnBtn.Click += (s, e) => Close();
            var doUnBtn = MakeDangerButton("卸载");
            doUnBtn.Width = 104;
            doUnBtn.Height = 36;
            doUnBtn.Margin = new Thickness(10, 0, 0, 0);
            doUnBtn.Click += (s, e) => StartUninstallWorker();
            unBtns.Children.Add(cancelUnBtn);
            unBtns.Children.Add(doUnBtn);
            unFoot.Child = unBtns;
            Grid.SetRow(unFoot, 1);
            _uninstallView.Children.Add(unFoot);
            root.Children.Add(_uninstallView);

            Content = root;

            SourceInitialized += (s, e) => NativeDwm.ApplyNativeChrome(new WindowInteropHelper(this).Handle);
            Loaded += OnLoaded;
            Closed += OnClosed;
            KeyDown += (s, e) =>
            {
                if (e.Key == Key.Escape && !_isWorking)
                {
                    if (_settingsOpen) SetSettingsOverlay(false);
                    else Close();
                }
                else if (e.Key == Key.Enter && !_isWorking && _activeMode == "welcome" && !_settingsOpen)
                {
                    BeginInstallFlow();
                }
            };
        }

        private void OnLoaded(object sender, RoutedEventArgs e)
        {
            CompositionTarget.Rendering += OnRenderFrame;
            if (!string.IsNullOrEmpty(_opts.PreviewMode))
            {
                if (!string.IsNullOrEmpty(_opts.ScreenshotPath))
                {
                    Topmost = true;
                    Activate();
                }
                ApplyPreviewMode(_opts.PreviewMode);
                if (!string.IsNullOrEmpty(_opts.ScreenshotPath))
                {
                    var timer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(750) };
                    timer.Tick += (ts, te) =>
                    {
                        timer.Stop();
                        CaptureRealWindowScreenshot(_opts.ScreenshotPath);
                        Close();
                    };
                    timer.Start();
                }
                return;
            }
            if (_opts.UninstallMode) SwitchView("uninstall");
        }

        private void ApplyPreviewMode(string mode)
        {
            var m = mode.ToLowerInvariant();
            if (m == "options")
            {
                SwitchView("welcome");
                SetSettingsOverlay(true);
            }
            else if (m == "installing")
            {
                SwitchView("installing");
                _targetProgress = 0.68;
                _smoothProgress = 0.68;
                _stageLabel.Text = "安装中";
            }
            else if (m == "done")
            {
                _checkDraw = 1.0;
                _doneCheck.StrokeDashOffset = 0;
                SwitchView("done");
            }
            else if (m == "running")
            {
                SwitchView("running");
            }
            else if (m == "uninstall")
            {
                SwitchView("uninstall");
            }
            else
            {
                SwitchView("welcome");
            }
        }

        private void CaptureRealWindowScreenshot(string path)
        {
            try
            {
                UpdateLayout();
                var hwnd = new WindowInteropHelper(this).Handle;
                NativeDwm.RECT r;
                if (NativeDwm.TryGetExtendedBounds(hwnd, out r) && r.Right > r.Left && r.Bottom > r.Top)
                {
                    int pad = 28;
                    int x = Math.Max(0, r.Left - pad);
                    int y = Math.Max(0, r.Top - pad);
                    int w = (r.Right - r.Left) + pad * 2;
                    int h = (r.Bottom - r.Top) + pad * 2;
                    using (var bmp = new System.Drawing.Bitmap(w, h, System.Drawing.Imaging.PixelFormat.Format32bppArgb))
                    using (var g = System.Drawing.Graphics.FromImage(bmp))
                    {
                        g.CopyFromScreen(x, y, 0, 0, new System.Drawing.Size(w, h), System.Drawing.CopyPixelOperation.SourceCopy);
                        var dir = System.IO.Path.GetDirectoryName(System.IO.Path.GetFullPath(path));
                        if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
                        bmp.Save(path, System.Drawing.Imaging.ImageFormat.Png);
                    }
                    return;
                }
            }
            catch { }
        }

        private void OnClosed(object sender, EventArgs e)
        {
            CompositionTarget.Rendering -= OnRenderFrame;
            if (_cts != null) { try { _cts.Cancel(); } catch { } }
        }

        private void AttemptClose()
        {
            if (_isWorking && _cts != null) _cts.Cancel();
            Close();
        }

        private void SetSettingsOverlay(bool open)
        {
            _settingsOpen = open;
            if (open)
            {
                _welcomeBottomBar.Visibility = Visibility.Hidden;
                _settingsBackdrop.Visibility = Visibility.Visible;
                _settingsBackdrop.BeginAnimation(OpacityProperty, new DoubleAnimation(0, 1, TimeSpan.FromMilliseconds(200)));
                _settingsOverlay.Visibility = Visibility.Visible;
                _settingsSlide.BeginAnimation(TranslateTransform.YProperty,
                    new DoubleAnimation(190, 0, TimeSpan.FromMilliseconds(240)) { EasingFunction = new CubicEase { EasingMode = EasingMode.EaseOut } });
            }
            else
            {
                var bgAnim = new DoubleAnimation(0, TimeSpan.FromMilliseconds(160));
                bgAnim.Completed += (s, e) => { if (!_settingsOpen) _settingsBackdrop.Visibility = Visibility.Collapsed; };
                _settingsBackdrop.BeginAnimation(OpacityProperty, bgAnim);

                var anim = new DoubleAnimation(190, TimeSpan.FromMilliseconds(180)) { EasingFunction = new CubicEase { EasingMode = EasingMode.EaseIn } };
                anim.Completed += (s, e) =>
                {
                    if (!_settingsOpen)
                    {
                        _settingsOverlay.Visibility = Visibility.Collapsed;
                        _welcomeBottomBar.Visibility = Visibility.Visible;
                    }
                };
                _settingsSlide.BeginAnimation(TranslateTransform.YProperty, anim);
            }
        }

        private void BrowseInstallFolder()
        {
            using (var dlg = new System.Windows.Forms.FolderBrowserDialog())
            {
                dlg.Description = "选择 Aieyra with 安装目录";
                dlg.ShowNewFolderButton = true;
                if (Directory.Exists(_opts.TargetDir)) dlg.SelectedPath = _opts.TargetDir;
                if (dlg.ShowDialog() == System.Windows.Forms.DialogResult.OK && !string.IsNullOrWhiteSpace(dlg.SelectedPath))
                {
                    var chosen = dlg.SelectedPath.TrimEnd('\\');
                    if (!chosen.EndsWith(BuildMeta.ProductName, StringComparison.OrdinalIgnoreCase))
                        chosen = System.IO.Path.Combine(chosen, BuildMeta.ProductName);
                    _pathBox.Text = chosen;
                }
            }
        }

        private void SwitchView(string mode)
        {
            _activeMode = mode;
            if (_settingsOpen) SetSettingsOverlay(false);
            _welcomeView.Visibility = mode == "welcome" ? Visibility.Visible : Visibility.Collapsed;
            _runningView.Visibility = mode == "running" ? Visibility.Visible : Visibility.Collapsed;
            _installingView.Visibility = mode == "installing" ? Visibility.Visible : Visibility.Collapsed;
            _doneView.Visibility = mode == "done" ? Visibility.Visible : Visibility.Collapsed;
            _uninstallView.Visibility = mode == "uninstall" ? Visibility.Visible : Visibility.Collapsed;

            var panel = mode == "welcome" ? _welcomeView
                : mode == "running" ? _runningView
                : mode == "installing" ? _installingView
                : mode == "done" ? _doneView
                : _uninstallView;

            var slide = new TranslateTransform(0, 8);
            panel.RenderTransform = slide;
            panel.Opacity = 0;
            panel.BeginAnimation(OpacityProperty, new DoubleAnimation(0, 1, TimeSpan.FromMilliseconds(220)) { EasingFunction = new CubicEase { EasingMode = EasingMode.EaseOut } });
            slide.BeginAnimation(TranslateTransform.YProperty, new DoubleAnimation(8, 0, TimeSpan.FromMilliseconds(240)) { EasingFunction = new CubicEase { EasingMode = EasingMode.EaseOut } });

            double targetImgOpacity = mode == "installing" ? 0.50 : (mode == "done" ? 0.44 : 0.42);
            _planaImg.BeginAnimation(OpacityProperty, new DoubleAnimation(targetImgOpacity, TimeSpan.FromMilliseconds(360)));
        }

        private void OnRenderFrame(object sender, EventArgs e)
        {
            double now = _clock.Elapsed.TotalSeconds;
            double dt = Math.Min(0.05, Math.Max(0.001, now - _lastTick));
            _lastTick = now;

            // Ultra-subtle cinema parallax breath on Plana backdrop
            double breath = 1.025 + Math.Sin(now * 0.42) * 0.018;
            _planaScale.ScaleX = breath;
            _planaScale.ScaleY = breath;
            _planaPan.X = Math.Sin(now * 0.28) * 5.0;

            // Quiet silver dust drift
            double mult = _activeMode == "installing" ? 2.1 : 1.0;
            for (int i = 0; i < _motes.Count; i++)
            {
                var m = _motes[i];
                m.X += m.Vx * mult * dt;
                m.Y += m.Vy * mult * dt;
                if (m.X < -6) m.X = 626;
                if (m.Y < -6) m.Y = 366;
                if (m.Y > 366) m.Y = -6;
                Canvas.SetLeft(m.Dot, m.X);
                Canvas.SetTop(m.Dot, m.Y);
                m.Dot.Opacity = m.BaseAlpha * (0.65 + 0.35 * Math.Sin(now * 1.9 + m.Phase));
            }

            // Subtle specular sheen across Install CTA every 5s
            if (_activeMode == "welcome" && _ctaSheen != null)
            {
                double cycle = (now % 5.2) / 0.85;
                _ctaSheen.X = cycle <= 1.0 ? (-90 + cycle * 240) : -90;
            }

            // Smooth 60 FPS progress beam interpolation
            if (_activeMode == "installing")
            {
                _smoothProgress += (_targetProgress - _smoothProgress) * Math.Min(1.0, dt * 8.0);
                if (Math.Abs(_targetProgress - _smoothProgress) < 0.001) _smoothProgress = _targetProgress;
                _bigPercent.Text = ((int)Math.Round(_smoothProgress * 100)) + "%";
                if (_railTrack.ActualWidth > 0)
                {
                    _railFill.Width = Math.Max(4, _railTrack.ActualWidth * _smoothProgress);
                    _railGlint.X = ((now * 240) % (_railTrack.ActualWidth + 140)) - 96;
                }
            }

            // Minimal hairline checkmark draw-in on Done
            if (_activeMode == "done" && _checkDraw < 1.0)
            {
                _checkDraw = Math.Min(1.0, _checkDraw + dt * 2.8);
                double eased = 1.0 - Math.Pow(1.0 - _checkDraw, 3);
                _doneCheck.StrokeDashOffset = 36.0 * (1.0 - eased);
            }
        }

        private void BeginInstallFlow()
        {
            if (_isWorking) return;
            var err = SystemIntegration.ValidateTargetDir(_opts.TargetDir);
            if (err != null)
            {
                _errorText.Text = err;
                _errorText.Visibility = Visibility.Visible;
                return;
            }
            if (_footer == null)
            {
                _errorText.Text = "预览模式不含安装载荷";
                _errorText.Visibility = Visibility.Visible;
                return;
            }
            var running = SystemIntegration.FindRunningInstances(_opts.TargetDir);
            if (running.Count > 0)
            {
                foreach (var p in running) p.Dispose();
                SwitchView("running");
                return;
            }
            StartInstallWorker(false);
        }

        private async void StartInstallWorker(bool closeRunning)
        {
            if (_isWorking) return;
            _isWorking = true;
            _cts = new CancellationTokenSource();
            var ct = _cts.Token;
            _targetProgress = 0.04;
            _smoothProgress = 0.02;
            SwitchView("installing");

            string workDir = System.IO.Path.Combine(System.IO.Path.GetTempPath(), "aieyra-setup-" + Guid.NewGuid().ToString("N"));
            try
            {
                await Task.Run(() =>
                {
                    if (closeRunning)
                    {
                        ReportStage(0.06, "正在关闭旧窗口");
                        SystemIntegration.CloseRunningInstances(_opts.TargetDir);
                    }
                    ct.ThrowIfCancellationRequested();
                    Directory.CreateDirectory(workDir);

                    ReportStage(0.08, "校验中");
                    var sevenZa = PayloadEngine.Extract7za(workDir);
                    var archive = PayloadEngine.ExtractAndVerifyArchive(_selfExe, _footer, workDir, p =>
                    {
                        ReportStage(0.08 + p * 0.22, "校验中");
                    }, ct);

                    ct.ThrowIfCancellationRequested();
                    ReportStage(0.32, "安装中");
                    PayloadEngine.Run7zaExtract(sevenZa, archive, _opts.TargetDir, pct =>
                    {
                        ReportStage(0.32 + (pct / 100.0) * 0.58, "安装中");
                    }, ct);

                    ct.ThrowIfCancellationRequested();
                    ReportStage(0.93, "收尾中");
                    // Ensure co-located portable data folder exists right inside install directory
                    Directory.CreateDirectory(System.IO.Path.Combine(_opts.TargetDir, "data"));
                    PayloadEngine.WriteUninstallerStub(_selfExe, _footer, _opts.TargetDir);

                    SystemIntegration.CreateAllShortcuts(_opts.TargetDir, _opts.DesktopShortcut, _opts.StartMenuShortcut);
                    if (_opts.RegisterUninstall)
                        SystemIntegration.RegisterUninstallEntry(_opts.TargetDir, SystemIntegration.DirectorySize(_opts.TargetDir));

                    ReportStage(1.0, "即将完成");
                    Thread.Sleep(220);
                }, ct);

                _doneTitle.Text = "已就绪";
                _launchBtn.Visibility = Visibility.Visible;
                _checkDraw = 0;
                SwitchView("done");
            }
            catch (OperationCanceledException)
            {
                SwitchView("welcome");
            }
            catch (Exception ex)
            {
                _errorText.Text = ex.Message;
                _errorText.Visibility = Visibility.Visible;
                SwitchView("welcome");
            }
            finally
            {
                _isWorking = false;
                try { if (Directory.Exists(workDir)) Directory.Delete(workDir, true); } catch { }
            }
        }

        private async void StartUninstallWorker()
        {
            if (_isWorking) return;
            _isWorking = true;
            _cts = new CancellationTokenSource();
            var ct = _cts.Token;
            _targetProgress = 0.12;
            _smoothProgress = 0.05;
            SwitchView("installing");

            try
            {
                await Task.Run(() =>
                {
                    ReportStage(0.25, "卸载中");
                    SystemIntegration.CloseRunningInstances(_opts.TargetDir);
                    if (_opts.RegisterUninstall)
                    {
                        SystemIntegration.RemoveShortcuts();
                        SystemIntegration.RemoveUninstallEntry();
                    }
                    ReportStage(0.75, "清理中");
                    SystemIntegration.PerformUninstallFiles(_opts.TargetDir, _selfExe, _opts.KeepUserData);
                    ReportStage(1.0, "完成");
                    Thread.Sleep(220);
                }, ct);

                _doneTitle.Text = "已卸载";
                _launchBtn.Visibility = Visibility.Collapsed;
                _checkDraw = 0;
                SwitchView("done");
            }
            catch (Exception ex)
            {
                _errorText.Text = ex.Message;
                _errorText.Visibility = Visibility.Visible;
                SwitchView("uninstall");
            }
            finally { _isWorking = false; }
        }

        private void ReportStage(double progress, string label)
        {
            Dispatcher.BeginInvoke(new Action(() =>
            {
                _targetProgress = Math.Max(_targetProgress, Math.Min(1.0, progress));
                _stageLabel.Text = label;
            }));
        }

        private void LaunchAndClose()
        {
            try
            {
                var exe = System.IO.Path.Combine(_opts.TargetDir, BuildMeta.MainExeName);
                if (File.Exists(exe))
                    Process.Start(new ProcessStartInfo { FileName = exe, WorkingDirectory = _opts.TargetDir, UseShellExecute = true });
            }
            catch { }
            Close();
        }

        // === Architectural Minimal Controls ===
        private static Button MakeChromeIconButton(string pathData, string tooltip, bool isClose)
        {
            var icon = new Path
            {
                Data = Geometry.Parse(pathData),
                Stroke = B(145, 224, 224, 232),
                StrokeThickness = 1.2,
                StrokeStartLineCap = PenLineCap.Round,
                StrokeEndLineCap = PenLineCap.Round
            };
            var btn = new Button { Content = icon, ToolTip = tooltip, Width = 28, Height = 28, Cursor = Cursors.Hand };
            var tpl = new ControlTemplate(typeof(Button));
            var bd = new FrameworkElementFactory(typeof(Border));
            bd.Name = "bd";
            bd.SetValue(Border.CornerRadiusProperty, new CornerRadius(6));
            bd.SetValue(Border.BackgroundProperty, Brushes.Transparent);
            var cp = new FrameworkElementFactory(typeof(ContentPresenter));
            cp.SetValue(ContentPresenter.HorizontalAlignmentProperty, HorizontalAlignment.Center);
            cp.SetValue(ContentPresenter.VerticalAlignmentProperty, VerticalAlignment.Center);
            bd.AppendChild(cp);
            tpl.VisualTree = bd;
            var hover = new Trigger { Property = UIElement.IsMouseOverProperty, Value = true };
            hover.Setters.Add(new Setter(Border.BackgroundProperty, isClose ? B(180, 198, 56, 62) : B(22, 255, 255, 255), "bd"));
            tpl.Triggers.Add(hover);
            btn.Template = tpl;
            return btn;
        }

        private static Button MakePrimaryButton(string text, TranslateTransform sheenTransform)
        {
            var btn = new Button
            {
                Cursor = Cursors.Hand,
                FontSize = 13,
                FontWeight = FontWeights.SemiBold,
                Foreground = B(255, 9, 9, 11)
            };
            var grid = new Grid { ClipToBounds = true };
            grid.Children.Add(new TextBlock { Text = text, HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center });
            if (sheenTransform != null)
            {
                grid.Children.Add(new Border
                {
                    Width = 54,
                    Height = 54,
                    IsHitTestVisible = false,
                    HorizontalAlignment = HorizontalAlignment.Left,
                    RenderTransform = new TransformGroup { Children = new TransformCollection { new SkewTransform(-22, 0), sheenTransform } },
                    Background = new LinearGradientBrush(
                        new GradientStopCollection
                        {
                            new GradientStop(C(0, 255, 255, 255), 0),
                            new GradientStop(C(110, 255, 255, 255), 0.5),
                            new GradientStop(C(0, 255, 255, 255), 1)
                        }, 0)
                });
            }
            btn.Content = grid;
            var tpl = new ControlTemplate(typeof(Button));
            var bd = new FrameworkElementFactory(typeof(Border));
            bd.Name = "bd";
            bd.SetValue(Border.CornerRadiusProperty, new CornerRadius(8));
            bd.SetValue(Border.BackgroundProperty, B(255, 244, 244, 246));
            var cp = new FrameworkElementFactory(typeof(ContentPresenter));
            cp.SetValue(ContentPresenter.HorizontalAlignmentProperty, HorizontalAlignment.Stretch);
            cp.SetValue(ContentPresenter.VerticalAlignmentProperty, VerticalAlignment.Stretch);
            bd.AppendChild(cp);
            tpl.VisualTree = bd;
            var hover = new Trigger { Property = UIElement.IsMouseOverProperty, Value = true };
            hover.Setters.Add(new Setter(Border.BackgroundProperty, Brushes.White, "bd"));
            tpl.Triggers.Add(hover);
            var press = new Trigger { Property = Button.IsPressedProperty, Value = true };
            press.Setters.Add(new Setter(Border.BackgroundProperty, B(255, 214, 214, 220), "bd"));
            tpl.Triggers.Add(press);
            btn.Template = tpl;
            return btn;
        }

        private static Button MakeSecondaryButton(string text)
        {
            var btn = new Button
            {
                Content = text,
                Cursor = Cursors.Hand,
                FontSize = 12.5,
                FontWeight = FontWeights.Normal,
                Foreground = B(215, 224, 224, 232)
            };
            var tpl = new ControlTemplate(typeof(Button));
            var bd = new FrameworkElementFactory(typeof(Border));
            bd.Name = "bd";
            bd.SetValue(Border.CornerRadiusProperty, new CornerRadius(8));
            bd.SetValue(Border.BackgroundProperty, B(14, 255, 255, 255));
            bd.SetValue(Border.BorderBrushProperty, B(28, 255, 255, 255));
            bd.SetValue(Border.BorderThicknessProperty, new Thickness(1));
            var cp = new FrameworkElementFactory(typeof(ContentPresenter));
            cp.SetValue(ContentPresenter.HorizontalAlignmentProperty, HorizontalAlignment.Center);
            cp.SetValue(ContentPresenter.VerticalAlignmentProperty, VerticalAlignment.Center);
            cp.SetValue(ContentPresenter.MarginProperty, new TemplateBindingExtension(Control.PaddingProperty));
            bd.AppendChild(cp);
            tpl.VisualTree = bd;
            var hover = new Trigger { Property = UIElement.IsMouseOverProperty, Value = true };
            hover.Setters.Add(new Setter(Border.BackgroundProperty, B(26, 255, 255, 255), "bd"));
            hover.Setters.Add(new Setter(Border.BorderBrushProperty, B(48, 255, 255, 255), "bd"));
            tpl.Triggers.Add(hover);
            btn.Template = tpl;
            return btn;
        }

        private static Button MakeDangerButton(string text)
        {
            var btn = new Button
            {
                Content = text,
                Cursor = Cursors.Hand,
                FontSize = 12.5,
                FontWeight = FontWeights.Medium,
                Foreground = B(255, 250, 224, 224)
            };
            var tpl = new ControlTemplate(typeof(Button));
            var bd = new FrameworkElementFactory(typeof(Border));
            bd.Name = "bd";
            bd.SetValue(Border.CornerRadiusProperty, new CornerRadius(8));
            bd.SetValue(Border.BackgroundProperty, B(46, 220, 74, 74));
            bd.SetValue(Border.BorderBrushProperty, B(96, 236, 98, 98));
            bd.SetValue(Border.BorderThicknessProperty, new Thickness(1));
            var cp = new FrameworkElementFactory(typeof(ContentPresenter));
            cp.SetValue(ContentPresenter.HorizontalAlignmentProperty, HorizontalAlignment.Center);
            cp.SetValue(ContentPresenter.VerticalAlignmentProperty, VerticalAlignment.Center);
            bd.AppendChild(cp);
            tpl.VisualTree = bd;
            var hover = new Trigger { Property = UIElement.IsMouseOverProperty, Value = true };
            hover.Setters.Add(new Setter(Border.BackgroundProperty, B(88, 220, 74, 74), "bd"));
            tpl.Triggers.Add(hover);
            btn.Template = tpl;
            return btn;
        }

        private static ControlTemplate MakeGhostLinkTemplate()
        {
            var tpl = new ControlTemplate(typeof(Button));
            var bd = new FrameworkElementFactory(typeof(Border));
            bd.SetValue(Border.BackgroundProperty, Brushes.Transparent);
            var cp = new FrameworkElementFactory(typeof(ContentPresenter));
            cp.SetValue(ContentPresenter.MarginProperty, new TemplateBindingExtension(Control.PaddingProperty));
            bd.AppendChild(cp);
            tpl.VisualTree = bd;
            var hover = new Trigger { Property = UIElement.IsMouseOverProperty, Value = true };
            hover.Setters.Add(new Setter(Control.ForegroundProperty, B(255, 242, 242, 246)));
            tpl.Triggers.Add(hover);
            return tpl;
        }

        private static CheckBox MakeCheck(string label, bool isChecked)
        {
            var cb = new CheckBox
            {
                Content = label,
                IsChecked = isChecked,
                Foreground = B(205, 212, 212, 220),
                FontSize = 12,
                Cursor = Cursors.Hand,
                VerticalContentAlignment = VerticalAlignment.Center
            };
            var tpl = new ControlTemplate(typeof(CheckBox));
            var sp = new FrameworkElementFactory(typeof(StackPanel));
            sp.SetValue(StackPanel.OrientationProperty, Orientation.Horizontal);
            var box = new FrameworkElementFactory(typeof(Border));
            box.Name = "box";
            box.SetValue(FrameworkElement.WidthProperty, 16.0);
            box.SetValue(FrameworkElement.HeightProperty, 16.0);
            box.SetValue(Border.CornerRadiusProperty, new CornerRadius(4.5));
            box.SetValue(Border.BackgroundProperty, B(14, 255, 255, 255));
            box.SetValue(Border.BorderBrushProperty, B(56, 255, 255, 255));
            box.SetValue(Border.BorderThicknessProperty, new Thickness(1));
            box.SetValue(FrameworkElement.MarginProperty, new Thickness(0, 0, 8, 0));
            box.SetValue(FrameworkElement.VerticalAlignmentProperty, VerticalAlignment.Center);

            var tick = new FrameworkElementFactory(typeof(Path));
            tick.Name = "tick";
            tick.SetValue(Path.DataProperty, Geometry.Parse("M 0.5,3.8 L 3.3,6.6 L 8.5,1.0"));
            tick.SetValue(FrameworkElement.HorizontalAlignmentProperty, HorizontalAlignment.Center);
            tick.SetValue(FrameworkElement.VerticalAlignmentProperty, VerticalAlignment.Center);
            tick.SetValue(Shape.StrokeProperty, B(255, 9, 9, 11));
            tick.SetValue(Shape.StrokeThicknessProperty, 1.8);
            tick.SetValue(Shape.StrokeStartLineCapProperty, PenLineCap.Round);
            tick.SetValue(Shape.StrokeEndLineCapProperty, PenLineCap.Round);
            tick.SetValue(Shape.StrokeLineJoinProperty, PenLineJoin.Round);
            tick.SetValue(UIElement.VisibilityProperty, Visibility.Collapsed);
            box.AppendChild(tick);
            sp.AppendChild(box);

            var cp = new FrameworkElementFactory(typeof(ContentPresenter));
            cp.SetValue(FrameworkElement.VerticalAlignmentProperty, VerticalAlignment.Center);
            sp.AppendChild(cp);
            tpl.VisualTree = sp;

            var chk = new Trigger { Property = CheckBox.IsCheckedProperty, Value = true };
            chk.Setters.Add(new Setter(Border.BackgroundProperty, B(255, 242, 242, 246), "box"));
            chk.Setters.Add(new Setter(Border.BorderBrushProperty, B(255, 242, 242, 246), "box"));
            chk.Setters.Add(new Setter(UIElement.VisibilityProperty, Visibility.Visible, "tick"));
            tpl.Triggers.Add(chk);
            cb.Template = tpl;
            return cb;
        }
    }

    internal static class Program
    {
        private static InstallOptions ParseArgs(string[] args, string selfExe)
        {
            var opts = new InstallOptions();
            var exeName = System.IO.Path.GetFileName(selfExe);
            if (string.Equals(exeName, BuildMeta.UninstallExeName, StringComparison.OrdinalIgnoreCase))
                opts.UninstallMode = true;

            for (int i = 0; i < args.Length; i++)
            {
                var a = args[i] ?? "";
                if (a.Equals("/S", StringComparison.OrdinalIgnoreCase) || a.Equals("--silent", StringComparison.OrdinalIgnoreCase))
                    opts.Silent = true;
                else if (a.Equals("--uninstall", StringComparison.OrdinalIgnoreCase))
                    opts.UninstallMode = true;
                else if (a.Equals("--no-desktop", StringComparison.OrdinalIgnoreCase))
                    opts.DesktopShortcut = false;
                else if (a.Equals("--no-start-menu", StringComparison.OrdinalIgnoreCase))
                    opts.StartMenuShortcut = false;
                else if (a.Equals("--no-registry", StringComparison.OrdinalIgnoreCase))
                    opts.RegisterUninstall = false;
                else if (a.Equals("--purge-data", StringComparison.OrdinalIgnoreCase))
                    opts.KeepUserData = false;
                else if (a.Equals("--keep-data", StringComparison.OrdinalIgnoreCase))
                    opts.KeepUserData = true;
                else if (a.Equals("--verify-payload", StringComparison.OrdinalIgnoreCase))
                    opts.VerifyPayloadOnly = true;
                else if (a.StartsWith("/D=", StringComparison.OrdinalIgnoreCase))
                    opts.TargetDir = a.Substring(3).Trim('"');
                else if (a.StartsWith("--dir=", StringComparison.OrdinalIgnoreCase))
                    opts.TargetDir = a.Substring(6).Trim('"');
                else if (a.Equals("--extract", StringComparison.OrdinalIgnoreCase) && i + 1 < args.Length)
                    opts.ExtractDir = args[++i];
                else if (a.StartsWith("--preview=", StringComparison.OrdinalIgnoreCase))
                    opts.PreviewMode = a.Substring(10);
                else if (a.StartsWith("--screenshot=", StringComparison.OrdinalIgnoreCase))
                    opts.ScreenshotPath = a.Substring(13).Trim('"');
            }

            if (string.IsNullOrWhiteSpace(opts.TargetDir))
            {
                if (opts.UninstallMode)
                {
                    var dir = System.IO.Path.GetDirectoryName(System.IO.Path.GetFullPath(selfExe));
                    opts.TargetDir = File.Exists(System.IO.Path.Combine(dir ?? "", BuildMeta.MainExeName))
                        ? dir
                        : SystemIntegration.ReadRegisteredInstallDir();
                }
                else
                {
                    opts.TargetDir = SystemIntegration.ReadRegisteredInstallDir();
                }
            }
            return opts;
        }

        private static int RunSilentOrCli(InstallOptions opts, string selfExe, PayloadFooter footer)
        {
            if (opts.VerifyPayloadOnly)
            {
                if (footer == null) return 2;
                var work = System.IO.Path.Combine(System.IO.Path.GetTempPath(), "aieyra-verify-" + Guid.NewGuid().ToString("N"));
                try
                {
                    Directory.CreateDirectory(work);
                    PayloadEngine.ExtractAndVerifyArchive(selfExe, footer, work, null, CancellationToken.None);
                    Console.WriteLine("OK " + PayloadEngine.BytesToHex(footer.PayloadSha256));
                    return 0;
                }
                finally { try { Directory.Delete(work, true); } catch { } }
            }

            if (!string.IsNullOrEmpty(opts.ExtractDir))
            {
                if (footer == null) return 2;
                var work = System.IO.Path.Combine(System.IO.Path.GetTempPath(), "aieyra-extract-" + Guid.NewGuid().ToString("N"));
                try
                {
                    Directory.CreateDirectory(work);
                    var sevenZa = PayloadEngine.Extract7za(work);
                    var archive = PayloadEngine.ExtractAndVerifyArchive(selfExe, footer, work, null, CancellationToken.None);
                    PayloadEngine.Run7zaExtract(sevenZa, archive, opts.ExtractDir, null, CancellationToken.None);
                    return 0;
                }
                finally { try { Directory.Delete(work, true); } catch { } }
            }

            if (opts.UninstallMode)
            {
                SystemIntegration.CloseRunningInstances(opts.TargetDir);
                if (opts.RegisterUninstall)
                {
                    SystemIntegration.RemoveShortcuts();
                    SystemIntegration.RemoveUninstallEntry();
                }
                SystemIntegration.PerformUninstallFiles(opts.TargetDir, selfExe, opts.KeepUserData);
                return 0;
            }

            var err = SystemIntegration.ValidateTargetDir(opts.TargetDir);
            if (err != null || footer == null) return 3;
            var temp = System.IO.Path.Combine(System.IO.Path.GetTempPath(), "aieyra-silent-" + Guid.NewGuid().ToString("N"));
            try
            {
                SystemIntegration.CloseRunningInstances(opts.TargetDir);
                Directory.CreateDirectory(temp);
                var sevenZa = PayloadEngine.Extract7za(temp);
                var archive = PayloadEngine.ExtractAndVerifyArchive(selfExe, footer, temp, null, CancellationToken.None);
                PayloadEngine.Run7zaExtract(sevenZa, archive, opts.TargetDir, null, CancellationToken.None);
                Directory.CreateDirectory(System.IO.Path.Combine(opts.TargetDir, "data"));
                PayloadEngine.WriteUninstallerStub(selfExe, footer, opts.TargetDir);
                SystemIntegration.CreateAllShortcuts(opts.TargetDir, opts.DesktopShortcut, opts.StartMenuShortcut);
                if (opts.RegisterUninstall)
                    SystemIntegration.RegisterUninstallEntry(opts.TargetDir, SystemIntegration.DirectorySize(opts.TargetDir));
                return 0;
            }
            finally { try { Directory.Delete(temp, true); } catch { } }
        }

        [STAThread]
        public static int Main(string[] args)
        {
            var selfExe = Process.GetCurrentProcess().MainModule.FileName;
            var opts = ParseArgs(args, selfExe);
            var footer = PayloadEngine.ReadFooter(selfExe);

            if (opts.VerifyPayloadOnly || !string.IsNullOrEmpty(opts.ExtractDir) || opts.Silent)
            {
                try { return RunSilentOrCli(opts, selfExe, footer); }
                catch (Exception ex) { Console.Error.WriteLine(ex.Message); return 1; }
            }

            var app = new Application();
            var win = new SetupWindow(opts, selfExe, footer);
            app.Run(win);
            return 0;
        }
    }
}
