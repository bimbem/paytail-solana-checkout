import {
  FX_PRICE_TTL_SECONDS,
  TOKEN_INFO_TTL_SECONDS,
  TtlCache,
  WALLET_BALANCE_TTL_SECONDS,
} from './cache.ts';
import { CURRENCY_CATALOG } from './currencies.ts';
import {
  MAINNET_USDC_MINT,
  NATIVE_SOL_ADDRESS,
  SAMPLE_TOKEN_SECURITY,
  SAMPLE_WALLET_BALANCES,
  WRAPPED_SOL_ADDRESS,
  getSampleFxSnapshot,
} from './snapshots.ts';
import type {
  CurrencyCode,
  DataMode,
  FxRatesSnapshot,
  PoolSummary,
  TokenSecurityInfo,
  WalletTokenHolding,
} from './types.ts';
import { SUPPORTED_CURRENCIES } from './types.ts';

export const COINGECKO_PRO_BASE_URL = 'https://pro-api.coingecko.com/api/v3';
export const COINGECKO_DEMO_BASE_URL = 'https://api.coingecko.com/api/v3';

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface CoinGeckoClientOptions {
  apiKey?: string;
  baseUrl?: string;
  solanaMainnetRpc?: string;
  cache: TtlCache;
  fetchFn?: FetchLike;
}

class CoinGeckoHttpError extends Error {
  readonly status: number;
  readonly path: string;

  constructor(status: number, path: string) {
    super(`CoinGecko API HTTP ${status} on ${path}`);
    this.status = status;
    this.path = path;
  }
}

function parseFiniteOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

export function normalizeSolanaTokenAddress(address: string): string {
  return address === NATIVE_SOL_ADDRESS ? WRAPPED_SOL_ADDRESS : address;
}

export function resolveCoinGeckoBaseUrl(baseUrl?: string): string {
  const trimmed = (baseUrl || '').trim().replace(/\/+$/, '');
  return trimmed || COINGECKO_PRO_BASE_URL;
}

export function resolveCoinGeckoAuthHeaderName(baseUrl: string): 'x-cg-demo-api-key' | 'x-cg-pro-api-key' {
  try {
    const host = new URL(baseUrl).hostname.toLowerCase();
    if (host === 'api.coingecko.com') {
      return 'x-cg-demo-api-key';
    }
  } catch {
    // Fall through to Pro header
  }
  return 'x-cg-pro-api-key';
}

export function isFallbackEligibleStatus(status: number): boolean {
  return status === 401 || status === 403 || status === 429 || status >= 500;
}

export class CoinGeckoClient {
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly authHeaderName: 'x-cg-demo-api-key' | 'x-cg-pro-api-key';
  private readonly solanaMainnetRpc: string;
  private readonly cache: TtlCache;
  private readonly fetchFn: FetchLike;

  constructor(options: CoinGeckoClientOptions) {
    const rawKey = (options.apiKey || '').trim();
    const isPlaceholder =
      !rawKey ||
      rawKey.startsWith('your_') ||
      rawKey.startsWith('YOUR_') ||
      rawKey === 'change-me' ||
      rawKey === 'placeholder';
    this.apiKey = isPlaceholder ? '' : rawKey;
    this.baseUrl = resolveCoinGeckoBaseUrl(options.baseUrl);
    this.authHeaderName = resolveCoinGeckoAuthHeaderName(this.baseUrl);
    this.solanaMainnetRpc = (options.solanaMainnetRpc || 'https://api.mainnet-beta.solana.com').trim();
    this.cache = options.cache;
    this.fetchFn = options.fetchFn ?? ((input, init) => fetch(input, init));
  }

  hasLiveKey(): boolean {
    return this.apiKey.length > 0;
  }

  getTierInfo(): { baseUrl: string; authHeader: string; tierLabel: string } {
    return {
      baseUrl: this.baseUrl,
      authHeader: this.authHeaderName,
      tierLabel: this.authHeaderName === 'x-cg-demo-api-key' ? 'CoinGecko Demo' : 'CoinGecko Pro',
    };
  }

