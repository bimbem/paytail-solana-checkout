import {
  ACTIONS_CORS_HEADERS,
  buildActionGetResponse,
  buildActionIconSvg,
  executeActionPost,
  getActionsJson,
} from './actions.ts';
import { isValidSolanaAddress } from './base58.ts';
import { TtlCache } from './cache.ts';
import { CoinGeckoClient } from './coingecko.ts';
import { CURRENCY_CATALOG, convertFiatToUsd, normalizeCurrency } from './currencies.ts';
import { InvoiceStore } from './invoices.ts';
import { SAFETY_DISCLAIMER, getLegalBundle } from './legal.ts';
import { IpRateLimiter, extractClientIp } from './rate-limit.ts';
import { evaluateWalletSpendability } from './shield.ts';
import { WALLET_PRESETS } from './snapshots.ts';
import { buildCheckoutTransaction } from './solana.ts';
import type {
  CheckoutMode,
  CurrencyCode,
  DataMode,
  Invoice,
  SpendableTokenEvaluation,
  WorkerRuntimeEnv,
} from './types.ts';
import { CHECKOUT_MODES, DATA_MODES, SUPPORTED_CURRENCIES } from './types.ts';

export interface PayTailRouterOptions {
  cache?: TtlCache;
  rateLimiter?: IpRateLimiter;
  invoiceStore?: InvoiceStore;
  fetchFn?: (input: string, init?: RequestInit) => Promise<Response>;
}

const MAX_JSON_BODY_BYTES = 64 * 1024;

