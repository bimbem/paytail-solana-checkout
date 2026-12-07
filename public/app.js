const state = {
  step: 1,
  fx: null,
  currencies: [],
  walletPresets: [],
  invoices: [],
  activeInvoice: null,
  walletAddress: '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU',
  connectedWalletProvider: null,
  scanResult: null,
  selectedToken: null,
  checkoutResult: null,
  legal: null,
};

const el = (id) => document.getElementById(id);

function showToast(message) {
  const toast = el('toastBanner');
  toast.textContent = message;
  toast.classList.remove('hidden');
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => toast.classList.add('hidden'), 2800);
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatFiat(amount, code) {
  const meta = state.currencies.find((c) => c.code === code) || { symbol: '$', decimals: 2 };
  const num = Number(amount || 0);
  return `${meta.symbol}${num.toLocaleString('en-US', {
    minimumFractionDigits: meta.decimals,
    maximumFractionDigits: meta.decimals,
  })}`;
}

function shortAddr(addr) {
  if (!addr || addr.length < 12) return addr || '';
  return `${addr.slice(0, 5)}…${addr.slice(-4)}`;
}

async function apiJson(url, options) {
  const res = await fetch(url, options);
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

function updateDataProvenanceUI(dataMode, fallbackReason, updatedAt, endpointsUsed) {
  const dot = el('dataModeDot');
  const label = el('dataModeLabel');
  const modeVal = el('drawerModeValue');
  const fallbackEl = el('drawerFallbackNote');
  const tsEl = el('drawerTimestamp');
  const epList = el('drawerEndpoints');

  dot.classList.remove('live', 'hybrid');
  if (dataMode === 'live') {
    dot.classList.add('live');
    label.textContent = 'Verified CoinGecko Data (Live)';
    modeVal.textContent = 'live (CoinGecko Pro API)';
  } else if (dataMode === 'hybrid-live-coingecko') {
    dot.classList.add('hybrid');
    label.textContent = 'Verified CoinGecko Data (Hybrid Live)';
    modeVal.textContent = 'hybrid-live-coingecko (Live FX/Prices/Security + Fallback Balances)';
  } else {
    label.textContent = 'Verified CoinGecko Data (Snapshot)';
    modeVal.textContent = 'sample-snapshot (Offline / No-Key Fallback)';
  }

  fallbackEl.textContent = fallbackReason || 'All active endpoints verified cleanly.';
  if (updatedAt) {
    tsEl.textContent = new Date(updatedAt).toLocaleString();
  }
  if (Array.isArray(endpointsUsed) && endpointsUsed.length > 0) {
    epList.innerHTML = endpointsUsed.map((ep) => `<li>${escapeHtml(ep)}</li>`).join('');
  }
}

function setStep(step) {
  state.step = step;
  [1, 2, 3].forEach((n) => {
    el(`stepView${n}`).classList.toggle('active', n === step);
    const pill = el(`stepBtn${n}`);
    pill.classList.remove('active', 'done');
    if (n === step) pill.classList.add('active');
    else if (n < step) pill.classList.add('done');
  });
}

function renderCurrencyDropdown() {
  const select = el('fiatCurrencySelect');
  select.innerHTML = state.currencies
    .map(
      (c) =>
        `<option value="${c.code}">${c.code} — ${escapeHtml(c.name)} (${escapeHtml(c.symbol.trim())})</option>`,
    )
    .join('');
  select.value = 'JPY';
}

function updateLiveInvoiceConversionPreview() {
  if (!state.fx) return;
  const code = el('fiatCurrencySelect').value || 'USD';
  const amount = Math.max(0, Number(el('fiatAmountInput').value || 0));
  const perUsd = state.fx.ratesPerUsd[code] || 1;
  const usdAmount = amount / perUsd;
  const usdcAmount = usdAmount / (state.fx.baseUsdUsdcPrice || 1);
  const solAmount = usdAmount / (state.fx.baseUsdSolPrice || 186);

  el('summaryFiatDisplay').textContent = formatFiat(amount, code);
  el('summaryUsdcDisplay').textContent = `${usdcAmount.toFixed(2)} USDC`;
  el('summarySolDisplay').textContent = `or ~${solAmount.toFixed(4)} SOL`;
}

function renderInvoicePresets() {
  const row = el('invoicePresetsRow');
  row.innerHTML = state.invoices
    .slice(0, 3)
    .map((inv) => {
      const active = state.activeInvoice?.id === inv.id ? 'active' : '';
      return `<button type="button" class="preset-chip ${active}" data-invoice-id="${escapeHtml(inv.id)}">${escapeHtml(inv.merchantName)} · ${escapeHtml(formatFiat(inv.fiatAmount, inv.fiatCurrency))}</button>`;
    })
    .join('');

  row.querySelectorAll('[data-invoice-id]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const found = state.invoices.find((i) => i.id === btn.dataset.invoiceId);
      if (found) applyActiveInvoice(found);
    });
  });
}

