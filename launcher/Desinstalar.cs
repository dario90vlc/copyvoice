using System;
using System.Diagnostics;
using System.IO;
using System.Management;
using System.Windows.Forms;
using Microsoft.Win32;

namespace CopyVoiceDesinstalador
{
    internal static class Programa
    {
        [STAThread]
        private static void Main(string[] args)
        {
            string carpeta = AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\');
            bool silencioso = Array.IndexOf(args, "--silencioso") >= 0;
            if (!silencioso &&
                MessageBox.Show("¿Desinstalar COPYVOICE de este ordenador?\n\nSe borrarán la app y el motor. Tus grabaciones de out\\historial se perderán.",
                    "COPYVOICE", MessageBoxButtons.YesNo, MessageBoxIcon.Warning) != DialogResult.Yes)
            {
                return;
            }

            try
            {
                foreach (Process p in Process.GetProcessesByName("CopyVoice"))
                {
                    try { p.Kill(); } catch { }
                }
                DetenerServidor(carpeta);
            }
            catch
            {
            }

            try
            {
                string escritorio = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
                string menu = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), "COPYVOICE");
                File.Delete(Path.Combine(escritorio, "COPYVOICE.lnk"));
                if (Directory.Exists(menu)) Directory.Delete(menu, true);
            }
            catch
            {
            }

            try
            {
                Registry.CurrentUser.DeleteSubKeyTree(@"Software\Microsoft\Windows\CurrentVersion\Uninstall\CopyVoice", false);
            }
            catch
            {
            }

            try
            {
                if (!silencioso)
                {
                    MessageBox.Show("COPYVOICE se cerró. La carpeta se borrará en unos segundos.", "COPYVOICE");
                }
                var info = new ProcessStartInfo("cmd.exe",
                    "/c ping 127.0.0.1 -n 3 >nul & rd /s /q \"" + carpeta + "\"")
                {
                    CreateNoWindow = true,
                    UseShellExecute = false,
                    WorkingDirectory = Path.GetTempPath(),
                };
                Process.Start(info);
            }
            catch (Exception ex)
            {
                MessageBox.Show("No se pudo borrar la carpeta: " + ex.Message, "COPYVOICE", MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
        }

        private static void DetenerServidor(string carpeta)
        {
            try
            {
                var consulta = new ManagementObjectSearcher(
                    "SELECT ProcessId, ExecutablePath, CommandLine FROM Win32_Process WHERE Name='python.exe'");
                foreach (ManagementObject proceso in consulta.Get())
                {
                    try
                    {
                        string exe = proceso["ExecutablePath"] as string;
                        string cmd = proceso["CommandLine"] as string;
                        if (exe == null || cmd == null) continue;
                        if (exe.StartsWith(carpeta, StringComparison.OrdinalIgnoreCase) &&
                            cmd.IndexOf("server.py", StringComparison.OrdinalIgnoreCase) >= 0)
                        {
                            proceso.InvokeMethod("Terminate", null);
                        }
                    }
                    catch
                    {
                    }
                }
            }
            catch
            {
            }
        }
    }
}
