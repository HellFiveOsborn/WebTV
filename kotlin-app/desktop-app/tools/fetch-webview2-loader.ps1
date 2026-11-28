<#
.SYNOPSIS
    Baixa o SDK oficial do WebView2 e extrai o WebView2Loader.dll (win-x64).

.DESCRIPTION
    O WebView2Loader.dll e a ponte COM entre o app e o runtime do Edge.
    Ele e redistribuido junto do aplicativo (o runtime do Edge vem instalado
    pelo Windows). Este script baixa o pacote NuGet oficial e extrai apenas a
    DLL de 64 bits.

.EXAMPLE
    pwsh tools/fetch-webview2-loader.ps1
    pwsh tools/fetch-webview2-loader.ps1 -Version 1.0.4370.26
#>
param(
    [string]$Version = "1.0.4370.26"
)

$ErrorActionPreference = "Stop"

$root = Split-Path -Parent $PSScriptRoot
$targetDir = Join-Path $root "native\win-x64"
$target = Join-Path $targetDir "WebView2Loader.dll"

New-Item -ItemType Directory -Force -Path $targetDir | Out-Null

$tmp = Join-Path ([System.IO.Path]::GetTempPath()) "webview2-$Version.nupkg"
Write-Host "Baixando o SDK WebView2 $Version..."
Invoke-WebRequest -Uri "https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/$Version/microsoft.web.webview2.$Version.nupkg" -OutFile $tmp -TimeoutSec 300

Write-Host "Extraindo WebView2Loader.dll (win-x64)..."
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [System.IO.Compression.ZipFile]::OpenRead($tmp)
try {
    $entry = $zip.GetEntry("runtimes/win-x64/native/WebView2Loader.dll")
    if (-not $entry) { throw "Entrada runtimes/win-x64/native/WebView2Loader.dll nao encontrada" }
    [System.IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $target, $true)
} finally {
    $zip.Dispose()
    Remove-Item $tmp -Force -ErrorAction SilentlyContinue
}

Write-Host "OK: $target ($([math]::Round((Get-Item $target).Length / 1KB)) KB)"
