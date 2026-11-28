<#
.SYNOPSIS
    Empacota o WebTV Desktop em um unico .exe portable (sem instalador).

.DESCRIPTION
    Gera `dist\WebTV.exe`: um executavel unico que carrega dentro de si o
    runtime Java (gerado com `jlink`), o jar do app e as dependencias.

    Na primeira execucao o launcher extrai o payload para
    `%LOCALAPPDATA%\WebTV\app-<id>` e sobe o app; nas seguintes, abre direto.

    O .exe nao precisa de Java, .NET Core nem WebView2 Runtime instalado
    (o WebView2 Runtime vem no Windows 11; se faltar, o app avisa).

.PARAMETER Version
    Versao exibida nos logs. Padrao: a versao do `build.gradle.kts`.

.PARAMETER SkipGradle
    Nao roda o Gradle (usa o que ja esta em `build/portable/app`).

.EXAMPLE
    .\tools\package-portable-exe.ps1
#>
param(
    [string]$Version = "",
    [switch]$SkipGradle,
    [string]$Csc = ""
)

$ErrorActionPreference = "Stop"
Set-StrictMode -Version Latest

$root = Split-Path -Parent $PSScriptRoot
$buildRoot = Join-Path $root "build"
$portableDir = Join-Path $buildRoot "portable"
$runtimeDir = Join-Path $portableDir "runtime"
$appDir = Join-Path $portableDir "app"
$zipPath = Join-Path $buildRoot "portable-payload.zip"
$distDir = Join-Path $root "dist"
$outExe = Join-Path $distDir "WebTV.exe"
$launcherSrc = Join-Path $PSScriptRoot "launcher\WebTVLauncher.cs"
$logoPng = Join-Path $root "src\main\resources\images\splash_logo.png"

function Write-Step($message) {
    Write-Host "==> $message" -ForegroundColor Cyan
}

function Resolve-Jdk {
    $candidates = @()
    if ($env:JAVA_HOME) { $candidates += $env:JAVA_HOME }
    $candidates += "C:\Program Files\Java\jdk-21"
    $candidates += "C:\Program Files\Eclipse Adoptium\jdk-21"
    $javaCmd = Get-Command java -ErrorAction SilentlyContinue
    if ($javaCmd) {
        try {
            $line = (& java -XshowSettings:properties -version 2>&1 | Select-String "java.home =").ToString()
            $home = ($line -split "=", 2)[1].Trim()
            if ($home) { $candidates += $home }
        } catch { }
    }
    foreach ($candidate in $candidates) {
        if (-not $candidate) { continue }
        if ((Test-Path (Join-Path $candidate "bin\jlink.exe")) -and
            (Test-Path (Join-Path $candidate "jmods"))) {
            return $candidate
        }
    }
    throw "JDK 21 (com jlink e jmods) nao encontrado. Instale o JDK 21 ou defina JAVA_HOME."
}

function Resolve-Csc {
    if ($Csc) {
        if (-not (Test-Path $Csc)) { throw "Compilador C# nao encontrado: $Csc" }
        return $Csc
    }
    foreach ($candidate in @(
            "C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe",
            "C:\Windows\Microsoft.NET\Framework\v4.0.30319\csc.exe")) {
        if (Test-Path $candidate) { return $candidate }
    }
    throw "csc.exe do .NET Framework nao encontrado (precisa do .NET Framework 4.x instalado)."
}

