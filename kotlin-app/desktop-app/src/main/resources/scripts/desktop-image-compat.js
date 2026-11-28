/**
 * WebTV Desktop — Compatibilidade de imagens
 *
 * O WebKit do JavaFX não decodifica WebP/AVIF (verificado em runtime:
 * naturalWidth=0 para .webp, enquanto .png decodifica normalmente).
 *
 * Como o JavaFX não expõe interceptação de requests, o desktop sobe um
 * servidor HTTP local que serve as imagens já convertidas para PNG. Este
 * shim reescreve o `src` das imagens incompatíveis para esse servidor.
 *
 * ## Detalhe crítico: ordem das operações
 *
 * O WebKit do JavaFX segura um lock de rede do processo enquanto aguarda
 * sub-recursos. Por isso:
 *
 *  1. O shim pede ao Kotlin o mapeamento da URL original para a URL local
 *     (o Kotlin agenda o download/transcodificação em thread dedicada).
 *  2. O `src` só é reescrito depois — mas a primeira resposta do servidor
 *     pode ser um PNG 1x1 provisório enquanto o download acontece.
 *  3. O shim re-tenta a carga até a imagem real chegar.
 *
 * ## Document-start: por que a URL vai na query
 *
 * No desktop o shim e injetado **inline no HTML** (servido pelo
 * `DesktopAppServer`), ou seja, roda antes do bundle e antes do bridge Java
 * existir na pagina. Por isso a URL local e montada sem o bridge:
 *
 *     http://127.0.0.1:<porta>/img?u=<url original codificada>
 *
 * O bridge continua como fallback para o caso do shim ser injetado por
 * `executeScript` (sem a base embutida).
 *
 * Idempotente: marker __webtv_img_compat.
 */
