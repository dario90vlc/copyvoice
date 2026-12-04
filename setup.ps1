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
        & py -3.12 -m venv $venv
    } else {
        $base = Get-Command python -ErrorAction SilentlyContinue
        if (-not $base) {
            throw "No encuentro Python 3.12. Instalalo desde https://www.python.org/downloads/"
        }
        & python -m venv $venv
    }
}

& $python -m pip install --upgrade pip
& $python -m pip install torch==2.6.0 torchaudio==2.6.0 --index-url https://download.pytorch.org/whl/cu124
& $python -m pip install -r (Join-Path $PSScriptRoot "requirements.txt")

if (-not $SinModelo) {
    $destino = Join-Path $PSScriptRoot "qwen\Qwen3-TTS-12Hz-1.7B-Base"
    if (-not (Test-Path (Join-Path $destino "config.json"))) {
        Write-Host ""
        Write-Host "Descargando Qwen3-TTS 1.7B (~4,3 GB). Solo la primera vez..." -ForegroundColor Yellow
        & $python -c "from huggingface_hub import snapshot_download; snapshot_download('Qwen/Qwen3-TTS-12Hz-1.7B-Base', local_dir=r'$destino')"
    }
}

Write-Host ""
Write-Host "Listo. Abre CopyVoice.cmd" -ForegroundColor Green
Write-Host "Si Windows no tiene Chrome, se abrira el navegador por defecto."
