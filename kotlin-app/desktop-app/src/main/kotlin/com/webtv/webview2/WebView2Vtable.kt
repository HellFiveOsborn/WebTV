package com.webtv.webview2

/**
 * Índices de vtable das interfaces do WebView2.
 *
 * Fonte: header oficial `WebView2.h` (SDK 1.0.4370.26), extraído com
 * `tools/parse_webview2_header.py` + `tools/dump_webview2_methods.py`.
 *
 * `IUnknown` ocupa os slots 0..2 (`QueryInterface`, `AddRef`, `Release`),
 * então o **primeiro método da interface é o slot 3**.
 */
object WebView2Vtable {

    // ICoreWebView2Environment
    const val ENV_CREATE_CONTROLLER = 3

    // ICoreWebView2Controller
    const val CTRL_PUT_IS_VISIBLE = 4
    const val CTRL_PUT_BOUNDS = 6
    const val CTRL_ADD_ACCELERATOR_KEY = 19
    const val CTRL_NOTIFY_PARENT_POSITION = 23
    const val CTRL_CLOSE = 24
    const val CTRL_GET_CORE_WEBVIEW2 = 25

    // ICoreWebView2
    const val CORE_GET_SETTINGS = 3
    const val CORE_GET_SOURCE = 4
    const val CORE_NAVIGATE = 5
    const val CORE_ADD_NAVIGATION_STARTING = 7
    const val CORE_ADD_SOURCE_CHANGED = 11
    const val CORE_ADD_NAVIGATION_COMPLETED = 15
    const val CORE_ADD_SCRIPT_ON_DOCUMENT_CREATED = 27
    const val CORE_REMOVE_SCRIPT_ON_DOCUMENT_CREATED = 28
    const val CORE_EXECUTE_SCRIPT = 29
    const val CORE_RELOAD = 31
    const val CORE_POST_WEB_MESSAGE_AS_JSON = 32
    const val CORE_ADD_WEB_MESSAGE_RECEIVED = 34
    const val CORE_GET_BROWSER_PROCESS_ID = 37
    const val CORE_GET_CAN_GO_BACK = 38
    const val CORE_GO_BACK = 40
    const val CORE_ADD_NEW_WINDOW_REQUESTED = 44
    const val CORE_ADD_DOCUMENT_TITLE_CHANGED = 46
    const val CORE_GET_DOCUMENT_TITLE = 48

    // ICoreWebView2Settings
    const val SETTINGS_GET_IS_SCRIPT_ENABLED = 3
    const val SETTINGS_PUT_IS_SCRIPT_ENABLED = 4
    const val SETTINGS_GET_IS_WEB_MESSAGE_ENABLED = 5
    const val SETTINGS_PUT_IS_WEB_MESSAGE_ENABLED = 6
    const val SETTINGS_GET_ARE_DEFAULT_SCRIPT_DIALOGS_ENABLED = 7
    const val SETTINGS_PUT_ARE_DEFAULT_SCRIPT_DIALOGS_ENABLED = 8
    const val SETTINGS_GET_IS_STATUS_BAR_ENABLED = 9
    const val SETTINGS_PUT_IS_STATUS_BAR_ENABLED = 10
    const val SETTINGS_GET_ARE_DEV_TOOLS_ENABLED = 11
    const val SETTINGS_PUT_ARE_DEV_TOOLS_ENABLED = 12
    const val SETTINGS_GET_ARE_DEFAULT_CONTEXT_MENUS_ENABLED = 13
    const val SETTINGS_PUT_ARE_DEFAULT_CONTEXT_MENUS_ENABLED = 14

    // ICoreWebView2NavigationStartingEventArgs
    const val NAV_STARTING_GET_URI = 3
    const val NAV_STARTING_GET_IS_USER_INITIATED = 4
    const val NAV_STARTING_PUT_CANCEL = 8

