# CopyVoice

**Tu voz, en tus palabras.** Clonación de voz y texto a voz **100 % local** para Windows.

CopyVoice graba una referencia de tu voz, aprende su timbre y su entonación y lee
cualquier texto con ella. Sin cuentas, sin nube y sin enviar tu voz a ningún servidor.


## Qué incluye

- Asistente de primera vez: lees un texto de ~18 s, ves la onda y oyes una prueba.
- Estudio para escribir cualquier texto, escucharlo y descargarlo en WAV.
- Historial local de tomas con sus metadatos.
- Normalización de números, horas, fechas, precios y unidades antes de sintetizar.
- Ajustes avanzados: tono, idioma y estilo.
- Interfaz ligera, sin frameworks ni dependencias de frontend.

El motor es **Qwen3-TTS 1.7B** con tres tomas por bloque y selección por rango de
entonación. En una RTX 3050, una frase de 4 s tarda alrededor de 40–60 s. Es el
precio de que suene natural.

## Requisitos

- Windows 10 u 11.
- GPU NVIDIA con unos 6 GB de VRAM (probado en RTX 3050).
- Python 3.12.
- Google Chrome (para la ventana de la app; si no está, se abre el navegador).
- Unos 12 GB libres para el entorno y el modelo.

## Instalación

```powershell
git clone https://github.com/dario90vlc/copyvoice.git
cd copyvoice
powershell -ExecutionPolicy Bypass -File setup.ps1
```

`setup.ps1` crea `qwen\.venv`, instala PyTorch con CUDA y descarga el modelo
`Qwen/Qwen3-TTS-12Hz-1.7B-Base` (~4,3 GB) en `qwen\Qwen3-TTS-12Hz-1.7B-Base`.
Solo se descarga una vez.

### Lanzadores .exe

La release adjunta `CopyVoice.exe`, `Instalar CopyVoice.exe` y `Desinstalar.exe`.
Después de ejecutar `setup.ps1`, copia los tres en esta carpeta:

- `CopyVoice.exe` abre la app en su ventana y la deja en la bandeja del sistema.
- `Instalar CopyVoice.exe` copia la app y el motor (~10 GB) a
  `%LOCALAPPDATA%\Programs\CopyVoice`, crea los accesos directos y registra el
  desinstalador.
- No están firmados: Windows puede mostrar un aviso de SmartScreen.

Los fuentes están en `launcher/`; `launcher\build.ps1` los recompila.

Después:

```bat
CopyVoice.cmd
```

o, para desarrollo:

```bat
qwen\.venv\Scripts\python.exe server.py
```

y abre `http://127.0.0.1:8000`.

## Uso

1. La primera vez, lee el texto que aparece y pulsa el micrófono. La toma debe
   durar entre **12 y 45 s**; el guion está pensado para superar los 15 sin prisa.
2. Escucha la prueba y pulsa **Suena como yo**.
3. Escribe y pulsa **Hablar**. Las tomas quedan en `out/historial/`.

La referencia se guarda en `ref/mi_voz.wav` + `.txt`. **No se sube al repo**:
`ref/` y `out/` están en `.gitignore`.

## Modelos

Esta versión usa **Qwen3-TTS 1.7B (Natural)**. El selector de modelos
(Qwen 0.6B «Rápida» y Ming 0.5B «Ligera», con descarga automática al elegirlos)
es el siguiente paso del proyecto.

## Privacidad

- Todo ocurre en tu ordenador: no hay telemetría ni subida de audio.
- `ref/` contiene tu voz; no lo compartas ni lo subas.
- Puedes borrar `ref/` y `out/` a mano en cualquier momento: la app no los sube a ningún sitio.

## Licencia

El código de CopyVoice es MIT (ver [LICENSE](LICENSE)). El modelo Qwen3-TTS se
distribuye aparte, bajo Apache-2.0; consulta [NOTICE](NOTICE). CopyVoice no
redistribuye pesos de modelos.
