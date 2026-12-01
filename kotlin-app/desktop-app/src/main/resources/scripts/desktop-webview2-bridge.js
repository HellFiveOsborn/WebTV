/*
 * WebTV Desktop - bridge JavaScript -> Kotlin no WebView2.
 *
 * O WebView2 não injeta objetos Java na página (ao contrário do
 * `addJavascriptInterface` do Android). O canal oficial é
 * `window.chrome.webview.postMessage(json)`, que chega no host pelo evento
 * `WebMessageReceived`.
 *
 * Este shim recria o **mesmo contrato** do app Android
 * (`window.WebTVBridge.onXxx(payload)`), então o frontend v2 não muda
 * nada: ele continua chamando `window.WebTVBridge.onChannelClicked(...)`.
 *
 * Roda no document-start (AddScriptToExecuteOnDocumentCreated), antes de
 * qualquer script da página.
 */
(function () {
  'use strict';

  if (window.__webtvWebView2Bridge) return;
  window.__webtvWebView2Bridge = true;

  function post(method, payload) {
    try {
      var webview = window.chrome && window.chrome.webview;
      if (!webview) return false;
      var message = JSON.stringify({
        method: method,
        payload: payload === undefined ? '' : payload
      });
      // `postMessageAsJson` entrega o JSON **cru** no
      // `WebMessageAsJson` do host. O `postMessage(string)` (fallback
      // para runtimes antigos) entrega o JSON codificado duas vezes
      // (`"{\"method\":...}"`), que o host sabe desembrulhar.
      if (typeof webview.postMessageAsJson === 'function') {
        webview.postMessageAsJson(message);
      } else {
        webview.postMessage(message);
      }
      return true;
    } catch (e) {}
    return false;
  }

  var methods = [
    'onAppLoaded',
    'onAppReloaded',
    'onChannelClicked',
    'onPlayerOpened',
    'onPlayerClosed',
    'onPlayerError',
    'onChannelClosed',
    'onScriptsPreloaded',
    'onScriptsLoaded',
    'onScriptRetrieved',
    'onSearchChanged',
    'onCategoryChanged',
    'onFocusChanged',
    'onNavigatedHome'
  ];

  var bridge = {};
  methods.forEach(function (name) {
    bridge[name] = function (payload) {
      post(name, payload);
    };
  });

  bridge.onListenersReady = function () {
    post('onListenersReady', '');
  };

  /*
   * Pareamento: os metodos DEVOLVEM resposta (o Android retorna o JSON
   * na chamada; aqui o canal e assincrono, entao devolvemos uma
   * Promise e o host a resolve por `__webtvPairResolve`).
   *
   * O frontend aguenta os dois: ele faz `await` do resultado, e
   * `await` de um valor que ja e uma string resolve na hora.
   */
  var pairPending = {};
  var pairSeq = 0;

  function postPair(method, args) {
    return new Promise(function (resolve) {
      var id = 'p' + ++pairSeq;
      pairPending[id] = resolve;
      post(method + '|' + id + '|' + JSON.stringify(args || []));
    });
  }

  [
    'pairGetCode',
    'pairGetDevices',
    'pairConnect',
    'pairRemove',
    'pairTransmit'
  ].forEach(function (name) {
    bridge[name] = function () {
      var args = Array.prototype.slice.call(arguments);
      return postPair(name, args);
    };
  });

  // O host chama isto quando a resposta esta pronta.
  window.__webtvPairResolve = function (id, json) {
    var resolve = pairPending[id];
    if (!resolve) return;
    delete pairPending[id];
    resolve(json);
  };

  window.WebTVBridge = bridge;
})();
