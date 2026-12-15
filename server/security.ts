import dns from 'node:dns/promises';
import net from 'node:net';
import path from 'node:path';

const MAX_RESPONSE_BYTES = 15 * 1024 * 1024; // 15 MB per file
const FETCH_TIMEOUT_MS = 15000;
const MAX_REDIRECTS = 5;

function isPrivateIPv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 0 && parts[2] === 0) return true;
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a >= 224) return true; // multicast / reserved
  return false;
}

function isPrivateIPv6(ip: string): boolean {
  const normalized = ip.toLowerCase();
  if (normalized === '::1' || normalized === '::') return true;
  if (normalized.startsWith('fe80:')) return true; // link-local
  if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true; // ULA
  if (normalized.startsWith('::ffff:')) {
    const v4 = normalized.slice(7);
    if (net.isIPv4(v4)) return isPrivateIPv4(v4);
  }
  return false;
}

export function isBlockedIp(ip: string): boolean {
  if (net.isIPv4(ip)) return isPrivateIPv4(ip);
  if (net.isIPv6(ip)) return isPrivateIPv6(ip);
  return true;
}

export async function validateExternalUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('URL inválida. Informe um endereço completo com http:// ou https://.');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Apenas URLs HTTP ou HTTPS são permitidas.');
  }

  if (parsed.username || parsed.password) {
    throw new Error('URLs com credenciais embutidas não são permitidas.');
  }

  const hostname = parsed.hostname.toLowerCase();
  if (
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal')
  ) {
    throw new Error('Endereços locais ou internos não são permitidos.');
  }

  if (net.isIP(hostname)) {
    if (isBlockedIp(hostname)) {
      throw new Error('Endereços IP privados ou reservados não são permitidos.');
    }
    return parsed;
  }

  let resolved: Array<{ address: string; family: number }>;
  try {
    resolved = await dns.lookup(hostname, { all: true });
  } catch {
    throw new Error(`Não foi possível resolver o domínio "${hostname}".`);
  }

  if (!resolved.length) {
    throw new Error(`Nenhum endereço encontrado para "${hostname}".`);
  }

  for (const record of resolved) {
    if (isBlockedIp(record.address)) {
      throw new Error('O domínio informado aponta para um endereço de rede restrito.');
    }
  }

  return parsed;
}

export async function safeFetch(
  rawUrl: string,
  maxBytes: number = MAX_RESPONSE_BYTES
): Promise<{ response: Response; finalUrl: string; buffer: Buffer }> {
  let currentUrl = rawUrl;
  const timeoutMs = maxBytes > MAX_RESPONSE_BYTES ? 45000 : FETCH_TIMEOUT_MS;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const validated = await validateExternalUrl(currentUrl);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    let res: Response;
    try {
      res = await fetch(validated.toString(), {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'pt-BR,pt;q=0.9,en-US;q=0.8,en;q=0.7',
        },
      });
    } catch (err) {
      clearTimeout(timer);
      const msg = err instanceof Error ? err.message : 'Falha de conexão';
      throw new Error(`Erro ao acessar ${validated.hostname}: ${msg}`);
    }
    clearTimeout(timer);

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      if (!location) {
        throw new Error(`Redirecionamento inválido (${res.status}) em ${validated.toString()}`);
      }
      currentUrl = new URL(location, validated).toString();
      continue;
    }

    if (res.status === 429) {
      throw new Error(
        `O site ${validated.hostname} limitou temporariamente o acesso (429). Aguarde alguns segundos e tente novamente.`
      );
    }

    if (!res.ok) {
      throw new Error(`Servidor remoto retornou status ${res.status} para ${validated.pathname || '/'}`);
    }

    const contentLength = Number(res.headers.get('content-length') || '0');
    if (contentLength > maxBytes) {
      throw new Error(`Arquivo excede o limite de ${(maxBytes / (1024 * 1024)).toFixed(0)} MB.`);
    }

    const reader = res.body?.getReader();
    if (!reader) {
      return { response: res, finalUrl: validated.toString(), buffer: Buffer.alloc(0) };
    }

    const chunks: Uint8Array[] = [];
    let received = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        received += value.byteLength;
        if (received > maxBytes) {
          await reader.cancel();
          throw new Error(`Download cancelado: arquivo excedeu ${(maxBytes / (1024 * 1024)).toFixed(0)} MB.`);
        }
        chunks.push(value);
      }
    }

    return {
      response: res,
      finalUrl: validated.toString(),
      buffer: Buffer.concat(chunks),
    };
  }

  throw new Error('Muitos redirecionamentos ao tentar acessar a URL do jogo.');
}

export function sanitizeRelativePath(unsafePath: string): string {
  const cleaned = unsafePath
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .split('?')[0]
    .split('#')[0];

  const normalized = path.posix.normalize(cleaned);
  if (normalized === '.' || normalized === '' || normalized.startsWith('..')) {
    return 'index.html';
  }
  return normalized.replace(/^(\.\.\/)+/, '');
}
