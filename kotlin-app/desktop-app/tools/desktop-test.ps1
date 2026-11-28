param(
    [switch]$Kill,
    [string]$Log = "$env:TEMP\opencode\desktop-run.log",
    [string]$Err = "$env:TEMP\opencode\desktop-run.err",
    [int]$WaitSeconds = 0,
    [string]$JavaArgs = ""
)

# Helpers para matar apenas as instancias do WebTV Desktop (sem matar o shell).
function Stop-WebTV {
    $me = $PID
    # O app (`webtv.MainKt`) e os probes (`com.webtv.probe.*`) abrem janelas
    # reais: sem isso, cada teste deixa uma janela aberta na maquina.
    Get-CimInstance Win32_Process | Where-Object {
        $_.ProcessId -ne $me -and $_.Name -eq "java.exe" -and
        ($_.CommandLine -match "webtv\.MainKt" -or $_.CommandLine -match "com\.webtv\.probe\.")
    } | ForEach-Object {
        Write-Output ("kill java pid=" + $_.ProcessId)
        Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
    }
    # Versao empacotada: o launcher `WebTV.exe` + o `javaw.exe` do runtime
    # embutido (que e quem roda a janela de verdade).
    Get-CimInstance Win32_Process | Where-Object {
        $_.Name -eq "WebTV.exe" -or
        ($_.Name -eq "javaw.exe" -and $_.CommandLine -match "com\.webtv")
    } | ForEach-Object {
        Write-Output ("kill " + $_.Name + " pid=" + $_.ProcessId)
        Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
    }
    Get-CimInstance Win32_Process | Where-Object { $_.Name -eq "msedgewebview2.exe" } | ForEach-Object {
        Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
    }
}

if ($Kill) {
    Stop-WebTV
    exit 0
}

if ($WaitSeconds -gt 0) { Start-Sleep -Seconds $WaitSeconds }

Write-Output "=== STDOUT ==="
if (Test-Path $Log) { Get-Content $Log -Tail 60 } else { Write-Output "(sem log)" }
Write-Output "=== STDERR ==="
if (Test-Path $Err) { Get-Content $Err -TotalCount 40 } else { Write-Output "(sem log)" }
