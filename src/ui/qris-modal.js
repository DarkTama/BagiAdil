/**
 * Payment QR modal and static-QR guide. `qrcode` is dynamic-imported only
 * when a modal actually opens, keeping the initial bundle unchanged.
 */

import { formatCurrency } from '../engine/formatter.js';
import { parseQris, toDynamicQris } from '../engine/qris.js';
import { t } from '../i18n/index.js';

const GUIDE_KEYS = [
  'qris.guide.dana',
  'qris.guide.gopay',
  'qris.guide.ovo',
  'qris.guide.shopee',
  'qris.guide.bca',
  'qris.guide.seabank',
  'qris.guide.jago',
  'qris.guide.merchant',
];

let overlayEl = null;
let lastFocused = null;
let onKeydown = null;

function closeModal() {
  if (!overlayEl) return;
  if (onKeydown) document.removeEventListener('keydown', onKeydown);
  overlayEl.remove();
  overlayEl = null;
  onKeydown = null;
  if (lastFocused && typeof lastFocused.focus === 'function') {
    lastFocused.focus();
  }
  lastFocused = null;
}

function showOverlay(modal) {
  closeModal();
  lastFocused = document.activeElement;
  overlayEl = document.createElement('div');
  overlayEl.className = 'modal-overlay';
  overlayEl.addEventListener('click', (event) => {
    if (event.target === overlayEl) closeModal();
  });
  overlayEl.appendChild(modal);
  document.body.appendChild(overlayEl);
  onKeydown = (event) => {
    if (event.key === 'Escape') closeModal();
  };
  document.addEventListener('keydown', onKeydown);
}

function normalizeAmount(amount) {
  let value = amount;
  if (value && typeof value === 'object' && typeof value.toNumber === 'function') {
    value = value.toNumber();
  }
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.round(number) : 0;
}

function providerLabel(parsed, bank) {
  if (parsed.merchantName) {
    return [parsed.provider, parsed.merchantName].filter(Boolean).join(' · ');
  }
  return parsed.provider || bank || t('payment.qrisDetectedGeneric');
}

function safeFileName(rawName) {
  const slug = String(rawName || 'pembayaran')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || 'pembayaran';
}

async function loadQrCodeLib() {
  const mod = await import('qrcode');
  return mod.toCanvas ? mod : mod.default;
}

async function drawQrToCanvas(canvas, payload) {
  const QRCodeLib = await loadQrCodeLib();
  const toCanvas = QRCodeLib?.toCanvas || QRCodeLib?.default?.toCanvas;
  if (typeof toCanvas !== 'function') throw new Error('qrcode unavailable');
  await toCanvas(canvas, payload, { width: 240, margin: 2, errorCorrectionLevel: 'M' });
}

function buildPngCard(qrCanvas, title, metaLines) {
  const width = 480;
  const padding = 32;
  const qrSize = 320;
  const lineHeight = 26;
  const height = padding + 34 + metaLines.length * lineHeight + 16 + qrSize + padding;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = '#000000';
  ctx.textAlign = 'center';

  let y = padding + 24;
  ctx.font = 'bold 22px sans-serif';
  ctx.fillText(title, width / 2, y, width - padding * 2);

  ctx.font = '16px sans-serif';
  metaLines.forEach((line) => {
    y += lineHeight;
    ctx.fillText(line, width / 2, y, width - padding * 2);
  });

  y += 16;
  const qrX = (width - qrSize) / 2;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(qrX - 8, y - 8, qrSize + 16, qrSize + 16);
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(qrCanvas, qrX, y, qrSize, qrSize);
  return canvas;
}

function downloadPng(canvas, filename) {
  if (!canvas) return;
  try {
    const dataUrl = canvas.toDataURL('image/png');
    const link = document.createElement('a');
    link.href = dataUrl;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
  } catch {
    // canvas unavailable (e.g. test environment) - ignore
  }
}

/**
 * Open the QR payment modal for a host or payer.
 * @param {object} opts
 * @param {string} opts.qris - validated QR payload
 * @param {string} [opts.bank]
 * @param {string} [opts.accountName]
 * @param {string} [opts.participantName]
 * @param {number} [opts.amount]
 * @param {boolean} [opts.forceStatic]
 */
