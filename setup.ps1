param(
    [switch]$SinModelo
)

$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

Write-Host ""
Write-Host "  CopyVoice - preparando el entorno" -ForegroundColor Yellow
Write-Host ""

$venv = Join-Path $PSScriptRoot "qwen\.venv"
$python = Join-Path $venv "Scripts\python.exe"

if (-not (Test-Path $python)) {
    $launcher = Get-Command py -ErrorAction SilentlyContinue
    if ($launcher) {
        # El lanzador puede existir sin tener 3.12 instalado.
        & py -3.12 -c "import sys" 2>$null
        if ($LASTEXITCODE -ne 0) { $launcher = $null }
    }
    if ($launcher) {
        & py -3.12 -m venv $venv
    } else {
        $base = Get-Command python -ErrorAction SilentlyContinue
        if (-not $base) {
            throw "No encuentro Python 3.12. Instalalo desde https://www.python.org/downloads/"
        }
        & python -m venv $venv
    }
    if ($LASTEXITCODE -ne 0) {
        throw "No se pudo crear el entorno en qwen\.venv (codigo $LASTEXITCODE). Comprueba que Python 3.12 este instalado."
    }
}

& $python -m pip install --upgrade pip
if ($LASTEXITCODE -ne 0) { throw "Fallo al actualizar pip (codigo $LASTEXITCODE)." }

& $python -m pip install torch==2.6.0 torchaudio==2.6.0 --index-url https://download.pytorch.org/whl/cu124
if ($LASTEXITCODE -ne 0) { throw "Fallo al instalar PyTorch con CUDA (codigo $LASTEXITCODE)." }

& $python -m pip install -r (Join-Path $PSScriptRoot "requirements.txt")
if ($LASTEXITCODE -ne 0) { throw "Fallo al instalar requirements.txt (codigo $LASTEXITCODE)." }

if (-not $SinModelo) {
    $destino = Join-Path $PSScriptRoot "qwen\Qwen3-TTS-12Hz-1.7B-Base"
    Write-Host ""
    Write-Host "Descargando Qwen3-TTS 1.7B (~4,3 GB). Se reanuda si ya estaba..." -ForegroundColor Yellow
    # Sin guard por config.json: una descarga cortada deja ese archivo escrito y
    # omitirla dejaria el modelo incompleto. snapshot_download reanuda y verifica.
    & $python -c "from huggingface_hub import snapshot_download; snapshot_download('Qwen/Qwen3-TTS-12Hz-1.7B-Base', local_dir=r'$destino')"
    if ($LASTEXITCODE -ne 0) { throw "Fallo al descargar el modelo (codigo $LASTEXITCODE)." }
}

Write-Host ""
Write-Host "Listo. Abre CopyVoice.cmd" -ForegroundColor Green
Write-Host "Si Windows no tiene Chrome, se abrira el navegador por defecto."
