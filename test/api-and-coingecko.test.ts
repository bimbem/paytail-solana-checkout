import assert from 'node:assert/strict';
import test from 'node:test';
import { TtlCache } from '../src/core/cache.ts';
import {
  COINGECKO_DEMO_BASE_URL,
  COINGECKO_PRO_BASE_URL,
  resolveCoinGeckoAuthHeaderName,
} from '../src/core/coingecko.ts';
import { IpRateLimiter } from '../src/core/rate-limit.ts';
import { createPayTailHandler } from '../src/core/router.ts';
import { inspectSolanaTransactionBase64 } from '../src/core/solana.ts';
import type { WorkerRuntimeEnv } from '../src/core/types.ts';

function jsonRes(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

test('routes CoinGecko auth header cleanly by COINGECKO_BASE_URL and supports hybrid fallback on 403', async () => {
  assert.equal(resolveCoinGeckoAuthHeaderName(COINGECKO_PRO_BASE_URL), 'x-cg-pro-api-key');
  assert.equal(resolveCoinGeckoAuthHeaderName(COINGECKO_DEMO_BASE_URL), 'x-cg-demo-api-key');

  const seenHeaders: Array<{ url: string; demoHeader: string | null; proHeader: string | null }> = [];
  const mockFetch = async (input: string, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    seenHeaders.push({
      url: input,
      demoHeader: headers.get('x-cg-demo-api-key'),
      proHeader: headers.get('x-cg-pro-api-key'),
    });

    if (input.includes('/simple/price')) {
      return jsonRes({
        solana: { usd: 192.5, jpy: 29100, aed: 707, last_updated_at: 1796380000 },
        'usd-coin': { usd: 1.0, jpy: 151.2, aed: 3.6725, last_updated_at: 1796380000 },
      });
    }
    if (input.includes('/onchain/wallets/')) {
      // Simulate Demo-tier 403 on Pro/Analyst wallet balances endpoint
      return jsonRes({ error: 'Upgrade to Analyst plan' }, 403);
    }
    if (input.includes('/onchain/simple/networks/solana/token_price/')) {
      return jsonRes({
        data: {
          attributes: {
            token_prices: {
              So11111111111111111111111111111111111111112: '192.5',
              DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263: '0.000031',
            },
          },
        },
      });
    }
    if (input.includes('/tokens/') && input.includes('/info')) {
      return jsonRes({
        data: {
          attributes: {
            mint_authority: 'no',
            freeze_authority: 'no',
            is_honeypot: 'false',
            gt_verified: true,
            gt_score: 96,
          },
        },
      });
    }
    if (input.includes('include=top_pools')) {
      return jsonRes({
        data: { attributes: { total_reserve_in_usd: '50000000' } },
        included: [
          {
            type: 'pool',
            attributes: {
              address: 'pool1',
              name: 'SOL / USDC',
              reserve_in_usd: '40000000',
              volume_usd: { h24: '120000000' },
            },
          },
        ],
      });
    }
    return jsonRes({}, 404);
  };

  const handler = createPayTailHandler({ cache: new TtlCache(100), fetchFn: mockFetch });
  const env: WorkerRuntimeEnv = {
    COINGECKO_BASE_URL: COINGECKO_DEMO_BASE_URL,
    COINGECKO_API_KEY: 'CG-demo-test-token-123456',
  };

  const res = await handler(
    new Request('http://127.0.0.1:4102/api/wallet-spendable', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        address: '4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T',
        fiatCurrency: 'USD',
        fiatAmount: 25,
      }),
    }),
    env,
  );

  assert.equal(res.status, 200);
  const body = (await res.json()) as {
    dataMode: string;
    quarantinedTokens: unknown[];
    spendableTokens: Array<{ symbol: string; priceUsd: number }>;
  };

  assert.equal(body.dataMode, 'hybrid-live-coingecko');
  assert.equal(body.quarantinedTokens.length, 3);
  const sol = body.spendableTokens.find((t) => t.symbol === 'SOL');
  assert.ok(sol);
  assert.equal(sol.priceUsd, 192.5);
  assert.ok(seenHeaders.every((h) => h.demoHeader === 'CG-demo-test-token-123456' && h.proHeader === null));
});

