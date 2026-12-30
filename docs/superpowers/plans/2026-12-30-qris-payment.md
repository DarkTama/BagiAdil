# QRIS & Static Payment QR Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Enable BagiAdil hosts to register a QRIS Merchant or static receive QR code (via image upload or payload paste), carry it cleanly in share links/shortlinks, and let payers scan or download a ready-to-upload QR PNG (with automatic per-person dynamic amount for static EMVCo QRIS Merchant codes).

**Architecture:** A pure-JS EMVCo QRIS engine (`src/engine/qris.js`) handles validation, provider/merchant detection, and static-to-dynamic amount injection across browser, Vitest, and Cloudflare Worker. Browser-only helpers (`src/ui/qris-decode.js` and `src/ui/qris-modal.js`) lazy-load `jsqr` and `qrcode` on demand so initial bundle size is unchanged.

**Tech Stack:** Vanilla ES Modules, Vite, Vitest (jsdom), Cloudflare Worker, `jsqr` (lazy-loaded), `qrcode` (lazy-loaded).

**Spec:** `docs/superpowers/specs/2026-12-30-qris-payment-design.md`

## Global Constraints

- `src/engine/qris.js` and `src/ui/snapshot.js` MUST remain pure JS with zero DOM/browser dependencies (Cloudflare Worker `workerd` imports `snapshot.js`).
- `MAX_QR_LENGTH = 1024`; reject payloads longer than 1024 characters or containing ASCII control characters (`\x00-\x1F`, `\x7F`).
- Never render `payment.qris` as a clickable link (`<a href>`) or `innerHTML`; render QR solely on `<canvas>` and merchant/provider text via `textContent`.
- Both `jsqr` and `qrcode` MUST be dynamically imported (`await import(...)`) on demand.
- Snapshot encoding MUST remain 100% backward compatible with existing 3-element `payment` arrays (`[bank, accountNumber, accountName]`).
- Every new UI string MUST be added to both `src/i18n/id.js` and `src/i18n/en.js` (keeping key parity verified by `tests/i18n.test.js`).

---

### Task 1: Pure-JS QRIS Engine & Provider Auto-Detection

**Files:**
- Create: `src/engine/qris.js`
- Test: `tests/engine/qris.test.js`

**Interfaces:**
- Consumes: none (pure JS standard library only).
- Produces:
  - `MAX_QR_LENGTH`: `1024`
  - `computeCrc16Ccitt(str: string): string` (4-char uppercase hex)
  - `validateQrPayload(str: unknown): boolean`
  - `parseEmvTlv(payload: string): Array<{ tag: string, value: string }> | null`
  - `parseQris(payload: string): { valid: boolean, kind: 'merchant_static' | 'merchant_dynamic' | 'generic' | 'invalid', merchantName: string, merchantCity: string, provider: string }`
  - `toDynamicQris(staticPayload: string, amount: number): string | null`

- [ ] **Step 1: Write failing unit tests in `tests/engine/qris.test.js`**
  - Test `computeCrc16Ccitt('123456789') === '29B1'` (standard CRC-16/CCITT-FALSE vector).
  - Test `validateQrPayload`: accepts valid strings, rejects empty/whitespace, non-string, >1024 chars, control chars (`\n`, `\x00`).
  - Test `parseQris` on a constructed valid static EMVCo QRIS with tag `26` (`00` = `ID.CO.BCA.WWW`), tag `51` (`00` = `ID.CO.QRIS.WWW`), tag `58` = `ID`, tag `59` = `WARUNG MAKAN BUDI`, tag `60` = `JAKARTA`, tag `01` = `11`, valid tag `63` CRC -> returns `{ valid: true, kind: 'merchant_static', merchantName: 'WARUNG MAKAN BUDI', merchantCity: 'JAKARTA', provider: 'BCA' }`.
  - Test `parseQris` on dynamic EMVCo QRIS (`01` = `12`) -> `kind: 'merchant_dynamic'`.
  - Test `parseQris` on corrupted CRC EMVCo string -> falls back cleanly or marks invalid? Wait: a string starting with `000201` with broken CRC is NOT a valid QRIS; test that `parseQris` treats valid non-EMVCo URLs like `https://link.dana.id/qr/abc123` as `{ valid: true, kind: 'generic', merchantName: '', merchantCity: '', provider: 'DANA' }`, and `https://gopay.co.id/qr/xyz` as `provider: 'GoPay'`.
  - Test `toDynamicQris(staticPayload, 37500)`:
    - Result sets tag `01` to `'12'`, includes tag `54` with `'37500'`, has valid tag `63` CRC, and `parseQris(dynamic).kind === 'merchant_dynamic'`.
    - Rejects `amount <= 0`, non-integer `12.5`, or non-`merchant_static` payload (returns `null`).

