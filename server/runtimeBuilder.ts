import crypto from 'node:crypto';
import * as cheerio from 'cheerio';
import JSZip from 'jszip';
import { generateAiExplorerScript } from './explorer.ts';
import {
  appendRenpyProgressiveEntries,
  buildRenpyDictJson,
  generateRenpyPtBrScript,
  isRenpyWebBuild,
  patchRenpyGameZip,
} from './renpy.ts';
import type { GameSession, VirtualFile } from './types.ts';

function buildDictionaryPairs(session: GameSession): Array<[string, string]> {
  const pairs: Array<[string, string]> = [];
  for (const entry of session.entries) {
    if (entry.status === 'skipped') continue;
    const orig = entry.original.trim();
    const trans = entry.translated.trim();
    if (!orig || !trans) continue;
    pairs.push([orig, trans]);
  }
  return pairs;
}

function buildLookupMaps(session: GameSession) {
  const pairs = buildDictionaryPairs(session);
  const exactMap: Record<string, string> = {};
  const lowerMap: Record<string, string> = {};

  for (const [orig, trans] of pairs) {
    exactMap[orig] = trans;
    lowerMap[orig.toLowerCase()] = trans;
  }

  const prefixPairs = pairs
    .filter(([orig]) => orig.length >= 3 && orig.length <= 60)
    .sort((a, b) => b[0].length - a[0].length);

  return { pairs, exactMap, lowerMap, prefixPairs };
}

const patchedZipCache = new WeakMap<GameSession, { hash: string; buffer: Buffer }>();

export async function getPatchedRenpyArtifacts(session: GameSession): Promise<{
  isRenpy: boolean;
  dictJson: string;
  rpyScript: string;
  patchedGameZip: Buffer | null;
}> {
  const indexHtml = session.files.get('index.html')?.content.toString('utf-8') || '';
  const isRenpy = session.engineDetected === "Ren'Py Web" || isRenpyWebBuild(indexHtml, session.files);
  const { exactMap, lowerMap, prefixPairs } = buildLookupMaps(session);
  const dictJson = buildRenpyDictJson(exactMap, lowerMap, prefixPairs);
  const rpyScript = generateRenpyPtBrScript();

  let patchedGameZip: Buffer | null = null;
  const origZip = session.files.get('game.zip');
  if (origZip) {
    const hash = crypto.createHash('sha1').update(dictJson).digest('hex');
    const cached = patchedZipCache.get(session);
    if (cached && cached.hash === hash) {
      patchedGameZip = cached.buffer;
    } else {
      patchedGameZip = await patchRenpyGameZip(origZip.content, dictJson, rpyScript);
      patchedZipCache.set(session, { hash, buffer: patchedGameZip });
    }
  }

  return { isRenpy, dictJson, rpyScript, patchedGameZip };
}

