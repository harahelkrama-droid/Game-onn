import { useCallback, useEffect, useRef, useState } from 'react';
import { Bot, CheckCircle2, FastForward, Gauge, Loader2 } from 'lucide-react';

export interface DiscoveredRuntimeString {
  text: string;
  source: string;
}

interface AiExplorerStageProps {
  sessionId: string;
  gameTitle: string;
  userAge?: number;
  durationSeconds?: number;
  onComplete: (discoveredStrings: DiscoveredRuntimeString[]) => void;
}

const SPEED_OPTIONS = [1, 2, 4, 8] as const;
type SpeedOption = (typeof SPEED_OPTIONS)[number];

type GamePhase =
  | 'loading'
  | 'age_gate'
  | 'main_menu'
  | 'playing'
  | 'dialogue'
  | 'choice_menu'
  | 'shop'
  | 'paused'
  | 'game_over';

const PHASE_LABELS: Record<GamePhase, string> = {
  loading: 'Carregando jogo',
  age_gate: 'Verificação de idade (+18)',
  main_menu: 'Menu inicial',
  playing: 'Jogando partida ativa',
  dialogue: 'Avançando diálogo',
  choice_menu: 'Escolhendo caminho',
  shop: 'Loja e melhorias',
  paused: 'Jogo pausado',
  game_over: 'Fim de partida (reiniciando)',
};

