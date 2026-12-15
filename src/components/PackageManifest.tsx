import type { SessionFileInfo } from '../types';

interface PackageManifestProps {
  files: SessionFileInfo[];
  hasNativePtBr: boolean;
  engineDetected?: string;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function PackageManifest({ files, hasNativePtBr, engineDetected }: PackageManifestProps) {
  const isRenpy = engineDetected === "Ren'Py Web";
  const generatedExtras: SessionFileInfo[] = [
    {
      path: '__ptbr_runtime__.js',
      mimeType: 'application/javascript',
      bytes: 4600,
      isText: true,
    },
    {
      path: 'ludobr-pt-br.json',
      mimeType: 'application/json',
      bytes: 1800,
      isText: true,
    },
    ...(isRenpy
      ? [
          {
            path: 'game/zz_ludobr_ptbr.rpy (e dentro de game.zip)',
            mimeType: 'text/plain',
            bytes: 2100,
            isText: true,
          },
          {
            path: 'game/ludobr_ptbr_dict.json (e dentro de game.zip)',
            mimeType: 'application/json',
            bytes: 1800,
            isText: true,
          },
        ]
      : []),
    {
      path: 'LEIA-ME-PTBR.txt',
      mimeType: 'text/plain',
      bytes: 620,
      isText: true,
    },
  ];

  const allFiles = [...files, ...generatedExtras];

  return (
    <div className="rounded-xl border border-slate-800 bg-[#121826]">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 px-4 py-3">
        <div className="text-sm font-medium text-slate-200">
          Estrutura do Pacote ZIP em Português (PT-BR)
        </div>
        <div className="text-xs text-slate-400">
          {hasNativePtBr
            ? 'PT-BR nativo detectado · Dicionário atualizado'
            : 'PT-BR adicionado automaticamente via runtime e JSON'}
        </div>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left">
          <thead>
            <tr className="border-b border-slate-800 text-xs font-medium text-slate-400">
              <th className="py-3 pl-4 pr-3">Arquivo no ZIP</th>
              <th className="py-3 px-3">Tipo MIME</th>
              <th className="py-3 px-3">Origem</th>
              <th className="py-3 pl-3 pr-4 text-right font-mono tabular-nums">Tamanho</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/70 text-xs">
            {allFiles.map((file, idx) => {
              const isInjected = idx >= files.length;
              return (
                <tr key={`${file.path}-${idx}`} className="hover:bg-slate-800/30">
                  <td className="py-2.5 pl-4 pr-3 font-mono text-slate-200">{file.path}</td>
                  <td className="py-2.5 px-3 font-mono text-slate-400">{file.mimeType}</td>
                  <td className="py-2.5 px-3 text-slate-300">
                    {isInjected ? 'Compatibilidade PT-BR (gerado)' : 'Extraído da URL'}
                  </td>
                  <td className="py-2.5 pl-3 pr-4 text-right font-mono text-slate-300 tabular-nums">
                    {isInjected ? `~${formatBytes(file.bytes)}` : formatBytes(file.bytes)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