test('never exposes raw /api/cg/* proxy endpoints and enforces 60 req/min IP rate limit', async () => {
  let fetchCalled = false;
  const handler = createPayTailHandler({
    cache: new TtlCache(50),
    rateLimiter: new IpRateLimiter(60, 60_000),
    fetchFn: async () => {
      fetchCalled = true;
      return jsonRes({});
    },
  });

  const cgAttempt = await handler(
    new Request('http://127.0.0.1:4102/api/cg/simple/price?ids=solana&vs_currencies=usd'),
    {},
  );
  assert.equal(cgAttempt.status, 404);
  assert.equal(fetchCalled, false);

  for (let i = 0; i < 60; i += 1) {
    const okRes = await handler(
      new Request('http://127.0.0.1:4102/api/legal', {
        headers: { 'x-forwarded-for': '203.0.113.99' },
      }),
      {},
    );
    assert.equal(okRes.status, 200);
  }

  const limitedRes = await handler(
    new Request('http://127.0.0.1:4102/api/legal', {
      headers: { 'x-forwarded-for': '203.0.113.99' },
    }),
    {},
  );
  assert.equal(limitedRes.status, 429);
  assert.ok(Number(limitedRes.headers.get('Retry-After')) >= 1);
});

test('creates and fetches multi-fiat invoices with SVG QR and validates inputs', async () => {
  const handler = createPayTailHandler({ cache: new TtlCache(50) });

  const badRes = await handler(
    new Request('http://127.0.0.1:4102/api/invoices', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        merchantName: 'Test Cafe',
        fiatCurrency: 'ZZZ',
        fiatAmount: 10,
      }),
    }),
    {},
  );
  assert.equal(badRes.status, 400);

  const createRes = await handler(
    new Request('http://127.0.0.1:4102/api/invoices', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        merchantName: 'Doha Roasters',
        memo: 'Flat White + Cardamom Bun',
        fiatCurrency: 'QAR',
        fiatAmount: 72.8,
        recipient: '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU',
      }),
    }),
    {},
  );
  assert.equal(createRes.status, 201);
  const created = (await createRes.json()) as {
    invoice: { id: string; usdAmount: number; usdcAmount: number; qrSvg: string; solanaPayUrl: string };
  };
  assert.equal(created.invoice.usdAmount, 20);
  assert.equal(created.invoice.usdcAmount, 20);
  assert.ok(created.invoice.qrSvg.includes('<svg'));
  assert.ok(created.invoice.solanaPayUrl.startsWith('solana:7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU?'));

  const getRes = await handler(
    new Request(`http://127.0.0.1:4102/api/invoices/${created.invoice.id}`),
    {},
  );
  assert.equal(getRes.status, 200);
});

