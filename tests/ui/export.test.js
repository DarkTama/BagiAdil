// @vitest-environment jsdom

import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { generateWhatsAppText, initExport } from '../../src/ui/export.js';
import { splitBill } from '../../src/engine/calculator.js';
import { computeCrc16Ccitt } from '../../src/engine/qris.js';
import { getSession, resetSession, update } from '../../src/ui/session.js';
import { setLocale } from '../../src/i18n/index.js';

const tlv = (tag, value) => `${tag}${String(value.length).padStart(2, '0')}${value}`;
const qrisBody =
  tlv('00', '01') +
  tlv('01', '11') +
  tlv('26', tlv('00', 'ID.CO.BCA.WWW')) +
  tlv('58', 'ID') +
  tlv('59', 'WARUNG MAKAN BUDI') +
  tlv('60', 'JAKARTA');
const VALID_QRIS = `${qrisBody}6304${computeCrc16Ccitt(`${qrisBody}6304`)}`;
const GENERIC_QRIS = 'https://link.dana.id/qr/abc123';
const EMPTY_PAYMENT = { bank: '', accountNumber: '', accountName: '', qris: '' };

describe('Export - WhatsApp Text Generation', () => {
  beforeAll(() => {
    setLocale('id');
  });

  const sampleResult = splitBill({
    orders: [
      { name: 'Alice', amount: 25000 },
      { name: 'Bob', amount: 35000 },
      { name: 'Charlie', amount: 15000 },
    ],
    totalDiscount: 10000,
    totalShipping: 12000,
  });

  describe('format structure', () => {
    it('should include BagiAdil header', () => {
      const text = generateWhatsAppText(sampleResult, {
        totalDiscount: 10000,
        totalShipping: 12000,
      });
      expect(text).toContain('*BagiAdil - Pembagian Tagihan*');
    });

    it('should include the food total', () => {
      const text = generateWhatsAppText(sampleResult, {
        totalDiscount: 10000,
        totalShipping: 12000,
      });
      // Food total = 25000 + 35000 + 15000 = 75000
      expect(text).toContain('Total Makanan:');
      expect(text).toContain('75.000');
    });

    it('should include discount and shipping', () => {
      const text = generateWhatsAppText(sampleResult, {
        totalDiscount: 10000,
        totalShipping: 12000,
      });
      expect(text).toContain('Diskon:');
      expect(text).toContain('10.000');
      expect(text).toContain('Ongkir:');
      expect(text).toContain('12.000');
    });

    it('should include pembagian section header', () => {
      const text = generateWhatsAppText(sampleResult, {
        totalDiscount: 10000,
        totalShipping: 12000,
      });
      expect(text).toContain('*Pembagian:*');
    });

    it('ends with the grand total and no internal balance jargon', () => {
      const text = generateWhatsAppText(sampleResult, {
        totalDiscount: 10000,
        totalShipping: 12000,
      });
      expect(text).toMatch(/_Total: [^()]+_/);
      expect(text).not.toMatch(/Seimbang/);
    });

    it('appends the share link only when one is provided', () => {
      const params = { totalDiscount: 10000, totalShipping: 12000 };
      const withLink = generateWhatsAppText(
        sampleResult,
        params,
        'https://bagiadil.test/#share=abc123',
      );
      expect(withLink).toContain('https://bagiadil.test/#share=abc123');
      expect(generateWhatsAppText(sampleResult, params)).not.toContain('#share=');
    });
  });

    it('includes payment destination when provided', () => {
      const text = generateWhatsAppText(
        sampleResult,
        { totalDiscount: 10000, totalShipping: 12000 },
        '',
        { bank: 'BCA', accountNumber: '1234567890', accountName: 'Budi' },
      );
      expect(text).toContain('*Pembayaran:*');
      expect(text).toContain('BCA: 1234567890');
      expect(text).toContain('a.n. Budi');
    });

    it('omits payment destination when null or empty', () => {
      const text = generateWhatsAppText(
        sampleResult,
        { totalDiscount: 10000, totalShipping: 12000 },
        '',
        null,
      );
      expect(text).not.toContain('*Pembayaran:*');
    });

  describe('participant names and amounts', () => {
    it('should contain all participant names', () => {
      const text = generateWhatsAppText(sampleResult, {
        totalDiscount: 10000,
        totalShipping: 12000,
      });
      expect(text).toContain('Alice');
      expect(text).toContain('Bob');
      expect(text).toContain('Charlie');
    });

    it('should list each participant with dash prefix', () => {
      const text = generateWhatsAppText(sampleResult, {
        totalDiscount: 10000,
        totalShipping: 12000,
      });
      expect(text).toContain('- Alice:');
      expect(text).toContain('- Bob:');
      expect(text).toContain('- Charlie:');
    });

    it('should include Rp amounts for each participant', () => {
      const text = generateWhatsAppText(sampleResult, {
        totalDiscount: 10000,
        totalShipping: 12000,
      });
      // Each participant line should contain "Rp" with an amount
      const lines = text.split('\n').filter((l) => l.startsWith('- '));
      expect(lines.length).toBe(3);
      lines.forEach((line) => {
        expect(line).toContain('Rp');
      });
    });
  });

  describe('edge cases', () => {
    it('should handle single participant', () => {
      const result = splitBill({
        orders: [{ name: 'Alice', amount: 50000 }],
        totalDiscount: 0,
        totalShipping: 10000,
      });
      const text = generateWhatsAppText(result, {
        totalDiscount: 0,
        totalShipping: 10000,
      });
      expect(text).toContain('- Alice:');
      expect(text).toContain('*BagiAdil - Pembagian Tagihan*');
    });

    it('should handle zero discount and shipping', () => {
      const result = splitBill({
        orders: [
          { name: 'Alice', amount: 30000 },
          { name: 'Bob', amount: 20000 },
        ],
        totalDiscount: 0,
        totalShipping: 0,
      });
      const text = generateWhatsAppText(result);
      expect(text).toContain('Diskon: Rp 0');
      expect(text).toContain('Ongkir: Rp 0');
    });
  });
});

