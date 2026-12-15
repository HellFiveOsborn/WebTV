/**
 * Integration test for embedprime-replace-content.js
 *
 * Contract:
 *   1. Load https://embedprime.lat/e/?canal=cartoonnetwork
 *   2. Wait for the original player (/pl/player.js) to bootstrap
 *   3. Inject embedprime-replace-content.js
 *   4. Wait for our Hls.js to bootstrap (discovery via /api/player/*)
 *   5. Assert: #webtv-player-video present, exactly 1 <video>,
 *      Hls.js loaded the ROOT manifest (index.m3u8, not a media
 *      playlist) and parsed levels
 *   5b. No anti-AdBlock overlay from /pl/guard.js (#pe-guard) in the
 *      DOM — checked at the end AND after crossing one 15s guard tick
 *   5c. Original player inaudible after takeover: captured #vp ref is
 *      paused/muted/volume-0 and their hlsInst is destroyed (no
 *      second, delayed audio track playing alongside ours)
 *   6. Drain 6s: at most 1 root-manifest fetch (original poller dead)
 *      and few .ts segment fetches (only our player active)
 *   7. Smoke-test window.WebTV.player (getStatus/quality/pause)
 *
 * Run (prefer Brave; Edge only as fallback — see AGENTS.md):
 *   & "C:\Program Files\BraveSoftware\Brave-Browser\Application\brave.exe" `
 *     --remote-debugging-port=9333 --remote-debugging-address=127.0.0.1 `
 *     --user-data-dir="$env:TEMP\brave-cdp-test" --no-first-run about:blank
 *   $env:CDP_URL = "http://127.0.0.1:9333"; node tests/embedprime.test.mjs
 * Overrides: TARGET_URL, SCRIPT_PATH (defaults: cartoonnetwork canal,
 *            ../docs/scripts/embedprime-replace-content.js)
 * Requires a Chromium browser (Brave preferred) with --remote-debugging-port.
 */

import pkg from '../node_modules/playwright-core/index.js';
const { chromium } = pkg;
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const TARGET_URL = process.env.TARGET_URL || 'https://embedprime.lat/e/?canal=cartoonnetwork';
const SCRIPT_PATH = process.env.SCRIPT_PATH || resolve(HERE, '..', 'docs', 'scripts', 'embedprime-replace-content.js');

const PRE_INJECTION_WAIT_MS = 5000;
const POST_INJECTION_WAIT_MS = 8000;
const DRAIN_MS = 6000;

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

const browser = await chromium.connectOverCDP(process.env.CDP_URL || 'http://127.0.0.1:9333');
const ctx = browser.contexts()[0];
let page = ctx.pages()[0];
if (!page) page = await ctx.newPage();

page.on('console', (msg) => {
  if (msg.type() === 'error') log(`[pageerror] ${msg.text()}`);
});
page.on('pageerror', (err) => log(`[pageerror] ${err.message}`));

await page.addInitScript(() => {
  window.__msLog = [];
  const OrigMS = window.MediaSource;
  if (OrigMS) {
    window.MediaSource = new Proxy(OrigMS, {
      construct(target, args) {
        const ms = new target(...args);
        window.__msLog.push({ type: 'create', t: Date.now() });
        return ms;
      },
      get(target, prop) { return target[prop]; }
    });
  }
  // Keep a ref to the original #vp: after replaceDocument it is
  // detached from the DOM but can keep playing (double-audio bug).
  window.__vpRef = null;
  setInterval(() => {
    if (!window.__vpRef) {
      const el = document.getElementById('vp');
      if (el) window.__vpRef = el;
    }
  }, 100);
});

const navStart = Date.now();
const allFetches = [];
page.on('request', (req) => {
  const u = req.url();
  if (/\.m3u8|\.ts(\?|$)/i.test(u)) {
    allFetches.push({ t: Date.now() - navStart, u });
  }
});

log(`Loading ${TARGET_URL}…`);
await page.goto(TARGET_URL, { waitUntil: 'domcontentloaded', timeout: 30000 })
  .catch((e) => log(`goto error (non-fatal): ${e.message}`));

log(`Waiting ${PRE_INJECTION_WAIT_MS}ms for the original player to bootstrap…`);
await page.waitForTimeout(PRE_INJECTION_WAIT_MS);