export function generatePtBrRuntimeScript(session: GameSession): string {
  const { exactMap, lowerMap, prefixPairs } = buildLookupMaps(session);

  return `/* LudoBR PT-BR Real-Time Compatibility Runtime */
(function () {
  if (window.__LUDOBR_RUNTIME_INSTALLED__) return;
  window.__LUDOBR_RUNTIME_INSTALLED__ = true;

  var ACTIVE = true;
  var EXACT = ${JSON.stringify(exactMap)};
  var LOWER = ${JSON.stringify(lowerMap)};
  var PREFIXES = ${JSON.stringify(prefixPairs)};

  // Ensure pt-BR language compatibility for engines/scripts checking navigator.language
  try {
    Object.defineProperty(navigator, 'language', {
      configurable: true,
      get: function () { return ACTIVE ? 'pt-BR' : 'en-US'; }
    });
    Object.defineProperty(navigator, 'languages', {
      configurable: true,
      get: function () { return ACTIVE ? ['pt-BR', 'pt', 'en-US'] : ['en-US', 'en']; }
    });
    if (document.documentElement) {
      document.documentElement.lang = 'pt-BR';
    }
  } catch (_) {}

  // Prevent stale Service Worker caches (e.g., Ren'Py Web PWA worker) from bypassing live PT-BR patches
  try {
    if (navigator.serviceWorker && typeof navigator.serviceWorker.register === 'function') {
      navigator.serviceWorker.register = function () {
        return Promise.resolve({
          scope: './',
          unregister: function () { return Promise.resolve(true); },
          update: function () { return Promise.resolve(); }
        });
      };
    }
  } catch (_) {}

  function translateText(input) {
    if (!ACTIVE || typeof input !== 'string') return input;
    var trimmed = input.trim();
    if (!trimmed || trimmed.length < 2) return input;

    var leadSpace = input.slice(0, input.length - input.trimStart().length);
    var trailSpace = input.slice(input.trimEnd().length);

    if (Object.prototype.hasOwnProperty.call(EXACT, trimmed)) {
      return leadSpace + EXACT[trimmed] + trailSpace;
    }

    var lower = trimmed.toLowerCase();
    if (Object.prototype.hasOwnProperty.call(LOWER, lower)) {
      return leadSpace + LOWER[lower] + trailSpace;
    }

    // Dynamic prefix/suffix match for HUD counters like "Score: 150", "Wave 3", "Hull: 80%"
    for (var i = 0; i < PREFIXES.length; i++) {
      var origPrefix = PREFIXES[i][0];
      var transPrefix = PREFIXES[i][1];
      if (trimmed.length > origPrefix.length && trimmed.indexOf(origPrefix) === 0) {
        var rest = trimmed.slice(origPrefix.length);
        if (/^[\\s:\\-–—0-9/%.,!]+$/.test(rest) || /^\\s+[0-9]/.test(rest)) {
          return leadSpace + transPrefix + rest + trailSpace;
        }
      }
    }

    // Fallback: replace known substrings inside compound HUD labels like "Health: 100/100"
    var colonIdx = trimmed.indexOf(':');
    if (colonIdx > 1 && colonIdx < 40) {
      var head = trimmed.slice(0, colonIdx).trim();
      var headWithColon = head + ':';
      var tail = trimmed.slice(colonIdx + 1);
      if (Object.prototype.hasOwnProperty.call(EXACT, headWithColon)) {
        return leadSpace + EXACT[headWithColon] + tail + trailSpace;
      }
      if (Object.prototype.hasOwnProperty.call(EXACT, head)) {
        return leadSpace + EXACT[head] + ':' + tail + trailSpace;
      }
    }

    return input;
  }

  window.__LUDOBR_TRANSLATE__ = translateText;

  // 1. Real-time Canvas 2D interception (Phaser, PixiJS, Construct, Vanilla Canvas)
  if (typeof CanvasRenderingContext2D !== 'undefined') {
    var origFillText = CanvasRenderingContext2D.prototype.fillText;
    var origStrokeText = CanvasRenderingContext2D.prototype.strokeText;
    var origMeasureText = CanvasRenderingContext2D.prototype.measureText;

    CanvasRenderingContext2D.prototype.fillText = function (text, x, y, maxWidth) {
      var out = translateText(String(text));
      return maxWidth !== undefined
        ? origFillText.call(this, out, x, y, maxWidth)
        : origFillText.call(this, out, x, y);
    };

    CanvasRenderingContext2D.prototype.strokeText = function (text, x, y, maxWidth) {
      var out = translateText(String(text));
      return maxWidth !== undefined
        ? origStrokeText.call(this, out, x, y, maxWidth)
        : origStrokeText.call(this, out, x, y);
    };

    CanvasRenderingContext2D.prototype.measureText = function (text) {
      return origMeasureText.call(this, translateText(String(text)));
    };
  }

  // 1b. Real-time PixiJS Text interception (when game loads PIXI)
  function installPixiHook() {
    if (typeof window.PIXI === 'undefined' || !window.PIXI.Text || window.__LUDOBR_PIXI_HOOKED__) return;
    window.__LUDOBR_PIXI_HOOKED__ = true;
    var desc = Object.getOwnPropertyDescriptor(window.PIXI.Text.prototype, 'text');
    if (desc && desc.set) {
      var origSet = desc.set;
      Object.defineProperty(window.PIXI.Text.prototype, 'text', {
        configurable: true,
        get: desc.get,
        set: function (val) {
          return origSet.call(this, translateText(String(val)));
        }
      });
    }
  }
  window.addEventListener('DOMContentLoaded', installPixiHook);
  window.addEventListener('load', installPixiHook);

  // 2. Real-time DOM walker & MutationObserver with lossless original restore
  var originalNodeMap = new WeakMap();
  var originalAttrMap = new WeakMap();
  var originalTitle = document.title;
  var applying = false;

  function processTextNode(node) {
    if (!node || !node.parentElement) return;
    var tag = node.parentElement.tagName;
    if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT') return;
    var current = node.nodeValue || '';
    if (!current.trim()) return;

    if (!originalNodeMap.has(node)) {
      originalNodeMap.set(node, current);
    } else if (ACTIVE) {
      // If game script updated the text node dynamically, refresh stored original
      var prevOriginal = originalNodeMap.get(node);
      if (current !== translateText(prevOriginal)) {
        originalNodeMap.set(node, current);
      }
    }

    var baseText = originalNodeMap.get(node);
    var target = ACTIVE ? translateText(baseText) : baseText;
    if (node.nodeValue !== target) {
      node.nodeValue = target;
    }
  }

  function processElementAttrs(el) {
    if (!el || el.nodeType !== 1) return;
    var attrs = ['placeholder', 'title', 'alt', 'aria-label'];
    if (el.tagName === 'INPUT' && (el.type === 'button' || el.type === 'submit' || el.type === 'reset')) {
      attrs.push('value');
    }
    var store = originalAttrMap.get(el) || {};
    for (var i = 0; i < attrs.length; i++) {
      var attr = attrs[i];
      var val = el.getAttribute(attr);
      if (!val) continue;
      if (store[attr] === undefined) store[attr] = val;
      var target = ACTIVE ? translateText(store[attr]) : store[attr];
      if (val !== target) el.setAttribute(attr, target);
    }
    originalAttrMap.set(el, store);
  }

  function scanDom(root) {
    if (!root || applying) return;
    applying = true;
    try {
      if (document.title) {
        if (!originalTitle) originalTitle = document.title;
        document.title = ACTIVE ? translateText(originalTitle) : originalTitle;
      }
      var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      var node;
      while ((node = walker.nextNode())) {
        processTextNode(node);
      }
      if (root.querySelectorAll) {
        var els = root.querySelectorAll('[placeholder],[title],[alt],[aria-label],input[type=button],input[type=submit]');
        for (var i = 0; i < els.length; i++) {
          processElementAttrs(els[i]);
        }
      }
    } finally {
      applying = false;
    }
  }

  function startObserver() {
    if (!document.body) return;
    scanDom(document.body);
    var observer = new MutationObserver(function (mutations) {
      if (applying) return;
      applying = true;
      try {
        for (var i = 0; i < mutations.length; i++) {
          var m = mutations[i];
          if (m.type === 'characterData') {
            processTextNode(m.target);
          } else if (m.type === 'childList') {
            for (var j = 0; j < m.addedNodes.length; j++) {
              var added = m.addedNodes[j];
              if (added.nodeType === 3) {
                processTextNode(added);
              } else if (added.nodeType === 1) {
                var w = document.createTreeWalker(added, NodeFilter.SHOW_TEXT);
                var n;
                while ((n = w.nextNode())) processTextNode(n);
                processElementAttrs(added);
              }
            }
          }
        }
      } finally {
        applying = false;
      }
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', startObserver);
  } else {
    startObserver();
  }

  // 3. Intercept JSON fetch responses to apply pt-BR translations automatically
  if (typeof window.fetch === 'function') {
    var origFetch = window.fetch.bind(window);
    window.fetch = function (input, init) {
      return origFetch(input, init).then(function (res) {
        var ct = (res.headers && res.headers.get('content-type')) || '';
        var url = typeof input === 'string' ? input : (input && input.url) || '';
        if (ACTIVE && (ct.indexOf('application/json') !== -1 || /\\.json(\\?|$)/i.test(url))) {
          return res.clone().json().then(function (data) {
            function walkJson(val) {
              if (typeof val === 'string') return translateText(val);
              if (Array.isArray(val)) return val.map(walkJson);
              if (val && typeof val === 'object') {
                var out = {};
                var keys = Object.keys(val);
                for (var k = 0; k < keys.length; k++) {
                  var key = keys[k];
                  if (key === 'supportedLanguages' && Array.isArray(val[key])) {
                    var langs = val[key].slice();
                    if (langs.indexOf('pt-BR') === -1) langs.unshift('pt-BR');
                    out[key] = langs;
                  } else {
                    out[key] = walkJson(val[key]);
                  }
                }
                return out;
              }
              return val;
            }
            var translatedObj = walkJson(data);
            return new Response(JSON.stringify(translatedObj), {
              status: res.status,
              statusText: res.statusText,
              headers: res.headers
            });
          }).catch(function () { return res; });
        }
        return res;
      });
    };
  }

  // Allow live switching between PT-BR and Original from the Test Arena
  window.addEventListener('message', function (ev) {
    if (ev && ev.data && ev.data.type === 'LUDOBR_SET_LANG') {
      ACTIVE = ev.data.lang === 'pt-BR';
      if (document.documentElement) {
        document.documentElement.lang = ACTIVE ? 'pt-BR' : 'en';
      }
      if (document.body) scanDom(document.body);
    }
  });
})();
`;
}