test('serves Solana Actions v2.2 actions.json, CORS headers, Blink metadata, and ActionPostResponse wire tx', async () => {
  const handler = createPayTailHandler({ cache: new TtlCache(50) });

  const actionsJsonRes = await handler(new Request('http://127.0.0.1:4102/actions.json'), {});
  assert.equal(actionsJsonRes.status, 200);
  assert.equal(actionsJsonRes.headers.get('X-Action-Version'), '2.2');
  assert.equal(
    actionsJsonRes.headers.get('X-Blockchain-Ids'),
    'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
  );
  assert.equal(actionsJsonRes.headers.get('Access-Control-Allow-Origin'), '*');
  const actionsJson = (await actionsJsonRes.json()) as { rules: Array<{ pathPattern: string; apiPath: string }> };
  assert.ok(actionsJson.rules.some((r) => r.apiPath === '/api/actions/pay/*'));

  const preflight = await handler(
    new Request('http://127.0.0.1:4102/api/actions/pay/inv_kyoto_matcha', { method: 'OPTIONS' }),
    {},
  );
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('X-Action-Version'), '2.2');

  const getAction = await handler(
    new Request('http://127.0.0.1:4102/api/actions/pay/inv_kyoto_matcha'),
    {},
  );
  assert.equal(getAction.status, 200);
  const actionMeta = (await getAction.json()) as {
    type: string;
    icon: string;
    links: { actions: Array<{ label: string }> };
  };
  assert.equal(actionMeta.type, 'action');
  assert.ok(actionMeta.icon.endsWith('/api/actions/icon/inv_kyoto_matcha.svg'));
  assert.ok(actionMeta.links.actions.length >= 3);

  const iconRes = await handler(
    new Request('http://127.0.0.1:4102/api/actions/icon/inv_kyoto_matcha.svg'),
    {},
  );
  assert.equal(iconRes.status, 200);
  assert.ok(iconRes.headers.get('Content-Type')?.includes('image/svg+xml'));

  const postAction = await handler(
    new Request('http://127.0.0.1:4102/api/actions/pay/inv_kyoto_matcha?token=auto', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ account: '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU' }),
    }),
    {},
  );
  assert.equal(postAction.status, 200);
  const postPayload = (await postAction.json()) as { type: string; transaction: string; message: string };
  assert.equal(postPayload.type, 'transaction');
  assert.ok(postPayload.message.includes('Kyoto Matcha Studio'));

  const parsedTx = inspectSolanaTransactionBase64(postPayload.transaction);
  assert.equal(parsedTx.version, 'v0');
  assert.equal(parsedTx.signatureCount, 1);
  assert.equal(parsedTx.instructionCount, 2);
});

test('builds Devnet Demo checkout transaction with RPC simulation and rejects blocked freeze-authority tokens', async () => {
  const mockFetch = async (input: string, init?: RequestInit) => {
    if (input.includes('devnet.solana.com')) {
      const rpc = JSON.parse(String(init?.body || '{}')) as { method?: string };
      if (rpc.method === 'getLatestBlockhash') {
        return jsonRes({
          jsonrpc: '2.0',
          id: 1,
          result: { value: { blockhash: '4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T' } },
        });
      }
      if (rpc.method === 'simulateTransaction') {
        return jsonRes({
          jsonrpc: '2.0',
          id: 1,
          result: { value: { err: null, logs: ['Program 11111111111111111111111111111111 success'] } },
        });
      }
    }
    return jsonRes({}, 404);
  };

  const handler = createPayTailHandler({ cache: new TtlCache(50), fetchFn: mockFetch });

  // Attempt checkout using freeze_authority blocked token AvwKNp... must fail with 400
  const blockedCheckout = await handler(
    new Request('http://127.0.0.1:4102/api/checkout/build-tx', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        invoiceId: 'inv_kyoto_matcha',
        payerAddress: '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM',
        tokenAddress: 'AvwKNp4oFbJEnRgYP1TGdYNjKzrxHedDJxAyu3GewVQv',
        mode: 'devnet-demo',
      }),
    }),
    {},
  );
  assert.equal(blockedCheckout.status, 400);
  const errBody = (await blockedCheckout.json()) as { reasonCode: string };
  assert.equal(errBody.reasonCode, 'FREEZE_AUTHORITY_ACTIVE');

  // Valid Devnet Demo checkout builds simulated transaction + fiat receipt
  const okCheckout = await handler(
    new Request('http://127.0.0.1:4102/api/checkout/build-tx', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        invoiceId: 'inv_kyoto_matcha',
        payerAddress: '4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T',
        tokenAddress: '11111111111111111111111111111111',
        mode: 'devnet-demo',
      }),
    }),
    {},
  );
  assert.equal(okCheckout.status, 200);
  const built = (await okCheckout.json()) as {
    networkCluster: string;
    recentBlockhash: string;
    inspection: { version: string; instructionCount: number };
    receipt: {
      fiatCurrency: string;
      fiatAmount: number;
      simulationStatus: string;
      tokenSpentSymbol: string;
    };
  };
  assert.equal(built.networkCluster, 'devnet');
  assert.equal(built.recentBlockhash, '4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T');
  assert.equal(built.inspection.version, 'v0');
  assert.equal(built.receipt.fiatCurrency, 'JPY');
  assert.equal(built.receipt.fiatAmount, 4500);
  assert.equal(built.receipt.simulationStatus, 'simulated-ok');
  assert.equal(built.receipt.tokenSpentSymbol, 'SOL');
});