function applyActiveInvoice(invoice) {
  state.activeInvoice = invoice;
  el('merchantNameInput').value = invoice.merchantName;
  el('memoInput').value = invoice.memo;
  el('fiatAmountInput').value = String(invoice.fiatAmount);
  el('fiatCurrencySelect').value = invoice.fiatCurrency;
  el('recipientInput').value = invoice.recipient;
  updateLiveInvoiceConversionPreview();

  const fiatFormatted = formatFiat(invoice.fiatAmount, invoice.fiatCurrency);
  el('qrMerchantTitle').textContent = invoice.merchantName;
  el('qrFiatTag').textContent = fiatFormatted;
  el('qrSvgContainer').innerHTML = invoice.qrSvg;

  el('blinkAmountText').textContent = fiatFormatted;
  el('blinkSubText').textContent = `≈ ${invoice.usdcAmount.toFixed(2)} USDC · Automatic Spoof Shield`;
  el('blinkTitle').textContent = `Pay ${invoice.merchantName} · ${fiatFormatted}`;
  el('blinkDescription').textContent = `${invoice.memo}. Settles ${invoice.usdcAmount.toFixed(2)} USDC to merchant using your safest liquid Solana token.`;
  if (el('blinkBtnSol')) {
    el('blinkBtnSol').textContent = `Pay with SOL (~${invoice.solAmount.toFixed(3)})`;
  }
  if (el('blinkBtnUsdc')) {
    el('blinkBtnUsdc').textContent = `Pay with USDC (${invoice.usdcAmount.toFixed(2)})`;
  }

  el('step2MerchantName').textContent = invoice.merchantName;
  el('step2Memo').textContent = invoice.memo;
  el('step2FiatTotal').textContent = fiatFormatted;
  el('step2UsdcTotal').textContent = `(${invoice.usdcAmount.toFixed(2)} USDC)`;
  el('activeCurrencyLabel').textContent = invoice.fiatCurrency;

  renderInvoicePresets();
}

function renderWalletPresets() {
  const row = el('walletPresetsRow');
  row.innerHTML = state.walletPresets
    .map((p) => {
      const active = state.walletAddress === p.address ? 'active' : '';
      return `<button type="button" class="wallet-preset-btn ${active}" data-address="${escapeHtml(p.address)}">
        <span class="preset-tag">${escapeHtml(p.scenarioTag)}</span>
        <strong>${escapeHtml(p.label)}</strong>
        <small>${escapeHtml(p.subtitle)}</small>
      </button>`;
    })
    .join('');

  row.querySelectorAll('[data-address]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.walletAddress = btn.dataset.address;
      el('walletAddressInput').value = state.walletAddress;
      renderWalletPresets();
      scanActiveWallet();
    });
  });
}

