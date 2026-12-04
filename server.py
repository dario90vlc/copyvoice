"""Servidor local de COPYVOICE.

  qwen\\.venv\\Scripts\\python.exe server.py     ->  http://127.0.0.1:8000

La app habla con esta API:
  GET  /estado                     motor, voz y estado de carga
  POST /referencia?voz=&texto=     guarda la grabación de referencia (body = WAV)
  POST /prueba                     genera la primera prueba de clonación
  POST /tts                        {"texto","voz","estilo","tono","lang"}
  GET  /historial                  últimas tomas
  GET  /voz/<id>                   audio de referencia
  GET  /audio/<archivo>            toma generada
"""
import asyncio
import io
import json
import os
import re
import threading
import time
from contextlib import asynccontextmanager
from pathlib import Path

import numpy as np
import soundfile as sf
import torch
from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, HTMLResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

import motor

RAIZ = Path(__file__).resolve().parent
WEB = RAIZ / "web"
REF = RAIZ / "ref"
HISTORIAL = RAIZ / "out" / "historial"
VOZ = "mi_voz"
SR_REF = 44100
TEXTO_PRUEBA = ("Hola. Esta es mi voz clonada. "
                "Si te suena a mí, ya podemos empezar.")

CANDADO = asyncio.Lock()  # una GPU: las generaciones se serializan
CANDADO_CARGA = threading.Lock()
CARGA = {"listo": False, "cargando": False, "error": None}
ORIGENES = {"http://127.0.0.1:8000", "http://localhost:8000"}
_ID = re.compile(r"^[a-z0-9_-]{1,40}$")
_ARCHIVO = re.compile(r"^[\w.-]{1,120}\.wav$")


@asynccontextmanager
async def ciclo(app):
    threading.Thread(target=_cargar_modelo, daemon=True).start()
    yield


def _cargar_modelo():
    with CANDADO_CARGA:
        if CARGA["listo"] or CARGA["cargando"]:
            return
        CARGA["cargando"] = True
        CARGA["error"] = None
    try:
        motor.cargar()
        CARGA["listo"] = True
    except Exception as e:  # noqa: BLE001 - se muestra en la app
        CARGA["error"] = str(e)
    finally:
        CARGA["cargando"] = False


app = FastAPI(title="COPYVOICE", docs_url="/api", lifespan=ciclo)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://127.0.0.1:8000", "http://localhost:8000"],
    allow_methods=["*"], allow_headers=["*"],
)
app.mount("/web", StaticFiles(directory=WEB), name="web")


class Peticion(BaseModel):
    texto: str = Field(min_length=1, max_length=8000)
    voz: str = VOZ
    estilo: str = ""
    tono: str = ""
    lang: str = "es"


def tiene_voz():
    return (REF / f"{VOZ}.wav").is_file() and (REF / f"{VOZ}.txt").is_file()


def voces():
    salida = []
    for p in sorted(REF.glob("*.wav")):
        if "__" in p.stem or not p.with_suffix(".txt").exists():
            continue
        salida.append({"id": p.stem, "estilos": motor.estilos(p.stem)})
    return salida


def _gpu():
    if "gpu" not in CARGA:
        try:
            CARGA["gpu"] = torch.cuda.get_device_name(0) if torch.cuda.is_available() else "CPU"
        except Exception:  # noqa: BLE001
            CARGA["gpu"] = "CPU"
    return CARGA["gpu"]


def _verificar_origen(request: Request):
    """Un POST de otra web no debe poder tocar la voz ni lanzar la GPU."""
    origen = (request.headers.get("origin") or "").strip().lower()
    sitio = (request.headers.get("sec-fetch-site") or "").strip().lower()
    if origen and origen not in ORIGENES:
        raise HTTPException(403, "origen no permitido")
    if sitio == "cross-site":
        raise HTTPException(403, "origen no permitido")


def _ruta_dentro(base: Path, nombre: str, sufijo="") -> Path:
    if not nombre or "/" in nombre or "\\" in nombre or ".." in nombre:
        raise HTTPException(404, "no encontrado")
    ruta = (base / f"{nombre}{sufijo}").resolve()
    if ruta.parent != base.resolve() or not ruta.is_file():
        raise HTTPException(404, "no encontrado")
    return ruta


