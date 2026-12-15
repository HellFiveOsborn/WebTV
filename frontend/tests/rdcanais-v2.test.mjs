/**
 * Integration test for rdcanais-v2-replace-content.js
 *
 * O player do catálogo v2 não fica no parent: ele é um iframe cross-origin
 * (`temperosdatia.site` / `mastruzcomleite.site`). O script tem dois branches:
 *
 *   1. PARENT (`rdcanais.cc` / `embedzaum.st`): encontra o iframe, deixa em
 *      fullscreen, retransmite eventos e expõe `window.WebTV.player`.
 *   2. PLAYER (iframe): captura o `data-c` em document-start, remove os
 *      scripts do Clappr/P2P e monta o Hls.js.
 *
 * O site alterna o player por canal: além do legado Clappr (`data-c`),
 * os parents `rdcanais.pro` embutem JWPlayer (HLS) e Bitmovin (DASH).
 * O branch genérico descobre o manifesto pela rede/API/performance e
 * toca com Hls.js (`.m3u8`) ou dash.js (`.mpd`).
 *
 * Em produção o branch do player é injetado via
 * `WebViewCompat.addDocumentStartJavaScript`. Aqui usamos `page.addInitScript`,
 * que executa no document-start de todos os frames da página — mesmo efeito.
 *
 * Critérios:
 *   - o parent encontra o iframe e `window.WebTV.player.getStatus()` responde;
 *   - o iframe captura o stream (data-c ou genérico), NÃO tem `window.Clappr`
 *     e tem `<video>`;
 *   - o player carrega o manifesto certo (m3u8/mpd) e buffers (`ready` + `buffered`).
 *
 * Run (prefer Brave; Edge only as fallback — see AGENTS.md):
 *   & "C:\Program Files\BraveSoftware\Brave-Browser\Application\brave.exe" `
 *     --remote-debugging-port=9333 --remote-debugging-address=127.0.0.1 `
 *     --user-data-dir="$env:TEMP\brave-cdp-test" --no-first-run about:blank
 *   $env:CDP_URL = "http://127.0.0.1:9333"; node tests/rdcanais-v2.test.mjs
 */

import { chromium } from 'playwright-core';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const SCRIPTS_DIR = join(here, '..', 'docs', 'scripts');

const FILES = [
  { label: 'dev', path: join(SCRIPTS_DIR, 'rdcanais-v2-replace-content.js') },
  { label: 'min', path: join(SCRIPTS_DIR, 'rdcanais-v2-replace-content.min.js') },
];

const TARGETS = [
  {
    // Player JWPlayer (HLS) via parent rdcanais.pro — tipo mapeado `jw`.
    label: 'bandnews-jw',
    parentUrl: 'https://rdcanais.pro/bandnews',
    playerHost: 'queijoquente.click',
    manifest: 'm3u8',
    playerType: 'jw',
  },
  {
    // Player Bitmovin (DASH) via parent rdcanais.pro — tipo mapeado
    // `bitmovin`. Regressão coberta: captura só fechava no deadline de
    // 20s e o handler de erro do player original recarregava o topo
    // (loop) — o teste observa 20s pós-ready sem nenhuma navegação.
    label: 'bis-dash',
    parentUrl: 'https://rdcanais.pro/bis',
    playerHost: 'caldodecana.fun',
    manifest: 'mpd',
    playerType: 'bitmovin',
  },
];

const WAIT_MS = Number(process.env.WAIT_MS || 30000);
// Janela de observação pós-ready: nenhuma navegação do topo pode
// acontecer (reload do player original = loop de captura/tomada).
const OBSERVE_MS = Number(process.env.OBSERVE_MS || 20000);

function log(msg) {
  process.stdout.write(`[test] ${msg}\n`);
}
function fail(msg) {
  console.error(`\n[FAIL] ${msg}\n`);
  process.exit(1);
}
function pass(msg) {
  console.log(`\n[PASS] ${msg}\n`);
}

const browser = await chromium.connectOverCDP(
  process.env.CDP_URL || 'http://127.0.0.1:9333'
);
const ctx = browser.contexts()[0];

async function inspectParent(page) {
  return page.evaluate(() => {
    const iframe = document.querySelector('iframe');
    const api = window.WebTV && window.WebTV.player;
    let status = null;
    try {
      status = api && typeof api.getStatus === 'function' ? api.getStatus() : null;
    } catch (e) {
      status = { error: String(e) };
    }
    const cs = iframe ? getComputedStyle(iframe) : null;
    return {
      marker: !!window.__webtv_rdcanais_v2_parent,
      hasApi: !!api,
      status,
      iframe: iframe
        ? {
            src: iframe.src,
            position: cs.position,
            width: cs.width,
            height: cs.height,
            zIndex: cs.zIndex,
          }
        : null,
    };
  });
}

async function inspectPlayer(frame) {
  return frame.evaluate(() => {
    const video = document.getElementById('webtv-rdcanais-video');
    const api = window.WebTV && window.WebTV.player;
    let status = null;
    try {
      status = api && typeof api.getStatus === 'function' ? api.getStatus() : null;
    } catch (e) {
      status = { error: String(e) };
    }
    return {
      marker: window.__webtv_rdcanais_v2 || null,
      clappr: typeof window.Clappr,
      hls: typeof window.Hls,
      dashjs: typeof window.dashjs,
      video: video
        ? {
            readyState: video.readyState,
            currentTime: video.currentTime,
            paused: video.paused,
            muted: video.muted,
            videoWidth: video.videoWidth,
            videoHeight: video.videoHeight,
            error: video.error ? video.error.code : null,
          }
        : null,
      status,
      bodyText: document.body ? document.body.innerText.slice(0, 120) : '',
    };
  });
}

