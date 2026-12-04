"""Motor Qwen3-TTS 1.7B-Base: clonación zero-shot en español.

Acento y timbre los impone el clip de referencia (ref/<voz>.wav + su .txt).
Expressividad fiable: un ESTILO, otra toma tuya actuando (ref/<voz>__<estilo>.wav).
Texto largo: se genera por párrafos y se une con pausas (450 ms párrafo, 250 ms frase),
porque de corrido no respira (medido: 1 pausa >150 ms en 26 s).
"""
import re
import sys
import threading
from pathlib import Path

import numpy as np
import soundfile as sf
import torch

import normalizar

RAIZ = Path(__file__).resolve().parent
sys.path.insert(0, str(RAIZ / "qwen"))
from qwen_tts import Qwen3TTSModel  # noqa: E402

IDIOMAS = {"es": "Spanish", "en": "English", "de": "German", "fr": "French",
           "ko": "Korean", "ja": "Japanese", "zh": "Chinese"}

BLOQUE = 200          # caracteres por bloque generado
PAUSA_FRASE = 250     # ms entre frases
PAUSA_PARRAFO = 450   # ms entre párrafos

# Medido contra la voz real: por defecto el modelo da 13 Hz de rango de entonación
# (plano); con temp 0,7 / top_p 0,9 llega a 30 Hz, el mismo rango que la referencia.
MUESTREO = {"temperature": 0.7, "top_p": 0.9}

# La entonación varía mucho entre tomas (13-30 Hz de rango en frases idénticas).
# Se generan TOMAS y se queda la menos plana: cuesta el doble y suena humano.
TOMAS = 3

# tono -> (factor de velocidad, ganancia dB). Sin resíntesis: un vocoder sonaba metálico.
MODULACION = {"": (1.0, 0.0), "neutro": (1.0, 0.0), "entusiasta": (1.08, 1.5),
              "calma": (0.92, -2.0), "serio": (0.97, 0.0)}

NOMBRE = "Qwen3-TTS 1.7B"
_modelo = None
_CANDADO = threading.Lock()   # dos peticiones no pueden cargar el modelo a la vez
_prompts = {}         # (ruta_ref, mtime) -> prompt ya calculado
_objetivos = {}       # ruta_ref -> rango de entonación de la referencia
ULTIMO_TEXTO = ""     # texto tal como se envió al modelo (tras normalización)
ESTADO = {}           # rango_f0 de la última toma elegida


def cargar():
    global _modelo
    with _CANDADO:
        if _modelo is None:
            _modelo = Qwen3TTSModel.from_pretrained(
                str(RAIZ / "qwen" / "Qwen3-TTS-12Hz-1.7B-Base"),
                device_map="cuda:0", dtype=torch.bfloat16)
    return _modelo


def limpiar(voz=None):
    """Olvida prompts y objetivos: obligatorio al reemplazar una referencia."""
    if voz is None:
        _prompts.clear()
    else:
        for clave in [c for c in _prompts if Path(c[0]).stem.split("__", 1)[0] == voz]:
            _prompts.pop(clave, None)
    _objetivos.clear()
    ESTADO.pop("objetivo_f0", None)


def ruta_ref(voz="mi_voz", estilo=""):
    nombre = f"{voz}__{estilo}.wav" if estilo else f"{voz}.wav"
    return RAIZ / "ref" / nombre


def estilos(voz="mi_voz"):
    return sorted(p.stem.split("__", 1)[1] for p in (RAIZ / "ref").glob(f"{voz}__*.wav")
                  if p.with_suffix(".txt").exists())


def texto_ref(ref):
    return Path(ref).with_suffix(".txt").read_text(encoding="utf-8").strip()


def _prompt(voz, estilo):
    ref = ruta_ref(voz, estilo)
    clave = (str(ref), ref.stat().st_mtime_ns)
    if clave not in _prompts:
        _prompts.clear()  # una referencia nueva invalida las anteriores
        _prompts[clave] = cargar().create_voice_clone_prompt(
            ref_audio=str(ref), ref_text=texto_ref(ref), x_vector_only_mode=False)
    return _prompts[clave]


def _partir_larga(frase, limite=BLOQUE):
    """Una frase sin puntuación no puede ir entera al modelo: se corta por palabras."""
    if len(frase) <= limite:
        return [frase]
    partes, actual = [], ""
    for palabra in frase.split():
        if actual and len(actual) + 1 + len(palabra) > limite:
            partes.append(actual)
            actual = palabra
        else:
            actual = f"{actual} {palabra}".strip()
    if actual:
        partes.append(actual)
    return partes


def bloques(texto):
    """Trocea en bloques de frases completas: [(texto, pausa_ms_despues)]."""
    parrafos = [p.strip() for p in texto.split("\n") if p.strip()]
    if not parrafos:
        return []
    salida = []
    for ip, parrafo in enumerate(parrafos):
        frases = [f for f in re.split(r"(?<=[.!?…])\s+", parrafo) if f.strip()]
        piezas = [p for frase in frases for p in _partir_larga(frase)]
        actual = ""
        for pieza in piezas:
            if actual and len(actual) + 1 + len(pieza) > BLOQUE:
                salida.append((actual, PAUSA_FRASE))
                actual = pieza
            else:
                actual = f"{actual} {pieza}".strip()
        if actual:
            salida.append((actual, PAUSA_PARRAFO if ip < len(parrafos) - 1 else 0))
    return salida


