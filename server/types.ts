export type EntrySourceType = 'html' | 'json' | 'js' | 'renpy' | 'i18n' | 'runtime';

export type GameGenre =
  | 'Arcade / Ação'
  | 'RPG / Aventura'
  | 'Puzzle / Estratégia'
  | 'Simulação / Outros';

export interface ExtractedEntry {
  id: string;
  sourceType: EntrySourceType;
  filePath: string;
  context: string;
  original: string;
  translated: string;
  status: 'pending' | 'translated' | 'edited' | 'skipped';
}

export interface VirtualFile {
  path: string;
  mimeType: string;
  content: Buffer;
  isText: boolean;
  originalUrl?: string;
}

export interface GameSession {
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
  files: Map<string, VirtualFile>;
  entries: ExtractedEntry[];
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

export interface TranslationProgressEvent {
  type: 'start' | 'batch' | 'complete' | 'error';
  total: number;
  completed: number;
  items?: Array<{ id: string; translated: string }>;
  message?: string;
}