describe('Export - WhatsApp items', () => {
  beforeAll(() => {
    setLocale('id');
  });

  it('renders one flush-left block per person when items are listed (no WA list/indent mix)', () => {
    const result = splitBill({
      orders: [{ name: 'Ani', amount: 30000 }, { name: 'Budi', amount: 10000 }],
      totalDiscount: 0,
      totalShipping: 0,
    });
    const text = generateWhatsAppText(result, {}, '', null, {
      Ani: [
        { name: 'Nasi', qty: 2, unitPrice: 10000, price: 20000 },
        { name: 'Teh', qty: 1, unitPrice: 10000, price: 10000 },
      ],
    });
    expect(text).toContain('*Ani: Rp 30.000*\n• 2x Nasi\n• Teh\n\n*Budi: Rp 10.000*\n');
    expect(text.split('\n').some((l) => l.startsWith('- ') || l.startsWith(' '))).toBe(false);
  });

  it('keeps the compact "- " list when no items are given', () => {
    const result = splitBill({ orders: [{ name: 'Ani', amount: 30000 }], totalDiscount: 0, totalShipping: 0 });
    expect(generateWhatsAppText(result)).toContain('- Ani: Rp 30.000\n');
  });
});

describe('Export - WhatsApp payment QR line', () => {
  beforeAll(() => {
    setLocale('id');
  });

  const result = splitBill({ orders: [{ name: 'Alice', amount: 25000 }], totalDiscount: 0, totalShipping: 0 });
  const params = { totalDiscount: 0, totalShipping: 0 };

  it('renders the payment section with QR info when only qris is set', () => {
    const text = generateWhatsAppText(result, params, '', { ...EMPTY_PAYMENT, qris: VALID_QRIS });
    expect(text).toContain('*Pembayaran:*');
    expect(text).toContain('QRIS:');
    expect(text).toContain('WARUNG MAKAN BUDI');
    expect(text).toContain('BCA');
  });

  it('includes both bank details and the QR info line when both are set', () => {
    const text = generateWhatsAppText(result, params, '', {
      bank: 'BCA',
      accountNumber: '1234567890',
      accountName: 'Budi',
      qris: VALID_QRIS,
    });
    expect(text).toContain('BCA: 1234567890');
    expect(text).toContain('a.n. Budi');
    expect(text).toContain('QRIS:');
    expect(text).toContain('WARUNG MAKAN BUDI');
  });

  it('shows detected provider for a generic personal QR payload', () => {
    const text = generateWhatsAppText(result, params, '', { ...EMPTY_PAYMENT, qris: GENERIC_QRIS });
    expect(text).toContain('QRIS:');
    expect(text).toContain('DANA');
  });
});

describe('Export - QRIS payment form', () => {
  let container;

  beforeAll(() => {
    setLocale('id');
  });

  beforeEach(() => {
    localStorage.clear();
    resetSession({ payment: { ...EMPTY_PAYMENT } });
    document.body.innerHTML = '';
    container = document.createElement('div');
    document.body.appendChild(container);
    initExport(container);
  });

  function paste(value) {
    const input = container.querySelector('.qris-paste-input');
    input.value = value;
    container.querySelector('.qris-apply-btn').click();
  }

  it('pasting a valid EMVCo QRIS saves it and shows provider and merchant', () => {
    paste(VALID_QRIS);
    expect(getSession().payment.qris).toBe(VALID_QRIS);
    expect(JSON.parse(localStorage.getItem('bagiadil_payment')).qris).toBe(VALID_QRIS);

    const preview = container.querySelector('.qris-preview');
    expect(preview.hidden).toBe(false);
    expect(preview.textContent).toContain('BCA');
    expect(preview.textContent).toContain('WARUNG MAKAN BUDI');
    expect(preview.querySelector('.qris-remove-btn')).not.toBeNull();
  });

  it('Remove clears the stored QRIS and hides the preview', () => {
    paste(VALID_QRIS);
    previewRemove();
    expect(getSession().payment.qris).toBe('');
    expect(localStorage.getItem('bagiadil_payment')).toBeNull();
    expect(container.querySelector('.qris-preview').hidden).toBe(true);
  });

  function previewRemove() {
    container.querySelector('.qris-remove-btn').click();
  }

  it('pasting an invalid or oversized payload shows an error and keeps the existing QRIS', () => {
    update({ payment: { ...EMPTY_PAYMENT, qris: VALID_QRIS } });
    expect(container.querySelector('.qris-preview').hidden).toBe(false);

    paste('bad\nqr');
    const error = container.querySelector('.qris-error');
    expect(error.hidden).toBe(false);
    expect(error.textContent.length).toBeGreaterThan(0);
    expect(getSession().payment.qris).toBe(VALID_QRIS);

    paste('x'.repeat(1025));
    expect(error.hidden).toBe(false);
    expect(getSession().payment.qris).toBe(VALID_QRIS);
  });

  it('pasting a generic personal QR URL shows the static badge with provider', () => {
    paste(GENERIC_QRIS);
    const preview = container.querySelector('.qris-preview');
    expect(preview.hidden).toBe(false);
    expect(preview.textContent).toContain('QR Pembayaran Statis');
    expect(preview.textContent).toContain('DANA');
  });
});
