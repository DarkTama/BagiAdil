// @vitest-environment jsdom

import { describe, it, expect, beforeEach, vi } from 'vitest';

let session;
beforeEach(async () => {
  localStorage.clear();
  vi.resetModules();
  session = await import('../../src/ui/session.js');
});

describe('session', () => {
  it('starts empty', () => {
    expect(session.getSession()).toMatchObject({ historyId: null, paid: {}, receiptBlob: null, calc: null });
  });

  it('notifies subscribers once per update and stops after unsubscribe', () => {
    const fn = vi.fn();
    const off = session.subscribe(fn);
    session.update({ historyId: 'a' });
    expect(fn).toHaveBeenCalledTimes(1);
    expect(fn.mock.calls[0][0].historyId).toBe('a');
    off();
    session.update({ historyId: 'b' });
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('setCalculated stores snapshot, result and itemsMap', () => {
    session.setCalculated({ participants: [] }, { result: { r: 1 }, itemsMap: { A: [] } });
    expect(session.getSession().calc).toEqual({ snapshot: { participants: [] }, result: { r: 1 }, itemsMap: { A: [] } });
  });

  it('resetSession clears everything and keeps the patch', () => {
    session.update({ historyId: 'a', paid: { Ani: true }, receiptBlob: {} });
    session.setCalculated({}, { result: {}, itemsMap: {} });
    session.resetSession();
    expect(session.getSession()).toMatchObject({ historyId: null, paid: {}, receiptBlob: null, calc: null });
    session.resetSession({ historyId: 'x' });
    expect(session.getSession().historyId).toBe('x');
    expect(session.getSession().calc).toBeNull();
  });

  it('payment: raw strings in, trimmed or null out, default restored on reset', () => {
    localStorage.setItem('bagiadil_payment', JSON.stringify({ bank: 'BCA', accountNumber: '1', accountName: '' }));
    session.resetSession();
    expect(session.getSession().payment).toEqual({ bank: 'BCA', accountNumber: '1', accountName: '', qris: '' });
    session.update({ payment: { bank: ' ', accountNumber: '', accountName: ' ' } });
    expect(session.getPayment()).toBeNull();
    session.update({ payment: { bank: 'Mandiri ', accountNumber: '', accountName: '' } });
    expect(session.getPayment()).toEqual({ bank: 'Mandiri', accountNumber: '', accountName: '', qris: '' });
    session.resetSession({ payment: { bank: 'GoPay' } });
    expect(session.getSession().payment).toEqual({ bank: 'GoPay', accountNumber: '', accountName: '', qris: '' });
    session.resetSession();
    expect(session.getSession().payment.bank).toBe('BCA');
  });

  it('payment: getPayment returns non-null when only qris is set', () => {
    session.update({
      payment: { bank: '', accountNumber: '', accountName: '', qris: ' https://link.dana.id/qr/abc123 ' },
    });
    expect(session.getPayment()).toEqual({
      bank: '',
      accountNumber: '',
      accountName: '',
      qris: 'https://link.dana.id/qr/abc123',
    });
    session.update({ payment: { bank: '', accountNumber: '', accountName: '', qris: '   ' } });
    expect(session.getPayment()).toBeNull();
  });

  it('stale is derived from the editor snapshot vs calc.snapshot', () => {
    const snap = { participants: ['A'], params: { totalDiscount: 0, totalShipping: 0 }, items: [] };
    session.editorChanged(snap);
    expect(session.getSession().stale).toBe(false); // nothing calculated yet
    session.setCalculated(snap, { result: {}, itemsMap: {} });
    session.editorChanged({ ...snap, payment: { bank: 'x' }, v: 1 });
    expect(session.getSession().stale).toBe(false); // payment is not an input
    session.editorChanged({ ...snap, participants: ['A', 'B'] });
    expect(session.getSession().stale).toBe(true);
    session.editorChanged(snap);
    expect(session.getSession().stale).toBe(false); // reverted
    session.editorChanged({ ...snap, participants: [] });
    session.setCalculated(snap, { result: {}, itemsMap: {} });
    expect(session.getSession().stale).toBe(false);
  });
});