function formatClock(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function AiExplorerStage({
  sessionId,
  gameTitle,
  userAge,
  durationSeconds = 600,
  onComplete,
}: AiExplorerStageProps) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const stringsMapRef = useRef<Map<string, DiscoveredRuntimeString>>(new Map());
  const assetsSetRef = useRef<Set<string>>(new Set());
  const finishedRef = useRef(false);
  const speedRef = useRef<SpeedOption>(4);

  const [speedMultiplier, setSpeedMultiplier] = useState<SpeedOption>(4);
  const [simulatedElapsedMs, setSimulatedElapsedMs] = useState(0);
  const [discoveredCount, setDiscoveredCount] = useState(0);
  const [assetsCount, setAssetsCount] = useState(0);
  const [actionsCount, setActionsCount] = useState(0);
  const [verifiedPhase, setVerifiedPhase] = useState<GamePhase>('loading');
  const [hudSummary, setHudSummary] = useState('Aguardando carregamento e leitura inicial da tela...');
  const [screenProgressing, setScreenProgressing] = useState(true);
  const [unchangedStreak, setUnchangedStreak] = useState(0);
  const [actionLogs, setActionLogs] = useState<Array<{ time: string; phase: string; text: string }>>([
    {
      time: '00:00',
      phase: 'Carregando',
      text: 'IA iniciada em modo acelerado (4x): verificando status inicial do jogo antes de agir.',
    },
  ]);

  const totalMs = durationSeconds * 1000;

  const finalizeExploration = useCallback(() => {
    if (finishedRef.current) return;
    finishedRef.current = true;
    iframeRef.current?.contentWindow?.postMessage({ type: 'LUDOBR_STOP_EXPLORE' }, '*');
    setSimulatedElapsedMs(totalMs);
    const collected = Array.from(stringsMapRef.current.values());
    setTimeout(() => {
      onComplete(collected);
    }, 250);
  }, [onComplete, totalMs]);

  const handleSpeedChange = (nextSpeed: SpeedOption) => {
    speedRef.current = nextSpeed;
    setSpeedMultiplier(nextSpeed);
    iframeRef.current?.contentWindow?.postMessage(
      { type: 'LUDOBR_SET_SPEED', multiplier: nextSpeed },
      '*'
    );
  };

  useEffect(() => {
    finishedRef.current = false;
    stringsMapRef.current.clear();
    assetsSetRef.current.clear();
    setSimulatedElapsedMs(0);
    setDiscoveredCount(0);
    setAssetsCount(0);
    setActionsCount(0);
    setVerifiedPhase('loading');
    setHudSummary('Aguardando carregamento e leitura inicial da tela...');
    setScreenProgressing(true);
    setUnchangedStreak(0);

    let lastTick = Date.now();
    let accSimMs = 0;

    const timer = window.setInterval(() => {
      const now = Date.now();
      const realDelta = Math.max(0, now - lastTick);
      lastTick = now;
      accSimMs = Math.min(totalMs, accSimMs + realDelta * speedRef.current);
      setSimulatedElapsedMs(accSimMs);

      if (accSimMs >= totalMs) {
        window.clearInterval(timer);
        finalizeExploration();
      }
    }, 150);

    return () => window.clearInterval(timer);
  }, [sessionId, totalMs, finalizeExploration]);

  useEffect(() => {
    const startTime = Date.now();
    const onMessage = (ev: MessageEvent) => {
      if (!ev.data || ev.data.type !== 'LUDOBR_EXPLORE_TICK') return;

      if (Array.isArray(ev.data.strings)) {
        for (const item of ev.data.strings) {
          if (item && typeof item.text === 'string' && !stringsMapRef.current.has(item.text)) {
            stringsMapRef.current.set(item.text, {
              text: item.text,
              source: typeof item.source === 'string' ? item.source : 'IA em execução',
            });
          }
        }
        setDiscoveredCount(stringsMapRef.current.size);
      }

      if (Array.isArray(ev.data.assets)) {
        for (const a of ev.data.assets) {
          if (typeof a === 'string') assetsSetRef.current.add(a);
        }
        setAssetsCount(assetsSetRef.current.size);
      }

      let activePhaseLabel = 'Jogando';
      if (typeof ev.data.gamePhase === 'string' && ev.data.gamePhase in PHASE_LABELS) {
        const phase = ev.data.gamePhase as GamePhase;
        setVerifiedPhase(phase);
        activePhaseLabel = PHASE_LABELS[phase];
      }

      if (typeof ev.data.hudSummary === 'string' && ev.data.hudSummary.trim()) {
        setHudSummary(ev.data.hudSummary.trim());
      }

      if (typeof ev.data.screenChanged === 'boolean') {
        setScreenProgressing(ev.data.screenChanged);
      }

      if (typeof ev.data.unchangedStreak === 'number') {
        setUnchangedStreak(ev.data.unchangedStreak);
      }

      if (typeof ev.data.actionReason === 'string' && ev.data.actionReason.trim()) {
        const stamp = formatClock((Date.now() - startTime) / 1000);
        setActionsCount((c) => c + 1);
        setActionLogs((prev) => [
          { time: stamp, phase: activePhaseLabel, text: ev.data.actionReason },
          ...prev.slice(0, 7),
        ]);
      }
    };

    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [sessionId]);

  const percent = Math.min(100, Math.round((simulatedElapsedMs / totalMs) * 100));
  const simElapsedSecs = Math.floor(simulatedElapsedMs / 1000);
  const simRemainingSecs = Math.max(0, durationSeconds - simElapsedSecs);
  const realRemainingSecs = Math.ceil(simRemainingSecs / speedMultiplier);

  const progressionLabel =
    verifiedPhase === 'loading'
      ? 'Aguardando tela inicial'
      : screenProgressing
      ? 'Tela avançando'
      : unchangedStreak >= 2
      ? 'Alternando estratégia para avançar'
      : 'Confirmando resposta da tela';

  return (
    <section className="rounded-xl border border-slate-800 bg-[#121826] overflow-hidden">
      <div className="border-b border-slate-800 p-5 space-y-4">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-xs font-medium text-emerald-400">
              <Bot className="h-4 w-4" />
              <span>
                Etapa 1 de 2 · IA verificando status e jogando em {speedMultiplier}x acelerado
              </span>
            </div>
            <h2 className="font-display text-xl font-bold text-slate-50">
              Carregando e jogando "{gameTitle}"
            </h2>
            <p className="text-xs text-slate-400">
              A IA verifica continuamente a fase atual do jogo, lê o HUD (vida, pontos, ondas e escolhas), confirma se a tela avançou e joga estrategicamente até completar o equivalente a 10 minutos (100%).
              {typeof userAge === 'number' && (
                <span className="ml-1.5 text-slate-300">
                  · Verificação de idade:{' '}
                  {userAge >= 18
                    ? `${userAge} anos (+18 automático ativo)`
                    : `${userAge} anos (bloqueio +18 ativo)`}
                </span>
              )}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <div
              role="group"
              aria-label="Velocidade da aceleração do jogo"
              className="flex items-center gap-1 rounded-lg border border-slate-800 bg-[#0B0F17] p-1"
            >
              <span className="inline-flex items-center gap-1 px-2 text-[11px] font-medium text-slate-400">
                <Gauge className="h-3.5 w-3.5 text-emerald-400" />
                <span>Velocidade</span>
              </span>
              {SPEED_OPTIONS.map((opt) => (
                <button
                  key={opt}
                  type="button"
                  onClick={() => handleSpeedChange(opt)}
                  className={`rounded-md px-2.5 py-1 text-xs font-mono font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                    speedMultiplier === opt
                      ? 'bg-emerald-600 text-white'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {opt}x
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={finalizeExploration}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-800 px-4 py-2 text-xs font-semibold text-slate-100 hover:bg-slate-700 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <FastForward className="h-3.5 w-3.5" />
              <span>Concluir em 100% e Traduzir Agora</span>
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 rounded-lg border border-slate-800 bg-[#0B0F17] px-4 py-3 text-xs">
          <div className="flex flex-wrap items-center gap-2 text-slate-200">
            <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
            <span className="font-semibold text-slate-100">Status verificado:</span>
            <span className="font-medium text-emerald-400">{PHASE_LABELS[verifiedPhase]}</span>
            <span aria-hidden="true" className="text-slate-600">·</span>
            <span className="text-slate-300 font-mono tabular-nums">{hudSummary}</span>
          </div>
          <span className="text-slate-400 tabular-nums">{progressionLabel}</span>
        </div>

        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2 text-slate-300 font-medium">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-400" />
              <span>Progresso acelerado do jogo ({speedMultiplier}x)</span>
            </div>
            <div className="flex items-center gap-3 font-mono tabular-nums">
              <span className="text-slate-400">
                Jogo: {formatClock(simElapsedSecs)} / {formatClock(durationSeconds)} · Restam{' '}
                {formatClock(realRemainingSecs)} reais
              </span>
              <span className="text-sm font-bold text-emerald-400">{percent}%</span>
            </div>
          </div>

          <div
            role="progressbar"
            aria-valuenow={percent}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label="Progresso da exploração pela IA"
            className="h-2.5 w-full overflow-hidden rounded-full bg-[#0B0F17] border border-slate-800"
          >
            <div
              className="h-full bg-emerald-500 transition-all duration-150"
              style={{ width: `${percent}%` }}
            />
          </div>
        </div>

        <div className="grid grid-cols-2 gap-4 border-t border-slate-800/80 pt-4 sm:grid-cols-4">
          <div>
            <div className="text-xs text-slate-400">Progresso Atual</div>
            <div className="mt-1 font-mono text-lg font-semibold text-emerald-400 tabular-nums">
              {percent}%
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-400">Jogadas Verificadas</div>
            <div className="mt-1 font-mono text-lg font-semibold text-slate-100 tabular-nums">
              {actionsCount}
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-400">Textos Capturados ao Vivo</div>
            <div className="mt-1 font-mono text-lg font-semibold text-slate-100 tabular-nums">
              {discoveredCount}
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-400">Requisições / Recursos</div>
            <div className="mt-1 font-mono text-lg font-semibold text-slate-100 tabular-nums">
              {assetsCount}
            </div>
          </div>
        </div>
      </div>

      {/* Execução oculta e acelerada em segundo plano para verificar status, jogar de verdade e carregar recursos */}
      <iframe
        ref={iframeRef}
        aria-hidden="true"
        tabIndex={-1}
        title={`Execução acelerada em segundo plano: ${gameTitle}`}
        src={`/play/${sessionId}/?mode=explore&speed=4`}
        className="fixed -left-[9999px] top-0 h-[640px] w-[1024px] border-0 opacity-0 pointer-events-none"
        sandbox="allow-scripts allow-same-origin allow-forms"
      />

      <div className="p-5 bg-[#0E131F] space-y-3">
        <div className="flex items-center justify-between text-xs">
          <span className="font-semibold text-slate-200">
            Registro em tempo real da IA (status verificado e jogadas táticas)
          </span>
          <span className="text-slate-400">
            A tradução PT-BR inicia automaticamente ao atingir 100%
          </span>
        </div>

        <ul className="divide-y divide-slate-800/70 text-xs">
          {actionLogs.map((log, i) => (
            <li key={`${log.time}-${i}`} className="flex items-start gap-3 py-2.5">
              <span className="font-mono text-[11px] text-slate-500 tabular-nums shrink-0 pt-0.5">
                {log.time}
              </span>
              <span className="text-slate-400 shrink-0 pt-0.5 font-medium">
                {log.phase} ·
              </span>
              <span className="text-slate-300 leading-relaxed">{log.text}</span>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
