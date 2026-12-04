(() => {
  "use strict";

  const $ = (sel, raiz = document) => raiz.querySelector(sel);
  const $$ = (sel, raiz = document) => Array.from(raiz.querySelectorAll(sel));

  // Un solo guion continuo: con dos tomas unidas Qwen no encontraba el final
  // y alargaba el audio. Este texto dura ~18 s, por encima del mínimo de 12.
  const GUION = "Durante los próximos meses veremos cambios enormes en la forma en que " +
    "interactuamos con los ordenadores, desde modelos capaces de ejecutar tareas complejas " +
    "en local, hasta herramientas que entienden el contexto sin necesidad de repetir las " +
    "mismas instrucciones una y otra vez.";
  const DURACION_MAX = 45;
  const DURACION_MIN = 12;
  const VOCES = { es: "Español", en: "Inglés", fr: "Francés", de: "Alemán", ja: "Japonés", ko: "Coreano", zh: "Chino" };

  const estado = {
    datos: null,
    listo: false,
    tieneVoz: false,
    cfg: { tono: "", lang: "es", estilo: "" },
    sondeo: null,
    pantalla: "cargando",
  };

  let repToma = null;
  let repPrueba = null;
  let repResultado = null;
  let grabadora = null;
  let toma = null;
  let modoRegrabar = false;
  let referenciaGuardada = false;
  let relojGeneracion = null;
  let guardando = false;
  let creandoPrueba = false;
  let grabacionCancelada = false;

  const ctxCompartido = (() => {
    let ctx = null;
    return () => {
      if (!ctx) ctx = new (window.AudioContext || window.webkitAudioContext)();
      return ctx;
    };
  })();

  /* ------------------------------------------------------------------ */
  /* utilidades                                                          */
  /* ------------------------------------------------------------------ */

  const dormir = (ms) => new Promise((r) => setTimeout(r, ms));

  function segundos(s) {
    const n = Math.max(0, Math.round(s || 0));
    return `${Math.floor(n / 60)}:${String(n % 60).padStart(2, "0")}`;
  }

  function aviso(texto, ms = 4000) {
    const caja = $("#aviso");
    caja.textContent = texto;
    caja.classList.add("visible");
    clearTimeout(caja._t);
    caja._t = setTimeout(() => caja.classList.remove("visible"), ms);
  }

  async function api(url, opciones = {}) {
    const r = await fetch(url, opciones);
    let cuerpo = null;
    try { cuerpo = await r.json(); } catch { /* respuesta sin JSON */ }
    if (!r.ok) {
      const detalle = cuerpo && cuerpo.detail ? cuerpo.detail : `Error ${r.status}`;
      throw new Error(detalle);
    }
    return cuerpo;
  }

  function mostrar(pantalla) {
    estado.pantalla = pantalla;
    $$("[data-pantalla]").forEach((s) => { s.hidden = s.dataset.pantalla !== pantalla; });
    $("#btn-avanzado").hidden = pantalla !== "estudio";
    $("#marca").setAttribute("aria-label", pantalla === "estudio" ? "COPYVOICE, ir al estudio" : "COPYVOICE");
    window.scrollTo({ top: 0, behavior: "auto" });
    const titulo = $(`[data-pantalla="${pantalla}"] h1`);
    if (titulo) {
      titulo.setAttribute("tabindex", "-1");
      titulo.focus({ preventScroll: true });
    }
  }

  function pintarConexion() {
    const e = estado.datos;
    const punto = $("#punto");
    const texto = $("#estado-texto");
    punto.className = "punto";
    if (!e) { punto.classList.add("cargando"); texto.textContent = "Encendiendo"; return; }
    if (e.error) { punto.classList.add("error"); texto.textContent = "Sin conexión"; return; }
    if (!e.listo) { punto.classList.add("cargando"); texto.textContent = "Preparando"; return; }
    punto.classList.add("listo");
    texto.textContent = "Local · listo";
  }

  function aplicarEstado(e) {
    estado.datos = e;
    estado.listo = Boolean(e.listo);
    estado.tieneVoz = Boolean(e.tiene_voz);
    pintarConexion();
    $("#nombre-voz").textContent = e.voz || "mi_voz";
    $("#voz-nota").textContent = e.listo ? "lista en este ordenador" : "preparando el estudio";
    const motor = e.motor || "Qwen3-TTS";
    $("#motor-info").textContent = `Motor ${motor} · ${e.gpu || "GPU"} · 100% local · nada sale de este equipo.`;
    pintarEstilos();
    actualizarEstudio();
  }

  function actualizarEstudio() {
    const boton = $("#btn-hablar");
    const pista = $("#pista-estudio");
    if (!boton) return;
    boton.disabled = !estado.listo && Boolean(estado.datos);
    if (!estado.datos) return;
    if (!estado.listo) {
      pista.textContent = "El estudio se está preparando. Podrás hablar en cuanto termine.";
    } else {
      pista.textContent = "Ctrl + Enter para hablar. Los números, horas y precios se leen solos.";
    }
  }

  function pintarEstilos() {
    const campo = $("#campo-estilo");
    const select = $("#estilo");
    const voz = (estado.datos?.voces || []).find((v) => v.id === (estado.datos?.voz || "mi_voz"));
    const estilos = voz ? voz.estilos || [] : [];
    if (!estilos.length) { campo.hidden = true; return; }
    campo.hidden = false;
    select.innerHTML = '<option value="">neutro</option>';
    estilos.forEach((nombre) => {
      const o = document.createElement("option");
      o.value = nombre;
      o.textContent = nombre;
      select.appendChild(o);
    });
  }

  /* ------------------------------------------------------------------ */
  /* reproductor                                                         */
  /* ------------------------------------------------------------------ */

  function picosDe(datos, cuantos) {
    const bloque = Math.max(1, Math.floor(datos.length / cuantos));
    const picos = [];
    let maximo = 0;
    for (let i = 0; i < cuantos; i++) {
      let pico = 0;
      const inicio = i * bloque;
      for (let j = 0; j < bloque && inicio + j < datos.length; j++) {
        const v = Math.abs(datos[inicio + j]);
        if (v > pico) pico = v;
      }
      picos.push(pico);
      if (pico > maximo) maximo = pico;
    }
    return maximo > 0 ? picos.map((p) => p / maximo) : picos;
  }

  class Reproductor {
    constructor(host) {
      this.host = host;
      this.audio = new Audio();
      this.picos = null;
      this.total = 0;
      host.innerHTML = `
        <button class="reproductor__play" type="button" aria-label="Reproducir">
          <svg class="icono icono-play"><use href="#i-play"/></svg>
          <svg class="icono icono-pausa"><use href="#i-pausa"/></svg>
        </button>
        <div class="reproductor__onda"><canvas></canvas></div>
        <span class="reproductor__tiempo">0:00</span>
        <a class="reproductor__bajar" download hidden aria-label="Descargar audio">
          <svg class="icono"><use href="#i-bajar"/></svg>
        </a>`;
      this.boton = $(".reproductor__play", host);
      this.canvas = $("canvas", host);
      this.tiempo = $(".reproductor__tiempo", host);
      this.bajar = $(".reproductor__bajar", host);
      this.ctx = this.canvas.getContext("2d");

      this.boton.addEventListener("click", () => this.alternar());
      this.canvas.addEventListener("click", (ev) => this.buscar(ev));
      this.audio.addEventListener("timeupdate", () => this.pintar());
      this.audio.addEventListener("loadedmetadata", () => { this.total = this.audio.duration; this.pintar(); });
      this.audio.addEventListener("play", () => this.boton.classList.add("sonando"));
      this.audio.addEventListener("pause", () => this.boton.classList.remove("sonando"));
      this.audio.addEventListener("ended", () => {
        this.boton.classList.remove("sonando");
        this.tiempo.textContent = segundos(this.total);
        this.pintar();
      });
      new ResizeObserver(() => this.pintar()).observe(this.canvas);
    }

    async cargar(src, { nombre = null } = {}) {
      this.audio.pause();
      this.audio.src = src;
      this.audio.load();
      this.picos = null;
      this.total = 0;
      this.tiempo.textContent = "0:00";
      this.bajar.hidden = !nombre;
      if (nombre) { this.bajar.href = src; this.bajar.download = nombre; }
      this.pintar();
      try {
        const datos = await (await fetch(src)).arrayBuffer();
        const buffer = await ctxCompartido().decodeAudioData(datos.slice(0));
        this.picos = picosDe(buffer.getChannelData(0), 150);
        this.pintar();
      } catch { /* si no se puede analizar, queda una línea base */ }
    }

    alternar() {
      if (!this.audio.src) return;
      if (this.audio.paused) this.audio.play().catch(() => aviso("No se pudo reproducir el audio."));
      else this.audio.pause();
    }

    buscar(ev) {
      if (!this.total) return;
      const rect = this.canvas.getBoundingClientRect();
      const x = Math.min(Math.max(ev.clientX - rect.left, 0), rect.width);
      this.audio.currentTime = (x / rect.width) * this.total;
    }

    pintar() {
      const dpr = window.devicePixelRatio || 1;
      const ancho = this.canvas.clientWidth || 200;
      const alto = this.canvas.clientHeight || 44;
      if (this.canvas.width !== Math.round(ancho * dpr)) {
        this.canvas.width = Math.round(ancho * dpr);
        this.canvas.height = Math.round(alto * dpr);
      }
      const ctx = this.ctx;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, ancho, alto);
      const medio = alto / 2;
      const progreso = this.total ? Math.min(1, this.audio.currentTime / this.total) : 0;
      const tinta = "rgba(30,26,21,.26)";
      const hecho = "#c2452d";

      if (!this.picos) {
        ctx.strokeStyle = "rgba(30,26,21,.18)";
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(0, medio);
        ctx.lineTo(ancho, medio);
        ctx.stroke();
        return;
      }

      const n = this.picos.length;
      const paso = ancho / n;
      const barra = Math.max(1.5, paso * 0.58);
      for (let i = 0; i < n; i++) {
        const h = Math.max(1.5, this.picos[i] * alto * 0.82);
        ctx.fillStyle = i / n <= progreso ? hecho : tinta;
        ctx.fillRect(i * paso + (paso - barra) / 2, medio - h / 2, barra, h);
      }
      if (this.total) {
        const x = progreso * ancho;
        ctx.strokeStyle = "rgba(30,26,21,.42)";
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, alto);
        ctx.stroke();
        this.tiempo.textContent = segundos(this.audio.currentTime);
      }
    }
  }

  /* ------------------------------------------------------------------ */
  /* grabadora                                                           */
  /* ------------------------------------------------------------------ */

  async function codificarWav(muestras, sr) {
    const bytes = new ArrayBuffer(44 + muestras.length * 2);
    const vista = new DataView(bytes);
    const escribir = (pos, texto) => {
      for (let i = 0; i < texto.length; i++) vista.setUint8(pos + i, texto.charCodeAt(i));
    };
    escribir(0, "RIFF");
    vista.setUint32(4, 36 + muestras.length * 2, true);
    escribir(8, "WAVE");
    escribir(12, "fmt ");
    vista.setUint32(16, 16, true);
    vista.setUint16(20, 1, true);
    vista.setUint16(22, 1, true);
    vista.setUint32(24, sr, true);
    vista.setUint32(28, sr * 2, true);
    vista.setUint16(32, 2, true);
    vista.setUint16(34, 16, true);
    escribir(36, "data");
    vista.setUint32(40, muestras.length * 2, true);
    let pos = 44;
    for (let i = 0; i < muestras.length; i++) {
      const s = Math.max(-1, Math.min(1, muestras[i]));
      vista.setInt16(pos, s < 0 ? s * 0x8000 : s * 0x7fff, true);
      pos += 2;
    }
    return new Blob([bytes], { type: "audio/wav" });
  }

  async function remuestrear(buffer, srDestino = 44100) {
    const duracion = buffer.duration;
    if (!duracion) return null;
    const offline = new OfflineAudioContext(1, Math.ceil(duracion * srDestino), srDestino);
    const fuente = offline.createBufferSource();
    fuente.buffer = buffer;
    fuente.connect(offline.destination);
    fuente.start();
    const resultado = await offline.startRendering();
    return resultado.getChannelData(0);
  }

  class Grabadora {
    constructor() {
      this.ctx = null;
      this.stream = null;
      this.analyser = null;
      this.fuente = null;
      this.procesador = null;
      this.trozos = [];
      this.grabando = false;
      this.inicio = 0;
      this.reloj = null;
    }

    async iniciar() {
      if (this.grabando) return;
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        throw new Error("Este navegador no permite grabar. Abre la app con Chrome.");
      }
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      this.ctx = new (window.AudioContext || window.webkitAudioContext)();
      await this.ctx.resume();
      this.fuente = this.ctx.createMediaStreamSource(this.stream);
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 2048;
      this.fuente.connect(this.analyser);
      this.procesador = this.ctx.createScriptProcessor(4096, 1, 1);
      this.trozos = [];
      this.procesador.onaudioprocess = (ev) => {
        if (!this.grabando) return;
        this.trozos.push(new Float32Array(ev.inputBuffer.getChannelData(0)));
      };
      const silencio = this.ctx.createGain();
      silencio.gain.value = 0;
      this.fuente.connect(this.procesador);
      this.procesador.connect(silencio);
      silencio.connect(this.ctx.destination);
      this.grabando = true;
      this.inicio = performance.now();
    }

    async detener() {
      if (!this.grabando) return null;
      this.grabando = false;
      clearInterval(this.reloj);
      this.reloj = null;
      const sr = this.ctx.sampleRate;
      const total = this.trozos.reduce((n, t) => n + t.length, 0);
      const juntas = new Float32Array(total);
      let pos = 0;
      for (const t of this.trozos) { juntas.set(t, pos); pos += t.length; }
      try { this.stream.getTracks().forEach((t) => t.stop()); } catch { /* ya parado */ }
      try { this.procesador.disconnect(); this.fuente.disconnect(); this.analyser.disconnect(); } catch { /* ya desconectado */ }
      try { await this.ctx.close(); } catch { /* ya cerrado */ }
      this.ctx = null;
      this.analyser = null;
      this.fuente = null;
      this.procesador = null;
      if (!total) return null;
      const buffer = new AudioBuffer({ length: total, sampleRate: sr, numberOfChannels: 1 });
      buffer.copyToChannel(juntas, 0);
      const datos = await remuestrear(buffer, 44100);
      if (!datos) return null;
      const blob = await codificarWav(datos, 44100);
      const duracion = datos.length / 44100;
      return { blob, duracion, url: URL.createObjectURL(blob) };
    }
  }

  function ajustarCanvas(canvas) {
    const dpr = window.devicePixelRatio || 1;
    const ancho = canvas.clientWidth || 600;
    const alto = canvas.clientHeight || 90;
    if (canvas.width !== Math.round(ancho * dpr) || canvas.height !== Math.round(alto * dpr)) {
      canvas.width = Math.round(ancho * dpr);
      canvas.height = Math.round(alto * dpr);
    }
    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx, ancho, alto };
  }

  function dibujarOndaViva() {
    const canvas = $("#onda-grabacion");
    if (!canvas || !canvas.offsetWidth) return;
    const { ctx, ancho, alto } = ajustarCanvas(canvas);
    ctx.clearRect(0, 0, ancho, alto);
    const medio = alto / 2;
    const activo = grabadora && grabadora.grabando && grabadora.analyser;
    ctx.strokeStyle = activo ? "#c2452d" : "rgba(30,26,21,.22)";
    ctx.lineWidth = activo ? 1.6 : 1;
    ctx.beginPath();
    if (activo) {
      const datos = new Uint8Array(grabadora.analyser.fftSize);
      grabadora.analyser.getByteTimeDomainData(datos);
      for (let i = 0; i < datos.length; i += 2) {
        const x = (i / datos.length) * ancho;
        const y = medio + ((datos[i] - 128) / 128) * alto * 0.42;
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
    } else {
      const t = performance.now() / 1000;
      for (let x = 0; x <= ancho; x += 4) {
        const y = medio + Math.sin(x / 46 + t * 1.1) * 2.2;
        if (x === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
    }
    ctx.stroke();
  }

  function animar() {
    dibujarOndaViva();
    requestAnimationFrame(animar);
  }

  /* onda decorativa de la pantalla de carga */
  let ondaCarga = null;
  function dibujarCarga() {
    ondaCarga = requestAnimationFrame(dibujarCarga);
    const canvas = $("#onda-carga");
    if (!canvas || !canvas.offsetWidth) return;
    const { ctx, ancho, alto } = ajustarCanvas(canvas);
    ctx.clearRect(0, 0, ancho, alto);
    const t = performance.now() / 1000;
    ctx.strokeStyle = "rgba(30,26,21,.28)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = 0; x <= ancho; x += 3) {
      const envolvente = Math.sin((x / ancho) * Math.PI);
      const y = alto / 2 + Math.sin(x / 34 + t * 1.6) * alto * 0.16 * envolvente +
        Math.sin(x / 11 - t * 2.1) * alto * 0.05 * envolvente;
      if (x === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }

  /* ------------------------------------------------------------------ */
  /* flujo de primera vez                                                */
  /* ------------------------------------------------------------------ */

  function resetGrabacion() {
    if (toma && toma.url) URL.revokeObjectURL(toma.url);
    toma = null;
    $("#toma").hidden = true;
    $("#grabadora").hidden = false;
    $("#error-grabacion").hidden = true;
    $("#btn-grabar").classList.remove("grabando");
    $("#btn-grabar").disabled = false;
    $("#btn-usar").disabled = false;
    $("#btn-usar").innerHTML = 'Usar esta toma <svg class="icono"><use href="#i-flecha"/></svg>';
    $("#tiempo").textContent = "00:00";
    $("#pista-grabacion").textContent = "Pulsa el micrófono y habla con naturalidad.";
  }

  function irGrabar(regrabar = false) {
    modoRegrabar = regrabar;
    resetGrabacion();
    $("#texto-guion").textContent = GUION;
    $("#paso-etiqueta").textContent = regrabar ? "Vuelve a grabar tu voz" : "Paso 1 · Graba tu voz";
    $("#btn-volver").hidden = false;
    mostrar("grabar");
  }

  function iniciarRelojGrabacion() {
    clearInterval(grabadora.reloj);
    grabadora.reloj = setInterval(() => {
      if (!grabadora || !grabadora.grabando) return;
      const s = (performance.now() - grabadora.inicio) / 1000;
      $("#tiempo").textContent = segundos(s);
      if (s >= DURACION_MAX) { detenerGrabacion(); }
    }, 120);
  }

  async function empezarGrabacion() {
    grabacionCancelada = false;
    $("#error-grabacion").hidden = true;
    $("#btn-grabar").disabled = true;
    $("#pista-grabacion").textContent = "Pidiendo permiso al micrófono…";
    try {
      grabadora = grabadora || new Grabadora();
      await grabadora.iniciar();
      if (grabacionCancelada || estado.pantalla !== "grabar") {
        const sobrante = await grabadora.detener();
        if (sobrante) URL.revokeObjectURL(sobrante.url);
        $("#btn-grabar").disabled = false;
        $("#btn-grabar").classList.remove("grabando");
        return;
      }
    } catch (e) {
      $("#btn-grabar").disabled = false;
      $("#pista-grabacion").textContent = "Pulsa el micrófono y habla con naturalidad.";
      const mensaje = e && e.name === "NotAllowedError"
        ? "No tengo permiso para usar el micrófono. Actívalo en el candado de la barra de direcciones."
        : e && e.name === "NotFoundError"
          ? "No encuentro un micrófono conectado."
          : "No se pudo abrir el micrófono. Prueba otra vez.";
      $("#error-grabacion").textContent = mensaje;
      $("#error-grabacion").hidden = false;
      return;
    }
    $("#btn-grabar").disabled = false;
    $("#btn-grabar").classList.add("grabando");
    $("#btn-grabar").setAttribute("aria-label", "Detener la grabación");
    $("#pista-grabacion").textContent = "Grabando. Lee el texto y pulsa el cuadrado al terminar.";
    iniciarRelojGrabacion();
  }

  async function detenerGrabacion() {
    if (!grabadora || !grabadora.grabando) return;
    $("#btn-grabar").disabled = true;
    $("#btn-grabar").classList.remove("grabando");
    $("#btn-grabar").setAttribute("aria-label", "Empezar a grabar");
    $("#pista-grabacion").textContent = "Preparando tu toma…";
    const resultado = await grabadora.detener();
    $("#btn-grabar").disabled = false;
    if (!resultado || resultado.duracion < DURACION_MIN) {
      if (resultado) URL.revokeObjectURL(resultado.url);
      resetGrabacion();
      $("#error-grabacion").textContent = "La toma es demasiado corta. Lee el texto completo, sin prisa.";
      $("#error-grabacion").hidden = false;
      return;
    }
    toma = resultado;
    $("#grabadora").hidden = true;
    $("#toma").hidden = false;
    $("#toma-tiempo").textContent = `${resultado.duracion.toFixed(1)} s de voz`;
    repToma.cargar(resultado.url);
    $("#pista-grabacion").textContent = "";
  }

  async function cancelarGrabacion() {
    grabacionCancelada = true;
    if (!grabadora || !grabadora.grabando) return;
    const resultado = await grabadora.detener();
    if (resultado) URL.revokeObjectURL(resultado.url);
    $("#btn-grabar").classList.remove("grabando");
    $("#btn-grabar").setAttribute("aria-label", "Empezar a grabar");
    $("#btn-grabar").disabled = false;
  }

  async function usarToma() {
    if (!toma || guardando || creandoPrueba) return;
    guardando = true;
    $("#btn-usar").disabled = true;
    $("#btn-usar").textContent = "Guardando…";
    $("#btn-repetir").disabled = true;
    $("#btn-volver").disabled = true;
    try {
      const r = await fetch(`/referencia?voz=mi_voz&texto=${encodeURIComponent(GUION)}`, {
        method: "POST", headers: { "Content-Type": "audio/wav" }, body: toma.blob,
      });
      const cuerpo = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(cuerpo.detail || "No se pudo guardar tu voz.");
      referenciaGuardada = true;
      estado.tieneVoz = true;
      await crearPrueba();
    } catch (e) {
      $("#error-grabacion").textContent = e.message;
      $("#error-grabacion").hidden = false;
      $("#btn-usar").innerHTML = 'Usar esta toma <svg class="icono"><use href="#i-flecha"/></svg>';
      mostrar("grabar");
    } finally {
      guardando = false;
      $("#btn-usar").disabled = false;
      $("#btn-repetir").disabled = false;
      $("#btn-volver").disabled = false;
    }
  }

  function fase(n) {
    $$("#fases li").forEach((li, i) => {
      li.classList.toggle("activa", i === n);
      li.classList.toggle("hecha", i < n);
    });
  }

  async function esperarListo(limiteMs = 180000) {
    const inicio = Date.now();
    while (Date.now() - inicio < limiteMs) {
      const e = await api("/estado").catch(() => null);
      if (e) {
        aplicarEstado(e);
        if (e.error) throw new Error(e.error);
        if (e.listo) return;
      }
      await dormir(2000);
    }
    throw new Error("El estudio tardó demasiado en prepararse. Cierra y vuelve a abrir la app.");
  }

  async function crearPrueba() {
    if (creandoPrueba) return;
    creandoPrueba = true;
    $("#btn-reintentar-prueba").disabled = true;
    mostrar("creando");
    $("#error-creando").hidden = true;
    $("#progreso-barra").style.width = "";
    fase(0);
    const inicio = Date.now();
    clearInterval(relojGeneracion);
    relojGeneracion = setInterval(() => {
      const s = Math.floor((Date.now() - inicio) / 1000);
      $("#progreso-reloj").textContent = `${s} s`;
      if (s > 3) fase(1);
      if (s > 9) fase(2);
    }, 400);

    try {
      if (!referenciaGuardada) throw new Error("No hay una toma guardada.");
      if (!estado.listo) {
        $("#progreso-texto").textContent = "Terminando de preparar el estudio";
        await esperarListo();
      }
      $("#progreso-texto").textContent = "Generando la primera prueba";
      fase(2);
      let r;
      try {
        r = await api("/prueba", { method: "POST" });
      } catch (e) {
        if (/preparando/i.test(e.message)) {
          await esperarListo();
          r = await api("/prueba", { method: "POST" });
        } else throw e;
      }
      clearInterval(relojGeneracion);
      fase(3);
      estado.tieneVoz = true;
      $("#texto-prueba").textContent = r.texto || "";
      $("#meta-prueba").textContent = `${r.segundos_audio} s de audio · ${r.segundos_generacion} s de cómputo · primera prueba`;
      repPrueba.cargar(r.url + "?t=" + Date.now());
      mostrar("prueba");
    } catch (e) {
      clearInterval(relojGeneracion);
      $("#error-creando-texto").textContent = e.message;
      $("#error-creando").hidden = false;
      $("#progreso-texto").textContent = "No se pudo terminar";
      fase(-1);
    } finally {
      creandoPrueba = false;
      $("#btn-reintentar-prueba").disabled = false;
    }
  }

  /* ------------------------------------------------------------------ */
  /* estudio                                                             */
  /* ------------------------------------------------------------------ */

  async function cargarHistorial() {
    const lista = $("#historial");
    let datos;
    try { datos = await api("/historial"); } catch { return; }
    lista.innerHTML = "";
    if (!datos || !datos.length) {
      const li = document.createElement("li");
      li.className = "vacio";
      li.textContent = "Aquí aparecerán tus tomas.";
      lista.appendChild(li);
      return;
    }
    datos.forEach((h) => {
      const li = document.createElement("li");
      const texto = document.createElement("div");
      texto.className = "historial__texto";
      const p = document.createElement("p");
      p.textContent = h.texto || "(sin texto)";
      const span = document.createElement("span");
      span.textContent = `${fechaCorta(h.fecha)} · ${h.segundos_audio ? h.segundos_audio.toFixed(1) + " s" : ""}`;
      texto.append(p, span);
      const boton = document.createElement("button");
      boton.type = "button";
      boton.className = "historial__play";
      boton.setAttribute("aria-label", "Escuchar esta toma");
      boton.innerHTML = '<svg class="icono"><use href="#i-play"/></svg>';
      boton.addEventListener("click", () => {
        mostrarResultado(h);
        $(".resultado").scrollIntoView({ behavior: "smooth", block: "nearest" });
      });
      li.append(texto, boton);
      lista.appendChild(li);
    });
  }

  function fechaCorta(fecha) {
    if (!fecha) return "";
    const d = new Date(fecha.replace(" ", "T"));
    if (Number.isNaN(d.getTime())) return fecha;
    const meses = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
    return `${d.getDate()} ${meses[d.getMonth()]} · ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  }

  function mostrarResultado(r) {
    $("#resultado").hidden = false;
    $("#resultado-meta").textContent = `${r.segundos_audio ? r.segundos_audio.toFixed(1) : "?"} s de audio` +
      (r.segundos_generacion ? ` · ${r.segundos_generacion} s de cómputo` : "");
    repResultado.cargar(r.url, { nombre: r.archivo || "voz.wav" });
    const descargar = $("#descargar");
    descargar.href = r.url;
    descargar.download = r.archivo || "voz.wav";
    const leido = $("#leido");
    if (r.leido && r.texto && r.leido.trim() !== r.texto.trim()) {
      leido.textContent = `Leído: «${r.leido}»`;
      leido.hidden = false;
    } else {
      leido.hidden = true;
      leido.textContent = "";
    }
  }

  async function hablar() {
    const caja = $("#texto");
    const boton = $("#btn-hablar");
    if (boton.disabled) return; // evita dos /tts desde Ctrl+Enter
    const texto = caja.value.trim();
    if (!texto) { aviso("Escribe algo primero."); caja.focus(); return; }
    if (!estado.listo) { aviso("El estudio se está preparando. Prueba en unos segundos."); return; }
    const etiqueta = $(".boton--hablar__texto");
    boton.disabled = true;
    boton.classList.add("generando");
    const t0 = Date.now();
    clearInterval(relojGeneracion);
    relojGeneracion = setInterval(() => {
      etiqueta.textContent = `Hablando… ${Math.floor((Date.now() - t0) / 1000)} s`;
    }, 500);
    try {
      const r = await api("/tts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          texto,
          voz: estado.datos?.voz || "mi_voz",
          estilo: estado.cfg.estilo,
          tono: estado.cfg.tono,
          lang: estado.cfg.lang,
        }),
      });
      mostrarResultado(r);
      cargarHistorial();
    } catch (e) {
      aviso(e.message, 6000);
    } finally {
      clearInterval(relojGeneracion);
      etiqueta.textContent = "Hablar";
      boton.classList.remove("generando");
      boton.disabled = !estado.listo;
    }
  }

  function irEstudio() {
    mostrar("estudio");
    actualizarEstudio();
    cargarHistorial();
    if (estado.datos?.voz) $("#nombre-voz").textContent = estado.datos.voz;
  }

  /* ------------------------------------------------------------------ */
  /* avanzado                                                            */
  /* ------------------------------------------------------------------ */

  function abrirAvanzado() {
    const capa = $("#capa-avanzado");
    capa.hidden = false;
    document.body.style.overflow = "hidden";
    $("#vista").setAttribute("inert", "");
    $(".barra").setAttribute("inert", "");
    $("#cerrar-avanzado").focus();
  }

  function cerrarAvanzado() {
    $("#capa-avanzado").hidden = true;
    document.body.style.overflow = "";
    $("#vista").removeAttribute("inert");
    $(".barra").removeAttribute("inert");
    $("#btn-avanzado").focus();
  }

  $("#capa-avanzado").addEventListener("keydown", (ev) => {
    if (ev.key !== "Tab") return;
    const foco = $$("#capa-avanzado button, #capa-avanzado select, #capa-avanzado [href]")
      .filter((el) => !el.disabled && el.offsetParent !== null);
    if (!foco.length) return;
    const primero = foco[0];
    const ultimo = foco[foco.length - 1];
    if (ev.shiftKey && document.activeElement === primero) {
      ev.preventDefault();
      ultimo.focus();
    } else if (!ev.shiftKey && document.activeElement === ultimo) {
      ev.preventDefault();
      primero.focus();
    }
  });

  /* ------------------------------------------------------------------ */
  /* eventos                                                             */
  /* ------------------------------------------------------------------ */

  $("#btn-empezar").addEventListener("click", () => irGrabar(false));
  $("#btn-grabar").addEventListener("click", () => {
    if (grabadora && grabadora.grabando) detenerGrabacion();
    else empezarGrabacion();
  });
  $("#btn-repetir").addEventListener("click", () => {
    if (guardando) return;
    resetGrabacion();
    $("#btn-grabar").focus();
  });
  $("#btn-usar").addEventListener("click", usarToma);
  $("#btn-volver").addEventListener("click", async () => {
    if (guardando) return;
    await cancelarGrabacion();
    resetGrabacion();
    if (modoRegrabar && estado.tieneVoz) irEstudio();
    else mostrar("bienvenida");
  });
  $("#btn-suena-bien").addEventListener("click", () => {
    irEstudio();
    aviso("Ya puedes escribir lo que quieras decir.");
    setTimeout(() => $("#texto").focus(), 350);
  });
  $("#btn-otra-vez").addEventListener("click", () => irGrabar(true));
  $("#btn-reintentar-prueba").addEventListener("click", () => {
    if (!referenciaGuardada) { irGrabar(true); return; }
    crearPrueba();
  });
  $("#btn-reintentar").addEventListener("click", async () => {
    const boton = $("#btn-reintentar");
    boton.disabled = true;
    try { await api("/reiniciar", { method: "POST" }); } catch { /* si no hay servidor, arrancar lo dirá */ }
    boton.disabled = false;
    arrancar();
  });
  $("#marca").addEventListener("click", async () => {
    if (guardando) return;
    await cancelarGrabacion();
    resetGrabacion();
    if (estado.tieneVoz) irEstudio(); else mostrar("bienvenida");
  });

  const cajaTexto = $("#texto");
  cajaTexto.addEventListener("input", () => {
    $("#contador").textContent = `${cajaTexto.value.length} / 8000`;
  });
  cajaTexto.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter" && (ev.ctrlKey || ev.metaKey)) {
      ev.preventDefault();
      hablar();
    }
  });
  $("#btn-hablar").addEventListener("click", hablar);

  $("#btn-avanzado").addEventListener("click", abrirAvanzado);
  $("#cerrar-avanzado").addEventListener("click", cerrarAvanzado);
  $("#capa-avanzado").addEventListener("click", (ev) => {
    if (ev.target === $("#capa-avanzado")) cerrarAvanzado();
  });
  document.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape" && !$("#capa-avanzado").hidden) cerrarAvanzado();
  });

  $("#tonos").addEventListener("click", (ev) => {
    const boton = ev.target.closest(".tono");
    if (!boton) return;
    $$("#tonos .tono").forEach((b) => {
      b.classList.toggle("activo", b === boton);
      b.setAttribute("aria-pressed", String(b === boton));
    });
    estado.cfg.tono = boton.dataset.tono || "";
  });
  $("#lang").addEventListener("change", (ev) => { estado.cfg.lang = ev.target.value; });
  $("#estilo").addEventListener("change", (ev) => { estado.cfg.estilo = ev.target.value; });

  $$("#tonos .tono").forEach((b) => b.setAttribute("aria-pressed", String(b.classList.contains("activo"))));

  $("#btn-muestra").addEventListener("click", () => {
    const audio = new Audio(`/voz/${encodeURIComponent(estado.datos?.voz || "mi_voz")}?t=${Date.now()}`);
    audio.play().catch(() => aviso("No se pudo reproducir la referencia."));
  });
  $("#btn-regrabar").addEventListener("click", () => irGrabar(true));
  $("#btn-regrabar-2").addEventListener("click", () => { cerrarAvanzado(); irGrabar(true); });

  $("#descargar").addEventListener("click", (ev) => {
    if (!ev.currentTarget.getAttribute("href") || ev.currentTarget.getAttribute("href") === "#") {
      ev.preventDefault();
    }
  });

  window.addEventListener("beforeunload", (ev) => {
    if (grabadora && grabadora.grabando) {
      ev.preventDefault();
      ev.returnValue = "";
    }
  });

  /* ------------------------------------------------------------------ */
  /* arranque                                                            */
  /* ------------------------------------------------------------------ */

  function detenerSondeo() {
    if (estado.sondeo) { clearInterval(estado.sondeo); estado.sondeo = null; }
  }

  function vigilarCarga() {
    if (estado.sondeo) return;
    estado.sondeo = setInterval(async () => {
      try {
        const e = await api("/estado");
        aplicarEstado(e);
        if (e.listo) detenerSondeo();
        if (e.error) { detenerSondeo(); falloCarga(e.error); }
      } catch { /* el servidor puede tardar en responder al arrancar */ }
    }, 2500);
  }

  function falloCarga(mensaje) {
    mostrar("cargando");
    $("#carga-texto").textContent = "No se pudo encender el estudio";
    $("#carga-nota").textContent = mensaje;
    $("#btn-reintentar").hidden = false;
    $("#punto").className = "punto error";
    $("#estado-texto").textContent = "Sin conexión";
    $("#btn-avanzado").hidden = true;
  }

  async function arrancar() {
    detenerSondeo();
    mostrar("cargando");
    $("#btn-reintentar").hidden = true;
    $("#carga-texto").textContent = "Encendiendo el estudio";
    $("#carga-nota").textContent = "La primera vez tarda un poco: el modelo se carga en tu gráfica. No cierres esta ventana.";
    try {
      const e = await api("/estado");
      aplicarEstado(e);
      if (e.error) { falloCarga(`El motor no arrancó: ${e.error}`); return; }
      if (e.tiene_voz) irEstudio();
      else mostrar("bienvenida");
      if (!e.listo) vigilarCarga();
    } catch {
      falloCarga("No encuentro el estudio. Comprueba que la ventana de COPYVOICE siga abierta y vuelve a intentarlo.");
    }
  }

  // Reproductores
  repToma = new Reproductor($('[data-reproductor="toma"]'));
  repPrueba = new Reproductor($('[data-reproductor="prueba"]'));
  repResultado = new Reproductor($('[data-reproductor="resultado"]'));

  requestAnimationFrame(animar);
  dibujarCarga();
  arrancar();
})();
