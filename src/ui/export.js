/**
 * Export: print / save as PDF, WhatsApp text, and the share link
 * (server shortlink by default, long #share= link when unticked or on failure).
 */

import { formatCurrency } from '../engine/formatter.js';
import { parseQris, validateQrPayload } from '../engine/qris.js';
import { t } from '../i18n/index.js';
import { buildShareUrl, encodeSnapshot, computeSplit } from './snapshot.js';
import { effectiveDiscount } from './results.js';
import { getSession, getPayment, subscribe, update } from './session.js';
import { savePaymentInfo, getHistoryEntry, setHistoryShortLink } from './storage.js';
import { decodeQrFromFile } from './qris-decode.js';
import { openQrisGuideModal } from './qris-modal.js';
import { showToast } from './toast.js';

let containerEl = null;
let currentQris = '';
let refreshQrisPreview = null;
// In-flight shortlink requests, keyed by encoded payload, so a double click
// makes one KV write. Finished links live on the history entry.
const pendingShortLinks = new Map();
const SHORTLINK_MIN_LEFT_MS = 24 * 60 * 60 * 1000;

/**
 * Initialize the export component. Results, items and the calculated snapshot
 * are read from the session.
 * @param {HTMLElement} el - Container element
 */
export function initExport(el) {
  containerEl = el;
  render();
  subscribe(onSession);
  onSession(getSession());
}

const PAYMENT_FIELDS = [
  ['bank', '#pay-bank'],
  ['accountNumber', '#pay-account-number'],
  ['accountName', '#pay-account-name'],
];

function onSession(state) {
  syncPaymentInputs(state);
  // Share, WhatsApp and PDF only make sense for results that match the editor.
  const disabled = !state.calc || state.stale;
  containerEl.querySelector('.export-share-btn').disabled = disabled;
  containerEl.querySelector('.export-wa-btn').disabled = disabled;
  containerEl.querySelector('.export-pdf-btn').disabled = disabled;
  containerEl.querySelector('#share-short').disabled = disabled;
}

/**
 * Mirror session.payment into the inputs when it changed from outside
 * (e.g. a history load). Typing never differs, so focus and caret are safe.
 */
function syncPaymentInputs(state) {
  PAYMENT_FIELDS.forEach(([field, sel]) => {
    const input = containerEl.querySelector(sel);
    if (input && input.value !== state.payment[field]) input.value = state.payment[field];
  });
  const nextQris = state.payment.qris || '';
  if (nextQris !== currentQris) {
    currentQris = nextQris;
    refreshQrisPreview?.();
  }
}

