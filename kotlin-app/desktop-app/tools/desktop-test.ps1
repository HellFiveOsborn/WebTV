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
    #
    # Dois criterios, nao um so:
    #   1. CommandLine - se o Java foi lancado por um wrapper que nao passa
    #      `com.webtv.MainKt` na linha de comando, o app nao seria reconhecido;
    #   2. titulo da janela = "WebTV" - rede de seguranca que pega qualquer
    #      instancia, nao importa como foi lancada.
    #
    # Obs.: `Start-Process java` cria **java.exe**, nao `javaw.exe`. Em testes
    # manuais eu perdi 9 janelas abertas por filtrar so o nome javaw.
    $alvos = Get-CimInstance Win32_Process | Where-Object {
        $_.ProcessId -ne $me -and
        (
            ($_.Name -eq "java.exe" -and
                ($_.CommandLine -match "webtv\.MainKt" -or $_.CommandLine -match "com\.webtv\.probe\.")) -or
            ($_.Name -eq "javaw.exe" -and $_.CommandLine -match "com\.webtv") -or
            ($_.Name -eq "WebTV.exe")
        )
    }

    # Rede de seguranca por titulo: processos java com janela "WebTV".
    $porTitulo = Get-Process -Name java,javaw -ErrorAction SilentlyContinue |
        Where-Object { $_.MainWindowTitle -eq "WebTV" }
    foreach ($p in $porTitulo) {
        if (-not ($alvos | Where-Object { $_.ProcessId -eq $p.Id })) {
            $alvos += Get-CimInstance Win32_Process -Filter "ProcessId = $($p.Id)"
        }
    }

    $pidsMortos = @($alvos | ForEach-Object { $_.ProcessId })

    # WebView2: a arvore inteira, e so a nossa.
    #
    # A versao anterior matava TODOS os msedgewebview2.exe - inclusive os do
    # WhatsApp e do Search do Windows, que nao tem nada a ver com o app.
    #
    # O WebView2 nao e um processo so: o java cria o navegador raiz, que cria
    # renderizadores, GPU e utilitarios. Matar so o filho direto deixa os netos
    # orfaos. A arvore e percorrida ANTES de matar qualquer coisa - depois do
    # pai morrer, os filhos ficam sem pai identificavel.
    $todosWebView = @(Get-CimInstance Win32_Process -Filter "Name = 'msedgewebview2.exe'")
    $webViewPids = @()
    $fronteira = @($pidsMortos)
    while ($fronteira.Count -gt 0) {
        # A fronteira guarda **PIDs**, nao objetos: `-contains $_.ParentProcessId`
        # compara UInt32 com UInt32. Com objetos, a rodada seguinte nao casaria
        # nada e a arvore pararia no primeiro nivel (so o navegador raiz).
        $fronteira = @($todosWebView |
            Where-Object { $fronteira -contains $_.ParentProcessId } |
            ForEach-Object { $_.ProcessId })
        foreach ($w in $fronteira) {
            if ($webViewPids -notcontains $w) { $webViewPids += $w }
        }
    }

    # Filhos primeiro: mata a arvore do WebView2 antes do pai, para nao criar
    # orfaos. Depois mata o java/launcher.
    foreach ($webviewPid in $webViewPids) {
        Stop-Process -Id $webviewPid -Force -ErrorAction SilentlyContinue
    }
    foreach ($proc in $alvos) {
        Write-Output ("kill " + $proc.Name + " pid=" + $proc.ProcessId)
        Stop-Process -Id $proc.ProcessId -Force -ErrorAction SilentlyContinue
    }

    # Varredura final: sobrou algum neto que nasceu depois da leitura da arvore
    # (o WebView2 cria processos o tempo todo). Como o pai java ja esta morto,
    # qualquer msedgewebview2 apontando para ele e nosso.
    Start-Sleep -Milliseconds 600
    $resto = @(Get-CimInstance Win32_Process -Filter "Name = 'msedgewebview2.exe'" |
        Where-Object { $pidsMortos -contains $_.ParentProcessId })

    # Orfaos de instancias antigas: pai morto. Um WebView2 com o pai ja
    # encerrado nao pode estar sirvindo ninguem (o WhatsApp e o Search do
    # Windows tem pais vivos, por isso ficam de fora). Sem essa regra, cada
    # teste manual acumula processos zombies na maquina.
    $orfaos = @(Get-CimInstance Win32_Process -Filter "Name = 'msedgewebview2.exe'" |
        Where-Object {
            $_.ParentProcessId -ne 0 -and
            -not (Get-Process -Id $_.ParentProcessId -ErrorAction SilentlyContinue)
        })

    foreach ($w in ($resto + $orfaos)) {
        Stop-Process -Id $w.ProcessId -Force -ErrorAction SilentlyContinue
    }

    Write-Output ("arvore WebView2 do WebTV encerrada: " + ($webViewPids.Count + $resto.Count) +
        " processo(s); orfaos de testes antigos: " + $orfaos.Count)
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