def _guardar_referencia(cuerpo: bytes, texto: str):
    """Valida el WAV grabado, lo deja mono a 44,1 kHz y escribe su transcripción."""
    try:
        datos, sr = sf.read(io.BytesIO(cuerpo), dtype="float32", always_2d=False)
    except Exception as e:  # noqa: BLE001
        raise ValueError(f"el audio no se pudo leer ({e})") from e
    if datos.ndim > 1:
        datos = datos.mean(1)
    duracion = len(datos) / sr
    if duracion < 3:
        raise ValueError("la grabación es demasiado corta (mínimo 3 segundos)")
    if duracion > 90:
        raise ValueError("la grabación es demasiado larga (máximo 90 segundos)")
    pico = float(np.abs(datos).max()) if datos.size else 0.0
    if pico < 0.01:
        raise ValueError("no se oye nada en la grabación")

    import librosa

    if sr != SR_REF:
        datos = librosa.resample(datos, orig_sr=sr, target_sr=SR_REF)
    recortado, _ = librosa.effects.trim(datos, top_db=40)
    if len(recortado) / SR_REF >= 2:
        datos = recortado
    datos = datos / max(float(np.abs(datos).max()), 1e-6) * 0.95

    REF.mkdir(parents=True, exist_ok=True)
    sf.write(REF / f"{VOZ}.wav", datos, SR_REF, subtype="PCM_16")
    (REF / f"{VOZ}.txt").write_text(texto.strip() + "\n", encoding="utf-8")
    motor.limpiar(VOZ)
    return {"ok": True, "duracion": round(len(datos) / SR_REF, 1), "tiene_voz": True}


@app.get("/", response_class=HTMLResponse)
def inicio():
    respuesta = HTMLResponse((WEB / "index.html").read_text(encoding="utf-8"))
    respuesta.headers["Cache-Control"] = "no-store"
    return respuesta


@app.get("/favicon.ico")
def favicon():
    return Response(status_code=204)


@app.get("/estado")
def estado():
    return {
        "listo": CARGA["listo"],
        "cargando": CARGA["cargando"],
        "error": CARGA["error"],
        "tiene_voz": tiene_voz(),
        "voz": VOZ,
        "voces": voces(),
        "gpu": _gpu(),
        "motor": getattr(motor, "NOMBRE", "Qwen3-TTS 1.7B"),
        "version": "1.0",
    }


@app.get("/voces")
def listar_voces():
    return voces()


@app.get("/voz/{nombre}")
def muestra_voz(nombre: str):
    if not _ID.fullmatch(nombre):
        raise HTTPException(404, "voz desconocida")
    return FileResponse(_ruta_dentro(REF, nombre, ".wav"), media_type="audio/wav")


@app.post("/referencia")
async def guardar_referencia(request: Request, voz: str = VOZ, texto: str = ""):
    _verificar_origen(request)
    if not (request.headers.get("content-type") or "").lower().startswith("audio/"):
        raise HTTPException(415, "la grabación debe ser un WAV")
    if voz != VOZ or not texto.strip():
        raise HTTPException(400, "faltan la voz o el texto de la grabación")
    texto = texto.strip()
    if not 20 <= len(texto) <= 1200:
        raise HTTPException(400, "el texto de la grabación no tiene una longitud válida")
    cuerpo = await request.body()
    if not 2000 <= len(cuerpo) <= 40_000_000:
        raise HTTPException(400, "la grabación no tiene un tamaño válido")
    try:
        async with CANDADO:
            datos = await asyncio.to_thread(_guardar_referencia, cuerpo, texto)
    except ValueError as e:
        raise HTTPException(400, str(e)) from e
    return datos


@app.post("/prueba")
async def prueba(request: Request):
    _verificar_origen(request)
    if not tiene_voz():
        raise HTTPException(400, "todavía no hay una voz grabada")
    if not CARGA["listo"]:
        raise HTTPException(503, "el estudio todavía se está preparando")
    destino = RAIZ / "out" / "prueba.wav"
    destino.parent.mkdir(parents=True, exist_ok=True)
    t0 = time.time()
    async with CANDADO:
        try:
            await asyncio.to_thread(motor.generar, TEXTO_PRUEBA, VOZ, "", "es", destino, "", 2)
            leido = motor.ULTIMO_TEXTO
            rango = motor.ESTADO.get("rango_f0")
        except Exception as e:  # noqa: BLE001
            raise HTTPException(500, f"no se pudo crear la prueba: {e}") from e
    return {
        "url": "/audio-prueba",
        "texto": TEXTO_PRUEBA,
        "leido": leido,
        "entonacion_hz": rango,
        "segundos_audio": round(float(sf.info(str(destino)).duration), 1),
        "segundos_generacion": round(time.time() - t0, 1),
    }


