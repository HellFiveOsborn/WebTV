param(
    [string]$JavaArgs = "",
    [int]$WaitSeconds = 22
)

# Helpers para matar apenas as instancias do WebTV Desktop (sem matar o shell).
function Stop-WebTV {
    $me = $PID
    Get-CimInstance Win32_Process | Where-Object {
        $_.ProcessId -ne $me -and $_.Name -eq "java.exe" -and $_.CommandLine -match "webtv\.MainKt"
    } | ForEach-Object {
        Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
    }
}

$cp = (Get-Content "$env:TEMP\opencode\desktop-cp.txt" -Raw).Trim()
$stamp = Get-Date -Format "HHmmss"
$log = "$env:TEMP\opencode\run-$stamp.log"
$err = "$env:TEMP\opencode\run-$stamp.err"

Stop-WebTV
Remove-Item $log, $err -ErrorAction SilentlyContinue

$argline = ""
if ($JavaArgs -ne "") { $argline = "$JavaArgs " }
$argline += "-cp `"$cp`" com.webtv.MainKt"

$p = Start-Process -FilePath "java" -ArgumentList $argline -RedirectStandardOutput $log -RedirectStandardError $err -WindowStyle Hidden -PassThru
Start-Sleep -Seconds $WaitSeconds

$alive = @(Get-CimInstance Win32_Process | Where-Object { $_.Name -eq "msedgewebview2.exe" -and $_.CommandLine -match "webtv-webview2-profile" }).Count
Write-Output ("### browser procs vivos: " + $alive)
Write-Output "### stdout:"
Get-Content $log -Tail 25 -ErrorAction SilentlyContinue | Where-Object { $_ -notmatch "QI pedido" }
Write-Output "### stderr:"
Get-Content $err -TotalCount 15 -ErrorAction SilentlyContinue

Stop-WebTV
Get-CimInstance Win32_Process | Where-Object { $_.Name -eq "msedgewebview2.exe" -and $_.CommandLine -match "webtv-webview2-profile" } | ForEach-Object {
    Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
}
