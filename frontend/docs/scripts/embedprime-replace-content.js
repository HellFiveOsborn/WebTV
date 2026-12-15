/**
 * WebTV — Injeção para embedprime.lat
 *
 * Substitui o player do EmbedPrime (`/pl/player.js` + Hls.js próprio)
 * por um player Hls.js nosso, preservando o contrato WebTV
 * (window.WebTV.events / player).
 *
 * O guard anti-adblock da página (`/pl/guard.js`) é neutralizado em
 * camadas — ver seção 2b: ele verifica um bait (div de anúncio) e o
 * stub `/pl/ads/adsbygoogle.js` (`window.__pe_ad`) no início e a cada
 * 15s, além de um fetch ao Google; ao "detectar" adblock, mostra
 * `#pe-guard` fullscreen, esconde `body>*` e mata todo `<video>` via
 * MutationObserver. Como nossa troca de DOM remove o bait uma vez,
 * qualquer disparo posterior do guard reinstalava o overlay por cima
 * do nosso player. Defesa: `__pe_ad=1`, CSS do bait sempre visível,
 * fetch do Google fingido durante a captura, varredura do overlay e
 * troca do `documentElement` inteiro (o observer do guard fica órfão
 * no nó antigo e para de disparar).
 *
 * Comportamento:
 *   1. Mantém window.WebTV.* intacto (appBridge.js não é removido)
 *   2. Descobre a URL do stream ANTES de substituir o DOM
 *   3. Substitui <body> por DOM mínimo (1 <video> fullscreen)
 *   4. Carrega hls.js via CDN e reproduz (config Android TV 1.5GB)
 *   5. Expõe window.WebTV.player.* (contrato EVENTS_API.md)
 *   6. Emite eventos padronizados via postMessage + CustomEvent
 *
 * Descoberta da URL (fallback chain):
 *   1. API do player — mesma que /pl/player.js usa:
 *        canal: GET /api/player/canais/<slug>
 *        jogo:  GET /api/player/jogos?e=<game_slug>  (ou /api/player/jogos/<id>)
 *      Resposta JSON: {tipo:"m3u8", stream:"https://.../index.m3u8"}
 *      (tipo != m3u8 com `embed` vira iframe fullscreen externo)
 *   2. Performance entries — manifesto raiz (/index.m3u8) já buscado
 *      pelo player original antes da injeção
 *   3. Hook de XHR/fetch — captura o primeiro manifesto raiz pedido
 *   4. Inspeção de scripts inline em busca de URL .m3u8
 *
 * Antes de carregar o nosso Hls.js, o player original é desmontado
 * (instância Hls.js destruída + mídia pausada + rede de stream
 * bloqueada durante a troca) para não tocar áudio em paralelo.
 *
 * O init() deles é ASSÍNCRONO (guard → fetch API → followRedirects →
 * só então `new Hls` + attachMedia(vp) + canplay→play). Um teardown
 * one-shot no bootstrap perde a corrida quando eles criam o Hls
 * DURANTE a nossa descoberta: a instância nascia depois da limpeza,
 * o elemento #vp era destacado pelo replaceDocument ainda ligado à
 * instância viva e, após liberarmos os wrappers, tocava em paralelo
 * com atraso audível ("duas reproduções"). Defesa em camadas na
 * seção 9: referências de mídia originais capturadas, play() delas
 * bloqueado, silenciamento contínuo (pause+mute+destroy) varrendo a
 * cada 1s e segundo teardown imediatamente antes da troca de DOM.
 * Os redirects do stream são resolvidos antes do loadSource
 * (fetch GET seguindo redirects; fallback /api/player/resolve,
 * igual ao player.js deles).
 *
 * Funciona nas páginas /e/?canal=<slug> e /e/?e=<game_slug> sem
 * alterar o script. Sem hardcodar canal, CDN ou token.
 */
