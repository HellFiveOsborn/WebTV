package com.webtv.webview2

import com.sun.jna.Native
import com.sun.jna.Pointer
import com.sun.jna.WString
import com.sun.jna.win32.StdCallLibrary
import com.sun.jna.platform.win32.WinDef.HWND
import com.webtv.WebTVLog
import com.webtv.win32.ComObject
import com.webtv.win32.ComPtr
import com.webtv.win32.Guid
import com.webtv.win32.HResult
import com.webtv.win32.InIntCallback
import com.webtv.win32.InWideStringCallback
import com.webtv.win32.InvokeEventCallback
import com.webtv.win32.InvokeOneCallback
import com.webtv.win32.OutSlotCallback
import com.webtv.win32.RectByValue
import com.webtv.win32.Win32
import java.io.File

/**
 * Motor desktop do WebTV: **WebView2** (Edge/Chromium embutido no Windows).
 *
 * ## Por que WebView2 (e não JavaFX WebView nem JCEF)
 *
 *  - **JavaFX WebView** (WebKit): sem MSE (o Hls.js não roda), sem
 *    document-start, sem WebP/AVIF, sem `error` no `<video>` e sem
 *    interceptação de requisição.
 *  - **JCEF/CEF**: MSE ✅, mas o build open-source **não tem codecs
 *    proprietários** - medido em runtime: `canPlayType('video/mp4;
 *    codecs="avc1.42E01E"')` = `""` e `MediaSource.isTypeSupported(...)` =
 *    `false`. Nossos streams são H.264/AAC, então o player ficaria preto.
 *  - **WebView2**: é o Edge/Chromium oficial do Windows. Tem MSE, H.264/AAC,
 *    WebP/AVIF, document-start de verdade (`AddScriptToExecuteOnDocumentCreated`
 *    vale para **todos** os frames, inclusive o iframe cross-origin do player)
 *    e o runtime já vem instalado na máquina.
 *
 * ## Threads
 *
 * Tudo acontece na thread que criou o controller (a thread principal do app,
 * que é uma thread COM STA com loop de mensagens Win32). Os callbacks COM
 * chegam nessa mesma thread.
 */