def lexico():
    """Sustituciones palabra a palabra: ref/lexico.json {"NASA": "Nasa"}."""
    ruta = RAIZ / "ref" / "lexico.json"
    if not ruta.exists():
        return {}
    import json
    return json.loads(ruta.read_text(encoding="utf-8"))


def _modular(audio, sr, tono):
    """Aplica el tono al audio: solo velocidad y ganancia, sin resíntesis.

    El desplazamiento de tono por vocoder (WORLD/PSOLA) se probó y suena metálico:
    WORLD preserva el timbre medido (0,96) pero introduce coloración de vocoder.
    Se prefiere no tocar la señal: velocidad y volumen ya se perciben y no añaden
    artefactos de resíntesis.
    """
    import librosa

    velocidad, ganancia = MODULACION.get(tono or "", (1.0, 0.0))
    audio = np.asarray(audio, dtype=np.float32)
    if audio.ndim > 1:
        audio = audio.mean(1)

    if velocidad != 1.0:
        audio = librosa.effects.time_stretch(audio, rate=velocidad)
    if ganancia:
        audio = audio * (10 ** (ganancia / 20))
    pico = np.abs(audio).max()
    if pico > 0.98:
        audio = audio * (0.98 / pico)
    return audio


def _aplicar_lexico(texto, cambios):
    for origen, destino in sorted(cambios.items(), key=lambda x: -len(x[0])):
        texto = re.sub(rf"(?<!\w){re.escape(origen)}(?!\w)", destino, texto, flags=re.IGNORECASE)
    return texto


def generar(texto, voz="mi_voz", estilo="", lang="es", salida="out/voz.wav", tono="", tomas=None):
    ref = ruta_ref(voz, estilo)
    if not ref.exists():
        raise FileNotFoundError(f"no existe {ref}")
    if not ref.with_suffix(".txt").exists():
        raise FileNotFoundError(f"falta la transcripción {ref.with_suffix('.txt')}")
    if lang not in IDIOMAS:
        raise ValueError(f"idioma no soportado: {lang} (usa {', '.join(IDIOMAS)})")

    destino = salida if Path(salida).is_absolute() else RAIZ / salida
    Path(destino).parent.mkdir(parents=True, exist_ok=True)

    if lang == "es":
        texto = normalizar.normalizar(texto)
    texto = _aplicar_lexico(texto, lexico())
    global ULTIMO_TEXTO
    ULTIMO_TEXTO = texto

    n_tomas = max(1, int(tomas)) if tomas is not None else TOMAS
    objetivo = _objetivo(ref)
    mejor, mejor_desvio, mejor_rango = None, 1e9, 0.0
    for _ in range(n_tomas):
        piezas, sr = [], None
        for trozo, pausa in bloques(texto) or [(texto, 0)]:
            # El modelo genera hasta 2048 tokens si no encuentra el final; con
            # frases cortas eso son minutos de audio. Se acota por longitud.
            limite = max(80, int(len(trozo) * 2.2))
            wavs, sr = cargar().generate_voice_clone(text=trozo, language=IDIOMAS[lang],
                                                    voice_clone_prompt=_prompt(voz, estilo),
                                                    max_new_tokens=limite, **MUESTREO)
            piezas.append(wavs[0])
            if pausa:
                piezas.append(np.zeros(int(sr * pausa / 1000), dtype=wavs[0].dtype))
        audio = _modular(np.concatenate(piezas), sr, tono)
        rango = _rango_f0(audio, sr)
        # se prefiere la toma cuya entonación se parece a la de la referencia humana
        desvio = abs(rango - objetivo)
        if desvio < mejor_desvio:
            mejor, mejor_desvio, mejor_rango = audio, desvio, rango
    ESTADO["rango_f0"] = round(mejor_rango, 1)
    ESTADO["objetivo_f0"] = round(objetivo, 1)
    sf.write(destino, mejor, sr)
    return destino


def _objetivo(ref):
    """Rango de entonación de la referencia humana: es a lo que debe parecerse la salida."""
    clave = str(Path(ref).resolve())
    if clave not in _objetivos:
        y, sr = sf.read(ref)
        _objetivos[clave] = _rango_f0(y if y.ndim == 1 else y.mean(1), sr)
    return _objetivos[clave]


def _rango_f0(audio, sr):
    """Rango de entonación 5-95 %. pyin es más fiable que autocorrelación para elegir toma."""
    import librosa

    if len(audio) / sr < 1.0:  # en tomas muy cortas pyin dispara valores absurdos
        return 0.0
    y = librosa.resample(np.asarray(audio, dtype=np.float32), orig_sr=sr, target_sr=16000)
    f, _, _ = librosa.pyin(y, fmin=70, fmax=400, sr=16000, frame_length=1024)
    v = f[~np.isnan(f)]
    if len(v) < 20:
        return 0.0
    return float(np.percentile(v, 95) - np.percentile(v, 5))
