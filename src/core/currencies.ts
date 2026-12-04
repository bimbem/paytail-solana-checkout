import { SUPPORTED_CURRENCIES } from './types.ts';
import type { CurrencyCode, CurrencyMeta } from './types.ts';

export const CURRENCY_CATALOG: Record<CurrencyCode, CurrencyMeta> = {
  USD: { code: 'USD', symbol: '$', name: 'US Dollar', country: 'United States', decimals: 2, samplePerUsd: 1 },
  EUR: { code: 'EUR', symbol: '€', name: 'Euro', country: 'Eurozone', decimals: 2, samplePerUsd: 0.92 },
  GBP: { code: 'GBP', symbol: '£', name: 'British Pound', country: 'United Kingdom', decimals: 2, samplePerUsd: 0.78 },
  MYR: { code: 'MYR', symbol: 'RM', name: 'Malaysian Ringgit', country: 'Malaysia', decimals: 2, samplePerUsd: 4.42 },
  NGN: { code: 'NGN', symbol: '₦', name: 'Nigerian Naira', country: 'Nigeria', decimals: 2, samplePerUsd: 1585.0 },
  PHP: { code: 'PHP', symbol: '₱', name: 'Philippine Peso', country: 'Philippines', decimals: 2, samplePerUsd: 57.6 },
  AED: { code: 'AED', symbol: 'AED ', name: 'UAE Dirham', country: 'United Arab Emirates', decimals: 2, samplePerUsd: 3.6725 },
  QAR: { code: 'QAR', symbol: 'QAR ', name: 'Qatari Riyal', country: 'Qatar', decimals: 2, samplePerUsd: 3.64 },
  JPY: { code: 'JPY', symbol: '¥', name: 'Japanese Yen', country: 'Japan', decimals: 0, samplePerUsd: 151.4 },
  CAD: { code: 'CAD', symbol: 'CA$', name: 'Canadian Dollar', country: 'Canada', decimals: 2, samplePerUsd: 1.39 },
  AUD: { code: 'AUD', symbol: 'A$', name: 'Australian Dollar', country: 'Australia', decimals: 2, samplePerUsd: 1.53 },
  SGD: { code: 'SGD', symbol: 'S$', name: 'Singapore Dollar', country: 'Singapore', decimals: 2, samplePerUsd: 1.33 },
};

export function isSupportedCurrency(code: string): code is CurrencyCode {
  return (SUPPORTED_CURRENCIES as readonly string[]).includes(code.toUpperCase());
}

export function normalizeCurrency(code: string): CurrencyCode {
  const upper = code.trim().toUpperCase();
  if (!isSupportedCurrency(upper)) {
    throw new Error(`Unsupported currency "${code}". Supported: ${SUPPORTED_CURRENCIES.join(', ')}`);
  }
  return upper;
}

export function roundCurrency(amount: number, code: CurrencyCode): number {
  const decimals = CURRENCY_CATALOG[code].decimals;
  const factor = 10 ** decimals;
  return Math.round(amount * factor) / factor;
}

export function formatFiat(amount: number, code: CurrencyCode): string {
  const meta = CURRENCY_CATALOG[code];
  const rounded = roundCurrency(amount, code);
  const formatted = rounded.toLocaleString('en-US', {
    minimumFractionDigits: meta.decimals,
    maximumFractionDigits: meta.decimals,
  });
  return `${meta.symbol}${formatted}`;
}

export function convertFiatToUsd(fiatAmount: number, code: CurrencyCode, ratesPerUsd: Record<CurrencyCode, number>): number {
  const perUsd = ratesPerUsd[code];
  if (!Number.isFinite(perUsd) || perUsd <= 0) {
    throw new Error(`Invalid FX rate for ${code}`);
  }
  return fiatAmount / perUsd;
}

export function convertUsdToFiat(usdAmount: number, code: CurrencyCode, ratesPerUsd: Record<CurrencyCode, number>): number {
  const perUsd = ratesPerUsd[code];
  if (!Number.isFinite(perUsd) || perUsd <= 0) {
    throw new Error(`Invalid FX rate for ${code}`);
  }
  return roundCurrency(usdAmount * perUsd, code);
}