class WebView2Engine private constructor(
    val environment: ComPtr,
    val controller: ComPtr,
    val core: ComPtr,
    val settings: ComPtr,
) {

    /** Objetos COM vivos (handlers) - precisam ser mantidos por referência. */
    private val handlers = mutableListOf<ComObject>()

    /** Script de document-start registrado -> id devolvido pelo WebView2. */
    private val documentStartIds = mutableMapOf<String, String>()

    /** URL atual (última navegação conhecida). */
    @Volatile
    var currentUrl: String? = null
        private set

    // ------------------------------------------------------------------
    // Callbacks
    // ------------------------------------------------------------------

    /** Navegação começando: devolve `true` para cancelar (ad domain). */
    @Volatile
    var onNavigationStarting: ((String) -> Boolean)? = null

    /** Navegação concluída: `(url, sucesso)`. */
    @Volatile
    var onNavigationCompleted: ((String, Boolean) -> Unit)? = null

    /** Mensagem vinda da página (`window.chrome.webview.postMessage`). */
    @Volatile
    var onWebMessage: ((String) -> Unit)? = null

    /** Nova janela (`target=_blank`): devolve a URL. */
    @Volatile
    var onNewWindowRequested: ((String) -> Unit)? = null

    /** Título do documento alterado. */
    @Volatile
    var onTitleChanged: ((String) -> Unit)? = null

    /** Tecla aceleradora pressionada (código virtual). */
    @Volatile
    var onAcceleratorKey: ((Int) -> Unit)? = null

    // ------------------------------------------------------------------
    // API
    // ------------------------------------------------------------------

    /** Navega para uma URL. */
    fun navigate(url: String) {
        val hr = core.call(WebView2Vtable.CORE_NAVIGATE, WString(url))
        if (hr != HResult.S_OK) {
            WebTVLog.e("Main", "WebView2.Navigate falhou (hr=0x${hr.toUInt().toString(16)}): $url")
        } else {
            WebTVLog.d("Main", "WebView2.Navigate: $url")
        }
    }

    /** Recarrega a página atual. */
    fun reload() {
        core.call(WebView2Vtable.CORE_RELOAD)
    }

    /**
     * true se existe historico para voltar.
     *
     * `get_CanGoBack` (slot 38) devolve o `BOOL` por um parametro de
     * saida - por isso o buffer de 4 bytes.
     */
    fun canGoBack(): Boolean {
        return try {
            val out = com.sun.jna.Memory(4)
            val hr = core.call(WebView2Vtable.CORE_GET_CAN_GO_BACK, out)
            hr == HResult.S_OK && out.getInt(0) != 0
        } catch (_: Throwable) {
            false
        }
    }

    /** Volta para a pagina anterior do historico. */
    fun goBack() {
        val hr = core.call(WebView2Vtable.CORE_GO_BACK)
        if (hr != HResult.S_OK) {
            WebTVLog.w("Main", "WebView2.GoBack falhou (hr=0x${hr.toUInt().toString(16)})")
        }
    }

    /**
     * Executa JavaScript no frame principal.
     *
     * O WebView2 devolve o resultado **serializado em JSON** (igual ao
     * `evaluateJavascript` do Android), então uma string `"ok"` chega como
     * `"\"ok\""`.
     */
    fun executeScript(script: String, callback: (String?) -> Unit) {
        val handler = ComObject(
            WebView2Vtable.IID_EXECUTE_SCRIPT_HANDLER,
            listOf(object : InvokeOneCallback {
                override fun call(self: Pointer?, errorCode: Int, arg1: Pointer?): Int {
                    val text = try {
                        arg1?.getWideString(0)
                    } catch (_: Throwable) {
                        null
                    }
                    callback(text)
                    return HResult.S_OK
                }
            })
        )
        handlers.add(handler)
        val hr = core.call(WebView2Vtable.CORE_EXECUTE_SCRIPT, WString(script), handler.pointer)
        if (hr != HResult.S_OK) {
            WebTVLog.e("Inject", "WebView2.ExecuteScript falhou (hr=0x${hr.toUInt().toString(16)})")
            callback(null)
        }
    }

    /**
     * Registra um script que roda **no document-start** de todo documento
     * novo (inclusive em iframes cross-origin).
     *
     * @param id identificador interno (para remover depois).
     * @param code código JavaScript.
     * @param onRegistered recebe o id do script no WebView2.
     */
    fun addDocumentStartScript(id: String, code: String, onRegistered: (String?) -> Unit) {
        val handler = ComObject(
            WebView2Vtable.IID_ADD_SCRIPT_HANDLER,
            listOf(object : InvokeOneCallback {
                override fun call(self: Pointer?, errorCode: Int, arg1: Pointer?): Int {
                    val scriptId = try {
                        arg1?.getWideString(0)
                    } catch (_: Throwable) {
                        null
                    }
                    if (scriptId != null) documentStartIds[id] = scriptId
                    onRegistered(scriptId)
                    return HResult.S_OK
                }
            })
        )
        handlers.add(handler)
        val hr = core.call(
            WebView2Vtable.CORE_ADD_SCRIPT_ON_DOCUMENT_CREATED,
            WString(code),
            handler.pointer,
        )
        if (hr != HResult.S_OK) {
            WebTVLog.e("Inject", "AddScriptToExecuteOnDocumentCreated falhou (hr=0x${hr.toUInt().toString(16)})")
            onRegistered(null)
        }
    }

    /** Remove um script de document-start. */
    fun removeDocumentStartScript(id: String) {
        val scriptId = documentStartIds.remove(id) ?: return
        core.call(WebView2Vtable.CORE_REMOVE_SCRIPT_ON_DOCUMENT_CREATED, WString(scriptId))
    }

    /** Ajusta o retângulo do webview dentro da janela pai. */
    fun setBounds(left: Int, top: Int, width: Int, height: Int) {
        val rect = RectByValue()
        rect.left = left
        rect.top = top
        rect.right = left + width
        rect.bottom = top + height
        val hr = controller.call(WebView2Vtable.CTRL_PUT_BOUNDS, rect)
        if (hr != HResult.S_OK) {
            WebTVLog.w("Main", "put_Bounds falhou (hr=0x${hr.toUInt().toString(16)})")
        }
    }

    /** Mostra/esconde o webview. */
    fun setVisible(visible: Boolean) {
        controller.call(WebView2Vtable.CTRL_PUT_IS_VISIBLE, if (visible) 1 else 0)
    }

    /** Avisa o WebView2 que a janela pai mudou de posição/tamanho. */
    fun notifyParentPositionChanged() {
        controller.call(WebView2Vtable.CTRL_NOTIFY_PARENT_POSITION)
    }

    /** Fecha o controller. */
    fun close() {
        try {
            controller.call(WebView2Vtable.CTRL_CLOSE)
        } catch (e: Throwable) {
            WebTVLog.w("Main", "Falha ao fechar o WebView2: ${e.message}")
        }
    }

    /** Envia uma mensagem para a página (`window.chrome.webview.receiveMessage`). */
    fun postMessage(json: String) {
        core.call(WebView2Vtable.CORE_POST_WEB_MESSAGE_AS_JSON, WString(json))
    }

    /** Versão do runtime do Edge reportada pelo WebView2. */
    fun browserVersion(): String? {
        val slot = com.sun.jna.Memory(Native.POINTER_SIZE.toLong())
        val hr = environment.call(5, slot) // get_BrowserVersionString
        if (hr != HResult.S_OK) return null
        val text = slot.getPointer(0)?.getWideString(0)
        Win32.ole32.CoTaskMemFree(slot.getPointer(0))
        return text
    }

    /** PID do processo do navegador (`get_BrowserProcessId`). */
    fun browserProcessId(): Int {
        val slot = com.sun.jna.Memory(4L)
        val hr = core.call(WebView2Vtable.CORE_GET_BROWSER_PROCESS_ID, slot)
        if (hr != HResult.S_OK) return -1
        return slot.getInt(0)
    }

    // ------------------------------------------------------------------
    // Eventos
    // ------------------------------------------------------------------

    private fun wireEvents() {
        // NavigationStarting: bloqueio de navegação (ad domains).
        handlers.add(
            ComObject(
                WebView2Vtable.IID_NAVIGATION_STARTING_HANDLER,
                listOf(object : InvokeEventCallback {
                    override fun call(self: Pointer?, sender: Pointer?, args: Pointer?): Int {
                        if (args == null) return HResult.S_OK
                        val eventArgs = ComPtr(args)
                        val url = readWideString(eventArgs, WebView2Vtable.NAV_STARTING_GET_URI) ?: ""
                        currentUrl = url
                        val cancel = try {
                            onNavigationStarting?.invoke(url) == true
                        } catch (e: Throwable) {
                            WebTVLog.e("Main", "Falha no blocker de navegação: ${e.message}")
                            false
                        }
                        if (cancel) {
                            WebTVLog.d("Main", "Navegação cancelada: $url")
                            eventArgs.call(WebView2Vtable.NAV_STARTING_PUT_CANCEL, 1)
                        }
                        return HResult.S_OK
                    }
                })
            )
        )
        core.call(WebView2Vtable.CORE_ADD_NAVIGATION_STARTING, handlers.last().pointer, tokenSlot())

        // NavigationCompleted: página carregada.
        handlers.add(
            ComObject(
                WebView2Vtable.IID_NAVIGATION_COMPLETED_HANDLER,
                listOf(object : InvokeEventCallback {
                    override fun call(self: Pointer?, sender: Pointer?, args: Pointer?): Int {
                        if (args == null) return HResult.S_OK
                        val eventArgs = ComPtr(args)
                        val slot = com.sun.jna.Memory(Native.POINTER_SIZE.toLong())
                        val success = eventArgs.call(
                            WebView2Vtable.NAV_COMPLETED_GET_IS_SUCCESS,
                            slot,
                        ) == HResult.S_OK && slot.getInt(0) != 0
                        val url = currentUrl ?: ""
                        WebTVLog.d("Main", "Navegação concluída: $url (sucesso=$success)")
                        onNavigationCompleted?.invoke(url, success)
                        return HResult.S_OK
                    }
                })
            )
        )
        core.call(WebView2Vtable.CORE_ADD_NAVIGATION_COMPLETED, handlers.last().pointer, tokenSlot())

        // SourceChanged: URL mudou (inclusive history API).
        handlers.add(
            ComObject(
                com.webtv.win32.Guid.parse("3c067f9f-5388-4772-8b48-79f7ef1ab37c"),
                listOf(object : InvokeEventCallback {
                    override fun call(self: Pointer?, sender: Pointer?, args: Pointer?): Int {
                        // `ICoreWebView2SourceChangedEventArgs` só expõe
                        // `get_IsNewDocument`; a URL vem de `ICoreWebView2::get_Source`.
                        val url = readWideString(core, WebView2Vtable.CORE_GET_SOURCE)
                        if (!url.isNullOrBlank()) currentUrl = url
                        return HResult.S_OK
                    }
                })
            )
        )
        core.call(WebView2Vtable.CORE_ADD_SOURCE_CHANGED, handlers.last().pointer, tokenSlot())

        // WebMessageReceived: bridge JS -> Kotlin.
        handlers.add(
            ComObject(
                WebView2Vtable.IID_WEB_MESSAGE_HANDLER,
                listOf(object : InvokeEventCallback {
                    override fun call(self: Pointer?, sender: Pointer?, args: Pointer?): Int {
                        if (args == null) return HResult.S_OK
                        val eventArgs = ComPtr(args)
                        val json = readWideString(eventArgs, WebView2Vtable.WEB_MESSAGE_GET_AS_JSON)
                        if (!json.isNullOrBlank()) {
                            try {
                                onWebMessage?.invoke(json)
                            } catch (e: Throwable) {
                                WebTVLog.e("Bridge", "Falha ao tratar mensagem da pagina: ${e.message}")
                            }
                        }
                        return HResult.S_OK
                    }
                })
            )
        )
        val hrMessage = core.call(
            WebView2Vtable.CORE_ADD_WEB_MESSAGE_RECEIVED,
            handlers.last().pointer,
            tokenSlot(),
        )
        if (hrMessage != HResult.S_OK) {
            WebTVLog.e("Bridge", "add_WebMessageReceived falhou (hr=0x${hrMessage.toUInt().toString(16)})")
        }

        // NewWindowRequested: popups (target=_blank).
        handlers.add(
            ComObject(
                WebView2Vtable.IID_NEW_WINDOW_HANDLER,
                listOf(object : InvokeEventCallback {
                    override fun call(self: Pointer?, sender: Pointer?, args: Pointer?): Int {
                        if (args == null) return HResult.S_OK
                        val eventArgs = ComPtr(args)
                        val url = readWideString(eventArgs, WebView2Vtable.NEW_WINDOW_GET_URI) ?: ""
                        try {
                            onNewWindowRequested?.invoke(url)
                        } catch (e: Throwable) {
                            WebTVLog.e("Main", "Falha ao tratar popup: ${e.message}")
                        }
                        eventArgs.call(WebView2Vtable.NEW_WINDOW_PUT_HANDLED, 1)
                        return HResult.S_OK
                    }
                })
            )
        )
        core.call(WebView2Vtable.CORE_ADD_NEW_WINDOW_REQUESTED, handlers.last().pointer, tokenSlot())

        // DocumentTitleChanged.
        handlers.add(
            ComObject(
                com.webtv.win32.Guid.parse("f5f2b923-953e-4042-9f95-f3a118e1afd4"),
                listOf(object : InvokeEventCallback {
                    override fun call(self: Pointer?, sender: Pointer?, args: Pointer?): Int {
                        // O `args` do handler é um `IUnknown*`: o título vem
                        // direto de `ICoreWebView2::get_DocumentTitle`.
                        val title = readWideString(core, WebView2Vtable.CORE_GET_DOCUMENT_TITLE)
                        if (!title.isNullOrBlank()) onTitleChanged?.invoke(title)
                        return HResult.S_OK
                    }
                })
            )
        )
        core.call(WebView2Vtable.CORE_ADD_DOCUMENT_TITLE_CHANGED, handlers.last().pointer, tokenSlot())

        // AcceleratorKeyPressed: ESC volta (como o "back" do Android).
        handlers.add(
            ComObject(
                WebView2Vtable.IID_ACCELERATOR_HANDLER,
                listOf(object : InvokeEventCallback {
                    override fun call(self: Pointer?, sender: Pointer?, args: Pointer?): Int {
                        if (args == null) return HResult.S_OK
                        val eventArgs = ComPtr(args)
                        val slot = com.sun.jna.Memory(Native.POINTER_SIZE.toLong())
                        eventArgs.call(WebView2Vtable.ACCELERATOR_GET_VIRTUAL_KEY, slot)
                        val key = slot.getInt(0)
                        try {
                            onAcceleratorKey?.invoke(key)
                        } catch (e: Throwable) {
                            WebTVLog.e("Main", "Falha ao tratar tecla: ${e.message}")
                        }
                        return HResult.S_OK
                    }
                })
            )
        )
        controller.call(WebView2Vtable.CTRL_ADD_ACCELERATOR_KEY, handlers.last().pointer, tokenSlot())
    }

    /** Slot para o `EventRegistrationToken` (o WebView2 preenche e ignora). */
    private fun tokenSlot(): com.sun.jna.Memory = com.sun.jna.Memory(8)

    /** Lê uma string wide de um out-param (`LPWSTR*`). */
    private fun readWideString(ptr: ComPtr, index: Int): String? {
        val slot = com.sun.jna.Memory(Native.POINTER_SIZE.toLong())
        val hr = ptr.call(index, slot)
        if (hr != HResult.S_OK) return null
        val value = slot.getPointer(0) ?: return null
        return try {
            value.getWideString(0)
        } finally {
            Win32.ole32.CoTaskMemFree(value)
        }
    }

    companion object {

        /**
         * Cria o ambiente e o controller do WebView2.
         *
         * @param parent janela pai (o webview é filho dela).
         * @param userDataFolder pasta de perfil do navegador.
         * @param browserArguments argumentos extras do Chromium
         *   (ex.: `--autoplay-policy=no-user-gesture-required`).
         */
        fun create(
            parent: HWND,
            userDataFolder: File,
            browserArguments: String,
            onReady: (WebView2Engine) -> Unit,
            onError: (String) -> Unit,
        ) {
            val loader = try {
                WebView2Loader.load()
            } catch (e: Throwable) {
                onError("WebView2Loader.dll indisponivel: ${e.message}")
                return
            }

            val options = if (System.getProperty("webtv.noOptions") == "true") {
                null
            } else {
                EnvironmentOptions(
                    browserArguments = browserArguments,
                    targetVersion = WebView2Runtime.detectVersion(),
                )
            }

            val environmentHandler = ComObject(
                WebView2Vtable.IID_ENV_CREATED_HANDLER,
                listOf(object : InvokeOneCallback {
                    override fun call(self: Pointer?, errorCode: Int, arg1: Pointer?): Int {
                        if (errorCode != HResult.S_OK || arg1 == null) {
                            onError("Ambiente WebView2 falhou (hr=0x${errorCode.toUInt().toString(16)})")
                            return HResult.S_OK
                        }
                        val environment = ComPtr(arg1)
                        // Mesma regra do controller: AddRef para manter o
                        // ambiente vivo depois do callback.
                        environment.call(1) // AddRef
                        createController(environment, parent, onReady, onError)
                        return HResult.S_OK
                    }
                })
            )

            val hr = loader.CreateCoreWebView2EnvironmentWithOptions(
                null,
                WString(userDataFolder.absolutePath),
                options?.comObject?.pointer,
                environmentHandler.pointer,
            )
            if (hr != HResult.S_OK) {
                onError("CreateCoreWebView2EnvironmentWithOptions falhou (hr=0x${hr.toUInt().toString(16)})")
            }        }

        private fun createController(
            environment: ComPtr,
            parent: HWND,
            onReady: (WebView2Engine) -> Unit,
            onError: (String) -> Unit,
        ) {
            val controllerHandler = ComObject(
                WebView2Vtable.IID_CONTROLLER_CREATED_HANDLER,
                listOf(object : InvokeOneCallback {
                    override fun call(self: Pointer?, errorCode: Int, arg1: Pointer?): Int {
                        if (errorCode != HResult.S_OK || arg1 == null) {
                            onError("Controller WebView2 falhou (hr=0x${errorCode.toUInt().toString(16)})")
                            return HResult.S_OK
                        }
                        val controller = ComPtr(arg1)
                        // O runtime entrega o controller com uma referência
                        // "emprestada": sem AddRef ele morre no fim do
                        // callback e o processo do navegador encerra junto.
                        controller.call(1) // AddRef
                        val coreSlot = com.sun.jna.Memory(Native.POINTER_SIZE.toLong())
                        val hr = controller.call(WebView2Vtable.CTRL_GET_CORE_WEBVIEW2, coreSlot)
                        if (hr != HResult.S_OK || coreSlot.getPointer(0) == null) {
                            onError("ICoreWebView2 indisponivel (hr=0x${hr.toUInt().toString(16)})")
                            return HResult.S_OK
                        }
                        val core = ComPtr(coreSlot.getPointer(0))
                        val settingsSlot = com.sun.jna.Memory(Native.POINTER_SIZE.toLong())
                        val hrSettings = core.call(WebView2Vtable.CORE_GET_SETTINGS, settingsSlot)
                        val settings = settingsSlot.getPointer(0)?.let { ComPtr(it) }
                        WebTVLog.d(
                            "Bridge",
                            "get_Settings hr=0x${hrSettings.toUInt().toString(16)} ptr=" +
                                com.sun.jna.Pointer.nativeValue(settingsSlot.getPointer(0)),
                        )

                        val engine = WebView2Engine(environment, controller, core, settings ?: ComPtr(Pointer.NULL))
                        // `IsWebMessageEnabled` e o que habilita o
                        // `window.chrome.webview.postMessage`: sem ele a
                        // pagina consegue chamar `postMessage` (sem erro)
                        // mas a mensagem e **descartada** silenciosamente
                        // e o Events API nunca chega ao Kotlin.
                        //
                        // O valor precisa ser **1** (o `TRUE` do Win32):
                        // passar -1 devolve `S_OK` mas nao liga a flag -
                        // o runtime so reconhece o valor 1.
                        fun putSetting(slot: Int, value: Int, name: String) {
                            val hr = settings?.call(slot, value) ?: HResult.E_POINTER
                            if (hr != HResult.S_OK) {
                                WebTVLog.e(
                                    "Bridge",
                                    "put_$name falhou (hr=0x${hr.toUInt().toString(16)})",
                                )
                            }
                        }
                        putSetting(WebView2Vtable.SETTINGS_PUT_IS_WEB_MESSAGE_ENABLED, 1, "IsWebMessageEnabled")
                        putSetting(WebView2Vtable.SETTINGS_PUT_IS_STATUS_BAR_ENABLED, 0, "IsStatusBarEnabled")
                        putSetting(WebView2Vtable.SETTINGS_PUT_ARE_DEV_TOOLS_ENABLED, 1, "AreDevToolsEnabled")
                        putSetting(WebView2Vtable.SETTINGS_PUT_ARE_DEFAULT_CONTEXT_MENUS_ENABLED, 0, "AreDefaultContextMenusEnabled")
                        // Leitura de confirmacao: sem isso nao da para saber
                        // se a flag ficou realmente ligada - e uma flag
                        // desligada derruba o Events API inteiro sem
                        // nenhum erro visivel.
                        settings?.let {
                            val readSlot = com.sun.jna.Memory(4L)
                            val hrRead = it.call(WebView2Vtable.SETTINGS_GET_IS_WEB_MESSAGE_ENABLED, readSlot)
                            val enabled = readSlot.getInt(0) != 0
                            if (hrRead != HResult.S_OK || !enabled) {
                                WebTVLog.e(
                                    "Bridge",
                                    "IsWebMessageEnabled NAO habilitada (hr=0x${hrRead.toUInt().toString(16)}) - " +
                                        "as mensagens da pagina serao descartadas",
                                )
                            } else {
                                WebTVLog.d("Bridge", "IsWebMessageEnabled habilitada")
                            }
                        }
                        if (System.getProperty("webtv.skipEvents") != "true") {
                            engine.wireEvents()
                        }
                        WebTVLog.i(
                            "Main",
                            "WebView2 pronto (Edge ${engine.browserVersion() ?: "?"}, browser pid=${engine.browserProcessId()})",
                        )
                        onReady(engine)
                        return HResult.S_OK
                    }
                })
            )
            val hr = environment.call(WebView2Vtable.ENV_CREATE_CONTROLLER, parent, controllerHandler.pointer)
            WebTVLog.d(
                "Main",
                "CreateCoreWebView2Controller -> hr=0x${hr.toUInt().toString(16)} " +
                    "(parent=${com.sun.jna.Pointer.nativeValue(parent.pointer)} " +
                    "isWindow=${Win32.user32.IsWindow(parent)} " +
                    "handler=${com.sun.jna.Pointer.nativeValue(controllerHandler.pointer)})",
            )
            if (hr != HResult.S_OK) {
                onError("CreateCoreWebView2Controller falhou (hr=0x${hr.toUInt().toString(16)})")
            }
        }
    }
}