- [ ] **Step 2: Run `npx vitest run tests/engine/qris.test.js` to confirm failure**

- [ ] **Step 3: Implement `src/engine/qris.js`**
  - Implement `computeCrc16Ccitt` (poly `0x1021`, init `0xFFFF`).
  - Implement `parseEmvTlv` and `detectEmvProvider(entries)` mapping common Indonesian reverse-DNS GUIs (`ID.CO.BCA.WWW` -> `BCA`, `ID.CO.BANKMANDIRI.WWW` -> `Mandiri`, `ID.CO.BRI.WWW` -> `BRI`, `ID.CO.BNI.WWW` -> `BNI`, `ID.CO.BSI.WWW` / `ID.CO.BANKBSI.WWW` -> `BSI`, `COM.GO-JEK.WWW` / `ID.CO.GOPAY.WWW` -> `GoPay`, `ID.DANA.WWW` -> `DANA`, `ID.CO.OVO.WWW` / `COM.OVO.WWW` -> `OVO`, `ID.CO.SHOPEE.WWW` / `COM.SHOPEE.WWW` / `ID.CO.AIRPAY.WWW` -> `ShopeePay`, `ID.CO.SEABANK.WWW` -> `SeaBank`, `ID.CO.JAGO.WWW` / `ID.CO.BANKJAGO.WWW` -> `Bank Jago`, `ID.LINKAJA.WWW` / `ID.CO.TELKOMSEL.WWW` -> `LinkAja`, `ID.CO.CIMBNIAGA.WWW` -> `CIMB Niaga`, `ID.CO.PERMATABANK.WWW` -> `Permata`, `ID.CO.DANAMON.WWW` -> `Danamon`, `ID.CO.BTN.WWW` -> `BTN`, `ID.CO.BCADIGITAL.WWW` -> `Blu`).
  - Implement `detectUrlProvider(str)` for generic URL QRs (`dana.id`, `gopay.co.id`, `gojek.com`, `ovo.id`, `shopee.co.id`, `seabank.co.id`, `jago.com`, `bca.co.id`).
  - Implement `parseQris` and `toDynamicQris`.

- [ ] **Step 4: Run `npx vitest run tests/engine/qris.test.js` and `npm run lint` to confirm pass**

---

### Task 2: Data Layer Integration (`storage.js`, `session.js`, `snapshot.js`) & Worker Compatibility

**Files:**
- Modify: `src/ui/storage.js`
- Modify: `src/ui/session.js`
- Modify: `src/ui/snapshot.js`
- Test: `tests/ui/storage.test.js`, `tests/ui/session.test.js`, `tests/ui/snapshot.test.js`, `tests/worker/shortlink.test.js`

**Interfaces:**
- Consumes: `validateQrPayload` from `../engine/qris.js`.
- Produces:
  - `payment` shape across `storage.js`, `session.js`, `snapshot.js`: `{ bank: string, accountNumber: string, accountName: string, qris: string }`.
  - Compact snapshot `pay` tuple: `[bank, accountNumber, accountName]` when `qris` is empty, or `[bank, accountNumber, accountName, qris]` when `qris` is non-empty.

- [ ] **Step 1: Add failing tests**
  - `tests/ui/storage.test.js`: saving/loading `payment` with `qris` only, and with `bank` + `qris`; clearing removes it.
  - `tests/ui/session.test.js`: `getPayment()` returns non-null when only `qris` is populated.
  - `tests/ui/snapshot.test.js`:
    - `encodeSnapshot` / `decodeSnapshot` round-trip with `payment.qris` (both with and without bank fields).
    - Legacy 3-element `pay` array still decodes cleanly (`qris: ''` or omitted).
    - `validateSnapshot` rejects `payment.qris` > 1024 chars or containing control chars.
  - `tests/worker/shortlink.test.js`: POST `/api/s` and GET `/s/:id` preserve `payment.qris`.