const before = await page.evaluate(() => ({
  hasOriginalVideo: !!document.querySelector('#vp'),
  mediaSources: window.__msLog.length,
  rootManifestSeen: performance.getEntriesByType('resource').some((e) => /\/index\.m3u8(\?|$)/i.test(e.name)),
}));
log(`Before injection: ${JSON.stringify(before)}`);
if (!before.hasOriginalVideo) {
  fail('Original player did not bootstrap — #vp <video> missing. Test environment issue.');
}
if (!before.rootManifestSeen) {
  fail('Original player never fetched the root index.m3u8. Test environment issue.');
}

const injection = readFileSync(SCRIPT_PATH, 'utf8');
log(`Injecting ${SCRIPT_PATH} (${injection.length} bytes)…`);
await page.evaluate(injection);

log(`Waiting ${POST_INJECTION_WAIT_MS}ms for discovery + our Hls.js…`);
await page.waitForTimeout(POST_INJECTION_WAIT_MS);

const midState = await page.evaluate(() => ({
  totalMS: window.__msLog.length,
  ourVideo: !!document.querySelector('#webtv-player-video'),
}));
log(`Mid state: ${JSON.stringify(midState)}`);

log(`Draining ${DRAIN_MS}ms — original player must NOT fetch during this window…`);
await page.waitForTimeout(DRAIN_MS);

const drainStartT = PRE_INJECTION_WAIT_MS + POST_INJECTION_WAIT_MS;
const fetchesInDrain = allFetches.filter((f) => f.t >= drainStartT);
const rootInDrain = fetchesInDrain.filter((f) => /\/index\.m3u8(\?|$)/i.test(f.u));
const tsInDrain = fetchesInDrain.filter((f) => /\.ts(\?|$)/i.test(f.u) && !/\.m3u8/.test(f.u));

log(`Network during drain window (t≥${drainStartT}ms):`);
log(`  root index.m3u8 fetches: ${rootInDrain.length}  [${rootInDrain.map(f => f.t).join(', ')}]`);
log(`  .ts fetches:  ${tsInDrain.length}  [${tsInDrain.map(f => f.t).join(', ')}]`);

const finalState = await page.evaluate(() => ({
  totalMS: window.__msLog.length,
  videos: document.querySelectorAll('video').length,
  ourVideo: !!document.querySelector('#webtv-player-video'),
  hlsInstanceExists: !!window.__webtv_hls,
  hlsUrl: window.__webtv_hls ? window.__webtv_hls.url : null,
  hlsManifestParsed: !!(window.__webtv_hls && window.__webtv_hls.levels && window.__webtv_hls.levels.length > 0),
  hlsLevels: window.__webtv_hls && window.__webtv_hls.levels ? window.__webtv_hls.levels.length : 0,
  status: window.WebTV && window.WebTV.player ? window.WebTV.player.getStatus() : null,
  qualityLevels: window.WebTV && window.WebTV.player && window.WebTV.player.quality
    ? window.WebTV.player.quality.getLevels() : null,
  peGuard: !!document.getElementById('pe-guard'),
  peGuardCss: !!document.getElementById('pe-guard-css'),
}));
log(`Final state: ${JSON.stringify(finalState, null, 2)}`);

// 0. Hls.js must load the ROOT manifest (index.m3u8), not a media playlist.
if (finalState.hlsUrl && /(mono\.ts\.m3u8|tracks-v1a1[^?]*\.m3u8)(\?|$)/i.test(finalState.hlsUrl)) {
  fail(`Hls.js loaded a media playlist instead of the root manifest: ${finalState.hlsUrl}`);
}
if (!finalState.hlsManifestParsed) {
  fail(`Hls.js manifest was never parsed — levels are empty. URL: ${finalState.hlsUrl}`);
}

// 1. Injected player present, single <video>.
if (!finalState.ourVideo) {
  fail(`Our #webtv-player-video is missing — replacement script failed to mount.`);
}
if (finalState.videos !== 1) {
  fail(`Expected exactly 1 <video> in DOM, got ${finalState.videos}.`);
}