/**
 * `ICoreWebView2EnvironmentOptions` - usado para passar argumentos extras do
 * Chromium (autoplay, user-agent, ...).
 *
 * ## Detalhe importante
 *
 * `TargetCompatibleBrowserVersion` **nao pode ser vazia**: o loader do
 * WebView2 responde `E_INVALIDARG` (0x80070057) quando ela vem vazia. O
 * valor correto e a versao do runtime instalada (detectada no registro).
 */
private class EnvironmentOptions(
    browserArguments: String,
    targetVersion: String?,
) {

    val comObject = ComObject(
        WebView2Vtable.IID_ENVIRONMENT_OPTIONS,
        listOf(
            // get_AdditionalBrowserArguments
            object : OutSlotCallback {
                override fun call(self: Pointer?, slot: Pointer?): Int {
                    slot?.setPointer(0, wideString(arguments))
                    return HResult.S_OK
                }
            },
            // put_AdditionalBrowserArguments
            object : InWideStringCallback {
                override fun call(self: Pointer?, value: Pointer?): Int {
                    arguments = value?.getWideString(0) ?: ""
                    return HResult.S_OK
                }
            },
            // get_Language
            object : OutSlotCallback {
                override fun call(self: Pointer?, slot: Pointer?): Int {
                    slot?.setPointer(0, wideString(language))
                    return HResult.S_OK
                }
            },
            // put_Language
            object : InWideStringCallback {
                override fun call(self: Pointer?, value: Pointer?): Int = HResult.S_OK
            },
            // get_TargetCompatibleBrowserVersion
            object : OutSlotCallback {
                override fun call(self: Pointer?, slot: Pointer?): Int {
                    slot?.setPointer(0, wideString(version))
                    return HResult.S_OK
                }
            },
            // put_TargetCompatibleBrowserVersion
            object : InWideStringCallback {
                override fun call(self: Pointer?, value: Pointer?): Int = HResult.S_OK
            },
            // get_AllowSingleSignOnUsingOSPrimaryAccount
            object : OutSlotCallback {
                override fun call(self: Pointer?, slot: Pointer?): Int {
                    slot?.setInt(0, 0)
                    return HResult.S_OK
                }
            },
            // put_AllowSingleSignOnUsingOSPrimaryAccount
            object : InIntCallback {
                override fun call(self: Pointer?, value: Int): Int = HResult.S_OK
            },
        )
    )

    @Volatile
    private var arguments: String = browserArguments

    /** Idioma do navegador (vazio = usa o do sistema). */
    @Volatile
    private var language: String = ""

    /** Versao do runtime instalada (obrigatoria quando ha options object). */
    @Volatile
    private var version: String = targetVersion ?: ""

    /** Aloca uma string wide com `CoTaskMemAlloc` (exigência do COM). */
    private fun wideString(value: String): Pointer? {
        val bytes = (value.length + 1) * 2
        val memory = Win32.ole32.CoTaskMemAlloc(bytes) ?: return null
        memory.setWideString(0, value)
        return memory
    }
}

