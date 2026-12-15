import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Download,
  FolderOpen,
  Gamepad2,
  Maximize2,
  Minimize2,
  Play,
  RotateCw,
  Search,
  Trash2,
} from 'lucide-react';
import { GAME_GENRES, type ApprovedGameManifest, type GameGenre } from '../types';

interface GameGalleryProps {
  games: ApprovedGameManifest[];
  onRefresh: () => void;
  onGoToTranslator: () => void;
  onDeleteGame: (slug: string) => Promise<void>;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatDate(ts: number): string {
  try {
    return new Date(ts).toLocaleDateString('pt-BR', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    });
  } catch {
    return '';
  }
}

export function GameGallery({
  games,
  onRefresh,
  onGoToTranslator,
  onDeleteGame,
}: GameGalleryProps) {
  const [selectedGenre, setSelectedGenre] = useState<'Todos' | GameGenre>('Todos');
  const [search, setSearch] = useState('');
  const [playingGame, setPlayingGame] = useState<ApprovedGameManifest | null>(null);
  const [reloadSeed, setReloadSeed] = useState(0);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [deletingSlug, setDeletingSlug] = useState<string | null>(null);
  const playerWrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    onRefresh();
  }, [onRefresh]);

  useEffect(() => {
    const onFs = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return games.filter((g) => {
      if (selectedGenre !== 'Todos' && g.genre !== selectedGenre) return false;
      if (!q) return true;
      return (
        g.title.toLowerCase().includes(q) ||
        g.genre.toLowerCase().includes(q) ||
        g.engineDetected.toLowerCase().includes(q)
      );
    });
  }, [games, selectedGenre, search]);

  const toggleFullscreen = async () => {
    if (!playerWrapRef.current) return;
    if (!document.fullscreenElement) {
      await playerWrapRef.current.requestFullscreen?.().catch(() => {});
    } else {
      await document.exitFullscreen?.().catch(() => {});
    }
  };

  if (playingGame) {
    return (
      <section className="space-y-4">
        <div
          ref={playerWrapRef}
          className="flex flex-col rounded-xl border border-slate-800 bg-[#121826] overflow-hidden"
        >
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 px-4 py-3 bg-[#0E131F]">
            <div className="flex items-center gap-3 min-w-0">
              <button
                type="button"
                onClick={() => setPlayingGame(null)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-800 bg-[#0B0F17] px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                <span>Voltar à Galeria</span>
              </button>

              <div className="min-w-0">
                <div className="text-sm font-semibold text-slate-100 truncate">
                  {playingGame.title}
                </div>
                <div className="text-[11px] text-slate-400 truncate">
                  {playingGame.genre} · {playingGame.engineDetected} · Pasta: {playingGame.folderName}
                </div>
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setReloadSeed((c) => c + 1)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-800 bg-[#0B0F17] px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <RotateCw className="h-3.5 w-3.5" />
                <span>Reiniciar</span>
              </button>

              <a
                href={`/api/gallery/${playingGame.slug}/download`}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-800 bg-[#0B0F17] px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
              >
                <Download className="h-3.5 w-3.5" />
                <span>Baixar ZIP</span>
              </a>

              <button
                type="button"
                onClick={toggleFullscreen}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                {isFullscreen ? (
                  <>
                    <Minimize2 className="h-3.5 w-3.5" />
                    <span>Sair</span>
                  </>
                ) : (
                  <>
                    <Maximize2 className="h-3.5 w-3.5" />
                    <span>Tela Cheia</span>
                  </>
                )}
              </button>
            </div>
          </div>

          <div className="bg-[#06090F] p-3 sm:p-5">
            <div className="overflow-hidden rounded-lg border border-slate-800 bg-black">
              <iframe
                title={`Jogando: ${playingGame.title}`}
                src={`/gallery-play/${playingGame.slug}/?r=${reloadSeed}`}
                className="h-[580px] w-full border-0 bg-[#03060d]"
                sandbox="allow-scripts allow-same-origin allow-forms allow-pointer-lock"
              />
            </div>
          </div>
        </div>
      </section>
    );
  }

  return (
    <section className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="space-y-2 max-w-2xl">
          <h1
            className="font-display font-bold tracking-tight text-slate-50 leading-[1.12]"
            style={{ fontSize: 'clamp(1.8rem, 3vw, 2.5rem)', textWrap: 'balance' }}
          >
            Galeria de Jogos Aprovados em PT-BR
          </h1>
          <p className="text-sm text-slate-400">
            Cada jogo aprovado é salvo em sua própria pasta dedicada no servidor. Escolha o tipo de jogo para jogar direto no navegador ou baixar em ZIP.
          </p>
        </div>

        <button
          type="button"
          onClick={onGoToTranslator}
          className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-4 py-2.5 text-xs font-semibold text-white hover:bg-emerald-500 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <span>Adicionar Novo Jogo</span>
        </button>
      </div>

      <div className="flex flex-col gap-3 rounded-xl border border-slate-800 bg-[#121826] p-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-1 rounded-lg border border-slate-800 bg-[#0B0F17] p-1 overflow-x-auto">
          {(['Todos', ...GAME_GENRES] as const).map((genre) => (
            <button
              key={genre}
              type="button"
              onClick={() => setSelectedGenre(genre)}
              className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                selectedGenre === genre
                  ? 'bg-slate-800 text-slate-50'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {genre}
            </button>
          ))}
        </div>

        <div className="relative w-full sm:w-64">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Buscar jogo aprovado..."
            className="w-full rounded-lg border border-slate-800 bg-[#0B0F17] py-2 pl-9 pr-3 text-xs text-slate-100 placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none"
          />
        </div>
      </div>

      {games.length === 0 ? (
        <div className="rounded-xl border border-slate-800 bg-[#121826] p-12 text-center space-y-4">
          <Gamepad2 className="mx-auto h-8 w-8 text-slate-500" />
          <div className="space-y-1">
            <h2 className="font-display text-lg font-semibold text-slate-100">
              Nenhum jogo aprovado na galeria ainda
            </h2>
            <p className="text-xs text-slate-400 max-w-md mx-auto">
              Use a função Baixar e Traduzir para extrair um jogo por URL, testar a versão em PT-BR e clicar em Aprovar para salvá-lo em sua pasta própria aqui.
            </p>
          </div>
          <button
            type="button"
            onClick={onGoToTranslator}
            className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-5 py-2.5 text-xs font-semibold text-white hover:bg-emerald-500 transition-colors cursor-pointer"
          >
            <span>Ir para Baixar e Traduzir</span>
          </button>
        </div>
      ) : filtered.length === 0 ? (
        <div className="rounded-xl border border-slate-800 bg-[#121826] p-10 text-center text-sm text-slate-400">
          Nenhum jogo encontrado para o filtro selecionado.
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {filtered.map((game) => (
            <article
              key={game.slug}
              className="flex flex-col justify-between gap-4 rounded-xl border border-slate-800 bg-[#121826] p-5"
            >
              <div className="space-y-2">
                <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
                  <span className="font-medium text-emerald-400">{game.genre}</span>
                  <span aria-hidden="true">·</span>
                  <span>{game.engineDetected}</span>
                  <span aria-hidden="true">·</span>
                  <span className="tabular-nums">{formatDate(game.approvedAt)}</span>
                </div>

                <h2 className="font-display text-lg font-bold text-slate-50">
                  {game.title}
                </h2>

                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-400 tabular-nums">
                  <span className="inline-flex items-center gap-1.5 font-mono text-slate-300">
                    <FolderOpen className="h-3.5 w-3.5 text-slate-500" />
                    <span>{game.folderName}</span>
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>{game.translatedCount} textos PT-BR</span>
                  <span aria-hidden="true">·</span>
                  <span>{game.totalFiles} arquivos ({formatBytes(game.totalBytes)})</span>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-800/80 pt-4">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setReloadSeed((r) => r + 1);
                      setPlayingGame(game);
                    }}
                    className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-500 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Play className="h-3.5 w-3.5" />
                    <span>Jogar no Navegador</span>
                  </button>

                  <a
                    href={`/api/gallery/${game.slug}/download`}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3.5 py-2 text-xs font-semibold text-slate-100 hover:bg-slate-700 transition-colors whitespace-nowrap shrink-0"
                  >
                    <Download className="h-3.5 w-3.5" />
                    <span>Baixar ZIP</span>
                  </a>
                </div>

                <button
                  type="button"
                  disabled={deletingSlug === game.slug}
                  onClick={async () => {
                    setDeletingSlug(game.slug);
                    try {
                      await onDeleteGame(game.slug);
                    } finally {
                      setDeletingSlug(null);
                    }
                  }}
                  title="Remover jogo da galeria"
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-800 bg-[#0B0F17] px-2.5 py-2 text-xs text-slate-400 hover:border-red-900/70 hover:text-red-300 transition-colors cursor-pointer disabled:opacity-50"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