function translateJsonValue(val: unknown, exactMap: Map<string, string>): unknown {
  if (typeof val === 'string') {
    const trimmed = val.trim();
    return exactMap.get(trimmed) ?? val;
  }
  if (Array.isArray(val)) {
    return val.map((item) => translateJsonValue(item, exactMap));
  }
  if (val && typeof val === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      if (k === 'supportedLanguages' && Array.isArray(v)) {
        const list = [...v];
        if (!list.includes('pt-BR')) list.unshift('pt-BR');
        out[k] = list;
      } else {
        out[k] = translateJsonValue(v, exactMap);
      }
    }
    return out;
  }
  return val;
}

export function buildPatchedHtml(
  session: GameSession,
  rawHtml: string,
  runtimeUrl: string,
  applyStaticHtmlTranslation: boolean,
  explorerUrl?: string
): string {
  const $ = cheerio.load(rawHtml);

  // Remove any previously injected runtime tags
  $('script[data-ludobr-runtime="true"]').remove();
  $('script[data-ludobr-explorer="true"]').remove();

  if (explorerUrl) {
    const explorerTag = `<script data-ludobr-explorer="true" src="${explorerUrl}"></script>`;
    if ($('head').length) {
      $('head').prepend(explorerTag);
    } else {
      $.root().prepend(explorerTag);
    }
    return $.html();
  }

  $('html').attr('lang', 'pt-BR');

  // Inject runtime as the first script in <head>
  const runtimeTag = `<script data-ludobr-runtime="true" src="${runtimeUrl}"></script>`;
  if ($('head').length) {
    $('head').prepend(runtimeTag);
  } else {
    $.root().prepend(runtimeTag);
  }

  if (applyStaticHtmlTranslation) {
    const exactMap = new Map(buildDictionaryPairs(session));
    const titleEl = $('title').first();
    if (titleEl.length) {
      const t = titleEl.text().trim();
      if (exactMap.has(t)) titleEl.text(exactMap.get(t)!);
    }

    const walk = (el: cheerio.Cheerio<any>) => {
      el.contents().each((_, node) => {
        if (node.type === 'text') {
          const parentTag = (node.parent as any)?.tagName?.toLowerCase();
          if (parentTag && ['script', 'style', 'noscript', 'svg'].includes(parentTag)) return;
          const raw = node.data || '';
          const trimmed = raw.replace(/\s+/g, ' ').trim();
          if (exactMap.has(trimmed)) {
            node.data = raw.replace(trimmed, exactMap.get(trimmed)!);
          }
        } else if (node.type === 'tag') {
          const tagName = (node as any).tagName?.toLowerCase() || '';
          if (['script', 'style', 'noscript', 'svg'].includes(tagName)) return;
          const attribs = (node as any).attribs || {};
          for (const attr of ['placeholder', 'title', 'alt', 'aria-label', 'value']) {
            if (attribs[attr] && exactMap.has(attribs[attr].trim())) {
              $(node).attr(attr, exactMap.get(attribs[attr].trim())!);
            }
          }
          walk($(node));
        }
      });
    };
    if ($('body').length) walk($('body'));
  }

  return $.html();
}

