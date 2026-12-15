import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';

export interface ExploreScreenshot {
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp';
  data: string;
}

export interface AgeVerificationInfo {
  birthDate?: string;
  age?: number;
  isAdult: boolean;
}

export type GamePhase =
  | 'loading'
  | 'age_gate'
  | 'main_menu'
  | 'playing'
  | 'dialogue'
  | 'choice_menu'
  | 'shop'
  | 'paused'
  | 'game_over';

export interface ExploreObservation {
  title: string;
  buttons: Array<{ index: number; label: string; disabled?: boolean }>;
  visibleTexts: string[];
  canvasTexts: string[];
  hasCanvas: boolean;
  recentActions: string[];
  visitedLabels: string[];
  lastPhase?: GamePhase;
  screenChanged: boolean;
  unchangedStreak: number;
  screenshot?: ExploreScreenshot | null;
  ageInfo?: AgeVerificationInfo;
}

export interface ExploreDecision {
  gamePhase: GamePhase;
  hudSummary: string;
  statusVerified: boolean;
  actionType: 'click_button' | 'keyboard_play' | 'click_canvas' | 'wait_loading';
  buttonIndex: number;
  keys: string[];
  holdMs: number;
  canvasXRatio: number;
  canvasYRatio: number;
  reason: string;
}

