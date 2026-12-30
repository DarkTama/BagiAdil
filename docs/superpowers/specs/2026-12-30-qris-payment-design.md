# QRIS & Static Payment QR Feature Design

**Date:** 2026-12-30
**Status:** Draft for review

## 1. Goal & Scope

Allow BagiAdil hosts to register a payment QR code (either a **QRIS Merchant** EMVCo static QR or a **personal static receive QR** from banks/e-wallets like DANA, GoPay, OVO, ShopeePay, myBCA, SeaBank, Jago) alongside optional bank account details. The QR payload string travels inside share links (`#share=` and `/s/<id>` shortlinks) so payers can scan or download a ready-to-upload QR image directly from the results page.

### Non-Goals
- Automatic payment verification / webhooks / payment gateway integration (Midtrans, Xendit, etc.). Payment status remains manual via the existing "Mark as Paid" tracker.
- Live camera scanning for host registration (out of scope for v1; host uploads an image or pastes the payload string).
- Uploading or storing raw QR image files on Cloudflare KV or server storage.

## 2. User Flow

### 2.1 Host Registration (`src/ui/export.js`)
Inside the existing **Payment Destination** card (alongside Bank, Account Number, and Account Holder Name — all optional and usable together):
1. Host clicks **Upload QR Image** (accepts PNG/JPG/WebP) or expands an optional **"Paste QR payload text"** input.
2. A **How to get your QR?** button opens a lightweight in-app help modal with short offline steps for common Indonesian services (DANA, GoPay, OVO, ShopeePay, myBCA/BCA Mobile, SeaBank, Bank Jago, and QRIS Merchant).
3. Uploaded images are decoded locally in the browser using `jsqr` (lazy-loaded on first use). No image leaves the device.
4. The decoded/pasted string is validated and classified by `src/engine/qris.js`:
   - **`merchant_static`** (valid EMVCo QRIS with `00=01`, `01=11`, `58=ID`, valid CRC-16/CCITT-FALSE): shows a success badge with auto-detected provider/acquirer (if recognized), merchant name, and city (e.g., `QRIS BCA · WARUNG MAKAN BUDI (JAKARTA) — Nominal otomatis aktif`) + **Remove** button.
   - **`merchant_dynamic`** (valid EMVCo QRIS with `01=12`): shows a warning that dynamic QR codes are often single-use or time-limited and recommends uploading a static QR instead; still allows saving if the host explicitly keeps it, rendered in static mode.
   - **`generic`** (non-EMVCo static receive QR, e.g., personal e-wallet/bank QR, valid string <= 1024 chars): auto-detects provider from known URL domains (e.g., `link.dana.id` -> DANA, `gopay.co.id` -> GoPay, `shopee.co.id` -> ShopeePay) or falls back to the Bank field, and shows a status badge (`QR Pembayaran Statis` + detected provider/bank label) with a short note reminding the host to use a static receive QR without a timer/amount + **Remove** button.
   - **Invalid / unreadable image / >1024 chars**: shows a clear error message and leaves any previously saved QR intact.
5. Valid QR payload is persisted in `session.payment.qris` and `localStorage` (`bagiadil_payment`) so future splits reuse it automatically.

### 2.2 Sharing & Export (`src/ui/export.js`, `src/ui/snapshot.js`)
- **Share Link & Shortlink**: `payment.qris` (~200-400 chars) is included in the snapshot payload. No QR image is generated or transmitted during share link creation.
- **WhatsApp Summary Text**: When `payment.qris` is present, append one concise line in the payment section (e.g., `QRIS: <Merchant Name> (buka link untuk scan)` or `QR Pembayaran: tersedia di link detail`).

### 2.3 Payer Experience (`src/ui/results.js`, `src/ui/qris-modal.js`)
Available in both the **host results view** (for in-person scanning) and the **read-only shared link view**:
1. **Payment Info Box (top of results)**:
   - Displays bank details (if present) and/or QR info (merchant name if `merchant_static`, else generic QR label) + a **"Tampilkan QR Statis"** button.
2. **Participant Cards**:
   - Each participant card with `finalPayment > 0` shows a **"Bayar via QRIS"** (for `merchant_static`) or **"Bayar via QR"** (for `generic`/`merchant_dynamic`) button when `payment.qris` is present.
