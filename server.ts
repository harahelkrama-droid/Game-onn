import 'dotenv/config';
import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer as createViteServer } from 'vite';
import { decideNextAiPlayAction } from './server/explorer.ts';
import { extractGameFromUrl } from './server/extractor.ts';
import {
  approveAndSaveSession,
  buildApprovedGameZip,
  deleteApprovedGame,
  getApprovedGameFile,
  listApprovedGames,
} from './server/gallery.ts';
import { buildGameZipBuffer, getServedFileForPlay } from './server/runtimeBuilder.ts';
import { SAMPLE_GAMES } from './server/samples.ts';
import { safeFetch, sanitizeRelativePath } from './server/security.ts';
import { translateSessionEntries } from './server/translator.ts';
import type { GameSession } from './server/types.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const MAX_SESSIONS = 20;
const sessions = new Map<string, GameSession>();

function storeSession(session: GameSession) {
  if (sessions.size >= MAX_SESSIONS) {
    const oldestKey = sessions.keys().next().value;
    if (oldestKey) sessions.delete(oldestKey);
  }
  sessions.set(session.id, session);
}

function serializeSession(session: GameSession) {
  return {
    id: session.id,
    sourceUrl: session.sourceUrl,
    executableUrl: session.executableUrl,
    title: session.title,
    genre: session.genre,
    engineDetected: session.engineDetected,
    createdAt: session.createdAt,
    status: session.status,
    hasNativePtBr: session.hasNativePtBr,
    ptBrInjected: session.ptBrInjected,
    approvedSlug: session.approvedSlug,
    userBirthDate: session.userBirthDate,
    userAge: session.userAge,
    stats: session.stats,
    errorMessage: session.errorMessage,
    files: Array.from(session.files.values()).map((f) => ({
      path: f.path,
      mimeType: f.mimeType,
      bytes: f.content.byteLength,
      isText: f.isText,
    })),
    entries: session.entries,
  };
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '1mb' }));

  // List curated sample browser games
  app.get('/api/samples', (_req, res) => {
    res.json({ samples: SAMPLE_GAMES });
  });

  // Extract browser game from URL (or sample://)
  app.post('/api/extract', async (req, res) => {
    try {
      const url = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
      if (!url) {
        res.status(400).json({ error: 'Informe a URL do jogo para iniciar a extração.' });
        return;
      }
      const birthDate = typeof req.body?.birthDate === 'string' ? req.body.birthDate.trim() : undefined;

      const session = await extractGameFromUrl(url, birthDate);
      storeSession(session);
      res.json({ session: serializeSession(session) });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Falha ao extrair conteúdo do jogo.';
      res.status(400).json({ error: message });
    }
  });

  // Fetch session state
  app.get('/api/sessions/:id', (req, res) => {
    const session = sessions.get(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Sessão não encontrada ou expirada.' });
      return;
    }
    res.json({ session: serializeSession(session) });
  });

  // Real-time streaming translation via SSE
  app.get('/api/sessions/:id/translate-stream', async (req, res) => {
    const session = sessions.get(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Sessão não encontrada.' });
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    let closed = false;
    req.on('close', () => {
      closed = true;
    });

    const emit = (payload: unknown) => {
      if (closed) return;
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
    };

    await translateSessionEntries(session, emit);
    if (!closed) {
      res.end();
    }
  });

  // Update a single translated entry manually
  app.patch('/api/sessions/:id/entries/:entryId', (req, res) => {
    const session = sessions.get(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Sessão não encontrada.' });
      return;
    }
    const entry = session.entries.find((e) => e.id === req.params.entryId);
    if (!entry) {
      res.status(404).json({ error: 'Texto não encontrado.' });
      return;
    }

    if (typeof req.body?.translated === 'string') {
      entry.translated = req.body.translated;
      entry.status = 'edited';
    }
    if (req.body?.status === 'skipped' || req.body?.status === 'edited' || req.body?.status === 'translated') {
      entry.status = req.body.status;
    }

    session.stats.translatedCount = session.entries.filter(
      (e) => e.status === 'translated' || e.status === 'edited'
    ).length;

    res.json({ entry, stats: session.stats });
  });

  // AI Explorer step: decide next gameplay move via Gemini Vision + DOM observation
  app.post('/api/sessions/:id/ai-explore-step', async (req, res) => {
    const session = sessions.get(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Sessão não encontrada.' });
      return;
    }
    session.status = 'exploring';
    const body = req.body && typeof req.body === 'object' ? req.body : {};

    let screenshot: { mimeType: 'image/jpeg' | 'image/png' | 'image/webp'; data: string } | null = null;
    if (typeof body.screenshotDataUrl === 'string' && body.screenshotDataUrl.length <= 260000) {
      const m = body.screenshotDataUrl.match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/);
      if (m) {
        screenshot = {
          mimeType: m[1] as 'image/jpeg' | 'image/png' | 'image/webp',
          data: m[2],
        };
      }
    }

    const validPhases = new Set([
      'loading',
      'age_gate',
      'main_menu',
      'playing',
      'dialogue',
      'choice_menu',
      'shop',
      'paused',
      'game_over',
    ]);
    const lastPhase =
      typeof body.lastPhase === 'string' && validPhases.has(body.lastPhase)
        ? (body.lastPhase as Parameters<typeof decideNextAiPlayAction>[2]['lastPhase'])
        : undefined;

    const decision = await decideNextAiPlayAction(session.title, session.engineDetected, {
      title: typeof body.title === 'string' ? body.title.slice(0, 120) : session.title,
      buttons: Array.isArray(body.buttons) ? body.buttons.slice(0, 20) : [],
      visibleTexts: Array.isArray(body.visibleTexts) ? body.visibleTexts.slice(0, 20) : [],
      canvasTexts: Array.isArray(body.canvasTexts) ? body.canvasTexts.slice(0, 20) : [],
      hasCanvas: Boolean(body.hasCanvas),
      recentActions: Array.isArray(body.recentActions) ? body.recentActions.slice(-8) : [],
      visitedLabels: Array.isArray(body.visitedLabels)
        ? body.visitedLabels.filter((v: unknown): v is string => typeof v === 'string').slice(-20)
        : [],
      lastPhase,
      screenChanged: body.screenChanged !== false,
      unchangedStreak:
        typeof body.unchangedStreak === 'number' && Number.isFinite(body.unchangedStreak)
          ? Math.max(0, Math.min(99, Math.round(body.unchangedStreak)))
          : 0,
      screenshot,
      ageInfo: {
        birthDate: session.userBirthDate,
        age: session.userAge,
        isAdult: typeof session.userAge === 'number' && session.userAge >= 18,
      },
    });
    res.json(decision);
  });

  // Merge newly discovered runtime strings from the 5-minute AI exploration
  app.post('/api/sessions/:id/discoveries', (req, res) => {
    const session = sessions.get(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Sessão não encontrada.' });
      return;
    }
    const rawStrings = Array.isArray(req.body?.strings) ? req.body.strings : [];
    const existingSet = new Set(session.entries.map((e) => e.original.trim()));
    let addedCount = 0;

    for (const item of rawStrings.slice(0, 350)) {
      const text = typeof item?.text === 'string' ? item.text.trim() : '';
      const source = typeof item?.source === 'string' ? item.source.slice(0, 60) : 'IA em execução';
      if (text.length < 2 || text.length > 350) continue;
      if (existingSet.has(text)) continue;
      // Skip dynamic numeric snapshots when base prefix is already captured (e.g. "Score: 100" when "Score:" exists)
      const colonIdx = text.indexOf(':');
      if (colonIdx > 1 && existingSet.has(text.slice(0, colonIdx + 1).trim())) {
        continue;
      }
      existingSet.add(text);
      session.entries.push({
        id: `str_rt_${session.entries.length + 1}`,
        sourceType: 'runtime',
        filePath: 'execucao-ia',
        context: source,
        original: text,
        translated: text,
        status: 'pending',
      });
      addedCount++;
    }

    session.stats.runtimeStrings = session.entries.filter((e) => e.sourceType === 'runtime').length;
    res.json({ addedCount, session: serializeSession(session) });
  });

  // Capture lazy-loaded runtime assets triggered during the 10-minute AI play
  app.post('/api/sessions/:id/capture-asset', async (req, res) => {
    const session = sessions.get(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Sessão não encontrada.' });
      return;
    }
    const rawAssetUrl = typeof req.body?.assetUrl === 'string' ? req.body.assetUrl.trim() : '';
    if (!rawAssetUrl || session.files.size >= 300 || !/^https?:\/\//i.test(session.executableUrl)) {
      res.json({ captured: false });
      return;
    }
    try {
      const baseExec = new URL(session.executableUrl);
      const cleanRel = rawAssetUrl.replace(/^\/play\/[^/]+\//, '');
      const targetUrl = new URL(cleanRel, baseExec);
      if (targetUrl.origin !== baseExec.origin) {
        res.json({ captured: false });
        return;
      }
      const relPath = sanitizeRelativePath(targetUrl.pathname.replace(/^\/+/, ''));
      if (!relPath || session.files.has(relPath)) {
        res.json({ captured: false });
        return;
      }
      const isLargeBundle = /\.(wasm|data|zip)(\?|$)/i.test(relPath);
      const { response, buffer } = await safeFetch(
        targetUrl.toString(),
        isLargeBundle ? 80 * 1024 * 1024 : 15 * 1024 * 1024
      );
      const mimeType = relPath.endsWith('.wasm')
        ? 'application/wasm'
        : response.headers.get('content-type') || 'application/octet-stream';
      session.files.set(relPath, {
        path: relPath,
        mimeType,
        content: buffer,
        isText: /^(text\/|application\/(javascript|json))/i.test(mimeType) || relPath.endsWith('.rpy'),
        originalUrl: targetUrl.toString(),
      });
      session.stats.totalFiles = session.files.size;
      session.stats.totalBytes += buffer.byteLength;
      res.json({ captured: true, path: relPath });
    } catch {
      res.json({ captured: false });
    }
  });

  // Approve tested game and persist it in its own dedicated folder in approved-games/
  app.post('/api/sessions/:id/approve', async (req, res) => {
    const session = sessions.get(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Sessão não encontrada.' });
      return;
    }
    try {
      const genre = typeof req.body?.genre === 'string' ? req.body.genre : undefined;
      const title = typeof req.body?.title === 'string' ? req.body.title : undefined;
      const manifest = await approveAndSaveSession(session, genre, title);
      res.json({ manifest, session: serializeSession(session) });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Erro ao salvar jogo aprovado.';
      res.status(500).json({ error: message });
    }
  });

  // Approved Games Gallery endpoints
  app.get('/api/gallery', async (_req, res) => {
    const games = await listApprovedGames();
    res.json({ games });
  });

  app.get('/api/gallery/:slug/download', async (req, res) => {
    try {
      const { zip, title } = await buildApprovedGameZip(req.params.slug);
      const safeName =
        title
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-|-$/g, '')
          .slice(0, 48) || req.params.slug;
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', `attachment; filename="${safeName}-pt-br.zip"`);
      res.setHeader('Content-Length', String(zip.byteLength));
      res.send(zip);
    } catch {
      res.status(404).json({ error: 'Jogo aprovado não encontrado.' });
    }
  });

  app.delete('/api/gallery/:slug', async (req, res) => {
    try {
      await deleteApprovedGame(req.params.slug);
      res.json({ deleted: true });
    } catch {
      res.status(404).json({ error: 'Jogo aprovado não encontrado.' });
    }
  });

  // Serve an approved game directly from its dedicated folder in /approved-games/<slug>/
  app.use('/gallery-play/:slug', async (req, res) => {
    const basePathOnly = req.originalUrl.split('?')[0];
    if (basePathOnly === `/gallery-play/${req.params.slug}`) {
      res.redirect(302, `/gallery-play/${req.params.slug}/`);
      return;
    }
    const relPath = req.path === '/' || req.path === '' ? 'index.html' : req.path;
    if (relPath.includes('..') || relPath.includes('\0')) {
      res.status(404).send('Arquivo não encontrado.');
      return;
    }
    try {
      const served = await getApprovedGameFile(req.params.slug, relPath);
      if (!served) {
        res.status(404).send('Arquivo do jogo aprovado não encontrado.');
        return;
      }
      res.setHeader('Content-Type', served.mimeType);
      res.setHeader('Cache-Control', 'no-store');
      res.send(served.content);
    } catch {
      res.status(404).send('Jogo não encontrado.');
    }
  });

  // Download packaged PT-BR game as ZIP
  app.get('/api/sessions/:id/download', async (req, res) => {
    const session = sessions.get(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Sessão não encontrada.' });
      return;
    }
    try {
      const zipBuffer = await buildGameZipBuffer(session);
      const slug = session.title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '')
        .slice(0, 48) || 'jogo';

      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', `attachment; filename="${slug}-pt-br.zip"`);
      res.setHeader('Content-Length', String(zipBuffer.byteLength));
      res.send(zipBuffer);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Erro ao gerar arquivo ZIP.';
      res.status(500).json({ error: message });
    }
  });

  // Serve extracted + PT-BR compatible game for live testing in iframe
  app.use('/play/:id', async (req, res) => {
    const session = sessions.get(req.params.id);
    if (!session) {
      res.status(404).send('Sessão de jogo expirada ou não encontrada.');
      return;
    }

    const basePathOnly = req.originalUrl.split('?')[0];
    if (basePathOnly === `/play/${req.params.id}`) {
      const qs = req.originalUrl.includes('?') ? `?${req.originalUrl.split('?')[1]}` : '';
      res.redirect(302, `/play/${req.params.id}/${qs}`);
      return;
    }

    if (req.path.includes('..') || req.path.includes('\0')) {
      res.status(404).send('Arquivo não encontrado.');
      return;
    }

    const mode = req.query.mode === 'explore' ? 'explore' : 'play';
    const relPath = req.path === '/' || req.path === '' ? 'index.html' : sanitizeRelativePath(req.path);
    let served = await getServedFileForPlay(session, relPath, mode);

    // Lazy same-origin fallback fetch for dynamically loaded assets during playtest or AI exploration
    if (!served && /^https?:\/\//i.test(session.executableUrl) && session.files.size < 300) {
      try {
        const baseUrl = new URL(session.executableUrl);
        const targetUrl = new URL(relPath, baseUrl);
        if (targetUrl.origin === baseUrl.origin) {
          const isLargeBundle = /\.(wasm|data|zip)(\?|$)/i.test(relPath);
          const { response, buffer } = await safeFetch(
            targetUrl.toString(),
            isLargeBundle ? 80 * 1024 * 1024 : 15 * 1024 * 1024
          );
          const mimeType = relPath.endsWith('.wasm')
            ? 'application/wasm'
            : response.headers.get('content-type') || 'application/octet-stream';
          session.files.set(relPath, {
            path: relPath,
            mimeType,
            content: buffer,
            isText: /^(text\/|application\/(javascript|json))/i.test(mimeType) || relPath.endsWith('.rpy'),
            originalUrl: targetUrl.toString(),
          });
          session.stats.totalFiles = session.files.size;
          session.stats.totalBytes += buffer.byteLength;
          served = await getServedFileForPlay(session, relPath, mode);
        }
      } catch {
        // Ignore missing lazy asset
      }
    }

    if (!served) {
      res.status(404).send('Arquivo do jogo não encontrado.');
      return;
    }

    res.setHeader('Content-Type', served.mimeType);
    res.setHeader('Cache-Control', 'no-store');
    res.send(served.content);
  });

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const port = Number(process.env.PORT || 3000);
  app.listen(port, '0.0.0.0', () => {
    console.log(`LudoBR server running on http://0.0.0.0:${port}`);
  });
}

startServer();