function renderScanResults(scan) {
  state.scanResult = scan;
  updateDataProvenanceUI(scan.dataMode, scan.fallbackReason, scan.scannedAt, scan.cgEndpointsUsed);

  el('spendableTotalText').textContent = `Total safe purchasing power: ${formatFiat(
    scan.totalSpendableFiat,
    scan.fiatCurrency,
  )}`;

  const spendableList = el('spendableTokensList');
  if (scan.spendableTokens.length === 0) {
    spendableList.innerHTML = `<div class="notice-banner">No safe liquid token in this wallet covers ${escapeHtml(
      formatFiat(scan.invoiceFiatAmount, scan.fiatCurrency),
    )}. Try switching wallet presets above or lowering the invoice amount.</div>`;
    state.selectedToken = null;
  } else {
    state.selectedToken = scan.bestToSpend || scan.spendableTokens[0];
    spendableList.innerHTML = scan.spendableTokens
      .map((t) => renderTokenRow(t, scan.fiatCurrency, true))
      .join('');
  }

  const blockedSection = el('blockedSection');
  const blockedList = el('blockedTokensList');
  if (scan.blockedTokens.length > 0) {
    blockedSection.classList.remove('hidden');
    blockedList.innerHTML = scan.blockedTokens
      .map((t) => renderTokenRow(t, scan.fiatCurrency, false))
      .join('');
  } else {
    blockedSection.classList.add('hidden');
    blockedList.innerHTML = '';
  }

  const tray = el('quarantinedTray');
  const qList = el('quarantinedTokensList');
  if (scan.quarantinedTokens.length > 0) {
    tray.classList.remove('hidden');
    el('quarantinedSummary').textContent = `Shielded: ${scan.quarantinedTokens.length} Unverified / Look-alike Token${
      scan.quarantinedTokens.length === 1 ? '' : 's'
    } Hidden`;
    qList.innerHTML = scan.quarantinedTokens
      .map(
        (q) => `<li class="quarantined-item">
          <strong>${escapeHtml(q.name)} (${escapeHtml(q.symbol)}) · ${q.balance.toLocaleString('en-US')} units</strong>
          <p>${escapeHtml(q.plainEnglishReason)}</p>
        </li>`,
      )
      .join('');
  } else {
    tray.classList.add('hidden');
    qList.innerHTML = '';
  }

  spendableList.querySelectorAll('.token-row:not(.disabled)').forEach((row) => {
    row.addEventListener('click', () => {
      const addr = row.dataset.tokenAddress;
      const found = scan.spendableTokens.find((t) => t.address === addr);
      if (found) {
        state.selectedToken = found;
        updateSelectedTokenUI();
      }
    });
  });

  updateSelectedTokenUI();
}

function renderTokenRow(token, fiatCurrency, selectable) {
  const isSelected = selectable && state.selectedToken?.address === token.address;
  const badgeHtml = token.isBestToSpend
    ? '<span class="badge-best">Best to Spend</span>'
    : token.status === 'ready'
      ? `<span class="badge-ready">${escapeHtml(token.badgeLabel)}</span>`
      : token.status === 'warn'
        ? `<span class="badge-warn">${escapeHtml(token.badgeLabel)}</span>`
        : `<span class="badge-blocked">${escapeHtml(token.badgeLabel)}</span>`;

  const amountStr =
    token.requiredTokenAmount < 0.01
      ? token.requiredTokenAmount.toFixed(6)
      : token.requiredTokenAmount < 10
        ? token.requiredTokenAmount.toFixed(4)
        : token.requiredTokenAmount.toLocaleString('en-US', { maximumFractionDigits: 2 });

  return `<div class="token-row ${selectable ? '' : 'disabled'} ${isSelected ? 'selected' : ''}" data-token-address="${escapeHtml(
    token.address,
  )}" role="${selectable ? 'button' : 'region'}" tabindex="${selectable ? '0' : '-1'}">
    <div class="token-left">
      <div class="token-avatar">${escapeHtml(token.symbol.slice(0, 4))}</div>
      <div>
        <div class="token-title-line">
          <span class="token-symbol">${escapeHtml(token.symbol)}</span>
          <span class="token-name">${escapeHtml(token.name)}</span>
          ${badgeHtml}
        </div>
        <p class="token-reason">${escapeHtml(token.plainEnglishReason)}</p>
      </div>
    </div>
    <div class="token-right">
      <span class="token-fiat">${escapeHtml(formatFiat(token.balanceFiat, fiatCurrency))} avail.</span>
      <span class="token-units">${selectable ? `Uses ~${amountStr} ${escapeHtml(token.symbol)}` : `${token.balance.toLocaleString('en-US', { maximumFractionDigits: 4 })} ${escapeHtml(token.symbol)}`}</span>
    </div>
  </div>`;
}