const VALID_PHASES: ReadonlySet<GamePhase> = new Set([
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

export function calculateAgeFromIsoDate(isoDate: string): number | null {
  const m = isoDate.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const now = new Date();
  const currentYear = now.getUTCFullYear();
  if (year < 1900 || year > currentYear || month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }
  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null;
  }
  const todayY = now.getFullYear();
  const todayM = now.getMonth() + 1;
  const todayD = now.getDate();
  let age = todayY - year;
  if (todayM < month || (todayM === month && todayD < day)) {
    age--;
  }
  return age >= 0 && age <= 130 ? age : null;
}

function createGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

const AGE_CONFIRM_LABEL_RE =
  /(18\+|over 18|18 or older|i am 18|sou maior|tenho 18|confirmar idade|confirm age|yes,?\s*i am|adult|mature|nsfw|enter site|entrar|proceed)/i;

function extractHudSummaryFromTexts(obs: ExploreObservation, phase: GamePhase): string {
  const pool = [...obs.canvasTexts, ...obs.visibleTexts].filter(Boolean);
  const metrics: string[] = [];

  for (const raw of pool) {
    const t = raw.trim();
    if (
      /^(score|pontos|wave|onda|energy cores|cores|núcleos|hull|casco|health|vida|hp|gold|ouro|hero level|level|nível|stage|fase|lives|vidas)\b/i.test(
        t
      )
    ) {
      if (!metrics.includes(t) && metrics.length < 4) {
        metrics.push(t.slice(0, 36));
      }
    }
  }

  if (metrics.length > 0) {
    return metrics.join(' · ');
  }

  if (phase === 'loading') return 'Aguardando carregamento inicial do jogo';
  if (phase === 'age_gate') return 'Tela de verificação de idade (+18)';
  if (phase === 'main_menu') return 'Menu principal aguardando início';
  if (phase === 'paused') return 'Jogo pausado no momento';
  if (phase === 'game_over') return 'Fim de partida detectado na tela';
  if (phase === 'shop') return 'Tela de loja / melhorias aberta';
  if (pool.length > 0) {
    return pool[pool.length - 1].slice(0, 80);
  }
  return 'Analisando elementos visuais do jogo';
}

function parseNumberMetric(texts: string[], pattern: RegExp): number | null {
  for (const t of texts) {
    const m = t.match(pattern);
    if (m && m[1]) {
      const val = Number(m[1]);
      if (Number.isFinite(val)) return val;
    }
  }
  return null;
}

function buildStatusVerifiedFallback(
  engine: string,
  obs: ExploreObservation,
  isAdult: boolean
): ExploreDecision {
  const enabledButtons = obs.buttons.filter((b) => !b.disabled);
  const allTexts = [...obs.canvasTexts, ...obs.visibleTexts];
  const joinedText = allTexts.join(' | ');
  const visitedSet = new Set(obs.visitedLabels.map((l) => l.toLowerCase()));

  // 1. Check Loading state
  if (
    enabledButtons.length === 0 &&
    (/loading|carregando|initializing|downloading/i.test(joinedText) || allTexts.length === 0)
  ) {
    return {
      gamePhase: 'loading',
      hudSummary: extractHudSummaryFromTexts(obs, 'loading'),
      statusVerified: true,
      actionType: 'wait_loading',
      buttonIndex: -1,
      keys: [],
      holdMs: 300,
      canvasXRatio: 0.5,
      canvasYRatio: 0.5,
      reason: 'Status verificado: jogo ainda carregando recursos iniciais',
    };
  }

  // 2. Check Age Gate
  const ageBtn = enabledButtons.find((b) => AGE_CONFIRM_LABEL_RE.test(b.label));
  if (
    ageBtn ||
    /(18\+|over 18|confirm your age|date of birth|maior de 18|confirme sua idade)/i.test(joinedText)
  ) {
    if (isAdult && ageBtn) {
      return {
        gamePhase: 'age_gate',
        hudSummary: `Confirmação +18 (${obs.ageInfo?.age} anos)`,
        statusVerified: true,
        actionType: 'click_button',
        buttonIndex: ageBtn.index,
        keys: ['Enter'],
        holdMs: 150,
        canvasXRatio: 0.5,
        canvasYRatio: 0.5,
        reason: `Status +18 verificado: confirmando "${ageBtn.label.slice(0, 32)}"`,
      };
    }
    if (!isAdult) {
      return {
        gamePhase: 'age_gate',
        hudSummary: 'Bloqueio +18 ativo (idade não confirmada como adulta)',
        statusVerified: true,
        actionType: 'wait_loading',
        buttonIndex: -1,
        keys: [],
        holdMs: 250,
        canvasXRatio: 0.5,
        canvasYRatio: 0.5,
        reason: 'Aviso +18 detectado: confirmação bloqueada por idade',
      };
    }
  }

  const safeButtons = isAdult
    ? enabledButtons
    : enabledButtons.filter((b) => !AGE_CONFIRM_LABEL_RE.test(b.label));

  // 3. Check Game Over
  if (/(game over|ship destroyed|you died|defeat|mission failed|fim de jogo)/i.test(joinedText)) {
    const restartBtn = safeButtons.find((b) =>
      /\b(restart|play again|try again|new game|retry|reiniciar|jogar novamente)\b/i.test(b.label)
    );
    if (restartBtn) {
      return {
        gamePhase: 'game_over',
        hudSummary: extractHudSummaryFromTexts(obs, 'game_over'),
        statusVerified: true,
        actionType: 'click_button',
        buttonIndex: restartBtn.index,
        keys: ['Enter'],
        holdMs: 150,
        canvasXRatio: 0.5,
        canvasYRatio: 0.5,
        reason: `Game Over detectado: reiniciando em "${restartBtn.label.slice(0, 28)}"`,
      };
    }
    return {
      gamePhase: 'game_over',
      hudSummary: extractHudSummaryFromTexts(obs, 'game_over'),
      statusVerified: true,
      actionType: 'keyboard_play',
      buttonIndex: -1,
      keys: ['Enter'],
      holdMs: 180,
      canvasXRatio: 0.5,
      canvasYRatio: 0.5,
      reason: 'Game Over detectado: pressionando Enter para reiniciar',
    };
  }

  // 4. Check Paused state
  if (/(mission paused|game paused|\bpaused\b|pausado)/i.test(joinedText)) {
    const resumeBtn = safeButtons.find((b) =>
      /\b(resume|continue|unpause|pause|continuar|retomar|voltar)\b/i.test(b.label)
    );
    if (resumeBtn) {
      return {
        gamePhase: 'paused',
        hudSummary: extractHudSummaryFromTexts(obs, 'paused'),
        statusVerified: true,
        actionType: 'click_button',
        buttonIndex: resumeBtn.index,
        keys: ['Escape'],
        holdMs: 150,
        canvasXRatio: 0.5,
        canvasYRatio: 0.5,
        reason: `Jogo pausado detectado: retomando via "${resumeBtn.label.slice(0, 28)}"`,
      };
    }
  }

  // 5. Check Shop / Upgrade screen
  const closeShopBtn = safeButtons.find((b) =>
    /(return to battle|close shop|close|back to game|voltar à batalha|fechar)/i.test(b.label)
  );
  if (closeShopBtn || /upgrade hangar|spend collected energy cores/i.test(joinedText)) {
    const cores = parseNumberMetric(allTexts, /(?:energy cores|cores|núcleos)\s*:\s*(\d+)/i);
    const hull = parseNumberMetric(allTexts, /(?:hull|casco)\s*:\s*(\d+)/i);
    const upgradeButtons = safeButtons.filter((b) =>
      /(install|repair|buy|comprar|instalar|reparar)/i.test(b.label)
    );
    const unvisitedAffordable = upgradeButtons.find((b) => {
      if (visitedSet.has(b.label.toLowerCase())) return false;
      const costMatch = b.label.match(/(\d+)\s*cores/i);
      const cost = costMatch ? Number(costMatch[1]) : 0;
      if (cores !== null && cost > cores) return false;
      if (/repair/i.test(b.label) && hull !== null && hull >= 95) return false;
      return true;
    });

    if (unvisitedAffordable) {
      return {
        gamePhase: 'shop',
        hudSummary: extractHudSummaryFromTexts(obs, 'shop'),
        statusVerified: true,
        actionType: 'click_button',
        buttonIndex: unvisitedAffordable.index,
        keys: [],
        holdMs: 160,
        canvasXRatio: 0.5,
        canvasYRatio: 0.5,
        reason: `Loja verificada: comprando "${unvisitedAffordable.label.slice(0, 34)}"`,
      };
    }

    if (closeShopBtn) {
      return {
        gamePhase: 'shop',
        hudSummary: extractHudSummaryFromTexts(obs, 'shop'),
        statusVerified: true,
        actionType: 'click_button',
        buttonIndex: closeShopBtn.index,
        keys: [],
        holdMs: 160,
        canvasXRatio: 0.5,
        canvasYRatio: 0.5,
        reason: 'Saindo da loja e retornando ao combate',
      };
    }
  }

  // 6. Check Main Menu start button
  const startButton = safeButtons.find((b) =>
    /\b(launch mission|start|play|launch|new game|begin|jogar|iniciar|começar)\b/i.test(b.label)
  );
  if (
    startButton &&
    !visitedSet.has(startButton.label.toLowerCase()) &&
    !/(upgrade hangar|pause|restart)/i.test(startButton.label)
  ) {
    return {
      gamePhase: 'main_menu',
      hudSummary: extractHudSummaryFromTexts(obs, 'main_menu'),
      statusVerified: true,
      actionType: 'click_button',
      buttonIndex: startButton.index,
      keys: ['Enter'],
      holdMs: 160,
      canvasXRatio: 0.5,
      canvasYRatio: 0.5,
      reason: `Menu inicial identificado: clicando "${startButton.label.slice(0, 34)}"`,
    };
  }

  // 7. Check RPG / Choice Menu (DOM buttons that aren't HUD controls like Pause/Restart/Shop)
  const gameplayHudButtons = safeButtons.filter((b) =>
    /(upgrade hangar|pause|restart mission)/i.test(b.label)
  );
  const choiceButtons = safeButtons.filter(
    (b) => !/(upgrade hangar|pause|restart mission|return to battle)/i.test(b.label)
  );

  if (choiceButtons.length > 0 && (!obs.hasCanvas || choiceButtons.length >= 1)) {
    const unvisitedChoice =
      choiceButtons.find((b) => !visitedSet.has(b.label.toLowerCase())) || choiceButtons[0];
    return {
      gamePhase: 'choice_menu',
      hudSummary: extractHudSummaryFromTexts(obs, 'choice_menu'),
      statusVerified: true,
      actionType: 'click_button',
      buttonIndex: unvisitedChoice.index,
      keys: ['Enter'],
      holdMs: 160,
      canvasXRatio: 0.5,
      canvasYRatio: 0.5,
      reason: `Escolha RPG verificada: "${unvisitedChoice.label.slice(0, 38)}"`,
    };
  }

  // 8. If HUD shows active arcade/action play + shop button, only visit Shop when strategic
  if (gameplayHudButtons.length > 0 && obs.hasCanvas) {
    const cores = parseNumberMetric(allTexts, /(?:energy cores|cores|núcleos)\s*:\s*(\d+)/i);
    const hull = parseNumberMetric(allTexts, /(?:hull|casco)\s*:\s*(\d+)/i);
    const shopBtn = gameplayHudButtons.find((b) => /upgrade|shop|hangar|loja/i.test(b.label));
    if (
      shopBtn &&
      obs.lastPhase !== 'shop' &&
      ((hull !== null && hull <= 50 && (cores === null || cores >= 25)) ||
        (cores !== null && cores >= 50))
    ) {
      return {
        gamePhase: 'playing',
        hudSummary: extractHudSummaryFromTexts(obs, 'playing'),
        statusVerified: true,
        actionType: 'click_button',
        buttonIndex: shopBtn.index,
        keys: [],
        holdMs: 150,
        canvasXRatio: 0.5,
        canvasYRatio: 0.5,
        reason: `HUD verificado (Núcleos ${cores ?? '?'} / Casco ${hull ?? '?'}%): abrindo melhorias`,
      };
    }

    const sweep = obs.recentActions.length % 3;
    const keys =
      sweep === 0 ? ['ArrowLeft', 'Space'] : sweep === 1 ? ['ArrowRight', 'Space'] : ['Space'];
    return {
      gamePhase: 'playing',
      hudSummary: extractHudSummaryFromTexts(obs, 'playing'),
      statusVerified: true,
      actionType: 'keyboard_play',
      buttonIndex: -1,
      keys,
      holdMs: 650,
      canvasXRatio: 0.5,
      canvasYRatio: 0.5,
      reason: `Jogando combate ativo (${keys.join(' + ')}) com HUD verificado`,
    };
  }

  // 9. Ren'Py Web / Canvas visual novel strategic navigation
  if (engine === "Ren'Py Web" && obs.hasCanvas) {
    const isMenuLike =
      obs.lastPhase === 'main_menu' ||
      obs.lastPhase === 'loading' ||
      obs.unchangedStreak >= 2;
    if (isMenuLike) {
      const altPositions: Array<[number, number, string]> = [
        [0.16, 0.48, 'Testando botão "Start" no menu Ren\'Py'],
        [0.16, 0.56, 'Testando opção de início no menu lateral'],
        [0.5, 0.5, 'Clicando no centro da cena para avançar'],
        [0.5, 0.42, 'Selecionando primeira opção de escolha no canvas'],
        [0.5, 0.62, 'Selecionando opção inferior de escolha no canvas'],
      ];
      const idx = (obs.recentActions.length + obs.unchangedStreak) % altPositions.length;
      const [x, y, reason] = altPositions[idx];
      return {
        gamePhase: obs.unchangedStreak >= 2 ? 'choice_menu' : 'main_menu',
        hudSummary: extractHudSummaryFromTexts(obs, 'main_menu'),
        statusVerified: true,
        actionType: 'click_canvas',
        buttonIndex: -1,
        keys: ['Space'],
        holdMs: 150,
        canvasXRatio: x,
        canvasYRatio: y,
        reason,
      };
    }

    return {
      gamePhase: 'dialogue',
      hudSummary: extractHudSummaryFromTexts(obs, 'dialogue'),
      statusVerified: true,
      actionType: 'keyboard_play',
      buttonIndex: -1,
      keys: ['Space'],
      holdMs: 140,
      canvasXRatio: 0.5,
      canvasYRatio: 0.78,
      reason: 'Avançando diálogo ativo na visual novel',
    };
  }

  // 10. Generic active canvas fallback with stuck-recovery
  if (obs.unchangedStreak >= 2 && obs.hasCanvas) {
    return {
      gamePhase: 'main_menu',
      hudSummary: extractHudSummaryFromTexts(obs, 'main_menu'),
      statusVerified: true,
      actionType: 'click_canvas',
      buttonIndex: -1,
      keys: ['Enter'],
      holdMs: 180,
      canvasXRatio: 0.5,
      canvasYRatio: 0.55,
      reason: 'Tela sem alteração: clicando no centro do canvas para interagir',
    };
  }

  const keySets = [
    ['ArrowLeft', 'Space'],
    ['ArrowRight', 'Space'],
    ['KeyW', 'Space'],
    ['KeyD', 'Space'],
    ['Space'],
  ];
  const keys = keySets[obs.recentActions.length % keySets.length];
  return {
    gamePhase: 'playing',
    hudSummary: extractHudSummaryFromTexts(obs, 'playing'),
    statusVerified: true,
    actionType: 'keyboard_play',
    buttonIndex: -1,
    keys,
    holdMs: 650,
    canvasXRatio: 0.5,
    canvasYRatio: 0.5,
    reason: `Jogando ativamente (${keys.join(' + ')}) com status monitorado`,
  };
}

export async function decideNextAiPlayAction(
  gameTitle: string,
  engine: string,
  obs: ExploreObservation
): Promise<ExploreDecision> {
  const ai = createGeminiClient();
  const isAdult = Boolean(obs.ageInfo?.isAdult);

  if (!ai) {
    return buildStatusVerifiedFallback(engine, obs, isAdult);
  }

  const agePrompt = isAdult
    ? `Verificação de idade: usuário tem ${obs.ageInfo?.age} anos (MAIOR DE 18, nascimento ${obs.ageInfo?.birthDate}). Se houver aviso +18 na tela, defina gamePhase="age_gate" e confirme/entre.`
    : `Verificação de idade: usuário NÃO confirmou ter +18 anos (${
        obs.ageInfo?.age !== undefined ? `${obs.ageInfo.age} anos` : 'não informado'
      }). Nunca confirme avisos +18.`;

  const promptText = [
    `Você é um jogador autônomo especialista jogando "${gameTitle}" (Motor: ${engine}) DE VERDADE e verificando o status do jogo a cada passo.`,
    agePrompt,
    `PASSO 1 — VERIFICAÇÃO DE STATUS:`,
    `- Classifique o estado exato atual em gamePhase: "loading" | "age_gate" | "main_menu" | "playing" | "dialogue" | "choice_menu" | "shop" | "paused" | "game_over".`,
    `- Leia o HUD na imagem, canvasTexts e visibleTexts para preencher hudSummary (ex: "Onda 2 · Pontos 300 · Casco 80% · Núcleos 45" ou "Cena: Hall of Scrolls · Vida 100 · Ouro 25").`,
    `- Verifique screenChanged (${obs.screenChanged}) e unchangedStreak (${obs.unchangedStreak}). Se unchangedStreak >= 2, a ação anterior NÃO funcionou: mude imediatamente de botão, coordenada ou tecla!`,
    `PASSO 2 — JOGAR DE VERDADE:`,
    `- Em "loading": retorne actionType="wait_loading".`,
    `- Em "main_menu": clique no botão real de iniciar ("Launch Mission", "Start", "Play", "New Game", "Jogar") — nunca fique preso no menu.`,
    `- Em "paused": clique em retomar/despausar imediatamente.`,
    `- Em "game_over": clique em reiniciar ("Restart Mission", "Play Again", "Try Again") para continuar jogando.`,
    `- Em "shop": compre uma melhoria/reparo se tiver recursos suficientes e ainda não tiver tentado, ou clique em "Return to Battle" / "Close" para voltar ao jogo.`,
    `- Em "choice_menu" ou "dialogue": prefira escolhas que NÃO estejam em visitedLabels para explorar novas cenas; em Ren'Py Web use click_canvas nas coordenadas exatas (0.0 a 1.0) ou Space/Enter.`,
    `- Em "playing": jogue estrategicamente! Se for shooter/arcade, veja onde estão os inimigos/alvos na imagem e envie teclas de movimento + tiro com holdMs entre 500 e 900ms (ex: ["ArrowLeft","Space"] ou ["ArrowRight","Space"]). Só clique em Pause/Restart se for Game Over.`,
    `Estado observado:`,
    JSON.stringify({
      lastPhase: obs.lastPhase ?? 'loading',
      screenChanged: obs.screenChanged,
      unchangedStreak: obs.unchangedStreak,
      buttons: obs.buttons.slice(0, 16),
      visibleTexts: obs.visibleTexts.slice(0, 14),
      canvasTexts: obs.canvasTexts.slice(-14),
      hasCanvas: obs.hasCanvas,
      visitedLabels: obs.visitedLabels.slice(-10),
      recentActions: obs.recentActions.slice(-5),
    }),
    `Retorne JSON estrito. "hudSummary" e "reason" em pt-BR curtos e objetivos.`,
  ].join('\n');

  const contents = obs.screenshot
    ? {
        parts: [
          {
            inlineData: {
              mimeType: obs.screenshot.mimeType,
              data: obs.screenshot.data,
            },
          },
          { text: promptText },
        ],
      }
    : promptText;

  // Low-latency models with explicit thinking limits
  const candidates: Array<{ model: string; level: ThinkingLevel }> = [
    { model: 'gemini-3.1-flash-lite', level: ThinkingLevel.MINIMAL },
    { model: 'gemini-4-hydrogen', level: ThinkingLevel.LOW },
  ];

  for (const { model, level } of candidates) {
    try {
      const response = await Promise.race([
        ai.models.generateContent({
          model,
          contents,
          config: {
            thinkingConfig: { thinkingLevel: level },
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                gamePhase: {
                  type: Type.STRING,
                  description:
                    'loading | age_gate | main_menu | playing | dialogue | choice_menu | shop | paused | game_over',
                },
                hudSummary: {
                  type: Type.STRING,
                  description: 'Resumo curto em pt-BR do status/HUD verificado na tela',
                },
                actionType: {
                  type: Type.STRING,
                  description: 'click_button | keyboard_play | click_canvas | wait_loading',
                },
                buttonIndex: {
                  type: Type.INTEGER,
                  description: 'Índice do botão em buttons ou -1',
                },
                keys: {
                  type: Type.ARRAY,
                  items: { type: Type.STRING },
                  description: 'Códigos KeyboardEvent.code (ex: ArrowLeft, ArrowRight, Space, Enter)',
                },
                holdMs: {
                  type: Type.INTEGER,
                  description: 'Duração em ms da ação de teclado (140 a 950)',
                },
                canvasXRatio: { type: Type.NUMBER },
                canvasYRatio: { type: Type.NUMBER },
                reason: {
                  type: Type.STRING,
                  description: 'Explicação curta em pt-BR da jogada tática escolhida',
                },
              },
              required: [
                'gamePhase',
                'hudSummary',
                'actionType',
                'buttonIndex',
                'keys',
                'holdMs',
                'canvasXRatio',
                'canvasYRatio',
                'reason',
              ],
            },
          },
        }),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('AI step timeout')), 4500)
        ),
      ]);

      const parsed = JSON.parse((response.text ?? '{}').trim()) as Partial<ExploreDecision>;
      const validAction =
        parsed.actionType === 'click_button' ||
        parsed.actionType === 'keyboard_play' ||
        parsed.actionType === 'click_canvas' ||
        parsed.actionType === 'wait_loading';

      if (validAction) {
        const phase: GamePhase =
          typeof parsed.gamePhase === 'string' && VALID_PHASES.has(parsed.gamePhase as GamePhase)
            ? (parsed.gamePhase as GamePhase)
            : 'playing';

        // Safety guard: never allow AI to click Pause/Restart while actively playing unless game_over/paused
        let chosenAction = parsed.actionType!;
        let chosenButtonIdx = typeof parsed.buttonIndex === 'number' ? parsed.buttonIndex : -1;
        if (chosenAction === 'click_button' && chosenButtonIdx >= 0) {
          const targetBtn = obs.buttons.find((b) => b.index === chosenButtonIdx);
          if (targetBtn) {
            if (!isAdult && AGE_CONFIRM_LABEL_RE.test(targetBtn.label)) {
              return buildStatusVerifiedFallback(engine, obs, isAdult);
            }
            if (phase === 'playing' && /\b(pause|restart)\b/i.test(targetBtn.label)) {
              chosenAction = 'keyboard_play';
              chosenButtonIdx = -1;
            }
          }
        }

        const holdMs =
          typeof parsed.holdMs === 'number' && Number.isFinite(parsed.holdMs)
            ? Math.max(120, Math.min(950, Math.round(parsed.holdMs)))
            : phase === 'playing'
            ? 650
            : 180;

        return {
          gamePhase: phase,
          hudSummary:
            typeof parsed.hudSummary === 'string' && parsed.hudSummary.trim()
              ? parsed.hudSummary.trim().slice(0, 90)
              : extractHudSummaryFromTexts(obs, phase),
          statusVerified: true,
          actionType: chosenAction,
          buttonIndex: chosenButtonIdx,
          keys: Array.isArray(parsed.keys) && parsed.keys.length > 0 ? parsed.keys : ['Space'],
          holdMs,
          canvasXRatio:
            typeof parsed.canvasXRatio === 'number'
              ? Math.max(0.05, Math.min(0.95, parsed.canvasXRatio))
              : 0.5,
          canvasYRatio:
            typeof parsed.canvasYRatio === 'number'
              ? Math.max(0.05, Math.min(0.95, parsed.canvasYRatio))
              : 0.5,
          reason:
            typeof parsed.reason === 'string' && parsed.reason.trim()
              ? parsed.reason.trim().slice(0, 95)
              : 'Jogando estrategicamente com base no status da tela',
        };
      }
    } catch {
      // Try next model or fast status-verified heuristic
    }
  }

  return buildStatusVerifiedFallback(engine, obs, isAdult);
}