function render() {
  containerEl.innerHTML = '';

  // Payment destination form
  const payCard = document.createElement('div');
  payCard.className = 'payment-card';

  const payHeader = document.createElement('div');
  payHeader.className = 'payment-card-header';
  const payTitle = document.createElement('strong');
  payTitle.setAttribute('data-i18n', 'payment.title');
  payTitle.textContent = t('payment.title');
  payHeader.appendChild(payTitle);
  payCard.appendChild(payHeader);

  const payBody = document.createElement('div');
  payBody.className = 'payment-card-body';

  const storedPayment = getSession().payment;

  // Bank field
  const bankGroup = document.createElement('div');
  bankGroup.className = 'input-group';
  const bankLabel = document.createElement('label');
  bankLabel.setAttribute('for', 'pay-bank');
  bankLabel.setAttribute('data-i18n', 'payment.bank');
  bankLabel.textContent = t('payment.bank');
  const bankInput = document.createElement('input');
  bankInput.type = 'text';
  bankInput.id = 'pay-bank';
  bankInput.setAttribute('list', 'banks-list');
  bankInput.placeholder = t('payment.bankPlaceholder');
  bankInput.value = storedPayment.bank || '';
  bankGroup.appendChild(bankLabel);
  bankGroup.appendChild(bankInput);

  // Bank datalist
  const datalist = document.createElement('datalist');
  datalist.id = 'banks-list';
  ['BCA', 'Mandiri', 'BRI', 'BNI', 'BSI', 'GoPay', 'OVO', 'DANA', 'ShopeePay'].forEach((b) => {
    const opt = document.createElement('option');
    opt.value = b;
    datalist.appendChild(opt);
  });
  bankGroup.appendChild(datalist);

  // Account number field
  const numGroup = document.createElement('div');
  numGroup.className = 'input-group';
  const numLabel = document.createElement('label');
  numLabel.setAttribute('for', 'pay-account-number');
  numLabel.setAttribute('data-i18n', 'payment.accountNumber');
  numLabel.textContent = t('payment.accountNumber');
  const numInput = document.createElement('input');
  numInput.type = 'text';
  numInput.id = 'pay-account-number';
  numInput.placeholder = '1234567890';
  numInput.value = storedPayment.accountNumber || '';
  numGroup.appendChild(numLabel);
  numGroup.appendChild(numInput);

  // Account holder name field
  const nameGroup = document.createElement('div');
  nameGroup.className = 'input-group';
  const nameLabel = document.createElement('label');
  nameLabel.setAttribute('for', 'pay-account-name');
  nameLabel.setAttribute('data-i18n', 'payment.accountName');
  nameLabel.textContent = t('payment.accountName');
  const nameInput = document.createElement('input');
  nameInput.type = 'text';
  nameInput.id = 'pay-account-name';
  nameInput.placeholder = 'Budi';
  nameInput.value = storedPayment.accountName || '';
  nameGroup.appendChild(nameLabel);
  nameGroup.appendChild(nameInput);

  // Typing updates the session and, as before, becomes the saved default.
  currentQris = storedPayment.qris || '';
  const saveCurrentPayment = () => {
    const raw = {
      bank: bankInput.value,
      accountNumber: numInput.value,
      accountName: nameInput.value,
      qris: currentQris,
    };
    update({ payment: raw });
    savePaymentInfo(raw);
  };
  const onPaymentInput = () => {
    saveCurrentPayment();
    refreshQrisPreview?.();
  };
  bankInput.addEventListener('input', onPaymentInput);
  numInput.addEventListener('input', onPaymentInput);
  nameInput.addEventListener('input', onPaymentInput);

  // QRIS / payment QR section
  const qrisSection = document.createElement('div');
  qrisSection.className = 'qris-section';

  const qrisTitle = document.createElement('div');
  qrisTitle.className = 'qris-section-title';
  qrisTitle.textContent = t('payment.qrisLabel');
  qrisSection.appendChild(qrisTitle);

  const qrisActions = document.createElement('div');
  qrisActions.className = 'qris-actions';

  const qrisFileInput = document.createElement('input');
  qrisFileInput.type = 'file';
  qrisFileInput.id = 'pay-qris-file';
  qrisFileInput.className = 'qris-file-input';
  qrisFileInput.accept = 'image/*';
  qrisFileInput.hidden = true;

  const qrisUploadBtn = document.createElement('button');
  qrisUploadBtn.type = 'button';
  qrisUploadBtn.className = 'btn btn-secondary qris-upload-btn';
  qrisUploadBtn.textContent = t('payment.qrisUpload');
  qrisUploadBtn.addEventListener('click', () => qrisFileInput.click());

  const qrisGuideBtn = document.createElement('button');
  qrisGuideBtn.type = 'button';
  qrisGuideBtn.className = 'btn btn-secondary qris-guide-btn';
  qrisGuideBtn.textContent = t('payment.qrisGuideLink');
  qrisGuideBtn.addEventListener('click', openQrisGuideModal);

  const qrisPasteToggle = document.createElement('button');
  qrisPasteToggle.type = 'button';
  qrisPasteToggle.className = 'btn btn-secondary qris-paste-toggle';
  qrisPasteToggle.textContent = t('payment.qrisPasteToggle');
  qrisPasteToggle.setAttribute('aria-expanded', 'false');

  qrisActions.appendChild(qrisFileInput);
  qrisActions.appendChild(qrisUploadBtn);
  qrisActions.appendChild(qrisGuideBtn);
  qrisActions.appendChild(qrisPasteToggle);
  qrisSection.appendChild(qrisActions);

  const qrisPastePanel = document.createElement('div');
  qrisPastePanel.className = 'qris-paste-panel';
  qrisPastePanel.hidden = true;
  const qrisPasteInput = document.createElement('textarea');
  qrisPasteInput.className = 'qris-paste-input';
  qrisPasteInput.rows = 2;
  qrisPasteInput.placeholder = t('payment.qrisPastePlaceholder');
  qrisPasteInput.setAttribute('aria-label', t('payment.qrisPasteToggle'));
  const qrisApplyBtn = document.createElement('button');
  qrisApplyBtn.type = 'button';
  qrisApplyBtn.className = 'btn btn-secondary qris-apply-btn';
  qrisApplyBtn.textContent = t('payment.qrisApply');
  qrisPastePanel.appendChild(qrisPasteInput);
  qrisPastePanel.appendChild(qrisApplyBtn);
  qrisSection.appendChild(qrisPastePanel);

  const qrisError = document.createElement('div');
  qrisError.className = 'qris-error';
  qrisError.setAttribute('role', 'alert');
  qrisError.hidden = true;
  qrisSection.appendChild(qrisError);

  const qrisPreview = document.createElement('div');
  qrisPreview.className = 'qris-preview';
  qrisPreview.hidden = true;
  qrisSection.appendChild(qrisPreview);

  const showQrisError = (message) => {
    qrisError.textContent = message;
    qrisError.hidden = false;
  };
  const clearQrisError = () => {
    qrisError.textContent = '';
    qrisError.hidden = true;
  };

  const updateQrisPreview = () => {
    qrisPreview.replaceChildren();
    if (!currentQris || !validateQrPayload(currentQris)) {
      qrisPreview.hidden = true;
      qrisPreview.classList.remove('qris-preview--warning');
      return;
    }
    const parsed = parseQris(currentQris);
    if (!parsed.valid) {
      qrisPreview.hidden = true;
      qrisPreview.classList.remove('qris-preview--warning');
      return;
    }
    qrisPreview.hidden = false;
    qrisPreview.classList.toggle('qris-preview--warning', parsed.kind === 'merchant_dynamic');

    const head = document.createElement('div');
    head.className = 'qris-preview-head';
    const badge = document.createElement('span');
    badge.className = 'qris-badge';
    const isMerchant = parsed.kind === 'merchant_static' || parsed.kind === 'merchant_dynamic';
    badge.textContent = isMerchant
      ? t('payment.qrisDetectedMerchant')
      : t('payment.qrisDetectedGeneric');
    head.appendChild(badge);

    if (parsed.kind === 'merchant_static') {
      const modeBadge = document.createElement('span');
      modeBadge.className = 'qris-badge qris-badge--success';
      modeBadge.textContent = t('qris.dynamicAmountNote');
      head.appendChild(modeBadge);
    }
    qrisPreview.appendChild(head);

    const detailParts = isMerchant
      ? [parsed.provider, parsed.merchantName, parsed.merchantCity]
      : [parsed.provider || bankInput.value.trim()];
    const detailText = detailParts.filter(Boolean).join(' · ');
    if (detailText) {
      const detail = document.createElement('div');
      detail.className = 'qris-preview-detail';
      detail.textContent = detailText;
      qrisPreview.appendChild(detail);
    }

    let noteText = '';
    if (parsed.kind === 'merchant_dynamic') noteText = t('payment.qrisDynamicWarning');
    else if (parsed.kind === 'generic') noteText = t('payment.qrisGenericNote');
    if (noteText) {
      const note = document.createElement('div');
      note.className = 'qris-preview-note';
      note.textContent = noteText;
      qrisPreview.appendChild(note);
    }

    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'btn btn-secondary qris-remove-btn';
    removeBtn.textContent = t('payment.qrisRemove');
    removeBtn.addEventListener('click', () => {
      currentQris = '';
      qrisPasteInput.value = '';
      qrisFileInput.value = '';
      clearQrisError();
      saveCurrentPayment();
      updateQrisPreview();
    });
    qrisPreview.appendChild(removeBtn);
  };

  const applyQrisPayload = (payload) => {
    const candidate = typeof payload === 'string' ? payload.trim() : '';
    if (!validateQrPayload(candidate) || !parseQris(candidate).valid) {
      showQrisError(t('payment.qrisInvalidError'));
      return false;
    }
    currentQris = candidate;
    clearQrisError();
    qrisPasteInput.value = '';
    saveCurrentPayment();
    updateQrisPreview();
    return true;
  };

  qrisPasteToggle.addEventListener('click', () => {
    qrisPastePanel.hidden = !qrisPastePanel.hidden;
    qrisPasteToggle.setAttribute('aria-expanded', qrisPastePanel.hidden ? 'false' : 'true');
    if (!qrisPastePanel.hidden) qrisPasteInput.focus();
  });
  qrisApplyBtn.addEventListener('click', () => applyQrisPayload(qrisPasteInput.value));
  qrisFileInput.addEventListener('change', async () => {
    const file = qrisFileInput.files?.[0];
    if (!file) return;
    clearQrisError();
    qrisUploadBtn.disabled = true;
    const decoded = await decodeQrFromFile(file);
    qrisUploadBtn.disabled = false;
    qrisFileInput.value = '';
    if (!decoded) {
      showQrisError(t('payment.qrisDecodeError'));
      return;
    }
    applyQrisPayload(decoded);
  });

  refreshQrisPreview = updateQrisPreview;
  updateQrisPreview();

  payBody.appendChild(bankGroup);
  payBody.appendChild(numGroup);
  payBody.appendChild(nameGroup);
  payBody.appendChild(qrisSection);
  payCard.appendChild(payBody);

  containerEl.appendChild(payCard);
  const wrapper = document.createElement('div');
  wrapper.className = 'export-buttons';

  // Print / save as PDF: the browser prints the results section (@media print).
  const pdfBtn = document.createElement('button');
  pdfBtn.type = 'button';
  pdfBtn.className = 'btn btn-secondary export-btn export-pdf-btn';
  pdfBtn.innerHTML = `\u{1F4C4} ${t('export.pdf')}`;
  pdfBtn.addEventListener('click', handlePrint);
  wrapper.appendChild(pdfBtn);

  // WhatsApp copy button
  const waBtn = document.createElement('button');
  waBtn.type = 'button';
  waBtn.className = 'btn btn-secondary export-btn export-wa-btn';
  waBtn.innerHTML = `\u{1F4CB} ${t('export.whatsapp')}`;
  waBtn.addEventListener('click', handleWhatsAppCopy);
  wrapper.appendChild(waBtn);

  // Share link button
  const shareBtn = document.createElement('button');
  shareBtn.type = 'button';
  shareBtn.className = 'btn btn-secondary export-btn export-share-btn';
  shareBtn.innerHTML = `\u{1F517} ${t('export.shareLink')}`;
  shareBtn.addEventListener('click', handleShareLink);
  wrapper.appendChild(shareBtn);

  containerEl.appendChild(wrapper);

  // Shortlink on by default; untick to keep the split in the (long) URL only.
  // Nothing is uploaded until Share or Copy is clicked.
  const shortLabel = document.createElement('label');
  shortLabel.className = 'share-short-option';
  const shortBox = document.createElement('input');
  shortBox.type = 'checkbox';
  shortBox.id = 'share-short';
  shortBox.checked = true;
  const shortText = document.createElement('span');
  shortText.className = 'share-short-text';
  shortText.textContent = t('export.shortLink');
  shortLabel.appendChild(shortBox);
  shortLabel.appendChild(shortText);
  containerEl.appendChild(shortLabel);
}

