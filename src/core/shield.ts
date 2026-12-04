import { convertUsdToFiat, formatFiat } from './currencies.ts';
import { MAINNET_USDC_MINT } from './snapshots.ts';
import type {
  CurrencyCode,
  QuarantinedToken,
  SpendStatus,
  SpendableTokenEvaluation,
  TokenSecurityInfo,
  WalletTokenHolding,
} from './types.ts';

export const MIN_POOL_RESERVE_USD = 2000;
export const THIN_POOL_IMPACT_PCT = 1.0;
export const BLOCK_IMPACT_PCT = 5.0;

export function isAuthorityActive(raw: string | boolean | null | undefined): boolean {
  if (raw === null || raw === undefined || raw === false) return false;
  if (raw === true) return true;
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed || trimmed === 'no' || trimmed === 'none' || trimmed === 'null' || trimmed === 'false') {
    return false;
  }
  return true;
}

export function isSpoofOrUnvaluedHolding(holding: WalletTokenHolding): boolean {
  // Per KIT.md & CoinGecko wallet balance spec: value_usd === null indicates unverified/spoof look-alike token
  return holding.valueUsd === null || holding.valueUsd === undefined;
}

export interface EvaluateWalletParams {
  holdings: WalletTokenHolding[];
  securityByAddress: Map<string, TokenSecurityInfo | null>;
  invoiceUsdAmount: number;
  fiatCurrency: CurrencyCode;
  ratesPerUsd: Record<CurrencyCode, number>;
}

