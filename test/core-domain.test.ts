import assert from 'node:assert/strict';
import test from 'node:test';
import { isValidSolanaAddress } from '../src/core/base58.ts';
import {
  FX_PRICE_TTL_SECONDS,
  MAX_CACHE_TTL_SECONDS,
  TOKEN_INFO_TTL_SECONDS,
  TtlCache,
  assertValidCacheTtlSeconds,
} from '../src/core/cache.ts';
import { convertFiatToUsd, convertUsdToFiat, formatFiat } from '../src/core/currencies.ts';
import { encodeQrMatrix, generateQrSvg } from '../src/core/qr.ts';
import { evaluateWalletSpendability } from '../src/core/shield.ts';
import {
  MAINNET_USDC_MINT,
  NATIVE_SOL_ADDRESS,
  SAMPLE_TOKEN_SECURITY,
  SAMPLE_WALLET_BALANCES,
  WRAPPED_SOL_ADDRESS,
  getSampleFxSnapshot,
} from '../src/core/snapshots.ts';
import {
  buildSolanaPayUrl,
  buildSolanaVersionedTransactionV0,
  inspectSolanaTransactionBase64,
} from '../src/core/solana.ts';
import { SUPPORTED_CURRENCIES } from '../src/core/types.ts';

test('supports all 12 local currencies with accurate conversion and formatting', () => {
  assert.equal(SUPPORTED_CURRENCIES.length, 12);
  const fx = getSampleFxSnapshot();

  for (const code of SUPPORTED_CURRENCIES) {
    const usd = convertFiatToUsd(100, code, fx.ratesPerUsd);
    assert.ok(usd > 0, `Expected positive USD conversion for ${code}`);
    const back = convertUsdToFiat(usd, code, fx.ratesPerUsd);
    assert.ok(Math.abs(back - 100) <= 1, `Expected round-trip conversion for ${code}, got ${back}`);
  }

  assert.equal(formatFiat(4500, 'JPY'), '¥4,500');
  assert.equal(formatFiat(450, 'AED'), 'AED 450.00');
  assert.equal(formatFiat(85, 'MYR'), 'RM85.00');
});

test('quarantines value_usd === null spoof tokens out of spendable and blocked lists', () => {
  const fx = getSampleFxSnapshot();
  const spoofWallet = SAMPLE_WALLET_BALANCES['4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T']!;
  const secMap = new Map(Object.entries(SAMPLE_TOKEN_SECURITY));

  const res = evaluateWalletSpendability({
    holdings: spoofWallet,
    securityByAddress: secMap,
    invoiceUsdAmount: 30,
    fiatCurrency: 'USD',
    ratesPerUsd: fx.ratesPerUsd,
  });

  assert.equal(res.quarantinedTokens.length, 3);
  for (const q of res.quarantinedTokens) {
    assert.equal(q.valueUsd, null);
    assert.equal(q.reasonCode, 'NULL_VALUE_USD_SPOOF_SHIELD');
  }
  const visibleSymbols = [...res.spendableTokens, ...res.blockedTokens].map((t) => t.name);
  assert.ok(!visibleSymbols.includes('USD Coin (USDC.claim)'));
  assert.ok(!visibleSymbols.includes('JUPITER AIRDROP V2'));
});

test('blocks tokens with active freeze_authority and insufficient pool liquidity, warns on thin pools', () => {
  const fx = getSampleFxSnapshot();
  const secMap = new Map(Object.entries(SAMPLE_TOKEN_SECURITY));

  // Evaluate Everyday Meme & DeFi wallet against a $20 invoice -> TINYCAT ($4,800 reserve) has ~0.83% impact (<1% ready),
  // against a $40 invoice -> TINYCAT has ~1.67% impact (>1% warn), and against $150 -> blocked for insufficient balance / depth.
  const defWallet = SAMPLE_WALLET_BALANCES['7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU']!;
  const thinPoolRes = evaluateWalletSpendability({
    holdings: defWallet,
    securityByAddress: secMap,
    invoiceUsdAmount: 40,
    fiatCurrency: 'USD',
    ratesPerUsd: fx.ratesPerUsd,
  });

  const tinyCat = thinPoolRes.spendableTokens.find((t) => t.symbol === 'TINYCAT');
  assert.ok(tinyCat, 'TINYCAT should be in spendable warnings for $40 invoice');
  assert.equal(tinyCat.status, 'warn');
  assert.equal(tinyCat.reasonCode, 'THIN_POOL_WARNING');
  assert.ok(tinyCat.estimatedImpactPct > 1.0);

  // Best to spend must favor zero-swap USDC or deep-liquidity SOL over TINYCAT
  assert.ok(thinPoolRes.bestToSpend);
  assert.equal(thinPoolRes.bestToSpend.isBestToSpend, true);
  assert.notEqual(thinPoolRes.bestToSpend.symbol, 'TINYCAT');

  // Evaluate Spoof-Targeted wallet for freeze_authority (LYLD) and shallow pool (MHYPE $420)
  const newbieWallet = SAMPLE_WALLET_BALANCES['4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T']!;
  const gateRes = evaluateWalletSpendability({
    holdings: newbieWallet,
    securityByAddress: secMap,
    invoiceUsdAmount: 30,
    fiatCurrency: 'USD',
    ratesPerUsd: fx.ratesPerUsd,
  });

  const frozen = gateRes.blockedTokens.find((t) => t.symbol === 'LYLD');
  assert.ok(frozen);
  assert.equal(frozen.status, 'blocked');
  assert.equal(frozen.reasonCode, 'FREEZE_AUTHORITY_ACTIVE');
  assert.equal(frozen.freezeAuthorityActive, true);

  const illiquid = gateRes.blockedTokens.find((t) => t.symbol === 'MHYPE');
  assert.ok(illiquid);
  assert.equal(illiquid.status, 'blocked');
  assert.equal(illiquid.reasonCode, 'INSUFFICIENT_POOL_LIQUIDITY');
});

