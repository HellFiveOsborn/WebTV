// WebTVLauncher.cs
//
// Launcher do WebTV Desktop (portable, sem instalador).
//
// O .exe final e um unico arquivo que carrega dentro de si o payload
// (runtime Java gerado com `jlink` + o jar do app + as dependencias).
//
// O que ele faz na primeira execucao:
//   1. extrai o payload para `%LOCALAPPDATA%\WebTV\app-<id>`;
//   2. sobe o `javaw.exe` do runtime embutido com o classpath do app;
//   3. aguarda o app terminar.
//
// Nas execucoes seguintes o payload ja esta no disco: o app abre direto
// (sem extracao e sem sobrescrever arquivos).
//
// O launcher e compilado com o `csc.exe` do .NET Framework 4.x (presente em
// todo Windows 10/11), entao o .exe final **nao depende de nenhum runtime
// extra** - nem de .NET Core, nem de Java instalado na maquina.
//
// Observacao: o codigo e C# 5 (o compilador do .NET Framework nao conhece
// interpolacao de string, `nameof` nem expressoes-bodied).

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using Microsoft.Win32;

internal static class WebTVLauncher
{
    // ---- Constantes substituidas pelo script de empacotamento ------------
    private const string PayloadResource = "WebTVLauncher.payload.zip";
    private const string PayloadId = "__PAYLOAD_ID__";
    private const string AppVersion = "__APP_VERSION__";
    // ---------------------------------------------------------------------

    private const string MainClass = "com.webtv.MainKt";
    private const string WebView2ClientId = "{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}";
    private const string WebView2DownloadUrl = "https://developer.microsoft.com/microsoft-edge/webview2/";

    /// Nome do mutex de instancia unica (nao depende da versao do payload).
    private const string MutexName = @"Local\WebTVDesktopApp";

    private const uint MB_OK = 0x00000000;
    private const uint MB_ICONERROR = 0x00000010;
    private const uint MB_ICONINFORMATION = 0x00000040;
    private const uint MB_SETFOREGROUND = 0x00010000;

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int MessageBoxW(IntPtr hWnd, string text, string caption, uint type);

    private static readonly object LogLock = new object();

