export type EntrySourceType = 'html' | 'json' | 'js' | 'renpy' | 'i18n' | 'runtime';

export type GameGenre =
  | 'Arcade / Ação'
  | 'RPG / Aventura'
  | 'Puzzle / Estratégia'
  | 'Simulação / Outros';

export const GAME_GENRES: GameGenre[] = [
  'Arcade / Ação',
  'RPG / Aventura',
  'Puzzle / Estratégia',
  'Simulação / Outros',
];

export interface ExtractedEntry {
  id: string;
  sourceType: EntrySourceType;
  filePath: string;
  context: string;
  original: string;
  translated: string;
  status: 'pending' | 'translated' | 'edited' | 'skipped';
}

export interface SessionFileInfo {
  path: string;
  mimeType: string;
  bytes: number;
  isText: boolean;
}

export interface GameSessionView {
  id: string;
  sourceUrl: string;
  executableUrl: string;
  title: string;
  genre: GameGenre;
  engineDetected: string;
  createdAt: number;
  status: 'extracted' | 'exploring' | 'translating' | 'ready' | 'error';
  hasNativePtBr: boolean;
  ptBrInjected: boolean;
  approvedSlug?: string;
  userBirthDate?: string;
  userAge?: number;
  stats: {
    totalFiles: number;
    totalBytes: number;
    htmlStrings: number;
    jsonStrings: number;
    jsStrings: number;
    renpyStrings: number;
    runtimeStrings: number;
    translatedCount: number;
  };
  errorMessage?: string;
  files: SessionFileInfo[];
  entries: ExtractedEntry[];
}

export interface ApprovedGameManifest {
  id: string;
  slug: string;
  folderName: string;
  title: string;
  genre: GameGenre;
  engineDetected: string;
  sourceUrl: string;
  executableUrl: string;
  approvedAt: number;
  totalFiles: number;
  totalBytes: number;
  translatedCount: number;
}

export interface SampleGameInfo {
  url: string;
  label: string;
  genre: string;
  description: string;
}

export type AppSection = 'translator' | 'gallery';
export type WorkspaceTab = 'translations' | 'playtest' | 'files';