3. **QR Modal (`src/ui/qris-modal.js`)**:
   - Lazy-loads `qrcode` on first open and renders the QR immediately on `<canvas>`.
   - **For `merchant_static` opened from a participant card**:
     - Generates dynamic QRIS payload via `toDynamicQris(payment.qris, participant.finalPayment)`.
     - Displays merchant name, participant name, formatted amount (`Rp 37.500`), QR canvas, **"Simpan QR (PNG)"** button, and a toggle **"Ganti ke QRIS Statis"** (fallback if a banking app rejects dynamic conversion).
   - **For `generic` / `merchant_dynamic` or static fallback**:
     - Renders the original `payment.qris` payload unchanged.
     - Displays merchant/bank label, participant name & amount (if opened from a participant card) with a **"Salin Nominal"** copy button, a note `"Masukkan nominal secara manual saat scan"`, QR canvas, and **"Simpan QR (PNG)"** button.
   - **"Simpan QR (PNG)"**: Composites a clean PNG card on an offscreen canvas (white background, merchant/label header, participant name & amount, high-contrast QR with generous quiet zone) and triggers a download so mobile users viewing the share link on the same phone can upload it from their gallery into their m-banking/e-wallet app.

## 3. Architecture & Module Boundaries

### 3.1 `src/engine/qris.js` (Pure JS, Zero DOM Dependencies)
Runs identically in browser, Vitest, and Cloudflare Workers (`workerd`).
- `MAX_QR_LENGTH = 1024`
- `computeCrc16Ccitt(str)`: CRC-16/CCITT-FALSE (polynomial `0x1021`, initial `0xFFFF`, uppercase 4-hex string).
- `validateQrPayload(str)`: returns `true` iff `typeof str === 'string'`, trimmed length is `1..1024`, and contains no ASCII control characters (`\x00-\x1F`, `\x7F`).
- `parseEmvTlv(payload)`: parses top-level EMVCo TLV tags (`TT LL VALUE`) sequentially; returns `null` if malformed or trailing bytes remain.
- `parseQris(payload)`:
  - Validates with `validateQrPayload`.
  - Attempts EMVCo TLV parse + checks tag `00 === '01'`, tag `58 === 'ID'`, tag `63` matches `computeCrc16Ccitt(payloadWithoutCrcValue)`, and at least one merchant account tag (`26`–`51`) exists.
  - If valid EMVCo QRIS:
    - Extracts `merchantName` (tag `59`, trimmed) and `merchantCity` (tag `60`, trimmed).
    - Extracts `provider` (bank/e-wallet name, e.g., `'BCA'`, `'Mandiri'`, `'BRI'`, `'BNI'`, `'BSI'`, `'GoPay'`, `'DANA'`, `'OVO'`, `'ShopeePay'`, `'SeaBank'`, `'Bank Jago'`, `'LinkAja'`, `'CIMB Niaga'`, `'Permata'`, `'Danamon'`, `'BTN'`, `'Blu'`) by parsing nested sub-tag `00` (GUI reverse-domain) inside tags `26`–`50` (skipping generic `ID.CO.QRIS.WWW` in tag `51`).
    - Reads tag `01`: `'11'` -> `kind: 'merchant_static'`, `'12'` -> `kind: 'merchant_dynamic'`.
  - Otherwise attempts URL domain detection for `provider` (e.g., `dana.id` -> `'DANA'`, `gopay.co.id` -> `'GoPay'`, `ovo.id` -> `'OVO'`, `shopee.co.id` -> `'ShopeePay'`) and returns `{ valid: true, kind: 'generic', merchantName: '', merchantCity: '', provider }`.
- `toDynamicQris(staticPayload, amount)`:
  - Requires `parseQris(staticPayload).kind === 'merchant_static'` and positive integer `amount` (`Number.isInteger(amount) && amount > 0`).
  - Rebuilds TLV entries: sets tag `01` to `'12'`, replaces or inserts tag `54` with `String(amount)` (ordered before tag `58` or `63`), removes existing tag `63`, appends `'6304'` + recalculated `computeCrc16Ccitt(...)`.
  - Throws/returns `null` on invalid input so callers safely fall back to static display.

### 3.2 `src/ui/qris-decode.js` (Browser-only, Lazy `jsqr`)
- `decodeQrFromFile(file)`:
  - Loads `file` via `createImageBitmap` / `Image` + `URL.createObjectURL` (always revoking the object URL).
  - Draws onto an offscreen canvas capped at `1200px` max dimension (preventing OOM on high-res phone photos).
  - Dynamically imports `jsqr` (`const { default: jsQR } = await import('jsqr')`) and decodes `ImageData`.
  - If initial decode fails, retries once at original resolution (up to `2400px`) or inverted attempt (`inversionAttempts: 'attemptBoth'`).
  - Returns decoded string or `null`.

