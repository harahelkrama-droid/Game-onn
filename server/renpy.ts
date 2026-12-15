import zlib from 'node:zlib';
import JSZip from 'jszip';
import { sanitizeRelativePath } from './security.ts';
import type { EntrySourceType, VirtualFile } from './types.ts';

type AddEntryFn = (type: EntrySourceType, file: string, ctx: string, text: string) => void;

const MAX_RPYC_INFLATE_BYTES = 12 * 1024 * 1024;
const MAX_ZIP_SCRIPT_INSPECT_BYTES = 40 * 1024 * 1024;
const MAX_ZIP_SINGLE_SCRIPT_BYTES = 10 * 1024 * 1024;

export function isRenpyWebBuild(html: string, files: Map<string, VirtualFile>): boolean {
  if (
    files.has('renpy-pre.js') ||
    files.has('renpy.js') ||
    files.has('renpy.wasm') ||
    files.has('renpy.data') ||
    files.has('game.zip') ||
    files.has('progressive_download.txt')
  ) {
    return true;
  }
  for (const filePath of files.keys()) {
    if (/\.(rpy|rpyc)$/i.test(filePath)) return true;
  }
  if (/renpy-pre\.js|renpy\.js|renpy\.wasm|web-presplash|progressive_download\.txt/i.test(html)) {
    return true;
  }
  return false;
}

export function parseProgressiveDownloadPaths(txtContent: string): string[] {
  const paths: string[] = [];
  const seen = new Set<string>();
  const lines = txtContent.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    // Lines look like "+ game/script.rpyc", "image game/images/bg.png", or "game/script.rpy"
    const match = line.match(/(?:^[+\-!]\s+|^[a-zA-Z0-9_-]+\s+)?((?:game|renpy)\/[^\s]+|[^\s]+\.(?:rpy|rpyc|json|png|jpe?g|webp|ogg|mp3|wav|opus|ttf|otf|woff2?))$/i);
    if (match && match[1]) {
      const clean = sanitizeRelativePath(match[1]);
      if (clean && !seen.has(clean)) {
        seen.add(clean);
        paths.push(clean);
      }
    }
  }
  // Prioritize script/data/font files over heavy audio/images
  return paths.sort((a, b) => {
    const score = (p: string) =>
      /\.(rpy|rpyc|json|txt)$/i.test(p) ? 2 : /\.(ttf|otf|woff2?)$/i.test(p) ? 1 : 0;
    return score(b) - score(a);
  });
}