@app.post("/reiniciar")
def reiniciar(request: Request):
    _verificar_origen(request)
    if CARGA["listo"]:
        return {"ok": True, "listo": True}
    CARGA["error"] = None
    threading.Thread(target=_cargar_modelo, daemon=True).start()
    return {"ok": True, "listo": False}


@app.get("/audio-prueba")
def audio_prueba():
    ruta = RAIZ / "out" / "prueba.wav"
    if not ruta.is_file():
        raise HTTPException(404, "todavía no hay prueba")
    return FileResponse(ruta, media_type="audio/wav", headers={"Cache-Control": "no-store"})


@app.post("/tts")
async def sintetizar(p: Peticion, request: Request):
    _verificar_origen(request)
    if p.lang not in motor.IDIOMAS:
        raise HTTPException(400, f"idioma no soportado: {p.lang}")
    if p.voz != VOZ or not _ID.fullmatch(p.voz):
        raise HTTPException(404, "voz desconocida")
    if p.estilo and not _ID.fullmatch(p.estilo):
        raise HTTPException(400, "estilo no válido")
    if not motor.ruta_ref(p.voz, p.estilo).exists():
        raise HTTPException(404, f"no existe la referencia de {p.voz}")
    if not CARGA["listo"]:
        raise HTTPException(503, "el estudio todavía se está preparando")
    texto = p.texto.strip()
    if not texto:
        raise HTTPException(400, "el texto está vacío")

    HISTORIAL.mkdir(parents=True, exist_ok=True)
    t0 = time.time()
    async with CANDADO:
        nombre = time.strftime("%Y%m%d-%H%M%S") + f"-{int(time.time() * 1000) % 1000:03d}-{p.voz}.wav"
        destino = HISTORIAL / nombre
        try:
            await asyncio.to_thread(motor.generar, texto, p.voz, p.estilo, p.lang,
                                    destino, p.tono)
        except Exception as e:  # noqa: BLE001
            raise HTTPException(500, f"fallo al generar: {e}") from e
        # Se leen dentro del candado: otra petición no puede pisar el estado.
        leido = motor.ULTIMO_TEXTO
        rango = motor.ESTADO.get("rango_f0")
        info = sf.info(str(destino))
        try:
            destino.with_suffix(".json").write_text(json.dumps(
                {"texto": texto, "leido": leido, "voz": p.voz, "estilo": p.estilo,
                 "tono": p.tono, "lang": p.lang, "archivo": nombre,
                 "fecha": time.strftime("%Y-%m-%d %H:%M:%S"),
                 "entonacion_hz": rango,
                 "segundos_audio": round(info.duration, 1),
                 "segundos_generacion": round(time.time() - t0, 1)},
                ensure_ascii=False), encoding="utf-8")
        except OSError:
            pass
    return {"archivo": nombre, "url": f"/audio/{nombre}", "texto": texto,
            "leido": leido, "entonacion_hz": rango,
            "segundos_audio": round(info.duration, 1),
            "segundos_generacion": round(time.time() - t0, 1)}


@app.get("/audio/{nombre}")
def audio(nombre: str):
    if not _ARCHIVO.fullmatch(nombre):
        raise HTTPException(404, "audio no encontrado")
    return FileResponse(_ruta_dentro(HISTORIAL, nombre), media_type="audio/wav")


@app.get("/historial")
def historial():
    if not HISTORIAL.exists():
        return []
    salida = []
    for meta in sorted(HISTORIAL.glob("*.json"), reverse=True)[:12]:
        try:
            datos = json.loads(meta.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            continue
        datos["url"] = f"/audio/{datos.get('archivo', '')}"
        salida.append(datos)
    return salida


if __name__ == "__main__":
    import uvicorn

    puerto = int(os.environ.get("VOZ_PORT", "8000"))
    uvicorn.run(app, host="127.0.0.1", port=puerto, log_level="warning")