test('handles native SOL (1111...1111) and wrapped SOL (So11...1112) distinctly and safely', () => {
  const fx = getSampleFxSnapshot();
  const secMap = new Map(Object.entries(SAMPLE_TOKEN_SECURITY));
  const defWallet = SAMPLE_WALLET_BALANCES['7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU']!;

  const res = evaluateWalletSpendability({
    holdings: defWallet,
    securityByAddress: secMap,
    invoiceUsdAmount: 25,
    fiatCurrency: 'USD',
    ratesPerUsd: fx.ratesPerUsd,
  });

  const nativeSol = res.spendableTokens.find((t) => t.address === NATIVE_SOL_ADDRESS);
  const wrappedSol = res.spendableTokens.find((t) => t.address === WRAPPED_SOL_ADDRESS);

  assert.ok(nativeSol);
  assert.ok(wrappedSol);
  assert.equal(nativeSol.isNativeSol, true);
  assert.equal(wrappedSol.isWrappedSol, true);
  assert.equal(nativeSol.normalizedAddress, WRAPPED_SOL_ADDRESS);
  assert.equal(nativeSol.status, 'ready');
  assert.equal(wrappedSol.status, 'ready');
});

test('enforces strict <24h (<86400s) cache TTL cap and coalesces concurrent identical requests', async () => {
  assert.ok(FX_PRICE_TTL_SECONDS < 86_400);
  assert.ok(TOKEN_INFO_TTL_SECONDS < 86_400);
  assert.equal(assertValidCacheTtlSeconds(86_399), 86_399);
  assert.equal(MAX_CACHE_TTL_SECONDS, 86_399);
  assert.throws(() => assertValidCacheTtlSeconds(86_400), /<24h/);
  assert.throws(() => assertValidCacheTtlSeconds(0), /positive/);

  const cache = new TtlCache(10);
  let calls = 0;
  const loader = async () => {
    calls += 1;
    await new Promise((r) => setTimeout(r, 15));
    return { price: 186.4 };
  };

  const [a, b, c] = await Promise.all([
    cache.getOrLoad('fx:test', 30, loader),
    cache.getOrLoad('fx:test', 30, loader),
    cache.getOrLoad('fx:test', 30, loader),
  ]);

  assert.equal(calls, 1);
  assert.deepEqual(a, b);
  assert.deepEqual(b, c);
  assert.equal(cache.getStats().coalesced, 2);
});

test('generates valid Solana Pay URL and ISO 18004 QR SVG with finder patterns', () => {
  const url = buildSolanaPayUrl({
    recipient: '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU',
    amount: 29.72,
    splToken: MAINNET_USDC_MINT,
    reference: '4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T',
    label: 'Kyoto Matcha Studio',
    memo: 'inv_kyoto_matcha',
  });

  assert.ok(url.startsWith('solana:7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU?'));
  assert.ok(url.includes('spl-token=EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'));

  const matrix = encodeQrMatrix(url);
  assert.ok(matrix.size >= 21);
  // Top-left 7x7 finder outer border top-left corner must be dark (1)
  assert.equal(matrix.modules[0], 1);
  // Top-left finder inner white ring at (1,1) must be light (0)
  assert.equal(matrix.modules[matrix.size + 1], 0);
  // Top-left finder center (3,3) must be dark (1)
  assert.equal(matrix.modules[3 * matrix.size + 3], 1);

  const svg = generateQrSvg(url);
  assert.ok(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"'));
  assert.ok(svg.includes('<path d="'));
  assert.ok(svg.endsWith('</svg>'));
});

test('builds and inspects valid Solana v0 VersionedTransaction wire bytes', () => {
  const payer = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU';
  const recipient = '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM';
  const reference = '4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T';

  assert.equal(isValidSolanaAddress(payer), true);
  assert.equal(isValidSolanaAddress('not-a-solana-address'), false);

  const b64 = buildSolanaVersionedTransactionV0({
    payer,
    recipient,
    lamports: 25_000,
    memo: 'PayTail|inv_test|USD 25|SOL',
    reference,
  });

  const inspected = inspectSolanaTransactionBase64(b64);
  assert.equal(inspected.version, 'v0');
  assert.equal(inspected.signatureCount, 1);
  assert.equal(inspected.hasZeroPlaceholderSignature, true);
  assert.equal(inspected.numRequiredSignatures, 1);
  assert.equal(inspected.instructionCount, 2);
  assert.equal(inspected.addressTableLookupCount, 0);
  assert.ok(inspected.accountKeys.includes(payer));
  assert.ok(inspected.accountKeys.includes(recipient));
  assert.ok(inspected.accountKeys.includes(reference));
});
