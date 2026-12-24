import { describe, expect, it } from 'vitest';

import { fillGeneralTemplate, pickGeneralTemplate } from './general-template';

const general = {
  name: 'sg_general_update',
  language: 'en_US',
  category: 'Utility',
  header_type: null,
  body_text: 'Hi {{1}},\n\nThis is an update:\n\n{{2}}\n\nReply to this message.',
  buttons: [{ type: 'QUICK_REPLY', text: 'Okay, got it' }],
};

describe('pickGeneralTemplate', () => {
  it('picks the general one, not another with two slots', () => {
    const other = { ...general, name: 'sg_registration_status' };
    expect(pickGeneralTemplate([other, general])?.name).toBe('sg_general_update');
    expect(pickGeneralTemplate([other])).toBeNull();
  });

  it('skips templates that need more than a name and a text', () => {
    expect(pickGeneralTemplate([{ ...general, body_text: 'Hi {{1}}' }])).toBeNull();
    expect(pickGeneralTemplate([{ ...general, body_text: 'Hi {{1}}, {{2}} {{3}}' }])).toBeNull();
    expect(pickGeneralTemplate([{ ...general, body_text: '{{1}} and {{2}}' }])).toBeNull();
    expect(pickGeneralTemplate([{ ...general, header_type: 'image' }])).toBeNull();
    expect(pickGeneralTemplate([{ ...general, buttons: [{ type: 'URL', url: 'https://x.co/{{1}}' }] }])).toBeNull();
  });
});

describe('fillGeneralTemplate', () => {
  const t = pickGeneralTemplate([general])!;

  it('shows what the lead gets, without a second greeting', () => {
    const r = fillGeneralTemplate(t, 'Sujay Khedekar', 'Hi! Hope you’re doing well.\nHow can I help?');
    expect(r.params).toEqual(['Sujay Khedekar', 'Hope you’re doing well. How can I help?']);
    expect(r.preview).toBe('Hi Sujay Khedekar,\n\nThis is an update:\n\nHope you’re doing well. How can I help?\n\nReply to this message.');
    expect(fillGeneralTemplate(t, 'Sujay Khedekar', 'Hello Sujay, the class is at 8').params[1]).toBe('The class is at 8');
  });

  it('keeps short or odd texts and leads without a name', () => {
    expect(fillGeneralTemplate(t, null, 'Hi!').params).toEqual(['there', 'Hi!']);
    expect(fillGeneralTemplate(t, 'A (B', 'High time to join').params).toEqual(['A (B', 'High time to join']);
    expect(fillGeneralTemplate(t, 'Ravi', 'Costs $1 & $&').preview).toContain('Costs $1 & $&');
  });
});
