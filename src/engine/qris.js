/**
 * Pure-JS QRIS / EMVCo QR payment payload helpers.
 * No DOM or browser APIs: runs in browsers, Vitest, and Cloudflare Workers.
 */

export const MAX_QR_LENGTH = 1024;

/**
 * CRC-16/CCITT-FALSE (polynomial 0x1021, initial value 0xFFFF).
 * @param {string} str
 * @returns {string} 4-character uppercase hex string
 */
export function computeCrc16Ccitt(str) {
  let crc = 0xffff;
  for (let i = 0; i < str.length; i++) {
    crc ^= str.charCodeAt(i) << 8;
    for (let bit = 0; bit < 8; bit++) {
      crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

/**
 * Check whether a QR payload string is present, within the size cap and free of
 * ASCII control characters.
 * @param {unknown} str
 * @returns {boolean}
 */
export function validateQrPayload(str) {
  if (typeof str !== 'string') return false;
  const trimmed = str.trim();
  if (trimmed.length < 1 || trimmed.length > MAX_QR_LENGTH) return false;
  if (/[\x00-\x1F\x7F]/.test(str)) return false;
  return true;
}

/**
 * Parse sequential EMVCo TLV entries (2-digit tag, 2-digit decimal length, value).
 * @param {string} payload
 * @returns {Array<{tag: string, value: string}>|null} null when malformed or trailing bytes remain
 */
export function parseEmvTlv(payload) {
  if (typeof payload !== 'string') return null;
  const entries = [];
  let index = 0;
  while (index < payload.length) {
    if (index + 4 > payload.length) return null;
    const tag = payload.slice(index, index + 2);
    const lengthStr = payload.slice(index + 2, index + 4);
    if (!/^\d{2}$/.test(tag) || !/^\d{2}$/.test(lengthStr)) return null;
    const length = parseInt(lengthStr, 10);
    const valueStart = index + 4;
    const valueEnd = valueStart + length;
    if (valueEnd > payload.length) return null;
    entries.push({ tag, value: payload.slice(valueStart, valueEnd) });
    index = valueEnd;
  }
  return entries;
}

const PROVIDER_GUI_RULES = [
  [/BCADIGITAL|^ID\.CO\.BLU\b/i, 'Blu'],
  [/BANKMANDIRI|MANDIRI/i, 'Mandiri'],
  [/BANKBSI|\bBSI\b/i, 'BSI'],
  [/CIMBNIAGA|CIMB/i, 'CIMB Niaga'],
  [/PERMATA/i, 'Permata'],
  [/DANAMON/i, 'Danamon'],
  [/BANKBTN|^ID\.CO\.BTN\b/i, 'BTN'],
  [/BANKJAGO|\bJAGO\b/i, 'Bank Jago'],
  [/SEABANK/i, 'SeaBank'],
  [/GOPAY|GO-JEK|GOJEK/i, 'GoPay'],
  [/DANA/i, 'DANA'],
  [/\bOVO\b/i, 'OVO'],
  [/SHOPEE|AIRPAY/i, 'ShopeePay'],
  [/LINKAJA|TELKOMSEL/i, 'LinkAja'],
  [/\bBRI\b/i, 'BRI'],
  [/\bBNI\b/i, 'BNI'],
  [/\bBCA\b/i, 'BCA'],
];

const URL_PROVIDER_RULES = [
  [/(?:^|[^a-z0-9])dana\.id(?![a-z0-9])/i, 'DANA'],
  [/(?:^|[^a-z0-9])gopay\.co\.id(?![a-z0-9])/i, 'GoPay'],
  [/(?:^|[^a-z0-9])gojek\.com(?![a-z0-9])/i, 'GoPay'],
  [/(?:^|[^a-z0-9])ovo\.id(?![a-z0-9])/i, 'OVO'],
  [/(?:^|[^a-z0-9])shopee\.co\.id(?![a-z0-9])/i, 'ShopeePay'],
  [/(?:^|[^a-z0-9])seabank\.co\.id(?![a-z0-9])/i, 'SeaBank'],
  [/(?:^|[^a-z0-9])jago\.com(?![a-z0-9])/i, 'Bank Jago'],
  [/(?:^|[^a-z0-9])bca\.co\.id(?![a-z0-9])/i, 'BCA'],
];

function matchProviderRules(str, rules) {
  for (const [pattern, provider] of rules) {
    if (pattern.test(str)) return provider;
  }
  return '';
}

/**
 * Detect the bank/e-wallet provider from merchant account tags 26–50.
 * Tag 51 is the national QRIS switch GUI and is skipped.
 * @param {Array<{tag: string, value: string}>} entries
 * @returns {string}
 */
function detectEmvProvider(entries) {
  for (const entry of entries) {
    const tagNumber = Number(entry.tag);
    if (!Number.isInteger(tagNumber) || tagNumber < 26 || tagNumber > 50) continue;
    const subEntries = parseEmvTlv(entry.value);
    if (!subEntries) continue;
    const guiEntry = subEntries.find((sub) => sub.tag === '00');
    if (!guiEntry) continue;
    const gui = guiEntry.value.trim();
    if (!gui || /^ID\.CO\.QRIS/i.test(gui)) continue;
    const provider = matchProviderRules(gui, PROVIDER_GUI_RULES);
    if (provider) return provider;
  }
  return '';
}

function invalidResult() {
  return { valid: false, kind: 'invalid', merchantName: '', merchantCity: '', provider: '' };
}

/**
 * Classify and extract metadata from a QR payload.
 * @param {string} payload
 * @returns {{valid: boolean, kind: 'merchant_static'|'merchant_dynamic'|'generic'|'invalid', merchantName: string, merchantCity: string, provider: string}}
 */
export function parseQris(payload) {
  if (!validateQrPayload(payload)) return invalidResult();
  const trimmed = payload.trim();

  const entries = parseEmvTlv(trimmed);
  if (entries) {
    const tagMap = new Map(entries.map((entry) => [entry.tag, entry.value]));
    const isEmvCo = tagMap.get('00') === '01';
    const hasMerchantTag = entries.some((entry) => {
      const tagNumber = Number(entry.tag);
      return Number.isInteger(tagNumber) && tagNumber >= 26 && tagNumber <= 51;
    });
    const lastEntry = entries[entries.length - 1];
    const crcValue = tagMap.get('63') || '';
    const crcValid =
      lastEntry !== undefined &&
      lastEntry.tag === '63' &&
      crcValue.length === 4 &&
      /^[0-9A-Fa-f]{4}$/.test(crcValue) &&
      crcValue.toUpperCase() === computeCrc16Ccitt(trimmed.slice(0, -4));

    if (isEmvCo) {
      const isQris = tagMap.get('58') === 'ID' && hasMerchantTag && crcValid;
      if (!isQris) return invalidResult();
      const pointOfInitiation = tagMap.get('01');
      const kind = pointOfInitiation === '12' ? 'merchant_dynamic' : 'merchant_static';
      return {
        valid: true,
        kind,
        merchantName: (tagMap.get('59') || '').trim(),
        merchantCity: (tagMap.get('60') || '').trim(),
        provider: detectEmvProvider(entries),
      };
    }
  }

  return {
    valid: true,
    kind: 'generic',
    merchantName: '',
    merchantCity: '',
    provider: matchProviderRules(trimmed, URL_PROVIDER_RULES),
  };
}

/**
 * Convert a static EMVCo QRIS payload into a dynamic one carrying an amount.
 * @param {string} staticPayload
 * @param {number} amount - positive whole rupiah
 * @returns {string|null} dynamic payload, or null when conversion is not possible
 */
export function toDynamicQris(staticPayload, amount) {
  if (!Number.isInteger(amount) || amount <= 0) return null;
  const parsed = parseQris(staticPayload);
  if (!parsed.valid || parsed.kind !== 'merchant_static') return null;

  const trimmed = staticPayload.trim();
  const entries = parseEmvTlv(trimmed);
  if (!entries) return null;

  const amountValue = String(amount);
  const output = [];
  let amountInserted = false;
  for (const entry of entries) {
    if (entry.tag === '63') continue;
    if (entry.tag === '01') {
      output.push({ tag: '01', value: '12' });
      continue;
    }
    if (entry.tag === '54') {
      output.push({ tag: '54', value: amountValue });
      amountInserted = true;
      continue;
    }
    if (!amountInserted && Number(entry.tag) > 54) {
      output.push({ tag: '54', value: amountValue });
      amountInserted = true;
    }
    output.push({ tag: entry.tag, value: entry.value });
  }
  if (!amountInserted) {
    output.push({ tag: '54', value: amountValue });
  }

  const body = output
    .map((entry) => `${entry.tag}${String(entry.value.length).padStart(2, '0')}${entry.value}`)
    .join('');
  const withCrcTag = `${body}6304`;
  const dynamicPayload = `${withCrcTag}${computeCrc16Ccitt(withCrcTag)}`;
  if (!validateQrPayload(dynamicPayload)) return null;
  return dynamicPayload;
}