/** Assinatura exportada pelo `WebView2Loader.dll`. */
interface WebView2LoaderApi : StdCallLibrary {
    fun CreateCoreWebView2EnvironmentWithOptions(
        browserExecutableFolder: WString?,
        userDataFolder: WString?,
        environmentOptions: Pointer?,
        environmentCreatedHandler: Pointer?,
    ): Int
}

/** Carrega o `WebView2Loader.dll` (extraído do jar para uma pasta temporária). */
object WebView2Loader {

    @Volatile
    private var api: WebView2LoaderApi? = null

    /** Carrega (uma vez) e devolve a API do loader. */
    fun load(): WebView2LoaderApi {
        api?.let { return it }
        synchronized(this) {
            api?.let { return it }
            val dll = extract()
            val loaded = Native.load(dll.absolutePath, WebView2LoaderApi::class.java)
            api = loaded
            return loaded
        }
    }

    /** Extrai a DLL dos recursos do jar para uma pasta temporária. */
    private fun extract(): File {
        val resource = "/win-x64/WebView2Loader.dll"
        val stream = WebView2Loader::class.java.getResourceAsStream(resource)
            ?: throw IllegalStateException("WebView2Loader.dll nao encontrado no classpath ($resource)")
        val dir = File(System.getProperty("java.io.tmpdir"), "webtv-webview2")
        dir.mkdirs()
        val target = File(dir, "WebView2Loader.dll")
        if (!target.exists() || target.length() == 0L) {
            stream.use { input -> target.outputStream().use { input.copyTo(it) } }
        } else {
            stream.close()
        }
        return target
    }
}