- [ ] **Step 2: Run targeted tests to verify failures**

- [ ] **Step 3: Implement changes in `storage.js`, `session.js`, and `snapshot.js`**
  - `storage.js`: read/write `qris` in `savePaymentInfo` and `loadPaymentInfo` (default `''`).
  - `session.js`: add `qris: ''` to `EMPTY_PAYMENT` and trim/check `qris` in `getPayment()`.
  - `snapshot.js`: import `validateQrPayload` from `../engine/qris.js`; include `qris` in `buildSnapshot`, append 4th element in `encodeSnapshot` only when `qris` is non-empty, accept 3 or 4 elements in `rebuildFromCompact`, validate `payment.qris` in `validateSnapshot`.

- [ ] **Step 4: Run `npx vitest run tests/ui/storage.test.js tests/ui/session.test.js tests/ui/snapshot.test.js tests/worker/shortlink.test.js` and `npm run lint`**

---

### Task 3: Dependencies, Browser QR Helpers (`qris-decode.js`, `qris-modal.js`) & i18n

**Files:**
- Modify: `package.json`, `package-lock.json` (install `jsqr`, `qrcode`)
- Create: `src/ui/qris-decode.js`
- Create: `src/ui/qris-modal.js`
- Modify: `src/i18n/id.js`, `src/i18n/en.js`
- Test: `tests/i18n.test.js`

**Interfaces:**
- Consumes: `parseQris`, `toDynamicQris` from `../engine/qris.js`, `formatCurrency` from `../engine/formatter.js`, `t` from `../i18n/index.js`.
- Produces:
  - `decodeQrFromFile(file: File): Promise<string | null>` in `src/ui/qris-decode.js`
  - `openQrisModal(opts: { qris: string, bank?: string, accountName?: string, participantName?: string, amount?: number, forceStatic?: boolean }): Promise<void>` in `src/ui/qris-modal.js`
  - `openQrisGuideModal(): void` in `src/ui/qris-modal.js`

- [ ] **Step 1: Install `jsqr` and `qrcode`**
  - Run `npm install jsqr qrcode`.

- [ ] **Step 2: Add translation keys to `src/i18n/id.js` and `src/i18n/en.js`**
  - Add keys for: `payment.qrisLabel`, `payment.qrisUpload`, `payment.qrisPasteToggle`, `payment.qrisPastePlaceholder`, `payment.qrisApply`, `payment.qrisRemove`, `payment.qrisGuideLink`, `payment.qrisDetectedMerchant`, `payment.qrisDetectedGeneric`, `payment.qrisDynamicWarning`, `payment.qrisGenericNote`, `payment.qrisDecodeError`, `payment.qrisInvalidError`, `payment.qrisShowStatic`, `payment.qrisPayBtn`, `payment.qrisPayGenericBtn`, `qris.modalTitle`, `qris.staticAmountNote`, `qris.dynamicAmountNote`, `qris.switchToStatic`, `qris.switchToDynamic`, `qris.copyAmount`, `qris.amountCopied`, `qris.downloadPng`, `qris.close`, `qris.guideTitle`, `qris.guideIntro`, `qris.guideSteps` (or individual service keys for DANA, GoPay, OVO, ShopeePay, BCA, SeaBank, Jago, Merchant), `export.wa.qris`.
  - Run `npx vitest run tests/i18n.test.js` to confirm ID/EN key parity.

- [ ] **Step 3: Implement `src/ui/qris-decode.js`**
  - Load `File` into an `Image` via `URL.createObjectURL`, always revoking in `finally`.
  - Draw to offscreen `<canvas>` capped at `1200px` max side; lazy-load `jsqr` via `const { default: jsQR } = await import('jsqr')`; attempt decode with `{ inversionAttempts: 'attemptBoth' }`. Retry once at up to `2400px` if needed.