function shortLinkOptedIn() {
  // The box lives in the export panel; without it (no panel) keep the default.
  const box = containerEl?.querySelector('#share-short');
  return box ? box.checked : true;
}

/**
 * The server shortlink for a snapshot. Kept on its history entry and reused
 * while the payload is unchanged and it has more than a day left (links live
 * 3 days), so a friend never gets a link that dies within hours.
 * @param {object} snapshot
 * @param {string|null} historyId
 * @returns {Promise<string>} the /s/<id> URL
 */
function ensureShortLink(snapshot, historyId) {
  const payload = encodeSnapshot(snapshot);
  const saved = historyId ? getHistoryEntry(historyId)?.shortLink : null;
  if (saved?.payload === payload && saved.expiresAt - Date.now() > SHORTLINK_MIN_LEFT_MS) {
    return Promise.resolve(`${location.origin}/s/${saved.id}`);
  }
  if (!pendingShortLinks.has(payload)) {
    const pending = fetch('/api/s', { method: 'POST', body: payload })
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(`HTTP ${res.status}`))))
      .then(({ id, expiresAt }) => {
        if (historyId) setHistoryShortLink(historyId, { id, payload, expiresAt });
        return `${location.origin}/s/${id}`;
      });
    pendingShortLinks.set(payload, pending);
    pending.finally(() => pendingShortLinks.delete(payload)).catch(() => {});
  }
  return pendingShortLinks.get(payload);
}

