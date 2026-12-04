$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

$csc = Join-Path $env:WINDIR "Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if (-not (Test-Path $csc)) { throw "No encuentro csc.exe (.NET Framework 4)." }

$salida = Split-Path $PSScriptRoot -Parent

& $csc /nologo /target:winexe /out:"$salida\CopyVoice.exe" /win32icon:copyvoice.ico CopyVoice.cs /r:System.Windows.Forms.dll /r:System.Drawing.dll
if ($LASTEXITCODE -ne 0) { throw "Fallo al compilar CopyVoice.exe (codigo $LASTEXITCODE)." }

& $csc /nologo /target:winexe /out:"$salida\Instalar CopyVoice.exe" /win32icon:copyvoice.ico Instalar.cs /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:Microsoft.CSharp.dll
if ($LASTEXITCODE -ne 0) { throw "Fallo al compilar Instalar CopyVoice.exe (codigo $LASTEXITCODE)." }

& $csc /nologo /target:winexe /out:"$salida\Desinstalar.exe" /win32icon:copyvoice.ico Desinstalar.cs /r:System.Windows.Forms.dll /r:System.Management.dll
if ($LASTEXITCODE -ne 0) { throw "Fallo al compilar Desinstalar.exe (codigo $LASTEXITCODE)." }

Write-Host "Compilados en $salida" -ForegroundColor Green
