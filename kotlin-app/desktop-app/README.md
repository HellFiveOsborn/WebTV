# WebTV Desktop

Port desktop do WebTV, reaproveitando a arquitetura do app Android: **WebView + injeção de scripts + comunicação por eventos**. Projeto Gradle **isolado** (`kotlin-app/desktop-app/`) — não altera o build Android de produção.

O app é uma janela normal do Windows (com barra de título própria, onde ficam os botões de **voltar** e **recarregar** ao lado do título), embarcando o **Microsoft Edge WebView2** (Chromium) como motor de WebView.

## Arquitetura

```
src/main/kotlin/com/webtv/
├── Main.kt                    # Shell Win32: janela decorada + loop de mensagens (sem splash)
├── WebTVLog.kt                # Log centralizado (equivalente ao WebTVLog.kt Android)
├── WebViewWrapper.kt          # Abstração do motor WebView (interface compartilhada)
├── WebView2Wrapper.kt         # Implementação real: WebView2 + bridge postMessage
├── DocumentStartHandler.kt    # Handle de remoção do script document-start
├── BaseWebTVController.kt     # Lógica compartilhada portada de MainActivity.kt
├── DesktopController.kt       # Pontas específicas do desktop (bridge, assets, delays)
├── DesktopAppServer.kt        # Servidor local que serve o frontend (http://127.0.0.1:port)
├── LocalImageServer.kt        # Normaliza/serve os logos (WebP/AVIF) e o placeholder
├── PlayerProxyServer.kt       # Proxy de player/HLS **opt-in** (legado; não é o caminho padrão)
├── win32/                     # Interop Win32 + COM
│   ├── Win32Api.kt            # user32/ole32 (JNA)
│   ├── NativeWindow.kt        # Janela decorada + barra de titulo propria (WM_NCCALCSIZE)
│   ├── NavButton.kt           # Botoes de icone da barra de titulo (voltar/recarregar)
│   ├── AppIcon.kt             # Icone do app (.ico extraido dos recursos)
│   ├── UiDispatcher.kt        # Fila de acoes na thread da UI
│   └── ComInterop.kt          # COM minimo: ComPtr (vtable), ComObject (handlers)
├── webview2/                  # Motor
│   ├── WebView2Engine.kt      # Controller, eventos, scripts, execucao de JS
│   ├── WebView2Vtable.kt      # Indices de vtable + IIDs (do WebView2.h oficial)
│   └── WebView2Runtime.kt     # Deteccao da versao do runtime (registro)
├── probe/                     # Diagnosticos executaveis
│   ├── ProbeChannel.kt        # Fluxo real: grade -> clique -> player (com screenshot)
│   └── ProbeProxyHttp.kt      # Proxy local de player/HLS (nivel HTTP)
└── tools/                     # Build e diagnostico
    ├── package-portable-exe.ps1   # Gera o .exe unico (sem instalador)
    ├── launcher/WebTVLauncher.cs # Launcher nativo (C# 5, sem runtime extra)
    ├── desktop-test.ps1           # Roda/fecha as instancias do app
    ├── desktop-run.ps1            # Executa o app (ou o probe) e mostra os logs
    └── capture-window.ps1         # Screenshot da janela
```

### Equivalências com o Android

| Android | Desktop (WebView2) |
|---------|-------------------|
| `WebView` + `WebSettings` | `ICoreWebView2Controller` + `ICoreWebView2Settings` |
| `evaluateJavascript()` | `ICoreWebView2::ExecuteScript` |
| `addJavascriptInterface(WebTVBridge)` | `chrome.webview.postMessage` + evento `WebMessageReceived` |
| `WebViewClient.onPageStarted/onPageFinished` | `NavigationStarting` / `NavigationCompleted` |
| `shouldOverrideUrlLoading()` (bloqueio de ads) | `NavigationStarting` + `put_Cancel` |
| `WebViewCompat.addDocumentStartJavaScript()` | `AddScriptToExecuteOnDocumentCreated` (**document-start real**) |
| `WebChromeClient` (popups) | `NewWindowRequested` |