# Converte um PNG em .ico (entradas BMP de 16/32/48/256 px).
function New-IconFile {
    param([string]$PngPath, [string]$OutPath)

    Add-Type -AssemblyName System.Drawing

    function ConvertTo-IcoImageData($bitmap) {
        $w = $bitmap.Width
        $h = $bitmap.Height
        $rect = New-Object System.Drawing.Rectangle(0, 0, $w, $h)
        $locked = $bitmap.LockBits(
            $rect,
            [System.Drawing.Imaging.ImageLockMode]::ReadOnly,
            [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
        try {
            $rowBytes = $w * 4
            $xor = [byte[]]::new($rowBytes * $h)
            # Copia o buffer inteiro e depois inverte as linhas (BMP e
            # bottom-up): o `Marshal.Copy` nao tem overload com offset de
            # origem, entao o recorte por linha e feito com `Array.Copy`.
            $raw = [byte[]]::new($locked.Stride * $h)
            [System.Runtime.InteropServices.Marshal]::Copy([IntPtr]$locked.Scan0, $raw, 0, $raw.Length)
            for ($y = 0; $y -lt $h; $y++) {
                [Array]::Copy($raw, $y * $locked.Stride, $xor, ($h - 1 - $y) * $rowBytes, $rowBytes)
            }
        } finally {
            $bitmap.UnlockBits($locked)
        }

        # Mascara AND (1 bit por pixel, linhas alinhadas em 4 bytes).
        $maskStride = [int]([Math]::Ceiling($w / 32.0) * 4)
        $and = [byte[]]::new($maskStride * $h)

        $header = [byte[]]::new(40)
        [BitConverter]::GetBytes([int]40).CopyTo($header, 0)
        [BitConverter]::GetBytes([int]$w).CopyTo($header, 4)
        [BitConverter]::GetBytes([int]($h * 2)).CopyTo($header, 8)
        [BitConverter]::GetBytes([int]1).CopyTo($header, 12)
        [BitConverter]::GetBytes([int]32).CopyTo($header, 14)
        [BitConverter]::GetBytes([int]0).CopyTo($header, 16)
        [BitConverter]::GetBytes([int]($xor.Length + $and.Length)).CopyTo($header, 20)

        $out = [byte[]]::new(40 + $xor.Length + $and.Length)
        $header.CopyTo($out, 0)
        $xor.CopyTo($out, 40)
        $and.CopyTo($out, 40 + $xor.Length)
        # A virgula e obrigatoria: sem ela o PowerShell desempacota o
        # `byte[]` em bytes soltos no pipeline e o chamador recebe um
        # `Object[]` (o .ico saia com 74 bytes em vez de ~285 KB).
        return , $out
    }

    $source = [System.Drawing.Image]::FromFile($PngPath)
    $entries = @()
    foreach ($size in @(16, 32, 48, 256)) {
        $bitmap = [System.Drawing.Bitmap]::new($size, $size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
        $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
        try {
            $graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
            $graphics.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
            $graphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
            $graphics.Clear([System.Drawing.Color]::Transparent)
            $graphics.DrawImage($source, (New-Object System.Drawing.Rectangle(0, 0, $size, $size)))
        } finally {
            $graphics.Dispose()
        }
        $data = [byte[]](ConvertTo-IcoImageData $bitmap)
        $bitmap.Dispose()
        $entries += , @{ size = $size; data = $data }
    }
    $source.Dispose()

    $stream = New-Object System.IO.MemoryStream
    $writer = New-Object System.IO.BinaryWriter($stream)
    $writer.Write([UInt16]0)
    $writer.Write([UInt16]1)
    $writer.Write([UInt16]$entries.Count)
    $offset = 6 + 16 * $entries.Count
    foreach ($entry in $entries) {
        $dim = if ($entry.size -ge 256) { 0 } else { $entry.size }
        $writer.Write([byte]$dim)
        $writer.Write([byte]$dim)
        $writer.Write([byte]0)
        $writer.Write([byte]0)
        $writer.Write([UInt16]1)
        $writer.Write([UInt16]32)
        $writer.Write([UInt32]$entry.data.Length)
        $writer.Write([UInt32]$offset)
        $offset += $entry.data.Length
    }
    foreach ($entry in $entries) { $writer.Write($entry.data) }
    $writer.Flush()
    [System.IO.File]::WriteAllBytes($OutPath, $stream.ToArray())
    $stream.Dispose()
}

# ---------------------------------------------------------------------------
Write-Step "Preparando"
$jdk = Resolve-Jdk
$cscPath = Resolve-Csc
Write-Host "    JDK: $jdk"
Write-Host "    csc: $cscPath"

if (-not $SkipGradle) {
    Write-Step "Compilando o app (Gradle)"
    & (Join-Path $root "gradlew.bat") stagePortableApp --no-daemon --console=plain
    if ($LASTEXITCODE -ne 0) { throw "Gradle falhou (exit $LASTEXITCODE)" }
}

if (-not (Test-Path (Join-Path $appDir "webtv.jar"))) {
    throw "app\webtv.jar nao encontrado - rode sem -SkipGradle."
}

if (-not $Version) {
    $Version = (& (Join-Path $root "gradlew.bat") printVersion --no-daemon --console=plain -q | Select-Object -Last 1).ToString().Trim()
}
if (-not $Version) { $Version = "1.0.0" }
Write-Host "    versao: $Version"

Write-Step "Gerando o runtime Java (jlink)"
if (Test-Path $runtimeDir) { Remove-Item -LiteralPath $runtimeDir -Recurse -Force }
$modules = "java.base,java.desktop,java.net.http,jdk.httpserver,java.logging,jdk.unsupported,jdk.crypto.ec"
& (Join-Path $jdk "bin\jlink.exe") `
    --module-path (Join-Path $jdk "jmods") `
    --add-modules $modules `
    --strip-debug `
    --no-header-files `
    --no-man-pages `
    --compress zip-6 `
    --output $runtimeDir
if ($LASTEXITCODE -ne 0) { throw "jlink falhou (exit $LASTEXITCODE)" }

$runtimeSize = (Get-ChildItem $runtimeDir -Recurse -File | Measure-Object -Property Length -Sum).Sum
Write-Host ("    runtime: {0} MB" -f [Math]::Round($runtimeSize / 1MB, 1))

Write-Step "Gerando o icone (.ico)"
# O .ico vive nos recursos do app (e usado como icone da janela) e tambem
# como icone do .exe final. So e regerado quando o PNG muda.
$iconPath = Join-Path $root "src\main\resources\images\webtv.ico"
if (-not (Test-Path $iconPath) -or (Get-Item $logoPng).LastWriteTime -gt (Get-Item $iconPath).LastWriteTime) {
    New-IconFile -PngPath $logoPng -OutPath $iconPath
    Write-Host "    webtv.ico regerado"
} else {
    Write-Host "    webtv.ico reaproveitado"
}

Write-Step "Compactando o payload"
if (Test-Path $zipPath) { Remove-Item -LiteralPath $zipPath -Force }
Add-Type -AssemblyName System.IO.Compression.FileSystem
[System.IO.Compression.ZipFile]::CreateFromDirectory(
    $portableDir, $zipPath, [System.IO.Compression.CompressionLevel]::Optimal, $false)
$hash = (Get-FileHash $zipPath -Algorithm SHA256).Hash.Substring(0, 12).ToLower()
$payloadId = "$Version-$hash"
Write-Host ("    payload: {0} MB (id {1})" -f [Math]::Round((Get-Item $zipPath).Length / 1MB, 1), $payloadId)

Write-Step "Compilando o launcher"
$generatedDir = Join-Path $buildRoot "launcher"
New-Item -ItemType Directory -Path $generatedDir -Force | Out-Null
$generated = Join-Path $generatedDir "WebTVLauncher.generated.cs"
$source = Get-Content -LiteralPath $launcherSrc -Raw
$source = $source.Replace("__PAYLOAD_ID__", $payloadId).Replace("__APP_VERSION__", $Version)
Set-Content -LiteralPath $generated -Value $source -Encoding UTF8

New-Item -ItemType Directory -Path $distDir -Force | Out-Null
if (Test-Path $outExe) {
    try {
        Remove-Item -LiteralPath $outExe -Force
    } catch {
        throw "Nao foi possivel substituir $outExe (esta em uso?). Feche o WebTV.exe que estiver aberto e rode de novo."
    }
}
& $cscPath `
    /nologo `
    /target:winexe `
    /platform:x64 `
    /optimize+ `
    /debug- `
    "/win32icon:$iconPath" `
    "/resource:$zipPath,WebTVLauncher.payload.zip" `
    "/reference:System.IO.Compression.dll" `
    "/reference:System.IO.Compression.FileSystem.dll" `
    "/out:$outExe" `
    $generated
if ($LASTEXITCODE -ne 0) { throw "csc falhou (exit $LASTEXITCODE)" }

Write-Step "Pronto"
$size = (Get-Item $outExe).Length
Write-Host ("    {0} ({1} MB)" -f $outExe, [Math]::Round($size / 1MB, 1))
Write-Host ""
Write-Host "    O .exe e auto-suficiente: nao precisa de Java, .NET Core nem" -ForegroundColor DarkGray
Write-Host "    instalador. O WebView2 Runtime (Edge) e o unico pre-requisito do Windows." -ForegroundColor DarkGray
Write-Host "    Log do app: %LOCALAPPDATA%\WebTV\logs\webtv.log" -ForegroundColor DarkGray
