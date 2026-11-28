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
 * Em produção o branch do player é injetado via
 * `WebViewCompat.addDocumentStartJavaScript`. Aqui usamos `page.addInitScript`,
 * que executa no document-start de todos os frames da página — mesmo efeito.
 *
 * Critérios:
 *   - o parent encontra o iframe e `window.WebTV.player.getStatus()` responde;
 *   - o iframe captura o `data-c`, NÃO tem `window.Clappr` e tem `<video>`;
 *   - o Hls.js carrega o manifesto e buffers de vídeo (`ready` + `buffered`).
 *
 * Run with: node tests/rdcanais-v2.test.mjs
 * Requires: Edge running with --remote-debugging-port=9333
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
    label: 'temperos',
    parentUrl: 'https://rdcanais.cc/adultswim',
    playerHost: 'temperosdatia.site',
  },
  {
    label: 'mastruz',
    parentUrl: 'https://embedzaum.st/espn',
    playerHost: 'mastruzcomleite.site',
  },
];

const WAIT_MS = Number(process.env.WAIT_MS || 15000);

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
    if (player.video && player.video.readyState >= 2 && player.status && player.status.ready) {
      break;
    }
  }

  log(`parent: ${JSON.stringify(parent)}`);
  log(`player: ${JSON.stringify(player)}`);
  if (pageErrors.length) log(`pageerrors: ${pageErrors.join(' | ')}`);

  const problems = [];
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
      if (player.video.readyState < 2) {
        problems.push(`video readyState=${player.video.readyState}`);
      }
      if (player.video.error) problems.push(`video error=${player.video.error}`);
    }
    if (!player.status || player.status.ready !== true) {
      problems.push(`player status não ready: ${JSON.stringify(player.status)}`);
    } else if (!(player.status.buffered > 0)) {
      problems.push(`sem buffer (buffered=${player.status.buffered})`);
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
