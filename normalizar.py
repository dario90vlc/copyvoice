"""Normalización de texto en español antes de sintetizar.

Ming mojaba palabras; Qwen acierta casi todo pero se come decimales y lee los
números tal cual. Convertir cifras a palabras elimina la ambigüedad: el modelo
solo tiene que leer letras.

  python -c "import normalizar; normalizar.probar()"
"""
import re

UNIDADES = ["cero", "uno", "dos", "tres", "cuatro", "cinco", "seis", "siete", "ocho", "nueve",
            "diez", "once", "doce", "trece", "catorce", "quince", "dieciséis", "diecisiete",
            "dieciocho", "diecinueve", "veinte", "veintiuno", "veintidós", "veintitrés",
            "veinticuatro", "veinticinco", "veintiséis", "veintisiete", "veintiocho", "veintinueve"]
DECENAS = {30: "treinta", 40: "cuarenta", 50: "cincuenta", 60: "sesenta", 70: "setenta",
           80: "ochenta", 90: "noventa"}
CENTENAS = {100: "ciento", 200: "doscientos", 300: "trescientos", 400: "cuatrocientos",
            500: "quinientos", 600: "seiscientos", 700: "setecientos", 800: "ochocientos",
            900: "novecientos"}
ORDINALES = {1: "primero", 2: "segundo", 3: "tercero", 4: "cuarto", 5: "quinto", 6: "sexto",
             7: "séptimo", 8: "octavo", 9: "noveno", 10: "décimo", 11: "undécimo",
             12: "duodécimo", 13: "decimotercero", 14: "decimocuarto", 15: "decimoquinto"}
MESES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto",
         "septiembre", "octubre", "noviembre", "diciembre"]
ABREVIATURAS = {"dr.": "doctor", "dra.": "doctora", "sr.": "señor", "sra.": "señora",
                "srta.": "señorita", "ud.": "usted", "vd.": "usted", "uds.": "ustedes",
                "etc.": "etcétera", "av.": "avenida", "núm.": "número", "nº": "número",
                "pág.": "página", "tel.": "teléfono", "dpto.": "departamento",
                "ee. uu.": "Estados Unidos", "s.": "siglo"}


def _tres(n):
    """0..999 en palabras."""
    if n < 30:
        return UNIDADES[n]
    if n < 100:
        d, u = divmod(n, 10)
        return DECENAS[d * 10] + (f" y {UNIDADES[u]}" if u else "")
    if n == 100:
        return "cien"
    c, resto = divmod(n, 100)
    return CENTENAS[c * 100] + (f" {_tres(resto)}" if resto else "")


def numero(n):
    """Entero en palabras (hasta millones)."""
    if n < 1000:
        return _tres(n)
    if n < 1_000_000:
        miles, resto = divmod(n, 1000)
        prefijo = "mil" if miles == 1 else f"{_tres(miles)} mil"
        return prefijo + (f" {_tres(resto)}" if resto else "")
    millones, resto = divmod(n, 1_000_000)
    prefijo = "un millón" if millones == 1 else f"{numero(millones)} millones"
    return prefijo + (f" {numero(resto)}" if resto else "")


def _decimal(entero, decimales):
    # "1,05" se lee cero cinco; "1,50" se lee cincuenta (no "cinco cero")
    if decimales.startswith("0"):
        cola = " ".join(UNIDADES[int(d)] for d in decimales)
    else:
        cola = numero(int(decimales))
    return f"{numero(int(entero))} coma {cola}"


def _dinero(entero, decimales):
    """1.250,50 -> mil doscientos cincuenta euros con cincuenta."""
    base = numero(int(entero))
    if not decimales:
        return base
    cola = " ".join(UNIDADES[int(d)] for d in decimales) if decimales.startswith("0") else numero(int(decimales))
    return f"{base} con {cola}"


def _cifra(texto):
    """'1.250,50' -> palabras; '9:30' no entra aquí."""
    if "," in texto:
        entero, dec = texto.split(",", 1)
        return _decimal(entero.replace(".", ""), dec)
    return numero(int(texto.replace(".", "")))


def _moneda(texto, unidad):
    entero, _, dec = texto.replace(".", "").partition(",")
    base = f"{numero(int(entero))} {unidad}"
    if not dec:
        return base
    cola = " ".join(UNIDADES[int(d)] for d in dec) if dec.startswith("0") else numero(int(dec))
    return f"{base} con {cola}"