export async function buildGameZipBuffer(session: GameSession): Promise<Buffer> {
  const zip = new JSZip();
  const exactMap = new Map(buildDictionaryPairs(session));
  const renpyArtifacts = await getPatchedRenpyArtifacts(session);

  // Add standalone pt-BR runtime script
  zip.file('__ptbr_runtime__.js', generatePtBrRuntimeScript(session));

  // Generate standalone locales/pt-BR.json dictionary
  const ptBrDictionary: Record<string, string> = {};
  for (const [orig, trans] of exactMap.entries()) {
    ptBrDictionary[orig] = trans;
  }
  zip.file('ludobr-pt-br.json', JSON.stringify(ptBrDictionary, null, 2));

  // Add all game files (patching HTML, JSON, and Ren'Py Web archives/manifests)
  for (const [filePath, file] of session.files.entries()) {
    if (filePath === 'index.html') {
      const patched = buildPatchedHtml(
        session,
        file.content.toString('utf-8'),
        './__ptbr_runtime__.js',
        true
      );
      zip.file('index.html', patched);
    } else if (filePath === 'game.zip' && renpyArtifacts.patchedGameZip) {
      zip.file('game.zip', renpyArtifacts.patchedGameZip);
    } else if (filePath === 'progressive_download.txt' && renpyArtifacts.isRenpy) {
      zip.file(
        'progressive_download.txt',
        appendRenpyProgressiveEntries(file.content.toString('utf-8'))
      );
    } else if (file.isText && filePath.endsWith('.json')) {
      try {
        const parsed = JSON.parse(file.content.toString('utf-8'));
        const translatedObj = translateJsonValue(parsed, exactMap);
        zip.file(filePath, JSON.stringify(translatedObj, null, 2));
      } catch {
        zip.file(filePath, file.content);
      }
    } else {
      zip.file(filePath, file.content);
    }
  }

  if (renpyArtifacts.isRenpy && !session.files.has('game.zip')) {
    zip.file('game/ludobr_ptbr_dict.json', renpyArtifacts.dictJson);
    zip.file('game/zz_ludobr_ptbr.rpy', renpyArtifacts.rpyScript);
  }

  // Add helpful PT-BR readme
  zip.file(
    'LEIA-ME-PTBR.txt',
    [
      `Jogo traduzido para Português do Brasil (pt-BR) via LudoBR`,
      `Título original: ${session.title}`,
      `URL de origem: ${session.sourceUrl}`,
      `Motor detectado: ${session.engineDetected}`,
      `Textos traduzidos: ${session.stats.translatedCount} de ${session.entries.length}`,
      ``,
      `Como jogar localmente:`,
      `1. Extraia todos os arquivos desta pasta ZIP mantendo a estrutura de diretórios.`,
      `2. Jogos WebAssembly (Ren'Py Web, Godot, Unity) e jogos com fetch/JSON precisam ser abertos via servidor HTTP local (ex: "npx serve ." ou "python3 -m http.server") para evitar bloqueios de CORS do protocolo file://.`,
      `3. O arquivo __ptbr_runtime__.js, o dicionário ludobr-pt-br.json e (em jogos Ren'Py) o patch game/zz_ludobr_ptbr.rpy dentro do game.zip aplicam a tradução em tempo real em pt-BR.`,
    ].join('\n')
  );

  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

export async function getServedFileForPlay(
  session: GameSession,
  requestedRelPath: string,
  mode: 'play' | 'explore' = 'play'
): Promise<{ mimeType: string; content: Buffer } | null> {
  const cleanPath = requestedRelPath.replace(/^\/+/, '') || 'index.html';

  if (cleanPath === '__ptbr_runtime__.js') {
    return {
      mimeType: 'application/javascript; charset=utf-8',
      content: Buffer.from(generatePtBrRuntimeScript(session), 'utf-8'),
    };
  }

  if (cleanPath === '__ai_explorer__.js') {
    return {
      mimeType: 'application/javascript; charset=utf-8',
      content: Buffer.from(
        generateAiExplorerScript(session.id, session.engineDetected, {
          birthDate: session.userBirthDate,
          age: session.userAge,
          isAdult: typeof session.userAge === 'number' && session.userAge >= 18,
        }),
        'utf-8'
      ),
    };
  }

  if (cleanPath === 'service-worker.js' && session.engineDetected === "Ren'Py Web") {
    return {
      mimeType: 'application/javascript; charset=utf-8',
      content: Buffer.from(
        'self.addEventListener("install",function(){self.skipWaiting()});self.addEventListener("activate",function(e){e.waitUntil(self.clients.claim())});',
        'utf-8'
      ),
    };
  }

  if (mode === 'play' && session.engineDetected === "Ren'Py Web") {
    if (cleanPath === 'game/zz_ludobr_ptbr.rpy' || cleanPath === 'zz_ludobr_ptbr.rpy') {
      return {
        mimeType: 'text/plain; charset=utf-8',
        content: Buffer.from(generateRenpyPtBrScript(), 'utf-8'),
      };
    }
    if (cleanPath === 'game/ludobr_ptbr_dict.json' || cleanPath === 'ludobr_ptbr_dict.json') {
      const { dictJson } = await getPatchedRenpyArtifacts(session);
      return {
        mimeType: 'application/json; charset=utf-8',
        content: Buffer.from(dictJson, 'utf-8'),
      };
    }
  }

  const file: VirtualFile | undefined = session.files.get(cleanPath);
  if (!file) return null;

  if (cleanPath === 'game.zip' && mode === 'play') {
    const { patchedGameZip } = await getPatchedRenpyArtifacts(session);
    if (patchedGameZip) {
      return {
        mimeType: 'application/zip',
        content: patchedGameZip,
      };
    }
  }

  if (cleanPath === 'progressive_download.txt' && mode === 'play' && session.engineDetected === "Ren'Py Web") {
    return {
      mimeType: 'text/plain; charset=utf-8',
      content: Buffer.from(appendRenpyProgressiveEntries(file.content.toString('utf-8')), 'utf-8'),
    };
  }

  if (cleanPath === 'index.html') {
    const html = buildPatchedHtml(
      session,
      file.content.toString('utf-8'),
      `./__ptbr_runtime__.js`,
      false, // Keep original DOM intact so runtime can toggle PT-BR <-> Original cleanly in Test Arena!
      mode === 'explore' ? `./__ai_explorer__.js` : undefined
    );
    return {
      mimeType: 'text/html; charset=utf-8',
      content: Buffer.from(html, 'utf-8'),
    };
  }

  return {
    mimeType: file.mimeType,
    content: file.content,
  };
}
