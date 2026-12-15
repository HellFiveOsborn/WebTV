/**
 * WebTV — rdcanais.cc / embedzaum.st (v2)
 *
 * Substitui o player pesado (Clappr + p2p-media-loader) por um <video>
 * único controlado por Hls.js.
 *
 * ## Por que este script é diferente do rdcanais-replace-content.js
 *
 * O catálogo v2 abre `https://rdcanais.cc/<slug>` (ou `embedzaum.st/<slug>`),
 * que NÃO contém o stream: a página cria um iframe para
 * `https://temperosdatia.site/tv/<slug>.html` (ou
 * `https://mastruzcomleite.site/play/c_<hash>.html`).
 *
 * O HTML do player só é servido quando a requisição vem do parent
 * (`Referer: https://rdcanais.cc/` + `Sec-Fetch-Dest: iframe`). Um
 * top-level load recebe 403. Além disso, o iframe é cross-origin: o
 * script injetado no parent não consegue ler `#player[data-c]`.
 *
 * Por isso o script roda em DOIS lugares:
 *
 *   1. Parent (`rdcanais.cc` / `embedzaum.st`), injetado pelo app no
 *      `onPageFinished`: encontra o iframe do player, deixa-o fullscreen,
 *      retransmite os eventos do iframe para o app e expõe
 *      `window.WebTV.player.*` como proxy.
 *
 *   2. Iframe do player (`temperosdatia.site` / `mastruzcomleite.site`),
 *      injetado pelo app em DOCUMENT-START via
 *      `WebViewCompat.addDocumentStartJavaScript`: captura o `data-c`
 *      ANTES do script deferred do player removê-lo, remove os scripts
 *      do player (Clappr/P2P) e monta o Hls.js no lugar.
 *
 * O `data-c` é: string reversa -> base64 -> JSON, com um offset de 0..8
 * caracteres antes do JSON. O JSON tem `u` (URLs do m3u8), `s`, `t`,
 * `a` (hosts autorizados) e `tr` (trackers).
 *
 * ## Players novos (genérico)
 *
 * O site alterna entre players diferentes por canal. Além do legado
 * Clappr (`data-c`), o parent `rdcanais.pro` embute iframes de outros
 * players, sem `data-c` nenhum:
 *   - JWPlayer (`queijoquente.click`): setup inline com
 *     `file:".../playlist_nova-a.m3u8?sjwt=..."`;
 *   - Bitmovin (`caldodecana.fun`): config ofuscada em runtime,
 *     manifesto **DASH** (`.mpd`) via rede.
 *
 * Mapeamento de tipo por host (`PLAYER_TYPES`): `legacy` (Clappr com
 * data-c), `jw` (JWPlayer/HLS) e `bitmovin` (Bitmovin/DASH). Em host
 * rotativo desconhecido o tipo é detectado pela assinatura (data-c,
 * lib do JW, lib/video do Bitmovin) — ver `detectPlayerType()`.
 * Para esses, o branch do player usa a captura genérica
 * (`installGenericCapture`): observa fetch/XHR, a API do JW
 * (`getPlaylist`), as performance entries e os scripts inline,
 * ranqueia o manifesto (raiz/master > variante) e toca com Hls.js
 * (`.m3u8`) ou dash.js (`.mpd`). O parent continua o mesmo: encontra
 * o iframe fullscreen e retransmite eventos/aposta.
 *
 * ## Contrato
 *
 * - Eventos: `player:ready`, `player:loaded`, `player:play`, `player:pause`,
 *   `player:timeupdate`, `player:volume:changed`, `player:error`, etc.
 * - API: `window.WebTV.player.{play,pause,stop,seek,rewind,forward,
 *   volumeUp,volumeDown,mute,unmute,fullscreen,getStatus,reload,quality}`
 * - Nada de `eval`, `new Function` ou `document.write`.
 */
