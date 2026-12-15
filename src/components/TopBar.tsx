import type { AppSection, WorkspaceTab } from '../types';

interface TopBarProps {
  section: AppSection;
  onSelectSection: (section: AppSection) => void;
  hasSession: boolean;
  activeTab: WorkspaceTab;
  onSelectTab: (tab: WorkspaceTab) => void;
  onResetToUrl: () => void;
  galleryCount: number;
}

export function TopBar({
  section,
  onSelectSection,
  hasSession,
  activeTab,
  onSelectTab,
  onResetToUrl,
  galleryCount,
}: TopBarProps) {
  return (
    <header className="border-b border-slate-800/90 bg-[#0B0F17]/95 backdrop-blur-sm">
      <div className="mx-auto flex max-w-[1240px] items-center justify-between gap-8 px-6 py-4">
        <a
          href="#topo"
          onClick={(e) => {
            e.preventDefault();
            onSelectSection('translator');
            onResetToUrl();
          }}
          className="font-display text-xl font-bold tracking-tight text-slate-50 whitespace-nowrap shrink-0"
        >
          LudoBR
        </a>

        <nav className="flex items-center gap-6 text-sm font-medium text-slate-400 overflow-x-auto">
          <button
            type="button"
            onClick={() => onSelectSection('translator')}
            className={`transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              section === 'translator'
                ? 'text-slate-50 underline underline-offset-8 decoration-emerald-500'
                : 'hover:text-slate-100'
            }`}
          >
            Baixar e Traduzir
          </button>

          <button
            type="button"
            onClick={() => onSelectSection('gallery')}
            className={`transition-colors whitespace-nowrap shrink-0 cursor-pointer tabular-nums ${
              section === 'gallery'
                ? 'text-slate-50 underline underline-offset-8 decoration-emerald-500'
                : 'hover:text-slate-100'
            }`}
          >
            Galeria de Jogos ({galleryCount})
          </button>

          {hasSession && (
            <>
              <button
                type="button"
                onClick={() => {
                  onSelectSection('translator');
                  onSelectTab('translations');
                }}
                className={`hidden md:inline-block transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  section === 'translator' && activeTab === 'translations'
                    ? 'text-slate-100'
                    : 'hover:text-slate-100'
                }`}
              >
                Textos PT-BR
              </button>
              <button
                type="button"
                onClick={() => {
                  onSelectSection('translator');
                  onSelectTab('playtest');
                }}
                className={`hidden md:inline-block transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  section === 'translator' && activeTab === 'playtest'
                    ? 'text-slate-100'
                    : 'hover:text-slate-100'
                }`}
              >
                Testar Atual
              </button>
            </>
          )}
        </nav>

        <div className="flex items-center shrink-0">
          <button
            type="button"
            onClick={() => {
              onSelectSection('translator');
              onResetToUrl();
            }}
            className="rounded-lg border border-slate-700 bg-slate-800/80 px-4 py-2 text-xs font-semibold text-slate-100 hover:bg-slate-700 transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
          >
            Nova URL
          </button>
        </div>
      </div>
    </header>
  );
}