- [ ] **Step 4: Implement `src/ui/qris-modal.js`**
  - Modal overlay matching `src/ui/guide.js` accessibility (`.modal-overlay`, `.modal`, `role="dialog"`, `aria-modal="true"`, Escape closes, restores focus).
  - Lazy-load `qrcode` via `const QRCode = await import('qrcode')`.
  - Render QR on `<canvas>` with `width: 240`, `margin: 2`, `errorCorrectionLevel: 'M'`.
  - When `kind === 'merchant_static'` and `amount > 0` and `!forceStatic`: generate dynamic payload via `toDynamicQris`, show dynamic badge + toggle button to switch to static (and back).
  - When static / generic: show static note + **"Salin Nominal"** button (if `amount > 0`).
  - **"Simpan QR (PNG)"**: composite a crisp white card canvas (merchant/provider title, participant name + formatted amount, QR canvas with quiet zone) and trigger `<a download>` PNG download.
  - `openQrisGuideModal()`: lightweight offline modal with short 1-line steps per service (DANA, GoPay, OVO, ShopeePay, myBCA / BCA Mobile, SeaBank, Bank Jago, QRIS Merchant).

- [ ] **Step 5: Run `npx vitest run tests/i18n.test.js` and `npm run lint`**

---

### Task 4: Host Form (`export.js`), Results UI (`results.js`), Styles (`main.css`) & Full Verification

**Files:**
- Modify: `src/ui/export.js`
- Modify: `src/ui/results.js`
- Modify: `src/styles/main.css`
- Test: `tests/ui/export.test.js`, `tests/ui/results-badge.test.js`, `tests/bundle.test.js`

**Interfaces:**
- Consumes: `parseQris`, `validateQrPayload` from `../engine/qris.js`; `decodeQrFromFile` from `./qris-decode.js`; `openQrisModal`, `openQrisGuideModal` from `./qris-modal.js`.
- Produces: complete end-to-end QRIS registration, sharing, and payer display.

- [ ] **Step 1: Add failing UI tests in `tests/ui/export.test.js` and `tests/ui/results-badge.test.js`**
  - `export.test.js`:
    - Pasting a valid EMVCo QRIS updates `session.payment.qris` and shows detected provider + merchant name; clicking Remove clears it.
    - Pasting an invalid/oversized payload shows error without clearing existing `qris`.
    - `generateWhatsAppText` includes a QR info line when `payment.qris` is present (and works when `bank`/`accountNumber` are empty).
  - `results-badge.test.js`:
    - `renderResults` renders payment info box when only `payment.qris` is set, with a "Tampilkan QR Statis" button.
    - Each participant card with `finalPayment > 0` gets a "Bayar via QRIS" / "Bayar via QR" button when `payment.qris` is present.

- [ ] **Step 2: Implement `src/ui/export.js` changes**
  - Add QRIS section inside `payCard`: file input (`accept="image/*"`), upload button, "Cara ambil QR?" button (`openQrisGuideModal`), collapsible paste input + Apply button, status/preview box (showing detected provider + merchant name, dynamic warning if `merchant_dynamic`, generic note if `generic`, and Remove button).
  - Preserve `qris` in `saveCurrentPayment()` and sync in `syncPaymentInputs(state)` (so history load & resetSession stay in sync).
  - Update `updateTranslations()` for new QRIS labels/buttons.
  - Update `generateWhatsAppText` to include QRIS/QR summary line when `payment?.qris` is present (even if bank fields are empty).

- [ ] **Step 3: Implement `src/ui/results.js` changes**
  - Show `.payment-info-box` when `payment && (payment.bank || payment.accountNumber || payment.qris)`.
  - If `payment.qris` is present, show merchant/provider summary + static QR button (`openQrisModal({ ...payment, forceStatic: true })`).
  - On each participant card with `p.finalPayment > 0` and `payment?.qris`, append a button calling `openQrisModal({ qris: payment.qris, bank: payment.bank, accountName: payment.accountName, participantName: p.name, amount: p.finalPayment })`.

- [ ] **Step 4: Add CSS in `src/styles/main.css`**
  - Style `.qris-section`, `.qris-preview`, `.qris-preview--warning`, `.qris-modal`, `.qris-canvas-wrap`, `.qris-guide-list`, and `.btn-pay-qris` cleanly in both light and dark modes (using existing CSS custom properties).

- [ ] **Step 5: Run full verification suite**
  - Run `npm test`, `npm run lint`, `npm run validate:html`, and `npm run build`.
  - Confirm all tests pass, zero lint/HTML errors, and Vite code-splits `jsqr` and `qrcode` into lazy chunks.