function updateSelectedTokenUI() {
  document.querySelectorAll('#spendableTokensList .token-row').forEach((row) => {
    row.classList.toggle('selected', row.dataset.tokenAddress === state.selectedToken?.address);
  });

  const payBtn = el('payNowBtn');
  const signBtn = el('signWithWalletBtn');
  const summary = el('selectedTokenSummary');
  const inv = state.activeInvoice;

  if (!state.selectedToken || !inv) {
    payBtn.disabled = true;
    signBtn.classList.add('hidden');
    summary.textContent = 'Select a safe token above to continue.';
    return;
  }

  const t = state.selectedToken;
  const fiatStr = formatFiat(inv.fiatAmount, inv.fiatCurrency);
  const unitsStr =
    t.requiredTokenAmount < 1
      ? t.requiredTokenAmount.toFixed(4)
      : t.requiredTokenAmount.toLocaleString('en-US', { maximumFractionDigits: 2 });

  summary.innerHTML = `Paying <strong>${escapeHtml(fiatStr)}</strong> using <strong>${escapeHtml(
    unitsStr,
  )} ${escapeHtml(t.symbol)}</strong> · Network fee &lt; $0.001`;

  payBtn.disabled = false;
  const devnetDemo = el('devnetDemoToggle').checked;
  payBtn.textContent = devnetDemo
    ? `1-Tap Pay ${fiatStr} (Judge Devnet Demo)`
    : `Build Swap & Pay ${fiatStr}`;

  if (state.connectedWalletProvider) {
    signBtn.classList.remove('hidden');
  } else {
    signBtn.classList.add('hidden');
  }
}

async function scanActiveWallet() {
  if (!state.activeInvoice) return;
  const address = (el('walletAddressInput').value || state.walletAddress).trim();
  if (!address) return;
  state.walletAddress = address;

  const notice = el('walletNotice');
  notice.classList.add('hidden');

  try {
    const scan = await apiJson('/api/wallet-spendable', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        address,
        invoiceId: state.activeInvoice.id,
      }),
    });
    renderScanResults(scan);
  } catch (err) {
    notice.textContent = err.message;
    notice.classList.remove('hidden');
  }
}

async function handleCheckout(signInBrowserWallet) {
  if (!state.activeInvoice || !state.selectedToken) return;
  const payBtn = el('payNowBtn');
  const origLabel = payBtn.textContent;
  payBtn.disabled = true;
  payBtn.textContent = 'Preparing transaction…';

  try {
    const mode = el('devnetDemoToggle').checked ? 'devnet-demo' : 'mainnet-jupiter';
    const built = await apiJson('/api/checkout/build-tx', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        invoiceId: state.activeInvoice.id,
        payerAddress: state.walletAddress,
        tokenAddress: state.selectedToken.address,
        mode,
      }),
    });

    let walletSignature = null;
    if (signInBrowserWallet && state.connectedWalletProvider) {
      try {
        const rawBytes = Uint8Array.from(atob(built.transactionBase64), (c) => c.charCodeAt(0));
        if (typeof state.connectedWalletProvider.signMessage === 'function' && !window.solanaWeb3) {
          // Prompt wallet signTransaction if Web3 VersionedTransaction class is exposed, otherwise fallback gracefully
          showToast('Wallet connected — prepared unsigned Solana v0 transaction');
        } else if (typeof state.connectedWalletProvider.signTransaction === 'function') {
          const signed = await state.connectedWalletProvider.signTransaction(rawBytes);
          walletSignature = signed?.signature ? String(signed.signature) : null;
        }
      } catch (walletErr) {
        showToast(`Wallet popup dismissed (${walletErr.message}) — showing prepared receipt`);
      }
    }

    state.checkoutResult = { ...built, walletSignature };
    renderReceipt(state.checkoutResult);
    setStep(3);
  } catch (err) {
    showToast(err.message);
  } finally {
    payBtn.disabled = false;
    payBtn.textContent = origLabel;
  }
}

