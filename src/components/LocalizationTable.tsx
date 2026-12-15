import { useMemo, useState } from 'react';
import { Check, RotateCcw, Search, Ban } from 'lucide-react';
import type { EntrySourceType, ExtractedEntry } from '../types';

interface LocalizationTableProps {
  entries: ExtractedEntry[];
  isTranslating: boolean;
  onUpdateEntry: (entryId: string, translated: string, status: 'edited' | 'skipped' | 'translated') => Promise<void>;
}

export function LocalizationTable({
  entries,
  isTranslating,
  onUpdateEntry,
}: LocalizationTableProps) {
  const [search, setSearch] = useState('');
  const [filterType, setFilterType] = useState<'all' | EntrySourceType>('all');
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [savingId, setSavingId] = useState<string | null>(null);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return entries.filter((item) => {
      if (filterType !== 'all' && item.sourceType !== filterType) return false;
      if (!q) return true;
      return (
        item.original.toLowerCase().includes(q) ||
        item.translated.toLowerCase().includes(q) ||
        item.context.toLowerCase().includes(q) ||
        item.filePath.toLowerCase().includes(q)
      );
    });
  }, [entries, search, filterType]);

  const counts = useMemo(
    () => ({
      all: entries.length,
      renpy: entries.filter((e) => e.sourceType === 'renpy').length,
      html: entries.filter((e) => e.sourceType === 'html').length,
      json: entries.filter((e) => e.sourceType === 'json').length,
      js: entries.filter((e) => e.sourceType === 'js').length,
      runtime: entries.filter((e) => e.sourceType === 'runtime').length,
    }),
    [entries]
  );

  const handleCommitDraft = async (entry: ExtractedEntry) => {
    const draft = drafts[entry.id];
    if (draft === undefined || draft === entry.translated) return;
    setSavingId(entry.id);
    try {
      await onUpdateEntry(entry.id, draft, 'edited');
    } finally {
      setSavingId(null);
    }
  };

  return (
    <div className="rounded-xl border border-slate-800 bg-[#121826]">
      <div className="flex flex-col gap-3 border-b border-slate-800 p-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-1 rounded-lg bg-[#0B0F17] p-1 border border-slate-800/80 overflow-x-auto">
          {(
            [
              { id: 'all', label: `Todos (${counts.all})` },
              ...(counts.renpy > 0
                ? [{ id: 'renpy' as const, label: `Ren'Py (${counts.renpy})` }]
                : []),
              { id: 'html', label: `HTML (${counts.html})` },
              { id: 'json', label: `JSON (${counts.json})` },
              { id: 'js', label: `JS / Canvas (${counts.js})` },
              { id: 'runtime', label: `Descobertos pela IA (${counts.runtime})` },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setFilterType(tab.id)}
              className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                filterType === tab.id
                  ? 'bg-slate-800 text-slate-50'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="relative w-full sm:w-72">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filtrar textos originais ou PT-BR..."
            className="w-full rounded-lg border border-slate-800 bg-[#0B0F17] py-2 pl-9 pr-3 text-xs text-slate-100 placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none"
          />
        </div>
      </div>

      {entries.length === 0 ? (
        <div className="p-10 text-center text-sm text-slate-400">
          Nenhum texto traduzível encontrado nos arquivos desta URL.
        </div>
      ) : filtered.length === 0 ? (
        <div className="p-10 text-center text-sm text-slate-400">
          Nenhum resultado corresponde ao filtro atual.
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left">
            <thead>
              <tr className="border-b border-slate-800 text-xs font-medium text-slate-400">
                <th className="py-3 pl-4 pr-3 w-12 font-mono tabular-nums">#</th>
                <th className="py-3 px-3 w-44">Origem</th>
                <th className="py-3 px-3">Texto Original</th>
                <th className="py-3 px-3">Tradução PT-BR (editável)</th>
                <th className="py-3 pl-3 pr-4 w-28 text-right">Ação</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70 text-sm">
              {filtered.map((entry, idx) => {
                const currentValue =
                  drafts[entry.id] !== undefined ? drafts[entry.id] : entry.translated;
                const isSkipped = entry.status === 'skipped';
                const isPending = entry.status === 'pending' && isTranslating;

                return (
                  <tr
                    key={entry.id}
                    className={`transition-colors hover:bg-slate-800/30 ${
                      isSkipped ? 'opacity-50' : ''
                    }`}
                  >
                    <td className="py-2.5 pl-4 pr-3 font-mono text-xs text-slate-500 tabular-nums align-top pt-3.5">
                      {idx + 1}
                    </td>
                    <td className="py-2.5 px-3 align-top pt-3">
                      <div className="text-xs font-medium text-slate-300 truncate max-w-[168px]">
                        {entry.filePath}
                      </div>
                      <div className="mt-0.5 text-[11px] text-slate-500 truncate max-w-[168px]">
                        {entry.sourceType.toUpperCase()} · {entry.context}
                      </div>
                    </td>
                    <td className="py-2.5 px-3 align-top pt-3 text-xs text-slate-300 leading-relaxed max-w-xs break-words">
                      {entry.original}
                    </td>
                    <td className="py-2 px-3 align-top">
                      {isPending ? (
                        <div className="h-9 w-full animate-pulse rounded-lg bg-slate-800/70" />
                      ) : (
                        <div className="flex items-center gap-2">
                          <input
                            type="text"
                            disabled={isSkipped}
                            value={currentValue}
                            onChange={(e) =>
                              setDrafts((prev) => ({ ...prev, [entry.id]: e.target.value }))
                            }
                            onBlur={() => handleCommitDraft(entry)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                (e.target as HTMLInputElement).blur();
                              }
                            }}
                            aria-label={`Tradução de ${entry.original}`}
                            className="w-full rounded-lg border border-slate-800 bg-[#0B0F17] px-3 py-1.5 text-xs text-emerald-50 focus:border-emerald-500 focus:outline-none disabled:cursor-not-allowed"
                          />
                          {savingId === entry.id && (
                            <Check className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                          )}
                        </div>
                      )}
                    </td>
                    <td className="py-2.5 pl-3 pr-4 text-right align-top pt-3">
                      <button
                        type="button"
                        onClick={() =>
                          onUpdateEntry(
                            entry.id,
                            entry.translated,
                            isSkipped ? 'translated' : 'skipped'
                          )
                        }
                        title={isSkipped ? 'Reativar tradução' : 'Manter original (ignorar)'}
                        className="inline-flex items-center gap-1 rounded-md border border-slate-800 bg-[#0B0F17] px-2.5 py-1 text-[11px] font-medium text-slate-300 hover:border-slate-700 hover:text-slate-100 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        {isSkipped ? (
                          <>
                            <RotateCcw className="h-3 w-3" />
                            <span>Ativar</span>
                          </>
                        ) : (
                          <>
                            <Ban className="h-3 w-3" />
                            <span>Ignorar</span>
                          </>
                        )}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