def normalizar(texto):
    t = texto

    # fechas: 17/11/2026 -> diecisiete de noviembre de dos mil veintiséis
    def fecha(m):
        dia, mes, anio = int(m.group(1)), int(m.group(2)), int(m.group(3))
        if not (1 <= dia <= 31 and 1 <= mes <= 12):
            return m.group(0)
        return f"{numero(dia)} de {MESES[mes - 1]} de {numero(anio)}"
    t = re.sub(r"\b(\d{1,2})/(\d{1,2})/(\d{4})\b", fecha, t)

    # horas: 9:30 -> nueve y media / nueve treinta
    def hora(m):
        h, mm = int(m.group(1)), int(m.group(2))
        base = numero(h)
        if mm == 0:
            return f"{base} en punto"
        if mm == 30:
            return f"{base} y media"
        if mm == 15:
            return f"{base} y cuarto"
        return f"{base} y {numero(mm)}" if mm < 10 else f"{base} {numero(mm)}"
    t = re.sub(r"\b(\d{1,2}):(\d{2})\b", hora, t)

    # negativos: -3 -> menos tres
    t = re.sub(r"(?<![\w.,\-−])[-−]\s*(\d[\d.,]*)", lambda m: f"menos {_cifra(m.group(1))}", t)

    # porcentajes y moneda antes que los números sueltos
    t = re.sub(r"(\d[\d.,]*)\s*%", lambda m: f"{_cifra(m.group(1))} por ciento", t)
    t = re.sub(r"(\d[\d.,]*)\s*(?:€|eur\b|euros\b)", lambda m: _moneda(m.group(1), "euros"), t)
    t = re.sub(r"(\d[\d.,]*)\s*\$", lambda m: _moneda(m.group(1), "dólares"), t)

    # ordinales: 4º -> cuarto
    t = re.sub(r"\b(\d{1,2})\s*[º°ª]", lambda m: ORDINALES.get(int(m.group(1)), numero(int(m.group(1)))), t)

    # unidades abreviadas antes de convertir números: 1,05 kg -> ... kilos
    for abrev, largo in [("kg", "kilos"), ("km/h", "kilómetros por hora"), ("km", "kilómetros"),
                         ("cm", "centímetros"), ("mm", "milímetros"), ("m²", "metros cuadrados"),
                         ("m2", "metros cuadrados"), ("°c", "grados"), ("ml", "mililitros"),
                         ("l", "litros"), ("g", "gramos"), ("min", "minutos"), ("h", "horas")]:
        t = re.sub(rf"(\d)\s*{re.escape(abrev)}\b", rf"\1 {largo}", t, flags=re.IGNORECASE)

    # números con separador de miles o decimales, luego enteros
    t = re.sub(r"\b\d{1,3}(?:\.\d{3})+(?:,\d+)?\b", lambda m: _cifra(m.group(0)), t)
    t = re.sub(r"\b\d+,\d+\b", lambda m: _cifra(m.group(0)), t)
    # decimales con punto, sin confundirlos con miles ni con direcciones IP
    t = re.sub(r"(?<![\d.,])(\d+)\.(\d{1,2})(?![\d.])",
               lambda m: _decimal(m.group(1), m.group(2)), t)
    t = re.sub(r"\b\d+\b", lambda m: numero(int(m.group(0))), t)

    # abreviaturas
    for abrev, largo in sorted(ABREVIATURAS.items(), key=lambda x: -len(x[0])):
        t = re.sub(rf"(?<!\w){re.escape(abrev)}", largo, t, flags=re.IGNORECASE)

    # Limpieza de espacios sin perder los saltos de línea: el troceado por
    # párrafos de motor.py depende de ellos para poner las pausas de 450 ms.
    lineas = [re.sub(r"[ \t]+", " ", linea).strip() for linea in t.split("\n")]
    return "\n".join(lineas).strip()


def probar():
    casos = {
        "El 17 de noviembre de 2026.": "El diecisiete de noviembre de dos mil veintiséis.",
        "Cuesta 1.250,50 euros.": "Cuesta mil doscientos cincuenta euros con cincuenta.",
        "Un 3,5 % de descuento.": "Un tres coma cinco por ciento de descuento.",
        "A las 9:30 de la mañana.": "A las nueve y media de la mañana.",
        "Vive en el 4º piso.": "Vive en el cuarto piso.",
        "Lo dijo el Dr. Pérez.": "Lo dijo el doctor Pérez.",
        "Son 21 personas y 3 perros.": "Son veintiuno personas y tres perros.",
        "Nací el 17/11/2026.": "Nací el diecisiete de noviembre de dos mil veintiséis.",
        "Hace -3 grados.": "Hace menos tres grados.",
        "Mide 1.5 km.": "Mide uno coma cinco kilómetros.",
        "Uno.\n\nDos.": "Uno.\n\nDos.",
    }
    for entrada, esperado in casos.items():
        obtenido = normalizar(entrada)
        assert obtenido == esperado, f"\n  entrada:  {entrada}\n  esperado: {esperado}\n  obtenido: {obtenido}"
    print(f"normalizador ok: {len(casos)} casos")


if __name__ == "__main__":
    probar()