async function runCase(file, target) {
  log(`\n===== ${file.label} / ${target.label} (${target.parentUrl}) =====`);
  const page = await ctx.newPage();
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  let mainNavs = 0;
  page.on('framenavigated', (f) => {
    if (f === page.mainFrame()) mainNavs++;
  });

  const code = readFileSync(file.path, 'utf8');
  await page.addInitScript(code);

  let response;
  try {
    response = await page.goto(target.parentUrl, {
      waitUntil: 'domcontentloaded',
      timeout: 45000,
    });
  } catch (e) {
    await page.close();
    fail(`[${file.label}/${target.label}] goto falhou: ${e.message}`);
  }
  log(`status ${response ? response.status() : 'null'} url ${page.url()}`);

  // Espera o parent achar o iframe e o Hls.js bufferizar.
  const deadline = Date.now() + WAIT_MS;
  let parent = null;
  let player = null;
  let playerFrame = null;

  while (Date.now() < deadline) {
    await page.waitForTimeout(500);
    playerFrame = page
      .frames()
      .find((f) => f.url().includes(target.playerHost));
    if (!playerFrame) continue;
    try {
      parent = await inspectParent(page);
      player = await inspectPlayer(playerFrame);
    } catch (e) {
      // frame navegando/reload: tenta de novo
      continue;
    }
    const videoOk =
      player.video &&
      (player.video.readyState >= 2 ||
        (target.manifest === 'mpd' && player.video.videoWidth > 0));
    if (videoOk && player.status && player.status.ready) {
      break;
    }
  }

  log(`parent: ${JSON.stringify(parent)}`);
  log(`player: ${JSON.stringify(player)}`);
  if (pageErrors.length) log(`pageerrors: ${pageErrors.join(' | ')}`);

  // Observação pós-ready: o topo NÃO pode navegar (reload em loop) e
  // o nosso player continua o mesmo, tocando.
  const navsAtReady = mainNavs;
  const ctAtReady = player && player.video ? player.video.currentTime : null;
  await page.waitForTimeout(OBSERVE_MS);
  let playerAfter = null;
  try {
    const f2 = page.frames().find((f) => f.url().includes(target.playerHost));
    if (f2) playerAfter = await inspectPlayer(f2);
  } catch (e) { /* frame trocando = reload em curso */ }
  log(`player apos observacao: ${JSON.stringify(playerAfter)}`);
  log(`navegacoes do topo: ready=${navsAtReady} fim=${mainNavs}`);

  const problems = [];
  if (mainNavs !== navsAtReady) {
    problems.push(`topo navegou apos a tomada (${navsAtReady} -> ${mainNavs}): reload em loop`);
  }
  if (!playerAfter || !playerAfter.video || playerAfter.video.paused) {
    problems.push('player nao continuou tocando apos a observacao');
  } else if (ctAtReady !== null && !(playerAfter.video.currentTime > ctAtReady)) {
    // DASH ao vivo: currentTime anda devagar (borda do DVR); basta nao
    // ter resetado/zerado. HLS do bandnews avança normalmente.
    if (playerAfter.video.currentTime < ctAtReady) {
      problems.push(`currentTime resetou (${ctAtReady} -> ${playerAfter.video.currentTime})`);
    }
  }
  if (!parent) problems.push('parent não inspecionado');
  else {
    if (!parent.marker) problems.push('parent branch não inicializou');
    if (!parent.hasApi) problems.push('window.WebTV.player ausente no parent');
    if (!parent.iframe) problems.push('iframe do player ausente');
    else if (parent.iframe.position !== 'fixed') {
      problems.push(`iframe não está fullscreen (position=${parent.iframe.position})`);
    }
    if (!parent.status || parent.status.found !== true) {
      problems.push(`parent status inválido: ${JSON.stringify(parent.status)}`);
    }
  }

  if (!player) problems.push('player branch não inspecionado');
  else {
    if (!player.marker) problems.push('player branch não inicializou');
    if (player.clappr !== 'undefined') problems.push('Clappr ainda carregou');
    if (!player.video) problems.push('<video> do WebTV ausente');
    else {
      // DASH/MSE pode ficar em readyState=1 mesmo tocando (frames em
      // videoWidth) — aceita quando ha dimensao de video decodificada.
      const dashOk = target.manifest === 'mpd' && player.video.videoWidth > 0;
      if (player.video.readyState < 2 && !dashOk) {
        problems.push(`video readyState=${player.video.readyState}`);
      }
      if (player.video.error) problems.push(`video error=${player.video.error}`);
    }
    if (!player.status || player.status.ready !== true) {
      problems.push(`player status não ready: ${JSON.stringify(player.status)}`);
    } else if (!(player.status.buffered > 0)) {
      problems.push(`sem buffer (buffered=${player.status.buffered})`);
    }
    if (player.status && player.status.playerType !== target.playerType) {
      problems.push(
        `tipo de player mapeado errado: status=${player.status.playerType} esperado=${target.playerType}`,
      );
    }
    const finalUrl = (player.status && player.status.url) || '';
    const needle = target.manifest === 'mpd' ? '.mpd' : '.m3u8';
    if (!finalUrl.includes(needle)) {
      problems.push(`url final inesperada (${finalUrl}) — esperado manifesto ${needle}`);
    }
    if (target.manifest === 'mpd' && player.dashjs !== 'object') {
      problems.push(`dash.js não carregou (typeof=${player.dashjs})`);
    }
  }

  await page.close();

  if (problems.length) {
    fail(`[${file.label}/${target.label}] ${problems.join('; ')}`);
  }
  pass(`${file.label}/${target.label}: parent + player + Hls.js OK`);
}

for (const file of FILES) {
  for (const target of TARGETS) {
    await runCase(file, target);
  }
}

console.log('\nTodos os casos passaram.');
process.exit(0);
