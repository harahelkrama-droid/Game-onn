import crypto from 'node:crypto';
import * as cheerio from 'cheerio';
import { calculateAgeFromIsoDate } from './explorer.ts';
import {
  extractStringsFromGameZip,
  extractStringsFromRpy,
  extractStringsFromRpyc,
  isRenpyWebBuild,
  parseProgressiveDownloadPaths,
} from './renpy.ts';
import { safeFetch, sanitizeRelativePath } from './security.ts';
import { getSampleGameFiles } from './samples.ts';
import type { EntrySourceType, ExtractedEntry, GameGenre, GameSession, VirtualFile } from './types.ts';

const MAX_ASSETS = 300;
const MAX_TOTAL_BYTES = 160 * 1024 * 1024; // 160 MB session cap (supports Ren'Py Web WASM + game.zip)
const MAX_LARGE_BUNDLE_BYTES = 80 * 1024 * 1024; // 80 MB single archive/wasm cap

const TEXT_MIME_PREFIXES = [
  'text/',
  'application/javascript',
  'application/x-javascript',
  'application/json',
  'application/xml',
  'image/svg+xml',
];

function isTextMime(mime: string, filePath: string): boolean {
  const lowerMime = mime.toLowerCase();
  if (TEXT_MIME_PREFIXES.some((p) => lowerMime.startsWith(p))) return true;
  return /\.(html?|css|js|mjs|json|svg|txt|xml|csv|yaml|yml|rpy)$/i.test(filePath);
}

function guessMimeType(filePath: string, headerType?: string | null): string {
  if (headerType && headerType.trim()) {
    return headerType.split(';')[0].trim();
  }
  const ext = filePath.split('.').pop()?.toLowerCase() || '';
  const map: Record<string, string> = {
    html: 'text/html; charset=utf-8',
    htm: 'text/html; charset=utf-8',
    css: 'text/css; charset=utf-8',
    js: 'application/javascript; charset=utf-8',
    mjs: 'application/javascript; charset=utf-8',
    json: 'application/json; charset=utf-8',
    svg: 'image/svg+xml',
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    webp: 'image/webp',
    gif: 'image/gif',
    ico: 'image/x-icon',
    mp3: 'audio/mpeg',
    ogg: 'audio/ogg',
    opus: 'audio/opus',
    wav: 'audio/wav',
    webm: 'video/webm',
    woff: 'font/woff',
    woff2: 'font/woff2',
    ttf: 'font/ttf',
    otf: 'font/otf',
    wasm: 'application/wasm',
    zip: 'application/zip',
    data: 'application/octet-stream',
    rpy: 'text/plain; charset=utf-8',
    rpyc: 'application/octet-stream',
    txt: 'text/plain; charset=utf-8',
  };
  return map[ext] || 'application/octet-stream';
}

function resolveAssetRelPath(assetUrl: URL, baseEntryUrl: URL): string {
  if (assetUrl.origin === baseEntryUrl.origin) {
    const baseDir = baseEntryUrl.pathname.endsWith('/')
      ? baseEntryUrl.pathname
      : baseEntryUrl.pathname.slice(0, baseEntryUrl.pathname.lastIndexOf('/') + 1);
    let rel = assetUrl.pathname;
    if (rel.startsWith(baseDir)) {
      rel = rel.slice(baseDir.length);
    } else {
      rel = rel.replace(/^\/+/, '');
    }
    const clean = sanitizeRelativePath(rel || 'asset');
    return clean === 'index.html' ? 'assets/page.html' : clean;
  }
  const hostSlug = assetUrl.hostname.replace(/[^a-zA-Z0-9.-]/g, '_');
  const filePart = sanitizeRelativePath(assetUrl.pathname.replace(/^\/+/, '') || 'resource');
  return sanitizeRelativePath(`external/${hostSlug}/${filePart}`);
}

