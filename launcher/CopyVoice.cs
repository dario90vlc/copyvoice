using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Text.RegularExpressions;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

namespace CopyVoice
{
    internal static class Programa
    {
        private const string Url = "http://127.0.0.1:8000";
        private static Process _servidor;
        private static bool _arrancadoPorMi;
        private static NotifyIcon _bandeja;
        private static string _raiz;
        private static string _datos;
        private static string _log;
        private static string _pidArchivo;

        [STAThread]
        private static void Main(string[] args)
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            _raiz = AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\');
            string datos = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "CopyVoice");
            try
            {
                Directory.CreateDirectory(datos);
            }
            catch
            {
                datos = Path.Combine(_raiz, "out", "datos");
                Directory.CreateDirectory(datos);
            }
            _datos = datos;
            _log = Path.Combine(datos, "copyvoice.log");
            _pidArchivo = Path.Combine(datos, "servidor.pid");
            Escribir("Inicio. args=" + String.Join(" ", args));

            bool silencioso = Array.IndexOf(args, "--prueba") >= 0;
            bool sinVentana = Array.IndexOf(args, "--sin-ventana") >= 0;

            if (silencioso)
            {
                if (!ServidorActivo())
                {
                    _arrancadoPorMi = true;
                    ArrancarServidor();
                    if (!EsperarServidor(150, null))
                    {
                        Escribir("No arrancó el servidor en la prueba.");
                        Environment.Exit(2);
                        return;
                    }
                }
                Escribir("Servidor listo (prueba).");
                Environment.Exit(0);
                return;
            }