### 3.3 `src/ui/qris-modal.js` (Browser-only, Lazy `qrcode`)
- `openQrisModal({ qris, bank, accountName, participantName, amount, forceStatic })`:
  - Accessible modal matching `src/ui/guide.js` conventions (`.modal-overlay`, `role="dialog"`, `aria-modal="true"`, Escape to close, focus restore).
  - Dynamically imports `qrcode` (`await import('qrcode')`).
  - Renders QR canvas, handles static/dynamic toggle, handles "Salin Nominal" clipboard copy, and implements "Simpan QR (PNG)" download.
- `openQrisGuideModal()`:
  - Displays short built-in steps for obtaining static receive QRs across DANA, GoPay, OVO, ShopeePay, myBCA/BCA Mobile, SeaBank, Bank Jago, and QRIS Merchant.

## 4. Data Model & Backward Compatibility

### 4.1 Payment Object
`{ bank: string, accountNumber: string, accountName: string, qris: string }`
- `src/ui/session.js`: add `qris: ''` to `EMPTY_PAYMENT`; `getPayment()` returns non-null if any of the 4 fields is non-empty.
- `src/ui/storage.js`: `savePaymentInfo` / `loadPaymentInfo` persist and restore `qris` in `bagiadil_payment`.

### 4.2 Snapshot & Share Link (`src/ui/snapshot.js`, `worker/index.js`)
- `buildSnapshot`: include `qris` in `snap.payment` when non-empty.
- `encodeSnapshot`: compact `pay` array stays `[bank, accountNumber, accountName]` when `qris` is empty, and becomes `[bank, accountNumber, accountName, qris]` when `qris` is non-empty.
- `rebuildFromCompact`: accepts `pay` arrays of length 3 or 4 (`const [bank, accountNumber, accountName, qris = ''] = pay`).
- `validateSnapshot`: when `payment.qris` is present and non-empty, validate with `validateQrPayload(payment.qris)`.
- **Backward Compatibility**: All existing v1/v2/v3 `#share=` links and `/s/<id>` shortlinks without `qris` decode identically. Worker (`worker/index.js`) automatically validates and stores `qris` via `decodeSnapshot`/`encodeSnapshot` with no Worker-specific changes required.

## 5. Security & Error Handling

- **No clickable payload rendering**: `payment.qris` is never placed in `href`, `src` (except generated data URLs from `qrcode`), or `innerHTML`. Merchant names and labels are rendered strictly with `textContent`.
- **Payload size cap**: `MAX_QR_LENGTH = 1024` prevents bloated share URLs and protects the 32 KB Worker KV body cap.
- **Graceful fallback**: If `toDynamicQris` fails for any reason, the modal falls back to the static payload and notifies the user to enter the amount manually.
- **Zero initial bundle impact**: Both `jsqr` and `qrcode` are dynamically imported only when triggered by user interaction.

## 6. Dependencies

- `jsqr` (runtime dependency, lazy-loaded in `src/ui/qris-decode.js`)
- `qrcode` (runtime dependency, lazy-loaded in `src/ui/qris-modal.js`)

## 7. Testing Strategy

1. **`tests/engine/qris.test.js`**:
   - CRC-16/CCITT-FALSE known test vectors.
   - EMVCo TLV parser valid/malformed/truncated inputs.
   - `parseQris` classification: `merchant_static`, `merchant_dynamic`, `generic`, invalid/over-length/control-char strings.
   - `toDynamicQris`: verifies `01=12`, tag `54` insertion/replacement, valid recalculated tag `63` CRC, round-trip re-parse as `merchant_dynamic`, and rejection of invalid amounts (`0`, `-100`, `12.5`).
2. **`tests/ui/snapshot.test.js` & `tests/worker/shortlink.test.js`**:
   - Round-trip encode/decode with `payment.qris` (both with and without bank fields).
   - Backward compatibility with 3-element `payment` arrays.
   - Rejection of invalid/oversized `payment.qris` payloads.
3. **`tests/ui/storage.test.js` & `tests/ui/session.test.js`**:
   - Persist/load/clear `qris` in `bagiadil_payment`.
4. **`tests/ui/results-badge.test.js` / `tests/ui/export.test.js`**:
   - QR buttons rendered on payment box and participant cards (`finalPayment > 0` only).
   - WhatsApp text includes QR info line when `payment.qris` is present.
   - Paste QR payload updates session & status preview; invalid payload does not overwrite existing QR.
5. **Verification**: `npm test`, `npm run lint`, `npm run validate:html`, `npm run build`.