test('serves health and CoinGecko TOS §7 legal attribution bundle', async () => {
  const handler = createPayTailHandler({ cache: new TtlCache(50) });

  const healthRes = await handler(new Request('http://127.0.0.1:4102/api/health'), {});
  assert.equal(healthRes.status, 200);
  const health = (await healthRes.json()) as {
    ok: boolean;
    supportedCurrenciesCount: number;
    cache: { maxAllowedTtlSeconds: number };
  };
  assert.equal(health.ok, true);
  assert.equal(health.supportedCurrenciesCount, 12);
  assert.ok(health.cache.maxAllowedTtlSeconds < 86_400);

  const legalRes = await handler(new Request('http://127.0.0.1:4102/api/legal'), {});
  assert.equal(legalRes.status, 200);
  const legal = (await legalRes.json()) as {
    attribution: { coingeckoText: string; geckoTerminalText: string };
    safetyDisclaimer: string;
    sections: unknown[];
  };
  assert.equal(legal.attribution.coingeckoText, 'Powered by Coingecko API');
  assert.equal(legal.attribution.geckoTerminalText, 'On-chain data provided by GeckoTerminal');
  assert.ok(legal.safetyDisclaimer.includes('computed by PayTail'));
  assert.ok(legal.sections.length >= 4);
});

test('rejects checkout attempts using a spoof-quarantined mint (value_usd === null)', async () => {
  const handler = createPayTailHandler({ cache: new TtlCache(50) });

  const spoofCheckout = await handler(
    new Request('http://127.0.0.1:4102/api/checkout/build-tx', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        invoiceId: 'inv_kyoto_matcha',
        payerAddress: '4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T',
        tokenAddress: '2uTjHYJAMtrxU7JDfY8ZS8h7kvsJrK7QwtNBAqUmqNkc',
        mode: 'devnet-demo',
      }),
    }),
    {},
  );
  assert.equal(spoofCheckout.status, 400);
  const body = (await spoofCheckout.json()) as { reasonCode: string };
  assert.equal(body.reasonCode, 'NULL_VALUE_USD_SPOOF_SHIELD');
});

test('assembles live Jupiter v6 swap VersionedTransaction in mainnet-jupiter mode', async () => {
  const handler = createPayTailHandler({
    cache: new TtlCache(50),
    fetchFn: async (input: string) => {
      if (input.includes('quote-api.jup.ag/v6/quote')) {
        return jsonRes({
          inputMint: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263',
          outputMint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
          inAmount: '1000000000',
          outAmount: '29720000',
        });
      }
      if (input.includes('quote-api.jup.ag/v6/swap')) {
        // Valid minimal v0 wire transaction produced earlier
        const validB64 = await (async () => {
          const { buildSolanaVersionedTransactionV0 } = await import('../src/core/solana.ts');
          return buildSolanaVersionedTransactionV0({
            payer: '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU',
            recipient: '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU',
            lamports: 10_000,
            memo: 'JupiterMock',
          });
        })();
        return jsonRes({ swapTransaction: validB64, lastValidBlockHeight: 324307300 });
      }
      return jsonRes({}, 404);
    },
  });

  const res = await handler(
    new Request('http://127.0.0.1:4102/api/checkout/build-tx', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        invoiceId: 'inv_kyoto_matcha',
        payerAddress: '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU',
        tokenAddress: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263',
        mode: 'mainnet-jupiter',
      }),
    }),
    {},
  );
  assert.equal(res.status, 200);
  const body = (await res.json()) as {
    networkCluster: string;
    jupiterRouteSummary: string;
    receipt: { simulationStatus: string; tokenSpentSymbol: string };
  };
  assert.equal(body.networkCluster, 'mainnet-beta');
  assert.equal(body.receipt.simulationStatus, 'live-quote-built');
  assert.equal(body.receipt.tokenSpentSymbol, 'BONK');
  assert.ok(body.jupiterRouteSummary.includes('Jupiter v6 live route'));
});