            bool primero;
            using (var candado = new Mutex(true, "CopyVoice.Estudio", out primero))
            {
                if (!primero)
                {
                    AbrirVentana();
                    return;
                }

                if (!ServidorActivo())
                {
                    _arrancadoPorMi = true;
                    if (!ArrancarConAviso())
                    {
                        return;
                    }
                }
                else
                {
                    string motor = MotorDelServidor();
                    if (motor == null || !motor.StartsWith("Qwen3-TTS", StringComparison.OrdinalIgnoreCase))
                    {
                        MessageBox.Show(
                            "Hay una versión anterior de COPYVOICE abierta (motor " + (motor ?? "desconocido") + ").\n\n" +
                            "Ciérrala desde el icono de la bandeja del sistema (Salir) y vuelve a abrir la app.",
                            "COPYVOICE", MessageBoxButtons.OK, MessageBoxIcon.Information);
                        return;
                    }
                    AdoptarServidor();
                }

                if (sinVentana)
                {
                    Escribir("Servidor listo.");
                    Environment.Exit(0);
                    return;
                }

                AbrirVentana();
                MontarBandeja();
                Application.Run();
            }
        }

        private static bool ServidorActivo()
        {
            try
            {
                var peticion = (HttpWebRequest)WebRequest.Create(Url + "/estado");
                peticion.Timeout = 1500;
                peticion.ReadWriteTimeout = 1500;
                peticion.Proxy = null;
                using (var respuesta = (HttpWebResponse)peticion.GetResponse())
                {
                    return (int)respuesta.StatusCode == 200;
                }
            }
            catch
            {
                return false;
            }
        }

        private static string MotorDelServidor()
        {
            try
            {
                var peticion = (HttpWebRequest)WebRequest.Create(Url + "/estado");
                peticion.Timeout = 1500;
                peticion.ReadWriteTimeout = 1500;
                peticion.Proxy = null;
                using (var respuesta = (HttpWebResponse)peticion.GetResponse())
                using (var lector = new StreamReader(respuesta.GetResponseStream()))
                {
                    string cuerpo = lector.ReadToEnd();
                    var coincidencia = Regex.Match(cuerpo, "\"motor\"\\s*:\\s*\"([^\"]+)\"");
                    return coincidencia.Success ? coincidencia.Groups[1].Value : null;
                }
            }
            catch
            {
                return null;
            }
        }

        private static bool ArrancarConAviso()
        {
            using (var aviso = new Aviso())
            {
                bool listo = false;
                aviso.Shown += delegate
                {
                    ArrancarServidor();
                    listo = EsperarServidor(150, aviso);
                    aviso.CerrarCon(listo);
                };
                aviso.ShowDialog();
                bool ok = ServidorActivo();
                if (!ok)
                {
                    MatarServidor();
                    if (!aviso.Cancelado)
                    {
                        MessageBox.Show("No se pudo encender el estudio. Revisa el registro en:\n" + _log,
                            "COPYVOICE", MessageBoxButtons.OK, MessageBoxIcon.Error);
                    }
                }
                return ok;
            }
        }

        private static void MatarServidor()
        {
            try
            {
                if (_servidor != null && !_servidor.HasExited)
                {
                    var info = new ProcessStartInfo("taskkill", "/PID " + _servidor.Id + " /T /F")
                    {
                        CreateNoWindow = true,
                        UseShellExecute = false,
                    };
                    Process.Start(info);
                }
            }
            catch
            {
            }
        }

        private static bool EsperarServidor(int segundos, Aviso aviso)
        {
            for (int i = 0; i < segundos * 4; i++)
            {
                if (ServidorActivo()) return true;
                if (aviso != null && aviso.Cancelado) return false;
                if (aviso != null) aviso.Refrescar(i / 4);
                Application.DoEvents();
                Thread.Sleep(250);
            }
            return false;
        }

        private static void ArrancarServidor()
        {
            try
            {
                string python = Path.Combine(_raiz, "qwen", ".venv", "Scripts", "python.exe");
                if (!File.Exists(python))
                {
                    Escribir("Falta qwen\\.venv\\Scripts\\python.exe");
                    return;
                }
                var info = new ProcessStartInfo(python, "server.py")
                {
                    WorkingDirectory = _raiz,
                    UseShellExecute = false,
                    CreateNoWindow = true,
                    RedirectStandardOutput = true,
                    RedirectStandardError = true,
                };
                _servidor = new Process { StartInfo = info, EnableRaisingEvents = true };
                _servidor.OutputDataReceived += (s, e) => { if (!String.IsNullOrEmpty(e.Data)) Escribir(e.Data); };
                _servidor.ErrorDataReceived += (s, e) => { if (!String.IsNullOrEmpty(e.Data)) Escribir(e.Data); };
                _servidor.Start();
                _servidor.BeginOutputReadLine();
                _servidor.BeginErrorReadLine();
                try { File.WriteAllText(_pidArchivo, _servidor.Id.ToString()); } catch { }
                Escribir("Servidor iniciado: " + _servidor.Id);
            }
            catch (Exception ex)
            {
                Escribir("Error al iniciar: " + ex.Message);
            }
        }

        private static void AdoptarServidor()
        {
            try
            {
                if (!File.Exists(_pidArchivo)) return;
                int pid = int.Parse(File.ReadAllText(_pidArchivo).Trim());
                var proceso = Process.GetProcessById(pid);
                if (proceso.HasExited || proceso.ProcessName.IndexOf("python", StringComparison.OrdinalIgnoreCase) < 0)
                {
                    File.Delete(_pidArchivo);
                    return;
                }
                _servidor = proceso;
                _arrancadoPorMi = true;
                Escribir("Servidor adoptado: " + pid);
            }
            catch
            {
                try { File.Delete(_pidArchivo); } catch { }
            }
        }

        private static void Escribir(string linea)
        {
            try
            {
                File.AppendAllText(_log, DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + "  " + linea + Environment.NewLine);
            }
            catch
            {
            }
        }

        private static void AbrirVentana()
        {
            try
            {
                string chrome = BuscarChrome();
                string perfil = Path.Combine(_datos, "Chrome");
                if (chrome != null)
                {
                    var info = new ProcessStartInfo(chrome);
                    info.Arguments = "--app=" + Url + " --window-size=1280,920 --no-first-run --no-default-browser-check --user-data-dir=\"" + perfil + "\"";
                    info.UseShellExecute = false;
                    Process.Start(info);
                }
                else
                {
                    Process.Start(new ProcessStartInfo(Url) { UseShellExecute = true });
                }
            }
            catch (Exception ex)
            {
                Escribir("No se pudo abrir la ventana: " + ex.Message);
                MessageBox.Show("No se pudo abrir la ventana de la app. Abre " + Url + " en el navegador.",
                    "COPYVOICE", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            }
        }

        private static string BuscarChrome()
        {
            string[] rutas =
            {
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Google", "Chrome", "Application", "chrome.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), "Google", "Chrome", "Application", "chrome.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Google", "Chrome", "Application", "chrome.exe"),
            };
            foreach (string ruta in rutas)
            {
                if (File.Exists(ruta)) return ruta;
            }
            return null;
        }

        private static void MontarBandeja()
        {
            _bandeja = new NotifyIcon();
            _bandeja.Icon = Icono();
            _bandeja.Text = "COPYVOICE";
            _bandeja.Visible = true;
            var menu = new ContextMenuStrip();
            menu.Items.Add("Abrir COPYVOICE", null, delegate { AbrirVentana(); });
            menu.Items.Add("Abrir carpeta de tomas", null, delegate
            {
                string tomas = Path.Combine(_raiz, "out", "historial");
                Directory.CreateDirectory(tomas);
                Process.Start(new ProcessStartInfo(tomas) { UseShellExecute = true });
            });
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add("Salir", null, delegate { Salir(); });
            _bandeja.ContextMenuStrip = menu;
            _bandeja.DoubleClick += delegate { AbrirVentana(); };
        }

        private static Icon Icono()
        {
            using (var bmp = new Bitmap(32, 32))
            using (var g = Graphics.FromImage(bmp))
            {
                g.SmoothingMode = System.Drawing.Drawing2D.SmoothingMode.AntiAlias;
                g.Clear(Color.Transparent);
                using (var papel = new SolidBrush(Color.FromArgb(243, 236, 225)))
                using (var tinta = new SolidBrush(Color.FromArgb(194, 69, 45)))
                {
                    g.FillEllipse(papel, 0, 0, 31, 31);
                    g.FillEllipse(tinta, 11, 6, 10, 16);
                    g.FillRectangle(tinta, 9, 23, 14, 3);
                }
                IntPtr h = bmp.GetHicon();
                return Icon.FromHandle(h);
            }
        }

        private static void Salir()
        {
            try
            {
                if (_bandeja != null) { _bandeja.Visible = false; _bandeja.Dispose(); }
                if (_arrancadoPorMi && _servidor != null && !_servidor.HasExited)
                {
                    var info = new ProcessStartInfo("taskkill", "/PID " + _servidor.Id + " /T /F")
                    {
                        CreateNoWindow = true,
                        UseShellExecute = false,
                    };
                    Process.Start(info);
                    try { File.Delete(_pidArchivo); } catch { }
                }
            }
            catch (Exception ex)
            {
                Escribir("Error al salir: " + ex.Message);
            }
            Application.ExitThread();
        }

        private sealed class Aviso : Form
        {
            private readonly Label _estado;
            private readonly ProgressBar _barra;
            private readonly Button _cancelar;
            public bool Cancelado { get; private set; }
            private bool _cierreProgramatico;

            public Aviso()
            {
                Text = "COPYVOICE";
                FormBorderStyle = FormBorderStyle.FixedDialog;
                MaximizeBox = false;
                MinimizeBox = false;
                StartPosition = FormStartPosition.CenterScreen;
                ClientSize = new Size(460, 250);
                BackColor = Color.FromArgb(243, 236, 225);
                ForeColor = Color.FromArgb(30, 26, 21);
                Font = new Font("Segoe UI", 9F);

                var marca = new Label();
                marca.Text = "COPYVOICE";
                marca.Font = new Font("Georgia", 22F, FontStyle.Regular);
                marca.AutoSize = true;
                marca.Location = new Point(34, 28);
                Controls.Add(marca);

                var titulo = new Label();
                titulo.Text = "Preparando tu estudio";
                titulo.Font = new Font("Georgia", 13F, FontStyle.Italic);
                titulo.AutoSize = true;
                titulo.Location = new Point(36, 82);
                Controls.Add(titulo);

                _estado = new Label();
                _estado.Text = "Encendiendo el motor de voz…";
                _estado.AutoSize = false;
                _estado.Size = new Size(390, 24);
                _estado.Location = new Point(36, 116);
                _estado.ForeColor = Color.FromArgb(109, 100, 87);
                Controls.Add(_estado);

                _barra = new ProgressBar();
                _barra.Style = ProgressBarStyle.Marquee;
                _barra.MarqueeAnimationSpeed = 24;
                _barra.Location = new Point(36, 148);
                _barra.Size = new Size(388, 4);
                Controls.Add(_barra);

                _cancelar = new Button();
                _cancelar.Text = "Cancelar";
                _cancelar.FlatStyle = FlatStyle.Flat;
                _cancelar.FlatAppearance.BorderColor = Color.FromArgb(160, 150, 135);
                _cancelar.BackColor = Color.FromArgb(243, 236, 225);
                _cancelar.Location = new Point(330, 196);
                _cancelar.Size = new Size(94, 30);
                _cancelar.Click += delegate { Cancelado = true; Close(); };
                Controls.Add(_cancelar);
            }

            protected override void OnFormClosing(FormClosingEventArgs e)
            {
                if (!Cancelado && !_listo && !_cierreProgramatico) Cancelado = true;
                base.OnFormClosing(e);
            }

            private bool _listo;
            public void Refrescar(int segundos)
            {
                _estado.Text = segundos < 3
                    ? "Encendiendo el motor de voz…"
                    : "Cargando tu voz en la gráfica… " + segundos + " s";
            }

            public void CerrarCon(bool listo)
            {
                _listo = listo;
                _cierreProgramatico = true;
                Close();
            }
        }
    }
}