    // ICoreWebView2NavigationCompletedEventArgs
    const val NAV_COMPLETED_GET_IS_SUCCESS = 3
    const val NAV_COMPLETED_GET_WEB_ERROR_STATUS = 4

    // ICoreWebView2WebMessageReceivedEventArgs
    const val WEB_MESSAGE_GET_SOURCE = 3
    const val WEB_MESSAGE_GET_AS_JSON = 4

    // ICoreWebView2NewWindowRequestedEventArgs
    const val NEW_WINDOW_GET_URI = 3
    const val NEW_WINDOW_PUT_HANDLED = 6

    // ICoreWebView2AcceleratorKeyPressedEventArgs
    const val ACCELERATOR_GET_VIRTUAL_KEY = 4
    const val ACCELERATOR_PUT_HANDLED = 8

    // ICoreWebView2EnvironmentOptions
    const val ENV_OPTIONS_GET_ADDITIONAL_BROWSER_ARGUMENTS = 3
    const val ENV_OPTIONS_PUT_ADDITIONAL_BROWSER_ARGUMENTS = 4
    const val ENV_OPTIONS_GET_LANGUAGE = 5
    const val ENV_OPTIONS_PUT_LANGUAGE = 6
    const val ENV_OPTIONS_GET_TARGET_COMPATIBLE_BROWSER_VERSION = 7
    const val ENV_OPTIONS_PUT_TARGET_COMPATIBLE_BROWSER_VERSION = 8
    const val ENV_OPTIONS_GET_ALLOW_SINGLE_SIGN_ON = 9
    const val ENV_OPTIONS_PUT_ALLOW_SINGLE_SIGN_ON = 10

    // IIDs
    val IID_ENVIRONMENT = com.webtv.win32.Guid.parse("b96d755e-0319-4e92-a296-23436f46a1fc")
    val IID_ENVIRONMENT_OPTIONS = com.webtv.win32.Guid.parse("2fde08a8-1e9a-4766-8c05-95a9ceb9d1c5")
    val IID_CORE_WEBVIEW2 = com.webtv.win32.Guid.parse("76eceacb-0462-4d94-ac83-423a6793775e")
    val IID_CONTROLLER = com.webtv.win32.Guid.parse("4d00c0d1-9434-4eb6-8078-8697a560334f")
    val IID_SETTINGS = com.webtv.win32.Guid.parse("e562e4f0-d7fa-43ac-8d71-c05150499f00")
    val IID_ENV_CREATED_HANDLER = com.webtv.win32.Guid.parse("4e8a3389-c9d8-4bd2-b6b5-124fee6cc14d")
    val IID_CONTROLLER_CREATED_HANDLER = com.webtv.win32.Guid.parse("6c4819f3-c9b7-4260-8127-c9f5bde7f68c")
    val IID_NAVIGATION_STARTING_HANDLER = com.webtv.win32.Guid.parse("9adbe429-f36d-432b-9ddc-f8881fbd76e3")
    val IID_NAVIGATION_COMPLETED_HANDLER = com.webtv.win32.Guid.parse("d33a35bf-1c49-4f98-93ab-006e0533fe1c")
    val IID_WEB_MESSAGE_HANDLER = com.webtv.win32.Guid.parse("57213f19-00e6-49fa-8e07-898ea01ecbd2")
    val IID_NEW_WINDOW_HANDLER = com.webtv.win32.Guid.parse("d4c185fe-c81c-4989-97af-2d3fa7ab5651")
    val IID_ACCELERATOR_HANDLER = com.webtv.win32.Guid.parse("b29c7e28-fa79-41a8-8e44-65811c76dcb2")
    val IID_EXECUTE_SCRIPT_HANDLER = com.webtv.win32.Guid.parse("49511172-cc67-4bca-9923-137112f4c4cc")
    val IID_ADD_SCRIPT_HANDLER = com.webtv.win32.Guid.parse("b99369f3-9b11-47b5-bc6f-8e7895fcea17")
}