export function generateAiExplorerScript(
  sessionId: string,
  engineDetected = '',
  ageInfo?: AgeVerificationInfo
): string {
  const isRenpy = engineDetected === "Ren'Py Web";
  const birthParts = (ageInfo?.birthDate || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const userBirth = {
    iso: birthParts ? ageInfo!.birthDate! : '',
    year: birthParts ? Number(birthParts[1]) : 0,
    month: birthParts ? Number(birthParts[2]) : 0,
    day: birthParts ? Number(birthParts[3]) : 0,
    age: typeof ageInfo?.age === 'number' ? ageInfo.age : 0,
    isAdult: Boolean(ageInfo?.isAdult),
  };

  return `/* LudoBR Autonomous AI Explorer + Continuous Status Verification + Strategic Play */
(function () {
  if (window.__LUDOBR_EXPLORER_INSTALLED__) return;
  window.__LUDOBR_EXPLORER_INSTALLED__ = true;

  var SESSION_ID = ${JSON.stringify(sessionId)};
  var IS_RENPY = ${JSON.stringify(isRenpy)};
  var USER_BIRTH = ${JSON.stringify(userBirth)};
  var SPEED = 4;
  try {
    var qsSpeed = Number(new URLSearchParams(window.location.search).get('speed'));
    if (qsSpeed >= 1 && qsSpeed <= 8) SPEED = qsSpeed;
  } catch (_) {}

  var discoveredStrings = new Set();
  var pendingStrings = [];
  var discoveredAssets = new Set();
  var pendingAssets = [];
  var canvasBuffer = [];
  var recentActions = [];
  var visitedLabels = [];
  var active = true;
  var stepBusy = false;
  var ageGateHandledAt = 0;

  // Live verified game status state
  var currentGamePhase = 'loading';
  var currentHudSummary = 'Verificando carregamento e status inicial...';
  var lastScreenSig = '';
  var unchangedStreak = 0;
  var lastScreenChanged = true;
  var lastTacticalKeys = ['ArrowRight', 'Space'];
  var tacticalSweepStep = 0;

  // 1. Save real timing primitives before accelerating game timers
  var origSetTimeout = window.setTimeout.bind(window);
  var origSetInterval = window.setInterval.bind(window);
  var origRAF = window.requestAnimationFrame ? window.requestAnimationFrame.bind(window) : null;
  var origPerfNow = typeof performance !== 'undefined' && performance.now ? performance.now.bind(performance) : null;
  var origDateNow = Date.now.bind(Date);

  var lastRealDate = origDateNow();
  var virtualDate = lastRealDate;
  var lastRealPerf = origPerfNow ? origPerfNow() : 0;
  var virtualPerf = lastRealPerf;

  function syncClocks() {
    var curDate = origDateNow();
    var dDate = Math.max(0, curDate - lastRealDate);
    lastRealDate = curDate;
    virtualDate += dDate * SPEED;

    if (origPerfNow) {
      var curPerf = origPerfNow();
      var dPerf = Math.max(0, curPerf - lastRealPerf);
      lastRealPerf = curPerf;
      virtualPerf += dPerf * SPEED;
    }
  }

  try {
    Date.now = function () {
      syncClocks();
      return Math.floor(virtualDate);
    };
    if (origPerfNow && typeof performance !== 'undefined') {
      performance.now = function () {
        syncClocks();
        return virtualPerf;
      };
    }
  } catch (_) {}

  try {
    window.setTimeout = function (fn, delay) {
      var args = Array.prototype.slice.call(arguments, 2);
      var ms = typeof delay === 'number' && delay > 0 ? Math.max(4, Math.round(delay / SPEED)) : delay;
      return origSetTimeout.apply(window, [fn, ms].concat(args));
    };
    window.setInterval = function (fn, delay) {
      var args = Array.prototype.slice.call(arguments, 2);
      var ms = typeof delay === 'number' && delay > 0 ? Math.max(16, Math.round(delay / SPEED)) : delay;
      return origSetInterval.apply(window, [fn, ms].concat(args));
    };
  } catch (_) {}

  if (origRAF && !IS_RENPY) {
    var rafQueue = [];
    var rafScheduled = false;
    var nextRafId = 1;
    var cancelledRafIds = new Set();

    function pumpRaf() {
      rafScheduled = false;
      if (!active || SPEED <= 1) {
        var batch = rafQueue.splice(0, rafQueue.length);
        syncClocks();
        var ts = origPerfNow ? virtualPerf : origDateNow();
        for (var i = 0; i < batch.length; i++) {
          if (!cancelledRafIds.has(batch[i].id)) {
            try { batch[i].cb(ts); } catch (_) {}
          }
        }
        return;
      }

      var subSteps = Math.min(4, Math.max(1, Math.round(SPEED)));
      var frameStartReal = origPerfNow ? origPerfNow() : origDateNow();
      for (var step = 0; step < subSteps; step++) {
        var currentBatch = rafQueue.splice(0, rafQueue.length);
        if (currentBatch.length === 0) break;
        syncClocks();
        virtualPerf += 16.67;
        virtualDate += 17;
        var simTs = origPerfNow ? virtualPerf : virtualDate;
        for (var j = 0; j < currentBatch.length; j++) {
          if (!cancelledRafIds.has(currentBatch[j].id)) {
            try { currentBatch[j].cb(simTs); } catch (_) {}
          }
        }
        var elapsedReal = (origPerfNow ? origPerfNow() : origDateNow()) - frameStartReal;
        if (elapsedReal > 10) break;
      }
      if (rafQueue.length > 0 && !rafScheduled) {
        rafScheduled = true;
        origRAF(pumpRaf);
      }
    }

    window.requestAnimationFrame = function (cb) {
      var id = nextRafId++;
      rafQueue.push({ id: id, cb: cb });
      if (!rafScheduled) {
        rafScheduled = true;
        origRAF(pumpRaf);
      }
      return id;
    };

    window.cancelAnimationFrame = function (id) {
      cancelledRafIds.add(id);
    };
  }

  function injectFastCss() {
    try {
      var head = document.head || document.documentElement;
      if (!head || document.querySelector('style[data-ludobr-speed="true"]')) return;
      var st = document.createElement('style');
      st.setAttribute('data-ludobr-speed', 'true');
      st.textContent = '*, *::before, *::after { transition-duration: 0.04s !important; animation-duration: 0.04s !important; }';
      head.appendChild(st);
    } catch (_) {}
  }
  injectFastCss();

  try {
    var origGetContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type, attrs) {
      if (type === 'webgl' || type === 'webgl2' || type === 'experimental-webgl') {
        var merged = {};
        if (attrs && typeof attrs === 'object') {
          for (var k in attrs) merged[k] = attrs[k];
        }
        merged.preserveDrawingBuffer = true;
        return origGetContext.call(this, type, merged);
      }
      return origGetContext.call(this, type, attrs);
    };
  } catch (_) {}

  try {
    if (typeof HTMLMediaElement !== 'undefined') {
      HTMLMediaElement.prototype.play = function () { return Promise.resolve(); };
    }
  } catch (_) {}

  function recordString(raw, source) {
    if (typeof raw !== 'string') return;
    var clean = raw.replace(/\\s+/g, ' ').trim();
    if (clean.length < 2 || clean.length > 350) return;
    if (!/[a-zA-ZÀ-ÿ]{2,}/.test(clean)) return;
    if (/^(https?:\\/\\/|data:|blob:)/i.test(clean)) return;

    if (!discoveredStrings.has(clean) && discoveredStrings.size < 400) {
      discoveredStrings.add(clean);
      pendingStrings.push({ text: clean, source: source });
    }
  }

  function recordAsset(url) {
    if (!url || typeof url !== 'string') return;
    if (url.indexOf('/api/sessions/') !== -1) return;
    if (!discoveredAssets.has(url)) {
      discoveredAssets.add(url);
      pendingAssets.push(url);
      try {
        if (typeof origFetch === 'function') {
          origFetch('/api/sessions/' + encodeURIComponent(SESSION_ID) + '/capture-asset', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ assetUrl: url })
          }).catch(function () {});
        }
      } catch (_) {}
    }
  }

  if (typeof CanvasRenderingContext2D !== 'undefined') {
    var origFill = CanvasRenderingContext2D.prototype.fillText;
    var origStroke = CanvasRenderingContext2D.prototype.strokeText;

    CanvasRenderingContext2D.prototype.fillText = function (text, x, y, maxWidth) {
      var str = String(text || '');
      recordString(str, 'Canvas 2D fillText');
      if (str.trim()) {
        var idx = canvasBuffer.indexOf(str);
        if (idx !== -1) canvasBuffer.splice(idx, 1);
        canvasBuffer.push(str);
        if (canvasBuffer.length > 24) canvasBuffer.shift();
      }
      return maxWidth !== undefined
        ? origFill.call(this, text, x, y, maxWidth)
        : origFill.call(this, text, x, y);
    };

    CanvasRenderingContext2D.prototype.strokeText = function (text, x, y, maxWidth) {
      var str = String(text || '');
      recordString(str, 'Canvas 2D strokeText');
      return maxWidth !== undefined
        ? origStroke.call(this, text, x, y, maxWidth)
        : origStroke.call(this, text, x, y);
    };
  }

  var origFetch = typeof window.fetch === 'function' ? window.fetch.bind(window) : null;
  if (origFetch) {
    window.fetch = function (input, init) {
      var url = typeof input === 'string' ? input : (input && input.url) || '';
      if (url && url.indexOf('/api/sessions/') === -1) {
        recordAsset(url);
      }
      return origFetch(input, init);
    };
  }

  if (typeof XMLHttpRequest !== 'undefined' && XMLHttpRequest.prototype) {
    var origXhrOpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (_method, url) {
      if (typeof url === 'string' && url.indexOf('/api/sessions/') === -1) {
        recordAsset(url);
      }
      return origXhrOpen.apply(this, arguments);
    };
  }

  try {
    var origImgDesc = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src');
    if (origImgDesc && origImgDesc.set) {
      Object.defineProperty(HTMLImageElement.prototype, 'src', {
        configurable: true,
        get: origImgDesc.get,
        set: function (val) {
          if (typeof val === 'string') recordAsset(val);
          return origImgDesc.set.call(this, val);
        }
      });
    }
  } catch (_) {}

  function setInputVal(el, val) {
    if (!el) return;
    el.value = String(val);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function tryHandleDomAgeGate() {
    if (!document.body) return;
    var now = origDateNow();
    if (now - ageGateHandledAt < 3000) return;

    var bodyTxt = (document.body.innerText || '').toLowerCase();
    var looksLikeAgeGate = /(18\\+|over 18|18 or older|age verification|confirm your age|date of birth|birth\\s*date|maior de 18|data de nascimento|confirme sua idade|adult content|mature content)/i.test(bodyTxt);
    if (!looksLikeAgeGate) return;

    currentGamePhase = 'age_gate';
    if (!USER_BIRTH.isAdult) {
      ageGateHandledAt = now;
      currentHudSummary = 'Bloqueio +18 detectado (usuário menor ou idade não informada)';
      flushDiscoveries('Aviso +18 detectado: idade do usuário não confirmada como +18');
      return;
    }

    var filledAny = false;
    var inputs = document.querySelectorAll('input, select');
    for (var i = 0; i < inputs.length; i++) {
      var inp = inputs[i];
      var rect = inp.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) continue;
      var hint = ((inp.name || '') + ' ' + (inp.id || '') + ' ' + (inp.placeholder || '') + ' ' + (inp.getAttribute('aria-label') || '')).toLowerCase();
      var type = (inp.type || '').toLowerCase();

      if (type === 'date' && USER_BIRTH.iso) {
        setInputVal(inp, USER_BIRTH.iso);
        filledAny = true;
      } else if (type === 'checkbox' && /(18|age|confirm|adult|mature|agree|terms)/i.test(hint + ' ' + (inp.parentElement ? inp.parentElement.innerText : ''))) {
        if (!inp.checked) inp.click();
        filledAny = true;
      } else if (/(year|ano|yyyy)/i.test(hint) && USER_BIRTH.year) {
        setInputVal(inp, USER_BIRTH.year);
        filledAny = true;
      } else if (/(month|mes|mês|mm)/i.test(hint) && USER_BIRTH.month) {
        setInputVal(inp, inp.tagName === 'SELECT' ? String(USER_BIRTH.month) : String(USER_BIRTH.month).padStart(2, '0'));
        filledAny = true;
      } else if (/(day|dia|dd)/i.test(hint) && USER_BIRTH.day) {
        setInputVal(inp, inp.tagName === 'SELECT' ? String(USER_BIRTH.day) : String(USER_BIRTH.day).padStart(2, '0'));
        filledAny = true;
      } else if (/(age|idade)/i.test(hint) && USER_BIRTH.age) {
        setInputVal(inp, USER_BIRTH.age);
        filledAny = true;
      }
    }

    var btns = document.querySelectorAll('button, [role="button"], input[type="button"], input[type="submit"], a');
    for (var j = 0; j < btns.length; j++) {
      var btn = btns[j];
      var bRect = btn.getBoundingClientRect();
      if (bRect.width <= 0 || bRect.height <= 0) continue;
      var label = (btn.innerText || btn.value || '').trim();
      if (/(18\\+|over 18|i am 18|yes|confirm|continue|enter|proceed|sou maior|tenho 18|confirmar|entrar)/i.test(label)) {
        ageGateHandledAt = now;
        currentHudSummary = 'Confirmação +18 (' + USER_BIRTH.age + ' anos) aplicada';
        btn.click();
        flushDiscoveries('Confirmado +18 (' + USER_BIRTH.age + ' anos) usando data de nascimento');
        return;
      }
    }

    if (filledAny) {
      ageGateHandledAt = now;
      currentHudSummary = 'Data de nascimento preenchida no formulário +18';
      flushDiscoveries('Data de nascimento preenchida para verificação +18');
    }
  }

  function captureCanvasSnapshot(canvasEl) {
    if (!canvasEl || !canvasEl.width || !canvasEl.height) {
      return { dataUrl: null, pixelSig: 'nocanvas' };
    }
    try {
      var maxW = 512;
      var scale = Math.min(1, maxW / canvasEl.width);
      var w = Math.max(64, Math.round(canvasEl.width * scale));
      var h = Math.max(64, Math.round(canvasEl.height * scale));
      var thumb = document.createElement('canvas');
      thumb.width = w;
      thumb.height = h;
      var tctx = thumb.getContext('2d');
      if (!tctx) return { dataUrl: null, pixelSig: 'noctx' };
      tctx.drawImage(canvasEl, 0, 0, w, h);

      var sig = 'c';
      try {
        var sample = document.createElement('canvas');
        sample.width = 16;
        sample.height = 16;
        var sctx = sample.getContext('2d');
        if (sctx) {
          sctx.drawImage(thumb, 0, 0, 16, 16);
          var px = sctx.getImageData(0, 0, 16, 16).data;
          var sum = 0;
          var activeBins = 0;
          for (var i = 0; i < px.length; i += 4) {
            var lum = Math.round((px[i] + px[i + 1] + px[i + 2]) / 24);
            sum = (sum * 31 + lum) % 1000003;
            if (lum > 1) activeBins++;
          }
          sig = sum + ':' + activeBins;
        }
      } catch (_) {}

      var dataUrl = thumb.toDataURL('image/jpeg', 0.52);
      return {
        dataUrl: dataUrl && dataUrl.length < 220000 ? dataUrl : null,
        pixelSig: sig
      };
    } catch (_) {
      return { dataUrl: null, pixelSig: 'tainted' };
    }
  }

  function harvestVisibleDom() {
    if (!document.body) return { buttons: [], visibleTexts: [] };
    var buttons = [];
    var buttonEls = document.querySelectorAll('button, [role="button"], input[type="button"], input[type="submit"], a');
    for (var i = 0; i < buttonEls.length; i++) {
      var el = buttonEls[i];
      var rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) continue;
      var style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden') continue;
      var label = (el.innerText || el.value || el.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim();
      if (!label) continue;
      recordString(label, 'DOM botão/controle');
      buttons.push({
        index: i,
        label: label.slice(0, 80),
        disabled: Boolean(el.disabled),
        el: el
      });
    }

    var visibleTexts = [];
    var walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    var node;
    while ((node = walker.nextNode())) {
      if (!node.parentElement) continue;
      var tag = node.parentElement.tagName;
      if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT') continue;
      var st = window.getComputedStyle(node.parentElement);
      if (st.display === 'none' || st.visibility === 'hidden') continue;
      var txt = (node.nodeValue || '').replace(/\\s+/g, ' ').trim();
      if (txt.length >= 2) {
        recordString(txt, 'DOM texto em execução');
        if (visibleTexts.length < 18 && visibleTexts.indexOf(txt) === -1) {
          visibleTexts.push(txt.slice(0, 140));
        }
      }
    }

    return { buttons: buttons, visibleTexts: visibleTexts };
  }

  function dispatchKeyBurst(keyCodes, durationMs) {
    if (!Array.isArray(keyCodes) || keyCodes.length === 0) return;
    keyCodes.forEach(function (code) {
      var keyVal = code === 'Space' ? ' ' : code.replace(/^Key/, '');
      window.dispatchEvent(new KeyboardEvent('keydown', { code: code, key: keyVal, bubbles: true }));
      document.dispatchEvent(new KeyboardEvent('keydown', { code: code, key: keyVal, bubbles: true }));
    });
    origSetTimeout(function () {
      keyCodes.forEach(function (code) {
        var keyVal = code === 'Space' ? ' ' : code.replace(/^Key/, '');
        window.dispatchEvent(new KeyboardEvent('keyup', { code: code, key: keyVal, bubbles: true }));
        document.dispatchEvent(new KeyboardEvent('keyup', { code: code, key: keyVal, bubbles: true }));
      });
    }, durationMs || 220);
  }

  function clickCanvasAt(canvasEl, xRatio, yRatio) {
    if (!canvasEl) return;
    var rect = canvasEl.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    var cx = rect.left + rect.width * xRatio;
    var cy = rect.top + rect.height * yRatio;
    canvasEl.dispatchEvent(new MouseEvent('mousemove', { clientX: cx, clientY: cy, bubbles: true }));
    canvasEl.dispatchEvent(new MouseEvent('mousedown', { clientX: cx, clientY: cy, bubbles: true }));
    canvasEl.dispatchEvent(new MouseEvent('mouseup', { clientX: cx, clientY: cy, bubbles: true }));
    canvasEl.dispatchEvent(new MouseEvent('click', { clientX: cx, clientY: cy, bubbles: true }));
  }

  function flushDiscoveries(actionReason, forceStatus) {
    if (pendingStrings.length === 0 && pendingAssets.length === 0 && !actionReason && !forceStatus) return;
    var payload = {
      type: 'LUDOBR_EXPLORE_TICK',
      strings: pendingStrings.splice(0, pendingStrings.length),
      assets: pendingAssets.splice(0, pendingAssets.length),
      actionReason: actionReason || null,
      gamePhase: currentGamePhase,
      hudSummary: currentHudSummary,
      screenChanged: lastScreenChanged,
      unchangedStreak: unchangedStreak,
      totalDiscovered: discoveredStrings.size
    };
    window.parent.postMessage(payload, '*');
  }

  // Status-driven continuous gameplay loop (runs combat movement ONLY when gamePhase === 'playing')
  origSetInterval(function () {
    if (!active) return;
    tryHandleDomAgeGate();

    var canvas = document.querySelector('canvas');
    if (canvas && currentGamePhase === 'playing' && !IS_RENPY) {
      // Sustained real combat sweeps instead of menu-breaking random spam
      tacticalSweepStep++;
      var keysToRun = lastTacticalKeys;
      if (!Array.isArray(keysToRun) || keysToRun.length === 0 || tacticalSweepStep % 3 === 0) {
        keysToRun = tacticalSweepStep % 6 < 3 ? ['ArrowLeft', 'Space'] : ['ArrowRight', 'Space'];
      }
      dispatchKeyBurst(keysToRun, 340);
    }

    harvestVisibleDom();
    if (pendingStrings.length > 0 || pendingAssets.length > 0) {
      flushDiscoveries(null, false);
    }
  }, 420);

  // Continuous Status Verification + Strategic AI Decision Loop (~1.05s)
  origSetInterval(function () {
    if (!active || stepBusy) return;
    stepBusy = true;

    var domSnap = harvestVisibleDom();
    var canvasEl = document.querySelector('canvas');
    var snap = canvasEl ? captureCanvasSnapshot(canvasEl) : { dataUrl: null, pixelSig: 'nocanvas' };
    var domSig = domSnap.buttons.map(function (b) { return b.label; }).join('|') + '||' + domSnap.visibleTexts.slice(0, 8).join('|') + '||' + canvasBuffer.slice(-6).join('|');
    var combinedSig = snap.pixelSig + '##' + domSig;

    var screenChanged = lastScreenSig === '' ? true : combinedSig !== lastScreenSig;
    lastScreenSig = combinedSig;
    lastScreenChanged = screenChanged;
    if (screenChanged) {
      unchangedStreak = 0;
    } else {
      unchangedStreak += 1;
    }

    var obs = {
      title: document.title || '',
      buttons: domSnap.buttons.map(function (b) {
        return { index: b.index, label: b.label, disabled: b.disabled };
      }),
      visibleTexts: domSnap.visibleTexts,
      canvasTexts: canvasBuffer.slice(-16),
      hasCanvas: Boolean(canvasEl),
      recentActions: recentActions.slice(-8),
      visitedLabels: visitedLabels.slice(-12),
      lastPhase: currentGamePhase,
      screenChanged: screenChanged,
      unchangedStreak: unchangedStreak,
      screenshotDataUrl: snap.dataUrl
    };

    var fetcher = origFetch || window.fetch;
    fetcher('/api/sessions/' + encodeURIComponent(SESSION_ID) + '/ai-explore-step', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(obs)
    })
      .then(function (r) { return r.json(); })
      .then(function (decision) {
        if (!active || !decision) return;

        if (decision.gamePhase) currentGamePhase = decision.gamePhase;
        if (decision.hudSummary) currentHudSummary = decision.hudSummary;

        if (decision.actionType === 'click_button' && decision.buttonIndex >= 0) {
          var targetBtn = null;
          for (var i = 0; i < domSnap.buttons.length; i++) {
            if (domSnap.buttons[i].index === decision.buttonIndex) {
              targetBtn = domSnap.buttons[i];
              break;
            }
          }
          if (targetBtn && targetBtn.el) {
            if (visitedLabels.indexOf(targetBtn.label) === -1) {
              visitedLabels.push(targetBtn.label);
              if (visitedLabels.length > 24) visitedLabels.shift();
            }
            targetBtn.el.click();
          }
        } else if (decision.actionType === 'click_canvas' && canvasEl) {
          clickCanvasAt(canvasEl, decision.canvasXRatio || 0.5, decision.canvasYRatio || 0.5);
        } else if (decision.actionType === 'keyboard_play') {
          var keys = Array.isArray(decision.keys) && decision.keys.length > 0 ? decision.keys : ['Space'];
          if (currentGamePhase === 'playing') {
            lastTacticalKeys = keys;
          }
          dispatchKeyBurst(keys, decision.holdMs || 500);
        }

        if (decision.reason) {
          var summaryTag = '[' + currentGamePhase + '] ' + decision.reason + (screenChanged ? ' (tela avançou)' : ' (verificando)');
          recentActions.push(summaryTag);
          if (recentActions.length > 12) recentActions.shift();
          flushDiscoveries(decision.reason, true);
        } else {
          flushDiscoveries(null, true);
        }
      })
      .catch(function () {})
      .finally(function () {
        stepBusy = false;
      });
  }, 1050);

  window.addEventListener('message', function (ev) {
    if (!ev || !ev.data) return;
    if (ev.data.type === 'LUDOBR_SET_SPEED') {
      var nextSpeed = Number(ev.data.multiplier);
      if (nextSpeed >= 1 && nextSpeed <= 8) {
        syncClocks();
        SPEED = nextSpeed;
      }
    } else if (ev.data.type === 'LUDOBR_STOP_EXPLORE') {
      active = false;
      harvestVisibleDom();
      flushDiscoveries('Exploração com status verificado concluída', true);
    }
  });
})();
`;
}
