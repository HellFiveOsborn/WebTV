/**
 * WebTV — Ponte de eventos para api.embehub.site
 *
 * Página usa <video id="player" controls> + Hls.js nativo.
 * Este script NÃO substitui o player — ele já funciona perfeitamente.
 * Apenas exporta eventos (play/pause/seek/volume/ended/timeupdate) e
 * expõe a API WebTV.player.* para controle via DPAD/remote.
 *
 * Features:
 *   - Eventos padronizados (EVENTS_API.md)
 *   - API WebTV.player.* completa
 *   - Auto-fullscreen no carregamento
 *   - DPAD Enter/Play → toggle play/pause
 *
 * Funciona em qualquer canal do domínio: /watch/globosp, /watch/recordsp, etc.
 */
(function() {
  'use strict';

  // 1. Idempotência
  if (window['__webtv_embehub_bridge']) return;
  window['__webtv_embehub_bridge'] = true;

  // 2. Persistência de áudio
  if (sessionStorage.getItem('webtv_audio_unlocked')) window._webtvAudioUnlocked = true;

  // 3. Hook muted — protege contra re-mute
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
  } catch(e) {}

  // 4. postEvent — emite via CustomEvent + postMessage (contrato EVENTS_API.md)
  function postEvent(type, data) {
    var event = {
      source: 'webtv',
      name: type,
      payload: data || {},
      timestamp: Date.now()
    };
    try {
      window.dispatchEvent(new CustomEvent(type, { detail: event }));
      window.dispatchEvent(new CustomEvent('webtv:event', { detail: event }));
    } catch(e) {}
    try {
      if (window.parent && window.parent !== window) {
        window.parent.postMessage(event, '*');
      }
    } catch(e) {}
    try {
      if (window.WebViewBridge && window.WebViewBridge.postMessage) {
        window.WebViewBridge.postMessage(JSON.stringify(event));
      }
    } catch(e) {}
    try {
      if (window.WebTV && window.WebTV.events && window.WebTV.events.emit) {
        window.WebTV.events.emit(type, data);
      }
    } catch(e) {}
  }

  // 5. Aguarda o <video id="player"> estar pronto
  function waitForVideo(timeoutMs, callback) {
    var interval = 50, elapsed = 0;
    var timer = setInterval(function() {
      var v = document.getElementById('player');
      if (v && v.readyState >= 2) { clearInterval(timer); callback(v); return; }
      elapsed += interval;
      if (elapsed >= timeoutMs) { clearInterval(timer); callback(null); }
    }, interval);
  }

  function setup(video) {
    if (!video) { console.warn('[WebTV embehub] video #player not found'); return; }
    if (video._webtv_hooked) return;
    video._webtv_hooked = true;

    var wasPlaying = false;
    var lastTime = 0;
    var timeupdateInterval = null;
    var lastSeekFrom = 0;

    // Play
    video.addEventListener('play', function() {
      postEvent('player:play', {
        currentTime: video.currentTime,
        duration: video.duration || 0,
        isLive: !isFinite(video.duration) || video.duration >= 86400
      });
    });

    // Pause
    video.addEventListener('pause', function() {
      if (video.ended) return;
      postEvent('player:pause', {
        currentTime: video.currentTime,
        duration: video.duration || 0
      });
    });

    // Ended
    video.addEventListener('ended', function() {
      if (timeupdateInterval) { clearInterval(timeupdateInterval); timeupdateInterval = null; }
      postEvent('player:ended', { time: 0 });
    });

    // Seeking (before seek)
    video.addEventListener('seeking', function() {
      lastSeekFrom = video.currentTime;
    });

    // Seeked (after seek complete)
    video.addEventListener('seeked', function() {
      var dir = video.currentTime > lastSeekFrom ? 'forward' : 'backward';
      postEvent('player:seeked', {
        time: video.currentTime,
        duration: video.duration || 0,
        from: lastSeekFrom,
        direction: dir
      });
    });

    // Timeupdate (throttled, 1s)
    var lastTimeupdate = 0;
    video.addEventListener('timeupdate', function() {
      var now = Date.now();
      if (now - lastTimeupdate < 1000) return;
      lastTimeupdate = now;
      postEvent('player:timeupdate', {
        currentTime: video.currentTime,
        duration: video.duration || 0
      });
    });

    // Volume
    var lastVolume = video.volume;
    video.addEventListener('volumechange', function() {
      var dir = (video.volume > lastVolume) ? 'up' : 'down';
      lastVolume = video.volume;
      postEvent('player:volume:changed', {
        volume: video.volume,
        muted: video.muted,
        direction: dir
      });
      if (video.muted) postEvent('player:muted', {});
      else postEvent('player:unmuted', { volume: video.volume });
    });

    // Error
    video.addEventListener('error', function() {
      var err = video.error;
      postEvent('player:error', {
        message: err ? err.message : 'unknown',
        code: err ? err.code : 0
      });
    });

    // Loaded
    postEvent('player:loaded', {
      duration: video.duration || 0,
      isLive: !isFinite(video.duration) || video.duration >= 86400
    });

    // 6. DPAD / Keyboard — mapeia Enter (13), DPAD_CENTER (23), Space (32),
    //    MediaPlayPause (179), Play (415) para toggle play/pause
    var KEY_PLAY_PAUSE = [13, 23, 32, 179, 415];
    document.addEventListener('keydown', function(e) {
      if (KEY_PLAY_PAUSE.indexOf(e.keyCode) === -1) return;
      var tag = (document.activeElement && document.activeElement.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
      var target = e.target;
      if (target && target.isContentEditable) return;
      e.preventDefault();
      if (video.paused) {
        video.play().catch(function(){});
      } else {
        video.pause();
      }
    }, true);

    // 7. Auto-fullscreen — tenta na carga e no primeiro click/toque
    function requestFS() {
      var el = video;
      if (el.requestFullscreen) { el.requestFullscreen().catch(function(){}); return; }
      if (el.webkitRequestFullscreen) { el.webkitRequestFullscreen(); return; }
      if (el.mozRequestFullScreen) { el.mozRequestFullScreen(); return; }
      if (el.msRequestFullscreen) { el.msRequestFullscreen(); return; }
      if (el.webkitEnterFullscreen) { el.webkitEnterFullscreen(); return; }
      try { el.enterFullscreen && el.enterFullscreen(); } catch(e) {}
    }
    var _fsAttempted = false;
    function tryAutoFS() {
      if (_fsAttempted) return;
      _fsAttempted = true;
      try { requestFS(); } catch(e) {}
    }
    document.addEventListener('click', function fsOnce() {
      document.removeEventListener('click', fsOnce, true);
      tryAutoFS();
    }, true);
    tryAutoFS();

    // 8. API WebTV.player — compatível com contrato EVENTS_API.md
    window.WebTV = window.WebTV || {};
    window.WebTV.player = {
      play: function() {
        return video.play().then(function() { return { ok: true }; }).catch(function(e) { return { ok: false, reason: e.message }; });
      },
      pause: function() {
        video.pause();
        return { ok: true };
      },
      stop: function() {
        video.pause();
        video.currentTime = 0;
        return { ok: true };
      },
      seek: function(t) {
        try { video.currentTime = Number(t); } catch(e) {}
        return { ok: true, time: video.currentTime };
      },
      rewind: function(s) {
        s = Number(s) || 10;
        video.currentTime = Math.max(0, video.currentTime - s);
        return { ok: true, time: video.currentTime };
      },
      forward: function(s) {
        s = Number(s) || 10;
        video.currentTime = Math.min(video.duration || 99999, video.currentTime + s);
        return { ok: true, time: video.currentTime };
      },
      volumeUp: function(s) {
        s = Number(s) || 0.1;
        video.volume = Math.min(1, video.volume + s);
        video.muted = false;
        return { ok: true, volume: video.volume };
      },
      volumeDown: function(s) {
        s = Number(s) || 0.1;
        video.volume = Math.max(0, video.volume - s);
        return { ok: true, volume: video.volume };
      },
      mute: function() {
        video.muted = true;
        return { ok: true };
      },
      unmute: function() {
        video.muted = false;
        return { ok: true, volume: video.volume };
      },
      getStatus: function() {
        return {
          found: true,
          paused: video.paused,
          muted: video.muted,
          volume: video.volume,
          currentTime: video.currentTime,
          duration: video.duration || 0,
          src: video.currentSrc || video.src || '',
          quality: { current: 0, levels: [] }
        };
      },
      quality: {
        getLevels: function() { return null; },
        getCurrent: function() { return 0; },
        set: function() { return false; },
        setAuto: function() { return true; }
      }
    };

    // toggleAudioMute + unmuteAudio (contrato EVENTS_API.md)
    window.WebTV.toggleAudioMute = function() {
      window._webtvRemoteMute = true;
      video.muted = !video.muted;
      window._webtvRemoteMute = false;
    };
    window.WebTV.unmuteAudio = function() {
      video.muted = false;
      video.volume = 1.0;
      video.play().catch(function(){});
      window._webtvAudioUnlocked = true;
      try { sessionStorage.setItem('webtv_audio_unlocked', '1'); } catch(e) {}
      postEvent('player:audio:unlocked', { volume: 1.0 });
    };

    console.log('[WebTV] embehub bridge active — player #player hooked, API WebTV.player.* ready');
  }

  // 7. Bootstrap
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function() {
      waitForVideo(15000, setup);
    });
  } else {
    waitForVideo(15000, setup);
  }
})();