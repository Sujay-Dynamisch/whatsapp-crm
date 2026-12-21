import { describe, expect, it } from 'vitest';
import type { MessageTemplate } from '@/types';
import { templateAsFreeMessage } from './free-form';

const row = (o: Partial<MessageTemplate>): MessageTemplate =>
  ({ id: 't', user_id: 'u', name: 'n', category: 'Utility', body_text: 'Hi {{1}}, see you {{2}}', ...o }) as MessageTemplate;
const QR = (...t: string[]) => t.map((text) => ({ type: 'QUICK_REPLY' as const, text }));

describe('templateAsFreeMessage', () => {
  it('no buttons → text with the header in bold and the values filled in', () => {
    expect(templateAsFreeMessage(row({ header_type: 'text', header_content: 'Reminder', footer_text: 'Team' }), ['Asha', 'today'])).toEqual({
      kind: 'text',
      text: '*Reminder*\n\nHi Asha, see you today\n\n_Team_',
    });
  });
  it('1–3 quick replies → buttons; 4+ → a list; same titles', () => {
    expect(templateAsFreeMessage(row({ buttons: QR('A', 'B', 'C') }), ['x', 'y'])).toMatchObject({ kind: 'buttons', buttons: ['A', 'B', 'C'], body: 'Hi x, see you y' });
    expect(templateAsFreeMessage(row({ buttons: QR('A', 'B', 'C', 'D') }), ['x', 'y'])).toMatchObject({ kind: 'list', buttons: ['A', 'B', 'C', 'D'] });
  });
  it('cannot look the same → null (send the template)', () => {
    expect(templateAsFreeMessage(row({ header_type: 'image' }), ['x', 'y'])).toBeNull();
    expect(templateAsFreeMessage(row({ header_type: 'text', header_content: 'Hi {{1}}' }), ['x', 'y'])).toBeNull();
    expect(templateAsFreeMessage(row({ buttons: [{ type: 'URL', text: 'Open', url: 'https://x' }] }), ['x', 'y'])).toBeNull();
    expect(templateAsFreeMessage(row({ template_type: 'carousel' }), ['x', 'y'])).toBeNull();
    expect(templateAsFreeMessage(row({ buttons: QR('Want to see testimonials') }), ['x', 'y'])).toBeNull(); // 24 chars: too long for a button
    expect(templateAsFreeMessage(row({ buttons: QR('Want to see testimonials', 'B', 'C', 'D') }), ['x', 'y'])).toMatchObject({ kind: 'list' }); // fine for a list row
    expect(templateAsFreeMessage(row({}), ['x'])).toBeNull(); // {{2}} missing
    expect(templateAsFreeMessage(null, [])).toBeNull();
  });
});