/**
 * The link to hand out: the shortlink by default, else the long #share= link.
 * A failed shortlink falls back to the long link rather than sharing nothing.
 * @returns {Promise<string>}
 */
async function getShareUrl(snapshot, historyId) {
  if (shortLinkOptedIn()) {
    try {
      return await ensureShortLink(snapshot, historyId);
    } catch {
      showToast(t('export.shortLinkFailed'), 'warning');
    }
  }
  return buildShareUrl(snapshot);
}

/**
 * Current snapshot with the live payment form values, so the share link
 * always matches the WhatsApp text (the snapshot itself is frozen at Calculate).
 * @returns {object|null}
 */
function getLiveSnapshot() {
  const { calc } = getSession();
  return calc && { ...calc.snapshot, payment: getPayment() };
}

/** The full summary text (link included), as copied or shared. */
async function buildShareText(snapshot, historyId) {
  const { result, itemsMap, payment } = computeSplit(snapshot);
  if (!result) return '';
  const url = await getShareUrl(snapshot, historyId);
  return generateWhatsAppText(result, snapshot.params || {}, url, payment, itemsMap);
}

/**
 * Share a split. Phones get the native share sheet with the full text (the
 * link is in it, so no separate `url`: some apps would paste it twice).
 * Desktops have no sheet, and copying the text would duplicate the Copy
 * button there: copy the link.
 * @param {object} snapshot - split with its payment
 * @param {string|null} historyId - entry that keeps the shortlink
 * @param {HTMLElement} [btn] - button that shows the copied state
 */