    [STAThread]
    private static int Main(string[] args)
    {
        string baseDir = null;
        Mutex singleInstance = null;
        try
        {
            // Instancia unica: dois cliques no .exe nao podem abrir duas
            // janelas (o perfil do WebView2 e exclusivo por processo).
            bool createdNew;
            singleInstance = new Mutex(true, MutexName, out createdNew);
            if (!createdNew)
            {
                ShowInfo("O WebTV ja esta aberto.\n\nUse a janela existente ou feche-a antes de abrir de novo.");
                return 0;
            }

            baseDir = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "WebTV");
            string installDir = Path.Combine(baseDir, "app-" + PayloadId);
            string marker = Path.Combine(installDir, ".payload");

            EnsureInstalled(baseDir, installDir, marker);

            string javaExe = ResolveJava(installDir);
            string classpath = BuildClassPath(installDir);
            string extraArgs = BuildExtraArgs(args);

            WarnMissingWebView2();

            return RunApp(javaExe, classpath, extraArgs, installDir, baseDir);
        }
        catch (Exception ex)
        {
            string log = baseDir == null
                ? Path.Combine(Path.GetTempPath(), "WebTV", "logs", "webtv.log")
                : Path.Combine(baseDir, "logs", "webtv.log");
            ShowError(
                "WebTV nao pode ser iniciado",
                ex.Message + Environment.NewLine + Environment.NewLine +
                "Log: " + log);
            return 1;
        }
        finally
        {
            if (singleInstance != null)
            {
                try { singleInstance.ReleaseMutex(); } catch { }
                singleInstance.Dispose();
            }
        }
    }

    /// Extrai o payload embutido (se ainda nao estiver no disco).
    private static void EnsureInstalled(string baseDir, string installDir, string marker)
    {
        if (File.Exists(marker))
        {
            try
            {
                if (File.ReadAllText(marker).Trim() == PayloadId) return;
            }
            catch (Exception) { }
        }

        string tmp = installDir + ".tmp-" + Process.GetCurrentProcess().Id.ToString();
        if (Directory.Exists(tmp)) Directory.Delete(tmp, true);
        Directory.CreateDirectory(tmp);

        using (Stream payload = Assembly.GetExecutingAssembly().GetManifestResourceStream(PayloadResource))
        {
            if (payload == null)
            {
                throw new InvalidOperationException("Payload ausente no executavel: " + PayloadResource);
            }
            using (ZipArchive archive = new ZipArchive(payload, ZipArchiveMode.Read))
            {
                foreach (ZipArchiveEntry entry in archive.Entries)
                {
                    string rel = entry.FullName.Replace('/', Path.DirectorySeparatorChar);
                    string target = Path.GetFullPath(Path.Combine(tmp, rel));
                    string root = Path.GetFullPath(tmp) + Path.DirectorySeparatorChar;
                    if (!target.StartsWith(root, StringComparison.OrdinalIgnoreCase))
                    {
                        throw new InvalidOperationException("Entrada invalida no payload: " + entry.FullName);
                    }
                    if (string.IsNullOrEmpty(entry.Name))
                    {
                        Directory.CreateDirectory(target);
                        continue;
                    }
                    string dir = Path.GetDirectoryName(target);
                    if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
                    entry.ExtractToFile(target, true);
                }
            }
        }

        if (Directory.Exists(installDir)) Directory.Delete(installDir, true);
        Directory.Move(tmp, installDir);
        File.WriteAllText(marker, PayloadId);
    }

    /// Localiza o `javaw.exe` (sem console) ou o `java.exe` do runtime.
    private static string ResolveJava(string installDir)
    {
        string javaw = Path.Combine(installDir, "runtime", "bin", "javaw.exe");
        if (File.Exists(javaw)) return javaw;
        string java = Path.Combine(installDir, "runtime", "bin", "java.exe");
        if (File.Exists(java)) return java;
        throw new FileNotFoundException(
            "Runtime Java nao encontrado em " + Path.Combine(installDir, "runtime"));
    }

    /// Classpath: o jar do app + todas as dependencias em `app/lib`.
    private static string BuildClassPath(string installDir)
    {
        string appDir = Path.Combine(installDir, "app");
        string main = Path.Combine(appDir, "webtv.jar");
        if (!File.Exists(main)) throw new FileNotFoundException("webtv.jar ausente", main);

        List<string> parts = new List<string>();
        parts.Add(main);
        string lib = Path.Combine(appDir, "lib");
        if (Directory.Exists(lib))
        {
            string[] jars = Directory.GetFiles(lib, "*.jar");
            Array.Sort(jars, StringComparer.OrdinalIgnoreCase);
            parts.AddRange(jars);
        }
        return string.Join(";", parts.ToArray());
    }

    /// Converte os argumentos do launcher em propriedades de sistema.
    private static string BuildExtraArgs(string[] args)
    {
        StringBuilder sb = new StringBuilder();
        if (args == null) return sb.ToString();
        foreach (string raw in args)
        {
            if (string.IsNullOrEmpty(raw)) continue;
            if (raw == "--proxy-player")
            {
                sb.Append("-Dwebtv.proxyPlayer=true ");
            }
            else if (raw.StartsWith("--browser-args=", StringComparison.OrdinalIgnoreCase))
            {
                sb.Append("-Dwebtv.browserArgs=\"").Append(raw.Substring("--browser-args=".Length)).Append("\" ");
            }
            else if (raw.StartsWith("--data-dir=", StringComparison.OrdinalIgnoreCase))
            {
                sb.Append("-Dwebtv.profile.dir=\"").Append(raw.Substring("--data-dir=".Length)).Append("\" ");
            }
        }
        return sb.ToString();
    }

    /// Avisa (sem bloquear) quando o WebView2 Runtime nao esta instalado.
    private static void WarnMissingWebView2()
    {
        if (HasWebView2Runtime()) return;
        MessageBoxW(
            IntPtr.Zero,
            "O WebView2 Runtime (Edge) nao foi encontrado neste Windows." + Environment.NewLine +
            Environment.NewLine +
            "O app precisa dele para abrir os canais." + Environment.NewLine +
            "Baixe em: " + WebView2DownloadUrl + Environment.NewLine + Environment.NewLine +
            "Tentando abrir mesmo assim...",
            "WebTV",
            MB_OK | MB_ICONINFORMATION | MB_SETFOREGROUND);
    }

    private static bool HasWebView2Runtime()
    {
        try
        {
            string[] subKeys = new string[]
            {
                @"SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\" + WebView2ClientId,
                @"SOFTWARE\Microsoft\EdgeUpdate\Clients\" + WebView2ClientId,
            };
            foreach (string key in subKeys)
            {
                using (RegistryKey k = Registry.LocalMachine.OpenSubKey(key))
                {
                    if (k != null && k.GetValue("pv") != null) return true;
                }
                using (RegistryKey k = Registry.CurrentUser.OpenSubKey(key))
                {
                    if (k != null && k.GetValue("pv") != null) return true;
                }
            }
        }
        catch (Exception) { }
        return false;
    }

    /// Sobe o app e espera o processo terminar (stdout/stderr vao para o log).
    private static int RunApp(string javaExe, string classpath, string extraArgs, string workDir, string baseDir)
    {
        string logDir = Path.Combine(baseDir, "logs");
        Directory.CreateDirectory(logDir);
        string logPath = Path.Combine(logDir, "webtv.log");

        StringBuilder args = new StringBuilder();
        args.Append("-Xms32m ");
        args.Append("-Xmx512m ");
        args.Append("-Dfile.encoding=UTF-8 ");
        args.Append("-Djava.awt.headless=true ");
        args.Append("-Dwebtv.profile.dir=\"").Append(Path.Combine(baseDir, "profile")).Append("\" ");
        args.Append(extraArgs);
        args.Append("-cp \"").Append(classpath).Append("\" ");
        args.Append(MainClass);

        ProcessStartInfo psi = new ProcessStartInfo();
        psi.FileName = javaExe;
        psi.Arguments = args.ToString();
        psi.WorkingDirectory = workDir;
        psi.UseShellExecute = false;
        psi.CreateNoWindow = true;
        psi.RedirectStandardOutput = true;
        psi.RedirectStandardError = true;
        psi.StandardOutputEncoding = Encoding.UTF8;
        psi.StandardErrorEncoding = Encoding.UTF8;

        DateTime started = DateTime.UtcNow;
        Process proc = new Process();
        proc.StartInfo = psi;
        proc.OutputDataReceived += delegate(object sender, DataReceivedEventArgs e)
        {
            if (e.Data != null) AppendLog(logPath, e.Data);
        };
        proc.ErrorDataReceived += delegate(object sender, DataReceivedEventArgs e)
        {
            if (e.Data != null) AppendLog(logPath, e.Data);
        };

        proc.Start();
        proc.BeginOutputReadLine();
        proc.BeginErrorReadLine();
        proc.WaitForExit();

        int exitCode = proc.ExitCode;
        // Falha imediata: mostra o erro em vez de sumir em silencio.
        if (exitCode != 0 && (DateTime.UtcNow - started).TotalSeconds < 20)
        {
            ShowError(
                "O WebTV nao pode ser iniciado",
                "O app terminou com o codigo " + exitCode + "." + Environment.NewLine +
                Environment.NewLine + Tail(logPath, 12) + Environment.NewLine +
                "Log completo: " + logPath);
        }
        return exitCode;
    }

    /// Escreve no log (com rotacao simples quando passa de 2 MB).
    private static void AppendLog(string path, string line)
    {
        lock (LogLock)
        {
            try
            {
                FileInfo info = new FileInfo(path);
                if (info.Exists && info.Length > 2L * 1024L * 1024L)
                {
                    string old = path + ".1";
                    if (File.Exists(old)) File.Delete(old);
                    File.Move(path, old);
                }
                string stamp = DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss");
                File.AppendAllText(path, stamp + "  " + line + Environment.NewLine, Encoding.UTF8);
            }
            catch (Exception) { }
        }
    }

    /// Ultimas linhas do log (para a caixa de erro).
    private static string Tail(string path, int lines)
    {
        try
        {
            if (!File.Exists(path)) return "(sem log)";
            string[] all = File.ReadAllLines(path, Encoding.UTF8);
            int from = all.Length - lines;
            if (from < 0) from = 0;
            StringBuilder sb = new StringBuilder();
            for (int i = from; i < all.Length; i++) sb.AppendLine(all[i]);
            return sb.ToString().Trim();
        }
        catch (Exception ex)
        {
            return "(nao foi possivel ler o log: " + ex.Message + ")";
        }
    }

    private static void ShowError(string caption, string text)
    {
        MessageBoxW(IntPtr.Zero, text, caption, MB_OK | MB_ICONERROR | MB_SETFOREGROUND);
    }

    private static void ShowInfo(string text)
    {
        MessageBoxW(IntPtr.Zero, text, "WebTV", MB_OK | MB_ICONINFORMATION | MB_SETFOREGROUND);
    }
}
