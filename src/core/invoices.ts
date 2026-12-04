import { generateRandomSolanaPubkey, isValidSolanaAddress } from './base58.ts';
import { convertFiatToUsd, normalizeCurrency, roundCurrency } from './currencies.ts';
import { generateQrSvg } from './qr.ts';
import { MAINNET_USDC_MINT } from './snapshots.ts';
import { buildSolanaPayUrl } from './solana.ts';
import type { CreateInvoiceInput, FxRatesSnapshot, Invoice } from './types.ts';

export const DEFAULT_DEMO_MERCHANT_RECIPIENT = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU';

function buildSeededInvoice(params: {
  id: string;
  merchantName: string;
  memo: string;
  recipient: string;
  reference: string;
  fiatCurrency: Invoice['fiatCurrency'];
  fiatAmount: number;
  fx: FxRatesSnapshot;
}): Invoice {
  const { id, merchantName, memo, recipient, reference, fiatCurrency, fiatAmount, fx } = params;
  const usdAmount = Number(convertFiatToUsd(fiatAmount, fiatCurrency, fx.ratesPerUsd).toFixed(4));
  const usdcAmount = Number((usdAmount / (fx.baseUsdUsdcPrice || 1)).toFixed(2));
  const solAmount = Number((usdAmount / fx.baseUsdSolPrice).toFixed(6));

  const solanaPayUrl = buildSolanaPayUrl({
    recipient,
    amount: usdcAmount,
    splToken: MAINNET_USDC_MINT,
    reference,
    label: merchantName,
    message: memo,
    memo: id,
  });

  return {
    id,
    merchantName,
    memo,
    recipient,
    reference,
    fiatCurrency,
    fiatAmount: roundCurrency(fiatAmount, fiatCurrency),
    usdAmount: Number(usdAmount.toFixed(2)),
    usdcAmount,
    solAmount,
    fxRateUsdPerFiat: Number(fx.ratesPerUsd[fiatCurrency].toFixed(4)),
    solPriceInFiat: fx.solPrices[fiatCurrency],
    solanaPayUrl,
    qrSvg: generateQrSvg(solanaPayUrl),
    sharePath: `/?invoice=${encodeURIComponent(id)}`,
    blinkPath: `/api/actions/pay/${encodeURIComponent(id)}`,
    createdAt: fx.updatedAt,
    fxTimestamp: fx.updatedAt,
    dataMode: fx.dataMode,
  };
}

export class InvoiceStore {
  private readonly invoices = new Map<string, Invoice>();

  ensureSeeded(fx: FxRatesSnapshot): void {
    const seeds = [
      {
        id: 'inv_kyoto_matcha',
        merchantName: 'Kyoto Matcha Studio',
        memo: 'Ceremonial Uji Matcha & Pastry Set',
        recipient: DEFAULT_DEMO_MERCHANT_RECIPIENT,
        reference: '4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T',
        fiatCurrency: 'JPY' as const,
        fiatAmount: 4500,
      },
      {
        id: 'inv_dubai_design',
        merchantName: 'Noor Creative Studio',
        memo: 'Brand Kit Milestone #2',
        recipient: '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM',
        reference: 'AvwKNp4oFbJEnRgYP1TGdYNjKzrxHedDJxAyu3GewVQv',
        fiatCurrency: 'AED' as const,
        fiatAmount: 450,
      },
      {
        id: 'inv_kl_cowork',
        merchantName: 'Bangsar Roastery & Desk',
        memo: 'Day Pass + Cold Brew',
        recipient: DEFAULT_DEMO_MERCHANT_RECIPIENT,
        reference: '5WqNXPTa9h1eKfB5VGEx2Gs6drCaU911Jx1kL3SqbKNg',
        fiatCurrency: 'MYR' as const,
        fiatAmount: 85,
      },
    ];

    for (const seed of seeds) {
      if (!this.invoices.has(seed.id)) {
        this.invoices.set(seed.id, buildSeededInvoice({ ...seed, fx }));
      }
    }
  }

  list(fx: FxRatesSnapshot): Invoice[] {
    this.ensureSeeded(fx);
    return Array.from(this.invoices.values());
  }

  get(id: string, fx: FxRatesSnapshot): Invoice | null {
    this.ensureSeeded(fx);
    return this.invoices.get(id) ?? null;
  }

  create(input: CreateInvoiceInput, fx: FxRatesSnapshot): Invoice {
    this.ensureSeeded(fx);
    const currency = normalizeCurrency(input.fiatCurrency);
    const fiatAmount = Number(input.fiatAmount);
    if (!Number.isFinite(fiatAmount) || fiatAmount <= 0 || fiatAmount > 1_000_000_000) {
      throw new Error('Invoice amount must be a positive finite number');
    }
    const merchantName = (input.merchantName || '').trim().slice(0, 64) || 'PayTail Merchant';
    const memo = (input.memo || '').trim().slice(0, 120) || 'Checkout Invoice';
    const recipient = (input.recipient || DEFAULT_DEMO_MERCHANT_RECIPIENT).trim();
    if (!isValidSolanaAddress(recipient)) {
      throw new Error('Merchant recipient must be a valid Solana address');
    }

    const shortHex = crypto.randomUUID().replace(/-/g, '').slice(0, 10);
    const id = `inv_${shortHex}`;
    const reference = generateRandomSolanaPubkey();

    const invoice = buildSeededInvoice({
      id,
      merchantName,
      memo,
      recipient,
      reference,
      fiatCurrency: currency,
      fiatAmount,
      fx,
    });
    invoice.createdAt = new Date().toISOString();

    if (this.invoices.size > 300) {
      const oldest = this.invoices.keys().next().value;
      if (oldest && !oldest.startsWith('inv_kyoto') && !oldest.startsWith('inv_dubai') && !oldest.startsWith('inv_kl')) {
        this.invoices.delete(oldest);
      }
    }
    this.invoices.set(id, invoice);
    return invoice;
  }
}