export function evaluateWalletSpendability(params: EvaluateWalletParams): {
  bestToSpend: SpendableTokenEvaluation | null;
  spendableTokens: SpendableTokenEvaluation[];
  blockedTokens: SpendableTokenEvaluation[];
  quarantinedTokens: QuarantinedToken[];
  totalSpendableFiat: number;
} {
  const { holdings, securityByAddress, invoiceUsdAmount, fiatCurrency, ratesPerUsd } = params;
  const quarantinedTokens: QuarantinedToken[] = [];
  const evaluated: SpendableTokenEvaluation[] = [];

  for (const holding of holdings) {
    if (isSpoofOrUnvaluedHolding(holding)) {
      quarantinedTokens.push({
        address: holding.address,
        symbol: holding.symbol,
        name: holding.name,
        balance: holding.balance,
        valueUsd: null,
        reasonCode: 'NULL_VALUE_USD_SPOOF_SHIELD',
        plainEnglishReason:
          'Hidden by PayTail Shield: Unverified token with no recognized market value (value_usd: null — common airdrop/spoof look-alike).',
      });
      continue;
    }

    const priceUsd = holding.priceUsd ?? (holding.balance > 0 ? (holding.valueUsd ?? 0) / holding.balance : 0);
    const balanceUsd = holding.valueUsd ?? 0;

    if (!Number.isFinite(priceUsd) || priceUsd <= 0) {
      quarantinedTokens.push({
        address: holding.address,
        symbol: holding.symbol,
        name: holding.name,
        balance: holding.balance,
        valueUsd: null,
        reasonCode: 'UNPRICED_TOKEN',
        plainEnglishReason: 'Hidden by PayTail Shield: Token has no reliable spot USD market price.',
      });
      continue;
    }

    const sec = securityByAddress.get(holding.normalizedAddress) ?? null;
    const isDirectUsdc = holding.normalizedAddress === MAINNET_USDC_MINT;
    const topPool = sec?.topPools[0] ?? null;
    const poolReserveUsd =
      topPool?.reserveInUsd ?? sec?.totalReserveInUsd ?? holding.totalReserveInUsd ?? 0;

    const freezeAuthorityActive = isAuthorityActive(sec?.freezeAuthority);
    const mintAuthorityActive = isAuthorityActive(sec?.mintAuthority);
    const isHoneypot = sec?.isHoneypot === true;

    const swapBufferFactor = isDirectUsdc ? 1.0 : 1.005;
    const requiredUsd = invoiceUsdAmount * swapBufferFactor;
    const requiredTokenAmount = requiredUsd / priceUsd;

    const estimatedImpactPct = isDirectUsdc
      ? 0
      : poolReserveUsd > 0
        ? Math.min(100, Number(((invoiceUsdAmount / (poolReserveUsd / 2)) * 100).toFixed(2)))
        : 100;

    const balanceFiat = convertUsdToFiat(balanceUsd, fiatCurrency, ratesPerUsd);
    const requiredFiat = convertUsdToFiat(requiredUsd, fiatCurrency, ratesPerUsd);

    let status: SpendStatus = 'ready';
    let reasonCode = 'SAFE_AND_LIQUID';
    let badgeLabel = isDirectUsdc ? 'Zero-Swap Direct USDC' : 'Safe & Liquid';
    let plainEnglishReason = isDirectUsdc
      ? `Direct USDC settlement — zero DEX swap slippage. You hold ${formatFiat(balanceFiat, fiatCurrency)}.`
      : `Deep liquidity (${topPool?.name ?? 'Solana DEX'}, ~$${Math.round(poolReserveUsd).toLocaleString('en-US')} pool). Est. impact ${estimatedImpactPct}%.`;

    if (freezeAuthorityActive) {
      status = 'blocked';
      reasonCode = 'FREEZE_AUTHORITY_ACTIVE';
      badgeLabel = 'Blocked · Freeze Risk';
      plainEnglishReason =
        'Blocked for your safety: Token issuer still controls freeze_authority and could lock transfers mid-payment.';
    } else if (isHoneypot) {
      status = 'blocked';
      reasonCode = 'HONEYPOT_DETECTED';
      badgeLabel = 'Blocked · Unsellable';
      plainEnglishReason =
        'Blocked for your safety: Token smart contract restricts selling into USDC.';
    } else if (balanceUsd < requiredUsd) {
      status = 'insufficient';
      reasonCode = 'INSUFFICIENT_BALANCE';
      badgeLabel = 'Balance Too Low';
      plainEnglishReason = `Need ${formatFiat(requiredFiat, fiatCurrency)} to cover this invoice; wallet holds ${formatFiat(balanceFiat, fiatCurrency)}.`;
    } else if (!isDirectUsdc && (poolReserveUsd < Math.max(MIN_POOL_RESERVE_USD, invoiceUsdAmount * 5) || estimatedImpactPct >= BLOCK_IMPACT_PCT)) {
      status = 'blocked';
      reasonCode = 'INSUFFICIENT_POOL_LIQUIDITY';
      badgeLabel = 'Blocked · Low Liquidity';
      plainEnglishReason = `Blocked: DEX pool depth ($${Math.round(poolReserveUsd).toLocaleString('en-US')}) is too shallow for a safe ${formatFiat(requiredFiat, fiatCurrency)} conversion.`;
    } else if (!isDirectUsdc && estimatedImpactPct > THIN_POOL_IMPACT_PCT) {
      status = 'warn';
      reasonCode = 'THIN_POOL_WARNING';
      badgeLabel = `Thin Pool (~${estimatedImpactPct}% slip)`;
      plainEnglishReason = `Proceed with care: Small liquidity pool ($${Math.round(poolReserveUsd).toLocaleString('en-US')}) adds ~${estimatedImpactPct}% estimated price impact.`;
    }

    evaluated.push({
      address: holding.address,
      normalizedAddress: holding.normalizedAddress,
      symbol: holding.symbol,
      name: holding.name,
      decimals: holding.decimals,
      imageUrl: holding.imageUrl,
      isNativeSol: holding.isNativeSol,
      isWrappedSol: holding.isWrappedSol,
      isDirectUsdc,
      balance: holding.balance,
      priceUsd,
      balanceUsd,
      balanceFiat,
      requiredTokenAmount,
      requiredFiat,
      poolReserveUsd,
      topPoolName: topPool?.name ?? null,
      estimatedImpactPct,
      freezeAuthorityActive,
      mintAuthorityActive,
      status,
      reasonCode,
      badgeLabel,
      plainEnglishReason,
      isBestToSpend: false,
    });
  }

  const spendableTokens = evaluated.filter((t) => t.status === 'ready' || t.status === 'warn');
  const blockedTokens = evaluated.filter((t) => t.status === 'blocked' || t.status === 'insufficient');

  spendableTokens.sort((a, b) => {
    if (a.status !== b.status) return a.status === 'ready' ? -1 : 1;
    if (a.isDirectUsdc !== b.isDirectUsdc) return a.isDirectUsdc ? -1 : 1;
    if (a.estimatedImpactPct !== b.estimatedImpactPct) return a.estimatedImpactPct - b.estimatedImpactPct;
    if (a.isNativeSol !== b.isNativeSol) return a.isNativeSol ? -1 : 1;
    return b.balanceUsd - a.balanceUsd;
  });

  if (spendableTokens.length > 0) {
    spendableTokens[0]!.isBestToSpend = true;
  }

  const bestToSpend = spendableTokens[0] ?? null;
  const totalSpendableFiat = spendableTokens.reduce((sum, t) => sum + t.balanceFiat, 0);

  return {
    bestToSpend,
    spendableTokens,
    blockedTokens,
    quarantinedTokens,
    totalSpendableFiat: Number(totalSpendableFiat.toFixed(2)),
  };
}