function detectEngine(html: string, files: Map<string, VirtualFile>): string {
  if (isRenpyWebBuild(html, files)) return "Ren'Py Web";

  const combined = [
    html.slice(0, 12000),
    ...Array.from(files.values())
      .filter((f) => f.path.endsWith('.js'))
      .slice(0, 4)
      .map((f) => f.content.toString('utf-8').slice(0, 4000)),
  ].join('\n');

  if (/Phaser\.(Game|AUTO|CANVAS)/i.test(combined)) return 'Phaser HTML5';
  if (/PIXI\.(Application|Sprite)/i.test(combined)) return 'PixiJS';
  if (/UnityLoader|createUnityInstance/i.test(combined)) return 'Unity WebGL';
  if (/Engine\s*\(\s*GODOT|godot/i.test(combined)) return 'Godot HTML5';
  if (/c2runtime|cr_createRuntime|Construct/i.test(combined)) return 'Construct';
  if (/RPG_MAKER|SceneManager|DataManager/i.test(combined)) return 'RPG Maker Web';
  if (/tw-story|SugarCube|Harlowe/i.test(combined)) return 'Twine';
  if (/<canvas/i.test(html) || /getContext\s*\(\s*['"]2d['"]\s*\)/i.test(combined)) {
    return 'HTML5 Canvas 2D';
  }
  return 'HTML5 DOM / Web';
}

function looksHumanReadable(str: string): boolean {
  const trimmed = str.trim();
  if (trimmed.length < 2 || trimmed.length > 420) return false;
  // Must contain at least two letters
  if (!/[a-zA-ZÀ-ÿ]{2,}/.test(trimmed)) return false;
  // Skip URLs, data URIs, mime types, file paths
  if (/^(https?:\/\/|\/\/|data:|blob:|mailto:|javascript:)/i.test(trimmed)) return false;
  if (/^[a-z0-9_-]+\/[a-z0-9_./-]+$/i.test(trimmed)) return false;
  if (/\.(png|jpe?g|webp|gif|svg|mp3|ogg|wav|woff2?|ttf|css|js|json|html?|wasm)$/i.test(trimmed)) return false;
  // Skip hex colors, rgb, CSS rules
  if (/^#[0-9a-f]{3,8}$/i.test(trimmed)) return false;
  if (/^(rgb|rgba|hsl|hsla|calc|var|linear-gradient)\(/i.test(trimmed)) return false;
  if (/^\d+(\.\d+)?(px|em|rem|vh|vw|%|ms|s)$/i.test(trimmed)) return false;
  // Skip CSS selectors / query strings
  if (/^[.#][a-zA-Z0-9_-]+/.test(trimmed) && !trimmed.includes(' ')) return false;
  if (/^\[[a-zA-Z0-9_-]+/.test(trimmed)) return false;
  // Skip snake_case / camelCase / SCREAMING_CASE identifiers with no spaces
  if (!/\s/.test(trimmed)) {
    if (/^[a-z]+([A-Z][a-z0-9]+)+$/.test(trimmed)) return false; // camelCase
    if (/^[a-z0-9]+(_[a-z0-9]+)+$/.test(trimmed)) return false; // snake_case
    if (/^[a-z0-9]+(-[a-z0-9]+)+$/.test(trimmed)) return false; // kebab-case
    if (/^[A-Z0-9_]{3,}$/.test(trimmed) && trimmed.includes('_')) return false;
    // Skip common browser/JS API tokens
    const codeTokens = new Set([
      '2d', 'webgl', 'webgl2', 'hidden', 'click', 'keydown', 'keyup', 'mousedown', 'mouseup',
      'mousemove', 'touchstart', 'touchend', 'resize', 'load', 'DOMContentLoaded', 'submit',
      'button', 'canvas', 'div', 'span', 'script', 'style', 'center', 'left', 'right',
      'bold', 'normal', 'italic', 'sans-serif', 'serif', 'monospace', 'utf-8', 'UTF-8',
      'GET', 'POST', 'PUT', 'DELETE', 'application/json', 'text/html', 'auto', 'none', 'block',
      'flex', 'grid', 'absolute', 'relative', 'fixed', 'pointer', 'default', 'true', 'false',
      'null', 'undefined', 'px', 'rgba', 'function', 'object', 'string', 'number', 'boolean',
    ]);
    if (codeTokens.has(trimmed) || codeTokens.has(trimmed.toLowerCase())) return false;
    // Single word must start with uppercase or be a clear UI word >= 3 chars
    if (trimmed.length < 3 || !/^[A-ZÀ-Ýa-zà-ÿ]+[!?:.]?$/.test(trimmed)) return false;
  }
  // Skip things that look like font declarations ("bold 14px system-ui, sans-serif")
  if (/\b\d+px\b.*\b(sans-serif|serif|monospace|arial|system-ui)\b/i.test(trimmed)) return false;
  // Skip code-like strings with lots of symbols
  if (/[{};=<>\\]/.test(trimmed) && !/\{[a-zA-Z0-9_]+\}/.test(trimmed)) return false;
  return true;
}

function extractStringsFromHtml(html: string, filePath: string, addEntry: (type: EntrySourceType, file: string, ctx: string, text: string) => void) {
  const $ = cheerio.load(html);
  const titleText = $('title').first().text().trim();
  if (looksHumanReadable(titleText)) {
    addEntry('html', filePath, 'Título da página (<title>)', titleText);
  }

  const walk = (el: cheerio.Cheerio<any>) => {
    el.contents().each((_, node) => {
      if (node.type === 'text') {
        const parentTag = (node.parent as any)?.tagName?.toLowerCase();
        if (parentTag && ['script', 'style', 'noscript', 'svg', 'code', 'pre'].includes(parentTag)) {
          return;
        }
        const cleaned = (node.data || '').replace(/\s+/g, ' ').trim();
        if (looksHumanReadable(cleaned)) {
          addEntry('html', filePath, parentTag ? `Texto <${parentTag}>` : 'Texto HTML', cleaned);
        }
      } else if (node.type === 'tag') {
        const tagName = (node as any).tagName?.toLowerCase() || '';
        if (['script', 'style', 'noscript', 'svg'].includes(tagName)) return;

        const attribs = (node as any).attribs || {};
        for (const attr of ['placeholder', 'title', 'alt', 'aria-label']) {
          if (attribs[attr] && looksHumanReadable(attribs[attr])) {
            addEntry('html', filePath, `Atributo ${attr} (<${tagName}>)`, attribs[attr].trim());
          }
        }
        if (tagName === 'input' && ['button', 'submit', 'reset'].includes((attribs.type || '').toLowerCase())) {
          if (attribs.value && looksHumanReadable(attribs.value)) {
            addEntry('html', filePath, 'Botão <input>', attribs.value.trim());
          }
        }
        walk($(node));
      }
    });
  };

  if ($('body').length) {
    walk($('body'));
  }
}

function extractStringsFromJson(jsonStr: string, filePath: string, addEntry: (type: EntrySourceType, file: string, ctx: string, text: string) => void) {
  try {
    const parsed = JSON.parse(jsonStr);
    const visit = (val: unknown, keyPath: string) => {
      if (typeof val === 'string') {
        const cleaned = val.trim();
        if (looksHumanReadable(cleaned)) {
          addEntry('json', filePath, `JSON (${keyPath || 'raiz'})`, cleaned);
        }
      } else if (Array.isArray(val)) {
        val.forEach((item, idx) => visit(item, `${keyPath}[${idx}]`));
      } else if (val && typeof val === 'object') {
        for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
          // Skip technical keys
          if (/^(id|next|type|kind|key|icon|sprite|src|url|href|color|bg|font|sound|audio)$/i.test(k)) {
            continue;
          }
          visit(v, keyPath ? `${keyPath}.${k}` : k);
        }
      }
    };
    visit(parsed, '');
  } catch {
    // Ignore malformed JSON
  }
}

function isVendorLibraryPath(filePath: string): boolean {
  return /(?:^|\/)(?:pixi|phaser|howler|tweenjs|stats|jquery|three|createjs|lodash|babylon|box2d|matter|p2|renpy)(?:[._-]|min|$)/i.test(
    filePath
  );
}

function extractStringsFromJs(jsCode: string, filePath: string, addEntry: (type: EntrySourceType, file: string, ctx: string, text: string) => void) {
  if (isVendorLibraryPath(filePath)) return;

  // Targeted extraction of high-signal game strings in JS
  const patterns: Array<{ regex: RegExp; context: string }> = [
    { regex: /\b(?:fillText|strokeText)\s*\(\s*(['"`])((?:\\.|(?!\1).){2,220})\1/g, context: 'Canvas fillText/strokeText' },
    { regex: /\bnew\s+PIXI\.(?:Text|BitmapText)\s*\(\s*(['"`])((?:\\.|(?!\1).){2,240})\1/g, context: 'PixiJS Text' },
    { regex: /\b(?:setText|drawText|showMessage|notify|alert|confirm)\s*\(\s*(['"`])((?:\\.|(?!\1).){2,240})\1/g, context: 'Chamada de texto JS' },
    { regex: /\.(?:textContent|innerText|text|chyron)\s*=\s*(['"`])((?:\\.|(?!\1).){2,280})\1/g, context: 'Texto dinâmico / HUD JS' },
    { regex: /\b(?:title|text|label|message|description|dialog|dialogue|subtitle|caption|prompt|hint|banner|statusBanner|SHARE_TEXT)\s*[:=]\s*(['"`])((?:\\.|(?!\1).){2,280})\1/g, context: 'Propriedade de UI/diálogo JS' },
    // Dynamic concatenation patterns like 'Score: ' + score or 'Wave ' + wave
    { regex: /(['"`])([A-Za-zÀ-ÿ][A-Za-zÀ-ÿ0-9\s:–—-]{1,40})\1\s*\+\s*[a-zA-Z_$]/g, context: 'Prefixo dinâmico Canvas/DOM' },
  ];

  for (const { regex, context } of patterns) {
    let match: RegExpExecArray | null;
    while ((match = regex.exec(jsCode)) !== null) {
      const raw = match[2]
        .replace(/\\n/g, '\n')
        .replace(/\\'/g, "'")
        .replace(/\\"/g, '"')
        .trim();
      if (looksHumanReadable(raw)) {
        addEntry('js', filePath, context, raw);
      }
    }
  }
}

function detectNativePtBr(html: string, files: Map<string, VirtualFile>): boolean {
  if (/<html[^>]+lang=["']pt[-_]?br["']/i.test(html)) return true;
  for (const file of files.values()) {
    if (/pt[-_]?br/i.test(file.path)) return true;
    if (file.path.endsWith('.json')) {
      const text = file.content.toString('utf-8');
      if (/["']pt[-_]?BR["']\s*:|["']pt[-_]?br["']/.test(text)) return true;
    }
  }
  return false;
}

function findExecutableCandidateUrl(
  $: cheerio.CheerioAPI,
  baseUrl: URL,
  htmlText: string
): string | null {
  const candidates: Array<{ score: number; url: string }> = [];
  const pushCandidate = (raw: string | undefined, score: number) => {
    if (!raw) return;
    const clean = raw.trim();
    if (!clean || /^(data:|blob:|javascript:|mailto:|#)/i.test(clean)) return;
    try {
      const abs = new URL(clean, baseUrl);
      if (abs.protocol === 'http:' || abs.protocol === 'https:') {
        // Ignore obvious ad/analytics/social embeds
        if (/(doubleclick|googlesyndication|googletagmanager|facebook\.com|twitter\.com|youtube\.com\/embed|vimeo\.com)/i.test(abs.hostname)) {
          return;
        }
        candidates.push({ score, url: abs.toString() });
      }
    } catch {
      // ignore invalid URL
    }
  };

  // 1. Iframes / embeds (including data-iframe encoded embeds used by game portals)
  $('[data-iframe]').each((_, el) => {
    const rawHtml = $(el).attr('data-iframe');
    if (!rawHtml) return;
    const srcMatch = rawHtml.match(/src\s*=\s*["']([^"']+)["']/i);
    if (srcMatch && srcMatch[1]) {
      pushCandidate(srcMatch[1], 90);
    }
  });

  $('iframe, embed, object').each((_, el) => {
    const src = $(el).attr('src') || $(el).attr('data-src') || $(el).attr('data');
    if (!src) return;
    let score = 50;
    const attrs = `${src} ${$(el).attr('id') || ''} ${$(el).attr('class') || ''}`.toLowerCase();
    if (/game|play|embed|html5|index\.html|itch\.zone|unity|godot/i.test(attrs)) score += 35;
    if ($(el).attr('allowfullscreen') !== undefined) score += 10;
    pushCandidate(src, score);
  });

  // 2. Inline JSON / JS config URLs (embed_url, gameUrl, playUrl, iframeUrl, launchUrl)
  const configRegex = /["'](?:embed_url|game_url|gameUrl|playUrl|iframeUrl|launchUrl|frameUrl)["']\s*:\s*["'](https?:\/\/[^"']+|\/[^"']+)["']/gi;
  let m: RegExpExecArray | null;
  while ((m = configRegex.exec(htmlText)) !== null) {
    pushCandidate(m[1], 75);
  }

  // 3. Prominent Play / Jogar / Launch links
  $('a[href]').each((_, el) => {
    const href = $(el).attr('href');
    const txt = $(el).text().trim().toLowerCase();
    if (!href) return;
    if (/(play|jogar|launch|iniciar|start game|fullscreen|html5)/i.test(txt) || /index\.html?$/i.test(href)) {
      pushCandidate(href, 40);
    }
  });

  if (candidates.length === 0) return null;
  candidates.sort((a, b) => b.score - a.score);
  return candidates[0].url;
}

function detectGameGenre(title: string, engine: string, entries: ExtractedEntry[]): GameGenre {
  const sample = [
    title,
    engine,
    ...entries.slice(0, 35).map((e) => e.original),
  ]
    .join(' ')
    .toLowerCase();

  if (/(rpg|quest|chronicle|sword|dragon|dungeon|magic|hero|scroll|dialog|inventory|backpack|tavern|eldoria|ren'py|visual novel)/.test(sample)) {
    return 'RPG / Aventura';
  }
  if (/(puzzle|chess|match|sudoku|tile|logic|strategy|card|deck|board|maze|word|tetris)/.test(sample)) {
    return 'Puzzle / Estratégia';
  }
  if (/(simulat|tycoon|farm|city|build|manage|craft|cook|idle|clicker)/.test(sample)) {
    return 'Simulação / Outros';
  }
  if (engine === "Ren'Py Web") {
    return 'RPG / Aventura';
  }
  return 'Arcade / Ação';
}

export async function extractGameFromUrl(
  rawUrl: string,
  rawBirthDate?: string
): Promise<GameSession> {
  const sessionId = crypto.randomUUID();
  const trimmed = rawUrl.trim();
  const cleanBirthDate =
    typeof rawBirthDate === 'string' && calculateAgeFromIsoDate(rawBirthDate) !== null
      ? rawBirthDate.trim()
      : undefined;
  const userAge = cleanBirthDate ? calculateAgeFromIsoDate(cleanBirthDate) ?? undefined : undefined;
  const isAdult = typeof userAge === 'number' && userAge >= 18;

  let title = 'Jogo de Navegador';
  let files = new Map<string, VirtualFile>();
  const sourceUrl = trimmed;
  let executableUrl = trimmed;

  if (trimmed.startsWith('sample://')) {
    const sample = getSampleGameFiles(trimmed);
    if (!sample) {
      throw new Error('Jogo de exemplo não encontrado.');
    }
    title = sample.title;
    files = sample.files;
  } else {
    // External URL extraction with SSRF validation
    const entryFetch = await safeFetch(trimmed, MAX_TOTAL_BYTES);
    let entryUrl = new URL(entryFetch.finalUrl);
    let htmlText = entryFetch.buffer.toString('utf-8');
    executableUrl = entryUrl.toString();

    // Check if the supplied site page embeds/links to the actual browser executable game URL
    let $ = cheerio.load(htmlText);
    const outerTitle = $('title').first().text().trim();

    // If user confirmed 18+ and portal hit a static HTML age-gate link, try following confirm/proceed link
    if (isAdult && $('canvas').length === 0 && /(over 18|18\+|mature|adult|age verification)/i.test($('body').text())) {
      const confirmHref = $('a[href]')
        .toArray()
        .map((el) => ({ href: $(el).attr('href') || '', txt: $(el).text().trim() }))
        .find((item) => /(18\+|confirm|proceed|enter|yes|continue|sou maior)/i.test(item.txt))?.href;
      if (confirmHref) {
        try {
          const nextAbs = new URL(confirmHref, entryUrl).toString();
          const gateFetch = await safeFetch(nextAbs, MAX_TOTAL_BYTES);
          const gateHtml = gateFetch.buffer.toString('utf-8');
          if (/<html|<body|<iframe|<canvas/i.test(gateHtml)) {
            entryUrl = new URL(gateFetch.finalUrl);
            executableUrl = entryUrl.toString();
            htmlText = gateHtml;
            $ = cheerio.load(htmlText);
          }
        } catch {
          // Keep original page if age-gate link requires interactive JS click (handled by AI explorer)
        }
      }
    }

    const hasCanvas = $('canvas').length > 0;
    const inlineScriptsLen = $('script:not([src])').text().length;
    const externalScripts = $('script[src]').length;

    if (!hasCanvas && externalScripts <= 4 && inlineScriptsLen < 2500) {
      const candidateUrl = findExecutableCandidateUrl($, entryUrl, htmlText);
      if (candidateUrl && candidateUrl !== entryUrl.toString()) {
        try {
          const innerFetch = await safeFetch(candidateUrl, MAX_TOTAL_BYTES);
          const innerHtml = innerFetch.buffer.toString('utf-8');
          if (/<html|<body|<canvas|<script/i.test(innerHtml)) {
            entryUrl = new URL(innerFetch.finalUrl);
            executableUrl = entryUrl.toString();
            htmlText = innerHtml;
            $ = cheerio.load(htmlText);
          }
        } catch {
          // Keep original page if candidate URL cannot be unwrapped
        }
      }
    }

    const innerTitle = $('title').first().text().trim();
    if (innerTitle) {
      title = innerTitle;
    } else if (outerTitle) {
      title = outerTitle.replace(/\s+by\s+[^|-]+$/i, '').trim() || outerTitle;
    }

    // Discover asset URLs referenced in HTML
    const candidateUrls = new Set<string>();
    const addCandidate = (ref?: string) => {
      if (!ref) return;
      const cleanRef = ref.trim();
      if (!cleanRef || /^(data:|blob:|javascript:|mailto:|#)/i.test(cleanRef)) return;
      try {
        const abs = new URL(cleanRef, entryUrl);
        if (abs.protocol === 'http:' || abs.protocol === 'https:') {
          candidateUrls.add(abs.toString());
        }
      } catch {
        // Ignore malformed relative ref
      }
    };

    $('script[src]').each((_, el) => addCandidate($(el).attr('src')));
    $('link[rel="stylesheet"][href], link[rel="icon"][href], link[rel="manifest"][href], link[rel="preload"][href]').each((_, el) =>
      addCandidate($(el).attr('href'))
    );
    $('img[src], audio[src], video[src], source[src]').each((_, el) => addCandidate($(el).attr('src')));

    // Auto-queue Ren'Py Web runtime & game archive files when HTML indicates a Ren'Py build
    if (/renpy-pre\.js|renpy\.js|web-presplash|progressive_download\.txt/i.test(htmlText)) {
      for (const renpyAsset of [
        'renpy-pre.js',
        'renpy.js',
        'renpy.wasm',
        'renpy.data',
        'game.zip',
        'progressive_download.txt',
        'web-presplash.jpg',
        'web-presplash.png',
        'web-presplash.webp',
      ]) {
        addCandidate(renpyAsset);
      }
    }

    // Also rewrite HTML references to normalized relative paths as we fetch
    let totalBytes = Buffer.byteLength(htmlText, 'utf-8');
    const urlToLocalPath = new Map<string, string>();
    const fetchedUrls = new Set<string>();

    const fetchAndStoreAsset = async (assetAbsUrl: string) => {
      if (fetchedUrls.has(assetAbsUrl) || fetchedUrls.size >= MAX_ASSETS) return;
      fetchedUrls.add(assetAbsUrl);
      try {
        const parsed = new URL(assetAbsUrl);
        const isLargeBundle = /\.(wasm|data|zip)(\?|$)/i.test(parsed.pathname);
        const { response, buffer, finalUrl } = await safeFetch(
          assetAbsUrl,
          isLargeBundle ? MAX_LARGE_BUNDLE_BYTES : undefined
        );
        if (totalBytes + buffer.byteLength > MAX_TOTAL_BYTES) return;
        totalBytes += buffer.byteLength;

        const finalParsed = new URL(finalUrl);
        const relPath = resolveAssetRelPath(finalParsed, entryUrl);
        const mimeType = guessMimeType(relPath, response.headers.get('content-type'));
        const isText = isTextMime(mimeType, relPath);

        files.set(relPath, {
          path: relPath,
          mimeType,
          content: buffer,
          isText,
          originalUrl: assetAbsUrl,
        });
        urlToLocalPath.set(assetAbsUrl, relPath);
        urlToLocalPath.set(parsed.toString(), relPath);

        // Parse Ren'Py progressive_download.txt manifest to queue loose game/ script & asset files
        if (relPath === 'progressive_download.txt') {
          const progPaths = parseProgressiveDownloadPaths(buffer.toString('utf-8'));
          for (const p of progPaths.slice(0, 180)) {
            addCandidate(p);
          }
        }

        // If CSS, JSON, or JS, discover secondary referenced files (JSON locales, images, fonts, wasm, zip)
        if (
          isText &&
          (relPath.endsWith('.js') ||
            relPath.endsWith('.mjs') ||
            relPath.endsWith('.css') ||
            relPath.endsWith('.json'))
        ) {
          const textContent = buffer.toString('utf-8');
          const subRegex =
            /(['"(])((?:\.{0,2}\/)?[a-zA-Z0-9_./-]+\.(?:json|png|jpe?g|webp|gif|svg|mp3|ogg|opus|wav|webm|woff2?|ttf|otf|css|js|wasm|data|zip|rpy|rpyc|txt))\1/gi;
          const resolveBase =
            relPath.endsWith('.css') || relPath.endsWith('.json') ? finalParsed : entryUrl;
          let m: RegExpExecArray | null;
          while ((m = subRegex.exec(textContent)) !== null) {
            try {
              const subUrl = new URL(m[2], resolveBase).toString();
              if (new URL(subUrl).origin === entryUrl.origin) {
                candidateUrls.add(subUrl);
              }
            } catch {
              // ignore
            }
          }
        }
      } catch {
        // Non-fatal: skip broken or blocked secondary assets so extraction still succeeds
      }
    };

    // Process queue prioritizing code/data/script files before heavy binary media
    const isCodeOrData = (u: string) =>
      /\.(?:js|mjs|css|json|html?|txt|rpy|rpyc|zip|wasm|data)(\?|$)/i.test(u);
    const processedQueue = new Set<string>();
    while (processedQueue.size < candidateUrls.size && fetchedUrls.size < MAX_ASSETS) {
      const pending = Array.from(candidateUrls)
        .filter((u) => !processedQueue.has(u))
        .sort((a, b) => Number(isCodeOrData(b)) - Number(isCodeOrData(a)));
      if (pending.length === 0) break;
      const batch = pending.slice(0, 8);
      batch.forEach((u) => processedQueue.add(u));
      await Promise.all(batch.map((u) => fetchAndStoreAsset(u)));
    }

    // Rewrite attribute URLs in index.html to point to local virtual paths
    const rewriteAttr = (selector: string, attr: string) => {
      $(selector).each((_, el) => {
        const val = $(el).attr(attr);
        if (!val) return;
        try {
          const abs = new URL(val, entryUrl).toString();
          const local = urlToLocalPath.get(abs);
          if (local) {
            $(el).attr(attr, local);
          }
        } catch {
          // ignore
        }
      });
    };

    rewriteAttr('script[src]', 'src');
    rewriteAttr('link[href]', 'href');
    rewriteAttr('img[src]', 'src');
    rewriteAttr('audio[src]', 'src');
    rewriteAttr('video[src]', 'src');
    rewriteAttr('source[src]', 'src');

    // Remove restrictive CSP meta tags if present so the local pt-BR runtime works smoothly
    $('meta[http-equiv="Content-Security-Policy"]').remove();

    const cleanHtml = $.html();
    files.set('index.html', {
      path: 'index.html',
      mimeType: 'text/html; charset=utf-8',
      content: Buffer.from(cleanHtml, 'utf-8'),
      isText: true,
      originalUrl: entryUrl.toString(),
    });
  }

  // Extract all translatable entries across HTML, JSON, and JS
  const entries: ExtractedEntry[] = [];
  const seenKey = new Set<string>();
  let idxCounter = 1;

  const addEntry = (sourceType: EntrySourceType, filePath: string, context: string, original: string) => {
    const normalized = original.trim();
    if (!normalized) return;
    const dedupe = `${sourceType}::${normalized}`;
    if (seenKey.has(dedupe)) return;
    seenKey.add(dedupe);
    entries.push({
      id: `str_${idxCounter++}`,
      sourceType,
      filePath,
      context,
      original: normalized,
      translated: normalized,
      status: 'pending',
    });
  };

  let renpyNativePtBr = false;

  for (const file of files.values()) {
    if (file.path === 'game.zip') {
      const res = await extractStringsFromGameZip(file.content, addEntry);
      if (res.hasNativePtBr) renpyNativePtBr = true;
      continue;
    }
    if (file.path.endsWith('.rpyc')) {
      extractStringsFromRpyc(file.content, file.path, addEntry);
      continue;
    }
    if (!file.isText) continue;
    const text = file.content.toString('utf-8');
    if (file.path.endsWith('.rpy')) {
      extractStringsFromRpy(text, file.path, addEntry);
    } else if (file.path.endsWith('.html') || file.path.endsWith('.htm')) {
      extractStringsFromHtml(text, file.path, addEntry);
    } else if (file.path.endsWith('.json')) {
      extractStringsFromJson(text, file.path, addEntry);
    } else if (file.path.endsWith('.js') || file.path.endsWith('.mjs')) {
      extractStringsFromJs(text, file.path, addEntry);
    }
  }

  let totalBytes = 0;
  for (const file of files.values()) {
    totalBytes += file.content.byteLength;
  }

  const indexHtmlContent = files.get('index.html')?.content.toString('utf-8') || '';
  const hasNativePtBr = renpyNativePtBr || detectNativePtBr(indexHtmlContent, files);
  const engineDetected = detectEngine(indexHtmlContent, files);
  const genre = detectGameGenre(title, engineDetected, entries);

  const session: GameSession = {
    id: sessionId,
    sourceUrl,
    executableUrl,
    title,
    genre,
    engineDetected,
    createdAt: Date.now(),
    status: 'extracted',
    hasNativePtBr,
    ptBrInjected: true,
    userBirthDate: cleanBirthDate,
    userAge,
    files,
    entries,
    stats: {
      totalFiles: files.size,
      totalBytes,
      htmlStrings: entries.filter((e) => e.sourceType === 'html').length,
      jsonStrings: entries.filter((e) => e.sourceType === 'json').length,
      jsStrings: entries.filter((e) => e.sourceType === 'js').length,
      renpyStrings: entries.filter((e) => e.sourceType === 'renpy').length,
      runtimeStrings: 0,
      translatedCount: 0,
    },
  };

  return session;
}
