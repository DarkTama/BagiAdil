import { describe, it, expect } from 'vitest';
import {
  MAX_QR_LENGTH,
  computeCrc16Ccitt,
  validateQrPayload,
  parseEmvTlv,
  parseQris,
  toDynamicQris,
} from '../../src/engine/qris.js';

const tlv = (tag, value) => `${tag}${String(value.length).padStart(2, '0')}${value}`;

function withCrc(body) {
  const payload = `${body}6304`;
  return `${payload}${computeCrc16Ccitt(payload)}`;
}

function buildQris({
  pointOfInitiation = '11',
  merchantTag = tlv('26', tlv('00', 'ID.CO.BCA.WWW')),
  nationalTag = tlv('51', tlv('00', 'ID.CO.QRIS.WWW')),
  amount = null,
  name = 'WARUNG MAKAN BUDI',
  city = 'JAKARTA',
} = {}) {
  let body = tlv('00', '01') + tlv('01', pointOfInitiation) + merchantTag + nationalTag;
  if (amount !== null) body += tlv('54', String(amount));
  body += tlv('58', 'ID') + tlv('59', name) + tlv('60', city);
  return withCrc(body);
}

describe('QRIS engine', () => {
  describe('computeCrc16Ccitt', () => {
    it('matches the standard CRC-16/CCITT-FALSE check vector', () => {
      expect(computeCrc16Ccitt('123456789')).toBe('29B1');
    });

    it('returns 4 uppercase hex characters for an empty string', () => {
      expect(computeCrc16Ccitt('')).toBe('FFFF');
    });
  });

  describe('validateQrPayload', () => {
    it('accepts non-empty strings up to the length cap', () => {
      expect(validateQrPayload('https://link.dana.id/qr/abc123')).toBe(true);
      expect(validateQrPayload('x'.repeat(MAX_QR_LENGTH))).toBe(true);
    });

    it('rejects non-strings, empty/whitespace, oversize and control characters', () => {
      expect(validateQrPayload(null)).toBe(false);
      expect(validateQrPayload(123)).toBe(false);
      expect(validateQrPayload('')).toBe(false);
      expect(validateQrPayload('   ')).toBe(false);
      expect(validateQrPayload('x'.repeat(MAX_QR_LENGTH + 1))).toBe(false);
      expect(validateQrPayload('abc\ndef')).toBe(false);
      expect(validateQrPayload('abc\x00def')).toBe(false);
      expect(validateQrPayload('abc\x7Fdef')).toBe(false);
    });
  });

  describe('parseEmvTlv', () => {
    it('parses sequential tag-length-value entries', () => {
      expect(parseEmvTlv('0002010102115802ID')).toEqual([
        { tag: '00', value: '01' },
        { tag: '01', value: '11' },
        { tag: '58', value: 'ID' },
      ]);
    });

    it('returns null for malformed, truncated or trailing input', () => {
      expect(parseEmvTlv('0')).toBeNull();
      expect(parseEmvTlv('000')).toBeNull();
      expect(parseEmvTlv('00XX01')).toBeNull();
      expect(parseEmvTlv('00050123')).toBeNull();
      expect(parseEmvTlv('5802IDx')).toBeNull();
    });
  });

  describe('parseQris', () => {
    it('classifies a static EMVCo QRIS and extracts merchant and provider', () => {
      const payload = buildQris();
      expect(parseQris(payload)).toEqual({
        valid: true,
        kind: 'merchant_static',
        merchantName: 'WARUNG MAKAN BUDI',
        merchantCity: 'JAKARTA',
        provider: 'BCA',
      });
    });

    it('classifies a dynamic EMVCo QRIS (tag 01 = 12)', () => {
      const payload = buildQris({ pointOfInitiation: '12' });
      expect(parseQris(payload).kind).toBe('merchant_dynamic');
    });

    it('maps common provider GUIs to display names', () => {
      const cases = [
        ['ID.CO.BANKMANDIRI.WWW', 'Mandiri'],
        ['ID.CO.BRI.WWW', 'BRI'],
        ['ID.CO.BNI.WWW', 'BNI'],
        ['ID.CO.BANKBSI.WWW', 'BSI'],
        ['COM.GO-JEK.WWW', 'GoPay'],
        ['ID.DANA.WWW', 'DANA'],
        ['ID.CO.OVO.WWW', 'OVO'],
        ['ID.CO.SHOPEE.WWW', 'ShopeePay'],
        ['ID.CO.SEABANK.WWW', 'SeaBank'],
        ['ID.CO.BANKJAGO.WWW', 'Bank Jago'],
        ['ID.LINKAJA.WWW', 'LinkAja'],
        ['ID.CO.CIMBNIAGA.WWW', 'CIMB Niaga'],
        ['ID.CO.PERMATABANK.WWW', 'Permata'],
        ['ID.CO.DANAMON.WWW', 'Danamon'],
        ['ID.CO.BTN.WWW', 'BTN'],
        ['ID.CO.BCADIGITAL.WWW', 'Blu'],
      ];
      for (const [gui, provider] of cases) {
        const payload = buildQris({
          merchantTag: tlv('26', tlv('00', gui)),
          nationalTag: tlv('51', tlv('00', 'ID.CO.QRIS.WWW')),
        });
        expect(parseQris(payload).provider, gui).toBe(provider);
      }
    });

    it('skips the generic ID.CO.QRIS.WWW GUI and finds provider in another merchant tag', () => {
      const payload = buildQris({
        merchantTag: tlv('26', tlv('00', 'ID.CO.QRIS.WWW')) + tlv('27', tlv('00', 'ID.DANA.WWW')),
      });
      expect(parseQris(payload).provider).toBe('DANA');
    });

    it('rejects an EMVCo payload with a corrupted CRC', () => {
      const payload = buildQris();
      const corrupted = payload.slice(0, -1) + (payload.endsWith('0') ? '1' : '0');
      expect(parseQris(corrupted)).toEqual({
        valid: false,
        kind: 'invalid',
        merchantName: '',
        merchantCity: '',
        provider: '',
      });
    });

    it('rejects a non-Indonesian EMVCo payload', () => {
      let body = tlv('00', '01') + tlv('01', '11') + tlv('26', tlv('00', 'ID.CO.BCA.WWW'));
      body += tlv('58', 'SG') + tlv('59', 'SHOP') + tlv('60', 'SINGAPORE');
      expect(parseQris(withCrc(body))).toEqual({
        valid: false,
        kind: 'invalid',
        merchantName: '',
        merchantCity: '',
        provider: '',
      });
    });

    it('detects providers for generic personal QR URLs', () => {
      expect(parseQris('https://link.dana.id/qr/abc123')).toEqual({
        valid: true,
        kind: 'generic',
        merchantName: '',
        merchantCity: '',
        provider: 'DANA',
      });
      expect(parseQris('https://gopay.co.id/qr/xyz').provider).toBe('GoPay');
      expect(parseQris('https://ovo.id/pay/123').provider).toBe('OVO');
      expect(parseQris('https://shopee.co.id/qr/1').provider).toBe('ShopeePay');
      expect(parseQris('https://seabank.co.id/qr/1').provider).toBe('SeaBank');
      expect(parseQris('https://jago.com/qr/1').provider).toBe('Bank Jago');
      expect(parseQris('https://bca.co.id/qr/1').provider).toBe('BCA');
      expect(parseQris('some-unknown-payload').provider).toBe('');
    });

    it('returns invalid for empty, control-character and oversized payloads', () => {
      for (const bad of ['', '   ', 'abc\ndef', 'x'.repeat(MAX_QR_LENGTH + 1), null]) {
        expect(parseQris(bad)).toEqual({
          valid: false,
          kind: 'invalid',
          merchantName: '',
          merchantCity: '',
          provider: '',
        });
      }
    });
  });

  describe('toDynamicQris', () => {
    it('sets tag 01 to 12, inserts tag 54 before tag 58 and recalculates CRC', () => {
      const staticPayload = buildQris();
      const dynamic = toDynamicQris(staticPayload, 37500);
      expect(dynamic).not.toBeNull();

      const entries = parseEmvTlv(dynamic);
      const tags = entries.map((entry) => entry.tag);
      expect(entries.find((entry) => entry.tag === '01').value).toBe('12');
      expect(entries.find((entry) => entry.tag === '54').value).toBe('37500');
      expect(tags.indexOf('54')).toBeLessThan(tags.indexOf('58'));
      expect(tags[tags.length - 1]).toBe('63');

      const crcEntry = entries[entries.length - 1];
      expect(crcEntry.value).toBe(computeCrc16Ccitt(dynamic.slice(0, -4)));
      expect(parseQris(dynamic)).toMatchObject({
        valid: true,
        kind: 'merchant_dynamic',
        merchantName: 'WARUNG MAKAN BUDI',
        provider: 'BCA',
      });
    });

    it('replaces an existing tag 54 instead of duplicating it', () => {
      const staticWithAmount = buildQris({ amount: 5000 });
      const dynamic = toDynamicQris(staticWithAmount, 75000);
      const entries = parseEmvTlv(dynamic);
      expect(entries.filter((entry) => entry.tag === '54')).toHaveLength(1);
      expect(entries.find((entry) => entry.tag === '54').value).toBe('75000');
    });

    it('rejects invalid amounts and non-static payloads', () => {
      const staticPayload = buildQris();
      expect(toDynamicQris(staticPayload, 0)).toBeNull();
      expect(toDynamicQris(staticPayload, -100)).toBeNull();
      expect(toDynamicQris(staticPayload, 12.5)).toBeNull();
      expect(toDynamicQris('https://link.dana.id/qr/abc123', 10000)).toBeNull();
      expect(toDynamicQris(buildQris({ pointOfInitiation: '12' }), 10000)).toBeNull();
    });
  });
});