(function () {
  'use strict';

  if (window['__webtv_img_compat']) return;
  window['__webtv_img_compat'] = true;

  // A base vem embutida no shim (template do DesktopAppServer). O placeholder
  // continua aqui quando o shim e injetado por `executeScript`.
  var EMBEDDED_BASE = '__WEBTV_IMAGE_PROXY_BASE__';
  var LOCAL_PREFIX =
    EMBEDDED_BASE.indexOf('__WEBTV_') === 0 ? null : EMBEDDED_BASE;
  var NEEDS_FIX = /\.(webp|avif)(\?|#|$)/i;
  var mapped = {};
  var pendingRewrites = [];

  function needsFix(url) {
    if (!url) return false;
    // Só reescreve URLs http(s) — data: e blob: já são nativas.
    if (!/^https?:\/\//i.test(url)) return false;
    var path = url.split('?')[0].split('#')[0];
    return NEEDS_FIX.test(path);
  }

  /** Descobre o prefixo do servidor local via o bridge. */
  function ensurePrefix(callback) {
    if (LOCAL_PREFIX) {
      callback(LOCAL_PREFIX);
      return;
    }
    try {
      if (window.WebTVBridge && window.WebTVBridge.onImageProxyBase) {
        var base = window.WebTVBridge.onImageProxyBase();
        if (base) {
          LOCAL_PREFIX = base;
          callback(LOCAL_PREFIX);
          return;
        }
      }
    } catch (e) {}
    callback(null);
  }

  function requestMapping(url, callback) {
    // Caminho sem bridge: a base embutida basta - a URL original vai na query.
    if (LOCAL_PREFIX) {
      callback(LOCAL_PREFIX + '?u=' + encodeURIComponent(url));
      return;
    }
    ensurePrefix(function (prefix) {
      if (!prefix) {
        callback(null);
        return;
      }
      if (mapped[url]) {
        callback(mapped[url]);
        return;
      }
      try {
        if (window.WebTVBridge && window.WebTVBridge.onImageProxyMap) {
          var local = window.WebTVBridge.onImageProxyMap(url);
          if (local) {
            mapped[url] = local;
            callback(local);
            return;
          }
        }
      } catch (e) {}
      callback(null);
    });
  }

  /** Aplica a URL local no elemento, ou enfileira se o mapeamento não chegou. */
  function applyTo(el, url) {
    requestMapping(url, function (local) {
      if (!local) {
        pendingRewrites.push({ el: el, url: url });
        return;
      }
      try {
        if (!el.getAttribute('src') || el.getAttribute('src').indexOf('127.0.0.1') === -1) {
          el.setAttribute('src', local);
        }
      } catch (e) {}
    });
  }

  function fixElement(el) {
    if (!el || el.tagName !== 'IMG') return;
    var src = el.getAttribute('src');
    if (!src) return;
    if (src.indexOf('127.0.0.1') >= 0) return;
    if (!needsFix(src)) return;
    applyTo(el, src);
  }

  function fixAll() {
    try {
      var imgs = document.getElementsByTagName('img');
      for (var i = 0; i < imgs.length; i++) {
        fixElement(imgs[i]);
      }
    } catch (e) {}
  }

  function flushPending() {
    if (!pendingRewrites.length) return;
    var queue = pendingRewrites.slice();
    pendingRewrites.length = 0;
    for (var i = 0; i < queue.length; i++) {
      applyTo(queue[i].el, queue[i].url);
    }
  }

  // Patch do setter de src para pegar imagens criadas dinamicamente
  // (alguns caminhos do React definem a property em vez do atributo).
  try {
    var proto = window.HTMLImageElement && window.HTMLImageElement.prototype;
    if (proto && !proto.__webtvPatched) {
      var desc = Object.getOwnPropertyDescriptor(proto, 'src');
      if (desc && desc.set) {
        Object.defineProperty(proto, 'src', {
          configurable: true,
          enumerable: desc.enumerable,
          get: desc.get,
          set: function (value) {
            if (needsFix(value)) {
              // Preserva o valor original para o applyTo usar.
              var self = this;
              requestMapping(value, function (local) {
                if (local) desc.set.call(self, local);
                else desc.set.call(self, value);
              });
              return;
            }
            desc.set.call(this, value);
          }
        });
        proto.__webtvPatched = true;
      }
    }
  } catch (e) {}

  // Observa inserções no DOM (cards do React criados após o mount)
  try {
    var observer = new MutationObserver(function (mutations) {
      for (var i = 0; i < mutations.length; i++) {
        var added = mutations[i].addedNodes;
        for (var j = 0; j < added.length; j++) {
          var node = added[j];
          if (!node) continue;
          if (node.tagName === 'IMG') {
            fixElement(node);
          } else if (node.getElementsByTagName) {
            var nested = node.getElementsByTagName('img');
            for (var k = 0; k < nested.length; k++) {
              fixElement(nested[k]);
            }
          }
        }
      }
    });
    observer.observe(document.documentElement, { childList: true, subtree: true });
    window['__webtv_img_observer'] = observer;
  } catch (e) {}

  // Rede de segurança: se a imagem falhar mesmo assim, usa o placeholder
  // SVG do placehold.co (o WebKit decodifica SVG — confirmado em runtime).
  try {
    document.addEventListener(
      'error',
      function (event) {
        var target = event.target;
        if (!target || target.tagName !== 'IMG') return;
        var src = target.getAttribute('src') || '';
        if (src.indexOf('127.0.0.1') < 0) return;

        // O servidor pode ainda estar baixando a imagem — tentamos de novo.
        var attempt = parseInt(target.getAttribute('data-webtv-attempts') || '0', 10);
        if (attempt < 10) {
          target.setAttribute('data-webtv-attempts', String(attempt + 1));
          setTimeout(function () {
            var current = target.getAttribute('src') || '';
            target.setAttribute('src', current + (current.indexOf('#') >= 0 ? '' : '#r' + attempt));
          }, 400 * (attempt + 1));
          return;
        }

        if (target.getAttribute('data-webtv-fallback')) return;
        target.setAttribute('data-webtv-fallback', '1');
        var title = target.getAttribute('alt') || '';
        target.setAttribute(
          'src',
          'https://placehold.co/300x200/1e1e1e/3b82f6?text=' + encodeURIComponent(title)
        );
      },
      true
    );
  } catch (e) {}

  // Aplica assim que o DOM existir
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', fixAll);
  } else {
    fixAll();
  }

  // Reprocessa a fila quando o mapeamento ficar disponível
  var tries = 0;
  var retry = setInterval(function () {
    flushPending();
    if (!pendingRewrites.length || ++tries > 40) clearInterval(retry);
  }, 150);
})();
