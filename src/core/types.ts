export const SUPPORTED_CURRENCIES = [
  'USD',
  'EUR',
  'GBP',
  'MYR',
  'NGN',
  'PHP',
  'AED',
  'QAR',
  'JPY',
  'CAD',
  'AUD',
  'SGD',
] as const;

export type CurrencyCode = (typeof SUPPORTED_CURRENCIES)[number];

export const DATA_MODES = {
  LIVE: 'live',
  HYBRID_LIVE: 'hybrid-live-coingecko',
  SAMPLE_SNAPSHOT: 'sample-snapshot',
} as const;

export type DataMode = (typeof DATA_MODES)[keyof typeof DATA_MODES];

export const SPEND_STATUS = {
  READY: 'ready',
  WARN: 'warn',
  BLOCKED: 'blocked',
  INSUFFICIENT: 'insufficient',
} as const;

export type SpendStatus = (typeof SPEND_STATUS)[keyof typeof SPEND_STATUS];

export const CHECKOUT_MODES = {
  DEVNET_DEMO: 'devnet-demo',
  MAINNET_JUPITER: 'mainnet-jupiter',
} as const;

export type CheckoutMode = (typeof CHECKOUT_MODES)[keyof typeof CHECKOUT_MODES];

export interface CurrencyMeta {
  code: CurrencyCode;
  symbol: string;
  name: string;
  country: string;
  decimals: number;
  samplePerUsd: number;
}

export interface FxRatesSnapshot {
  baseUsdSolPrice: number;
  baseUsdUsdcPrice: number;
  ratesPerUsd: Record<CurrencyCode, number>;
  solPrices: Record<CurrencyCode, number>;
  usdcPrices: Record<CurrencyCode, number>;
  updatedAt: string;
  dataMode: DataMode;
  fallbackReason?: string;
}

export interface Invoice {
  id: string;
  merchantName: string;
  memo: string;
  recipient: string;
  reference: string;
  fiatCurrency: CurrencyCode;
  fiatAmount: number;
  usdAmount: number;
  usdcAmount: number;
  solAmount: number;
  fxRateUsdPerFiat: number;
  solPriceInFiat: number;
  solanaPayUrl: string;
  qrSvg: string;
  sharePath: string;
  blinkPath: string;
  createdAt: string;
  fxTimestamp: string;
  dataMode: DataMode;
}

export interface CreateInvoiceInput {
  merchantName: string;
  memo: string;
  recipient: string;
  fiatCurrency: CurrencyCode;
  fiatAmount: number;
}

export interface WalletTokenHolding {
  address: string;
  normalizedAddress: string;
  name: string;
  symbol: string;
  decimals: number;
  coingeckoCoinId: string | null;
  balanceRaw: string;
  balance: number;
  priceUsd: number | null;
  valueUsd: number | null;
  h24ChangePct: number | null;
  totalReserveInUsd: number | null;
  isNativeSol: boolean;
  isWrappedSol: boolean;
  imageUrl: string | null;
}

export interface PoolSummary {
  poolAddress: string;
  name: string;
  reserveInUsd: number;
  volume24hUsd: number;
}

export interface TokenSecurityInfo {
  address: string;
  mintAuthority: string | null;
  freezeAuthority: string | null;
  isHoneypot: boolean | null;
  gtVerified: boolean | null;
  gtScore: number | null;
  topPools: PoolSummary[];
  totalReserveInUsd: number | null;
}

export interface SpendableTokenEvaluation {
  address: string;
  normalizedAddress: string;
  symbol: string;
  name: string;
  decimals: number;
  imageUrl: string | null;
  isNativeSol: boolean;
  isWrappedSol: boolean;
  isDirectUsdc: boolean;
  balance: number;
  priceUsd: number;
  balanceUsd: number;
  balanceFiat: number;
  requiredTokenAmount: number;
  requiredFiat: number;
  poolReserveUsd: number;
  topPoolName: string | null;
  estimatedImpactPct: number;
  freezeAuthorityActive: boolean;
  mintAuthorityActive: boolean;
  status: SpendStatus;
  reasonCode: string;
  badgeLabel: string;
  plainEnglishReason: string;
  isBestToSpend: boolean;
}