function jsonResponse(data: unknown, status = 200, extraHeaders?: Record<string, string>): Response {
  const headers = new Headers({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  if (extraHeaders) {
    for (const [k, v] of Object.entries(extraHeaders)) {
      headers.set(k, v);
    }
  }
  return new Response(JSON.stringify(data), { status, headers });
}

async function readBoundedJson<T>(request: Request): Promise<T> {
  const contentLength = Number(request.headers.get('content-length') || '0');
  if (contentLength > MAX_JSON_BODY_BYTES) {
    throw new Error('Request payload exceeds 64KB limit');
  }
  const text = await request.text();
  if (text.length > MAX_JSON_BODY_BYTES) {
    throw new Error('Request payload exceeds 64KB limit');
  }
  if (!text.trim()) {
    return {} as T;
  }
  return JSON.parse(text) as T;
}

function combineDataModes(modes: DataMode[]): DataMode {
  if (modes.includes(DATA_MODES.HYBRID_LIVE)) return DATA_MODES.HYBRID_LIVE;
  if (modes.every((m) => m === DATA_MODES.LIVE)) return DATA_MODES.LIVE;
  if (modes.some((m) => m === DATA_MODES.LIVE)) return DATA_MODES.HYBRID_LIVE;
  return DATA_MODES.SAMPLE_SNAPSHOT;
}

export function createPayTailHandler(options: PayTailRouterOptions = {}) {
  const cache = options.cache ?? new TtlCache(500);
  const rateLimiter = options.rateLimiter ?? new IpRateLimiter(60, 60_000);
  const invoiceStore = options.invoiceStore ?? new InvoiceStore();
  const fetchFn = options.fetchFn;

  return async function handleRequest(
    request: Request,
    env: WorkerRuntimeEnv,
    _ctx?: ExecutionContext,
  ): Promise<Response> {
    const url = new URL(request.url);
    const pathname = url.pathname;
    const method = request.method.toUpperCase();

    try {
      // Solana Actions / Blinks CORS preflight + actions.json
      if (pathname === '/actions.json') {
        if (method === 'OPTIONS') {
          return new Response(null, { status: 204, headers: ACTIONS_CORS_HEADERS });
        }
        if (method === 'GET') {
          return jsonResponse(getActionsJson(), 200, ACTIONS_CORS_HEADERS);
        }
        return jsonResponse({ error: 'Method not allowed' }, 405, ACTIONS_CORS_HEADERS);
      }

      const isActionRoute = pathname.startsWith('/api/actions/');
      if (isActionRoute && method === 'OPTIONS') {
        return new Response(null, { status: 204, headers: ACTIONS_CORS_HEADERS });
      }

      // Per-IP rate limiting across /api/*
      let rateHeaders: Record<string, string> = {};
      if (pathname.startsWith('/api/')) {
        const ip = extractClientIp(request);
        const rl = rateLimiter.check(ip);
        rateHeaders = rateLimiter.headersFor(rl);
        if (!rl.allowed) {
          return jsonResponse(
            {
              error: 'Rate limit exceeded (60 requests/min per IP). Please pause briefly and retry.',
              retryAfterSeconds: rl.retryAfterSeconds,
            },
            429,
            { ...rateHeaders, ...(isActionRoute ? ACTIONS_CORS_HEADERS : {}) },
          );
        }
      }

      // Hard prohibition against exposing raw CoinGecko proxy paths (§4.1.6)
      if (pathname === '/api/cg' || pathname.startsWith('/api/cg/')) {
        return jsonResponse(
          { error: 'Not found: No raw CoinGecko proxy endpoint is exposed.' },
          404,
          rateHeaders,
        );
      }

      const coingecko = new CoinGeckoClient({
        apiKey: env.COINGECKO_API_KEY,
        baseUrl: env.COINGECKO_BASE_URL,
        solanaMainnetRpc: env.SOLANA_MAINNET_RPC,
        cache,
        fetchFn,
      });

      const devnetRpcUrl = env.SOLANA_DEVNET_RPC || 'https://api.devnet.solana.com';
      const mainnetRpcUrl = env.SOLANA_MAINNET_RPC || 'https://api.mainnet-beta.solana.com';

      if (pathname === '/api/health' && method === 'GET') {
        const { snapshot } = await coingecko.getFxRates();
        const tier = coingecko.getTierInfo();
        return jsonResponse(
          {
            ok: true,
            app: env.APP_NAME || 'PayTail',
            dataMode: snapshot.dataMode,
            hasApiKeyConfigured: coingecko.hasLiveKey(),
            coingeckoTier: tier.tierLabel,
            coingeckoBaseUrl: tier.baseUrl,
            supportedCurrenciesCount: SUPPORTED_CURRENCIES.length,
            cache: cache.getStats(),
            timestamp: new Date().toISOString(),
          },
          200,
          rateHeaders,
        );
      }

      if (pathname === '/api/legal' && method === 'GET') {
        return jsonResponse(getLegalBundle(), 200, rateHeaders);
      }

      if (pathname === '/api/fx-rates' && method === 'GET') {
        const { snapshot, endpointsUsed } = await coingecko.getFxRates();
        return jsonResponse(
          {
            ...snapshot,
            currencies: SUPPORTED_CURRENCIES.map((code) => CURRENCY_CATALOG[code]),
            walletPresets: WALLET_PRESETS,
            cgEndpointsUsed: endpointsUsed,
            attribution: getLegalBundle().attribution,
            disclaimer: SAFETY_DISCLAIMER,
          },
          200,
          rateHeaders,
        );
      }

      if (pathname === '/api/invoices' && method === 'GET') {
        const { snapshot } = await coingecko.getFxRates();
        return jsonResponse(
          {
            invoices: invoiceStore.list(snapshot),
            dataMode: snapshot.dataMode,
          },
          200,
          rateHeaders,
        );
      }

      if (pathname === '/api/invoices' && method === 'POST') {
        const body = await readBoundedJson<{
          merchantName?: string;
          memo?: string;
          recipient?: string;
          fiatCurrency?: string;
          fiatAmount?: number;
        }>(request);

        let currency: CurrencyCode;
        try {
          currency = normalizeCurrency(body.fiatCurrency || 'USD');
        } catch (err) {
          return jsonResponse(
            { error: err instanceof Error ? err.message : 'Unsupported currency' },
            400,
            rateHeaders,
          );
        }
        const amount = Number(body.fiatAmount);
        if (!Number.isFinite(amount) || amount <= 0) {
          return jsonResponse({ error: 'fiatAmount must be a positive number' }, 400, rateHeaders);
        }

        const { snapshot } = await coingecko.getFxRates();
        const invoice = invoiceStore.create(
          {
            merchantName: body.merchantName || 'PayTail Merchant',
            memo: body.memo || 'Everyday Purchase',
            recipient: body.recipient || '',
            fiatCurrency: currency,
            fiatAmount: amount,
          },
          snapshot,
        );

        console.log(
          JSON.stringify({
            event: 'invoice_created',
            invoiceId: invoice.id,
            fiatCurrency: invoice.fiatCurrency,
            usdAmount: invoice.usdAmount,
            dataMode: invoice.dataMode,
          }),
        );

        return jsonResponse(
          {
            invoice,
            blinkUrl: `${url.origin}${invoice.blinkPath}`,
            shareUrl: `${url.origin}${invoice.sharePath}`,
            disclaimer: SAFETY_DISCLAIMER,
          },
          201,
          rateHeaders,
        );
      }

      if (pathname.startsWith('/api/invoices/') && method === 'GET') {
        const id = decodeURIComponent(pathname.slice('/api/invoices/'.length));
        const { snapshot } = await coingecko.getFxRates();
        const invoice = invoiceStore.get(id, snapshot);
        if (!invoice) {
          return jsonResponse({ error: `Invoice "${id}" not found` }, 404, rateHeaders);
        }
        return jsonResponse(
          {
            invoice,
            blinkUrl: `${url.origin}${invoice.blinkPath}`,
            shareUrl: `${url.origin}${invoice.sharePath}`,
          },
          200,
          rateHeaders,
        );
      }

      if (pathname === '/api/wallet-spendable' && method === 'POST') {
        const body = await readBoundedJson<{
          address?: string;
          invoiceId?: string;
          fiatCurrency?: string;
          fiatAmount?: number;
          amountUsd?: number;
        }>(request);

        const walletAddress = (body.address || '').trim();
        if (!isValidSolanaAddress(walletAddress)) {
          return jsonResponse(
            { error: 'Please provide a valid Solana wallet address (Base58 32-byte public key).' },
            400,
            rateHeaders,
          );
        }

        const { snapshot: fx, endpointsUsed: fxEndpoints } = await coingecko.getFxRates();
        let fiatCurrency: CurrencyCode = 'USD';
        let invoiceFiatAmount = 25;
        let invoiceUsdAmount = 25;

        if (body.invoiceId) {
          const invoice = invoiceStore.get(body.invoiceId, fx);
          if (!invoice) {
            return jsonResponse({ error: `Invoice "${body.invoiceId}" not found` }, 404, rateHeaders);
          }
          fiatCurrency = invoice.fiatCurrency;
          invoiceFiatAmount = invoice.fiatAmount;
          invoiceUsdAmount = invoice.usdAmount;
        } else if (body.fiatCurrency && body.fiatAmount) {
          fiatCurrency = normalizeCurrency(body.fiatCurrency);
          invoiceFiatAmount = Number(body.fiatAmount);
          if (!Number.isFinite(invoiceFiatAmount) || invoiceFiatAmount <= 0) {
            return jsonResponse({ error: 'fiatAmount must be positive' }, 400, rateHeaders);
          }
          invoiceUsdAmount = convertFiatToUsd(invoiceFiatAmount, fiatCurrency, fx.ratesPerUsd);
        } else if (body.amountUsd) {
          invoiceUsdAmount = Number(body.amountUsd);
          if (!Number.isFinite(invoiceUsdAmount) || invoiceUsdAmount <= 0) {
            return jsonResponse({ error: 'amountUsd must be positive' }, 400, rateHeaders);
          }
          invoiceFiatAmount = invoiceUsdAmount;
        }

        const walletRes = await coingecko.getWalletBalances(walletAddress);
        const nonSpoofHoldings = walletRes.holdings.filter((h) => h.valueUsd !== null);
        const multiRes = await coingecko.getTokensMultiMetadata(
          nonSpoofHoldings.map((h) => h.normalizedAddress),
        );

        let anySecurityLive = false;
        const secResults = await Promise.all(
          nonSpoofHoldings.map(async (h) => {
            const multiMeta = multiRes.byAddress.get(h.normalizedAddress);
            if (multiMeta) {
              if (h.totalReserveInUsd === null && multiMeta.totalReserveInUsd !== null) {
                h.totalReserveInUsd = multiMeta.totalReserveInUsd;
              }
              if (!h.imageUrl && multiMeta.imageUrl) {
                h.imageUrl = multiMeta.imageUrl;
              }
              if (h.name.startsWith('SPL ') && multiMeta.name) {
                h.name = multiMeta.name;
              }
              if (h.symbol.length === 5 && multiMeta.symbol) {
                h.symbol = multiMeta.symbol;
              }
            }
            const secRes = await coingecko.getTokenSecurityAndPools(h.normalizedAddress);
            if (secRes.liveSucceeded) anySecurityLive = true;
            return { address: h.normalizedAddress, secRes };
          }),
        );

        const securityByAddress = new Map(secResults.map((r) => [r.address, r.secRes.security]));
        const evaluated = evaluateWalletSpendability({
          holdings: walletRes.holdings,
          securityByAddress,
          invoiceUsdAmount,
          fiatCurrency,
          ratesPerUsd: fx.ratesPerUsd,
        });

        const cgEndpointsUsed = Array.from(
          new Set([
            ...fxEndpoints,
            ...walletRes.endpointsUsed,
            ...multiRes.endpointsUsed,
            ...secResults.flatMap((r) => r.secRes.endpointsUsed),
          ]),
        );

        const combinedMode = combineDataModes([
          fx.dataMode,
          walletRes.dataMode,
          multiRes.liveSucceeded || anySecurityLive ? DATA_MODES.LIVE : walletRes.dataMode,
        ]);

        const preset = WALLET_PRESETS.find((p) => p.address === walletAddress) ?? null;
        const fallbackNotes = [fx.fallbackReason, walletRes.fallbackReason].filter(Boolean).join(' | ');

        return jsonResponse(
          {
            walletAddress,
            presetLabel: preset?.label ?? null,
            fiatCurrency,
            invoiceFiatAmount,
            invoiceUsdAmount: Number(invoiceUsdAmount.toFixed(2)),
            dataMode: combinedMode,
            fallbackReason: fallbackNotes || undefined,
            scannedAt: new Date().toISOString(),
            ...evaluated,
            cgEndpointsUsed,
            disclaimer: SAFETY_DISCLAIMER,
          },
          200,
          rateHeaders,
        );
      }

      if (pathname === '/api/checkout/build-tx' && method === 'POST') {
        const body = await readBoundedJson<{
          invoiceId?: string;
          payerAddress?: string;
          tokenAddress?: string;
          mode?: string;
        }>(request);

        const payerAddress = (body.payerAddress || '').trim();
        if (!isValidSolanaAddress(payerAddress)) {
          return jsonResponse({ error: 'Invalid payer Solana public key' }, 400, rateHeaders);
        }

        const { snapshot: fx } = await coingecko.getFxRates();
        const invoice = invoiceStore.get(body.invoiceId || 'inv_kyoto_matcha', fx);
        if (!invoice) {
          return jsonResponse({ error: `Invoice "${body.invoiceId}" not found` }, 404, rateHeaders);
        }

        const mode: CheckoutMode =
          body.mode === CHECKOUT_MODES.MAINNET_JUPITER
            ? CHECKOUT_MODES.MAINNET_JUPITER
            : CHECKOUT_MODES.DEVNET_DEMO;

        const walletRes = await coingecko.getWalletBalances(payerAddress);
        const nonSpoof = walletRes.holdings.filter((h) => h.valueUsd !== null);
        const secEntries = await Promise.all(
          nonSpoof.map(async (h) => {
            const { security } = await coingecko.getTokenSecurityAndPools(h.normalizedAddress);
            return [h.normalizedAddress, security] as const;
          }),
        );

        const evaluated = evaluateWalletSpendability({
          holdings: walletRes.holdings,
          securityByAddress: new Map(secEntries),
          invoiceUsdAmount: invoice.usdAmount,
          fiatCurrency: invoice.fiatCurrency,
          ratesPerUsd: fx.ratesPerUsd,
        });

        const requestedToken = (body.tokenAddress || '').trim();
        let selected: SpendableTokenEvaluation | null = null;
        if (requestedToken) {
          const blockedMatch = evaluated.blockedTokens.find(
            (t) => t.address === requestedToken || t.normalizedAddress === requestedToken,
          );
          if (blockedMatch) {
            return jsonResponse(
              {
                error: blockedMatch.plainEnglishReason,
                reasonCode: blockedMatch.reasonCode,
              },
              400,
              rateHeaders,
            );
          }
          const quarantinedMatch = evaluated.quarantinedTokens.find((t) => t.address === requestedToken);
          if (quarantinedMatch) {
            return jsonResponse(
              {
                error: quarantinedMatch.plainEnglishReason,
                reasonCode: quarantinedMatch.reasonCode,
              },
              400,
              rateHeaders,
            );
          }
          selected =
            evaluated.spendableTokens.find(
              (t) => t.address === requestedToken || t.normalizedAddress === requestedToken,
            ) ?? null;
        } else {
          selected = evaluated.bestToSpend;
        }

        if (!selected) {
          return jsonResponse(
            { error: 'No eligible liquid token selected or available in this wallet for the invoice.' },
            400,
            rateHeaders,
          );
        }

        const built = await buildCheckoutTransaction({
          invoice,
          payerAddress,
          tokenEvaluation: selected,
          mode,
          devnetRpcUrl,
          mainnetRpcUrl,
          fetchFn,
        });

        return jsonResponse(built, 200, rateHeaders);
      }

      if (pathname.startsWith('/api/actions/icon/') && method === 'GET') {
        const rawId = pathname.slice('/api/actions/icon/'.length).replace(/\.svg$/i, '');
        const id = decodeURIComponent(rawId);
        const { snapshot: fx } = await coingecko.getFxRates();
        const invoice = invoiceStore.get(id, fx);
        if (!invoice) {
          return jsonResponse({ error: 'Invoice icon not found' }, 404, {
            ...rateHeaders,
            ...ACTIONS_CORS_HEADERS,
          });
        }
        return new Response(buildActionIconSvg(invoice), {
          status: 200,
          headers: {
            'Content-Type': 'image/svg+xml; charset=utf-8',
            'Cache-Control': 'public, max-age=300',
            ...ACTIONS_CORS_HEADERS,
          },
        });
      }

      if (pathname.startsWith('/api/actions/pay/')) {
        const invoiceId = decodeURIComponent(pathname.slice('/api/actions/pay/'.length));
        const { snapshot: fx } = await coingecko.getFxRates();
        const invoice: Invoice | null = invoiceStore.get(invoiceId, fx);

        if (!invoice) {
          return jsonResponse(
            { error: `Invoice "${invoiceId}" not found` },
            404,
            { ...rateHeaders, ...ACTIONS_CORS_HEADERS },
          );
        }

        if (method === 'GET') {
          return jsonResponse(
            buildActionGetResponse(invoice, url.origin),
            200,
            { ...rateHeaders, ...ACTIONS_CORS_HEADERS },
          );
        }

        if (method === 'POST') {
          const body = await readBoundedJson<{ account?: string }>(request);
          const account = (body.account || '').trim();
          const tokenParam = (url.searchParams.get('token') || 'auto').trim();
          const modeParam: CheckoutMode =
            url.searchParams.get('mode') === CHECKOUT_MODES.MAINNET_JUPITER
              ? CHECKOUT_MODES.MAINNET_JUPITER
              : CHECKOUT_MODES.DEVNET_DEMO;

          const postRes = await executeActionPost({
            invoice,
            account,
            tokenParam,
            mode: modeParam,
            coingecko,
            fx,
            devnetRpcUrl,
            mainnetRpcUrl,
          });

          return jsonResponse(postRes, 200, { ...rateHeaders, ...ACTIONS_CORS_HEADERS });
        }

        return jsonResponse(
          { error: 'Method not allowed for Solana Action' },
          405,
          { ...rateHeaders, ...ACTIONS_CORS_HEADERS },
        );
      }

      if (pathname.startsWith('/api/')) {
        return jsonResponse({ error: `Unknown API route: ${pathname}` }, 404, rateHeaders);
      }

      // Static asset serving inside Cloudflare Worker (env.ASSETS)
      if (env.ASSETS) {
        if (pathname.startsWith('/pay/')) {
          const indexUrl = new URL('/index.html', url.origin);
          return env.ASSETS.fetch(new Request(indexUrl.toString(), request));
        }
        return env.ASSETS.fetch(request);
      }

      return jsonResponse({ error: 'Not found' }, 404);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Internal server error';
      console.error(
        JSON.stringify({
          event: 'unhandled_error',
          method,
          path: pathname,
          error: message,
        }),
      );
      const isBadInput =
        error instanceof SyntaxError ||
        message.includes('Invalid') ||
        message.includes('Unsupported') ||
        message.includes('positive') ||
        message.includes('64KB');
      return jsonResponse(
        { error: message },
        isBadInput ? 400 : 500,
        pathname.startsWith('/api/actions/') ? ACTIONS_CORS_HEADERS : undefined,
      );
    }
  };
}