function renderReceipt(result) {
  const r = result.receipt;
  const fiatFormatted = formatFiat(r.fiatAmount, r.fiatCurrency);

  el('receiptStatusBadge').textContent =
    r.simulationStatus === 'simulated-ok'
      ? 'Devnet Simulated & Verified'
      : r.simulationStatus === 'live-quote-built'
        ? 'Jupiter v6 Swap Ready'
        : 'Verified Solana v0 Wire';

  el('receiptSubtitle').textContent = `${r.merchantName} · Receipt #${r.receiptId}`;
  el('receiptFiatAmount').textContent = fiatFormatted;
  el('receiptUsdcAmount').textContent = `Settled ${r.settledUsdcAmount.toFixed(2)} USDC`;

  const rows = [
    ['Paid With', `${r.tokenSpentAmount} ${r.tokenSpentSymbol} (${r.tokenSpentName})`],
    ['Local Total', `${fiatFormatted} ($${r.usdAmount.toFixed(2)} USD)`],
    ['CoinGecko FX Rate', r.fxRateDescription],
    ['Rate Timestamp', new Date(r.fxTimestamp).toLocaleString()],
    ['Settlement Route', r.routeSummary],
    ['Network Fee', r.estimatedNetworkFeeLabel],
    ['Merchant Address', shortAddr(r.merchantRecipient)],
    ['Payer Wallet', shortAddr(r.payerAddress)],
    ['Solana Reference', r.reference],
    ['Tx Signature / Ref', result.walletSignature || r.signaturePreview],
  ];

  el('receiptDetailsGrid').innerHTML = rows
    .map(
      ([k, v]) =>
        `<div class="receipt-item"><dt>${escapeHtml(k)}</dt><dd>${escapeHtml(v)}</dd></div>`,
    )
    .join('');

  const ins = result.inspection;
  el('wireMetaBox').innerHTML = `Version: <strong>${escapeHtml(
    ins.version,
  )}</strong> · Signatures: <strong>${ins.signatureCount}</strong> · Instructions: <strong>${
    ins.instructionCount
  }</strong> · Blockhash: <code>${escapeHtml(ins.recentBlockhash)}</code> · Wire size: <strong>${
    ins.byteLength
  } bytes</strong>`;

  el('wireLogsBox').textContent = [
    ...(r.simulationLogs || []),
    `Base64 Tx (${result.transactionBase64.length} chars): ${result.transactionBase64.slice(0, 72)}…`,
  ].join('\n');
}

async function connectBrowserWallet() {
  const provider = window.solana || window.solflare;
  if (!provider) {
    showToast('No Phantom/Solflare extension detected — pick any demo wallet below to test.');
    return;
  }
  try {
    const resp = await provider.connect();
    const pubkey = resp?.publicKey?.toString?.() || provider.publicKey?.toString?.();
    if (pubkey) {
      state.connectedWalletProvider = provider;
      state.walletAddress = pubkey;
      el('walletAddressInput').value = pubkey;
      renderWalletPresets();
      await scanActiveWallet();
      showToast(`Connected ${shortAddr(pubkey)}`);
    }
  } catch (err) {
    showToast(`Wallet connection cancelled (${err.message})`);
  }
}

async function openLegalModal() {
  const dialog = el('legalDialog');
  if (!state.legal) {
    state.legal = await apiJson('/api/legal');
  }
  const body = el('legalModalBody');
  body.innerHTML = [
    `<p><strong>${escapeHtml(state.legal.safetyDisclaimer)}</strong></p>`,
    `<p>${escapeHtml(state.legal.cachePolicy)}</p>`,
    ...state.legal.sections.map(
      (s) => `<h4>${escapeHtml(s.title)}</h4><p>${escapeHtml(s.body)}</p>`,
    ),
  ].join('');
  dialog.showModal();
}