test('scans RWA & Tokenized Stock preset wallet and flags insufficient balance when invoice exceeds holdings', async () => {
  const handler = createPayTailHandler({ cache: new TtlCache(50) });

  const res = await handler(
    new Request('http://127.0.0.1:4102/api/wallet-spendable', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        address: '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM',
        fiatCurrency: 'USD',
        fiatAmount: 250,
      }),
    }),
    {},
  );
  assert.equal(res.status, 200);
  const body = (await res.json()) as {
    spendableTokens: Array<{ symbol: string; status: string }>;
    blockedTokens: Array<{ symbol: string; reasonCode: string }>;
  };

  assert.ok(body.spendableTokens.some((t) => t.symbol === 'USDY' && t.status === 'ready'));
  assert.ok(body.spendableTokens.some((t) => t.symbol === 'NVDAx' && t.status === 'ready'));
  // Native SOL ($158.44) is below $250 invoice -> INSUFFICIENT_BALANCE
  assert.ok(body.blockedTokens.some((t) => t.symbol === 'SOL' && t.reasonCode === 'INSUFFICIENT_BALANCE'));
  // LYLD -> FREEZE_AUTHORITY_ACTIVE
  assert.ok(body.blockedTokens.some((t) => t.symbol === 'LYLD' && t.reasonCode === 'FREEZE_AUTHORITY_ACTIVE'));
});

test('Worker entrypoint delegates static assets and /pay/:id cleanly to ASSETS binding', async () => {
  const { default: worker } = await import('../src/worker.ts');
  const seenAssetsUrls: string[] = [];
  const env: WorkerRuntimeEnv = {
    APP_NAME: 'PayTail',
    ASSETS: {
      fetch: async (req: Request) => {
        seenAssetsUrls.push(new URL(req.url).pathname);
        return new Response('<html>PayTail</html>', {
          status: 200,
          headers: { 'Content-Type': 'text/html' },
        });
      },
    },
  };
  const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;

  const payRes = await worker.fetch(new Request('https://paytail.example/pay/inv_kyoto_matcha'), env, ctx);
  assert.equal(payRes.status, 200);
  assert.deepEqual(seenAssetsUrls, ['/index.html']);

  const healthRes = await worker.fetch(new Request('https://paytail.example/api/health'), env, ctx);
  assert.equal(healthRes.status, 200);
  const hJson = (await healthRes.json()) as { ok: boolean; app: string };
  assert.equal(hJson.ok, true);
  assert.equal(hJson.app, 'PayTail');
});

test('dev-server static file helper blocks path traversal and serves public assets with proper MIME types', async () => {
  const { loadRuntimeEnv, serveStaticFile } = await import('../src/dev-server.ts');

  const env = loadRuntimeEnv();
  assert.equal(env.PORT, 4102);

  const indexRes = serveStaticFile('/');
  assert.equal(indexRes.status, 200);
  assert.ok(indexRes.headers.get('Content-Type')?.includes('text/html'));
  assert.ok((await indexRes.text()).includes('Powered by Coingecko API'));

  const cssRes = serveStaticFile('/styles.css');
  assert.equal(cssRes.status, 200);
  assert.ok(cssRes.headers.get('Content-Type')?.includes('text/css'));

  const traversalRes = serveStaticFile('/../package.json');
  assert.equal(traversalRes.status, 403);
});
