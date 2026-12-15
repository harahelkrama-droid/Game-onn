import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import type { ExtractedEntry, GameSession, TranslationProgressEvent } from './types.ts';

const TRANSLATION_MODELS = [
  'gemini-4-hydrogen',
  'gemini-3.1-flash-lite',
  'gemini-4-hydrogen',
  'gemini-3.1-flash-lite',
  'gemini-3.1-flash-lite',
] as const;

const RETRY_DELAYS_MS = [1200, 2500, 4500, 7000];

function createGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error(
      'GEMINI_API_KEY não configurada no servidor. Verifique o painel Settings > Secrets.'
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function isTransientError(err: unknown): boolean {
  const text = err instanceof Error ? err.message : String(err);
  return /(503|429|UNAVAILABLE|RESOURCE_EXHAUSTED|high demand|overloaded|timeout|ECONNRESET|fetch failed)/i.test(
    text
  );
}

function formatTranslationError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  if (/503|UNAVAILABLE|high demand/i.test(raw)) {
    return 'O serviço de tradução está com pico temporário de demanda (503). Clique em "Tentar tradução novamente" para continuar de onde parou.';
  }
  if (/429|RESOURCE_EXHAUSTED|quota/i.test(raw)) {
    return 'Limite temporário de requisições atingido (429). Aguarde alguns segundos e clique em "Tentar tradução novamente".';
  }
  if (/403|PERMISSION_DENIED|API_KEY_INVALID/i.test(raw)) {
    return 'Chave de API inválida ou sem permissão. Verifique Settings > Secrets no AI Studio.';
  }
  return raw || 'Erro desconhecido durante a tradução.';
}

async function translateBatchWithRetry(
  ai: GoogleGenAI,
  gameTitle: string,
  engine: string,
  batch: ExtractedEntry[],
  attempt = 0
): Promise<Array<{ id: string; translated: string }>> {
  const model = TRANSLATION_MODELS[Math.min(attempt, TRANSLATION_MODELS.length - 1)];
  const payload = batch.map((item) => ({
    id: item.id,
    context: item.context,
    text: item.original,
  }));

  try {
    const response = await ai.models.generateContent({
      model,
      contents: [
        `Traduza os seguintes textos extraídos do jogo de navegador "${gameTitle}" (Motor: ${engine}) para Português do Brasil (pt-BR) natural e idiomático para jogadores brasileiros.`,
        `Regras obrigatórias:`,
        `1. Preserve exatamente placeholders, variáveis, tags Ren'Py e símbolos como {0}, {name}, {{count}}, [player_name], {i}, {/i}, {b}, {/b}, {color=#...}, {/color}, {w}, {p}, %s, %d, \\n e dois-pontos finais (nunca traduza o nome da variável dentro de [colchetes] ou {chaves}).`,
        `2. Para textos de HUD e botões, mantenha traduções concisas para caberem na interface sem cortar.`,
        `3. Se um texto já estiver em português correto ou for apenas um nome próprio universal sem tradução necessária, mantenha-o adequado em pt-BR.`,
        `4. Retorne TODOS os IDs enviados sem pular nenhum.`,
        `Lista JSON de entrada:`,
        JSON.stringify(payload),
      ].join('\n\n'),
      config: {
        thinkingConfig: {
          thinkingLevel:
            model === 'gemini-4-hydrogen' ? ThinkingLevel.LOW : ThinkingLevel.MINIMAL,
        },
        systemInstruction:
          'Você é um especialista em localização de jogos (Game Localization) para Português do Brasil (pt-BR). Responda exclusivamente no schema JSON solicitado.',
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              id: {
                type: Type.STRING,
                description: 'O mesmo identificador id recebido na entrada.',
              },
              translated: {
                type: Type.STRING,
                description: 'O texto traduzido para Português do Brasil (pt-BR).',
              },
            },
            required: ['id', 'translated'],
          },
        },
      },
    });

    const raw = (response.text ?? '[]').trim();
    const parsed = JSON.parse(raw) as Array<{ id: string; translated: string }>;
    if (!Array.isArray(parsed)) {
      throw new Error('Formato de resposta inválido do tradutor.');
    }
    return parsed;
  } catch (err) {
    if (attempt < TRANSLATION_MODELS.length - 1 && isTransientError(err)) {
      const delayMs = RETRY_DELAYS_MS[attempt] ?? 3000;
      await new Promise((r) => setTimeout(r, delayMs));
      return translateBatchWithRetry(ai, gameTitle, engine, batch, attempt + 1);
    }
    throw err;
  }
}

export async function translateSessionEntries(
  session: GameSession,
  onProgress: (event: TranslationProgressEvent) => void
): Promise<void> {
  let pending = session.entries.filter((e) => e.status === 'pending');
  if (pending.length === 0 && session.entries.length > 0 && session.status !== 'ready') {
    pending = session.entries.filter((e) => e.status !== 'skipped' && e.status !== 'edited');
  }
  const total = pending.length;

  session.status = 'translating';
  onProgress({ type: 'start', total, completed: 0 });

  if (total === 0) {
    session.status = 'ready';
    onProgress({ type: 'complete', total: 0, completed: 0 });
    return;
  }

  const ai = createGeminiClient();
  const BATCH_SIZE = 32;
  const CONCURRENCY = 3;
  const batches: ExtractedEntry[][] = [];
  for (let i = 0; i < pending.length; i += BATCH_SIZE) {
    batches.push(pending.slice(i, i + BATCH_SIZE));
  }

  let completed = 0;
  let nextIndex = 0;
  let fatalError: unknown = null;

  try {
    const worker = async () => {
      while (true) {
        if (fatalError) return;
        const idx = nextIndex++;
        if (idx >= batches.length) return;
        const batch = batches[idx];

        const results = await translateBatchWithRetry(
          ai,
          session.title,
          session.engineDetected,
          batch
        );

        const mapById = new Map(results.map((r) => [r.id, r.translated]));
        const updatedItems: Array<{ id: string; translated: string }> = [];

        for (const entry of batch) {
          const translatedText = mapById.get(entry.id);
          if (translatedText && translatedText.trim()) {
            entry.translated = translatedText.trim();
          }
          entry.status = 'translated';
          updatedItems.push({ id: entry.id, translated: entry.translated });
        }

        completed += batch.length;
        session.stats.translatedCount = session.entries.filter(
          (e) => e.status === 'translated' || e.status === 'edited'
        ).length;

        onProgress({
          type: 'batch',
          total,
          completed,
          items: updatedItems,
        });
      }
    };

    await Promise.all(
      Array.from({ length: Math.min(CONCURRENCY, batches.length) }, async () => {
        try {
          await worker();
        } catch (err) {
          if (!fatalError) fatalError = err;
        }
      })
    );

    if (fatalError) {
      throw fatalError;
    }

    session.status = 'ready';
    session.ptBrInjected = true;
    onProgress({ type: 'complete', total, completed });
  } catch (err) {
    session.status = 'error';
    const message = formatTranslationError(err);
    session.errorMessage = message;
    onProgress({ type: 'error', total, completed, message });
  }
}
