/**
 * WebTV Desktop — Compatibilidade do catálogo
 *
 * ## Por que existe
 *
 * O bundle publicado da v2 embute `API_URL = https://webtv-api.netlify.app`
 * e o app acrescenta `/channels` no endpoint. Essa Function (v1) raspa
 * `embedcanais.online`, que está atrás de uma proteção Cloudflare que
 * desafia IPs de datacenter: em produção ela responde **502**.
 *
 * Com a API fora, a v2 cai no snapshot do build (`embedcanais.json`, 156
 * canais do EmbedDeCanais). O CDN desses canais
 * (`*.cdn12embed.xyz`) responde **403 "Website Access Blocked"** para
 * qualquer cliente desta rede — inclusive o Chrome real —, então o canal
 * abre e a tela fica preta.
 *
 * A Function v2 (`/v2/channels`, fonte `api.reidoscanais.im`) responde 200
 * com o catálogo rdcanais (112 canais, `rdcanais.cc` / `embedzaum.st`), cujo
 * stream funciona neste desktop.
 *
 * ## O que este shim faz
 *
 *  1. Reescreve no `fetch` a URL do catálogo legado para a v2.
 *  2. Reescreve o **snapshot do build** (`/WebTV/v2/data/embedcanais.json`)
 *     para a Function v2. O app usa o snapshot como primeira pintura
 *     (`loadInitialCatalog`, em `lib/catalogLoader.ts`) e só depois revalida
 *     pela rede - sem essa reescrita, a primeira tela mostra os 156 canais
 *     do EmbedDeCanais (que abrem preto) até a revalidação responder.
 *     Os dois formatos são idênticos (`EmbedcanaisCatalog`), então a troca
 *     é transparente.
 *  3. Grava o **override de API** do próprio app (`apiUrl` no IndexedDB
 *     `webtv-v2`) apontando para a base `/v2` — assim o app usa o caminho
 *     oficial dele (`resolveChannelsUrl` acrescenta `/channels`).
 *  4. Limpa o cache do catálogo **só quando ele ainda é o catálogo velho**
 *     (origem `/channels`): o cache bom (origem `/v2/channels`) é preservado,
 *     então a segunda abertura do app abre instantaneamente.
 *
 * ## Document-start
 *
 * Este shim é injetado **inline no HTML** (servido pelo `DesktopAppServer`),
 * antes do `<script type="module">` do bundle. O `executeScript` do JavaFX
 * não serve: ele sempre roda depois dos scripts da página.
 *
 * Idempotente: marker __webtvDesktopCatalogCompat.
 */
(function () {
  'use strict';

  if (window.__webtvDesktopCatalogCompat) return;
  window.__webtvDesktopCatalogCompat = true;

  var API_BASE = 'https://webtv-api.netlify.app';
  var LEGACY_ENDPOINT = API_BASE + '/channels';
  var V2_ENDPOINT = API_BASE + '/v2/channels';
  var V2_BASE = API_BASE + '/v2';
  var SNAPSHOT_MARKER = '/data/embedcanais.json';
  var DB_NAME = 'webtv-v2';

  function rewrite(url) {
    try {
      var value = String(url);
      if (value.indexOf(LEGACY_ENDPOINT) === 0 && value.indexOf('/v2/') !== 0) {
        return V2_ENDPOINT + value.slice(LEGACY_ENDPOINT.length);
      }
      // Snapshot do build -> Function v2 (mesmo formato de catalogo).
      if (value.indexOf(SNAPSHOT_MARKER) !== -1) {
        return V2_ENDPOINT;
      }
      return url;
    } catch (e) {
      return url;
    }
  }

  // 1) Reescreve a URL do catálogo nas requisições.
  try {
    var originalFetch = window.fetch;
    if (typeof originalFetch === 'function') {
      window.fetch = function (input, init) {
        try {
          if (typeof input === 'string') {
            input = rewrite(input);
          } else if (input && typeof input.url === 'string') {
            var replaced = rewrite(input.url);
            if (replaced !== input.url) {
              input = new Request(replaced, input);
            }
          }
        } catch (e) {}
        return originalFetch.call(this, input, init);
      };
    }
  } catch (e) {}

  // 2) Grava o override de API do app e limpa o cache velho do catálogo.
  function fixStorage() {
    try {
      if (typeof indexedDB === 'undefined' || !indexedDB) return;
      var request = indexedDB.open(DB_NAME);
      request.onupgradeneeded = function () {
        // Mesmos stores do app (lib/storage.ts) — se o banco ainda não
        // existia, criamos igual para não quebrar o app depois.
        var db = request.result;
        ['catalog', 'usage', 'theme', 'apiUrl'].forEach(function (name) {
          if (!db.objectStoreNames.contains(name)) db.createObjectStore(name);
        });
      };
      request.onsuccess = function () {
        var db = request.result;
        try {
          var stores = ['catalog', 'apiUrl'].filter(function (name) {
            return db.objectStoreNames.contains(name);
          });
          if (!stores.length) {
            db.close();
            return;
          }
          var tx = db.transaction(stores, 'readwrite');

          // 2a) Override de API: o app passa a derivar `/v2/channels`.
          if (db.objectStoreNames.contains('apiUrl')) {
            tx.objectStore('apiUrl').put({ url: V2_BASE }, '');
          }

          // 2b) Cache do catálogo: só remove se for o catálogo velho.
          if (db.objectStoreNames.contains('catalog')) {
            var store = tx.objectStore('catalog');
            var read = store.get('');
            read.onsuccess = function () {
              var entry = read.result;
              var origin = entry && typeof entry.origin === 'string' ? entry.origin : '';
              var isV2 = origin.indexOf('/v2/channels') !== -1;
              if (!isV2) {
                try { store.delete(''); } catch (e) {}
              }
            };
          }

          tx.oncomplete = function () { db.close(); };
          tx.onerror = function () { db.close(); };
        } catch (e) {
          db.close();
        }
      };
      request.onerror = function () {};
    } catch (e) {}
  }

  function clearLegacyLocalStorage() {
    try {
      localStorage.removeItem('webtv:v2:catalog');
      localStorage.removeItem('webtv:v2:db:catalog');
    } catch (e) {}
  }

  // Roda a cada carregamento: o override de API precisa estar gravado antes
  // de o app resolver o endpoint, e a limpeza do cache velho e idempotente
  // (so remove quando a origem gravada ainda e a da Function v1).
  clearLegacyLocalStorage();
  fixStorage();
})();