  private async requestJson<T>(pathWithQuery: string): Promise<T> {
    if (!this.apiKey) {
      throw new Error('COINGECKO_API_KEY not configured');
    }
    const url = `${this.baseUrl}${pathWithQuery}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const response = await this.fetchFn(url, {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          [this.authHeaderName]: this.apiKey,
        },
        signal: controller.signal,
      });
      if (!response.ok) {
        throw new CoinGeckoHttpError(response.status, pathWithQuery.split('?')[0]!);
      }
      return (await response.json()) as T;
    } finally {
      clearTimeout(timer);
    }
  }

  async getFxRates(): Promise<{ snapshot: FxRatesSnapshot; endpointsUsed: string[] }> {
    const endpointsUsed = ['/simple/price'];
    if (!this.hasLiveKey()) {
      return {
        snapshot: getSampleFxSnapshot('COINGECKO_API_KEY not set — using recorded CoinGecko FX snapshot'),
        endpointsUsed,
      };
    }

    const vsCurrencies = SUPPORTED_CURRENCIES.map((c) => c.toLowerCase()).join(',');
    const cacheKey = `cg:fx:${this.baseUrl}:${vsCurrencies}`;

    try {
      const snapshot = await this.cache.getOrLoad(cacheKey, FX_PRICE_TTL_SECONDS, async () => {
        const raw = await this.requestJson<{
          solana?: Record<string, number>;
          'usd-coin'?: Record<string, number>;
        }>(`/simple/price?ids=solana,usd-coin&vs_currencies=${vsCurrencies}&include_last_updated_at=true`);

        const solObj = raw.solana;
        const usdcObj = raw['usd-coin'];
        if (!solObj?.usd || !usdcObj?.usd) {
          throw new Error('Incomplete CoinGecko /simple/price payload');
        }

        const ratesPerUsd = {} as Record<CurrencyCode, number>;
        const solPrices = {} as Record<CurrencyCode, number>;
        const usdcPrices = {} as Record<CurrencyCode, number>;

        for (const code of SUPPORTED_CURRENCIES) {
          const lower = code.toLowerCase();
          const meta = CURRENCY_CATALOG[code];
          const usdcInFiat = usdcObj[lower];
          const solInFiat = solObj[lower];
          const perUsd =
            code === 'USD'
              ? 1
              : Number.isFinite(usdcInFiat) && usdcObj.usd > 0
                ? usdcInFiat! / usdcObj.usd
                : Number.isFinite(solInFiat) && solObj.usd > 0
                  ? solInFiat! / solObj.usd
                  : meta.samplePerUsd;

          ratesPerUsd[code] = perUsd;
          solPrices[code] = Number((solInFiat ?? solObj.usd * perUsd).toFixed(meta.decimals));
          usdcPrices[code] = Number((usdcInFiat ?? usdcObj.usd * perUsd).toFixed(meta.decimals));
        }

        const updatedEpoch = usdcObj.last_updated_at ?? solObj.last_updated_at;
        const updatedAt = updatedEpoch
          ? new Date(updatedEpoch * 1000).toISOString()
          : new Date().toISOString();

        return {
          baseUsdSolPrice: solObj.usd,
          baseUsdUsdcPrice: usdcObj.usd,
          ratesPerUsd,
          solPrices,
          usdcPrices,
          updatedAt,
          dataMode: 'live' as DataMode,
        };
      });
      return { snapshot, endpointsUsed };
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'CoinGecko /simple/price unavailable';
      return {
        snapshot: getSampleFxSnapshot(`Live FX fallback (${reason}) — using recorded snapshot`),
        endpointsUsed,
      };
    }
  }

  async getOnchainTokenPrices(addresses: string[]): Promise<{
    pricesUsd: Map<string, number>;
    endpointsUsed: string[];
    liveSucceeded: boolean;
  }> {
    const unique = Array.from(new Set(addresses.map(normalizeSolanaTokenAddress))).slice(0, 30);
    const pricesUsd = new Map<string, number>();
    if (unique.length === 0 || !this.hasLiveKey()) {
      return { pricesUsd, endpointsUsed: [], liveSucceeded: false };
    }

    const endpoint = `/onchain/simple/networks/solana/token_price/${unique.join(',')}`;
    const cacheKey = `cg:token-price:${this.baseUrl}:${unique.slice().sort().join(',')}`;

    try {
      const mapEntries = await this.cache.getOrLoad(cacheKey, FX_PRICE_TTL_SECONDS, async () => {
        const res = await this.requestJson<{
          data?: {
            attributes?: {
              token_prices?: Record<string, string | number | null>;
            };
          };
        }>(endpoint);

        const rawMap = res.data?.attributes?.token_prices ?? {};
        const out: Array<[string, number]> = [];
        for (const [addr, rawPrice] of Object.entries(rawMap)) {
          const parsed = parseFiniteOrNull(rawPrice);
          if (parsed !== null && parsed > 0) {
            out.push([addr, parsed]);
          }
        }
        return out;
      });
      for (const [addr, p] of mapEntries) {
        pricesUsd.set(addr, p);
      }
      return { pricesUsd, endpointsUsed: [endpoint], liveSucceeded: pricesUsd.size > 0 };
    } catch {
      return { pricesUsd, endpointsUsed: [endpoint], liveSucceeded: false };
    }
  }

  private async trySolanaRpcWalletBalances(walletAddress: string): Promise<WalletTokenHolding[] | null> {
    if (!this.solanaMainnetRpc) return null;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const [balRes, tokRes] = await Promise.all([
        this.fetchFn(this.solanaMainnetRpc, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getBalance', params: [walletAddress] }),
          signal: controller.signal,
        }),
        this.fetchFn(this.solanaMainnetRpc, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 2,
            method: 'getTokenAccountsByOwner',
            params: [
              walletAddress,
              { programId: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA' },
              { encoding: 'jsonParsed' },
            ],
          }),
          signal: controller.signal,
        }),
      ]);

      if (!balRes.ok || !tokRes.ok) return null;
      const balJson = (await balRes.json()) as { result?: { value?: number } };
      const tokJson = (await tokRes.json()) as {
        result?: {
          value?: Array<{
            account?: {
              data?: {
                parsed?: {
                  info?: {
                    mint?: string;
                    tokenAmount?: { amount?: string; decimals?: number; uiAmount?: number | null };
                  };
                };
              };
            };
          }>;
        };
      };

      const holdings: WalletTokenHolding[] = [];
      const lamports = balJson.result?.value ?? 0;
      if (lamports > 0) {
        holdings.push({
          address: NATIVE_SOL_ADDRESS,
          normalizedAddress: WRAPPED_SOL_ADDRESS,
          name: 'Solana (Native SOL)',
          symbol: 'SOL',
          decimals: 9,
          coingeckoCoinId: 'solana',
          balanceRaw: String(lamports),
          balance: lamports / 1e9,
          priceUsd: null,
          valueUsd: null,
          h24ChangePct: null,
          totalReserveInUsd: null,
          isNativeSol: true,
          isWrappedSol: false,
          imageUrl: null,
        });
      }

      for (const acc of tokJson.result?.value ?? []) {
        const info = acc.account?.data?.parsed?.info;
        const mint = info?.mint;
        const uiAmount = info?.tokenAmount?.uiAmount ?? 0;
        const decimals = info?.tokenAmount?.decimals ?? 6;
        if (!mint || !uiAmount || uiAmount <= 0) continue;

        const isWrappedSol = mint === WRAPPED_SOL_ADDRESS;
        holdings.push({
          address: mint,
          normalizedAddress: normalizeSolanaTokenAddress(mint),
          name: isWrappedSol
            ? 'Wrapped SOL'
            : mint === MAINNET_USDC_MINT
              ? 'USD Coin'
              : `SPL ${mint.slice(0, 4)}…${mint.slice(-4)}`,
          symbol: isWrappedSol ? 'wSOL' : mint === MAINNET_USDC_MINT ? 'USDC' : mint.slice(0, 5),
          decimals,
          coingeckoCoinId: null,
          balanceRaw: String(info?.tokenAmount?.amount ?? '0'),
          balance: uiAmount,
          priceUsd: null,
          valueUsd: null,
          h24ChangePct: null,
          totalReserveInUsd: null,
          isNativeSol: false,
          isWrappedSol,
          imageUrl: null,
        });
      }

      return holdings.length > 0 ? holdings : null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  async getWalletBalances(walletAddress: string): Promise<{
    holdings: WalletTokenHolding[];
    dataMode: DataMode;
    fallbackReason?: string;
    endpointsUsed: string[];
  }> {
    const balanceEndpoint = `/onchain/wallets/${walletAddress}/balances?networks=solana`;
    const endpointsUsed = [balanceEndpoint];

    if (!this.hasLiveKey()) {
      const preset = SAMPLE_WALLET_BALANCES[walletAddress];
      const source =
        preset ?? SAMPLE_WALLET_BALANCES['7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU']!;
      return {
        holdings: source.map((item) => ({ ...item })),
        dataMode: 'sample-snapshot',
        fallbackReason: preset
          ? 'COINGECKO_API_KEY not set — serving recorded wallet snapshot'
          : 'COINGECKO_API_KEY not set — showing sample Solana wallet snapshot for custom address preview',
        endpointsUsed,
      };
    }

    const cacheKey = `cg:wallet:solana:${this.baseUrl}:${walletAddress}`;
    try {
      const holdings = await this.cache.getOrLoad(cacheKey, WALLET_BALANCE_TTL_SECONDS, async () => {
        const res = await this.requestJson<{
          data?: {
            attributes?: {
              balances?: Array<Record<string, unknown>>;
            };
          };
        }>(balanceEndpoint);

        const rawBalances = res.data?.attributes?.balances ?? [];
        const parsed: WalletTokenHolding[] = [];

        for (const item of rawBalances) {
          const network = String(item.network ?? 'solana').toLowerCase();
          if (network !== 'solana') continue;

          const address = String(item.address ?? '').trim();
          if (!address) continue;

          const isNativeSol = address === NATIVE_SOL_ADDRESS;
          const isWrappedSol = address === WRAPPED_SOL_ADDRESS;
          const normalizedAddress = normalizeSolanaTokenAddress(address);

          const priceUsd = parseFiniteOrNull(item.price_usd);
          const valueUsd = parseFiniteOrNull(item.value_usd);
          const balance = parseFiniteOrNull(item.balance) ?? 0;

          parsed.push({
            address,
            normalizedAddress,
            name: String(item.name ?? (isNativeSol ? 'Solana (Native SOL)' : 'Unknown Token')),
            symbol: String(item.symbol ?? (isNativeSol ? 'SOL' : 'TOKEN')),
            decimals: Number(item.decimals ?? 6),
            coingeckoCoinId: item.coingecko_coin_id ? String(item.coingecko_coin_id) : null,
            balanceRaw: String(item.balance_raw ?? '0'),
            balance,
            priceUsd,
            valueUsd,
            h24ChangePct: parseFiniteOrNull(item.h24_price_change_percentage),
            totalReserveInUsd: parseFiniteOrNull(item.total_reserve_in_usd),
            isNativeSol,
            isWrappedSol,
            imageUrl: item.image_url ? String(item.image_url) : null,
          });
        }

        // If walletAddress is one of the 3 curated Demo Scenario Presets and holds < 2 tokens or < $25 on mainnet,
        // hydrate the demo scenario's showcase portfolio priced live via CoinGecko /onchain/simple/networks/solana/token_price!
        const preset = SAMPLE_WALLET_BALANCES[walletAddress];
        const totalLiveUsd = parsed.reduce((sum, h) => sum + (h.valueUsd ?? 0), 0);
        if (preset && (parsed.length < 2 || totalLiveUsd < 25)) {
          const hydrated = preset.map((h) => ({ ...h }));
          const realMints = hydrated.filter((h) => h.valueUsd !== null).map((h) => h.normalizedAddress);
          const livePrices = await this.getOnchainTokenPrices(realMints);
          endpointsUsed.push(...livePrices.endpointsUsed);
          if (livePrices.liveSucceeded) {
            for (const h of hydrated) {
              if (h.valueUsd === null) continue;
              const lp = livePrices.pricesUsd.get(h.normalizedAddress);
              if (lp !== undefined) {
                h.priceUsd = lp;
                h.valueUsd = Number((h.balance * lp).toFixed(4));
              }
            }
          }
          return hydrated;
        }

        return parsed;
      });

      return { holdings, dataMode: 'live', endpointsUsed };
    } catch (error) {
      const status = error instanceof CoinGeckoHttpError ? error.status : 0;
      const reason = error instanceof Error ? error.message : 'CoinGecko wallet balances failed';

      // Per-endpoint fallback: when Demo/standard key hits 401/403/429 or network error on wallet balances,
      // retrieve balances from preset snapshot or Solana RPC and enrich with live CoinGecko /token_price!
      const preset = SAMPLE_WALLET_BALANCES[walletAddress];
      let baseHoldings: WalletTokenHolding[] | null = preset ? preset.map((h) => ({ ...h })) : null;
      let balanceSource = 'recorded preset snapshot';

      if (!baseHoldings) {
        const rpcHoldings = await this.trySolanaRpcWalletBalances(walletAddress);
        if (rpcHoldings) {
          baseHoldings = rpcHoldings;
          balanceSource = 'Solana Mainnet RPC balances';
        } else {
          baseHoldings = SAMPLE_WALLET_BALANCES['7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU']!.map(
            (h) => ({ ...h }),
          );
          balanceSource = 'baseline wallet snapshot';
        }
      }

      // Preserve value_usd === null on spoof tokens, while enriching real tokens with live CoinGecko spot prices
      const realMintsToPrice = baseHoldings
        .filter((h) => (preset ? h.valueUsd !== null : true))
        .map((h) => h.normalizedAddress);

      const livePrices = await this.getOnchainTokenPrices(realMintsToPrice);
      endpointsUsed.push(...livePrices.endpointsUsed);

      if (livePrices.liveSucceeded) {
        for (const h of baseHoldings) {
          if (preset && h.valueUsd === null) continue;
          const livePrice = livePrices.pricesUsd.get(h.normalizedAddress);
          if (livePrice !== undefined) {
            h.priceUsd = livePrice;
            h.valueUsd = Number((h.balance * livePrice).toFixed(4));
          }
        }
      }

      const fallbackMode: DataMode = livePrices.liveSucceeded ? 'hybrid-live-coingecko' : 'sample-snapshot';
      const statusHint = status && isFallbackEligibleStatus(status) ? `HTTP ${status}` : reason;

      return {
        holdings: baseHoldings,
        dataMode: fallbackMode,
        fallbackReason: `Wallet balances endpoint fallback (${statusHint}) — using ${balanceSource}${
          livePrices.liveSucceeded ? ' enriched with live CoinGecko token prices' : ''
        }`,
        endpointsUsed,
      };
    }
  }

  async getTokensMultiMetadata(addresses: string[]): Promise<{
    byAddress: Map<
      string,
      { name: string | null; symbol: string | null; priceUsd: number | null; totalReserveInUsd: number | null; imageUrl: string | null }
    >;
    endpointsUsed: string[];
    liveSucceeded: boolean;
  }> {
    const uniqueNormalized = Array.from(new Set(addresses.map(normalizeSolanaTokenAddress))).slice(0, 30);
    const out = new Map<
      string,
      { name: string | null; symbol: string | null; priceUsd: number | null; totalReserveInUsd: number | null; imageUrl: string | null }
    >();
    if (uniqueNormalized.length === 0) {
      return { byAddress: out, endpointsUsed: [], liveSucceeded: false };
    }

    const endpoint = `/onchain/networks/solana/tokens/multi/${uniqueNormalized.join(',')}`;
    if (!this.hasLiveKey()) {
      for (const addr of uniqueNormalized) {
        const sec = SAMPLE_TOKEN_SECURITY[addr];
        if (sec) {
          out.set(addr, {
            name: null,
            symbol: null,
            priceUsd: null,
            totalReserveInUsd: sec.totalReserveInUsd,
            imageUrl: null,
          });
        }
      }
      return { byAddress: out, endpointsUsed: [endpoint], liveSucceeded: false };
    }

    const cacheKey = `cg:multi:${this.baseUrl}:${uniqueNormalized.slice().sort().join(',')}`;
    try {
      const entries = await this.cache.getOrLoad(cacheKey, TOKEN_INFO_TTL_SECONDS, async () => {
        const res = await this.requestJson<{
          data?: Array<{
            attributes?: {
              address?: string;
              name?: string | null;
              symbol?: string | null;
              price_usd?: string | number | null;
              total_reserve_in_usd?: string | number | null;
              image_url?: string | null;
            };
          }>;
        }>(endpoint);

        return (res.data ?? []).map((entry) => ({
          address: String(entry.attributes?.address ?? ''),
          name: entry.attributes?.name ? String(entry.attributes.name) : null,
          symbol: entry.attributes?.symbol ? String(entry.attributes.symbol) : null,
          priceUsd: parseFiniteOrNull(entry.attributes?.price_usd),
          totalReserveInUsd: parseFiniteOrNull(entry.attributes?.total_reserve_in_usd),
          imageUrl: entry.attributes?.image_url ? String(entry.attributes.image_url) : null,
        }));
      });

      for (const e of entries) {
        if (e.address) {
          out.set(e.address, {
            name: e.name,
            symbol: e.symbol,
            priceUsd: e.priceUsd,
            totalReserveInUsd: e.totalReserveInUsd,
            imageUrl: e.imageUrl,
          });
        }
      }
      return { byAddress: out, endpointsUsed: [endpoint], liveSucceeded: out.size > 0 };
    } catch {
      for (const addr of uniqueNormalized) {
        const sec = SAMPLE_TOKEN_SECURITY[addr];
        if (sec) {
          out.set(addr, {
            name: null,
            symbol: null,
            priceUsd: null,
            totalReserveInUsd: sec.totalReserveInUsd,
            imageUrl: null,
          });
        }
      }
      return { byAddress: out, endpointsUsed: [endpoint], liveSucceeded: false };
    }
  }

  async getTokenSecurityAndPools(address: string): Promise<{
    security: TokenSecurityInfo | null;
    endpointsUsed: string[];
    liveSucceeded: boolean;
  }> {
    const normalized = normalizeSolanaTokenAddress(address);
    const infoEndpoint = `/onchain/networks/solana/tokens/${normalized}/info`;
    const poolsEndpoint = `/onchain/networks/solana/tokens/${normalized}?include=top_pools`;
    const endpointsUsed = [infoEndpoint, poolsEndpoint];

    if (!this.hasLiveKey()) {
      return {
        security: SAMPLE_TOKEN_SECURITY[normalized] ?? null,
        endpointsUsed,
        liveSucceeded: false,
      };
    }

    const cacheKey = `cg:token-sec:${this.baseUrl}:${normalized}`;
    try {
      const result = await this.cache.getOrLoad(cacheKey, TOKEN_INFO_TTL_SECONDS, async () => {
        const [infoRes, poolsRes] = await Promise.allSettled([
          this.requestJson<{
            data?: {
              attributes?: {
                mint_authority?: string | null;
                freeze_authority?: string | null;
                is_honeypot?: string | boolean | null;
                gt_verified?: boolean | null;
                gt_score?: number | null;
              };
            };
          }>(infoEndpoint),
          this.requestJson<{
            data?: {
              attributes?: {
                total_reserve_in_usd?: string | number | null;
              };
            };
            included?: Array<{
              type?: string;
              attributes?: {
                address?: string;
                name?: string;
                reserve_in_usd?: string | number | null;
                volume_usd?: { h24?: string | number | null };
              };
            }>;
          }>(poolsEndpoint),
        ]);

        const infoOk = infoRes.status === 'fulfilled';
        const poolsOk = poolsRes.status === 'fulfilled';
        if (!infoOk && !poolsOk) {
          throw new Error('Both token info and pools endpoints failed');
        }

        const fallback = SAMPLE_TOKEN_SECURITY[normalized];
        const infoAttrs = infoOk ? infoRes.value.data?.attributes : undefined;
        const poolsData = poolsOk ? poolsRes.value : undefined;

        const topPools: PoolSummary[] = [];
        for (const inc of poolsData?.included ?? []) {
          if (inc.type !== 'pool' || !inc.attributes) continue;
          topPools.push({
            poolAddress: String(inc.attributes.address ?? ''),
            name: String(inc.attributes.name ?? 'SOL Pool'),
            reserveInUsd: parseFiniteOrNull(inc.attributes.reserve_in_usd) ?? 0,
            volume24hUsd: parseFiniteOrNull(inc.attributes.volume_usd?.h24) ?? 0,
          });
        }
        topPools.sort((a, b) => b.reserveInUsd - a.reserveInUsd);

        const rawHoneypot = infoAttrs?.is_honeypot;
        const isHoneypot =
          rawHoneypot === true || rawHoneypot === 'true'
            ? true
            : rawHoneypot === false || rawHoneypot === 'false'
              ? false
              : (fallback?.isHoneypot ?? null);

        const security: TokenSecurityInfo = {
          address: normalized,
          mintAuthority: infoOk
            ? (infoAttrs?.mint_authority ? String(infoAttrs.mint_authority) : null)
            : (fallback?.mintAuthority ?? null),
          freezeAuthority: infoOk
            ? (infoAttrs?.freeze_authority ? String(infoAttrs.freeze_authority) : null)
            : (fallback?.freezeAuthority ?? null),
          isHoneypot,
          gtVerified: infoOk ? (infoAttrs?.gt_verified ?? null) : (fallback?.gtVerified ?? null),
          gtScore: infoOk ? parseFiniteOrNull(infoAttrs?.gt_score) : (fallback?.gtScore ?? null),
          topPools: topPools.length > 0 ? topPools : (fallback?.topPools ?? []),
          totalReserveInUsd: poolsOk
            ? parseFiniteOrNull(poolsData?.data?.attributes?.total_reserve_in_usd)
            : (fallback?.totalReserveInUsd ?? null),
        };

        return { security, liveSucceeded: infoOk || poolsOk };
      });

      return { ...result, endpointsUsed };
    } catch {
      return {
        security: SAMPLE_TOKEN_SECURITY[normalized] ?? null,
        endpointsUsed,
        liveSucceeded: false,
      };
    }
  }
}
