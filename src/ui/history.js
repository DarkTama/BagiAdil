/**
 * Split history component.
 * Lists past splits saved in localStorage and lets the user reload, rename,
 * share, or delete them. Entries live in this browser; sharing may upload one
 * as a shortlink (see export.js).
 */

import { t, getLocale } from '../i18n/index.js';
import { formatCurrency } from '../engine/formatter.js';
import { computeSplit } from './snapshot.js';
import { shareSplit } from './export.js';
import { loadHistory, deleteHistoryEntry, renameHistoryEntry } from './storage.js';
import { getReceipt, deleteReceipt } from './image-store.js';
import { getBridgeResendUrl } from './migration.js';

let containerEl = null;
let onLoadCallback = null;
let onDeleteCallback = null;
// Object URLs for receipt thumbnails, revoked on each re-render.
let objectUrls = [];

/**
 * Initialize the history component.
 * @param {HTMLElement} el - Container element
 * @param {object} options
 * @param {function} options.onLoad - Called with a history entry when "Load" is clicked
 * @param {function} [options.onDelete] - Called with the entry id after it was deleted
 */
export function initHistory(el, options = {}) {
  containerEl = el;
  onLoadCallback = options.onLoad || null;
  onDeleteCallback = options.onDelete || null;
  render();
}

/**
 * Re-render the history list (call after a split is saved).
 */
export function refreshHistory() {
  render();
}

/**
 * Re-render translated labels without losing state.
 */
export function updateTranslations() {
  render();
}

function render() {
  if (!containerEl) return;
  // Release receipt thumbnail URLs created by the previous render.
  objectUrls.forEach((url) => URL.revokeObjectURL(url));
  objectUrls = [];
  containerEl.innerHTML = '';

  const entries = loadHistory();

  if (entries.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'history-empty';
    empty.textContent = t('history.empty');
    containerEl.appendChild(empty);

    const resendUrl = getBridgeResendUrl();
    if (resendUrl) {
      const resendLink = document.createElement('a');
      resendLink.className = 'btn btn-secondary history-migrate-link';
      resendLink.href = resendUrl;
      resendLink.textContent = t('migration.moveButton');
      containerEl.appendChild(resendLink);
    }
    return;
  }

  const list = document.createElement('div');
  list.className = 'history-list';
  entries.forEach((entry) => list.appendChild(renderEntry(entry)));
  containerEl.appendChild(list);
}

// People listed on a card before the rest collapse into "+N more".
const PEOPLE_SHOWN = 4;

function formatDate(ms) {
  return new Date(ms).toLocaleString(getLocale() === 'en' ? 'en-GB' : 'id-ID', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function renderEntry(entry) {
  const row = el('div', 'history-entry');

  // Editable label; the pencil says it can be renamed.
  const head = el('label', 'history-head');
  const labelInput = el('input', 'history-label');
  labelInput.type = 'text';
  labelInput.value = entry.label || '';
  labelInput.setAttribute('aria-label', t('history.rename'));
  labelInput.addEventListener('change', () => {
    const next = labelInput.value.trim();
    if (next) {
      renameHistoryEntry(entry.id, next);
    } else {
      labelInput.value = entry.label || '';
    }
  });
  const pencil = el('span', 'history-edit-icon', '✎');
  pencil.setAttribute('aria-hidden', 'true');
  head.append(labelInput, pencil);
  row.appendChild(head);

  const body = el('div', 'history-body');
  const info = el('div', 'history-info');
  body.appendChild(info);
  row.appendChild(body);

  let result = null;
  try {
    result = computeSplit(entry).result;
  } catch {
    // unreadable entry: show the date only
  }
  const date = formatDate(entry.createdAt || Date.now());
  info.appendChild(el('div', 'history-meta', result ? `${date} · ${formatCurrency(result.grandTotal)}` : date));

  if (result) {
    // Only people who owe something, matching the results view.
    const paid = entry.paid || {};
    const payers = result.participants;
    const list = el('ul', 'history-people');
    payers.slice(0, PEOPLE_SHOWN).forEach((p) => {
      const isPaid = !!paid[p.name];
      const li = el('li', isPaid ? 'is-paid' : '');
      const mark = el('span', 'history-paid-mark', isPaid ? '✓' : '○');
      mark.setAttribute('aria-label', t(isPaid ? 'history.paid' : 'history.unpaid'));
      li.append(mark, el('span', 'history-person', p.name), el('span', 'history-amount', formatCurrency(p.finalPayment)));
      list.appendChild(li);
    });
    if (payers.length > PEOPLE_SHOWN) {
      list.appendChild(el('li', 'history-more', t('history.more').replace('{n}', payers.length - PEOPLE_SHOWN)));
    }
    info.appendChild(list);

    const paidCount = payers.filter((p) => paid[p.name]).length;
    const allPaid = payers.length > 0 && paidCount === payers.length;
    info.appendChild(
      el(
        'div',
        allPaid ? 'history-status is-done' : 'history-status',
        allPaid
          ? t('history.allPaid')
          : t('history.paidCount').replace('{n}', paidCount).replace('{total}', payers.length),
      ),
    );
  }

  // Actions
  const actions = el('div', 'history-actions');

  const loadBtn = el('button', 'btn btn-secondary history-load', t('history.load'));
  loadBtn.type = 'button';
  loadBtn.addEventListener('click', () => {
    if (onLoadCallback) onLoadCallback(entry);
  });

  const shareBtn = el('button', 'btn btn-secondary history-share', t('history.share'));
  shareBtn.type = 'button';
  shareBtn.addEventListener('click', () => shareSplit(entry, entry.id, shareBtn));

  const deleteBtn = el('button', 'btn btn-danger history-delete', '\u{1F5D1}');
  deleteBtn.type = 'button';
  deleteBtn.setAttribute('aria-label', t('history.delete'));
  deleteBtn.title = t('history.delete');
  deleteBtn.addEventListener('click', () => {
    if (window.confirm(t('history.deleteConfirm'))) {
      if (deleteHistoryEntry(entry.id)) {
        deleteReceipt(entry.id);
        if (onDeleteCallback) onDeleteCallback(entry.id);
      }
      render();
    }
  });

  actions.append(loadBtn, shareBtn, deleteBtn);
  row.appendChild(actions);

  // Receipt thumbnail, loaded asynchronously from IndexedDB (if one exists).
  getReceipt(entry.id).then((blob) => {
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    objectUrls.push(url);
    const link = el('a', 'history-receipt');
    link.href = url;
    link.target = '_blank';
    link.rel = 'noopener';
    link.title = t('history.viewReceipt');
    const img = el('img', 'history-receipt-thumb');
    img.src = url;
    img.alt = t('history.viewReceipt');
    img.loading = 'lazy';
    link.appendChild(img);
    body.appendChild(link);
  });

  return row;
}