function unescapeRenpyLiteral(raw: string): string {
  return raw
    .replace(/\\n/g, '\n')
    .replace(/\\t/g, ' ')
    .replace(/\\"/g, '"')
    .replace(/\\'/g, "'")
    .replace(/\\\\/g, '\\')
    .replace(/\s+/g, ' ')
    .trim();
}

export function looksLikeRenpyPlayerText(str: string): boolean {
  const trimmed = str.trim();
  if (trimmed.length < 2 || trimmed.length > 480) return false;

  // Strip Ren'Py tags like {i}, {/i}, {color=#fff}, {w=1.0} and [var] to check real text content
  const withoutTags = trimmed
    .replace(/\{[^}]*\}/g, ' ')
    .replace(/\[[^\]]+\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (withoutTags.length < 2) return false;
  if (!/[a-zA-ZÀ-ÿ]{2,}/.test(withoutTags)) return false;

  // Skip URLs, paths, extensions, Ren'Py module/internal tokens
  if (/^(https?:\/\/|\/\/|data:|blob:|mailto:)/i.test(trimmed)) return false;
  if (/^(renpy|store|game|images|audio|music|sfx|gui|screens|tl|python)\./i.test(trimmed)) return false;
  if (/\.(png|jpe?g|webp|gif|svg|mp3|ogg|wav|opus|webm|mp4|ttf|otf|woff2?|rpy|rpyc|py|json|txt|zip|wasm)$/i.test(trimmed)) {
    return false;
  }
  if (/^[a-z0-9_-]+\/[a-z0-9_./-]+$/i.test(trimmed)) return false;
  if (/^#[0-9a-f]{3,8}$/i.test(trimmed)) return false;

  // Skip snake_case, camelCase, kebab-case single tokens (variable names, style/screen identifiers)
  if (!/\s/.test(withoutTags)) {
    if (/^[a-z0-9]+(_[a-z0-9]+)+$/.test(withoutTags)) return false;
    if (/^[a-z0-9]+(-[a-z0-9]+)+$/.test(withoutTags)) return false;
    if (/^[a-z]+([A-Z][a-z0-9]+)+$/.test(withoutTags)) return false;
    if (/^[A-Z0-9_]{3,}$/.test(withoutTags) && withoutTags.includes('_')) return false;

    const internalTokens = new Set([
      'utf-8', 'utf8', 'ascii', 'latin-1', 'none', 'true', 'false', 'null', 'self',
      'kwargs', 'args', 'init', 'python', 'label', 'screen', 'style', 'transform',
      'default', 'define', 'return', 'jump', 'call', 'show', 'hide', 'scene',
      'with', 'dissolve', 'fade', 'vpunch', 'hpunch', 'left', 'right', 'center',
      'top', 'bottom', 'xpos', 'ypos', 'xalign', 'yalign', 'xysize', 'font',
      'bold', 'italic', 'underline', 'normal', 'selected', 'hover', 'idle',
      'insensitive', 'action', 'hovered', 'unhovered', 'mousearea', 'vbox', 'hbox',
      'frame', 'window', 'button', 'textbutton', 'text', 'imagebutton', 'viewport',
      'scrollbar', 'key', 'timer', 'modal', 'zorder', 'tag', 'say', 'who', 'what',
      'choice', 'nvl', 'adv', 'narrator', 'main_menu', 'game_menu', 'preferences',
      'save', 'load', 'history', 'help', 'about', 'quit', 'play', 'stop', 'queue',
      'sound', 'music', 'voice', 'renpy', 'config', 'gui', 'persistent', 'store',
      'build', 'package', 'directory', 'android', 'ios', 'web', 'desktop',
      'version', 'identifier', 'filename', 'linenumber', 'rollback', 'dialogue',
      'items', 'block', 'entries', 'language', 'translator', 'location',
    ]);
    const lower = withoutTags.toLowerCase();
    if (internalTokens.has(lower)) {
      // Allow actual UI labels like "Preferences", "History", "Save", "Load", "Help", "About", "Quit"
      // ONLY if capitalized in the original string (Ren'Py UI labels are Title-cased; AST attributes are lowercase)
      const uiAllowed = new Set(['preferences', 'history', 'save', 'load', 'help', 'about', 'quit', 'play', 'stop', 'continue', 'start', 'back', 'skip', 'auto', 'menu', 'return']);
      if (!(uiAllowed.has(lower) && /^[A-Z]/.test(withoutTags))) {
        return false;
      }
    }
    if (withoutTags.length < 3 || !/^[A-ZÀ-Ýa-zà-ÿ0-9]+[!?:.,]?$/.test(withoutTags)) {
      return false;
    }
  }

  // Filter raw Python expressions or code lines
  if (/(?:def |class |import |from |lambda |==|!=|<=|>=|\+=|-=|\*=)/.test(trimmed)) {
    return false;
  }

  return true;
}

export function extractStringsFromRpy(
  rpyContent: string,
  filePath: string,
  addEntry: AddEntryFn
): void {
  const lines = rpyContent.split(/\r?\n/);
  let inPythonBlock = false;
  let pythonIndent = 0;

  for (const rawLine of lines) {
    const indentMatch = rawLine.match(/^(\s*)/);
    const indent = indentMatch ? indentMatch[1].length : 0;
    const line = rawLine.trim();

    if (!line || line.startsWith('#')) continue;

    if (inPythonBlock) {
      if (indent <= pythonIndent) {
        inPythonBlock = false;
      }
    }

    if (/^(?:init(?:\s+-?\d+)?\s+)?python(?:\s+early)?\s*:/.test(line)) {
      inPythonBlock = true;
      pythonIndent = indent;
      continue;
    }

    // 1. Explicit translatable strings _("...") or __('...') or Notify("...") or Character("...") anywhere
    const fnStringRegex = /\b(?:_|__|Character|Notify|renpy\.notify|Tooltip)\s*\(\s*(?:_\(\s*)?(["'])((?:\\.|(?!\1).){2,420})\1/g;
    let m: RegExpExecArray | null;
    while ((m = fnStringRegex.exec(line)) !== null) {
      const cleaned = unescapeRenpyLiteral(m[2]);
      if (looksLikeRenpyPlayerText(cleaned)) {
        addEntry('renpy', filePath, 'Ren\'Py UI / Personagem / _()', cleaned);
      }
    }

    if (inPythonBlock || line.startsWith('$')) {
      continue;
    }

    // Skip non-text Ren'Py resource/flow statements
    if (/^(?:scene|show|hide|play|queue|stop|image|jump|call|label|style|transform|use|add|font|background|hover_background|idle_background|selected_background|insensitive_background|icon|sound|activate_sound|hover_sound|key|timer|on|import|from)\b/i.test(line)) {
      continue;
    }

    // 2. Screen UI elements: text "...", textbutton "...", tooltip "..."
    const uiMatch = line.match(/^(?:textbutton|text|tooltip)\s+(?:_\(\s*)?(["'])((?:\\.|(?!\1).){2,420})\1/);
    if (uiMatch) {
      const cleaned = unescapeRenpyLiteral(uiMatch[2]);
      if (looksLikeRenpyPlayerText(cleaned)) {
        addEntry('renpy', filePath, 'Ren\'Py Screen / Botão', cleaned);
      }
      continue;
    }

    // 3. Menu choice: "Choice text": or "Choice text" if ...:
    const menuMatch = line.match(/^(["'])((?:\\.|(?!\1).){2,360})\1\s*(?:if\s+.+)?\s*:\s*(?:#.*)?$/);
    if (menuMatch) {
      const cleaned = unescapeRenpyLiteral(menuMatch[2]);
      if (looksLikeRenpyPlayerText(cleaned)) {
        addEntry('renpy', filePath, 'Ren\'Py Escolha de Menu', cleaned);
      }
      continue;
    }

    // 4. Dialogue line: `"Text"` or `speaker "Text"` or `"Speaker" "Text"`
    const sayMatch = line.match(
      /^(?:([a-zA-Z_][a-zA-Z0-9_]*)|(["'])((?:\\.|(?!\2).){1,60})\2)?\s*(["'])((?:\\.|(?!\4).){2,450})\4(?:\s+(?:with|nointeract|multiple|id)\b.*)?\s*(?:#.*)?$/
    );
    if (sayMatch) {
      if (sayMatch[3]) {
        const speaker = unescapeRenpyLiteral(sayMatch[3]);
        if (looksLikeRenpyPlayerText(speaker)) {
          addEntry('renpy', filePath, 'Ren\'Py Personagem', speaker);
        }
      }
      const dialogue = unescapeRenpyLiteral(sayMatch[5]);
      if (looksLikeRenpyPlayerText(dialogue)) {
        addEntry('renpy', filePath, 'Ren\'Py Diálogo', dialogue);
      }
    }
  }
}

/**
 * Sequential Python pickle protocol 0-5 string extractor with strict bounds checking.
 * Extracts exact UTF-8 string literals without decoding arbitrary binary bytes.
 */
export function extractPickleStrings(buf: Buffer): string[] {
  const strings: string[] = [];
  let pos = 0;
  const len = buf.length;

  const readLineEnd = (): number => {
    const idx = buf.indexOf(0x0a, pos);
    return idx === -1 ? len : idx + 1;
  };

  while (pos < len) {
    const op = buf[pos++];

    switch (op) {
      // STOP
      case 0x2e: // '.'
        return strings;

      // 0-byte opcodes
      case 0x28: // '(' MARK
      case 0x29: // ')' TUPLE
      case 0x5d: // ']' EMPTY_LIST
      case 0x7d: // '}' EMPTY_DICT
      case 0x65: // 'e' APPENDS
      case 0x61: // 'a' APPEND
      case 0x73: // 's' SETITEM
      case 0x75: // 'u' SETITEMS
      case 0x74: // 't' TUPLE
      case 0x6c: // 'l' LIST
      case 0x64: // 'd' DICT
      case 0x4e: // 'N' NONE
      case 0x30: // '0' POP
      case 0x31: // '1' POP_MARK
      case 0x32: // '2' DUP
      case 0x52: // 'R' REDUCE
      case 0x62: // 'b' BUILD
      case 0x6f: // 'o' OBJ
      case 0x51: // 'Q' BINPERSID
      case 0x81: // NEWOBJ
      case 0x85: // TUPLE1
      case 0x86: // TUPLE2
      case 0x87: // TUPLE3
      case 0x88: // NEWTRUE
      case 0x89: // NEWFALSE
      case 0x8f: // EMPTY_SET
      case 0x90: // ADDITEMS
      case 0x91: // FROZENSET
      case 0x92: // NEWOBJ_EX
      case 0x93: // STACK_GLOBAL
      case 0x94: // MEMOIZE
      case 0x97: // NEXT_BUFFER
      case 0x98: // READONLY_BUFFER
        break;

      // 1-byte operand
      case 0x80: // PROTO
      case 0x4b: // 'K' BININT1
      case 0x68: // 'h' BINGET
      case 0x71: // 'q' BINPUT
        pos += 1;
        break;

      // 2-byte operand
      case 0x4d: // 'M' BININT2
        pos += 2;
        break;

      // 4-byte operand
      case 0x4a: // 'J' BININT
      case 0x6a: // 'j' LONG_BINGET
      case 0x72: // 'r' LONG_BINPUT
        pos += 4;
        break;

      // 8-byte operand
      case 0x47: // 'G' BINFLOAT
      case 0x95: // FRAME
        pos += 8;
        break;

      // 1-byte length + N bytes (non-text)
      case 0x8a: // LONG1
      case 0x43: { // 'C' SHORT_BINBYTES
        if (pos >= len) return strings;
        const n = buf[pos++];
        pos += n;
        break;
      }

      // 4-byte LE length + N bytes (non-text)
      case 0x8b: // LONG4
      case 0x42: { // 'B' BINBYTES
        if (pos + 4 > len) return strings;
        const n = buf.readUInt32LE(pos);
        pos += 4 + n;
        break;
      }

      // 8-byte LE length + N bytes (non-text)
      case 0x8e: // BINBYTES8
      case 0x96: { // BYTEARRAY8
        if (pos + 8 > len) return strings;
        const lo = buf.readUInt32LE(pos);
        const hi = buf.readUInt32LE(pos + 4);
        pos += 8 + hi * 4294967296 + lo;
        break;
      }

      // 1-byte length UTF-8 / string
      case 0x8c: // SHORT_BINUNICODE
      case 0x55: { // 'U' SHORT_BINSTRING
        if (pos >= len) return strings;
        const n = buf[pos++];
        if (pos + n > len) return strings;
        if (n >= 2 && n <= 600) {
          strings.push(buf.subarray(pos, pos + n).toString('utf-8'));
        }
        pos += n;
        break;
      }

      // 4-byte LE length UTF-8 / string
      case 0x58: // 'X' BINUNICODE
      case 0x54: { // 'T' BINSTRING
        if (pos + 4 > len) return strings;
        const n = buf.readUInt32LE(pos);
        pos += 4;
        if (pos + n > len) return strings;
        if (n >= 2 && n <= 1200) {
          strings.push(buf.subarray(pos, pos + n).toString('utf-8'));
        }
        pos += n;
        break;
      }

      // 8-byte LE length UTF-8
      case 0x8d: { // BINUNICODE8
        if (pos + 8 > len) return strings;
        const lo = buf.readUInt32LE(pos);
        const hi = buf.readUInt32LE(pos + 4);
        const n = hi * 4294967296 + lo;
        pos += 8;
        if (pos + n > len) return strings;
        if (n >= 2 && n <= 1200) {
          strings.push(buf.subarray(pos, pos + n).toString('utf-8'));
        }
        pos += n;
        break;
      }

      // Text-mode newline-terminated opcodes (2 lines for GLOBAL / INST)
      case 0x63: // 'c' GLOBAL
      case 0x69: // 'i' INST
        pos = readLineEnd();
        pos = readLineEnd();
        break;

      case 0x49: // 'I' INT
      case 0x46: // 'F' FLOAT
      case 0x4c: // 'L' LONG
      case 0x53: // 'S' STRING
      case 0x56: // 'V' UNICODE
      case 0x67: // 'g' GET
      case 0x70: // 'p' PUT
      case 0x50: // 'P' PERSID
        pos = readLineEnd();
        break;

      default:
        // Unknown opcode: stop safely rather than misaligning stream
        return strings;
    }
  }

  return strings;
}

export function extractStringsFromRpyc(
  buf: Buffer,
  filePath: string,
  addEntry: AddEntryFn
): void {
  const pickleBuffers: Buffer[] = [];
  const magic = buf.subarray(0, 10).toString('ascii');

  if (magic === 'RENPY RPC2') {
    let offset = 10;
    while (offset + 12 <= buf.length) {
      const slot = buf.readUInt32LE(offset);
      const start = buf.readUInt32LE(offset + 4);
      const length = buf.readUInt32LE(offset + 8);
      offset += 12;
      if (slot === 0) break;
      if (start + length <= buf.length && length > 0 && length <= MAX_RPYC_INFLATE_BYTES) {
        try {
          const inflated = zlib.inflateSync(buf.subarray(start, start + length), {
            maxOutputLength: MAX_RPYC_INFLATE_BYTES,
          });
          pickleBuffers.push(inflated);
          // Slot 1 contains the primary AST; avoid duplicating slot 2 if slot 1 already parsed
          if (slot === 1) break;
        } catch {
          // Ignore corrupt slot
        }
      }
    }
  } else {
    // Legacy .rpyc v1 (plain zlib stream)
    try {
      const inflated = zlib.inflateSync(buf, { maxOutputLength: MAX_RPYC_INFLATE_BYTES });
      pickleBuffers.push(inflated);
    } catch {
      // Not valid zlib
    }
  }

  for (const pickleBuf of pickleBuffers) {
    const rawStrings = extractPickleStrings(pickleBuf);
    for (const raw of rawStrings) {
      const cleaned = raw.replace(/\s+/g, ' ').trim();
      if (looksLikeRenpyPlayerText(cleaned)) {
        addEntry('renpy', filePath, 'Ren\'Py Script Compilado (.rpyc)', cleaned);
      }
    }
  }
}

export async function extractStringsFromGameZip(
  zipBuffer: Buffer,
  addEntry: AddEntryFn
): Promise<{ hasNativePtBr: boolean }> {
  let hasNativePtBr = false;
  try {
    const zip = await JSZip.loadAsync(zipBuffer);
    let inspectedBytes = 0;

    // Inspect .rpy first, then .rpyc, then .json
    const entries = Object.values(zip.files).filter((f) => !f.dir);
    entries.sort((a, b) => {
      const rank = (n: string) =>
        n.endsWith('.rpy') ? 3 : n.endsWith('.rpyc') ? 2 : n.endsWith('.json') ? 1 : 0;
      return rank(b.name) - rank(a.name);
    });

    for (const entry of entries) {
      const safeName = sanitizeRelativePath(entry.name);
      if (/(?:^|\/)tl\/(?:portuguese|pt[-_]?br)\//i.test(safeName)) {
        hasNativePtBr = true;
      }

      if (!/\.(rpy|rpyc|json)$/i.test(safeName)) continue;
      if (inspectedBytes >= MAX_ZIP_SCRIPT_INSPECT_BYTES) break;

      const fileBuf = await entry.async('nodebuffer');
      if (fileBuf.byteLength > MAX_ZIP_SINGLE_SCRIPT_BYTES) continue;
      inspectedBytes += fileBuf.byteLength;

      const labelPath = `game.zip/${safeName}`;
      if (safeName.endsWith('.rpy')) {
        extractStringsFromRpy(fileBuf.toString('utf-8'), labelPath, addEntry);
      } else if (safeName.endsWith('.rpyc')) {
        extractStringsFromRpyc(fileBuf, labelPath, addEntry);
      } else if (safeName.endsWith('.json')) {
        try {
          const parsed = JSON.parse(fileBuf.toString('utf-8'));
          const visit = (val: unknown, keyPath: string) => {
            if (typeof val === 'string') {
              const cleaned = val.trim();
              if (looksLikeRenpyPlayerText(cleaned)) {
                addEntry('renpy', labelPath, `JSON Ren'Py (${keyPath || 'raiz'})`, cleaned);
              }
            } else if (Array.isArray(val)) {
              val.forEach((it, i) => visit(it, `${keyPath}[${i}]`));
            } else if (val && typeof val === 'object') {
              for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
                visit(v, keyPath ? `${keyPath}.${k}` : k);
              }
            }
          };
          visit(parsed, '');
        } catch {
          // Ignore malformed JSON
        }
      }
    }
  } catch {
    // Ignore malformed zip
  }
  return { hasNativePtBr };
}

export function buildRenpyDictJson(
  exactMap: Record<string, string>,
  lowerMap: Record<string, string>,
  prefixPairs: Array<[string, string]>
): string {
  return JSON.stringify(
    {
      exact: exactMap,
      lower: lowerMap,
      prefixes: prefixPairs,
    },
    null,
    2
  );
}

export function generateRenpyPtBrScript(): string {
  return `# LudoBR PT-BR Real-Time Compatibility Hook for Ren'Py Web
init 999 python:
    import json as _ludobr_json

    _LUDOBR_EXACT = {}
    _LUDOBR_LOWER = {}
    _LUDOBR_PREFIXES = []
    _LUDOBR_TRANSLATED_CACHE = set()

    for _dict_candidate in ("ludobr_ptbr_dict.json", "game/ludobr_ptbr_dict.json"):
        try:
            with renpy.open_file(_dict_candidate) as _lf:
                _raw_data = _lf.read().decode("utf-8")
                _parsed_data = _ludobr_json.loads(_raw_data)
                _LUDOBR_EXACT = _parsed_data.get("exact", {})
                _LUDOBR_LOWER = _parsed_data.get("lower", {})
                _LUDOBR_PREFIXES = _parsed_data.get("prefixes", [])
                for _tv in _LUDOBR_EXACT.values():
                    if _tv:
                        _LUDOBR_TRANSLATED_CACHE.add(_tv)
                break
        except Exception:
            pass

    def _ludobr_is_text(val):
        try:
            return isinstance(val, basestring)
        except NameError:
            return isinstance(val, str)

    def _ludobr_lookup(s):
        if not s or not _ludobr_is_text(s):
            return s
        stripped = s.strip()
        if len(stripped) < 2 or stripped in _LUDOBR_TRANSLATED_CACHE:
            return s

        lead = s[:len(s) - len(s.lstrip())]
        trail = s[len(s.rstrip()):]

        if stripped in _LUDOBR_EXACT:
            out = _LUDOBR_EXACT[stripped]
            _LUDOBR_TRANSLATED_CACHE.add(out)
            return lead + out + trail

        low = stripped.lower()
        if low in _LUDOBR_LOWER:
            out = _LUDOBR_LOWER[low]
            _LUDOBR_TRANSLATED_CACHE.add(out)
            return lead + out + trail

        for pair in _LUDOBR_PREFIXES:
            if len(pair) != 2:
                continue
            orig_p, trans_p = pair[0], pair[1]
            if len(stripped) > len(orig_p) and stripped.startswith(orig_p):
                rest = stripped[len(orig_p):]
                if rest and (rest[0] in (" ", ":", "-") or rest.lstrip().isdigit()):
                    return lead + trans_p + rest + trail

        return s

    _ludobr_prev_filter = getattr(config, "say_menu_text_filter", None)
    _ludobr_prev_replace = getattr(config, "replace_text", None)

    def _ludobr_say_menu_filter(s):
        if _ludobr_prev_filter is not None:
            try:
                s = _ludobr_prev_filter(s)
            except Exception:
                pass
        return _ludobr_lookup(s)

    def _ludobr_replace_text(s):
        if _ludobr_prev_replace is not None:
            try:
                s = _ludobr_prev_replace(s)
            except Exception:
                pass
        return _ludobr_lookup(s)

    config.say_menu_text_filter = _ludobr_say_menu_filter
    config.replace_text = _ludobr_replace_text
`;
}

export async function patchRenpyGameZip(
  zipBuffer: Buffer,
  dictJson: string,
  rpyScript: string
): Promise<Buffer> {
  const zip = await JSZip.loadAsync(zipBuffer);
  const names = Object.keys(zip.files);
  const usesGamePrefix = names.some((n) => /^game\//i.test(n));
  const prefix = usesGamePrefix ? 'game/' : '';

  zip.file(`${prefix}ludobr_ptbr_dict.json`, dictJson);
  zip.file(`${prefix}zz_ludobr_ptbr.rpy`, rpyScript);

  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

export function appendRenpyProgressiveEntries(txtContent: string): string {
  const lines = txtContent.split(/\r?\n/).filter((l) => l.trim().length > 0);
  const additions = ['+ game/ludobr_ptbr_dict.json', '+ game/zz_ludobr_ptbr.rpy'];
  for (const item of additions) {
    const fileOnly = item.replace(/^[+\-!]\s+/, '');
    if (!lines.some((l) => l.includes(fileOnly))) {
      lines.push(item);
    }
  }
  return lines.join('\n') + '\n';
}