// 2. Root-manifest poller of the original player must be dead.
if (rootInDrain.length > 1) {
  fail(`Original player's manifest poller is still alive: ${rootInDrain.length} index.m3u8 fetches during drain window.`);
}

// 3. Few .ts fetches during drain — only our Hls.js active.
if (tsInDrain.length > 10) {
  fail(`Too many .ts fetches during drain window: ${tsInDrain.length} (expected ≤10). ` +
       `Indicates the original segment loader is still active after replaceDOM.`);
}

// 4. WebTV.player smoke test (contract EVENTS_API.md).
if (!finalState.status || !finalState.status.found) {
  fail(`window.WebTV.player.getStatus().found is not true: ${JSON.stringify(finalState.status)}`);
}
if (!Array.isArray(finalState.qualityLevels) || finalState.qualityLevels.length < 1) {
  fail(`quality.getLevels() did not return levels: ${JSON.stringify(finalState.qualityLevels)}`);
}

const apiSmoke = await page.evaluate(async () => {
  const p = window.WebTV.player;
  const paused = p.pause();
  const status = p.getStatus();
  let playResult = null;
  try {
    if (window.WebTV.unmuteAudio) window.WebTV.unmuteAudio();
    playResult = await p.play();
  } catch (e) {
    playResult = { ok: false, reason: String(e) };
  }
  return { paused, statusPaused: status.paused, playResult };
});
log(`API smoke: ${JSON.stringify(apiSmoke)}`);
if (!apiSmoke.paused || apiSmoke.paused.ok !== true) {
  fail(`player.pause() did not return {ok:true}: ${JSON.stringify(apiSmoke.paused)}`);
}
// play() result is logged only: autoplay-with-sound policies vary by browser.

// 5. No anti-AdBlock overlay (/pl/guard.js) — neither now nor after
// crossing one 15s guard recheck tick (the guard kept running after
// our takeover and re-showed #pe-guard over the player on the TV).
if (finalState.peGuard || finalState.peGuardCss) {
  fail(`Guard overlay present after takeover (peGuard=${finalState.peGuard}, peGuardCss=${finalState.peGuardCss})`);
}
log('Waiting 16s to cross one guard recheck tick (15s)…');
await page.waitForTimeout(16000);
const afterTick = await page.evaluate(() => ({
  peGuard: !!document.getElementById('pe-guard'),
  peGuardCss: !!document.getElementById('pe-guard-css'),
  ourVideo: !!document.querySelector('#webtv-player-video'),
  status: window.WebTV && window.WebTV.player ? window.WebTV.player.getStatus() : null,
  origVp: window.__vpRef
    ? { paused: window.__vpRef.paused, muted: window.__vpRef.muted, volume: window.__vpRef.volume, ct: window.__vpRef.currentTime }
    : null,
  origHlsAlive: (() => { try { return typeof hlsInst !== 'undefined' && !!hlsInst; } catch (e) { return false; } })(),
}));
log(`After guard tick: ${JSON.stringify(afterTick)}`);
if (afterTick.peGuard || afterTick.peGuardCss) {
  fail(`Guard overlay appeared after the 15s recheck tick (peGuard=${afterTick.peGuard}, peGuardCss=${afterTick.peGuardCss})`);
}
if (!afterTick.ourVideo || !afterTick.status || !afterTick.status.found) {
  fail(`Our player did not survive the guard tick: ${JSON.stringify(afterTick)}`);
}

// 5c. Original player must stay inaudible: their async init() can
// create hlsInst during our discovery; the detached #vp then plays
// delayed audio in parallel if not silenced (reported bug).
if (afterTick.origVp && !afterTick.origVp.paused && !afterTick.origVp.muted && afterTick.origVp.volume > 0) {
  fail(`Original #vp audible after takeover (double audio): ${JSON.stringify(afterTick.origVp)}`);
}
if (afterTick.origHlsAlive) {
  fail('Original hlsInst still alive after takeover (their MSE pipeline not destroyed)');
}

pass(`EmbedPrime replacement OK. Root fetches in drain: ${rootInDrain.length}, ` +
     `.ts fetches: ${tsInDrain.length}, MediaSources total: ${finalState.totalMS}, ` +
     `levels: ${finalState.hlsLevels}.`);

await browser.close();
