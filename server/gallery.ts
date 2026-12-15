import fs from 'node:fs/promises';
import path from 'node:path';
import JSZip from 'jszip';
import { appendRenpyProgressiveEntries } from './renpy.ts';
import { buildPatchedHtml, generatePtBrRuntimeScript, getPatchedRenpyArtifacts } from './runtimeBuilder.ts';
import { sanitizeRelativePath } from './security.ts';
import type { ApprovedGameManifest, GameGenre, GameSession } from './types.ts';

export const GALLERY_ROOT = path.resolve(process.cwd(), 'approved-games');
const MANIFEST_FILE = 'ludobr-manifest.json';

const VALID_GENRES: GameGenre[] = [
  'Arcade / Ação',
  'RPG / Aventura',
  'Puzzle / Estratégia',
  'Simulação / Outros',
];

export function normalizeGenre(input?: string): GameGenre {
  if (input && VALID_GENRES.includes(input as GameGenre)) {
    return input as GameGenre;
  }
  return 'Arcade / Ação';
}

function assertSafeSlug(rawSlug: string): string {
  const cleaned = rawSlug.toLowerCase().replace(/[^a-z0-9-]/g, '');
  if (!cleaned || cleaned.length > 64) {
    throw new Error('Identificador de pasta inválido.');
  }
  return cleaned;
}

function resolveInsideDir(baseDir: string, relPath: string): string {
  const resolved = path.resolve(baseDir, relPath);
  if (resolved !== baseDir && !resolved.startsWith(baseDir + path.sep)) {
    throw new Error('Caminho de arquivo fora do diretório permitido.');
  }
  return resolved;
}

function translateJsonTree(val: unknown, exactMap: Map<string, string>): unknown {
  if (typeof val === 'string') {
    const trimmed = val.trim();
    return exactMap.get(trimmed) ?? val;
  }
  if (Array.isArray(val)) {
    return val.map((item) => translateJsonTree(item, exactMap));
  }
  if (val && typeof val === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      if (k === 'supportedLanguages' && Array.isArray(v)) {
        const list = [...v];
        if (!list.includes('pt-BR')) list.unshift('pt-BR');
        out[k] = list;
      } else {
        out[k] = translateJsonTree(v, exactMap);
      }
    }
    return out;
  }
  return val;
}

async function generateUniqueSlug(title: string): Promise<string> {
  await fs.mkdir(GALLERY_ROOT, { recursive: true });
  const baseSlug =
    title
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 40) || 'jogo';

  let candidate = baseSlug;
  let counter = 2;
  while (true) {
    const targetDir = resolveInsideDir(GALLERY_ROOT, candidate);
    try {
      await fs.access(targetDir);
      candidate = `${baseSlug}-${counter++}`;
    } catch {
      return candidate;
    }
  }
}

export async function approveAndSaveSession(
  session: GameSession,
  genreInput?: string,
  titleInput?: string
): Promise<ApprovedGameManifest> {
  const title = (titleInput?.trim() || session.title).slice(0, 100);
  const genre = normalizeGenre(genreInput || session.genre);
  const slug = session.approvedSlug
    ? assertSafeSlug(session.approvedSlug)
    : await generateUniqueSlug(title);

  const gameDir = resolveInsideDir(GALLERY_ROOT, slug);
  await fs.mkdir(gameDir, { recursive: true });

  const exactMap = new Map<string, string>();
  for (const entry of session.entries) {
    if (entry.status === 'skipped') continue;
    const o = entry.original.trim();
    const t = entry.translated.trim();
    if (o && t) exactMap.set(o, t);
  }

  // Write __ptbr_runtime__.js
  const runtimePath = resolveInsideDir(gameDir, '__ptbr_runtime__.js');
  await fs.writeFile(runtimePath, generatePtBrRuntimeScript(session), 'utf-8');

  // Write ludobr-pt-br.json
  const dictObj: Record<string, string> = {};
  for (const [k, v] of exactMap.entries()) {
    dictObj[k] = v;
  }
  await fs.writeFile(
    resolveInsideDir(gameDir, 'ludobr-pt-br.json'),
    JSON.stringify(dictObj, null, 2),
    'utf-8'
  );

  // Write all extracted & patched game files into the game's dedicated folder
  const renpyArtifacts = await getPatchedRenpyArtifacts(session);
  let totalBytes = 0;
  let totalFiles = 0;

  for (const [rawRelPath, file] of session.files.entries()) {
    const safeRel = sanitizeRelativePath(rawRelPath);
    const destPath = resolveInsideDir(gameDir, safeRel);
    await fs.mkdir(path.dirname(destPath), { recursive: true });

    let contentBuf: Buffer = file.content;
    if (safeRel === 'index.html') {
      const patched = buildPatchedHtml(
        session,
        file.content.toString('utf-8'),
        './__ptbr_runtime__.js',
        true
      );
      contentBuf = Buffer.from(patched, 'utf-8');
    } else if (safeRel === 'game.zip' && renpyArtifacts.patchedGameZip) {
      contentBuf = renpyArtifacts.patchedGameZip;
    } else if (safeRel === 'progressive_download.txt' && renpyArtifacts.isRenpy) {
      contentBuf = Buffer.from(
        appendRenpyProgressiveEntries(file.content.toString('utf-8')),
        'utf-8'
      );
    } else if (file.isText && safeRel.endsWith('.json')) {
      try {
        const parsed = JSON.parse(file.content.toString('utf-8'));
        const translatedObj = translateJsonTree(parsed, exactMap);
        contentBuf = Buffer.from(JSON.stringify(translatedObj, null, 2), 'utf-8');
      } catch {
        contentBuf = file.content;
      }
    }

    await fs.writeFile(destPath, contentBuf);
    totalBytes += contentBuf.byteLength;
    totalFiles++;
  }

  if (renpyArtifacts.isRenpy) {
    const renpyGameDir = resolveInsideDir(gameDir, 'game');
    await fs.mkdir(renpyGameDir, { recursive: true });
    const dictBuf = Buffer.from(renpyArtifacts.dictJson, 'utf-8');
    const rpyBuf = Buffer.from(renpyArtifacts.rpyScript, 'utf-8');
    await fs.writeFile(resolveInsideDir(renpyGameDir, 'ludobr_ptbr_dict.json'), dictBuf);
    await fs.writeFile(resolveInsideDir(renpyGameDir, 'zz_ludobr_ptbr.rpy'), rpyBuf);
    totalBytes += dictBuf.byteLength + rpyBuf.byteLength;
    totalFiles += 2;
  }

  const manifest: ApprovedGameManifest = {
    id: session.id,
    slug,
    folderName: `approved-games/${slug}`,
    title,
    genre,
    engineDetected: session.engineDetected,
    sourceUrl: session.sourceUrl,
    executableUrl: session.executableUrl,
    approvedAt: Date.now(),
    totalFiles: totalFiles + 2,
    totalBytes,
    translatedCount: session.stats.translatedCount,
  };

  await fs.writeFile(
    resolveInsideDir(gameDir, MANIFEST_FILE),
    JSON.stringify(manifest, null, 2),
    'utf-8'
  );

  session.approvedSlug = slug;
  session.genre = genre;
  session.title = title;

  return manifest;
}

