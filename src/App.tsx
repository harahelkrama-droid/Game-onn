import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  Calendar,
  Check,
  CheckCircle2,
  Download,
  FileArchive,
  FolderCheck,
  Globe,
  Languages,
  Loader2,
  Play,
  RefreshCw,
} from 'lucide-react';
import { AiExplorerStage, type DiscoveredRuntimeString } from './components/AiExplorerStage';
import { GameGallery } from './components/GameGallery';
import { GamePlayArena } from './components/GamePlayArena';
import { LocalizationTable } from './components/LocalizationTable';
import { PackageManifest } from './components/PackageManifest';
import { TopBar } from './components/TopBar';
import {
  GAME_GENRES,
  type AppSection,
  type ApprovedGameManifest,
  type GameGenre,
  type GameSessionView,
  type SampleGameInfo,
  type WorkspaceTab,
} from './types';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function computeAgeFromIso(iso: string): number | null {
  const m = iso.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const now = new Date();
  if (y < 1900 || y > now.getFullYear()) return null;
  let age = now.getFullYear() - y;
  if (now.getMonth() + 1 < mo || (now.getMonth() + 1 === mo && now.getDate() < d)) {
    age--;
  }
  return age >= 0 && age <= 130 ? age : null;
}

export default function App() {
  const [section, setSection] = useState<AppSection>('translator');
  const [urlInput, setUrlInput] = useState('');
  const [birthDate, setBirthDate] = useState<string>(() => {
    try {
      return window.localStorage.getItem('ludobr_birth_date') || '';
    } catch {
      return '';
    }
  });
  const [samples, setSamples] = useState<SampleGameInfo[]>([]);
  const [galleryGames, setGalleryGames] = useState<ApprovedGameManifest[]>([]);
  const [session, setSession] = useState<GameSessionView | null>(null);
  const [selectedGenre, setSelectedGenre] = useState<GameGenre>('Arcade / Ação');
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('translations');
  const [isExtracting, setIsExtracting] = useState(false);
  const [isExploring, setIsExploring] = useState(false);
  const [isTranslating, setIsTranslating] = useState(false);
  const [isApproving, setIsApproving] = useState(false);
  const [approvedBanner, setApprovedBanner] = useState<ApprovedGameManifest | null>(null);
  const [translationProgress, setTranslationProgress] = useState({ completed: 0, total: 0 });
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [playRefreshToken, setPlayRefreshToken] = useState(0);

  const urlInputRef = useRef<HTMLInputElement | null>(null);
  const eventSourceRef = useRef<EventSource | null>(null);

  const refreshGallery = useCallback(async () => {
    try {
      const res = await fetch('/api/gallery');
      const data = await res.json();
      if (Array.isArray(data.games)) {
        setGalleryGames(data.games);
      }
    } catch {
      // Ignore transient fetch failure
    }
  }, []);

  useEffect(() => {
    fetch('/api/samples')
      .then((r) => r.json())
      .then((data) => {
        if (Array.isArray(data.samples)) setSamples(data.samples);
      })
      .catch(() => {});

    refreshGallery();

    return () => {
      eventSourceRef.current?.close();
    };
  }, [refreshGallery]);

  const startTranslationStream = (sessionId: string) => {
    eventSourceRef.current?.close();
    setIsTranslating(true);
    setErrorMsg(null);

    const es = new EventSource(`/api/sessions/${sessionId}/translate-stream`);
    eventSourceRef.current = es;

    es.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data) as {
          type: 'start' | 'batch' | 'complete' | 'error';
          total: number;
          completed: number;
          items?: Array<{ id: string; translated: string }>;
          message?: string;
        };

        if (data.type === 'start') {
          setTranslationProgress({ completed: 0, total: data.total });
          setSession((prev) => (prev ? { ...prev, status: 'translating' } : prev));
        } else if (data.type === 'batch' && data.items) {
          setTranslationProgress({ completed: data.completed, total: data.total });
          const updateMap = new Map(data.items.map((i) => [i.id, i.translated]));
          setSession((prev) => {
            if (!prev) return prev;
            const nextEntries = prev.entries.map((entry) =>
              updateMap.has(entry.id)
                ? { ...entry, translated: updateMap.get(entry.id)!, status: 'translated' as const }
                : entry
            );
            return {
              ...prev,
              entries: nextEntries,
              stats: {
                ...prev.stats,
                translatedCount: nextEntries.filter(
                  (e) => e.status === 'translated' || e.status === 'edited'
                ).length,
              },
            };
          });
        } else if (data.type === 'complete') {
          setTranslationProgress({ completed: data.total, total: data.total });
          setIsTranslating(false);
          setSession((prev) => (prev ? { ...prev, status: 'ready', ptBrInjected: true } : prev));
          setPlayRefreshToken((t) => t + 1);
          es.close();
        } else if (data.type === 'error') {
          setIsTranslating(false);
          setErrorMsg(data.message || 'Erro durante a tradução em tempo real.');
          setSession((prev) => (prev ? { ...prev, status: 'error' } : prev));
          es.close();
        }
      } catch {
        // Ignore malformed SSE frame
      }
    };

    es.onerror = () => {
      setIsTranslating(false);
      es.close();
    };
  };

  const handleExtractAndTranslate = async (targetUrl: string) => {
    const clean = targetUrl.trim();
    if (!clean) {
      setErrorMsg('Cole a URL do site ou link direto do jogo para começar.');
      urlInputRef.current?.focus();
      return;
    }

    eventSourceRef.current?.close();
    setErrorMsg(null);
    setApprovedBanner(null);
    setIsExtracting(true);
    setIsExploring(false);
    setIsTranslating(false);
    setTranslationProgress({ completed: 0, total: 0 });
    setActiveTab('translations');

    try {
      const res = await fetch('/api/extract', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: clean, birthDate: birthDate || undefined }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Não foi possível extrair o jogo desta URL.');
      }

      const extracted = data.session as GameSessionView;
      setSession({ ...extracted, status: 'exploring' });
      setSelectedGenre(extracted.genre || 'Arcade / Ação');
      setIsExtracting(false);
      setIsExploring(true);
    } catch (err) {
      setIsExtracting(false);
      setErrorMsg(err instanceof Error ? err.message : 'Erro ao acessar a URL informada.');
    }
  };

  const handleExplorationComplete = async (discoveredStrings: DiscoveredRuntimeString[]) => {
    if (!session) return;
    setIsExploring(false);

    try {
      if (discoveredStrings.length > 0) {
        const res = await fetch(`/api/sessions/${session.id}/discoveries`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ strings: discoveredStrings }),
        });
        if (res.ok) {
          const data = await res.json();
          if (data.session) {
            setSession(data.session as GameSessionView);
          }
        }
      } else {
        const res = await fetch(`/api/sessions/${session.id}`);
        if (res.ok) {
          const data = await res.json();
          if (data.session) setSession(data.session as GameSessionView);
        }
      }
    } catch {
      // Proceed to translation even if runtime merge had a transient error
    }

    startTranslationStream(session.id);
  };

  const handleUpdateEntry = async (
    entryId: string,
    translated: string,
    status: 'edited' | 'skipped' | 'translated'
  ) => {
    if (!session) return;
    const res = await fetch(`/api/sessions/${session.id}/entries/${entryId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ translated, status }),
    });
    if (!res.ok) return;
    const data = await res.json();
    setSession((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        stats: data.stats,
        entries: prev.entries.map((e) => (e.id === entryId ? data.entry : e)),
      };
    });
    setPlayRefreshToken((t) => t + 1);
  };

  const handleApproveAndSave = async () => {
    if (!session) return;
    setIsApproving(true);
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/sessions/${session.id}/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          genre: selectedGenre,
          title: session.title,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Erro ao salvar jogo na galeria.');
      }
      setApprovedBanner(data.manifest as ApprovedGameManifest);
      if (data.session) {
        setSession(data.session as GameSessionView);
      }
      await refreshGallery();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Falha ao aprovar o jogo.');
    } finally {
      setIsApproving(false);
    }
  };

  const handleDeleteGalleryGame = async (slug: string) => {
    await fetch(`/api/gallery/${slug}`, { method: 'DELETE' });
    await refreshGallery();
  };

  const handleDownloadZip = () => {
    if (!session) return;
    const link = document.createElement('a');
    link.href = `/api/sessions/${session.id}/download`;
    link.download = '';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const handleResetToUrl = () => {
    setSection('translator');
    setTimeout(() => {
      urlInputRef.current?.focus();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }, 30);
  };

  const isReady = session?.status === 'ready';
  const progressPercent =
    translationProgress.total > 0
      ? Math.round((translationProgress.completed / translationProgress.total) * 100)
      : session?.status === 'ready'
      ? 100
      : 0;

  return (
    <div id="topo" className="min-h-screen bg-[#0B0F17] text-slate-100 flex flex-col">
      <TopBar
        section={section}
        onSelectSection={setSection}
        hasSession={Boolean(session)}
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        onResetToUrl={handleResetToUrl}
        galleryCount={galleryGames.length}
      />

      <main className="mx-auto w-full max-w-[1240px] flex-1 px-6 py-10 space-y-8">
        {section === 'gallery' ? (
          <GameGallery
            games={galleryGames}
            onRefresh={refreshGallery}
            onGoToTranslator={handleResetToUrl}
            onDeleteGame={handleDeleteGalleryGame}
          />
        ) : (
          <>
            <section className="space-y-6">
              <div className="max-w-3xl space-y-3">
                <h1
                  className="font-display font-bold tracking-tight text-slate-50 leading-[1.12]"
                  style={{ fontSize: 'clamp(1.95rem, 3.4vw, 2.9rem)', textWrap: 'balance' }}
                >
                  Baixe, traduza para PT-BR e salve jogos no navegador
                </h1>
                <p className="text-[15px] leading-relaxed text-slate-400 max-w-2xl">
                  Cole o link do site ou do jogo. O LudoBR localiza o link executável, joga em segundo plano por 10 minutos com IA para carregar tudo, traduz para PT-BR com compatibilidade, libera para você testar e salva os aprovados na sua galeria.
                </p>
              </div>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  handleExtractAndTranslate(urlInput);
                }}
                className="rounded-xl border border-slate-800 bg-[#121826] p-4"
              >
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
                  <div className="relative flex-1">
                    <Globe className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
                    <input
                      ref={urlInputRef}
                      type="text"
                      value={urlInput}
                      onChange={(e) => setUrlInput(e.target.value)}
                      placeholder="https://site-do-jogo.com/pagina-ou-index.html"
                      aria-label="URL do site ou do jogo de navegador"
                      className="w-full rounded-lg border border-slate-800 bg-[#0B0F17] py-3 pl-10 pr-4 font-mono text-sm text-slate-100 placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none"
                    />
                  </div>

                  <button
                    type="submit"
                    disabled={isExtracting || isExploring || isTranslating}
                    className="inline-flex items-center justify-center gap-2 rounded-lg bg-emerald-600 px-6 py-3 text-sm font-semibold text-white hover:bg-emerald-500 disabled:opacity-60 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
                  >
                    {isExtracting ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" />
                        <span>Localizando jogo...</span>
                      </>
                    ) : isExploring ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" />
                        <span>IA jogando (0–100%)...</span>
                      </>
                    ) : isTranslating ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" />
                        <span>Traduzindo PT-BR...</span>
                      </>
                    ) : (
                      <>
                        <span>Extrair e Traduzir</span>
                        <ArrowRight className="h-4 w-4" />
                      </>
                    )}
                  </button>
                </div>

                <div className="mt-3 flex flex-wrap items-center gap-3 border-t border-slate-800/70 pt-3">
                  <label
                    htmlFor="ludobr-birth-date"
                    className="inline-flex items-center gap-2 text-xs font-medium text-slate-300"
                  >
                    <Calendar className="h-3.5 w-3.5 text-slate-400" />
                    <span>Data de nascimento (para jogos +18):</span>
                  </label>
                  <input
                    id="ludobr-birth-date"
                    type="date"
                    value={birthDate}
                    max={new Date().toISOString().slice(0, 10)}
                    onChange={(e) => {
                      const val = e.target.value;
                      setBirthDate(val);
                      try {
                        window.localStorage.setItem('ludobr_birth_date', val);
                      } catch {
                        // ignore storage quota errors
                      }
                    }}
                    className="rounded-lg border border-slate-800 bg-[#0B0F17] px-3 py-1.5 font-mono text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
                  />
                  {(() => {
                    const age = computeAgeFromIso(birthDate);
                    if (age === null) {
                      return (
                        <span className="text-xs text-slate-400">
                          Se um jogo pedir confirmação de idade (+18), a IA usará sua data para confirmar.
                        </span>
                      );
                    }
                    if (age >= 18) {
                      return (
                        <span className="text-xs font-medium text-emerald-400 tabular-nums">
                          {age} anos · Confirmação +18 habilitada para a IA
                        </span>
                      );
                    }
                    return (
                      <span className="text-xs font-medium text-amber-400 tabular-nums">
                        {age} anos · Menor de 18 (telas +18 não serão confirmadas)
                      </span>
                    );
                  })()}
                </div>

                {samples.length > 0 && (
                  <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-slate-400">
                    <span>Ou carregue um jogo em inglês para testar agora:</span>
                    {samples.map((sample, idx) => (
                      <span key={sample.url} className="inline-flex items-center gap-3">
                        {idx > 0 && (
                          <span aria-hidden="true" className="text-slate-600">
                            ·
                          </span>
                        )}
                        <button
                          type="button"
                          disabled={isExtracting || isExploring || isTranslating}
                          onClick={() => {
                            setUrlInput(sample.url);
                            handleExtractAndTranslate(sample.url);
                          }}
                          className="font-medium text-emerald-400 hover:text-emerald-300 hover:underline underline-offset-4 disabled:opacity-50 cursor-pointer"
                        >
                          {sample.label} ({sample.genre})
                        </button>
                      </span>
                    ))}
                  </div>
                )}
              </form>

              {errorMsg && (
                <div
                  role="alert"
                  className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-red-900/70 bg-red-950/30 px-4 py-3 text-sm text-red-200"
                >
                  <div className="flex items-center gap-2.5">
                    <AlertCircle className="h-4 w-4 shrink-0 text-red-400" />
                    <span>{errorMsg}</span>
                  </div>
                  {session && (
                    <button
                      type="button"
                      onClick={() => startTranslationStream(session.id)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-red-800 bg-red-950/60 px-3 py-1.5 text-xs font-medium text-red-100 hover:bg-red-900/60 cursor-pointer whitespace-nowrap shrink-0"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      <span>Tentar tradução novamente</span>
                    </button>
                  )}
                </div>
              )}
            </section>

            {!session && !isExtracting && (
              <section className="grid grid-cols-1 gap-4 md:grid-cols-3 border-t border-slate-800/80 pt-8">
                <div className="rounded-xl border border-slate-800 bg-[#121826] p-5 space-y-2">
                  <div className="text-xs font-medium text-emerald-400">
                    01. Link executável + IA acelerada
                  </div>
                  <h2 className="font-display text-base font-semibold text-slate-100">
                    Identifica menus e acelera de 0% a 100%
                  </h2>
                  <p className="text-xs leading-relaxed text-slate-400">
                    Encontra o executável do jogo e a IA enxerga a tela, seleciona opções no menu, testa o gameplay e acelera o relógio do jogo (4x–8x) para carregar tudo mais rápido.
                  </p>
                </div>

                <div className="rounded-xl border border-slate-800 bg-[#121826] p-5 space-y-2">
                  <div className="text-xs font-medium text-emerald-400">
                    02. Tradução PT-BR compatível
                  </div>
                  <h2 className="font-display text-base font-semibold text-slate-100">
                    Testar ao vivo ou baixar ZIP
                  </h2>
                  <p className="text-xs leading-relaxed text-slate-400">
                    Ao chegar em 100%, traduz tudo para PT-BR com runtime para Canvas, DOM, JSON e jogos Ren'Py Web (.rpy/.rpyc/game.zip) e libera o teste ou ZIP.
                  </p>
                </div>

                <div className="rounded-xl border border-slate-800 bg-[#121826] p-5 space-y-2">
                  <div className="text-xs font-medium text-emerald-400">
                    03. Aprovar na Galeria
                  </div>
                  <h2 className="font-display text-base font-semibold text-slate-100">
                    Pasta própria por tipo de jogo
                  </h2>
                  <p className="text-xs leading-relaxed text-slate-400">
                    Se o teste funcionar bem, aprove o jogo para salvá-lo em sua própria pasta e jogar depois separado na Galeria filtrando por gênero.
                  </p>
                </div>
              </section>
            )}

            {isExtracting && (
              <section className="rounded-xl border border-slate-800 bg-[#121826] p-8 space-y-4">
                <div className="flex items-center gap-3 text-sm font-medium text-slate-200">
                  <Loader2 className="h-4 w-4 animate-spin text-emerald-400" />
                  <span>
                    Localizando link executável do jogo no navegador e extraindo arquivos iniciais...
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
                  {[1, 2, 3, 4].map((i) => (
                    <div key={i} className="h-16 animate-pulse rounded-lg bg-slate-800/60" />
                  ))}
                </div>
              </section>
            )}

            {session && !isExtracting && isExploring && (
              <AiExplorerStage
                sessionId={session.id}
                gameTitle={session.title}
                userAge={session.userAge}
                durationSeconds={600}
                onComplete={handleExplorationComplete}
              />
            )}

            {session && !isExtracting && !isExploring && (
              <section className="space-y-6 border-t border-slate-800/80 pt-8">
                <div className="rounded-xl border border-slate-800 bg-[#121826] p-5 space-y-5">
                  <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
                    <div className="space-y-1.5 min-w-0">
                      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
                        <span>{session.engineDetected}</span>
                        <span aria-hidden="true">·</span>
                        <span>
                          {session.hasNativePtBr
                            ? 'PT-BR nativo detectado e aprimorado'
                            : 'PT-BR adicionado por compatibilidade automática'}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="inline-flex items-center gap-1.5 font-medium text-slate-200">
                          {isTranslating ? (
                            <>
                              <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-400" />
                              <span>Traduzindo em tempo real ({progressPercent}%)</span>
                            </>
                          ) : isReady ? (
                            <>
                              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                              <span>Pronto para testar, baixar ou aprovar</span>
                            </>
                          ) : (
                            <span>Extraído</span>
                          )}
                        </span>
                      </div>
                      <h2 className="font-display text-xl font-bold text-slate-50 truncate">
                        {session.title}
                      </h2>
                      {session.executableUrl !== session.sourceUrl && (
                        <div className="text-xs text-slate-400 font-mono truncate">
                          Link executável detectado: {session.executableUrl}
                        </div>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-3 shrink-0">
                      <button
                        type="button"
                        disabled={!isReady}
                        onClick={() => setActiveTab('playtest')}
                        className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-emerald-500 disabled:opacity-45 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
                      >
                        <Play className="h-4 w-4" />
                        <span>Testar Jogo</span>
                      </button>

                      <button
                        type="button"
                        disabled={!isReady}
                        onClick={handleDownloadZip}
                        className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-800 px-5 py-2.5 text-sm font-semibold text-slate-100 hover:bg-slate-700 disabled:opacity-45 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
                      >
                        <Download className="h-4 w-4" />
                        <span>Baixar ZIP</span>
                      </button>
                    </div>
                  </div>

                  {isReady && (
                    <div className="flex flex-col gap-3 rounded-lg border border-slate-800 bg-[#0B0F17] p-4 sm:flex-row sm:items-center sm:justify-between">
                      <div className="space-y-0.5">
                        <div className="text-xs font-semibold text-slate-200">
                          Funcionou no teste? Aprove para salvar na Galeria de Jogos
                        </div>
                        <div className="text-xs text-slate-400">
                          Salva uma cópia traduzida em pasta própria no servidor para você jogar separado quando quiser.
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        <select
                          aria-label="Tipo do jogo"
                          value={selectedGenre}
                          onChange={(e) => setSelectedGenre(e.target.value as GameGenre)}
                          className="rounded-lg border border-slate-700 bg-[#121826] px-3 py-2 text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
                        >
                          {GAME_GENRES.map((g) => (
                            <option key={g} value={g}>
                              {g}
                            </option>
                          ))}
                        </select>

                        <button
                          type="button"
                          disabled={isApproving}
                          onClick={handleApproveAndSave}
                          className="inline-flex items-center gap-2 rounded-lg border border-emerald-700 bg-emerald-950/60 px-4 py-2 text-xs font-semibold text-emerald-200 hover:bg-emerald-900/60 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          {isApproving ? (
                            <>
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              <span>Salvando pasta...</span>
                            </>
                          ) : session.approvedSlug ? (
                            <>
                              <Check className="h-3.5 w-3.5 text-emerald-400" />
                              <span>Atualizar na Galeria</span>
                            </>
                          ) : (
                            <>
                              <FolderCheck className="h-3.5 w-3.5 text-emerald-400" />
                              <span>Aprovar e Salvar</span>
                            </>
                          )}
                        </button>
                      </div>
                    </div>
                  )}

                  {approvedBanner && (
                    <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-emerald-900/70 bg-emerald-950/30 px-4 py-3 text-xs text-emerald-100">
                      <div className="flex items-center gap-2">
                        <FolderCheck className="h-4 w-4 text-emerald-400 shrink-0" />
                        <span>
                          Jogo aprovado e salvo na pasta{' '}
                          <span className="font-mono text-emerald-300">
                            {approvedBanner.folderName}
                          </span>{' '}
                          ({approvedBanner.genre}).
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => setSection('gallery')}
                        className="font-semibold text-emerald-300 hover:text-emerald-200 underline underline-offset-4 cursor-pointer whitespace-nowrap shrink-0"
                      >
                        Abrir Galeria de Jogos
                      </button>
                    </div>
                  )}

                  {isTranslating && (
                    <div className="space-y-1.5">
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
                        <div
                          className="h-full bg-emerald-500 transition-all duration-200"
                          style={{ width: `${Math.max(8, progressPercent)}%` }}
                        />
                      </div>
                    </div>
                  )}

                  <div className="grid grid-cols-2 gap-4 border-t border-slate-800/80 pt-4 sm:grid-cols-4">
                    <div>
                      <div className="text-xs text-slate-400">Arquivos Extraídos</div>
                      <div className="mt-1 font-mono text-lg font-semibold text-slate-100 tabular-nums">
                        {session.stats.totalFiles}
                      </div>
                    </div>
                    <div>
                      <div className="text-xs text-slate-400">Tamanho do Pacote</div>
                      <div className="mt-1 font-mono text-lg font-semibold text-slate-100 tabular-nums">
                        {formatBytes(session.stats.totalBytes)}
                      </div>
                    </div>
                    <div>
                      <div className="text-xs text-slate-400">Textos Extraídos</div>
                      <div className="mt-1 font-mono text-lg font-semibold text-slate-100 tabular-nums">
                        {session.entries.length}
                      </div>
                    </div>
                    <div>
                      <div className="text-xs text-slate-400">Traduzidos PT-BR</div>
                      <div className="mt-1 font-mono text-lg font-semibold text-emerald-400 tabular-nums">
                        {session.stats.translatedCount} / {session.entries.length}
                      </div>
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-1 rounded-lg border border-slate-800 bg-[#121826] p-1 w-fit overflow-x-auto max-w-full">
                  <button
                    type="button"
                    onClick={() => setActiveTab('translations')}
                    className={`inline-flex items-center gap-2 rounded-md px-4 py-2 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      activeTab === 'translations'
                        ? 'bg-slate-800 text-slate-50'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    <Languages className="h-3.5 w-3.5" />
                    <span>Textos e Tradução ({session.entries.length})</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setActiveTab('playtest')}
                    className={`inline-flex items-center gap-2 rounded-md px-4 py-2 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      activeTab === 'playtest'
                        ? 'bg-slate-800 text-slate-50'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    <Play className="h-3.5 w-3.5" />
                    <span>Testar Jogo ao Vivo</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setActiveTab('files')}
                    className={`inline-flex items-center gap-2 rounded-md px-4 py-2 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      activeTab === 'files'
                        ? 'bg-slate-800 text-slate-50'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    <FileArchive className="h-3.5 w-3.5" />
                    <span>Arquivos do ZIP ({session.files.length + 3})</span>
                  </button>
                </div>

                {activeTab === 'translations' && (
                  <LocalizationTable
                    entries={session.entries}
                    isTranslating={isTranslating}
                    onUpdateEntry={handleUpdateEntry}
                  />
                )}

                {activeTab === 'playtest' && (
                  <GamePlayArena
                    sessionId={session.id}
                    gameTitle={session.title}
                    refreshToken={playRefreshToken}
                  />
                )}

                {activeTab === 'files' && (
                  <PackageManifest
                    files={session.files}
                    hasNativePtBr={session.hasNativePtBr}
                    engineDetected={session.engineDetected}
                  />
                )}
              </section>
            )}
          </>
        )}
      </main>
    </div>
  );
}
