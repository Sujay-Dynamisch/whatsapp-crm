import { describe, expect, it } from 'vitest';

import { closeNames, matchName, matchStatus, matchTag, parseDay } from './fuzzy';

// The real tag list of the main account.
const tags = ['webinar_registered', 'payment_link_sent', 'callback_requested', 'paid', 'manually_closed', 'unsubscribe', 'closed_lost', 'website_registration', 'customer', 'not_on_whatsapp', 'bot_detected', 'payment_screenshot', 'opt_out_review'].map((name) => ({ name }));
const tag = (s: string) => matchTag(s, tags).map((t) => t.name);

describe('matchTag', () => {
  it.each([
    ['not on whatsapp', 'not_on_whatsapp'],
    ['list of list of not on whatsapp', 'not_on_whatsapp'],
    ['not on whatsap', 'not_on_whatsapp'],
    ['not on watsapp', 'not_on_whatsapp'],
    ['notonwhatsapp', 'not_on_whatsapp'],
    ['NOT-ON-WHATSAPP', 'not_on_whatsapp'],
    ['no whatsapp', 'not_on_whatsapp'],
    ['whatsapp nahi', 'not_on_whatsapp'],
    ['unsubscribed', 'unsubscribe'],
    ['unsubcribe', 'unsubscribe'],
    ['opted out', 'unsubscribe'],
    ['not interested', 'manually_closed'],
    ['closed lost', 'closed_lost'],
    ['close lost', 'closed_lost'],
    ['payment screenshoot', 'payment_screenshot'],
    ['payment link', 'payment_link_sent'],
    ['paymnt link sent', 'payment_link_sent'],
    ['call back requested', 'callback_requested'],
    ['registered for webinar', 'webinar_registered'],
    ['webiner registerd', 'webinar_registered'],
    ['customers', 'customer'],
    ['paid', 'paid'],
    ['payed', 'paid'],
  ])('%s → %s', (asked, want) => expect(tag(asked)).toEqual([want]));

  it('never takes the opposite meaning', () => {
    expect(tag('unpaid')).not.toContain('paid');
    expect(tag('not paid')).not.toContain('paid');
    expect(tag('on whatsapp')).toEqual([]);
    expect(tag('subscribe')).not.toContain('unsubscribe');
  });

  it('returns nothing for something else', () => {
    expect(tag('vip')).toEqual([]);
    expect(tag('refund')).toEqual([]);
  });

  it('a tie gives every candidate', () => {
    expect(matchTag('diwali', [{ name: 'diwali_2025' }, { name: 'diwali_2026' }])).toHaveLength(2);
  });
});

describe('matchName / closeNames', () => {
  const people = ['Neha Jethwa', 'Purvi Mehul Doshi', 'Mohit', 'Suman Deepak Nair', 'swastik chowhan', 'Roshani sharma', 'preeti', 'Shreyas Bhoir'].map((name) => ({ name }));
  it.each([
    ['neha', 'Neha Jethwa'],
    ['nehaa', 'Neha Jethwa'],
    ['purvee', 'Purvi Mehul Doshi'],
    ['pruvi', 'Purvi Mehul Doshi'],
    ['swastik chauhan', 'swastik chowhan'],
    ['roshni', 'Roshani sharma'],
    ['priti', 'preeti'],
    ['shreyash', 'Shreyas Bhoir'],
    ['mohit', 'Mohit'],
  ])('%s → %s', (asked, want) => expect(matchName(asked, people).map((p) => p.name)).toEqual([want]));

  it('unknown people stay unknown', () => {
    expect(matchName('Rakesh', people)).toEqual([]);
    expect(matchName('Vijay', people)).toEqual([]);
  });

  it('finds leads with a misspelled name', () => {
    const leads = [{ name: 'Sandeep Kumar' }, { name: 'Anita Rao' }, { name: null }];
    expect(closeNames('sandip kumar', leads, 5).map((l) => l.name)).toEqual(['Sandeep Kumar']);
  });
});

describe('matchStatus', () => {
  it.each([
    ['no_answer', 'no_answer'],
    ['no answer', 'no_answer'],
    ["didn't pick up", 'no_answer'],
    ['dint pick up', 'no_answer'],
    ['not called yet', 'new'],
    ['called', 'called'],
    ['spoke', 'called'],
    ['completed', 'done'],
  ])('%s → %s', (asked, want) => expect(matchStatus(asked)).toBe(want));
  it('unknown → null', () => expect(matchStatus('purple')).toBeNull());
});

describe('parseDay', () => {
  const now = Date.parse('2026-12-27T06:00:00Z');
  it.each([
    ['2026-12-01', '2026-12-01'],
    ['26/12/2026', '2026-12-26'],
    ['26 dec', '2026-12-26'],
    ['Dec 26, 2026', '2026-12-26'],
    ['today', '2026-12-27'],
    ['yesterday', '2026-12-26'],
    ['30 dec', '2025-12-30'],
    ['31/02/2026', null],
    ['soon', null],
  ])('%s → %s', (raw, want) => expect(parseDay(raw, -330, now)).toBe(want));
});