export async function listApprovedGames(): Promise<ApprovedGameManifest[]> {
  try {
    await fs.mkdir(GALLERY_ROOT, { recursive: true });
    const entries = await fs.readdir(GALLERY_ROOT, { withFileTypes: true });
    const games: ApprovedGameManifest[] = [];

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      try {
        const slug = assertSafeSlug(entry.name);
        const manifestPath = resolveInsideDir(
          resolveInsideDir(GALLERY_ROOT, slug),
          MANIFEST_FILE
        );
        const raw = await fs.readFile(manifestPath, 'utf-8');
        const parsed = JSON.parse(raw) as ApprovedGameManifest;
        if (parsed && parsed.slug && parsed.title) {
          games.push(parsed);
        }
      } catch {
        // Skip invalid folders
      }
    }

    return games.sort((a, b) => b.approvedAt - a.approvedAt);
  } catch {
    return [];
  }
}

function guessMime(relPath: string): string {
  const ext = relPath.split('.').pop()?.toLowerCase() || '';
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

export async function getApprovedGameFile(
  rawSlug: string,
  rawRelPath: string
): Promise<{ mimeType: string; content: Buffer } | null> {
  if (rawRelPath.includes('..') || rawRelPath.includes('\0')) return null;
  const slug = assertSafeSlug(rawSlug);
  const gameDir = resolveInsideDir(GALLERY_ROOT, slug);
  const safeRel = sanitizeRelativePath(rawRelPath || 'index.html');
  if (safeRel === MANIFEST_FILE) return null;

  const targetFile = resolveInsideDir(gameDir, safeRel);
  try {
    const content = await fs.readFile(targetFile);
    return { mimeType: guessMime(safeRel), content };
  } catch {
    return null;
  }
}

export async function buildApprovedGameZip(rawSlug: string): Promise<{ zip: Buffer; title: string }> {
  const slug = assertSafeSlug(rawSlug);
  const gameDir = resolveInsideDir(GALLERY_ROOT, slug);
  const manifestRaw = await fs.readFile(resolveInsideDir(gameDir, MANIFEST_FILE), 'utf-8');
  const manifest = JSON.parse(manifestRaw) as ApprovedGameManifest;

  const zip = new JSZip();

  const walkAdd = async (dir: string, prefix: string) => {
    const items = await fs.readdir(dir, { withFileTypes: true });
    for (const item of items) {
      if (item.name === MANIFEST_FILE) continue;
      const fullPath = resolveInsideDir(dir, item.name);
      const zipRel = prefix ? `${prefix}/${item.name}` : item.name;
      if (item.isDirectory()) {
        await walkAdd(fullPath, zipRel);
      } else if (item.isFile()) {
        const buf = await fs.readFile(fullPath);
        zip.file(zipRel, buf);
      }
    }
  };

  await walkAdd(gameDir, '');
  const zipBuf = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  return { zip: zipBuf, title: manifest.title };
}

export async function deleteApprovedGame(rawSlug: string): Promise<void> {
  const slug = assertSafeSlug(rawSlug);
  const gameDir = resolveInsideDir(GALLERY_ROOT, slug);
  await fs.rm(gameDir, { recursive: true, force: true });
}