(function () {
  'use strict';

  console.log('[WebTV rdcanais v2] SCRIPT START hostname=' + location.hostname + ' href=' + location.href);

  var SCRIPT_VERSION = '2.4.0';
  var MARKER = '__webtv_rdcanais_v2';
  var VIDEO_ID = 'webtv-rdcanais-video';
  var CAPTURE_TIMEOUT_MS = 20000;
  /**
   * Janela de espera do player legado em host desconhecido.
   *
   * O player legítimo (`#player[data-c]`) aparece logo no início do
   * parse. 15s é folgado: se não aparecer, a página não é o player
   * legado e o script fica em silêncio.
   */
  var LEGACY_WATCH_TIMEOUT_MS = 15000;

  function log() {
    var args = Array.prototype.slice.call(arguments);
    args.unshift('[WebTV rdcanais v2]');
    console.log.apply(console, args);
  }
  var IFRAME_TIMEOUT_MS = 20000;
  var HLS_CDNS = [
    'https://cdn.jsdelivr.net/npm/hls.js@1.5.13/dist/hls.min.js',
    'https://unpkg.com/hls.js@1.5.13/dist/hls.min.js',
    'https://cdnjs.cloudflare.com/ajax/libs/hls.js/1.5.13/hls.min.js'
  ];
  var DASH_CDNS = [
    'https://cdn.jsdelivr.net/npm/dashjs@4.7.4/dist/dash.all.min.js',
    'https://unpkg.com/dashjs@4.7.4/dist/dash.all.min.js'
  ];

  /**
   * Hosts do player legado (iframe com `#player[data-c]`).
   *
   * ## Atenção: o rdcanais ROTACIONA esse domínio
   *
   * Além destes dois, o site usa hosts como `queijoquente.click`. Por isso
   * a lista **não** é a única forma de reconhecer o player: o branch do
   * player também é ativado pela **assinatura no DOM** (`#player[data-c]`),
   * que é estável entre as rotações. Ver `watchLegacyPlayer()`.
   */
  /**
   * Tipo de player por host do iframe.
   *
   *  - `legacy`: Clappr com `#player[data-c]` (stream HLS no data-c);
   *  - `jw`: JWPlayer com manifesto HLS embutido/rede (ex.: `playlist_nova`);
   *  - `bitmovin`: Bitmovin com manifesto DASH (`.mpd`, ex.: `cenc.mpd`).
   *
   * O host do player ROTACIONA: esta tabela é o caso conhecido, mas o
   * tipo também é detectado pela assinatura da página em host
   * desconhecido (`detectPlayerType`) — sem ela, cada rotação de
   * domínio quebraria a injeção.
   */
  var PLAYER_TYPES = {
    'temperosdatia.site': 'legacy',
    'mastruzcomleite.site': 'legacy',
    'queijoquente.click': 'jw',
    'caldodecana.fun': 'bitmovin'
  };

  var PLAYER_HOSTS = {};
  for (var PLAYER_HOST_NAME in PLAYER_TYPES) PLAYER_HOSTS[PLAYER_HOST_NAME] = true;

  function playerTypeForHost(host) {
    return PLAYER_TYPES[host] || null;
  }

  /**
   * Hosts de anúncio/redirecionamento.
   *
   * O parent (`rdcanais.cc`) embute o player **e** iframes de anúncio
   * (ex.: `#lt_3p_3825`). Eles nunca são o player - e, como o host do
   * player rotaciona, eles são differentiated pela área: o player ocupa
   * a tela inteira e o banner de anúncio é pequeno.
   */
  var AD_HOSTS = {
    'ay267.com': true,
    'www.ay267.com': true,
    'pyppo.com': true,
    'www.pyppo.com': true,
    'gfdkgdfkg.space': true,
    'www.gfdkgdfkg.space': true,
    'deo.shopeemobile.com': true
  };

  var PARENT_HOSTS = {
    'rdcanais.cc': true,
    'embedzaum.st': true,
    'www.rdcanais.cc': true,
    'www.embedzaum.st': true,
    'rdcanais.pro': true,
    'www.rdcanais.pro': true,
    // Domínios de redirecionamento de anúncio (intercepta antes do landing)
    'ay267.com': true,
    'www.ay267.com': true,
    'pyppo.com': true,
    'www.pyppo.com': true,
    'gfdkgdfkg.space': true,
    'www.gfdkgdfkg.space': true,
    'deo.shopeemobile.com': true
  };

  // ─── Helpers comuns ──────────────────────────────────────────────

  function log() {
    try {
      var args = Array.prototype.slice.call(arguments);
      args.unshift('[WebTV rdcanais v2]');
      console.log.apply(console, args);
    } catch (e) {}
  }

  function now() {
    return Date.now();
  }

  function hostOf(url) {
    try {
      return new URL(url, location.href).hostname.replace(/^www\./i, '').toLowerCase();
    } catch (e) {
      return '';
    }
  }

  /**
   * Slug do canal derivado da URL do player.
   *
   * Só serve de fallback para a faixa de info: o host do player rotaciona e
   * a URL pode ser `.../tv/<slug>.html` ou `.../play/c_<hash>.html` (esse
   * último não é o slug do canal). Nome e logo de verdade vêm de
   * `window.__webtv_channel_info` - ver `channelInfo()` no branch do player.
   */
  function slugFromLocation() {
    var parts = (location.pathname || '').split('/');
    var last = (parts[parts.length - 1] || '').toLowerCase().replace(/\.html?$/i, '');
    return last;
  }

  /**
   * Decodifica o `data-c`: reverso -> base64 -> JSON.
   *
   * O site varia o offset (0..8) e o conteúdo é UTF-8. Tentamos todos
   * os offsets e ficamos com o primeiro JSON que tenha `u[]`.
   */
  function decodeDataC(raw) {
    if (!raw || typeof raw !== 'string') return null;
    var rev = raw.split('').reverse().join('');
    for (var off = 0; off <= 8; off++) {
      try {
        var bin = atob(rev.slice(off));
        var text;
        if (typeof TextDecoder !== 'undefined') {
          var bytes = new Uint8Array(bin.length);
          for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
          text = new TextDecoder('utf-8').decode(bytes);
        } else {
          text = decodeURIComponent(escape(bin));
        }
        var start = text.indexOf('{');
        if (start < 0) continue;
        var end = text.lastIndexOf('}');
        if (end <= start) continue;
        var json = JSON.parse(text.slice(start, end + 1));
        if (json && json.u && json.u.length) return json;
      } catch (e) {}
    }
    return null;
  }

  function isLive(video) {
    if (!video) return true;
    var d = video.duration;
    return !d || !isFinite(d) || d === Infinity || d > 86400;
  }

  function getHlsConfig() {
    // Config otimizada para Android TV 1.5 GB RAM (AGENTS.md).
    return {
      enableWorker: true,
      lowLatencyMode: false,
      backBufferLength: 30,
      maxBufferLength: 20,
      maxMaxBufferLength: 60,
      maxBufferSize: 30 * 1000 * 1000,
      liveSyncDurationCount: 3,
      liveMaxLatencyDurationCount: 6,
      capLevelToPlayerSize: true,
      startLevel: -1,
      fragLoadingMaxRetry: 3,
      levelLoadingMaxRetry: 3,
      manifestLoadingMaxRetry: 3,
      abrEwmaDefaultEstimate: 5000000,
      abrBandwidthFactor: 0.7,
      enableSoftwareAES: false
    };
  }

  function loadScriptOnce(url, timeoutMs, done) {
    var finished = false;
    var script = document.createElement('script');
    var timer = setTimeout(function () {
      if (finished) return;
      finished = true;
      cleanup();
      done(false);
    }, timeoutMs);

    function cleanup() {
      clearTimeout(timer);
      script.onload = null;
      script.onerror = null;
    }

    script.src = url;
    script.async = true;
    script.setAttribute('data-webtv-keep', '1');
    script.onload = function () {
      if (finished) return;
      finished = true;
      cleanup();
      done(true);
    };
    script.onerror = function () {
      if (finished) return;
      finished = true;
      cleanup();
      try {
        if (script.parentNode) script.parentNode.removeChild(script);
      } catch (e) {}
      done(false);
    };
    (document.head || document.documentElement).appendChild(script);
  }

  function createHlsLoader() {
    var HlsCtor = null;
    return function loadHls(done) {
      if (HlsCtor) {
        done(HlsCtor);
        return;
      }
      if (window.Hls) {
        HlsCtor = window.Hls;
        done(HlsCtor);
        return;
      }
      var index = 0;
      function next() {
        if (index >= HLS_CDNS.length) {
          done(null);
          return;
        }
        var url = HLS_CDNS[index++];
        loadScriptOnce(url, 12000, function (ok) {
          if (ok && window.Hls) {
            HlsCtor = window.Hls;
            done(HlsCtor);
          } else {
            next();
          }
        });
      }
      next();
    };
  }

  function createDashLoader() {
    var loaded = false;
    return function loadDash(done) {
      if (loaded && window.dashjs) {
        done(true);
        return;
      }
      var index = 0;
      function next() {
        if (index >= DASH_CDNS.length) {
          done(false);
          return;
        }
        var url = DASH_CDNS[index++];
        loadScriptOnce(url, 12000, function (ok) {
          if (ok && window.dashjs) {
            loaded = true;
            done(true);
          } else {
            next();
          }
        });
      }
      next();
    };
  }

  function throttle(fn, ms) {
    var last = 0;
    var timer = null;
    return function () {
      var self = this;
      var args = arguments;
      var t = now();
      if (t - last >= ms) {
        last = t;
        fn.apply(self, args);
      } else {
        clearTimeout(timer);
        timer = setTimeout(function () {
          last = now();
          fn.apply(self, args);
        }, ms - (t - last));
      }
    };
  }

  /**
   * Executa `fn` quando o documento estiver pronto.
   *
   * Compartilhado entre os dois branches (parent e player): no
   * document-start o `documentElement` pode ainda nao existir, e varias
   * operacoes do parent (instalar o click shield, por exemplo) dependem
   * dele.
   */
  function whenDocumentReady(fn) {
    var called = false;
    function run() {
      if (called) return;
      called = true;
      fn();
    }
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', run, { once: true });
      // Segurança: se o DOMContentLoaded não vier (documento trocado
      // no meio do parse), monta de qualquer forma.
      setTimeout(run, 3000);
    } else {
      run();
    }
  }

  /**
   * Escudo anti-reload (`location.reload/assign/replace`, `history.go(0)`).
   *
   * Por que: quando tomamos o player (DOM destruído, rede do original
   * bloqueada), o handler de erro do player do site (Bitmovin no bis,
   * JW em outros casos) recarrega a página — inclusive o topo via
   * `top.location.reload()`. Isso criava um loop: captura -> takeover
   * -> reload -> captura... e o player original voltava a dominar a
   * tela ("injeção não funcionou").
   *
   * O patch é no `Location.prototype` (a tentativa anterior no objeto
   * `window.location` falhava: as props são do protótipo). Instalado
   * no document-start, antes dos scripts do site cachearem a referência
   * original. Só bloqueia DEPOIS da tomada (`__webtv_block_nav`), e o
   * nosso próprio reload de renovação de token desativa o escudo antes
   * de recarregar.
   */
  function installNavigationShield() {
    if (window.__webtv_nav_shield_installed) return;
    window.__webtv_nav_shield_installed = true;
    if (typeof window.__webtv_block_nav !== 'boolean') window.__webtv_block_nav = false;

    function navBlocked(method, arg) {
      if (!window.__webtv_block_nav) return false;
      log('nav shield: bloqueado ' + method + (arg ? ' -> ' + arg : ''), 'href=' + location.href);
      return true;
    }

    try {
      var locProto = Object.getPrototypeOf(window.location);
      var origReload = locProto.reload;
      var origAssign = locProto.assign;
      var origReplace = locProto.replace;
      Object.defineProperty(locProto, 'reload', {
        configurable: true,
        writable: true,
        value: function () {
          if (navBlocked('location.reload')) return;
          return origReload.apply(this, arguments);
        }
      });
      Object.defineProperty(locProto, 'assign', {
        configurable: true,
        writable: true,
        value: function (url) {
          if (navBlocked('location.assign', url)) return;
          return origAssign.apply(this, arguments);
        }
      });
      Object.defineProperty(locProto, 'replace', {
        configurable: true,
        writable: true,
        value: function (url) {
          if (navBlocked('location.replace', url)) return;
          return origReplace.apply(this, arguments);
        }
      });
    } catch (e) {
      log('nav shield (location) falhou', e);
    }

    try {
      var histProto = Object.getPrototypeOf(window.history);
      var origGo = histProto.go;
      Object.defineProperty(histProto, 'go', {
        configurable: true,
        writable: true,
        value: function (n) {
          if (!n && navBlocked('history.go(0)')) return;
          return origGo.apply(this, arguments);
        }
      });
    } catch (e) {}
  }

  function activateNavigationShield() {
    window.__webtv_block_nav = true;
  }

  function deactivateNavigationShield() {
    window.__webtv_block_nav = false;
  }

  // ─── Áudio: persistência + proteção contra re-mute ────────────────
  // Roda nos dois lados (parent e iframe). No iframe o sessionStorage é
  // do host do player, então o unlock é independente do parent.

  try {
    if (sessionStorage.getItem('webtv_audio_unlocked')) window._webtvAudioUnlocked = true;
  } catch (e) {}

  try {
    var mutedDesc = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'muted');
    if (mutedDesc && mutedDesc.set && !window.__webtv_muted_hook) {
      window.__webtv_muted_hook = true;
      var origMutedSet = mutedDesc.set;
      Object.defineProperty(HTMLMediaElement.prototype, 'muted', {
        get: mutedDesc.get,
        set: function (value) {
          if (window._webtvAudioUnlocked && value === true && !window._webtvRemoteMute) return;
          origMutedSet.call(this, value);
        }
      });
    }
  } catch (e) {}

  // ─────────────────────────────────────────────────────────────────
  // PLAYER (iframe do host do player, document-start)
  // ─────────────────────────────────────────────────────────────────

  function startPlayer(playerType) {
    var markerKey = MARKER + '_v' + SCRIPT_VERSION;
    if (window[markerKey]) return;
    for (var k in window) {
      if (k.indexOf(MARKER + '_v') === 0 && k !== markerKey) {
        try { delete window[k]; } catch (e) {}
      }
    }
    window[markerKey] = SCRIPT_VERSION;
    // Marcador **sem versao**: e o que o contrato publico (e o teste de
    // integracao) consulta. O com versao existe para uma versao nova
    // poder substituir a antiga sem deixar estado antigo para tras.
    window[MARKER] = SCRIPT_VERSION;
    // Antes dos scripts do site: o escudo precisa estar no protótipo
    // antes de o player original cachear `location.reload` etc.
    installNavigationShield();

    var state = {
      raw: null,
      json: null,
      generic: playerType !== 'legacy',
      playerType: playerType || 'generic',
      dash: null,
      _releaseGeneric: null,
      urls: [],
      sourceIndex: 0,
      video: null,
      hls: null,
      ready: false,
      reloaded: false,
      destroyed: false,
      captureObserver: null,
      captureTimer: null,
      captureDeadline: null,
      statusTimer: null,
      playerAdObserver: null,
      infoTimer: null,
      infoClockTimer: null,
      channelInfo: null
    };

    var loadHls = createHlsLoader();
    var loadDash = createDashLoader();

    function postPlayerEvent(name, payload) {
      var message = {
        source: 'webtv',
        type: 'event',
        name: name,
        payload: payload || {},
        timestamp: now()
      };
      try {
        if (window.parent && window.parent !== window) window.parent.postMessage(message, '*');
      } catch (e) {}
      try {
        window.dispatchEvent(new CustomEvent('webtv:event', { detail: message }));
      } catch (e) {}
      try {
        if (window.WebTV && window.WebTV.events && window.WebTV.events.emit) {
          window.WebTV.events.emit(name, payload);
        }
      } catch (e) {}
    }

    function respond(id, result) {
      if (!id) return;
      try {
        window.parent.postMessage(
          { source: 'webtv', type: 'response', id: id, result: result },
          '*'
        );
      } catch (e) {}
    }

    function setStatus(message) {
      var el = document.getElementById('webtv-rdcanais-status');
      if (!el) return;
      el.textContent = message || '';
      el.style.opacity = message ? '1' : '0';
      if (state.statusTimer) clearTimeout(state.statusTimer);
      if (message) {
        state.statusTimer = setTimeout(function () {
          if (el.textContent === message) {
            el.textContent = '';
            el.style.opacity = '0';
          }
        }, 3500);
      }
    }

    function showFatal(message) {
      var overlay = document.getElementById('webtv-rdcanais-error');
      var msg = document.getElementById('webtv-rdcanais-error-msg');
      if (msg) msg.textContent = message || 'Stream indisponível';
      if (overlay) overlay.style.display = 'flex';
    }

    function hideError() {
      var overlay = document.getElementById('webtv-rdcanais-error');
      if (overlay) overlay.style.display = 'none';
    }

    function showTap() {
      var tap = document.getElementById('webtv-rdcanais-tap');
      if (tap) tap.style.display = 'flex';
    }

    function hideTap() {
      var tap = document.getElementById('webtv-rdcanais-tap');
      if (tap) tap.style.display = 'none';
    }

    function installPlayerClickShield() {
      // REMOVIDO: o shield interceptava cliques no vídeo (z-index 2147483647 > video)
      // Causava tela cinza. Confiamos no MutationObserver (playerAdObserver) que
      // remove overlays com z-index alto.
      log('player click shield skipped (removed to avoid video interception)');
    }

    function unlockAudio() {
      try {
        sessionStorage.setItem('webtv_audio_unlocked', '1');
      } catch (e) {}
      window._webtvAudioUnlocked = true;
      var video = state.video;
      if (!video) return;
      try {
        video.muted = false;
      } catch (e) {}
      if (!video.volume) video.volume = 1;
      var promise = video.play();
      if (promise && promise.catch) promise.catch(function () { showTap(); });
      hideTap();
    }

    function tryPlay() {
      var video = state.video;
      if (!video) return;
      var promise = video.play();
      if (promise && promise.catch) {
        promise.catch(function (error) {
          log('play rejected', error && error.name);
          if (error && error.name === 'NotAllowedError') {
            try {
              window._webtvRemoteMute = true;
              video.muted = true;
              window._webtvRemoteMute = false;
            } catch (e) {}
            var mutedPromise = video.play();
            if (mutedPromise && mutedPromise.catch) {
              mutedPromise.catch(function () { showTap(); });
            }
          }
          showTap();
        });
      }
    }

    function getQualityLevels() {
      if (state.dash) {
        try {
          var infos = state.dash.getBitrateInfoListFor('video') || [];
          var dout = [{ index: 0, label: 'Auto', height: 0, width: 0, bitrate: 0 }];
          for (var di = 0; di < infos.length; di++) {
            var info = infos[di];
            var bitrate = info.bitrate || info.bandwidth || 0;
            dout.push({
              index: di + 1,
              label: info.height ? info.height + 'p' : Math.round(bitrate / 1000) + 'k',
              height: info.height || 0,
              width: info.width || 0,
              bitrate: bitrate
            });
          }
          return dout;
        } catch (e) {}
      }
      var hls = state.hls;
      if (!hls || !hls.levels) return [{ index: 0, label: 'Auto', height: 0, width: 0, bitrate: 0 }];
      var out = [{ index: 0, label: 'Auto', height: 0, width: 0, bitrate: 0 }];
      for (var i = 0; i < hls.levels.length; i++) {
        var level = hls.levels[i];
        out.push({
          index: i + 1,
          label: level.height ? level.height + 'p' : Math.round((level.bitrate || 0) / 1000) + 'k',
          height: level.height || 0,
          width: level.width || 0,
          bitrate: level.bitrate || 0
        });
      }
      return out;
    }

    function getStatus() {
      var video = state.video || document.getElementById(VIDEO_ID);
      var hls = state.hls;
      var current = 0;
      if (state.dash) {
        try {
          current =
            state.dash.getAutoSwitchQualityFor && state.dash.getAutoSwitchQualityFor('video')
              ? 0
              : state.dash.getQualityFor('video') + 1;
        } catch (e) {
          current = 0;
        }
      } else if (hls && hls.currentLevel !== undefined) {
        current = hls.currentLevel === -1 ? 0 : hls.currentLevel + 1;
      }
      if (!video) {
        return {
          found: false,
          ready: false,
          playerType: state.playerType,
          quality: { current: current, levels: getQualityLevels() }
        };
      }
      return {
        found: true,
        ready: state.ready,
        paused: video.paused,
        muted: video.muted,
        volume: video.volume,
        currentTime: video.currentTime,
        duration: video.duration || 0,
        buffered:
          video.buffered && video.buffered.length
            ? video.buffered.end(video.buffered.length - 1)
            : 0,
        src: video.currentSrc || '',
        playerType: state.playerType,
        url: state.urls[state.sourceIndex] || '',
        sourceIndex: state.sourceIndex,
        isLive: isLive(video),
        quality: { current: current, levels: getQualityLevels() },
        playerHost: location.hostname,
        channel: state.json ? { slug: state.json.t || '', source: state.json.s || '' } : null
      };
    }

    function destroyHls() {
      if (state.hls) {
        try {
          state.hls.destroy();
        } catch (e) {}
        state.hls = null;
      }
      if (state.dash) {
        try {
          if (typeof state.dash.destroy === 'function') state.dash.destroy();
          else if (typeof state.dash.reset === 'function') state.dash.reset();
        } catch (e) {}
        state.dash = null;
      }
    }

    function bindVideoEvents(video) {
      if (!video || video.__webtvBound) return;
      video.__webtvBound = true;

      video.addEventListener('play', function () {
        hideTap();
        postPlayerEvent('player:play', {
          currentTime: video.currentTime,
          duration: video.duration || 0,
          isLive: isLive(video)
        });
      });

      video.addEventListener('pause', function () {
        if (video.ended) return;
        postPlayerEvent('player:pause', {
          currentTime: video.currentTime,
          duration: video.duration || 0
        });
      });

      video.addEventListener('volumechange', function () {
        postPlayerEvent('player:volume:changed', {
          volume: video.volume,
          muted: video.muted
        });
      });

      video.addEventListener(
        'timeupdate',
        throttle(function () {
          postPlayerEvent('player:timeupdate', {
            currentTime: video.currentTime,
            duration: video.duration || 0
          });
        }, 250)
      );

      video.addEventListener('loadedmetadata', function () {
        postPlayerEvent('player:loadedmetadata', {
          currentTime: video.currentTime,
          duration: video.duration || 0,
          isLive: isLive(video)
        });
      });

      video.addEventListener('waiting', function () {
        postPlayerEvent('player:buffering', { currentTime: video.currentTime });
      });

      video.addEventListener('playing', function () {
        postPlayerEvent('player:playing', {
          currentTime: video.currentTime,
          duration: video.duration || 0
        });
      });

      video.addEventListener('ended', function () {
        postPlayerEvent('player:ended', { currentTime: video.currentTime });
      });

      video.addEventListener('error', function () {
        var code = video.error ? video.error.code : 0;
        postPlayerEvent('player:error', {
          message: 'video error',
          code: code,
          url: state.urls[state.sourceIndex] || ''
        });
      });
    }

    function startPlayback(url) {
      if (!url) {
        showFatal('Stream não encontrado.');
        return;
      }
      var video = state.video || document.getElementById(VIDEO_ID);
      if (!video) {
        showFatal('Player não inicializado.');
        return;
      }

      destroyHls();
      if (state._releaseGeneric) {
        try { state._releaseGeneric(); } catch (e) {}
        state._releaseGeneric = null;
      }
      if (/\.mpd(\?|#|$)/i.test(url)) {
        startDashPlayback(url);
        return;
      }
      hideError();
      setStatus('conectando...');

      loadHls(function (Hls) {
        if (!Hls) {
          showFatal('Falha ao carregar Hls.js.');
          postPlayerEvent('player:error', { message: 'hls.js load failed' });
          return;
        }

        if (!Hls.isSupported()) {
          // Fallback nativo (não funciona no Chromium desktop, mas alguns
          // WebViews antigos com HLS nativo podem aproveitar).
          video.src = url;
          video.addEventListener('loadedmetadata', function () { tryPlay(); });
          postPlayerEvent('player:loaded', {
            url: url,
            isLive: true,
            source: 'native'
          });
          return;
        }

        var hls = new Hls(getHlsConfig());
        state.hls = hls;

        hls.on(Hls.Events.MANIFEST_PARSED, function () {
          state.ready = true;
          hideError();
          // Badge LIVE removido - usar overlay de info do canal
          postPlayerEvent('player:loaded', {
            url: url,
            isLive: true,
            source: 'hls.js',
            sourceIndex: state.sourceIndex
          });
          postPlayerEvent('player:ready', getStatus());
          tryPlay();
        });

        hls.on(Hls.Events.LEVEL_LOADED, function (_event, data) {
          // Badge LIVE removido - usar overlay de info do canal
          if (data && data.details && data.details.live) { /* live confirmado */ }
        });

        hls.on(Hls.Events.ERROR, function (_event, data) {
          if (!data || !data.fatal) return;
          var details = data.details || '';

          if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
            // Token expirado / CDN recusou: tenta a URL fallback e,
            // se não houver, recarrega o iframe (o request de reload
            // vai como iframe, com Referer do parent, e renova o token).
            if (/manifest|level/i.test(details)) {
              if (state.sourceIndex + 1 < state.urls.length) {
                state.sourceIndex++;
                log('trying fallback source', state.sourceIndex);
                startPlayback(state.urls[state.sourceIndex]);
                return;
              }
              if (!state.reloaded) {
                state.reloaded = true;
                setStatus('renovando sessão...');
                log('reloading iframe to renew token');
                setTimeout(function () {
                  try {
                    // Renovação de token é NOSSA: desativa o escudo
                    // anti-reload antes de recarregar o iframe.
                    deactivateNavigationShield();
                    location.reload();
                  } catch (e) {}
                }, 800);
                return;
              }
            }
            setStatus('reconectando...');
            try {
              hls.startLoad();
            } catch (e) {}
          } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
            setStatus('recuperando vídeo...');
            try {
              hls.recoverMediaError();
            } catch (e) {}
          } else {
            showFatal('Stream indisponível (' + (details || data.type) + ').');
            postPlayerEvent('player:error', {
              message: details || data.type,
              code: data.type,
              url: url
            });
          }
        });

        hls.loadSource(url);
        hls.attachMedia(video);
      });
    }

    function startDashPlayback(url) {
      var video = state.video || document.getElementById(VIDEO_ID);
      if (!video) {
        showFatal('Player não inicializado.');
        return;
      }
      hideError();
      setStatus('conectando...');

      loadDash(function (ok) {
        if (!ok || !window.dashjs) {
          showFatal('Falha ao carregar dash.js.');
          postPlayerEvent('player:error', { message: 'dash.js load failed' });
          return;
        }
        var player = window.dashjs.MediaPlayer().create();
        state.dash = player;
        try {
          player.initialize(video, url, true);
        } catch (e) {
          showFatal('Stream indisponível (DASH).');
          postPlayerEvent('player:error', { message: String(e) });
          return;
        }
        var events = window.dashjs.MediaPlayer.events;
        if (events) {
          player.on(events.MANIFEST_LOADED, function () {
            state.ready = true;
            hideError();
            postPlayerEvent('player:loaded', {
              url: url,
              isLive: true,
              source: 'dash.js',
              sourceIndex: state.sourceIndex
            });
            postPlayerEvent('player:ready', getStatus());
            tryPlay();
          });
          player.on(events.ERROR, function (e) {
            log('dash error', e && e.error ? e.error.message : e);
            if (!state.ready) {
              showFatal('Stream indisponível (DASH).');
              postPlayerEvent('player:error', { message: 'dash error', code: 'dash', url: url });
            }
          });
        }
      });
    }

    function buildPlayer() {
      if (state.destroyed) return;
      var json = state.json;
      if (!state.urls.length) {
        showFatal('Stream não encontrado.');
        return;
      }

      var css = [
        'html,body{margin:0;padding:0;width:100%;height:100%;background:#000;overflow:hidden}',
        '#' + VIDEO_ID + '{position:fixed;inset:0;width:100vw;height:100vh;object-fit:contain;background:#000}',
        '#webtv-rdcanais-status{position:fixed;left:16px;bottom:16px;z-index:2147483645;color:#fff;',
        'font:14px/1.4 sans-serif;background:rgba(0,0,0,.55);padding:6px 10px;border-radius:6px;',
        'pointer-events:none;opacity:0;transition:opacity .2s}',
        '#webtv-rdcanais-tap{position:fixed;inset:0;z-index:2147483646;display:none;align-items:center;',
        'justify-content:center;background:rgba(0,0,0,.55);color:#fff;font:18px/1.4 sans-serif;cursor:pointer}',
        '#webtv-rdcanais-error{position:fixed;inset:0;z-index:2147483647;display:none;flex-direction:column;',
        'align-items:center;justify-content:center;gap:12px;background:#000;color:#fff;',
        'font:16px/1.5 sans-serif;text-align:center;padding:24px}',
        '#webtv-rdcanais-error button{font:16px sans-serif;padding:10px 18px;border:0;',
        'border-radius:8px;background:#2563eb;color:#fff;cursor:pointer}',
        // Faixa de informacoes do canal - mesmo visual do player simples do
        // EmbedDeCanais (frontend-v2/src/lib/embedcanais-simple-player.js):
        // gradiente na base, logo + nome do canal + relogio. Espelha o que a
        // TV por assinatura mostra quando se aperta OK no controle.
        '#webtv-rdcanais-info{position:fixed;left:0;right:0;bottom:0;height:50%;z-index:2147483645;',
        'display:flex;align-items:flex-end;box-sizing:border-box;padding:0 5% 6%;pointer-events:none;',
        'background:linear-gradient(to top,rgba(0,0,0,.94) 0%,rgba(0,0,0,.82) 40%,rgba(0,0,0,0) 100%);',
        'opacity:0;visibility:hidden;transition:opacity .25s ease,visibility .25s ease}',
        '#webtv-rdcanais-info.ch{opacity:1;visibility:visible}',
        '#webtv-rdcanais-info-logo{flex:0 0 auto;width:120px;height:120px;margin-right:28px;',
        'border-radius:10px;background:rgba(255,255,255,.1);display:flex;',
        'align-items:center;justify-content:center;overflow:hidden}',
        '#webtv-rdcanais-info-logo img{display:block;max-width:100%;max-height:100%;object-fit:contain}',
        '#webtv-rdcanais-info-logo.no-logo{display:none}',
        '#webtv-rdcanais-info-text{display:flex;flex-direction:column;min-width:0}',
        '#webtv-rdcanais-info-title{color:#fff;font:bold 34px/1.15 Arial,Helvetica,sans-serif;',
        'text-shadow:0 2px 8px rgba(0,0,0,.9);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
        '#webtv-rdcanais-info-time{color:#c8c8c8;font:20px/1.4 Arial,Helvetica,sans-serif;',
        'margin-top:6px;letter-spacing:1px;font-variant-numeric:tabular-nums}'
      ].join('');

      document.documentElement.innerHTML =
        '<head><meta charset="utf-8">' +
        '<meta name="viewport" content="width=device-width,initial-scale=1.0,viewport-fit=cover">' +
        '<style>' + css + '</style></head><body>' +
        '<video id="' + VIDEO_ID + '" autoplay playsinline preload="auto"></video>' +
        '<div id="webtv-rdcanais-status"></div>' +
        '<div id="webtv-rdcanais-tap">Toque para iniciar o áudio</div>' +
        '<div id="webtv-rdcanais-info" aria-hidden="true">' +
        '<div id="webtv-rdcanais-info-logo"><img id="webtv-rdcanais-info-logo-img" alt=""></div>' +
        '<div id="webtv-rdcanais-info-text">' +
        '<div id="webtv-rdcanais-info-title"></div><div id="webtv-rdcanais-info-time"></div>' +
        '</div></div>' +
        '<div id="webtv-rdcanais-error"><div id="webtv-rdcanais-error-msg"></div>' +
        '<button id="webtv-rdcanais-retry">Tentar novamente</button></div>' +
        '</body>';

      state.video = document.getElementById(VIDEO_ID);
      bindVideoEvents(state.video);

      var tap = document.getElementById('webtv-rdcanais-tap');
      if (tap) tap.addEventListener('click', unlockAudio);

      var retry = document.getElementById('webtv-rdcanais-retry');
      if (retry) {
        retry.addEventListener('click', function () {
          hideError();
          startPlayback(state.urls[state.sourceIndex]);
        });
      }

      // ─── Faixa de info do canal (logo, nome, horário) ────────────────
      //
      // Mesmo comportamento do player simples do EmbedDeCanais: o OK do
      // controle abre a faixa por 6s com o relógio atualizando a cada 1s, e
      // apertar de novo fecha.
      //
      // A pagina do player (iframe cross-origin em host rotativo) só traz o
      // slug. Nome e logo chegam por `window.__webtv_channel_info`:
      //   - definido no parent pelo prefixo que o frontend-v2 entrega ao
      //     app (`channelInfoScript`), e repassado ao iframe por postMessage;
      //   - ou direto aqui, se alguém injetar o prefixo neste documento.
      // Sem isso, o nome sai do slug da URL (fallback) e o logo fica oculto.
      var INFO_HIDE_MS = 6000;
      var infoEl = document.getElementById('webtv-rdcanais-info');
      var infoLogoBox = document.getElementById('webtv-rdcanais-info-logo');
      var infoLogoImg = document.getElementById('webtv-rdcanais-info-logo-img');
      var infoTitle = document.getElementById('webtv-rdcanais-info-title');
      var infoTime = document.getElementById('webtv-rdcanais-info-time');
      var infoLogoFailed = '';

      if (infoLogoImg) {
        // Logo inexistente (404/URL podre) nao pode deixar buraco na faixa.
        infoLogoImg.addEventListener('error', function () {
          infoLogoFailed = infoLogoImg.getAttribute('src') || '';
          if (infoLogoBox) infoLogoBox.classList.add('no-logo');
        });
      }

      function channelInfoFromPage() {
        var raw = window.__webtv_channel_info;
        if (raw && typeof raw === 'object') {
          var name = String(raw.name || '').trim();
          var image = String(raw.image || '').trim();
          if (name || image) return { name: name, image: image };
        }
        return null;
      }

      function channelInfo() {
        var fromPage = channelInfoFromPage();
        if (fromPage) return fromPage;
        // Dados repassados pelo parent (postMessage 'channel-info').
        if (state.channelInfo && (state.channelInfo.name || state.channelInfo.image)) {
          return {
            name: state.channelInfo.name || 'Canal',
            image: state.channelInfo.image || ''
          };
        }
        var name = '';
        if (state.json) name = String(state.json.t || state.json.n || '').trim();
        if (!name) name = slugFromLocation();
        // Fallback: "adult-swim" -> "Adult Swim" (como o EmbedDeCanais).
        if (name) {
          name = name.replace(/[-_]+/g, ' ').replace(/\b\w/g, function (c) {
            return c.toUpperCase();
          });
        }
        return {
          name: name || 'Canal',
          image: state.json && state.json.l ? String(state.json.l) : ''
        };
      }

      function formatClock() {
        var now = new Date();
        var hh = now.getHours();
        var mm = now.getMinutes();
        return (hh < 10 ? '0' : '') + hh + ':' + (mm < 10 ? '0' : '') + mm;
      }

      function paintInfo() {
        var info = channelInfo();
        if (infoTitle) infoTitle.textContent = info.name;
        if (infoTime) infoTime.textContent = formatClock();
        if (!infoLogoBox || !infoLogoImg) return;

        if (!info.image || info.image === infoLogoFailed) {
          infoLogoBox.classList.add('no-logo');
          return;
        }
        infoLogoBox.classList.remove('no-logo');
        if (infoLogoImg.getAttribute('src') !== info.image) {
          infoLogoImg.setAttribute('src', info.image);
        }
      }

      function showChannelInfo() {
        if (!infoEl) return;
        paintInfo();
        infoEl.classList.add('ch');
        infoEl.setAttribute('aria-hidden', 'false');
        if (state.infoTimer) clearTimeout(state.infoTimer);
        state.infoTimer = setTimeout(hideChannelInfo, INFO_HIDE_MS);
        if (state.infoClockTimer) clearInterval(state.infoClockTimer);
        state.infoClockTimer = setInterval(paintInfo, 1000);
      }

      function hideChannelInfo() {
        if (!infoEl) return;
        infoEl.classList.remove('ch');
        infoEl.setAttribute('aria-hidden', 'true');
        if (state.infoTimer) {
          clearTimeout(state.infoTimer);
          state.infoTimer = null;
        }
        if (state.infoClockTimer) {
          clearInterval(state.infoClockTimer);
          state.infoClockTimer = null;
        }
      }

      function toggleChannelInfo() {
        if (!infoEl) return;
        if (infoEl.classList.contains('ch')) hideChannelInfo();
        else showChannelInfo();
      }

      // Mostra/esconde no click/toque no vídeo
      if (state.video) {
        state.video.addEventListener('click', toggleChannelInfo);
        state.video.addEventListener('touchstart', toggleChannelInfo);
      }
      // Teclado do controle (mesma convenção do player simples do
      // EmbedDeCanais): OK/Enter alterna a faixa de informações,
      // Espaço/MediaPlayPause/VideoPlay alternam play/pause, Back
      // fecha o canal no app.
      var BACK_KEY_NAMES = ['Escape', 'Backspace', 'BrowserBack', 'GoBack'];
      var BACK_KEY_CODES = [4, 166];

      function isBackKey(event) {
        if (!event) return false;
        if (BACK_KEY_NAMES.indexOf(event.key) !== -1) return true;
        return BACK_KEY_CODES.indexOf(event.keyCode) !== -1;
      }

      function closeChannelToApp() {
        var raw = window.__webtv_channel_info || {};
        var channelId = String(
          raw.id ||
            (state.channelInfo && state.channelInfo.id) ||
            window.__webtvActiveChannelId ||
            ''
        ).trim();
        var channelName = String(
          raw.name ||
            (state.channelInfo && state.channelInfo.name) ||
            window.__webtvActiveChannelName ||
            channelInfo().name ||
            ''
        ).trim();
        var payload = { channelId: channelId, channelName: channelName, timestamp: Date.now() };
        postPlayerEvent('channel:closing', payload);
        var channelApi = window.WebTV && window.WebTV.channel;
        if (channelApi && !channelApi.activeId && channelId) {
          channelApi.activeId = channelId;
          channelApi.activeName = channelName;
        }
        var closed = false;
        if (channelApi && typeof channelApi.close === 'function' && channelApi.activeId) {
          try {
            channelApi.close();
            closed = true;
          } catch (e) {}
        }
        if (!closed && window.WebTVBridge) {
          var json = JSON.stringify(payload);
          try {
            if (typeof window.WebTVBridge.onPlayerClosed === 'function') {
              window.WebTVBridge.onPlayerClosed(json);
              closed = true;
            } else if (typeof window.WebTVBridge.onChannelClosed === 'function') {
              window.WebTVBridge.onChannelClosed(json);
              closed = true;
            }
          } catch (e) {}
        }
        postPlayerEvent('player:closed', payload);
        postPlayerEvent('channel:close', payload);
        return closed;
      }

      var KEY_INFO = [13, 23, 66];
      var KEY_PLAY_PAUSE = [32, 179, 415];
      window.addEventListener('keydown', function (e) {
        var active = document.activeElement;
        var tag = (active && active.tagName || '').toLowerCase();
        var editable =
          tag === 'input' ||
          tag === 'textarea' ||
          tag === 'select' ||
          !!(active && active.isContentEditable);

        if (isBackKey(e)) {
          if (e.key === 'Backspace' && editable) return;
          var closed = closeChannelToApp();
          if (closed) {
            e.preventDefault();
            e.stopPropagation();
          }
          return;
        }

        if (editable) return;

        if (KEY_INFO.indexOf(e.keyCode) !== -1 || e.key === 'Enter') {
          e.preventDefault();
          toggleChannelInfo();
          return;
        }
        if (KEY_PLAY_PAUSE.indexOf(e.keyCode) === -1) return;
        e.preventDefault();
        if (!state.video) return;
        if (state.video.paused) unlockAudio();
        else state.video.pause();
      });

      startPlayback(state.urls[state.sourceIndex]);

      // Click shield no player branch — intercepta cliques que poderiam
      // vazar para overlays de anúncio injetados pelo site
      installPlayerClickShield();

      // Proteção contínua contra overlays de anúncio DENTRO do iframe do player
      try {
        state.playerAdObserver = new MutationObserver(function (mutations) {
          if (!document.body) return;
          var kids = document.body.children;
          for (var i = kids.length - 1; i >= 0; i--) {
            var el = kids[i];
            // Não remove nossos elementos
            var id = el.id || '';
            if (id.indexOf('webtv-rdcanais') === 0) continue;
            try {
              var cs = getComputedStyle(el);
              var z = parseInt(cs.zIndex, 10);
              if (!isNaN(z) && z >= 2147483645) {
                el.parentNode.removeChild(el);
                log('player: removed high-z ad overlay', el.tagName, '#' + id, 'z=' + z);
              }
            } catch (e) {}
          }
        });
        state.playerAdObserver.observe(document.body, { childList: true, subtree: true });
      } catch (e) {}
    }

    function killPlayerScripts() {
      var scripts = document.querySelectorAll('script[src]');
      for (var i = 0; i < scripts.length; i++) {
        var script = scripts[i];
        if (script.getAttribute('data-webtv-keep') === '1') continue;
        try {
          if (script.parentNode) script.parentNode.removeChild(script);
        } catch (e) {}
      }
    }

    function cleanupCapture() {
      if (state.captureObserver) {
        try {
          state.captureObserver.disconnect();
        } catch (e) {}
        state.captureObserver = null;
      }
      if (state.captureTimer) {
        clearInterval(state.captureTimer);
        state.captureTimer = null;
      }
      if (state.captureDeadline) {
        clearTimeout(state.captureDeadline);
        state.captureDeadline = null;
      }
    }

    function onCaptured(raw) {
      log('data-c capturado (' + raw.length + ' chars)');
      cleanupCapture();
      // Tomada: o player original não pode recarregar a página daqui
      // em diante (handler de erro dele fazia reload em loop).
      activateNavigationShield();
      killPlayerScripts();

      var json = decodeDataC(raw);
      if (!json) {
        postPlayerEvent('player:error', { message: 'data-c decode failed' });
        whenDocumentReady(function () {
          showFatal('Falha ao decodificar o player (data-c).');
        });
        return;
      }

      state.json = json;
      state.urls = json.u.slice();
      log('stream encontrado', json.t || json.s, state.urls[0]);
      whenDocumentReady(buildPlayer);
    }

    function captureDataC() {
      if (state.raw) return true;
      var el = document.querySelector('#player[data-c]');
      if (!el) return false;
      var raw = el.getAttribute('data-c');
      if (!raw || raw.length < 20) return false;
      state.raw = raw;
      onCaptured(raw);
      return true;
    }

    function installCapture() {
      if (state.generic) {
        installGenericCapture();
        return;
      }
      if (captureDataC()) return;

      try {
        state.captureObserver = new MutationObserver(function () {
          captureDataC();
          killPlayerScripts();
        });
        state.captureObserver.observe(document, { childList: true, subtree: true });
      } catch (e) {
        log('MutationObserver falhou', e);
      }

      state.captureTimer = setInterval(function () {
        captureDataC();
        killPlayerScripts();
      }, 20);

      state.captureDeadline = setTimeout(function () {
        if (state.raw) return;
        cleanupCapture();
        // Sem data-c: pode ser player novo (JWPlayer/Bitmovin) em host
        // legado — tenta a captura genérica antes de falhar.
        log('data-c timeout: tentando captura generica');
        state.generic = true;
        if (state.playerType === 'legacy') state.playerType = 'generic';
        installGenericCapture();
      }, CAPTURE_TIMEOUT_MS);
    }

    // ─── API do player (dentro do iframe) ───────────────────────────

    // ─── Captura generica (JWPlayer / Bitmovin / player novo) ──────
    //
    // Players sem `#player[data-c]`: a URL do manifesto só existe na
    // rede (provider HLS do JW via XHR, Bitmovin via fetch) ou na API
    // da instância (JW `getPlaylist`). Observamos as quatro fontes e
    // ranqueamos os candidatos (raiz/master > DASH > variante).

    function rankManifest(u) {
      var s = String(u || '').toLowerCase();
      if (/\.mpd(\?|#|$)/.test(s)) return 50;
      if (/\/index\.m3u8(\?|#|$)/.test(s)) return 100;
      if (/playlist_nova|master|\/playlist\.m3u8(\?|#|$)/.test(s)) return 90;
      if (/playlist-\d+p|mono\.ts|tracks-|_audio|chunk|alternative/.test(s)) return 10;
      if (/\.m3u8(\?|#|$)/.test(s)) return 60;
      return 0;
    }

    function installGenericCapture() {
      var finished = false;
      var best = null; // {url, rank}
      var origFetch = window.fetch;
      var origOpen = XMLHttpRequest.prototype.open;
      var origSend = XMLHttpRequest.prototype.send;
      var blocked = false;
      var pollTimer = null;
      var deadlineTimer = null;

      function isMedia(u) {
        var s = String(u || '');
        return /\.(m3u8|mpd|ts|m4s|mp4|aac|vtt)(\?|#|$)/i.test(s) || /\/hls\//i.test(s);
      }

      var bestSince = 0;

      function consider(u) {
        var s = String(u || '');
        var rank = rankManifest(s);
        if (!rank) return;
        if (!best || rank > best.rank) {
          best = { url: s, rank: rank };
          bestSince = now();
        }
      }

      function restoreNet() {
        try { window.fetch = origFetch; } catch (e) {}
        try {
          XMLHttpRequest.prototype.open = origOpen;
          XMLHttpRequest.prototype.send = origSend;
        } catch (e) {}
      }

      state._releaseGeneric = function () {
        blocked = false;
        restoreNet();
      };

      try {
        window.fetch = function (input, init) {
          var u = '';
          try { u = typeof input === 'string' ? input : (input && input.url) || ''; } catch (e) {}
          consider(u);
          if (blocked && isMedia(u)) {
            return Promise.reject(new DOMException('Blocked by WebTV', 'AbortError'));
          }
          return origFetch.apply(this, arguments);
        };
        XMLHttpRequest.prototype.open = function (method, url) {
          try { this.__webtv_gen_url = String(url || ''); } catch (e) {}
          consider(url);
          return origOpen.apply(this, arguments);
        };
        XMLHttpRequest.prototype.send = function () {
          try {
            var u = this.__webtv_gen_url || '';
            if (blocked && isMedia(u)) {
              try { this.abort(); } catch (e) {}
              return undefined;
            }
          } catch (e) {}
          return origSend.apply(this, arguments);
        };
      } catch (e) {}

      function teardownOriginals() {
        try {
          var media = document.querySelectorAll('video, audio');
          for (var i = 0; i < media.length; i++) {
            try { media[i].pause(); } catch (e) {}
          }
        } catch (e) {}
        // JWPlayer: destrói a instância pelo id do container (o id
        // varia — `player` no bandnews, mas procuramos qualquer id com
        // "player" no DOM) e pela referência comum `window.player`.
        try {
          var jwCands = [];
          if (typeof window.jwplayer === 'function') {
            try { jwCands.push(window.jwplayer('player')); } catch (e1) {}
            try {
              var pcs = document.querySelectorAll('[id]');
              for (var pi = 0; pi < pcs.length && pi < 60; pi++) {
                var pid = pcs[pi].id;
                if (pid && pid.toLowerCase().indexOf('player') !== -1) {
                  try { jwCands.push(window.jwplayer(pid)); } catch (e2) {}
                }
              }
            } catch (e3) {}
          }
          if (window.player && typeof window.player.remove === 'function') jwCands.push(window.player);
          for (var pj = 0; pj < jwCands.length; pj++) {
            try {
              if (jwCands[pj] && typeof jwCands[pj].remove === 'function') jwCands[pj].remove();
            } catch (e4) {}
          }
        } catch (e) {}
        // Bitmovin: a instância vive no escopo do script do site (não é
        // global). Tentativa best-effort: candidatos conhecidos +
        // varredura rasa dos props do window pela API do Bitmovin
        // (`load` + `destroy`). Se não achar, o bloqueio de rede, a
        // troca do DOM e o escudo anti-reload encerram o pipeline: a
        // instância órfã pode falhar — mas sem recarregar a página.
        try {
          var bmCands = [window.player, window.bitmovinPlayer, window.playerInstance];
          try {
            var wkeys = Object.getOwnPropertyNames(window);
            for (var wi = 0; wi < wkeys.length; wi++) {
              var wv;
              try { wv = window[wkeys[wi]]; } catch (e5) { continue; }
              if (
                wv &&
                typeof wv === 'object' &&
                typeof wv.destroy === 'function' &&
                typeof wv.load === 'function'
              ) {
                bmCands.push(wv);
              }
            }
          } catch (e6) {}
          for (var bi = 0; bi < bmCands.length; bi++) {
            var bm = bmCands[bi];
            if (!bm) continue;
            try { if (typeof bm.unload === 'function') bm.unload(); } catch (e7) {}
            try { if (typeof bm.destroy === 'function') bm.destroy(); } catch (e8) {}
          }
        } catch (e) {}
      }

      function cleanupGeneric() {
        if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
        if (deadlineTimer) { clearTimeout(deadlineTimer); deadlineTimer = null; }
      }

      function finish(found) {
        if (finished) return;
        finished = true;
        cleanupGeneric();
        log('stream generico encontrado (rank ' + found.rank + ')', found.url);
        // Tomada: neutraliza o reload do handler de erro do player
        // original (era ele que reiniciava o ciclo no bis/Bitmovin).
        activateNavigationShield();
        killPlayerScripts();
        teardownOriginals();
        blocked = true;
        state.json = {};
        state.urls = [found.url];
        whenDocumentReady(buildPlayer);
      }

      function tryJwApi() {
        try {
          if (typeof window.jwplayer !== 'function') return;
          var inst = window.jwplayer('player');
          if (!inst) return;
          var pl = inst.getPlaylist ? inst.getPlaylist() : null;
          if (pl && pl.length && pl[0] && pl[0].sources) {
            for (var i = 0; i < pl[0].sources.length; i++) {
              if (pl[0].sources[i] && pl[0].sources[i].file) consider(pl[0].sources[i].file);
            }
          }
          var cfg = inst.getConfig ? inst.getConfig() : null;
          if (cfg && cfg.file) consider(cfg.file);
        } catch (e) {}
      }

      function tryPerformance() {
        try {
          var entries = performance.getEntriesByType('resource') || [];
          for (var i = 0; i < entries.length; i++) consider(entries[i].name);
        } catch (e) {}
      }

      function tryInline() {
        try {
          var scripts = document.querySelectorAll('script');
          for (var i = 0; i < scripts.length; i++) {
            var t = scripts[i].textContent || '';
            if (t.indexOf('__webtv_rdcanais_v2') !== -1) continue;
            var m = t.match(/['"]\s*(https?:\/\/[^'"]*\.(?:m3u8|mpd)(?:\?[^'"]*)?)/gi);
            if (m) {
              for (var j = 0; j < m.length; j++) consider(m[j].replace(/^['"]\s*/, ''));
            }
          }
        } catch (e) {}
      }

      function poll() {
        if (finished) return;
        tryJwApi();
        tryPerformance();
        tryInline();
        if (best && best.rank >= 90) {
          finish(best);
          return;
        }
        // Manifesto de rank menor (DASH `.mpd` = 50, HLS genérico = 60)
        // estável por 2,5s: fecha a captura. Sem isto o DASH esperava
        // o deadline de 20s inteiro — o player original dominava a
        // tela por 20s e parecia que "a injeção não funcionou".
        if (best && best.rank >= 50 && bestSince && now() - bestSince >= 2500) {
          finish(best);
        }
      }

      pollTimer = setInterval(poll, 200);
      poll();
      deadlineTimer = setTimeout(function () {
        if (finished) return;
        if (best) {
          finish(best);
          return;
        }
        cleanupGeneric();
        restoreNet();
        postPlayerEvent('player:error', { message: 'stream nao detectado (player generico)' });
        whenDocumentReady(function () {
          showFatal('Não foi possível detectar o stream do player.');
        });
      }, CAPTURE_TIMEOUT_MS);
    }

    var playerAPI = {
      play: function () {
        var video = state.video;
        if (!video) return Promise.resolve({ ok: false, reason: 'no video' });
        return video.play().then(
          function () {
            return { ok: true, time: video.currentTime };
          },
          function (error) {
            return { ok: false, reason: String(error) };
          }
        );
      },
      pause: function () {
        var video = state.video;
        if (!video) return { ok: false };
        video.pause();
        return { ok: true };
      },
      stop: function () {
        var video = state.video;
        if (!video) return { ok: false };
        video.pause();
        try {
          video.currentTime = 0;
        } catch (e) {}
        return { ok: true };
      },
      seek: function (time) {
        var video = state.video;
        if (!video) return { ok: false };
        video.currentTime = Math.max(0, Math.min(video.duration || Infinity, time));
        return { ok: true, time: video.currentTime };
      },
      rewind: function (seconds) {
        var video = state.video;
        if (!video) return { ok: false };
        video.currentTime = Math.max(0, video.currentTime - (seconds || 10));
        return { ok: true, time: video.currentTime };
      },
      forward: function (seconds) {
        var video = state.video;
        if (!video) return { ok: false };
        video.currentTime = Math.min(video.duration || Infinity, video.currentTime + (seconds || 10));
        return { ok: true, time: video.currentTime };
      },
      volumeUp: function (step) {
        var video = state.video;
        if (!video) return { ok: false };
        video.volume = Math.min(1, video.volume + (step || 0.1));
        video.muted = false;
        return { ok: true, volume: video.volume };
      },
      volumeDown: function (step) {
        var video = state.video;
        if (!video) return { ok: false };
        video.volume = Math.max(0, video.volume - (step || 0.1));
        return { ok: true, volume: video.volume };
      },
      mute: function () {
        var video = state.video;
        if (!video) return { ok: false };
        window._webtvRemoteMute = true;
        video.muted = true;
        window._webtvRemoteMute = false;
        return { ok: true };
      },
      unmute: function () {
        var video = state.video;
        if (!video) return { ok: false };
        video.muted = false;
        if (!video.volume) video.volume = 1;
        return { ok: true, volume: video.volume };
      },
      fullscreen: function () {
        var video = state.video;
        if (!video) return { ok: false };
        var fn =
          video.requestFullscreen ||
          video.webkitRequestFullscreen ||
          video.mozRequestFullScreen ||
          video.msRequestFullscreen;
        if (!fn) return { ok: false };
        var result = fn.call(video);
        if (result && result.catch) result.catch(function () {});
        return { ok: true };
      },
      getStatus: getStatus,
      quality: {
        getLevels: getQualityLevels,
        getCurrent: function () {
          if (state.dash) {
            try {
              return state.dash.getAutoSwitchQualityFor('video')
                ? 0
                : state.dash.getQualityFor('video') + 1;
            } catch (e) {
              return 0;
            }
          }
          var hls = state.hls;
          if (!hls || hls.currentLevel === undefined) return 0;
          return hls.currentLevel === -1 ? 0 : hls.currentLevel + 1;
        },
        set: function (index) {
          if (state.dash) {
            try {
              if (index === 0) {
                state.dash.setAutoSwitchQualityFor('video', true);
              } else {
                state.dash.setAutoSwitchQualityFor('video', false);
                state.dash.setQualityFor('video', index - 1);
              }
              postPlayerEvent('player:quality:changed', {
                quality: index,
                levels: getQualityLevels()
              });
              return true;
            } catch (e) {
              return false;
            }
          }
          var hls = state.hls;
          if (!hls) return false;
          try {
            hls.autoLevelEnabled = false;
            hls.currentLevel = index === 0 ? -1 : index - 1;
            postPlayerEvent('player:quality:changed', {
              quality: index,
              levels: getQualityLevels()
            });
            return true;
          } catch (e) {
            return false;
          }
        },
        setAuto: function () {
          return this.set(0);
        }
      },
      reload: function () {
        state.sourceIndex = 0;
        state.reloaded = false;
        startPlayback(state.urls[0]);
        return { ok: true };
      },
      destroy: function () {
        destroyPlayer();
        return { ok: true };
      }
    };

    window.WebTV = window.WebTV || {};
    window.WebTV.player = playerAPI;
    window.WebTVPlayer = playerAPI;

    // ─── Comandos vindos do parent ──────────────────────────────────

    function onCommand(data) {
      var command = data.command;
      var args = data.args || [];
      var result;
      try {
        if (command === 'getStatus') {
          result = getStatus();
        } else if (command === 'qualitySet') {
          result = playerAPI.quality.set(args[0]);
        } else if (command === 'qualityGetLevels') {
          result = playerAPI.quality.getLevels();
        } else if (command === 'qualityGetCurrent') {
          result = playerAPI.quality.getCurrent();
        } else if (typeof playerAPI[command] === 'function') {
          result = playerAPI[command].apply(playerAPI, args);
        } else {
          result = { ok: false, reason: 'unknown command: ' + command };
        }
      } catch (e) {
        result = { ok: false, reason: String(e) };
      }

      if (result && typeof result.then === 'function') {
        result.then(
          function (value) {
            respond(data.id, value);
          },
          function (error) {
            respond(data.id, { ok: false, reason: String(error) });
          }
        );
      } else {
        respond(data.id, result);
      }
    }

    function onWindowMessage(event) {
      if (event.source !== window.parent) return;
      var data = event.data;
      if (!data || data.source !== 'webtv') return;

      if (data.type === 'hello') {
        respond(data.id, getStatus());
        postPlayerEvent('player:ready', getStatus());
        return;
      }
      if (data.type === 'command') {
        onCommand(data);
        return;
      }
      // Nome/logo do canal (vem do catálogo, via o frontend-v2 -> parent).
      // A página do player só tem o slug; sem isso a faixa mostraria
      // "Adultswim" sem logo.
      if (data.type === 'channel-info') {
        var info = {
          name: String(data.name || '').trim(),
          image: String(data.image || '').trim()
        };
        if (info.name || info.image) {
          state.channelInfo = info;
          infoLogoFailed = '';
          var box = document.getElementById('webtv-rdcanais-info-logo');
          if (box) box.classList.remove('no-logo');
          // Faixa já visível: repinta com os dados novos na hora.
          if (infoEl && infoEl.classList.contains('ch')) paintInfo();
          log('channel-info recebido', info.name);
        }
      }
    }

    function destroyPlayer() {
      if (state.destroyed) return;
      state.destroyed = true;
      cleanupCapture();
      destroyHls();
      if (state.playerAdObserver) {
        try { state.playerAdObserver.disconnect(); } catch (e) {}
        state.playerAdObserver = null;
      }
      if (state.infoTimer) {
        clearTimeout(state.infoTimer);
        state.infoTimer = null;
      }
      // Relógio da faixa de info (1/s) - sem isso o intervalo sobrevive ao
      // destroy e fica rodando numa página que não existe mais.
      if (state.infoClockTimer) {
        clearInterval(state.infoClockTimer);
        state.infoClockTimer = null;
      }
      try {
        var shield = document.getElementById('webtv-player-click-shield');
        if (shield) shield.parentNode.removeChild(shield);
      } catch (e) {}
      try {
        var infoEl = document.getElementById('webtv-rdcanais-info');
        if (infoEl) infoEl.classList.remove('ch');
      } catch (e) {}
      try {
        window.removeEventListener('message', onWindowMessage);
      } catch (e) {}
    }

    window.addEventListener('message', onWindowMessage);
    window.addEventListener('pagehide', destroyPlayer);
    window.addEventListener('beforeunload', destroyPlayer);

    installCapture();
    log('player branch ativo em', location.hostname, 'type=' + state.playerType, 'v' + SCRIPT_VERSION);
  }

  // ─────────────────────────────────────────────────────────────────
  // PARENT (rdcanais.cc / embedzaum.st)
  // ─────────────────────────────────────────────────────────────────

  function startParent() {
    log('startParent() called');
    var markerKey = MARKER + '_parent_v' + SCRIPT_VERSION;
    if (window[markerKey]) {
      log('startParent: already initialized v' + SCRIPT_VERSION);
      return;
    }
    // Limpa versões antigas
    for (var k in window) {
      if (k.indexOf(MARKER + '_parent_v') === 0 && k !== markerKey) {
        try { delete window[k]; } catch (e) {}
      }
    }
    window[markerKey] = SCRIPT_VERSION;
    // Marcador **sem versao** (contrato publico / teste de integracao).
    window[MARKER + '_parent'] = SCRIPT_VERSION;
    // O handler de erro do player original recarrega o TOPO
    // (`top.location.reload()`) quando destruímos o pipeline dele no
    // iframe. O escudo no parent neutraliza esse reload já — ele é
    // ativado junto com o branch do parent.
    installNavigationShield();
    activateNavigationShield();

    var state = {
      iframe: null,
      iframeWindow: null,
      pending: {},
      seq: 0,
      helloSeq: 0,
      helloTimer: null,
      helloDeadline: null,
      ready: false,
      lastStatus: null,
      findObserver: null,
      findTimer: null,
      findDeadline: null,
      bodyObserver: null,
      styleGuardTimer: null,
      destroyed: false
    };

    // Bloqueia navegação programática para domínios de anúncio conhecidos
    var AD_DOMAINS = [
      'pyppo.com', 'ay267.com', 'llvpn.com', 'dtscout.com', 'histats.com',
      'shopee.com.br', 'afu.php', 'tag.min.js', 'beacon.min.js', 'deo.shopeemobile.com'
    ];
    function isAdUrl(url) {
      try {
        var u = new URL(url);
        for (var i = 0; i < AD_DOMAINS.length; i++) {
          if (u.hostname.indexOf(AD_DOMAINS[i]) !== -1) return true;
        }
        if (u.protocol === 'intent:') return true;
      } catch (e) {}
      return false;
    }

    // Intercepta assign/replace/href setter (window.location não é redefinível)
    var origHrefSet;
    try {
      var locDesc = Object.getOwnPropertyDescriptor(window.location, 'href');
      if (locDesc && locDesc.set) {
        origHrefSet = locDesc.set;
        Object.defineProperty(window.location, 'href', {
          get: locDesc.get,
          set: function (val) {
            if (isAdUrl(val)) { log('BLOCKED location.href= to ad:', val); return; }
            origHrefSet.call(window.location, val);
          },
          configurable: true
        });
      }
    } catch (e) { log('could not wrap location.href', e); }

    try {
      var origAssign = window.location.assign;
      var origReplace = window.location.replace;
      window.location.assign = function (url) {
        if (isAdUrl(url)) { log('BLOCKED location.assign to ad:', url); return; }
        origAssign.call(window.location, url);
      };
      window.location.replace = function (url) {
        if (isAdUrl(url)) { log('BLOCKED location.replace to ad:', url); return; }
        origReplace.call(window.location, url);
      };
    } catch (e) { log('could not wrap assign/replace', e); }

    // Fallback: detecta mudança de URL via timer (para meta refresh, etc.)
    var lastHref = window.location.href;
    var urlCheckTimer = setInterval(function () {
      if (state.destroyed) { clearInterval(urlCheckTimer); return; }
      var curr = window.location.href;
      if (curr !== lastHref) {
        lastHref = curr;
        if (isAdUrl(curr)) {
          log('BLOCKED navigation detected via timer, forcing back:', curr);
          try { window.stop(); } catch (e) {}
          try { window.location.href = 'about:blank'; } catch (e) {}
        }
      }
    }, 500);

    function postParentEvent(name, payload) {
      var event = {
        source: 'webtv',
        name: name,
        payload: payload || {},
        timestamp: now()
      };
      try {
        window.dispatchEvent(new CustomEvent('webtv:event', { detail: event }));
      } catch (e) {}
      try {
        if (window.WebTV && window.WebTV.events && window.WebTV.events.emit) {
          window.WebTV.events.emit(name, payload);
        }
      } catch (e) {}
      try {
        if (window.WebViewBridge && window.WebViewBridge.postMessage) {
          window.WebViewBridge.postMessage(JSON.stringify(event));
        }
      } catch (e) {}
    }

    /**
     * Encontra o iframe do player.
     *
     * ## Por que não basta casar o host
     *
     * O host do player **rotaciona** (`temperosdatia.site`,
     * `mastruzcomleite.site`, `queijoquente.click`, ...). Casar com uma
     * lista fixa faz o parent não encontrar o iframe - e aí:
     *   - o player não vai para fullscreen;
     *   - o clique é engolido pelo shield (que não tem para quem repassar);
     *   - os eventos do iframe não chegam ao app.
     *
     * ## Estratégia
     *
     *  1. Host conhecido (`PLAYER_HOSTS`) → achou.
     *  2. Host de anúncio (`AD_HOSTS`) → ignora.
     *  3. Caso contrário, o **maior** iframe não-anúncio: o player ocupa a
     *     tela inteira (1000x700 no layout do rdcanais) e o banner de
     *     anúncio é pequeno.
     */
    function queryPlayerIframe() {
      var iframes = document.querySelectorAll('iframe');
      var best = null;
      var bestArea = 0;
      for (var i = 0; i < iframes.length; i++) {
        var iframe = iframes[i];
        var src = iframe.src || '';
        if (!src || src === 'about:blank') continue;
        var host = hostOf(src);
        if (PLAYER_HOSTS[host]) return iframe;
        if (AD_HOSTS[host]) continue;
        var area = 0;
        try {
          var rect = iframe.getBoundingClientRect();
          if (rect) area = rect.width * rect.height;
        } catch (e) {}
        if (!best || area > bestArea) {
          best = iframe;
          bestArea = area;
        }
      }
      return best;
    }

    function isAncestor(el, node) {
      while (node) {
        if (node === el) return true;
        node = node.parentNode;
      }
      return false;
    }

    function installClickShield() {
      try {
        if (document.getElementById('webtv-click-shield')) {
          log('click shield already exists');
          return;
        }
        // No document-start o `documentElement` ainda pode nao existir
        // (o script roda antes do parse do documento). Sem esse guarda o
        // appendChild estoura e o shield - que bloqueia a navegacao do
        // site - nunca e instalado.
        if (!document.documentElement) {
          log('click shield adiado: documento ainda sem documentElement');
          whenDocumentReady(installClickShield);
          return;
        }
        var shield = document.createElement('div');
        shield.id = 'webtv-click-shield';
        // shield logo abaixo do iframe (2147483647), captura TUDO e BLOQUEIA navegação
        shield.style.cssText = 'position:fixed!important;inset:0!important;z-index:2147483646!important;background:transparent!important;pointer-events:auto!important;display:block!important;touch-action:none!important';
        document.documentElement.appendChild(shield);
        // Bloqueia TUDO: click, mousedown, touchstart, pointerdown
        function block(e) {
          e.preventDefault();
          e.stopPropagation();
          e.stopImmediatePropagation();
          // Reencaminha pro iframe se existir
          if (state.iframe && state.iframe.contentWindow) {
            try {
              var rect = state.iframe.getBoundingClientRect();
              var cx = e.clientX !== undefined ? e.clientX : (e.touches ? e.touches[0].clientX : 0);
              var cy = e.clientY !== undefined ? e.clientY : (e.touches ? e.touches[0].clientY : 0);
              var relX = cx - rect.left;
              var relY = cy - rect.top;
              state.iframe.contentWindow.dispatchEvent(new MouseEvent('click', {
                view: state.iframe.contentWindow,
                bubbles: true,
                cancelable: true,
                clientX: relX,
                clientY: relY,
                screenX: e.screenX,
                screenY: e.screenY
              }));
            } catch (err) {}
          }
          return false;
        }
        ['click', 'mousedown', 'mouseup', 'touchstart', 'touchend', 'pointerdown', 'pointerup'].forEach(function (type) {
          shield.addEventListener(type, block, true);
        });
        if (state.iframe) {
          state.iframe.style.setProperty('pointer-events', 'auto', 'important');
        }
        if (document.body) {
          document.body.style.setProperty('pointer-events', 'none', 'important');
        }
        log('click shield installed (blocks all)');
      } catch (e) {
        log('click shield error', e);
      }
    }

    function startStyleGuard() {
      if (state.styleGuardTimer) return;
      state.styleGuardTimer = setInterval(function () {
        if (!state.iframe) return;
        makeFullscreen(state.iframe);
        try { state.iframe.style.setProperty('z-index', '2147483647', 'important'); } catch (e) {}
        if (document.body) {
          document.body.style.setProperty('pointer-events', 'none', 'important');
          document.body.style.setProperty('overflow', 'hidden', 'important');
        }
        killHighZOverlays();
      }, 2000);
    }

    function killHighZOverlays() {
      if (!document.body) return;
      var kids = document.body.children;
      for (var i = kids.length - 1; i >= 0; i--) {
        var el = kids[i];
        if (el === state.iframe || (state.iframe && state.iframe.contains(el))) continue;
        if (el.id === 'webtv-click-shield') continue;
        try {
          var cs = getComputedStyle(el);
          var z = parseInt(cs.zIndex, 10);
          // Remove qualquer coisa com z-index >= do shield (2147483646)
          if (!isNaN(z) && z >= 2147483646) {
            el.parentNode.removeChild(el);
            log('removed high-z overlay', el.tagName, '#' + el.id, 'z=' + z);
          }
        } catch (e) {}
      }
    }

    function hideOtherElements() {
      var iframe = state.iframe;
      if (!iframe || !document.body) return;
      var kids = document.body.children;
      for (var i = 0; i < kids.length; i++) {
        var el = kids[i];
        if (el === iframe || isAncestor(el, iframe)) continue;
        var tag = el.tagName;
        if (
          tag === 'SCRIPT' ||
          tag === 'STYLE' ||
          tag === 'LINK' ||
          tag === 'META' ||
          tag === 'NOSCRIPT' ||
          tag === 'TEMPLATE'
        ) {
          continue;
        }
        try {
          el.style.setProperty('display', 'none', 'important');
          el.style.setProperty('visibility', 'hidden', 'important');
          el.style.setProperty('pointer-events', 'none', 'important');
        } catch (e) {}
      }
    }

    function makeFullscreen(iframe) {
      try {
        var s = iframe.style;
        s.setProperty('position', 'fixed', 'important');
        s.setProperty('inset', '0', 'important');
        s.setProperty('top', '0', 'important');
        s.setProperty('left', '0', 'important');
        s.setProperty('width', '100vw', 'important');
        s.setProperty('height', '100vh', 'important');
        s.setProperty('z-index', '2147483646', 'important');
        s.setProperty('border', '0', 'important');
        s.setProperty('background', '#000', 'important');
        s.setProperty('display', 'block', 'important');
      } catch (e) {}

      try {
        document.documentElement.style.setProperty('background', '#000', 'important');
        if (document.body) {
          document.body.style.setProperty('margin', '0', 'important');
          document.body.style.setProperty('padding', '0', 'important');
          document.body.style.setProperty('overflow', 'hidden', 'important');
          document.body.style.setProperty('background', '#000', 'important');
        }
      } catch (e) {}
    }

    /**
     * O iframe do mastruz não tem `allow="autoplay"`. Nesse caso
     * recriamos o iframe com a Permissions Policy correta (o reload
     * também renova o token do data-c).
     */
    function ensureAutoplay(iframe) {
      var allow = iframe.getAttribute('allow') || '';
      if (allow.indexOf('autoplay') !== -1) return iframe;
      try {
        var replacement = iframe.cloneNode(false);
        replacement.setAttribute(
          'allow',
          'autoplay; encrypted-media; fullscreen; picture-in-picture'
        );
        replacement.setAttribute('allowfullscreen', '');
        iframe.parentNode.replaceChild(replacement, iframe);
        log('iframe recriado com allow=autoplay');
        return replacement;
      } catch (e) {
        return iframe;
      }
    }

    function sendHello() {
      if (!state.iframeWindow) return;
      try {
        state.iframeWindow.postMessage(
          { source: 'webtv', type: 'hello', id: 'h' + ++state.helloSeq },
          '*'
        );
      } catch (e) {}
      // Toda vez que o handshake roda, renova os dados do canal: o iframe
      // pode ter recarregado (ensureAutoplay o recreia) e perdido a faixa.
      sendChannelInfo();
    }

    /**
     * Repassa nome/logo do canal ao iframe do player.
     *
     * O frontend-v2 define `window.__webtv_channel_info` no documento do
     * parent (prefixo entregue ao app pelo `channelInfoScript`). A página do
     * player é cross-origin em host rotativo e só tem o slug - sem esses
     * dados a faixa de info mostraria "Adultswim" sem logo.
     */
    function sendChannelInfo() {
      if (!state.iframeWindow) return;
      var name = '';
      var image = '';
      var raw = window.__webtv_channel_info;
      if (raw && typeof raw === 'object') {
        name = String(raw.name || '').trim();
        image = String(raw.image || '').trim();
      }
      // Sem o prefixo do frontend (a v1 nao entrega os dados do catalogo), o
      // nome sai do canal ativo: o Kotlin e o desktop injetam
      // `__webtvActiveChannelName` na pagina antes de abrir o player. Assim a
      // faixa mostra "Adult Swim" e nao o slug "adultswim" tambem no Android.
      // Logo nao tem equivalente: ele so existe no catalogo, que a v1 nao
      // repassa - nesse caso a faixa fica so com o nome e o horario.
      if (!name) name = String(window.__webtvActiveChannelName || '').trim();
      if (!name && !image) return;
      try {
        state.iframeWindow.postMessage(
          { source: 'webtv', type: 'channel-info', name: name, image: image },
          '*'
        );
      } catch (e) {}
    }

    function stopHello() {
      if (state.helloTimer) {
        clearInterval(state.helloTimer);
        state.helloTimer = null;
      }
      if (state.helloDeadline) {
        clearTimeout(state.helloDeadline);
        state.helloDeadline = null;
      }
    }

    function sendCommand(command, args) {
      return new Promise(function (resolve) {
        if (!state.iframeWindow) {
          resolve({ ok: false, reason: 'no iframe' });
          return;
        }
        var id = 'c' + ++state.seq;
        state.pending[id] = resolve;
        try {
          state.iframeWindow.postMessage(
            {
              source: 'webtv',
              type: 'command',
              command: command,
              args: args || [],
              id: id
            },
            '*'
          );
        } catch (e) {
          delete state.pending[id];
          resolve({ ok: false, reason: String(e) });
          return;
        }
        setTimeout(function () {
          if (state.pending[id]) {
            delete state.pending[id];
            resolve({ ok: false, reason: 'timeout' });
          }
        }, 5000);
      });
    }

    function mergeStatus(status, name, payload) {
      var merged = status || {};
      if (name === 'player:ready' || name === 'player:loaded') {
        if (payload && typeof payload === 'object') merged = payload;
      } else if (payload && typeof payload === 'object') {
        for (var key in payload) {
          if (Object.prototype.hasOwnProperty.call(payload, key)) {
            merged[key] = payload[key];
          }
        }
      }
      merged.found = merged.found !== false;
      return merged;
    }

    function onParentMessage(event) {
      if (!state.iframeWindow || event.source !== state.iframeWindow) return;
      var data = event.data;
      if (!data || data.source !== 'webtv') return;

      if (data.type === 'event') {
        state.lastStatus = mergeStatus(state.lastStatus, data.name, data.payload);
        // O player pode ter carregado depois do prefixo `__webtv_channel_info`
        // (a ordem dos document-start não é garantida): renova sempre.
        sendChannelInfo();
        postParentEvent(data.name, data.payload);
        return;
      }

      if (data.type === 'ready') {
        state.ready = true;
        if (data.payload) state.lastStatus = data.payload;
        sendChannelInfo();
        stopHello();
        postParentEvent('player:ready', data.payload || {});
        return;
      }

      if (data.type === 'response' && data.id && state.pending[data.id]) {
        var resolve = state.pending[data.id];
        delete state.pending[data.id];
        resolve(data.result);
      }
    }

    var parentPlayerAPI = {
      play: function () {
        return sendCommand('play');
      },
      pause: function () {
        return sendCommand('pause');
      },
      stop: function () {
        return sendCommand('stop');
      },
      seek: function (time) {
        return sendCommand('seek', [time]);
      },
      rewind: function (seconds) {
        return sendCommand('rewind', [seconds]);
      },
      forward: function (seconds) {
        return sendCommand('forward', [seconds]);
      },
      volumeUp: function (step) {
        return sendCommand('volumeUp', [step]);
      },
      volumeDown: function (step) {
        return sendCommand('volumeDown', [step]);
      },
      mute: function () {
        return sendCommand('mute');
      },
      unmute: function () {
        return sendCommand('unmute');
      },
      fullscreen: function () {
        return { ok: true };
      },
      getStatus: function () {
        return state.lastStatus || { found: false, pending: true };
      },
      quality: {
        getLevels: function () {
          return state.lastStatus && state.lastStatus.quality
            ? state.lastStatus.quality.levels
            : [];
        },
        getCurrent: function () {
          return state.lastStatus && state.lastStatus.quality
            ? state.lastStatus.quality.current
            : 0;
        },
        set: function (index) {
          return sendCommand('qualitySet', [index]);
        },
        setAuto: function () {
          return sendCommand('qualitySet', [0]);
        }
      },
      reload: function () {
        return sendCommand('reload');
      },
      destroy: function () {
        return sendCommand('destroy');
      }
    };

    function setupParent(iframe) {
      if (state.iframe) return;
      iframe = ensureAutoplay(iframe);
      state.iframe = iframe;
      state.iframeWindow = iframe.contentWindow;

      makeFullscreen(iframe);
      hideOtherElements();
      installClickShield();
      startStyleGuard();
      // Garante que o iframe esteja no topo absoluto
      try {
        iframe.style.setProperty('z-index', '2147483647', 'important');
      } catch (e) {}

      try {
        state.bodyObserver = new MutationObserver(function (mutations) {
          hideOtherElements();
          killHighZOverlays();
        });
        state.bodyObserver.observe(document.body, { childList: true, subtree: true });
        // NÃO desconecta — mantém ativo enquanto o parent estiver aberto
      } catch (e) {}

      window.addEventListener('message', onParentMessage);

      window.WebTV = window.WebTV || {};
      window.WebTV.player = parentPlayerAPI;
      window.WebTVPlayer = parentPlayerAPI;

      // Atualiza shield com o iframe encontrado
      if (state.iframe) {
        state.iframe.style.setProperty('pointer-events', 'auto', 'important');
      }

      state.helloTimer = setInterval(sendHello, 500);
      state.helloDeadline = setTimeout(stopHello, 15000);
      sendHello();

      var channelId = window.__webtvActiveChannelId;
      if (channelId) {
        postParentEvent('player:opened', {
          channelId: String(channelId),
          channelName: String(window.__webtvActiveChannelName || ''),
          url: iframe.src
        });
      }

      log('parent branch ativo em', location.hostname, 'iframe=' + iframe.src);
    }

    function cleanupFind() {
      if (state.findObserver) {
        try {
          state.findObserver.disconnect();
        } catch (e) {}
        state.findObserver = null;
      }
      if (state.findTimer) {
        clearInterval(state.findTimer);
        state.findTimer = null;
      }
      if (state.findDeadline) {
        clearTimeout(state.findDeadline);
        state.findDeadline = null;
      }
    }

    function findPlayerIframe() {
      var found = queryPlayerIframe();
      if (found) {
        setupParent(found);
        return;
      }

      try {
        state.findObserver = new MutationObserver(function () {
          var iframe = queryPlayerIframe();
          if (iframe) {
            cleanupFind();
            setupParent(iframe);
          }
        });
        state.findObserver.observe(document.documentElement || document, {
          childList: true,
          subtree: true
        });
      } catch (e) {}

      state.findTimer = setInterval(function () {
        var iframe = queryPlayerIframe();
        if (iframe) {
          cleanupFind();
          setupParent(iframe);
        }
      }, 250);

      state.findDeadline = setTimeout(function () {
        cleanupFind();
        if (!state.iframe) {
          log('iframe do player não encontrado');
          postParentEvent('player:error', { message: 'player iframe not found' });
        }
      }, IFRAME_TIMEOUT_MS);
    }

    function destroyParent() {
      if (state.destroyed) return;
      state.destroyed = true;
      cleanupFind();
      stopHello();
      if (state.bodyObserver) {
        try {
          state.bodyObserver.disconnect();
        } catch (e) {}
        state.bodyObserver = null;
      }
      if (state.styleGuardTimer) {
        clearInterval(state.styleGuardTimer);
        state.styleGuardTimer = null;
      }
      try {
        var shield = document.getElementById('webtv-click-shield');
        if (shield) shield.parentNode.removeChild(shield);
      } catch (e) {}
      try {
        if (document.body) {
          document.body.style.removeProperty('pointer-events');
          document.body.style.removeProperty('overflow');
        }
      } catch (e) {}
      try {
        window.removeEventListener('message', onParentMessage);
      } catch (e) {}
      state.pending = {};
    }

    window.addEventListener('pagehide', destroyParent);
    window.addEventListener('beforeunload', destroyParent);

    // INSTALA SHIELD IMEDIATAMENTE — não espera o iframe
    installClickShield();
    // Também inicia o style guard já
    startStyleGuard();

    findPlayerIframe();
    log('parent branch carregado em', location.hostname, 'v' + SCRIPT_VERSION);
  }

  // ─────────────────────────────────────────────────────────────────
  // DETECÇÃO DO PLAYER LEGADO EM HOST DESCONHECIDO
  // ─────────────────────────────────────────────────────────────────

  /**
   * Espera o player legado (`#player[data-c]`) aparecer em um host que
   * não está na lista de `PLAYER_HOSTS`.
   *
   * ## Por que
   *
   * O rdcanais rotaciona o domínio do iframe do player. Hardcodar a lista
   * quebra a cada rotação: o script não entra no branch do player e o
   * Clappr/P2P (pesado, baseado em WebRTC) fica rodando no lugar do
   * Hls.js.
   *
   * A **assinatura no DOM** é estável entre as rotações: o player legado
   * sempre traz `<div id="player" data-c="...">`, e o script deferred do
   * site lê (e remove) esse atributo. O `MutationObserver` roda no
   * document-start, então captura o `data-c` **antes** do script do site.
   *
   * ## Por que é silencioso
   *
   * Numa página que não é player nenhum, nada acontece: sem overlay
   * de erro e sem evento `player:error` - só silêncio. Se aparecer
   * player novo (JWPlayer/Bitmovin, sem `data-c`), o branch genérico
   * assume (`startPlayer('bitmovin'|'jw'|'generic')` + captura genérica).
   */
  function watchLegacyPlayer() {
    var deadline = now() + LEGACY_WATCH_TIMEOUT_MS;
    var started = false;
    var timer = null;
    var observer = null;

    function hasLegacyPlayer() {
      try {
        return !!document.querySelector('#player[data-c]');
      } catch (e) {
        return false;
      }
    }

    // Player novo (JWPlayer/Bitmovin) em host rotativo desconhecido:
    // container #player sem data-c + lib do player presente, ou a
    // lib do Bitmovin com um <video> já montado.
    function hasGenericPlayer() {
      try {
        var hasJwLib =
          typeof window.jwplayer === 'function' ||
          !!document.querySelector('script[src*="jwplayer" i]');
        if (hasJwLib && document.querySelector('#player')) return true;
        if (window.bitmovin) return true;
        if (
          document.querySelector('script[src*="bitmovin" i]') &&
          document.querySelector('video')
        ) {
          return true;
        }
      } catch (e) {}
      return false;
    }

    function cleanup() {
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
      if (observer) {
        try { observer.disconnect(); } catch (e) {}
        observer = null;
      }
    }

    /**
     * Tipo do player pela assinatura da página (host rotativo).
     *
     *  - `legacy`: `#player[data-c]` (Clappr do rdcanais.cc antigo);
     *  - `bitmovin`: lib/video do Bitmovin (DASH `.mpd`);
     *  - `jw`: lib do JWPlayer (HLS);
     *  - `generic`: nenhum dos três — captura genérica mesmo assim.
     */
    function detectPlayerType() {
      try {
        if (document.querySelector('#player[data-c]')) return 'legacy';
        if (
          window.bitmovin ||
          document.querySelector('script[src*="bitmovin" i]') ||
          document.querySelector('video[id*="bitmovin" i]')
        ) {
          return 'bitmovin';
        }
        if (
          typeof window.jwplayer === 'function' ||
          document.querySelector('script[src*="jwplayer" i]')
        ) {
          return 'jw';
        }
      } catch (e) {}
      return 'generic';
    }

    function begin() {
      if (started) return;
      started = true;
      cleanup();
      var detected = detectPlayerType();
      log('player ' + detected + ' detectado em', location.hostname);
      startPlayer(detected);
    }

    timer = setInterval(function () {
      if (hasLegacyPlayer() || hasGenericPlayer()) {
        begin();
        return;
      }
      if (now() > deadline) cleanup();
    }, 50);

    try {
      observer = new MutationObserver(function () {
        if (hasLegacyPlayer() || hasGenericPlayer()) begin();
      });
      observer.observe(document.documentElement || document, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['data-c']
      });
    } catch (e) {}
  }

  // ─── Bootstrap ───────────────────────────────────────────────────

  var host = hostOf(location.href);
  log('BOOTSTRAP host=' + host + ' PLAYER_HOSTS=' + Object.keys(PLAYER_HOSTS).join(',') + ' PARENT_HOSTS=' + Object.keys(PARENT_HOSTS).join(','));
  if (PLAYER_HOSTS[host]) {
    log('-> starting PLAYER branch type=' + playerTypeForHost(host));
    startPlayer(playerTypeForHost(host));
  } else if (PARENT_HOSTS[host]) {
    log('-> starting PARENT branch');
    startParent();
  } else {
    // Host desconhecido: pode ser o player legado em um domínio rotativo.
    log('-> host desconhecido: aguardando #player[data-c]');
    watchLegacyPlayer();
  }
})();