### Fluxo de eventos (inalterado)

```
usuario clica no canal -> channel:clicked
  -> WebTVBridge.onChannelClicked (Kotlin)
  -> player:opened -> WebTVBridge.onPlayerOpened
  -> injecao do script do canal (scripts:loaded -> document-start rdcanais v2)
```

O shim `desktop-webview2-bridge.js` recria **o mesmo contrato** do `WebTVBridge` do Android (`window.WebTVBridge.onXxx(payload)`), entao o frontend v2 nao muda nada.

## Barra de título (voltar / recarregar)

Os botões de navegação ficam **na barra de título do Windows**, ao lado do título — como em um navegador:

- **voltar**: fecha o canal aberto ou volta no histórico do WebView (fica apagado quando não há o que voltar);
- **recarregar**: recarrega a página (chama `prepareForReload()`, que reinjeta os listeners da Events API);
- atalhos: **ESC** e **Alt+←** voltam, **F5** recarrega.

Os botões são ícones (fonte *Segoe MDL2 Assets*, padrão do Windows 11) e acompanham o tema do sistema: `#F3F3F3`/texto preto no claro, `#202020`/texto branco no escuro.

### Por que a barra é desenhada pelo app

No Windows 11 o DWM desenha a caption por cima de tudo e **ignora** o que o app pinta no `WM_NCPAINT` (testado nesta máquina: a pintura acontece, mas não aparece na tela — `DWMWA_ALLOW_NCPAINT` também não resolve). A solução é a mesma de Chrome/Edge/VS Code:

1. `WM_NCCALCSIZE` devolve `0` — a área cliente passa a cobrir a janela inteira (maximizada, o retângulo é reduzido pelo frame invisível, senão o conteúdo é cortado);
2. `WM_PAINT` desenha a barra: fundo, ícone do app, título e os botões;
3. `WM_NCHITTEST` mantém o comportamento nativo:
   - cantos/bordas → `HTLEFT`/`HTTOP`/... (redimensionar);
   - **minimizar/maximizar/fechar** → `HTMINBUTTON`/`HTMAXBUTTON`/`HTCLOSE` (o Windows trata o clique, mantém o Snap Layouts no maximizar e o cursor certo); os botões são desenhados pelo app, então a ação em si é disparada em `WM_NCLBUTTONUP`;
   - barra vazia → `HTCAPTION` (arrastar, duplo clique maximiza, menu do sistema com o botão direito);
   - área dos botões de navegação → `HTCLIENT` (o clique chega em `WM_LBUTTONUP` e não vira arraste).

O WebView2 começa **abaixo** da barra (`topInset`), então nenhum conteúdo passa por baixo.

## Por que WebView2 (e nao JavaFX WebKit nem JCEF)

Medido em runtime, nesta maquina:

| Motor | MSE | H.264/AAC | WebP/AVIF | document-start | Interceptacao de request |
|-------|-----|-----------|-----------|----------------|-------------------------|
| JavaFX WebView (WebKit) | ❌ | parcial | ❌ | ❌ | ❌ |
| JCEF/CEF (build open-source) | ✅ | ❌ (`canPlayType('video/mp4; codecs="avc1.42E01E")` = `""`) | ✅ | ✅ | ✅ |
| **WebView2 (Edge)** | ✅ | ✅ | ✅ | ✅ | ✅ |

O JCEF foi descartado porque o build open-source **nao tem codecs proprietarios** — os streams do rdcanais sao H.264/AAC e o player ficaria preto. O WebView2 e o Edge/Chromium oficial do Windows: o runtime ja vem instalado e tem tudo que o app precisa.

### Detalhes do interop (COM via JNA)

Nao existe binding JVM oficial do WebView2, entao o interop e feito a mao:

- `ComPtr` embrulha um ponteiro de interface e chama a **vtable** pelo indice (o primeiro metodo da interface e o slot 3, porque `IUnknown` usa 0..2). O ponteiro da interface e o **primeiro argumento** de toda chamada.
- `ComObject` monta um objeto COM **do lado do host** (os *event handlers* que o WebView2 chama de volta), com `QueryInterface`/`AddRef`/`Release` reais.
- As interfaces de evento (`ICoreWebView2WebMessageReceivedEventHandler`, ...) usam `HRESULT Invoke(sender, args)` — **sem** o `HRESULT errorCode` dos completion handlers. Usar a assinatura errada faz o JNA ler memoria nao preenchida e derruba o processo do navegador.
- O runtime entrega o controller e o ambiente com uma referencia "emprestada": sem `AddRef` eles morrem no fim do callback e o processo do navegador encerra junto.

### Duas armadilhas do WebView2 (resolvidas aqui)

1. **`IsWebMessageEnabled`** precisa estar ligada, senao `chrome.webview.postMessage` **nao da erro e a mensagem e descartada** — o Events API inteiro morre em silencio. Alem disso o `BOOL` tem de ser `1`: passar `-1` devolve `S_OK` e nao liga a flag. O codigo le a flag de volta e avisa no log se ela nao ficou ligada.
2. **`TargetCompatibleBrowserVersion`** nao pode ser vazia: o loader responde `E_INVALIDARG`. O desktop detecta a versao instalada no registro e passa esse valor.

## Scripts de injeção

- O script canonico do rdcanais v2 vive em `frontend/docs/scripts/rdcanais-v2-replace-content.js` (dev) + `.min.js` (prod), e a **copia identica** embarcada em `src/main/resources/scripts/`.
- O desktop registra o script em **document-start para todos os frames** (`AddScriptToExecuteOnDocumentCreated` nao aceita filtro de origem). O proprio script decide o que fazer em cada frame (parent x player) pelo hostname e pela assinatura do DOM.
- O host do player do rdcanais **rotaciona** (`temperosdatia.site`, `mastruzcomleite.site`, `queijoquente.click`, ...). Por isso:
  - o branch do player e ativado pela assinatura `#player[data-c]` (estavel entre as rotacoes), e nao pela lista de hosts;
  - o branch do pai acha o iframe pelo **maior iframe nao-anuncio**;
  - o script do catalogo (Gist) nao e injetado no desktop — a versao embarcada ja roda no document-start.
- Paginas do JWPlayer (`<div id="player">` sem `data-c`) sao deixadas intactas pelo script.

## Build e execucao

Requer JDK 21 e o **runtime do Edge WebView2** instalado ( Evergreen Bootstrapper, ja presente no Windows 11).

```powershell
Set-Location .\kotlin-app\desktop-app
.\gradlew.bat build                      # compila
.\gradlew.bat runDesktop --console=plain # executa (logs no stdout)
```

Variaveis de sistema uteis:

| Propriedade | Efeito |
|-------------|--------|
| `-Dwebtv.proxyPlayer=true` | usa o proxy local de player/HLS (fallback legado; o caminho padrao e o iframe nativo) |
| `-Dwebtv.browserArgs="--autoplay-policy=no-user-gesture-required"` | argumentos extras do Chromium |
| `-Dwebtv.profile.dir=<pasta>` | pasta do perfil do navegador (por padrao fica no `%TEMP%`) |
| `-Dwebtv.skipEvents=true` | nao registra os handlers de evento (so diagnostico) |

## Empacotamento portable (`.exe` unico, sem instalador)

```powershell
.\tools\package-portable-exe.ps1
```

Gera **`dist\WebTV.exe`** (~37 MB): um unico arquivo que carrega dentro de si o runtime Java, o jar do app e as dependencias. **Nao precisa de instalador, nem de Java, nem de .NET Core instalado** - e so dar dois cliques.

O que o script faz:

| Etapa | Detalhe |
|-------|---------|
| `stagePortableApp` (Gradle) | `app/webtv.jar` + `app/lib/*.jar` (as dependencias **nao** sao fundidas: o ImageIO do Twelvemonkeys registra os readers em `META-INF/services` e a fusao quebraria o WebP) |
| `jlink` | runtime Java minimo (45 MB) com `java.base`, `java.desktop`, `java.net.http`, `jdk.httpserver`, `java.logging`, `jdk.unsupported`, `jdk.crypto.ec` |
| `.ico` | gerado a partir de `splash_logo.png` (16/32/48/256 px) e usado **no .exe e na janela do app** |
| payload | `app/` + `runtime/` compactados em um zip embutido no .exe |
| launcher | `tools/launcher/WebTVLauncher.cs`, compilado com o `csc.exe` do .NET Framework (C# 5, sem runtime extra) |

Comportamento do launcher:

- **primeira execucao**: extrai o payload em `%LOCALAPPDATA%\WebTV\app-<versao>-<hash>` e sobe o `javaw.exe` do runtime embutido (sem janela de console);
- **execucoes seguintes**: o payload ja esta no disco, entao o app abre direto (~1 s);
- **instancia unica**: um segundo clique avisa "O WebTV ja esta aberto" (o perfil do WebView2 e exclusivo por processo);
- **log**: `%LOCALAPPDATA%\WebTV\logs\webtv.log` (stdout/stderr do app);
- se o WebView2 Runtime faltar, o launcher avisa antes de tentar abrir;
- se o app falhar na largada, o launcher mostra o fim do log em uma caixa de erro.

Argumentos aceitos pelo `.exe`:

```powershell
.\WebTV.exe --proxy-player                    # usa o proxy local de player/HLS
.\WebTV.exe --browser-args="--v=1"            # argumentos extras do Chromium
.\WebTV.exe --data-dir="D:\perfil"            # perfil do navegador em outro lugar
```

### Ferramentas de diagnostico

```powershell
.\tools\desktop-test.ps1 -Kill              # fecha as janelas do app/probes que ficaram abertas
.\tools\desktop-run.ps1                    # roda o app (ou o probe) e mostra os logs
.\tools\capture-window.ps1 -Title "WebTV"  # screenshot da janela
.\gradlew.bat runProbeChannel --console=plain   # fluxo real: grade -> clique -> player
.\gradlew.bat runProbeProxyHttp --console=plain # proxy local (nivel HTTP)
```

O `runProbeChannel` aceita `-Dwebtv.probe.channel=record` para escolher o canal (o `record` usa o player legado `#player[data-c]`, que e o caminho que depende do script rdcanais v2).

## Limitacoes conhecidas

- **Catálogo**: a URL da API dos canais é decisão do frontend v2 (a mesma usada pelo site no GitHub Pages e pelo app Android). O desktop **não reescreve** `https://webtv-api.netlify.app/channels` para `/v2/channels` nem grava override de API por conta propria — quando a Function v1 responde 502, o app cai no snapshot do build, exatamente como no site. Se a fonte do catalogo mudar, muda no frontend.
- **Windows only**: o interop e COM/Win32 (JNA). O Kotlin do controller e do frontend, mas o motor exige o Edge WebView2.
- **Cache**: o WebView2 nao expoe a limpeza de cache do WebView (`clearCache()` e no-op).
- **Sem binding oficial**: qualquer mudanca na API do WebView2 exige conferir os indices de vtable em `WebView2Vtable.kt` (extraidos do `WebView2.h` oficial — ver `tools/dump_vtable.py`).
- O proxy local de player/HLS (`PlayerProxyServer`) e **opcional** e nao e o caminho padrao: o player roda no iframe cross-origin nativo.
- **Instancia unica**: o `.exe` usa um mutex (`Local\WebTVDesktopApp`) - com o app aberto, um segundo clique apenas avisa. Fechar a janela encerra o processo por completo (os tres servidores HTTP locais sao parados; o `ServerImpl$Dispatcher` do JDK e nao-daemon e seguraria a JVM), entao a proxima abertura abre normalmente.
