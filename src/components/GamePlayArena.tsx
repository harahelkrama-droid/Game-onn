import { useEffect, useRef, useState } from 'react';
import { Maximize2, Minimize2, Monitor, RotateCw, Smartphone } from 'lucide-react';

interface GamePlayArenaProps {
  sessionId: string;
  gameTitle: string;
  refreshToken: number;
}

export function GamePlayArena({ sessionId, gameTitle, refreshToken }: GamePlayArenaProps) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [liveLang, setLiveLang] = useState<'pt-BR' | 'original'>('pt-BR');
  const [viewportMode, setViewportMode] = useState<'desktop' | 'mobile'>('desktop');
  const [reloadCount, setReloadCount] = useState(0);
  const [isFullscreen, setIsFullscreen] = useState(false);

  const playUrl = `/play/${sessionId}/?r=${refreshToken}-${reloadCount}`;

  useEffect(() => {
    const win = iframeRef.current?.contentWindow;
    if (win) {
      win.postMessage({ type: 'LUDOBR_SET_LANG', lang: liveLang }, '*');
    }
  }, [liveLang]);

  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  const toggleFullscreen = async () => {
    if (!containerRef.current) return;
    if (!document.fullscreenElement) {
      await containerRef.current.requestFullscreen?.().catch(() => {});
    } else {
      await document.exitFullscreen?.().catch(() => {});
    }
  };

  return (
    <div
      ref={containerRef}
      className="flex flex-col rounded-xl border border-slate-800 bg-[#121826] overflow-hidden"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 px-4 py-3 bg-[#0E131F]">
        <div className="flex items-center gap-3 min-w-0">
          <span className="text-sm font-semibold text-slate-100 truncate">{gameTitle}</span>
          <span className="hidden sm:inline text-xs text-slate-500">·</span>
          <span className="hidden sm:inline text-xs text-slate-400">
            Execução ao vivo com tradutor PT-BR injetado
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1 rounded-lg border border-slate-800 bg-[#0B0F17] p-1">
            <button
              type="button"
              onClick={() => setLiveLang('pt-BR')}
              className={`rounded-md px-3 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                liveLang === 'pt-BR'
                  ? 'bg-emerald-600 text-white'
                  : 'text-slate-400 hover:text-slate-100'
              }`}
            >
              PT-BR Ativo
            </button>
            <button
              type="button"
              onClick={() => setLiveLang('original')}
              className={`rounded-md px-3 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                liveLang === 'original'
                  ? 'bg-slate-700 text-white'
                  : 'text-slate-400 hover:text-slate-100'
              }`}
            >
              Idioma Original
            </button>
          </div>

          <div className="hidden sm:flex items-center gap-1 rounded-lg border border-slate-800 bg-[#0B0F17] p-1">
            <button
              type="button"
              onClick={() => setViewportMode('desktop')}
              title="Visualização Desktop"
              className={`rounded-md p-1.5 transition-colors cursor-pointer ${
                viewportMode === 'desktop'
                  ? 'bg-slate-800 text-slate-100'
                  : 'text-slate-400 hover:text-slate-100'
              }`}
            >
              <Monitor className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setViewportMode('mobile')}
              title="Visualização Mobile (390px)"
              className={`rounded-md p-1.5 transition-colors cursor-pointer ${
                viewportMode === 'mobile'
                  ? 'bg-slate-800 text-slate-100'
                  : 'text-slate-400 hover:text-slate-100'
              }`}
            >
              <Smartphone className="h-3.5 w-3.5" />
            </button>
          </div>

          <button
            type="button"
            onClick={() => setReloadCount((c) => c + 1)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-800 bg-[#0B0F17] px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RotateCw className="h-3.5 w-3.5" />
            <span>Reiniciar</span>
          </button>

          <button
            type="button"
            onClick={toggleFullscreen}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-800 bg-[#0B0F17] px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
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

      <div className="flex justify-center bg-[#06090F] p-3 sm:p-5">
        <div
          className={`overflow-hidden rounded-lg border border-slate-800 bg-black transition-all ${
            viewportMode === 'mobile' ? 'w-[390px] max-w-full' : 'w-full'
          }`}
        >
          <iframe
            ref={iframeRef}
            title={`Prévia jogável: ${gameTitle}`}
            src={playUrl}
            onLoad={() => {
              iframeRef.current?.contentWindow?.postMessage(
                { type: 'LUDOBR_SET_LANG', lang: liveLang },
                '*'
              );
            }}
            className="h-[540px] w-full border-0 bg-[#03060d]"
            sandbox="allow-scripts allow-same-origin allow-forms allow-pointer-lock"
          />
        </div>
      </div>
    </div>
  );
}
