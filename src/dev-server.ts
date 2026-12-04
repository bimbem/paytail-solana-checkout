import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type { WorkerRuntimeEnv } from './core/types.ts';
import worker from './worker.ts';

const ROOT_DIR = path.resolve(import.meta.dirname, '..');
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function parseEnvFile(filePath: string): Record<string, string> {
  if (!fs.existsSync(filePath)) return {};
  const out: Record<string, string> = {};
  const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIndex = line.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = line.slice(0, eqIndex).trim();
    let val = line.slice(eqIndex + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    out[key] = val;
  }
  return out;
}

export function loadRuntimeEnv(): WorkerRuntimeEnv & { PORT: number } {
  const devVars = parseEnvFile(path.join(ROOT_DIR, '.dev.vars'));
  const dotEnv = parseEnvFile(path.join(ROOT_DIR, '.env'));
  const merged = { ...devVars, ...dotEnv, ...process.env };
  const parsedPort = Number(merged.PORT || '4102');

  return {
    PORT: Number.isFinite(parsedPort) && parsedPort > 0 ? parsedPort : 4102,
    APP_NAME: merged.APP_NAME || 'PayTail',
    COINGECKO_API_KEY: merged.COINGECKO_API_KEY,
    COINGECKO_BASE_URL: merged.COINGECKO_BASE_URL || 'https://pro-api.coingecko.com/api/v3',
    SOLANA_NETWORK: merged.SOLANA_NETWORK || 'mainnet-beta',
    SOLANA_MAINNET_RPC: merged.SOLANA_MAINNET_RPC || 'https://api.mainnet-beta.solana.com',
    SOLANA_DEVNET_RPC: merged.SOLANA_DEVNET_RPC || 'https://api.devnet.solana.com',
  };
}

export function serveStaticFile(urlPathname: string): Response {
  let cleanPath = urlPathname === '/' || urlPathname.startsWith('/pay/') ? '/index.html' : urlPathname;
  try {
    cleanPath = decodeURIComponent(cleanPath);
  } catch {
    return new Response('Bad Request', { status: 400 });
  }

  const resolved = path.resolve(PUBLIC_DIR, `.${cleanPath}`);
  if (!resolved.startsWith(PUBLIC_DIR + path.sep) && resolved !== path.join(PUBLIC_DIR, 'index.html')) {
    return new Response('Forbidden', { status: 403 });
  }

  let target = resolved;
  if (!fs.existsSync(target) || fs.statSync(target).isDirectory()) {
    return new Response('Not Found', { status: 404 });
  }

  const ext = path.extname(target).toLowerCase();
  const mime = MIME_TYPES[ext] || 'application/octet-stream';
  const bytes = fs.readFileSync(target);
  return new Response(bytes, {
    status: 200,
    headers: {
      'Content-Type': mime,
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=300',
    },
  });
}

async function readNodeRequestBody(req: http.IncomingMessage): Promise<Uint8Array | undefined> {
  const method = (req.method || 'GET').toUpperCase();
  if (method === 'GET' || method === 'HEAD') return undefined;
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > 128 * 1024) {
      throw new Error('Body too large');
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

export function createPayTailDevServer(runtimeEnv = loadRuntimeEnv()) {
  const workerEnv: WorkerRuntimeEnv = {
    ...runtimeEnv,
    ASSETS: {
      fetch: async (req: Request) => serveStaticFile(new URL(req.url).pathname),
    },
  };

  const noopCtx = {
    waitUntil: (_promise: Promise<unknown>) => {},
    passThroughOnException: () => {},
  } as unknown as ExecutionContext;

  return http.createServer(async (req, res) => {
    try {
      const host = req.headers.host || `127.0.0.1:${runtimeEnv.PORT}`;
      const fullUrl = `http://${host}${req.url || '/'}`;
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) {
        if (v === undefined) continue;
        if (Array.isArray(v)) headers.set(k, v.join(', '));
        else headers.set(k, v);
      }

      const body = await readNodeRequestBody(req);
      const webRequest = new Request(fullUrl, {
        method: req.method || 'GET',
        headers,
        body: body ? Buffer.from(body) : undefined,
      });

      const pathname = new URL(fullUrl).pathname;
      const response =
        pathname.startsWith('/api/') || pathname === '/actions.json'
          ? await worker.fetch(webRequest, workerEnv, noopCtx)
          : serveStaticFile(pathname);

      res.statusCode = response.status;
      response.headers.forEach((val, key) => {
        res.setHeader(key, val);
      });
      const arrBuf = await response.arrayBuffer();
      res.end(Buffer.from(arrBuf));
    } catch (error) {
      res.statusCode = 500;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(
        JSON.stringify({
          error: error instanceof Error ? error.message : 'Internal dev server error',
        }),
      );
    }
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  const runtimeEnv = loadRuntimeEnv();
  const server = createPayTailDevServer(runtimeEnv);
  server.listen(runtimeEnv.PORT, '127.0.0.1', () => {
    const modeLabel = runtimeEnv.COINGECKO_API_KEY ? 'live/hybrid-coingecko' : 'sample-snapshot';
    console.log(
      JSON.stringify({
        event: 'paytail_dev_server_started',
        url: `http://127.0.0.1:${runtimeEnv.PORT}`,
        mode: modeLabel,
        coingeckoBaseUrl: runtimeEnv.COINGECKO_BASE_URL,
      }),
    );
  });
}