(function() {
  'use strict';

  if (window['__webtv_embedprime_replace']) return;
  window['__webtv_embedprime_replace'] = true;

  // ─── 1. Persistência de áudio (padrão EVENTS_API.md) ────────────
  if (sessionStorage.getItem('webtv_audio_unlocked')) window._webtvAudioUnlocked = true;

  // ─── 2. Hook muted — protege contra re-mute após unlock ────────
  try {
    var _md = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'muted');
    if (_md && _md.set && !window.__webtv_muted_hook) {
      window.__webtv_muted_hook = true;
      var _oms = _md.set;
      Object.defineProperty(HTMLMediaElement.prototype, 'muted', {
        get: _md.get,
        set: function(v) {
          if (window._webtvAudioUnlocked && v === true && !window._webtvRemoteMute) return;
          _oms.call(this, v);
        }
      });
    }
  } catch (e) {}

  // ─── 2b. Neutralização do guard anti-AdBlock (/pl/guard.js) ─────
  // O guard (IIFE já executado quando injetamos tarde no Android)
  // re-verifica bait+stub a cada 15s e pode disparar DEPOIS da nossa
  // troca de DOM. Camadas:
  //   1. `__pe_ad = 1` — baitScript() do guard lê essa flag no onload.
  //   2. CSS do bait sempre visível (!important) — vence o
  //      display:none cosmético de bloqueadores.
  //   3. Fetch do Google fingido OK durante a captura (wrapper) —
  //      baitNetwork() só conta "adblock" se esse fetch falhar.
  //   4. Troca do documentElement (replaceDocument) — o observer do
  //      guard, preso ao <html> antigo, morre junto.
  //   5. Varredura contínua de #pe-guard/#pe-guard-css (rede de
  //      segurança para disparo tardio).
  try { window.__pe_ad = 1; } catch (e) {}

  var GUARD_BAIT_CSS =
    '.ad.adsbox.ad-banner.adsbygoogle.pub_300x250.text-ad.textAd.banner_ad.ad-placement{' +
    'display:block!important;visibility:visible!important;height:250px!important}';

  function guardBaitCssTag() {
    return '<style id="webtv-guard-bait-css">' + GUARD_BAIT_CSS + '</style>';
  }

  /**
   * Esconde o overlay do guard SEM removê-lo do DOM.
   *
   * Remover `#pe-guard` é armadilha: o MutationObserver do guard
   * (childList/subtree na raiz) o reinsere a cada mutação — e a nossa
   * remoção vira outra mutação... loop infinito de mutações travando
   * a página (observado em teste). Já mudar `style` é mutação de
   * atributo, fora do escopo dos dois observers: o overlay fica
   * invisível e nada mais dispara. O CSS `#pe-guard-css`
   * (`body>*:not(#pe-guard){display:none}`) pode ser REMOVIDO: a
   * remoção não é addedNode, o callback do guard só confere que o
   * elemento ainda está lá (está, escondido) e nada reinsere.
   * Depois da troca do documentElement, o observer do guard morre
   * junto com a raiz antiga e este sweep vira só rede de segurança.
   */
  function killGuardOverlay() {
    try {
      var gc = document.getElementById('pe-guard-css');
      if (gc) { try { gc.remove(); } catch (e) {} }
      var g = document.getElementById('pe-guard');
      if (g && g.style.display !== 'none') {
        g.style.setProperty('display', 'none', 'important');
        g.style.setProperty('visibility', 'hidden', 'important');
        g.style.setProperty('pointer-events', 'none', 'important');
      }
    } catch (e) {}
  }

  var _guardSweepTimer = null;

  function startGuardSweep() {
    killGuardOverlay();
    try {
      // Re-observar a raiz ATUAL: após replaceDocument, um observer
      // criado na raiz antiga fica órfão (mesmo destino do observer
      // do guard — que é justamente o que queremos para o dele).
      if (window.__webtv_guard_obs) {
        try { window.__webtv_guard_obs.disconnect(); } catch (e) {}
      }
      var obs = new MutationObserver(function() { killGuardOverlay(); });
      obs.observe(document.documentElement, { childList: true, subtree: true });
      window.__webtv_guard_obs = obs;
    } catch (e) {}
    if (!_guardSweepTimer) {
      _guardSweepTimer = setInterval(function() {
        killGuardOverlay();
        revivePlayerIfKilled();
        // Rede anti-áudio-duplicado: se o player original (re)nasceu
        // após o bootstrap, pausa/muta/destrói de novo (seção 9).
        silenceOriginalPlayers();
      }, 1000);
    }
  }

  /**
   * Se o guard disparar DEPOIS da tomada, o killMedia() dele remove
   * nosso <video> do DOM (o overlay a gente esconde, mas o elemento
   * já era). O latch `blocked` dele impede novo disparo, então basta
   * remontar o player uma vez (cooldown de 10s contra ping-pong).
   */
  var _lastRevive = 0;

  function revivePlayerIfKilled() {
    try {
      if (!_discovered || _discovered.embed) return;
      if (findVideo()) return;
      var now = Date.now();
      if (now - _lastRevive < 10000) return;
      _lastRevive = now;
      replaceDOM();
      initPlayer();
    } catch (e) {}
  }

  // CSS do bait já no documento atual (antes da troca de DOM): o
  // próximo tick do guard (15s) já encontra o bait "visível".
  try {
    var _baitStyle = document.createElement('style');
    _baitStyle.id = 'webtv-guard-bait-css';
    _baitStyle.textContent = GUARD_BAIT_CSS;
    (document.head || document.documentElement).appendChild(_baitStyle);
  } catch (e) {}

  // ─── 3. Constantes e estado ─────────────────────────────────────
  var VIDEO_SELECTOR = '#webtv-player-video';
  var HLSJS_CDN = 'https://cdn.jsdelivr.net/npm/hls.js@1.5.13/dist/hls.min.js';
  var _pageTitle = document.title || 'WebTV';
  var _discovered = null; // {url} (HLS/mp4) ou {embed} (iframe externo)
  var _discoverPromise = null;
  var _discoveredInfo = { name: '', image: '' }; // nome/logo p/ faixa de info
  var _infoHideTimer = null;
  var _infoClockTimer = null;
  var _infoLogoFailed = '';

  // ─── 4. Wrappers de rede (captura + bloqueio do player original) ─
  // Um único par de wrappers com modo alternável:
  //   - captura: observa passagens em busca do manifesto raiz
  //   - bloqueio: rejeita/aborta requests de stream (.m3u8/.ts/...)
  // Liberados (restaurando os originais) antes do nosso Hls.js buscar.
  var _origFetch = null, _origOpen = null, _origSend = null;
  var _wrappersInstalled = false, _blockStreams = false;
  var _capturedRoot = null;

  function isStreamRequest(u) {
    var s = String(u || '');
    return /\.(m3u8|ts|m4s|mp4|webm|ogv|mov|mkv)(\?|#|$)/i.test(s) || /\/hls\//i.test(s);
  }
  function isRootManifest(u) {
    return /\/index\.m3u8(\?|#|$)/i.test(String(u || ''));
  }
  function noteCaptured(u) {
    var s = String(u || '');
    if (!_capturedRoot && isRootManifest(s)) _capturedRoot = s;
  }

  function installWrappers() {
    if (_wrappersInstalled) return;
    try {
      _origFetch = window.fetch;
      _origOpen = XMLHttpRequest.prototype.open;
      _origSend = XMLHttpRequest.prototype.send;
      _wrappersInstalled = true;

      XMLHttpRequest.prototype.open = function(method, url) {
        try { this.__webtv_ep_url = String(url || ''); } catch (e) {}
        return _origOpen.apply(this, arguments);
      };
      XMLHttpRequest.prototype.send = function() {
        try {
          var u = this.__webtv_ep_url || '';
          noteCaptured(u);
          if (_blockStreams && isStreamRequest(u)) {
            try { this.abort(); } catch (e) {}
            return undefined;
          }
        } catch (e) {}
        return _origSend.apply(this, arguments);
      };

      window.fetch = function(input, init) {
        var u = '';
        try {
          u = (typeof input === 'string') ? input : (input && input.url) || '';
          noteCaptured(u);
          // Guard anti-AdBlock (baitNetwork): só conta "adblock" se o
          // fetch ao Google FALHAR (timeout não conta). Em rede com
          // bloqueador de DNS ele falha rápido e o guard mostra o
          // overlay. Fingimos um 200 opaco — somente enquanto os
          // wrappers estão instalados (janela da descoberta); o
          // player deles e o nosso não buscam nada desse domínio.
          if (/pagead2\.googlesyndication\.com/i.test(u)) {
            return Promise.resolve(new Response('', { status: 200, statusText: 'OK' }));
          }
          if (_blockStreams && isStreamRequest(u)) {
            return Promise.reject(new DOMException('Blocked by WebTV', 'AbortError'));
          }
        } catch (e) {}
        return _origFetch.apply(this, arguments);
      };
    } catch (e) {}
  }

  function releaseWrappers() {
    if (!_wrappersInstalled) return;
    try {
      XMLHttpRequest.prototype.open = _origOpen;
      XMLHttpRequest.prototype.send = _origSend;
      window.fetch = _origFetch;
    } catch (e) {}
    _wrappersInstalled = false;
    _blockStreams = false;
  }

  // ─── 5. postEvent — emite via 3 canais (EVENTS_API.md) ─────────
  function postEvent(type, data) {
    var event = {
      source: 'webtv',
      name: type,
      payload: data || {},
      timestamp: Date.now()
    };
    if (window.parent && window.parent !== window) window.parent.postMessage(event, '*');
    window.dispatchEvent(new CustomEvent(type, { detail: event }));
    window.dispatchEvent(new CustomEvent('webtv:event', { detail: event }));
    if (window.WebViewBridge && window.WebViewBridge.postMessage) {
      window.WebViewBridge.postMessage(JSON.stringify(event));
    }
    if (window.WebTV && window.WebTV.events && window.WebTV.events.emit) {
      try { window.WebTV.events.emit(type, event.payload); } catch (e) {}
    }
  }

  // ─── 6. Parâmetros da página e endpoints do player deles ───────
  function pageParams() {
    var q = new URLSearchParams(location.search);
    return { canal: q.get('canal'), e: q.get('e'), jogo: q.get('jogo'), p: q.get('p') };
  }

  // Mesma construção do init() de /pl/player.js.
  function playerApiPath() {
    var q = pageParams();
    if (q.jogo) return '/api/player/jogos/' + encodeURIComponent(q.jogo) + (q.p ? '?p=' + encodeURIComponent(q.p) : '');
    if (q.e) return '/api/player/jogos?e=' + encodeURIComponent(q.e) + (q.p ? '&p=' + encodeURIComponent(q.p) : '');
    return '/api/player/canais/' + encodeURIComponent(q.canal || '');
  }

  function serverResolvePath() {
    var q = pageParams();
    var qs = q.jogo ? 'jogo=' + encodeURIComponent(q.jogo)
      : q.e ? 'e=' + encodeURIComponent(q.e)
      : 'canal=' + encodeURIComponent(q.canal || '');
    if (q.p) qs += '&p=' + encodeURIComponent(q.p);
    return '/api/player/resolve?' + qs;
  }

  function normalizePlaybackUrl(url) {
    var s = String(url || '');
    if (location.protocol === 'https:' && /^http:\/\//i.test(s)) return 'https://' + s.slice(7);
    return s;
  }

  // ─── 7. Descoberta da URL do stream ─────────────────────────────
  function discoverStreamUrl() {
    if (_discovered) return Promise.resolve(_discovered);
    if (_discoverPromise) return _discoverPromise;

    _discoverPromise = (function() {
      // Camada 1: API do player (determinística, mesma do player.js).
      function fromApi() {
        var controller = null, timer = null;
        var opts = { headers: { Accept: 'application/json' }, cache: 'no-store' };
        try {
          controller = new AbortController();
          opts.signal = controller.signal;
          timer = setTimeout(function() { try { controller.abort(); } catch (e) {} }, 12000);
        } catch (e) {}

        return fetch(playerApiPath(), opts).then(function(r) {
          if (timer) clearTimeout(timer);
          if (r.status === 403) {
            // Jogo ainda não liberado (player.js: 30 min antes do início).
            var err403 = new Error('Este jogo será liberado 30 minutos antes do início.');
            err403._jogoBloqueado = true;
            throw err403;
          }
          if (!r.ok) throw new Error('player_api HTTP ' + r.status);
          return r.json();
        }).then(function(d) {
          if (!d || typeof d !== 'object') throw new Error('player_api sem resposta válida');
          _discoveredInfo.name = typeof d.nome === 'string' ? d.nome.trim() : '';
          _discoveredInfo.image = (typeof d.logo === 'string' && d.logo.trim()) || (typeof d.capa1 === 'string' && d.capa1.trim()) || '';
          var stream = d.stream || d.url || d.src || d.source || '';
          if (typeof stream === 'string' && stream.trim()) {
            return { url: normalizePlaybackUrl(stream.trim()), source: 'api' };
          }
          if (d.tipo !== 'm3u8' && typeof d.embed === 'string' && d.embed.trim()) {
            return { embed: d.embed.trim(), source: 'api-embed' };
          }
          throw new Error('player_api sem stream');
        });
      }

      // Camada 2: manifesto raiz já buscado pelo player original
      // (entries de performance sobrevivem à injeção tardia).
      function fromPerformance() {
        try {
          var entries = performance.getEntriesByType('resource') || [];
          var i, u;
          for (i = 0; i < entries.length; i++) {
            u = entries[i].name || '';
            if (isRootManifest(u)) return { url: normalizePlaybackUrl(u), source: 'performance' };
          }
          for (i = 0; i < entries.length; i++) {
            u = entries[i].name || '';
            if (/\.m3u8(\?|#|$)/i.test(u) && !/tracks-v1a1|mono\.ts\.m3u8|_audio|chunk/i.test(u)) {
              return { url: normalizePlaybackUrl(u), source: 'performance' };
            }
          }
        } catch (e) {}
        return null;
      }

      // Camada 3: manifesto capturado pelo hook de XHR/fetch.
      function fromCapture() {
        return _capturedRoot ? { url: normalizePlaybackUrl(_capturedRoot), source: 'hook' } : null;
      }

      // Camada 4: regex nos scripts inline da página.
      function fromInline() {
        try {
          var scripts = document.querySelectorAll('script');
          for (var i = 0; i < scripts.length; i++) {
            var t = scripts[i].textContent || '';
            if (t.indexOf('__webtv_embedprime_replace') !== -1) continue;
            var m = t.match(/['"]\s*(https?:\/\/[^'"]*\.m3u8(?:\?[^'"]*)?)/i);
            if (m && m[1]) return { url: normalizePlaybackUrl(m[1]), source: 'inline' };
          }
        } catch (e) {}
        return null;
      }

      return fromApi().catch(function(apiErr) {
        if (apiErr && apiErr._jogoBloqueado) throw apiErr;
        var found = fromPerformance() || fromCapture() || fromInline();
        if (found) return found;
        // Última chance: deixar o player original pedir o manifesto
        // por alguns segundos e ler a captura.
        return new Promise(function(resolve, reject) {
          var waited = 0;
          var iv = setInterval(function() {
            waited += 500;
            var f = fromCapture() || fromPerformance();
            if (f) { clearInterval(iv); resolve(f); }
            else if (waited >= 4000) { clearInterval(iv); reject(apiErr || new Error('Stream URL não encontrada')); }
          }, 500);
        });
      });
    })().then(function(found) {
      _discovered = found;
      return found;
    }, function(err) {
      _discoverPromise = null;
      throw err;
    });

    return _discoverPromise;
  }

  // ─── 8. Resolução de redirects do stream ────────────────────────
  // Igual ao player.js: fetch GET seguindo redirects (body cancelado);
  // se falhar ou o destino final for http: em página https:, pede ao
  // servidor (/api/player/resolve) a URL final resolvida via cURL.
  function serverResolve() {
    return fetch(serverResolvePath(), { cache: 'no-store' })
      .then(function(r) { return r.ok ? r.json() : null; })
      .then(function(d) { return d && d.url ? normalizePlaybackUrl(d.url) : null; })
      .catch(function() { return null; });
  }

  function resolveStreamUrl(url) {
    var upgraded = normalizePlaybackUrl(url);
    return fetch(upgraded, {
      method: 'GET', redirect: 'follow', cache: 'no-store', credentials: 'omit'
    }).then(function(r) {
      try { if (r.body && r.body.cancel) r.body.cancel(); } catch (e) {}
      var fin = r.url || upgraded;
      if (r.ok && !/^http:\/\//i.test(fin)) return normalizePlaybackUrl(fin);
      if (r.ok && location.protocol !== 'https:') return fin;
      return serverResolve().then(function(sv) { return sv || normalizePlaybackUrl(fin); });
    }).catch(function() {
      return serverResolve().then(function(sv) { return sv || upgraded; });
    });
  }

  // ─── 9. Teardown do player original ─────────────────────────────
  // Sem destruir a instância Hls.js deles, o pipeline MSE continua no
  // heap buscando segmentos e reproduz áudio em paralelo (bug
  // "two streams" já visto nos outros embeds).
  function destroyOriginalHls() {
    // /pl/player.js guarda a instância em `let hlsInst` no escopo
    // global léxico (acessível por identificador puro, não via window).
    try {
      var hi = (typeof hlsInst !== 'undefined') ? hlsInst : null;
      if (hi && typeof hi.destroy === 'function') hi.destroy();
    } catch (e) {}
    try {
      if (typeof hlsInst !== 'undefined') hlsInst = null;
    } catch (e) {}
    // Backup: procurar objeto destruível exposto no elemento de vídeo.
    try {
      var vp = document.getElementById('vp');
      if (vp) {
        for (var k in vp) {
          try {
            var v = vp[k];
            if (v && typeof v === 'object' && typeof v.destroy === 'function' &&
                v.constructor && /Hls/.test(v.constructor.name || '')) v.destroy();
          } catch (e) {}
        }
      }
    } catch (e) {}
  }

  /**
   * ─── Anti-áudio-duplicado (corrida com o init assíncrono deles) ───
   *
   * O teardown one-shot do bootstrap não basta: o init() do player.js
   * (guard → API → followRedirects) pode criar o Hls DEPOIS dele, e o
   * `canplay → vp.play()` deles então toca num elemento que nosso
   * replaceDocument apenas destaca do DOM — mídia destacada continua
   * audível. Reproduzido em CDP: #vp em play() desmutado 1,6s após a
   * injeção, hlsInst ALIVE após o replace. Camadas:
   *   1. Referências dos elementos de mídia originais capturadas
   *      (continuam válidas mesmo destacadas do documento).
   *   2. play() dessas referências (e do #vp) vira no-op resolvido —
   *      o listener de canplay deles não consegue mais fazê-las tocar.
   *   3. Silenciamento contínuo na varredura de 1s: pause + mute
   *      (bypass do hook) + volume 0 + destroy do hlsInst renascido.
   *      Sem removeAttribute/load aqui: esvaziar o src dispara o
   *      fallback deles, que recria instância/fonte em loop.
   *   4. teardownOriginalPlayer() de novo imediatamente antes de
   *      trocar o documento (replaceDOM/replaceEmbedDOM).
   */
  var _origMediaEls = [];

  function isOurMediaEl(el) {
    return !!el && el.id === 'webtv-player-video';
  }

  function captureOriginalMedia() {
    try {
      var list = document.querySelectorAll('video, audio');
      for (var i = 0; i < list.length; i++) {
        var el = list[i];
        if (!isOurMediaEl(el) && _origMediaEls.indexOf(el) === -1) {
          _origMediaEls.push(el);
        }
      }
    } catch (e) {}
  }

  function silenceOriginalMediaEl(el) {
    try {
      // Bypass do hook de muted (seção 2) via _webtvRemoteMute.
      window._webtvRemoteMute = true;
      try { el.muted = true; } catch (e) {}
      window._webtvRemoteMute = false;
      try { el.volume = 0; } catch (e) {}
      try { if (!el.paused) el.pause(); } catch (e) {}
    } catch (e) {
      try { window._webtvRemoteMute = false; } catch (e2) {}
    }
  }

  function silenceOriginalPlayers() {
    captureOriginalMedia();
    for (var i = 0; i < _origMediaEls.length; i++) {
      silenceOriginalMediaEl(_origMediaEls[i]);
    }
    destroyOriginalHls();
  }

  function installPlayGuard() {
    if (window.__webtv_play_guard) return;
    window.__webtv_play_guard = true;
    try {
      var origPlay = HTMLMediaElement.prototype.play;
      HTMLMediaElement.prototype.play = function() {
        try {
          if (this && (this.id === 'vp' || _origMediaEls.indexOf(this) !== -1)) {
            return Promise.resolve();
          }
        } catch (e) {}
        return origPlay.apply(this, arguments);
      };
    } catch (e) {}
  }

  function teardownOriginalPlayer() {
    captureOriginalMedia();
    try {
      var media = document.querySelectorAll('video, audio');
      for (var i = 0; i < media.length; i++) {
        try {
          var m = media[i];
          if (!isOurMediaEl(m)) {
            m.pause();
            m.removeAttribute('src');
            try { m.load(); } catch (e) {}
          }
        } catch (e) {}
      }
    } catch (e) {}
    destroyOriginalHls();
    // Muta as capturadas também (o load() acima já esvaziou, mas o
    // estado final precisa ser inaudível mesmo se algo recriar fonte).
    for (var j = 0; j < _origMediaEls.length; j++) {
      silenceOriginalMediaEl(_origMediaEls[j]);
    }
  }

  // ─── 10. Substituição do DOM (preserva window.WebTV.*) ──────────
  function esc(s) {
    return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  function overlaysHtml() {
    return '<div id="webtv-status" style="position:fixed;bottom:8px;left:8px;color:#0f0;background:rgba(0,0,0,.7);' +
      'font:11px/1.4 monospace;padding:4px 8px;border-radius:4px;z-index:9;pointer-events:none;max-width:80vw"></div>' +
      '<div id="webtv-error" style="display:none;position:fixed;inset:0;z-index:10;background:rgba(0,0,0,.9);' +
      'color:#fff;align-items:center;justify-content:center;flex-direction:column;text-align:center;padding:20px">' +
      '<div style="font:bold 18px Arial;margin-bottom:12px">Stream indisponível</div>' +
      '<div id="webtv-error-msg" style="font:13px Arial;color:#f88;margin-bottom:16px"></div>' +
      '<button id="webtv-retry" style="background:#0f3;color:#000;border:0;padding:10px 20px;' +
      'font:bold 14px Arial;border-radius:4px;cursor:pointer">Tentar novamente</button></div>';
  }

  function bindRetry() {
    var btn = document.getElementById('webtv-retry');
    if (btn) btn.addEventListener('click', function() { initPlayer(); });
  }

  // Faixa de informações (logo + nome + relógio), mesmo visual do
  // player simples do EmbedDeCanais: gradiente na base, sem badge LIVE.
  function infoCss() {
    return '<style>' +
      '#webtv-ep-info{position:fixed;left:0;right:0;bottom:0;height:50%;z-index:25;display:flex;align-items:flex-end;box-sizing:border-box;padding:0 5% 6%;pointer-events:none;' +
      'background:linear-gradient(to top,rgba(0,0,0,.94) 0%,rgba(0,0,0,.82) 40%,rgba(0,0,0,0) 100%);opacity:0;visibility:hidden;transition:opacity .25s ease,visibility .25s ease}' +
      '#webtv-ep-info.visible{opacity:1;visibility:visible}' +
      '#webtv-ep-info-logo{flex:0 0 auto;width:120px;height:120px;margin-right:28px;border-radius:10px;background:rgba(255,255,255,.1);display:flex;align-items:center;justify-content:center;overflow:hidden}' +
      '#webtv-ep-info-logo img{display:block;max-width:100%;max-height:100%;object-fit:contain}' +
      '#webtv-ep-info-logo.no-logo{display:none}' +
      '#webtv-ep-info-text{display:flex;flex-direction:column;min-width:0}' +
      '#webtv-ep-info-name{color:#fff;font:bold 34px/1.15 Arial,Helvetica,sans-serif;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
      '#webtv-ep-info-time{color:#c8c8c8;font:20px/1.4 Arial,Helvetica,sans-serif;margin-top:6px;letter-spacing:1px}' +
      '</style>';
  }

  function infoHtml() {
    return '<div id="webtv-ep-info" aria-hidden="true">' +
      '<div id="webtv-ep-info-logo"><img id="webtv-ep-info-logo-img" alt=""></div>' +
      '<div id="webtv-ep-info-text">' +
      '<span id="webtv-ep-info-name"></span>' +
      '<span id="webtv-ep-info-time"></span>' +
      '</div></div>';
  }

  function bindInfoLogo() {
    var logoImg = document.getElementById('webtv-ep-info-logo-img');
    if (!logoImg) return;
    logoImg.addEventListener('error', function() {
      _infoLogoFailed = logoImg.getAttribute('src') || '';
      var logoBox = document.getElementById('webtv-ep-info-logo');
      if (logoBox) logoBox.classList.add('no-logo');
    });
  }

  /**
   * Troca o documento inteiro substituindo o próprio <html>.
   *
   * Trocar só o `innerHTML` mantém o mesmo nó raiz — e observers do
   * site presos nele (o do #pe-guard, que reinsere o overlay e mata
   * `<video>` novo) continuam disparando. Com um <html> novo, eles
   * ficam órfãos no nó antigo. Fallback: innerHTML (comportamento
   * anterior) se o documento parseado não puder ser adotado.
   */
  function replaceDocument(html) {
    try {
      var doc2 = new DOMParser().parseFromString(html, 'text/html');
      var newRoot = doc2 && doc2.documentElement;
      var oldRoot = document.documentElement;
      if (newRoot && oldRoot && newRoot !== oldRoot) {
        document.replaceChild(newRoot, oldRoot);
        return true;
      }
    } catch (e) {}
    try { document.documentElement.innerHTML = html; return true; } catch (e) {}
    return false;
  }

  function replaceDOM() {
    try { if (window.__webtv_hls) { window.__webtv_hls.destroy(); window.__webtv_hls = null; } } catch (e) {}
    // Segundo teardown: instância original criada DURANTE a descoberta
    // (init assíncrono deles) é destruída/pausada/mutada aqui, antes
    // de o elemento ser destacado pelo replaceDocument.
    teardownOriginalPlayer();
    replaceDocument(
      '<head><title>' + esc(_pageTitle) + '</title><meta name="viewport" content="width=device-width,initial-scale=1">' + infoCss() + guardBaitCssTag() + '</head>' +
      '<body style="margin:0;background:#000;overflow:hidden;font-family:Arial,sans-serif">' +
        '<video id="' + VIDEO_SELECTOR.slice(1) + '" autoplay playsinline ' +
        'style="width:100vw;height:100vh;object-fit:contain;background:#000"></video>' +
        infoHtml() +
        overlaysHtml() +
      '</body>'
    );
    bindRetry();
    bindInfoLogo();
    startGuardSweep();
  }

  // Canais tipo != m3u8: a API devolve só o embed externo. Mantemos o
  // comportamento do player.js deles (iframe fullscreen) no nosso DOM.
  function replaceEmbedDOM(embedUrl) {
    // Mesmo segundo teardown do caminho HLS (ver replaceDOM).
    teardownOriginalPlayer();
    replaceDocument(
      '<head><title>' + esc(_pageTitle) + '</title><meta name="viewport" content="width=device-width,initial-scale=1">' + infoCss() + guardBaitCssTag() + '</head>' +
      '<body style="margin:0;background:#000;overflow:hidden;font-family:Arial,sans-serif">' +
        '<iframe src="' + esc(embedUrl) + '" allowfullscreen allow="autoplay; fullscreen; encrypted-media; picture-in-picture" ' +
        'style="position:fixed;inset:0;width:100%;height:100%;border:0;background:#000"></iframe>' +
        infoHtml() +
        overlaysHtml() +
      '</body>'
    );
    bindRetry();
    bindInfoLogo();
    startGuardSweep();
  }

  // ─── 11. Status overlay (leve, throttle) ────────────────────────
  var _statusTimer = null;
  function setStatus(msg) {
    var el = document.getElementById('webtv-status');
    if (!el) return;
    el.textContent = msg;
    if (_statusTimer) clearTimeout(_statusTimer);
    if (msg) _statusTimer = setTimeout(function() { if (el.textContent === msg) el.textContent = ''; }, 4000);
  }

  function showError(msg) {
    var overlay = document.getElementById('webtv-error');
    var msgEl = document.getElementById('webtv-error-msg');
    if (overlay && msgEl) {
      msgEl.textContent = msg;
      overlay.style.display = 'flex';
    }
  }

  // ─── 12. Carrega Hls.js sob demanda ─────────────────────────────
  function loadHlsJs(cb) {
    if (window.Hls) return cb(window.Hls);
    var s = document.createElement('script');
    s.src = HLSJS_CDN;
    s.onload = function() { cb(window.Hls); };
    s.onerror = function() { showError('Falha ao carregar Hls.js'); postEvent('player:error', { message: 'hls.js load failed' }); };
    document.head.appendChild(s);
  }

  // ─── 13. Inicializa player ──────────────────────────────────────
  function tryPlay(video, url) {
    video.play().then(function() {
      postEvent('player:loaded', { duration: 0, isLive: true, url: url });
    }).catch(function() {
      // Autoplay com som bloqueado: tenta mutado (contrato WebTV).
      try { video.muted = true; } catch (e) {}
      video.play().catch(function() {
        setStatus('Toque para iniciar');
        postEvent('player:error', { message: 'autoplay blocked', requiresUserInteraction: true });
      });
    });
  }

  function initPlayer() {
    var errorEl = document.getElementById('webtv-error');
    if (errorEl) errorEl.style.display = 'none';

    if (_discovered && _discovered.embed) {
      postEvent('player:loaded', { duration: 0, isLive: true, embed: _discovered.embed });
      return;
    }

    var video = document.querySelector(VIDEO_SELECTOR);
    if (!video) return setTimeout(initPlayer, 50);

    setStatus('descobrindo stream...');

    discoverStreamUrl().then(function(found) {
      if (found.embed) {
        replaceEmbedDOM(found.embed);
        postEvent('player:loaded', { duration: 0, isLive: true, embed: found.embed });
        return;
      }
      setStatus('stream OK');
      postEvent('player:discovered', { url: found.url, source: found.source || 'api' });

      resolveStreamUrl(found.url).then(function(HLS_URL) {
        loadHlsJs(function(Hls) {
          // Arquivo direto (mp4/webm): <video> nativo, igual ao player deles.
          if (/\.(mp4|webm|ogv|mov|mkv)(\?|#|$)/i.test(HLS_URL)) {
            releaseWrappers();
            video.src = HLS_URL;
            bindVideoEvents(video);
            video.addEventListener('loadedmetadata', function() { tryPlay(video, HLS_URL); }, { once: true });
            return;
          }

          if (!Hls.isSupported()) {
            // Fallback nativo (Safari, WebView antigos com MSE indisponível)
            releaseWrappers();
            video.src = HLS_URL;
            bindVideoEvents(video);
            video.addEventListener('loadedmetadata', function() { tryPlay(video, HLS_URL); }, { once: true });
            return;
          }

          var cfg = {
            enableWorker: true,
            lowLatencyMode: false,
            backBufferLength: 30,
            maxBufferLength: 20,
            maxMaxBufferLength: 60,
            maxBufferSize: 30 * 1000 * 1000,
            liveSyncDurationCount: 3,
            liveMaxLatencyDurationCount: 6,
            capLevelToPlayerSize: true,
            autoStartLoad: true,
            fragLoadingMaxRetry: 4,
            levelLoadingMaxRetry: 4,
            manifestLoadingMaxRetry: 4,
            abrEwmaDefaultEstimate: 5000000,
            abrBandwidthFactor: 0.7,
            enableSoftwareAES: false
          };

          var hls = new Hls(cfg);
          window.__webtv_hls = hls;
          // Libera os wrappers antes do nosso Hls.js buscar — a partir
          // daqui o player original já foi destruído e o <video> dele
          // removido do DOM, então não há pipeline concorrente.
          releaseWrappers();
          hls.loadSource(HLS_URL);
          hls.attachMedia(video);

          hls.on(Hls.Events.MANIFEST_PARSED, function() {
            setStatus('manifest OK');
            tryPlay(video, HLS_URL);
          });

          hls.on(Hls.Events.ERROR, function(_e, d) {
            if (!d || !d.fatal) return;
            setStatus('ERRO: ' + d.type);
            if (d.type === 'networkError') {
              hls.startLoad();
            } else if (d.type === 'mediaError') {
              hls.recoverMediaError();
            } else {
              showError('Tipo: ' + d.type + ' / ' + d.details);
              hls.destroy();
              postEvent('player:error', { message: d.details || d.type, code: d.type });
            }
          });

          bindVideoEvents(video);
        });
      });
    }, function(err) {
      if (err && err._jogoBloqueado) {
        showError('Este jogo será liberado 30 minutos antes do início.');
        postEvent('player:error', { message: 'jogo nao liberado', code: 'jogo-nao-liberado' });
      } else {
        showError('Stream não encontrado: ' + (err && err.message || err));
        postEvent('player:error', { message: 'discovery failed', reason: String(err) });
      }
    });
  }

  // ─── 14. Eventos nativos do <video> ─────────────────────────────
  function bindVideoEvents(video) {
    if (!video || video.__webtvBound) return;
    video.__webtvBound = true;
    video.addEventListener('play', function() {
      postEvent('player:play', {
        currentTime: video.currentTime,
        duration: video.duration || 0,
        isLive: !video.duration || !isFinite(video.duration),
        source: 'native'
      });
    });
    video.addEventListener('pause', function() {
      postEvent('player:pause', { currentTime: video.currentTime, duration: video.duration || 0 });
    });
    video.addEventListener('ended', function() {
      postEvent('player:ended', { currentTime: 0 });
    });
    video.addEventListener('timeupdate', throttle(function() {
      postEvent('player:timeupdate', { currentTime: video.currentTime, duration: video.duration || 0 });
    }, 250));
    video.addEventListener('volumechange', function() {
      postEvent('player:volume:changed', { volume: video.volume, muted: video.muted });
    });
    video.addEventListener('seeked', function() {
      postEvent('player:seeked', { time: video.currentTime, duration: video.duration || 0 });
    });
    video.addEventListener('error', function() {
      postEvent('player:error', { message: video.error ? video.error.message : 'media error' });
    });
    // Click/toque no vídeo alterna a faixa de informações (como Enter).
    video.addEventListener('click', toggleInfo);
    video.addEventListener('touchstart', toggleInfo);
  }

  function throttle(fn, ms) {
    var last = 0, t = null;
    return function() {
      var now = Date.now(), args = arguments, self = this;
      if (now - last >= ms) { last = now; fn.apply(self, args); }
      else { clearTimeout(t); t = setTimeout(function() { last = Date.now(); fn.apply(self, args); }, ms - (now - last)); }
    };
  }

  // ─── 15. window.WebTV.player.* (contrato EVENTS_API.md) ────────
  // ─── 14.1 Faixa de informações + teclado (padrão player simples) ─
  // Enter/OK alterna a faixa (logo + nome + relógio, 6s); Space/
  // MediaPlayPause alterna play/pause; Back fecha o canal no app
  // (mesma convenção de frontend-v2/src/lib/embedcanais-simple-player.js).
  var _infoEnrichTried = false;

  function parseTitleName() {
    var t = _pageTitle.replace(/^Assistir\s+/i, '');
    t = t.split(/\s+Ao Vivo\b/i)[0].split('|')[0].trim();
    return t !== _pageTitle ? t : '';
  }

  function slugName() {
    var q = pageParams();
    var slug = q.canal || q.e || q.jogo || '';
    if (!slug) return '';
    return slug.replace(/[-_]+/g, ' ').replace(/\b\w/g, function(c) { return c.toUpperCase(); });
  }

  function enrichInfoImage() {
    if (_infoEnrichTried || _discoveredInfo.image) return;
    _infoEnrichTried = true;
    var q = pageParams();
    var url = q.canal ? '/api/canais' : '/api/jogos';
    fetch(url, { headers: { Accept: 'application/json' }, cache: 'no-store' })
      .then(function(r) { return r.ok ? r.json() : null; })
      .then(function(list) {
        if (!Array.isArray(list)) return;
        for (var i = 0; i < list.length; i++) {
          var it = list[i];
          if (q.canal && it.slug === q.canal) {
            _discoveredInfo.image = it.logo || '';
            if (!_discoveredInfo.name) _discoveredInfo.name = it.nome || '';
            break;
          }
          if (!q.canal && it.game_slug && it.game_slug === (q.e || q.jogo)) {
            _discoveredInfo.image = it.capa1 || '';
            if (!_discoveredInfo.name && it.time1 && it.time2) {
              _discoveredInfo.name = it.time1 + ' x ' + it.time2;
            }
            break;
          }
        }
      })
      .catch(function() {});
  }

  function channelInfo() {
    var raw = window.__webtv_channel_info || {};
    var name = String(raw.name || '').trim() || _discoveredInfo.name || parseTitleName() || slugName();
    var image = String(raw.image || '').trim() || _discoveredInfo.image || '';
    if (!image) enrichInfoImage();
    return { name: name || 'Canal', image: image };
  }

  function formatClock() {
    var now = new Date();
    var hh = now.getHours();
    var mm = now.getMinutes();
    return (hh < 10 ? '0' : '') + hh + ':' + (mm < 10 ? '0' : '') + mm;
  }

  function paintInfo() {
    var info = channelInfo();
    var nameEl = document.getElementById('webtv-ep-info-name');
    var timeEl = document.getElementById('webtv-ep-info-time');
    var logoBox = document.getElementById('webtv-ep-info-logo');
    var logoImg = document.getElementById('webtv-ep-info-logo-img');
    if (nameEl) nameEl.textContent = info.name;
    if (timeEl) timeEl.textContent = formatClock();
    if (!logoBox || !logoImg) return;
    if (!info.image || info.image === _infoLogoFailed) {
      logoBox.classList.add('no-logo');
      return;
    }
    logoBox.classList.remove('no-logo');
    if (logoImg.getAttribute('src') !== info.image) logoImg.setAttribute('src', info.image);
  }

  function showInfo() {
    var band = document.getElementById('webtv-ep-info');
    if (!band) return;
    paintInfo();
    band.classList.add('visible');
    band.setAttribute('aria-hidden', 'false');
    if (_infoHideTimer) clearTimeout(_infoHideTimer);
    _infoHideTimer = setTimeout(hideInfo, 6000);
    if (_infoClockTimer) clearInterval(_infoClockTimer);
    _infoClockTimer = setInterval(paintInfo, 1000);
  }

  function hideInfo() {
    var band = document.getElementById('webtv-ep-info');
    if (!band) return;
    band.classList.remove('visible');
    band.setAttribute('aria-hidden', 'true');
    if (_infoHideTimer) { clearTimeout(_infoHideTimer); _infoHideTimer = null; }
    if (_infoClockTimer) { clearInterval(_infoClockTimer); _infoClockTimer = null; }
  }

  function toggleInfo() {
    var band = document.getElementById('webtv-ep-info');
    if (!band) return;
    if (band.classList.contains('visible')) hideInfo();
    else showInfo();
  }

  // Back do controle remoto: Escape/Backspace/BrowserBack/GoBack ou
  // códigos 4 (Android KEYCODE_BACK) / 166 (BrowserBack legado).
  var BACK_KEY_NAMES = ['Escape', 'Backspace', 'BrowserBack', 'GoBack'];
  var BACK_KEY_CODES = [4, 166];

  function isBackKey(event) {
    if (!event) return false;
    if (BACK_KEY_NAMES.indexOf(event.key) !== -1) return true;
    return BACK_KEY_CODES.indexOf(event.keyCode) !== -1;
  }

  // Fecha o canal no app: channel:closing (fade) -> bridge/close ->
  // player:closed + channel:close (contrato Events API).
  function closeChannelToApp() {
    var raw = window.__webtv_channel_info || {};
    var channelId = String(raw.id || window.__webtvActiveChannelId || '').trim();
    var channelName = String(raw.name || window.__webtvActiveChannelName || channelInfo().name || '').trim();
    var payload = { channelId: channelId, channelName: channelName, timestamp: Date.now() };
    postEvent('channel:closing', payload);
    var channelApi = window.WebTV && window.WebTV.channel;
    if (channelApi && !channelApi.activeId && channelId) {
      channelApi.activeId = channelId;
      channelApi.activeName = channelName;
    }
    var closed = false;
    if (channelApi && typeof channelApi.close === 'function' && channelApi.activeId) {
      try { channelApi.close(); closed = true; } catch (e) {}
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
    postEvent('player:closed', payload);
    postEvent('channel:close', payload);
    return closed;
  }

  var KEY_INFO = [13, 23, 66];
  var KEY_PLAY_PAUSE = [32, 179, 415];
  document.addEventListener('keydown', function(event) {
    var active = document.activeElement;
    var tag = (active && active.tagName || '').toLowerCase();
    var editable = tag === 'input' || tag === 'textarea' || tag === 'select' ||
      !!(active && active.isContentEditable);

    if (isBackKey(event)) {
      if (event.key === 'Backspace' && editable) return;
      var closed = closeChannelToApp();
      if (closed) {
        event.preventDefault();
        event.stopPropagation();
      }
      return;
    }

    if (editable) return;

    if (KEY_INFO.indexOf(event.keyCode) !== -1 || event.key === 'Enter') {
      event.preventDefault();
      toggleInfo();
      return;
    }
    if (KEY_PLAY_PAUSE.indexOf(event.keyCode) === -1) return;
    event.preventDefault();
    var video = findVideo();
    if (!video) return;
    if (video.paused) {
      if (window.WebTV && window.WebTV.unmuteAudio) window.WebTV.unmuteAudio();
      video.play().catch(function() {});
    } else {
      video.pause();
    }
  }, true);

  function findVideo() { return document.querySelector(VIDEO_SELECTOR); }
  function isLive(video) { return !video.duration || !isFinite(video.duration); }

  function getQualityLevels() {
    var hls = window.__webtv_hls;
    if (!hls || !hls.levels) return null;
    var out = [{ index: 0, label: 'Auto', height: 0, width: 0, bitrate: 0 }];
    for (var i = 0; i < hls.levels.length; i++) {
      var l = hls.levels[i];
      var h = l.height || 0;
      out.push({
        index: i + 1,
        label: h ? (h + 'p') : (Math.round((l.bitrate || 0) / 1000) + 'k'),
        height: h,
        width: l.width || 0,
        bitrate: l.bitrate || 0
      });
    }
    return out;
  }

  var playerAPI = {
    play: function() {
      var v = findVideo();
      if (!v) return Promise.resolve({ ok: false, reason: 'no video' });
      return v.play().then(function() { return { ok: true, time: v.currentTime }; })
        .catch(function(e) { return { ok: false, reason: String(e) }; });
    },
    pause: function() {
      var v = findVideo();
      if (!v) return { ok: false };
      v.pause();
      return { ok: true };
    },
    stop: function() {
      var v = findVideo();
      if (!v) return { ok: false };
      v.pause();
      v.currentTime = 0;
      return { ok: true };
    },
    seek: function(t) {
      var v = findVideo();
      if (!v) return { ok: false };
      v.currentTime = Math.max(0, Math.min(v.duration || Infinity, t));
      return { ok: true, time: v.currentTime };
    },
    rewind: function(s) {
      s = s || 10;
      var v = findVideo();
      if (!v) return { ok: false };
      v.currentTime = Math.max(0, v.currentTime - s);
      return { ok: true, time: v.currentTime };
    },
    forward: function(s) {
      s = s || 10;
      var v = findVideo();
      if (!v) return { ok: false };
      v.currentTime = Math.min(v.duration || Infinity, v.currentTime + s);
      return { ok: true, time: v.currentTime };
    },
    volumeUp: function(s) {
      s = s || 0.1;
      var v = findVideo();
      if (!v) return { ok: false };
      v.volume = Math.min(1, v.volume + s);
      v.muted = false;
      return { ok: true, volume: v.volume };
    },
    volumeDown: function(s) {
      s = s || 0.1;
      var v = findVideo();
      if (!v) return { ok: false };
      v.volume = Math.max(0, v.volume - s);
      return { ok: true, volume: v.volume };
    },
    mute: function() {
      var v = findVideo();
      if (!v) return { ok: false };
      v.muted = true;
      return { ok: true };
    },
    unmute: function() {
      var v = findVideo();
      if (!v) return { ok: false };
      v.muted = false;
      if (v.volume === 0) v.volume = 1;
      return { ok: true, volume: v.volume };
    },
    fullscreen: function() {
      var v = findVideo();
      if (!v) return { ok: false };
      var fn = v.requestFullscreen || v.webkitRequestFullscreen || v.mozRequestFullScreen || v.msRequestFullscreen;
      if (fn) { fn.call(v).catch(function() {}); return { ok: true }; }
      return { ok: false };
    },
    getStatus: function() {
      var v = findVideo();
      if (!v) return { found: false, quality: { current: 0, levels: [] } };
      var hls = window.__webtv_hls;
      var currentLevel = (hls && hls.currentLevel !== undefined) ? hls.currentLevel : -1;
      var qualityIdx = currentLevel === -1 ? 0 : currentLevel + 1;
      return {
        found: true,
        paused: v.paused,
        muted: v.muted,
        volume: v.volume,
        currentTime: v.currentTime,
        duration: v.duration || 0,
        src: v.currentSrc,
        isLive: isLive(v),
        quality: { current: qualityIdx, levels: getQualityLevels() || [] }
      };
    },
    quality: {
      getLevels: function() { return getQualityLevels(); },
      getCurrent: function() {
        var hls = window.__webtv_hls;
        if (!hls) return 0;
        return hls.currentLevel === -1 ? 0 : hls.currentLevel + 1;
      },
      set: function(idx) {
        var hls = window.__webtv_hls;
        if (!hls) return false;
        try {
          hls.autoLevelEnabled = false;
          hls.currentLevel = idx === 0 ? -1 : idx - 1;
          postEvent('player:quality:changed', { quality: idx, levels: getQualityLevels() || [] });
          return true;
        } catch (e) { return false; }
      },
      setAuto: function() { return this.set(0); }
    },
    reload: function() {
      try { if (window.__webtv_hls) { window.__webtv_hls.destroy(); window.__webtv_hls = null; } } catch (e) {}
      initPlayer();
      return { ok: true };
    },
    destroy: function() {
      try { if (window.__webtv_hls) { window.__webtv_hls.destroy(); window.__webtv_hls = null; } } catch (e) {}
      var v = findVideo();
      if (v) { v.pause(); v.removeAttribute('src'); v.load(); }
      return { ok: true };
    }
  };

  window.WebTV = window.WebTV || {};
  window.WebTV.player = playerAPI;
  window.WebTVPlayer = playerAPI;

  // Atalhos diretos (EVENTS_API.md)
  window.WebTV.toggleAudioMute = function() {
    window._webtvRemoteMute = true;
    try { var v = findVideo(); if (v) v.muted = !v.muted; } finally { window._webtvRemoteMute = false; }
  };
  window.WebTV.unmuteAudio = function() {
    sessionStorage.setItem('webtv_audio_unlocked', '1');
    window._webtvAudioUnlocked = true;
    var v = findVideo();
    if (v) { v.muted = false; v.volume = 1.0; }
    postEvent('player:audio:unlocked', { volume: 1.0 });
  };

  // ─── 16. Listener de comandos remotos (postMessage) ───────────
  window.addEventListener('message', function(e) {
    var d = e.data;
    if (!d || d.source !== 'webtv:command') return;
    var method = d.method, args = d.args || [], id = d.id;
    if (typeof playerAPI[method] !== 'function') return;
    Promise.resolve(playerAPI[method].apply(playerAPI, args)).then(function(result) {
      var r = { source: 'webtv:response', method: method, id: id, result: result };
      if (e.source) e.source.postMessage(r, '*');
      if (window.WebViewBridge && window.WebViewBridge.postMessage) {
        window.WebViewBridge.postMessage(JSON.stringify(r));
      }
    });
  });

  // ─── 17. Cleanup em navegação ─────────────────────────────────
  window.addEventListener('beforeunload', function() {
    try { if (window.__webtv_hls) { window.__webtv_hls.destroy(); window.__webtv_hls = null; } } catch (e) {}
  });
  window.addEventListener('pagehide', function() {
    try { if (window.__webtv_hls) { window.__webtv_hls.destroy(); window.__webtv_hls = null; } } catch (e) {}
  });

  // ─── CDN do webtv-widget.js (bundle React standalone) ─────────
  // Quando o appBridge/widget não sobrevive ao replaceDOM (e.g. injeção
  // tardia via ScriptInjector após a página já ter sido limpa), o script
  // re-baixa o bundle do CDN e o re-executa para restaurar o widget.
  var WIDGET_CDN = 'https://hellfiveosborn.github.io/WebTV/webtv-widget.js';
  var WIDGET_CDN_FALLBACK = 'https://cdn.jsdelivr.net/gh/HellFiveOsborn/WebTV@main/frontend/dist/webtv-widget.js';

  function reinjectWidget() {
    if (document.getElementById('webtv-widget-container')) return;
    if (!window.__webtvWidgetData) return;
    function load(url, onok, onerr) {
      var s = document.createElement('script');
      s.src = url;
      s.async = false;
      s.onload = function() { onok(); };
      s.onerror = function() { onerr(); };
      (document.head || document.documentElement).appendChild(s);
    }
    load(WIDGET_CDN, function() {
      postEvent('widget:reinjected', { source: WIDGET_CDN });
    }, function() {
      load(WIDGET_CDN_FALLBACK, function() {
        postEvent('widget:reinjected', { source: WIDGET_CDN_FALLBACK });
      }, function() {
        postEvent('widget:reinject:failed', { tried: [WIDGET_CDN, WIDGET_CDN_FALLBACK] });
      });
    });
  }

  // ─── 18. Bootstrap ────────────────────────────────────────────
  // Ordem: capturar rede + bloquear play() original → desmontar player
  // original (pausa/destroy) → descobrir o stream (silenciador de 1s e
  // segundo teardown cobrem instância renascida nesse intervalo) →
  // bloquear rede de stream → trocar o DOM → inicializar nosso player
  // (libera os wrappers no loadSource).
  // A descoberta NÃO substitui o DOM antes: as camadas de
  // performance/inline dependem dos scripts/entries originais.
  function bootstrap() {
    installWrappers();
    // play() do player original bloqueado desde já: o init assíncrono
    // deles pode terminar durante a descoberta (seção 9).
    installPlayGuard();
    // Overlay do guard pode já ter disparado antes da injeção tardia
    // (Android): remove já e mantém a varredura durante a descoberta.
    startGuardSweep();
    teardownOriginalPlayer();

    discoverStreamUrl().then(function(found) {
      _blockStreams = true;
      if (found.embed) {
        replaceEmbedDOM(found.embed);
        reinjectWidget();
        releaseWrappers();
        postEvent('player:loaded', { duration: 0, isLive: true, embed: found.embed });
        return;
      }
      replaceDOM();
      reinjectWidget();
      initPlayer();
    }, function(err) {
      _blockStreams = true;
      replaceDOM();
      reinjectWidget();
      if (err && err._jogoBloqueado) {
        showError('Este jogo será liberado 30 minutos antes do início.');
        postEvent('player:error', { message: 'jogo nao liberado', code: 'jogo-nao-liberado' });
      } else {
        showError('Stream não encontrado: ' + (err && err.message || err));
        postEvent('player:error', { message: 'discovery failed', reason: String(err) });
      }
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootstrap);
  } else {
    bootstrap();
  }
})();
