import { describe, expect, it } from 'vitest';

import { claimPaymentLink, referencesPaymentLink } from './link-once';

describe('referencesPaymentLink', () => {
  it('spots steps that carry {{ vars.payment_link }}', () => {
    expect(referencesPaymentLink({ text: "Here's your link: {{ vars.payment_link }}" })).toBe(true);
    expect(referencesPaymentLink({ template_name: 'sg_nurture_payment', params: ['{{ contact.name }}', '{{ vars.payment_link }}'] })).toBe(true);
    expect(referencesPaymentLink({ text: 'Thanks {{ contact.name }}' })).toBe(false);
    expect(referencesPaymentLink({ text: '{{ vars.payment_link_note }}' })).toBe(false);
  });
});

describe('claimPaymentLink', () => {
  it('a reminder step (payment nudge) is never blocked and claims nothing', async () => {
    const db = { from: () => { throw new Error('must not touch the database'); } } as never;
    const r = await claimPaymentLink(db, { accountId: 'a', contactId: 'c', journeyId: 'j', nodeId: 'pay_nudge1', config: { reminder: true, text: '{{ vars.payment_link }}' } });
    expect(r).toBeNull();
  });
});