export async function shareSplit(snapshot, historyId, btn) {
  if (navigator.share && window.matchMedia?.('(pointer: coarse)').matches) {
    const text = await buildShareText(snapshot, historyId);
    if (!text) return;
    try {
      await navigator.share({ title: t('export.wa.title'), text });
      return;
    } catch (err) {
      if (err?.name === 'AbortError') return; // the user closed the sheet
    }
    await copyText(text, btn);
    return;
  }
  await copyText(await getShareUrl(snapshot, historyId), btn);
}

function handleShareLink() {
  const snapshot = getLiveSnapshot();
  if (snapshot) shareSplit(snapshot, getSession().historyId, containerEl.querySelector('.export-share-btn'));
}

async function copyText(text, btn) {
  try {
    await navigator.clipboard.writeText(text);
    showCopySuccess(btn);
  } catch {
    fallbackCopy(text, btn);
  }
}

/** Print the results only (see @media print); the date heads the page. */
function handlePrint() {
  const results = document.querySelector('#results');
  if (results) {
    const locale = document.documentElement.lang === 'en' ? 'en-GB' : 'id-ID';
    results.dataset.printDate = new Date().toLocaleString(locale);
  }
  window.print();
}

async function handleWhatsAppCopy() {
  const snapshot = getLiveSnapshot();
  const text = snapshot && (await buildShareText(snapshot, getSession().historyId));
  if (text) await copyText(text, containerEl.querySelector('.export-wa-btn'));
}

function fallbackCopy(text, btn) {
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.style.position = 'fixed';
  textarea.style.left = '-9999px';
  document.body.appendChild(textarea);
  textarea.select();
  try {
    document.execCommand('copy');
    showCopySuccess(btn);
  } catch {
    alert(t('export.copyFailed'));
  }
  document.body.removeChild(textarea);
}

function showCopySuccess(btn) {
  if (!btn) return;
  const originalText = btn.innerHTML;
  btn.innerHTML = `\u2705 ${t('export.copied')}`;
  btn.classList.add('export-btn-success');
  setTimeout(() => {
    btn.innerHTML = originalText;
    btn.classList.remove('export-btn-success');
  }, 2000);
}

/**
 * Update translated text in the export component without resetting state.
 */