export function openQrisModal({
  qris,
  bank = '',
  accountName = '',
  participantName = '',
  amount = 0,
  forceStatic = false,
} = {}) {
  if (!qris) return;

  const parsed = parseQris(qris);
  const amountValue = normalizeAmount(amount);
  const dynamicAvailable = parsed.kind === 'merchant_static' && amountValue > 0 && !forceStatic;
  let dynamicMode = dynamicAvailable;
  const title = parsed.merchantName
    ? [parsed.provider, parsed.merchantName].filter(Boolean).join(' · ')
    : parsed.provider || bank || t('payment.qrisDetectedGeneric');

  const modal = document.createElement('div');
  modal.className = 'modal qris-modal';
  modal.setAttribute('role', 'dialog');
  modal.setAttribute('aria-modal', 'true');
  modal.setAttribute('aria-labelledby', 'qris-modal-title');

  const heading = document.createElement('h2');
  heading.id = 'qris-modal-title';
  heading.className = 'qris-modal-title';
  heading.textContent = t('qris.modalTitle');
  modal.appendChild(heading);

  const labelEl = document.createElement('p');
  labelEl.className = 'qris-modal-label';
  labelEl.textContent = providerLabel(parsed, bank);
  modal.appendChild(labelEl);

  if (participantName || amountValue > 0) {
    const meta = document.createElement('div');
    meta.className = 'qris-modal-meta';
    if (participantName) {
      const participantEl = document.createElement('div');
      participantEl.className = 'qris-modal-participant';
      participantEl.textContent = participantName;
      meta.appendChild(participantEl);
    }
    if (amountValue > 0) {
      const amountEl = document.createElement('div');
      amountEl.className = 'qris-modal-amount';
      amountEl.textContent = formatCurrency(amountValue);
      meta.appendChild(amountEl);
    }
    modal.appendChild(meta);
  }

  const canvasWrap = document.createElement('div');
  canvasWrap.className = 'qris-canvas-wrap';
  const canvas = document.createElement('canvas');
  canvas.className = 'qris-canvas';
  canvas.width = 240;
  canvas.height = 240;
  canvasWrap.appendChild(canvas);
  modal.appendChild(canvasWrap);

  const noteEl = document.createElement('p');
  noteEl.className = 'qris-modal-note';
  modal.appendChild(noteEl);

  const actions = document.createElement('div');
  actions.className = 'qris-modal-actions';

  const toggleBtn = document.createElement('button');
  toggleBtn.type = 'button';
  toggleBtn.className = 'btn btn-secondary qris-toggle-btn';
  toggleBtn.hidden = !dynamicAvailable;
  actions.appendChild(toggleBtn);

  const copyBtn = document.createElement('button');
  copyBtn.type = 'button';
  copyBtn.className = 'btn btn-secondary qris-copy-btn';
  copyBtn.textContent = `\u{1F4CB} ${t('qris.copyAmount')}`;
  copyBtn.hidden = !(amountValue > 0 && !dynamicMode);
  actions.appendChild(copyBtn);

  const downloadBtn = document.createElement('button');
  downloadBtn.type = 'button';
  downloadBtn.className = 'btn btn-primary qris-download-btn';
  downloadBtn.textContent = `\u{1F4BE} ${t('qris.downloadPng')}`;
  actions.appendChild(downloadBtn);

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'btn btn-secondary qris-close-btn';
  closeBtn.textContent = t('qris.close');
  closeBtn.addEventListener('click', closeModal);
  actions.appendChild(closeBtn);

  modal.appendChild(actions);

  function activePayload() {
    if (dynamicMode) {
      const dynamicPayload = toDynamicQris(qris, amountValue);
      if (dynamicPayload) return dynamicPayload;
      dynamicMode = false;
    }
    return qris;
  }

  async function renderQr() {
    const payload = activePayload();
    noteEl.textContent = dynamicMode ? t('qris.dynamicAmountNote') : t('qris.staticAmountNote');
    toggleBtn.hidden = !dynamicAvailable;
    toggleBtn.textContent = dynamicMode ? t('qris.switchToStatic') : t('qris.switchToDynamic');
    copyBtn.hidden = !(amountValue > 0 && !dynamicMode);
    try {
      await drawQrToCanvas(canvas, payload);
    } catch {
      canvasWrap.textContent = t('payment.qrisInvalidError');
    }
  }

  toggleBtn.addEventListener('click', () => {
    dynamicMode = !dynamicMode;
    renderQr();
  });

  copyBtn.addEventListener('click', async () => {
    const value = String(amountValue);
    let copied = false;
    try {
      await navigator.clipboard.writeText(value);
      copied = true;
    } catch {
      try {
        const textarea = document.createElement('textarea');
        textarea.value = value;
        textarea.style.position = 'fixed';
        textarea.style.left = '-9999px';
        document.body.appendChild(textarea);
        textarea.select();
        copied = document.execCommand('copy');
        textarea.remove();
      } catch {
        copied = false;
      }
    }
    if (copied) {
      copyBtn.textContent = `\u2705 ${t('qris.amountCopied')}`;
      setTimeout(() => {
        copyBtn.textContent = `\u{1F4CB} ${t('qris.copyAmount')}`;
      }, 2000);
    }
  });

  downloadBtn.addEventListener('click', () => {
    const metaLines = [];
    if (participantName) metaLines.push(participantName);
    if (amountValue > 0) metaLines.push(formatCurrency(amountValue));
    const card = buildPngCard(canvas, title, metaLines);
    const fileBase = parsed.merchantName || parsed.provider || bank || accountName || participantName || 'pembayaran';
    downloadPng(card, `qris-${safeFileName(fileBase)}.png`);
  });

  showOverlay(modal);
  renderQr();
  closeBtn.focus();
}

/**
 * Open the offline guide for obtaining static receive QR codes.
 */
export function openQrisGuideModal() {
  const modal = document.createElement('div');
  modal.className = 'modal qris-guide-modal';
  modal.setAttribute('role', 'dialog');
  modal.setAttribute('aria-modal', 'true');
  modal.setAttribute('aria-labelledby', 'qris-guide-title');

  const title = document.createElement('h2');
  title.id = 'qris-guide-title';
  title.className = 'guide-title';
  title.textContent = t('qris.guideTitle');
  modal.appendChild(title);

  const intro = document.createElement('p');
  intro.className = 'guide-note';
  intro.textContent = t('qris.guideIntro');
  modal.appendChild(intro);

  const list = document.createElement('ul');
  list.className = 'qris-guide-list';
  GUIDE_KEYS.forEach((key) => {
    const li = document.createElement('li');
    li.textContent = t(key);
    list.appendChild(li);
  });
  modal.appendChild(list);

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'btn btn-secondary guide-close qris-guide-close';
  closeBtn.textContent = t('qris.close');
  closeBtn.addEventListener('click', closeModal);
  modal.appendChild(closeBtn);

  showOverlay(modal);
  closeBtn.focus();
}
