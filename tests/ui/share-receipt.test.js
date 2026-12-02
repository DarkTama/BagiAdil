// @vitest-environment jsdom
// Share flow (feature #3): native share sheet and the opt-in shortlink.
/* global HTMLElement */

import 'fake-indexeddb/auto';
import fs from 'node:fs';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const q = (s) => document.querySelector(s);
const qa = (s) => [...document.querySelectorAll(s)];
const tick = () => new Promise((r) => setTimeout(r, 10));

function calculatedSplit() {
  q('#participant-name').value = 'Ani';
  q('#participants .participants-add').click();
  const f = q('#add-item-form .section-content');
  f.querySelector('.add-item-name').value = 'Nasi';
  const p = f.querySelector('.add-item-price');
  p.value = '20000';
  p.dispatchEvent(new Event('input'));
  f.querySelector('.add-item-qty').value = '1';
  f.querySelector('.btn-add-item').click();
  [...qa('#table-assigner tbody tr.chip-row')[0].querySelectorAll('.assign-chip')]
    .find((c) => c.dataset.person === 'Ani')
    .click();
  q('#calculate').click();
}

let copied;
beforeEach(async () => {
  localStorage.clear();
  location.hash = '';
  vi.resetModules();
  document.documentElement.innerHTML = fs.readFileSync('index.html', 'utf8').replace(/<!doctype html>/i, '');
  HTMLElement.prototype.scrollIntoView = () => {};
  window.confirm = () => true;
  copied = null;
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText: async (txt) => { copied = txt; } },
    configurable: true,
  });
  Object.defineProperty(navigator, 'share', { value: undefined, configurable: true, writable: true });
  window.matchMedia = () => ({ matches: false });
  const { initApp } = await import('../../src/ui/app.js');
  initApp();
  calculatedSplit();
});

const okFetch = (id = 'abcdefghijkl', expiresAt = Date.now() + 3 * 864e5) =>
  vi.fn(async () => new Response(JSON.stringify({ id, expiresAt }), { status: 201 }));

describe('share button on touch devices', () => {
  beforeEach(() => {
    window.matchMedia = (m) => ({ matches: m === '(pointer: coarse)' });
    vi.stubGlobal('fetch', okFetch());
  });
  afterEach(() => vi.unstubAllGlobals());

  it('opens the share sheet with the full text (link inside, no separate url)', async () => {
    const shared = [];
    navigator.share = async (data) => { shared.push(data); };
    q('.export-share-btn').click();
    await tick();
    expect(shared[0].text).toContain('*Pembagian:*');
    expect(shared[0].text).toContain(`${location.origin}/s/abcdefghijkl`);
    expect(shared[0].url).toBeUndefined();
    expect(copied).toBeNull();
  });

  it('treats a closed sheet as a cancel, and other failures as a reason to copy the text', async () => {
    navigator.share = async () => { throw Object.assign(new Error('x'), { name: 'AbortError' }); };
    q('.export-share-btn').click();
    await tick();
    expect(copied).toBeNull();

    navigator.share = async () => { throw new Error('not allowed'); };
    q('.export-share-btn').click();
    await tick();
    expect(copied).toContain('*Pembagian:*');
  });
});

describe('shortlink (on by default)', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('uploads only on click, then reuses the link stored on the history entry', async () => {
    const fetchSpy = okFetch();
    vi.stubGlobal('fetch', fetchSpy);
    await tick();
    expect(q('#share-short').checked).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();

    q('.export-share-btn').click(); // desktop: copies the link only
    await tick();
    expect(copied).toBe(`${location.origin}/s/abcdefghijkl`);
    expect(fetchSpy.mock.calls[0][0]).toBe('/api/s');
    q('.export-wa-btn').click();
    await tick();
    expect(copied).toContain(`${location.origin}/s/abcdefghijkl`);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    const stored = JSON.parse(localStorage.getItem('bagiadil_history') || '[]');
    expect(stored[0]?.shortLink?.id).toBe('abcdefghijkl');
  });

  it('survives a reload: the same split reuses its stored link', async () => {
    vi.stubGlobal('fetch', okFetch());
    q('.export-share-btn').click();
    await tick();

    const fetchSpy = okFetch('zzzzzzzzzzzz');
    vi.stubGlobal('fetch', fetchSpy);
    q('#history .history-load').click();
    await tick();
    q('.export-share-btn').click();
    await tick();
    expect(copied).toBe(`${location.origin}/s/abcdefghijkl`);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('makes a new link when the stored one has a day or less left', async () => {
    vi.stubGlobal('fetch', okFetch('oldoldoldold', Date.now() + 12 * 3600e3));
    q('.export-share-btn').click();
    await tick();
    expect(copied).toBe(`${location.origin}/s/oldoldoldold`);

    vi.stubGlobal('fetch', okFetch('newnewnewnew'));
    q('.export-share-btn').click();
    await tick();
    expect(copied).toBe(`${location.origin}/s/newnewnewnew`);
  });

  it('makes a new link when the payment changes', async () => {
    vi.stubGlobal('fetch', okFetch());
    q('.export-share-btn').click();
    await tick();

    const fetchSpy = okFetch('newnewnewnew');
    vi.stubGlobal('fetch', fetchSpy);
    const acct = q('#pay-account-number');
    acct.value = '999';
    acct.dispatchEvent(new Event('input'));
    q('.export-share-btn').click();
    await tick();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(copied).toBe(`${location.origin}/s/newnewnewnew`);
  });

  it('unticked: shares the long link and uploads nothing', async () => {
    const fetchSpy = okFetch();
    vi.stubGlobal('fetch', fetchSpy);
    q('#share-short').click();
    q('.export-share-btn').click();
    await tick();
    expect(copied).toContain('#share=');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('falls back to the long link when the server fails', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 500 })));
    q('.export-share-btn').click();
    await tick();
    expect(copied).toContain('#share=');
  });
});

describe('expired shortlink', () => {
  it('shows the expired-link message instead of the editor', async () => {
    location.hash = '#share=';
    vi.resetModules();
    document.documentElement.innerHTML = fs.readFileSync('index.html', 'utf8').replace(/<!doctype html>/i, '');
    const { initApp } = await import('../../src/ui/app.js');
    initApp();
    expect(q('#results').textContent).toContain('kedaluwarsa');
    expect(q('.share-new-btn')).not.toBeNull();
    expect(q('#export-section').style.display).toBe('none');
  });
});

describe('history card', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('is labelled by who was in it and lists each person with paid status', () => {
    const card = q('#history .history-entry');
    expect(card.querySelector('.history-label').value).toBe('Ani');
    const person = card.querySelector('.history-people li');
    expect(person.querySelector('.history-person').textContent).toBe('Ani');
    expect(person.querySelector('.history-amount').textContent).toBe('Rp 20.000');
    expect(card.querySelector('.history-status').textContent).toBe('0/1 lunas');
  });

  it('shares with the shortlink and keeps the entry in place', async () => {
    vi.stubGlobal('fetch', okFetch());
    const before = JSON.parse(localStorage.getItem('bagiadil_history'))[0].updatedAt;
    q('#history .history-share').click();
    await tick();
    expect(copied).toBe(`${location.origin}/s/abcdefghijkl`);
    const entry = JSON.parse(localStorage.getItem('bagiadil_history'))[0];
    expect(entry.shortLink.id).toBe('abcdefghijkl');
    expect(entry.updatedAt).toBe(before);
  });
});