export interface QuarantinedToken {
  address: string;
  symbol: string;
  name: string;
  balance: number;
  valueUsd: null;
  reasonCode: string;
  plainEnglishReason: string;
}

export interface WalletPreset {
  id: string;
  label: string;
  subtitle: string;
  address: string;
  scenarioTag: string;
}

export interface WalletScanResult {
  walletAddress: string;
  presetLabel: string | null;
  fiatCurrency: CurrencyCode;
  invoiceFiatAmount: number;
  invoiceUsdAmount: number;
  dataMode: DataMode;
  fallbackReason?: string;
  scannedAt: string;
  totalSpendableFiat: number;
  bestToSpend: SpendableTokenEvaluation | null;
  spendableTokens: SpendableTokenEvaluation[];
  blockedTokens: SpendableTokenEvaluation[];
  quarantinedTokens: QuarantinedToken[];
  cgEndpointsUsed: string[];
  disclaimer: string;
}

export interface CheckoutBuildRequest {
  invoiceId: string;
  payerAddress: string;
  tokenAddress: string;
  mode: CheckoutMode;
}

export interface SolanaTxInspection {
  version: 'v0' | 'legacy';
  signatureCount: number;
  hasZeroPlaceholderSignature: boolean;
  numRequiredSignatures: number;
  numReadonlySignedAccounts: number;
  numReadonlyUnsignedAccounts: number;
  accountKeys: string[];
  recentBlockhash: string;
  instructionCount: number;
  addressTableLookupCount: number;
  byteLength: number;
}

export interface ReceiptData {
  receiptId: string;
  invoiceId: string;
  merchantName: string;
  memo: string;
  merchantRecipient: string;
  payerAddress: string;
  reference: string;
  fiatCurrency: CurrencyCode;
  fiatAmount: number;
  usdAmount: number;
  settledUsdcAmount: number;
  tokenSpentSymbol: string;
  tokenSpentName: string;
  tokenSpentAddress: string;
  tokenSpentAmount: number;
  fxRateDescription: string;
  fxTimestamp: string;
  estimatedNetworkFeeUsd: number;
  estimatedNetworkFeeLabel: string;
  mode: CheckoutMode;
  routeSummary: string;
  simulationStatus: 'simulated-ok' | 'offline-verified-wire' | 'live-quote-built';
  simulationLogs: string[];
  signaturePreview: string;
  createdAt: string;
  dataMode: DataMode;
}

export interface CheckoutBuildResult {
  transactionBase64: string;
  message: string;
  mode: CheckoutMode;
  networkCluster: 'devnet' | 'mainnet-beta';
  recentBlockhash: string;
  inspection: SolanaTxInspection;
  receipt: ReceiptData;
  jupiterRouteSummary: string | null;
  dataMode: DataMode;
}

export interface ActionLinkItem {
  type: 'transaction';
  label: string;
  href: string;
  parameters?: Array<{
    name: string;
    label: string;
    required?: boolean;
  }>;
}

export interface ActionGetResponse {
  type: 'action';
  icon: string;
  title: string;
  description: string;
  label: string;
  disabled?: boolean;
  links?: {
    actions: ActionLinkItem[];
  };
}

export interface ActionPostResponse {
  type: 'transaction';
  transaction: string;
  message?: string;
}

export interface ActionsJson {
  rules: Array<{
    pathPattern: string;
    apiPath: string;
  }>;
}

export interface LegalBundle {
  productName: string;
  attribution: {
    coingeckoText: string;
    coingeckoUrl: string;
    geckoTerminalText: string;
    geckoTerminalUrl: string;
  };
  safetyDisclaimer: string;
  cachePolicy: string;
  sections: Array<{
    title: string;
    body: string;
  }>;
}

export interface WorkerRuntimeEnv {
  COINGECKO_API_KEY?: string;
  COINGECKO_BASE_URL?: string;
  APP_NAME?: string;
  SOLANA_NETWORK?: string;
  SOLANA_MAINNET_RPC?: string;
  SOLANA_DEVNET_RPC?: string;
  ASSETS?: {
    fetch(request: Request): Promise<Response>;
  };
}
