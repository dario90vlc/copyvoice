using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

namespace CopyVoiceInstalador
{
    internal static class Programa
    {
        [STAThread]
        private static void Main(string[] args)
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            string destino = null;
            for (int i = 0; i < args.Length - 1; i++)
            {
                if (args[i] == "--destino") destino = args[i + 1];
            }
            bool auto = Array.IndexOf(args, "--auto") >= 0;
            bool sinAccesos = Array.IndexOf(args, "--sin-accesos") >= 0;
            Application.Run(new Instalador(destino, auto, sinAccesos));
        }
    }

    internal sealed class Instalador : Form
    {
        private static void Log(string texto)
        {
            try
            {
                File.AppendAllText(Path.Combine(Path.GetTempPath(), "copyvoice-inst.log"),
                    DateTime.Now.ToString("HH:mm:ss.fff") + " " + texto + Environment.NewLine);
            }
            catch { }
        }

        private readonly string _origen = AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\');
        private readonly TextBox _campo;
        private readonly Button _boton;
        private readonly ProgressBar _barra;
        private readonly Label _estado;
        private readonly CheckBox _acceso;
        private readonly bool _auto;
        private readonly bool _sinAccesos;
        private bool _copiando;

        private static readonly string[] ExcluirRaiz =
        {
            "ming", "out", "shots", ".dev_libs", "ref", "__pycache__", "launcher", ".gitignore",
            "tools", ".git", "medir.py", "motor_qwen.py", "voz.py",
            "setup.ps1", "CopyVoice.cmd", "Instalar CopyVoice.exe", "InstalarDebug.exe", "README.md",
        };

        private static readonly string[] ExcluirCualquiera =
        {
            "__pycache__", ".git", "cookbooks", "figures", "examples", "docker",
        };

        public Instalador(string destino, bool auto, bool sinAccesos)
        {
            _auto = auto;
            _sinAccesos = sinAccesos;
            Log("constructor auto=" + auto + " destino=" + destino);
            Text = "Instalar COPYVOICE";
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            StartPosition = FormStartPosition.CenterScreen;
            ClientSize = new Size(560, 360);
            BackColor = Color.FromArgb(243, 236, 225);
            ForeColor = Color.FromArgb(30, 26, 21);
            Font = new Font("Segoe UI", 9F);

            var marca = new Label();
            marca.Text = "COPYVOICE";
            marca.Font = new Font("Georgia", 20F);
            marca.AutoSize = true;
            marca.Location = new Point(30, 24);
            Controls.Add(marca);

            var titulo = new Label();
            titulo.Text = "Instalar el estudio de voz en este ordenador";
            titulo.Font = new Font("Georgia", 12F, FontStyle.Italic);
            titulo.AutoSize = true;
            titulo.Location = new Point(32, 68);
            Controls.Add(titulo);

            var etiqueta = new Label();
            etiqueta.Text = "Carpeta de instalación";
            etiqueta.AutoSize = true;
            etiqueta.Location = new Point(32, 112);
            etiqueta.ForeColor = Color.FromArgb(109, 100, 87);
            Controls.Add(etiqueta);

            _campo = new TextBox();
            _campo.Text = destino ?? Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "Programs", "CopyVoice");
            _campo.Location = new Point(32, 134);
            _campo.Width = 492;
            Controls.Add(_campo);

            _acceso = new CheckBox();
            _acceso.Text = "Crear un acceso directo en el escritorio";
            _acceso.Checked = !sinAccesos;
            _acceso.AutoSize = true;
            _acceso.Location = new Point(32, 170);
            Controls.Add(_acceso);

            var aviso = new Label();
            aviso.Text = "Incluye el motor de voz y el modelo (unos 10 GB). La primera vez puede tardar unos minutos. Tu voz grabada no se instala: se crea en este ordenador.";
            aviso.AutoSize = false;
            aviso.Size = new Size(492, 50);
            aviso.Location = new Point(32, 198);
            aviso.ForeColor = Color.FromArgb(109, 100, 87);
            Controls.Add(aviso);

            _barra = new ProgressBar();
            _barra.Location = new Point(32, 254);
            _barra.Size = new Size(492, 6);
            Controls.Add(_barra);

            _estado = new Label();
            _estado.Text = "Listo para instalar.";
            _estado.AutoSize = false;
            _estado.Size = new Size(400, 22);
            _estado.Location = new Point(32, 268);
            _estado.ForeColor = Color.FromArgb(109, 100, 87);
            Controls.Add(_estado);

            _boton = new Button();
            _boton.Text = "Instalar";
            _boton.FlatStyle = FlatStyle.Flat;
            _boton.BackColor = Color.FromArgb(30, 26, 21);
            _boton.ForeColor = Color.FromArgb(255, 250, 241);
            _boton.FlatAppearance.BorderSize = 0;
            _boton.Location = new Point(412, 300);
            _boton.Size = new Size(112, 38);
            _boton.Click += delegate { if (!_copiando) Instalar(); };
            Controls.Add(_boton);

            Shown += delegate { Log("Shown auto=" + _auto); if (_auto) BeginInvoke(new MethodInvoker(Instalar)); };

            var cerrar = new Button();
            cerrar.Text = "Cerrar";
            cerrar.FlatStyle = FlatStyle.Flat;
            cerrar.FlatAppearance.BorderColor = Color.FromArgb(160, 150, 135);
            cerrar.BackColor = Color.FromArgb(243, 236, 225);
            cerrar.Location = new Point(308, 300);
            cerrar.Size = new Size(92, 38);
            cerrar.Click += delegate { if (!_copiando) Close(); };
            Controls.Add(cerrar);
        }

        protected override void OnFormClosing(FormClosingEventArgs e)
        {
            if (_copiando)
            {
                e.Cancel = true;
                return;
            }
            base.OnFormClosing(e);
        }

        private void Instalar()
        {
            Log("Instalar inicio");
            string destino = _campo.Text.Trim();
            Log("destino=" + destino);
            if (destino.Length == 0 || !Path.IsPathRooted(destino))
            {
                MessageBox.Show("Elige una carpeta de instalación válida.", "COPYVOICE");
                return;
            }
            Log("origen=" + _origen + " server=" + File.Exists(Path.Combine(_origen, "server.py")) + " qwen=" + Directory.Exists(Path.Combine(_origen, "qwen")));
            if (!File.Exists(Path.Combine(_origen, "server.py")) || !Directory.Exists(Path.Combine(_origen, "qwen")))
            {
                MessageBox.Show("Esta carpeta no contiene la app completa. Ejecuta setup.ps1 en la carpeta de COPYVOICE y vuelve a lanzar el instalador.",
                    "COPYVOICE", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                return;
            }
            if (destino.TrimEnd('\\').ToLowerInvariant() == _origen.ToLowerInvariant() ||
                destino.StartsWith(_origen + "\\", StringComparison.OrdinalIgnoreCase))
            {
                MessageBox.Show("Elige una carpeta fuera de la carpeta de origen.", "COPYVOICE");
                return;
            }
            if (Process.GetProcessesByName("CopyVoice").Length > 0)
            {
                MessageBox.Show("Cierra COPYVOICE antes de instalar (icono de la bandeja → Salir).",
                    "COPYVOICE", MessageBoxButtons.OK, MessageBoxIcon.Information);
                return;
            }
            if (Directory.Exists(destino) &&
                MessageBox.Show("La carpeta ya existe. ¿Instalar encima?", "COPYVOICE",
                    MessageBoxButtons.YesNo, MessageBoxIcon.Question) != DialogResult.Yes)
            {
                return;
            }

            List<FileInfo> archivos;
            long total;
            try
            {
                archivos = Enumerar();
                Log("archivos=" + archivos.Count);
                total = 0;
                foreach (FileInfo f in archivos) total += f.Length;
            }
            catch (Exception ex)
            {
                MessageBox.Show("No se pudo preparar la instalación: " + ex.Message, "COPYVOICE");
                return;
            }

            Log("total bytes=" + total);
            _copiando = true;
            _boton.Enabled = false;
            _campo.Enabled = false;
            _acceso.Enabled = false;
            _barra.Style = ProgressBarStyle.Continuous;
            _barra.Value = 0;
            _barra.Maximum = 100;
            _estado.Text = "Copiando el motor de voz…";

            var hilo = new Thread(delegate ()
            {
                try
                {
                    long copiado = 0;
                    int ultimo = -1;
                    Directory.CreateDirectory(destino);
                    foreach (FileInfo archivo in archivos)
                    {
                        string relativo = archivo.FullName.Substring(_origen.Length).TrimStart('\\');
                        string objetivo = Path.Combine(destino, relativo);
                        Directory.CreateDirectory(Path.GetDirectoryName(objetivo));
                        File.Copy(archivo.FullName, objetivo, true);
                        copiado += archivo.Length;
                        int pct = total == 0 ? 100 : (int)(copiado * 100 / total);
                        if (pct != ultimo)
                        {
                            ultimo = pct;
                            Informar(pct, "Copiando el motor de voz… " + pct + "%");
                        }
                    }
                    Log("copiados " + archivos.Count + " archivos");
                    Directory.CreateDirectory(Path.Combine(destino, "ref"));
                    Directory.CreateDirectory(Path.Combine(destino, "out", "historial"));

                    CrearAccesos(destino);
                    Registrar(destino);
                    Informar(100, "Instalado.");
                    Terminado(destino);
                }
                catch (Exception ex)
                {
                    Log("ERROR " + ex);
                    Fallo("No se pudo instalar: " + ex.Message);
                }
            });
            hilo.IsBackground = true;
            hilo.Start();
        }

        private List<FileInfo> Enumerar()
        {
            var lista = new List<FileInfo>();
            foreach (string ruta in Directory.EnumerateFiles(_origen, "*", SearchOption.AllDirectories))
            {
                string rel = ruta.Substring(_origen.Length).TrimStart('\\');
                string raiz = rel.Split('\\')[0];
                if (Array.IndexOf(ExcluirRaiz, raiz) >= 0) continue;
                bool saltar = false;
                foreach (string trozo in rel.Split('\\'))
                {
                    if (Array.IndexOf(ExcluirCualquiera, trozo) >= 0) { saltar = true; break; }
                }
                if (saltar) continue;
                var info = new FileInfo(ruta);
                lista.Add(info);
            }
            return lista;
        }

        private void Informar(int pct, string texto)
        {
            if (InvokeRequired) { BeginInvoke(new Action<int, string>(Informar), pct, texto); return; }
            _barra.Value = Math.Min(100, Math.Max(0, pct));
            _estado.Text = texto;
        }

        private void Fallo(string mensaje)
        {
            if (InvokeRequired) { BeginInvoke(new Action<string>(Fallo), mensaje); return; }
            _copiando = false;
            _boton.Enabled = true;
            _campo.Enabled = true;
            _acceso.Enabled = true;
            MessageBox.Show(mensaje, "COPYVOICE", MessageBoxButtons.OK, MessageBoxIcon.Error);
        }

        private void Terminado(string destino)
        {
            if (InvokeRequired) { BeginInvoke(new Action<string>(Terminado), destino); return; }
            _copiando = false;
            _boton.Enabled = true;
            _estado.Text = "Instalado en " + destino;
            if (!_auto && MessageBox.Show("COPYVOICE ya está instalado. ¿Abrirlo ahora?", "COPYVOICE",
                    MessageBoxButtons.YesNo, MessageBoxIcon.Information) == DialogResult.Yes)
            {
                try { Process.Start(Path.Combine(destino, "CopyVoice.exe")); } catch { }
            }
            Close();
        }

        private void CrearAccesos(string destino)
        {
            if (_sinAccesos) return;
            string exe = Path.Combine(destino, "CopyVoice.exe");
            if (!File.Exists(exe)) return;
            try
            {
                Type tipo = Type.GetTypeFromProgID("WScript.Shell");
                dynamic shell = Activator.CreateInstance(tipo);
                if (_acceso.Checked)
                {
                    string escritorio = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
                    Acceso(shell, Path.Combine(escritorio, "COPYVOICE.lnk"), exe, destino);
                }
                string menu = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), "COPYVOICE");
                Directory.CreateDirectory(menu);
                Acceso(shell, Path.Combine(menu, "COPYVOICE.lnk"), exe, destino);
            }
            catch
            {
            }
        }

        private static void Acceso(dynamic shell, string ruta, string exe, string destino)
        {
            dynamic enlace = shell.CreateShortcut(ruta);
            enlace.TargetPath = exe;
            enlace.WorkingDirectory = destino;
            enlace.IconLocation = exe + ",0";
            enlace.Description = "COPYVOICE";
            enlace.Save();
        }

        private static void Registrar(string destino)
        {
            try
            {
                using (RegistryKey clave = Registry.CurrentUser.CreateSubKey(
                    @"Software\Microsoft\Windows\CurrentVersion\Uninstall\CopyVoice"))
                {
                    clave.SetValue("DisplayName", "COPYVOICE");
                    clave.SetValue("DisplayVersion", "0.1.2");
                    clave.SetValue("Publisher", "COPYVOICE");
                    clave.SetValue("InstallLocation", destino);
                    clave.SetValue("DisplayIcon", Path.Combine(destino, "CopyVoice.exe"));
                    clave.SetValue("UninstallString", "\"" + Path.Combine(destino, "Desinstalar.exe") + "\"");
                    clave.SetValue("NoModify", 1, RegistryValueKind.DWord);
                    clave.SetValue("NoRepair", 1, RegistryValueKind.DWord);
                }
            }
            catch
            {
            }
        }
    }
}
