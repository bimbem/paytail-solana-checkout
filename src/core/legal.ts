import type { LegalBundle } from './types.ts';

export const SAFETY_DISCLAIMER =
  'Spendability & safety badges are computed by PayTail — not CoinGecko fields. Not financial advice.';

export function getLegalBundle(): LegalBundle {
  return {
    productName: 'PayTail',
    attribution: {
      coingeckoText: 'Powered by Coingecko API',
      coingeckoUrl: 'https://www.coingecko.com/en/api',
      geckoTerminalText: 'On-chain data provided by GeckoTerminal',
      geckoTerminalUrl: 'https://www.geckoterminal.com',
    },
    safetyDisclaimer: SAFETY_DISCLAIMER,
    cachePolicy:
      'Market FX rates and wallet balances are cached for 30 seconds; token security metadata and DEX pool snapshots are cached for 5 minutes (strictly under the 24-hour / 86,400-second maximum per CoinGecko API Terms §6).',
    sections: [
      {
        title: '1. Non-Custodial Checkout & Terms of Use',
        body: 'PayTail prepares unsigned Solana Pay transfer requests and Jupiter swap transactions for user review in your own wallet (such as Phantom or Solflare). PayTail never holds custody of private keys, funds, or merchant settlements, and no transaction executes without your explicit cryptographic signature.',
      },
      {
        title: '2. Data Attribution & Third-Party Sources',
        body: 'Spot fiat FX rates, token valuations, wallet holdings, and DEX pool reserves are retrieved via CoinGecko Pro API and GeckoTerminal on-chain endpoints when configured, or from recorded illustrative snapshots when running offline. Spendability checks, spoof-token quarantine rules, and liquidity badges are computed locally by PayTail and are not CoinGecko endorsements or financial advice.',
      },
      {
        title: '3. Privacy & Request Telemetry',
        body: 'Public Solana wallet addresses and invoice parameters submitted during checkout are processed transiently to compute spendable balances and build unsigned transactions. PayTail exposes domain-specific endpoints only and never stores or logs user private keys or API secrets.',
      },
      {
        title: '4. Market, Swap & Smart-Contract Risk Disclosure',
        body: 'Long-tail SPL tokens can experience rapid price swings, thin liquidity, or issuer-controlled freeze authorities. Always verify recipient address, token amount, and simulated balance changes in your wallet popup before confirming. Demo Mode transactions target Solana Devnet for safe testing.',
      },
    ],
  };
}