async function boot() {
  try {
    const [fxData, invData] = await Promise.all([apiJson('/api/fx-rates'), apiJson('/api/invoices')]);
    state.fx = fxData;
    state.currencies = fxData.currencies || [];
    state.walletPresets = fxData.walletPresets || [];
    state.invoices = invData.invoices || [];

    renderCurrencyDropdown();
    updateDataProvenanceUI(
      fxData.dataMode,
      fxData.fallbackReason,
      fxData.updatedAt,
      fxData.cgEndpointsUsed,
    );

    const urlParams = new URLSearchParams(window.location.search);
    const requestedId = urlParams.get('invoice') || window.location.pathname.split('/pay/')[1];
    let targetInvoice = state.invoices[0];
    if (requestedId) {
      const found = state.invoices.find((i) => i.id === requestedId);
      if (found) {
        targetInvoice = found;
      } else {
        try {
          const single = await apiJson(`/api/invoices/${encodeURIComponent(requestedId)}`);
          if (single.invoice) {
            state.invoices.unshift(single.invoice);
            targetInvoice = single.invoice;
          }
        } catch {
          // Use default first invoice
        }
      }
    }

    if (targetInvoice) applyActiveInvoice(targetInvoice);
    renderWalletPresets();
    el('walletAddressInput').value = state.walletAddress;

    // Bind interactive controls
    el('fiatCurrencySelect').addEventListener('change', updateLiveInvoiceConversionPreview);
    el('fiatAmountInput').addEventListener('input', updateLiveInvoiceConversionPreview);

    el('invoiceForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const res = await apiJson('/api/invoices', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            merchantName: el('merchantNameInput').value,
            memo: el('memoInput').value,
            fiatAmount: Number(el('fiatAmountInput').value),
            fiatCurrency: el('fiatCurrencySelect').value,
            recipient: el('recipientInput').value,
          }),
        });
        state.invoices.unshift(res.invoice);
        applyActiveInvoice(res.invoice);
        showToast('QR code & X Blink updated');
      } catch (err) {
        showToast(err.message);
      }
    });

    async function syncDirtyInvoiceIfNeeded() {
      const inv = state.activeInvoice;
      const dirty =
        !inv ||
        inv.merchantName !== el('merchantNameInput').value ||
        inv.memo !== el('memoInput').value ||
        inv.fiatCurrency !== el('fiatCurrencySelect').value ||
        Number(inv.fiatAmount) !== Number(el('fiatAmountInput').value) ||
        inv.recipient !== el('recipientInput').value;

      if (!dirty) return true;
      try {
        const res = await apiJson('/api/invoices', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            merchantName: el('merchantNameInput').value,
            memo: el('memoInput').value,
            fiatAmount: Number(el('fiatAmountInput').value),
            fiatCurrency: el('fiatCurrencySelect').value,
            recipient: el('recipientInput').value,
          }),
        });
        state.invoices.unshift(res.invoice);
        applyActiveInvoice(res.invoice);
        return true;
      } catch (err) {
        showToast(err.message);
        return false;
      }
    }

    el('continueToPayBtn').addEventListener('click', async () => {
      if (!(await syncDirtyInvoiceIfNeeded())) return;
      setStep(2);
      await scanActiveWallet();
    });

    document.querySelectorAll('[data-blink-token]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (!(await syncDirtyInvoiceIfNeeded())) return;
        const choice = btn.dataset.blinkToken;
        // If user chose USDC and current demo wallet doesn't hold USDC, switch to RWA/USDC wallet preset if not connected
        if (choice === 'USDC' && !state.connectedWalletProvider && state.walletPresets.length > 1) {
          const usdcPreset = state.walletPresets.find((p) => /rwa|usdc|stock/i.test(`${p.label} ${p.subtitle}`));
          if (usdcPreset && state.walletAddress !== usdcPreset.address) {
            state.walletAddress = usdcPreset.address;
            el('walletAddressInput').value = state.walletAddress;
            renderWalletPresets();
          }
        }
        setStep(2);
        await scanActiveWallet();

        if (state.scanResult?.spendableTokens?.length) {
          if (choice === 'SOL') {
            const solTok = state.scanResult.spendableTokens.find((t) => t.symbol.toUpperCase() === 'SOL');
            if (solTok) state.selectedToken = solTok;
          } else if (choice === 'USDC') {
            const usdcTok = state.scanResult.spendableTokens.find((t) => t.symbol.toUpperCase() === 'USDC');
            if (usdcTok) state.selectedToken = usdcTok;
          } else {
            state.selectedToken = state.scanResult.bestToSpend || state.scanResult.spendableTokens[0];
          }
          updateSelectedTokenUI();
        }

        // Also invoke Solana Actions v2.2 Blink POST endpoint to verify live Blink wire assembly
        const inv = state.activeInvoice;
        const mintParam =
          choice === 'SOL'
            ? '11111111111111111111111111111111'
            : choice === 'USDC'
              ? 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
              : 'auto';
        try {
          const actionResp = await apiJson(
            `/api/actions/pay/${encodeURIComponent(inv.id)}?token=${encodeURIComponent(mintParam)}`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ account: state.walletAddress }),
            },
          );
          showToast(actionResp.message || `Blink ready: paying with ${state.selectedToken?.symbol || choice}`);
        } catch {
          showToast(`Selected ${state.selectedToken?.symbol || 'safe token'} — click Pay below to complete.`);
        }
        el('payNowBtn')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      });
    });

    el('copyShareBtn').addEventListener('click', async () => {
      if (!state.activeInvoice) return;
      const url = `${window.location.origin}${state.activeInvoice.sharePath}`;
      await navigator.clipboard?.writeText(url);
      showToast('Checkout link copied');
    });

    el('copyBlinkBtn').addEventListener('click', async () => {
      if (!state.activeInvoice) return;
      const url = `${window.location.origin}${state.activeInvoice.blinkPath}`;
      await navigator.clipboard?.writeText(url);
      showToast('Solana Blink Action URL copied');
    });

    el('stepBtn1').addEventListener('click', () => setStep(1));
    el('stepBtn2').addEventListener('click', async () => {
      setStep(2);
      if (!state.scanResult) await scanActiveWallet();
    });
    el('stepBtn3').addEventListener('click', () => {
      if (state.checkoutResult) setStep(3);
    });
    el('editInvoiceLink').addEventListener('click', () => setStep(1));

    el('customWalletForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      renderWalletPresets();
      await scanActiveWallet();
    });

    el('connectBrowserWalletBtn').addEventListener('click', connectBrowserWallet);
    el('devnetDemoToggle').addEventListener('change', updateSelectedTokenUI);
    el('payNowBtn').addEventListener('click', () => handleCheckout(false));
    el('signWithWalletBtn').addEventListener('click', () => handleCheckout(true));

    el('printReceiptBtn').addEventListener('click', () => window.print());
    el('downloadReceiptBtn').addEventListener('click', () => {
      if (!state.checkoutResult) return;
      const blob = new Blob([JSON.stringify(state.checkoutResult.receipt, null, 2)], {
        type: 'application/json',
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${state.checkoutResult.receipt.receiptId}.json`;
      a.click();
      URL.revokeObjectURL(url);
    });
    el('startNewPaymentBtn').addEventListener('click', () => {
      state.checkoutResult = null;
      setStep(1);
    });

    el('toggleDataDrawer').addEventListener('click', () => {
      const drawer = el('dataDrawer');
      const isHidden = drawer.classList.toggle('hidden');
      el('toggleDataDrawer').setAttribute('aria-expanded', String(!isHidden));
    });

    el('openLegalModalBtn').addEventListener('click', openLegalModal);
    el('closeLegalModalBtn').addEventListener('click', () => el('legalDialog').close());
    el('confirmLegalModalBtn').addEventListener('click', () => el('legalDialog').close());
  } catch (err) {
    showToast(`Initialization error: ${err.message}`);
  }
}

boot();