export function updateTranslations() {
  if (!containerEl) return;
  const pdfBtn = containerEl.querySelector('.export-pdf-btn');
  if (pdfBtn) pdfBtn.innerHTML = `\u{1F4C4} ${t('export.pdf')}`;
  const waBtn = containerEl.querySelector('.export-wa-btn');
  if (waBtn) waBtn.innerHTML = `\u{1F4CB} ${t('export.whatsapp')}`;
  const shareBtn = containerEl.querySelector('.export-share-btn');
  if (shareBtn) shareBtn.innerHTML = `\u{1F517} ${t('export.shareLink')}`;
  const shortText = containerEl.querySelector('.share-short-text');
  if (shortText) shortText.textContent = t('export.shortLink');
  const payTitle = containerEl.querySelector('.payment-card-header strong');
  if (payTitle) payTitle.textContent = t('payment.title');
  const bankLabel = containerEl.querySelector('label[for="pay-bank"]');
  if (bankLabel) bankLabel.textContent = t('payment.bank');
  const bankInput = containerEl.querySelector('#pay-bank');
  if (bankInput) bankInput.placeholder = t('payment.bankPlaceholder');
  const numLabel = containerEl.querySelector('label[for="pay-account-number"]');
  if (numLabel) numLabel.textContent = t('payment.accountNumber');
  const nameLabel = containerEl.querySelector('label[for="pay-account-name"]');
  if (nameLabel) nameLabel.textContent = t('payment.accountName');
  const qrisTitle = containerEl.querySelector('.qris-section-title');
  if (qrisTitle) qrisTitle.textContent = t('payment.qrisLabel');
  const qrisUpload = containerEl.querySelector('.qris-upload-btn');
  if (qrisUpload) qrisUpload.textContent = t('payment.qrisUpload');
  const qrisGuide = containerEl.querySelector('.qris-guide-btn');
  if (qrisGuide) qrisGuide.textContent = t('payment.qrisGuideLink');
  const qrisPasteToggle = containerEl.querySelector('.qris-paste-toggle');
  if (qrisPasteToggle) qrisPasteToggle.textContent = t('payment.qrisPasteToggle');
  const qrisPasteInput = containerEl.querySelector('.qris-paste-input');
  if (qrisPasteInput) qrisPasteInput.placeholder = t('payment.qrisPastePlaceholder');
  const qrisApply = containerEl.querySelector('.qris-apply-btn');
  if (qrisApply) qrisApply.textContent = t('payment.qrisApply');
  refreshQrisPreview?.();
}
/**
 * Generate a WhatsApp-formatted text summary from results.
 * @param {object} results - Result from splitBill()
 * @param {object} [params] - Optional params (discount, shipping)
 * @param {string} [shareUrl] - Optional share link, appended at the end
 * @param {object|null} [payment] - Optional payment destination
 * @param {object|null} [itemsMap] - Optional map of name -> assigned items, listed under each person
 * @returns {string}
 */
export function generateWhatsAppText(results, params = {}, shareUrl = '', payment = null, itemsMap = null) {
  const { participants, grandTotal } = results;

  // The engine caps a discount above the food total; show what was applied.
  const totalDiscount = effectiveDiscount(results, params.totalDiscount || 0);
  const totalShipping = params.totalShipping || 0;
  const foodTotal = participants.reduce((sum, p) => sum + Number(p.originalOrder), 0);

  let text = `*${t('export.wa.title')}*\n\n`;
  text += `${t('export.wa.totalBill')}: ${formatCurrency(foodTotal)}\n`;
  text += `${t('export.wa.discount')}: ${formatCurrency(totalDiscount)}\n`;
  text += `${t('export.wa.shipping')}: ${formatCurrency(totalShipping)}\n\n`;
  text += `*${t('export.wa.split')}:*\n`;

  // WhatsApp turns "- " lines into a native list but leaves indented sub-lines
  // as plain text, so mixing them renders unevenly (worst on WA Web). With items,
  // use one block per person: bold header + flush-left "• " lines, no indent.
  const hasItems = participants.some((p) => itemsMap?.[p.name]?.length);
  participants.forEach((p, i) => {
    if (!hasItems) {
      text += `- ${p.name}: ${formatCurrency(p.finalPayment)}\n`;
      return;
    }
    if (i > 0) text += '\n';
    text += `*${p.name}: ${formatCurrency(p.finalPayment)}*\n`;
    (itemsMap?.[p.name] || []).forEach((item) => {
      text += `• ${item.qty > 1 ? `${item.qty}x ` : ''}${item.name}\n`;
    });
  });

  text += `\n_Total: ${formatCurrency(grandTotal)}_`;

  if (payment && (payment.bank || payment.accountNumber || payment.qris)) {
    text += `\n\n*${t('export.wa.payment')}:*`;
    if (payment.bank && payment.accountNumber) {
      text += `\n${payment.bank}: ${payment.accountNumber}`;
    } else if (payment.accountNumber) {
      text += `\n${payment.accountNumber}`;
    } else if (payment.bank) {
      text += `\n${payment.bank}`;
    }
    if (payment.accountName) {
      text += `\n${t('export.wa.accountHolder')} ${payment.accountName}`;
    }
    if (payment.qris) {
      const parsed = parseQris(payment.qris);
      let label = '';
      if (parsed.valid) {
        if (parsed.merchantName) {
          label = [parsed.provider, parsed.merchantName].filter(Boolean).join(' · ');
        } else {
          label = parsed.provider;
        }
      }
      text += label
        ? `\n${t('export.wa.qris').replace('{name}', label)}`
        : `\n${t('export.wa.qrisAvailable')}`;
    }
  }
  if (shareUrl) {
    text += `\n\n${t('export.wa.detail')}: ${shareUrl}`;
  }

  return text;
}
