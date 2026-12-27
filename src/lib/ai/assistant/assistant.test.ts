import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/ai/generate', () => ({ generateReply: vi.fn() }));

import { extractJson, parsePlan } from './assistant';
import { ToolInputError, dayBound, isTool, rowLimit } from './tools';
import { toCsv } from '@/components/agents/playground/data-table-card';

describe('extractJson / parsePlan', () => {
  it('reads a fenced JSON plan with tool calls', () => {
    const p = parsePlan('```json\n{"ask":null,"calls":[{"tool":"callers","args":{}}],"text":"","suggestions":["Paid this week?"]}\n```');
    expect(p.calls).toEqual([{ tool: 'callers', args: {} }]);
    expect(p.suggestions).toEqual(['Paid this week?']);
  });

  it('a question wins over tool calls', () => {
    const p = parsePlan('{"ask":{"question":"Which caller?","options":["Purvi","Shreyas"]},"calls":[{"tool":"leads"}]}');
    expect(p.ask).toEqual({ question: 'Which caller?', options: ['Purvi', 'Shreyas'] });
    expect(p.calls).toEqual([]);
  });

  it('plain text (no JSON) becomes the answer', () => {
    expect(parsePlan('Hello there').text).toBe('Hello there');
    expect(extractJson('not json {oops')).toBeNull();
  });

  it('caps tool calls at 3', () => {
    const calls = Array.from({ length: 6 }, () => ({ tool: 'summary' }));
    expect(parsePlan(JSON.stringify({ calls })).calls).toHaveLength(3);
  });
});

describe('tools helpers', () => {
  it('turns a local day into the right instant (IST)', () => {
    expect(dayBound('2026-12-01', -330)).toBe('2026-11-30T18:30:00.000Z');
    expect(dayBound('2026-12-01', -330, true)).toBe('2026-12-01T18:30:00.000Z');
    expect(dayBound(undefined, -330)).toBeUndefined();
    expect(dayBound('1 Dec 2026', -330)).toBe('2026-11-30T18:30:00.000Z');
    expect(() => dayBound('soon', -330)).toThrow(ToolInputError);
  });

  it('limits rows', () => {
    expect(rowLimit(undefined)).toBe(500);
    expect(rowLimit(99999)).toBe(5000);
    expect(rowLimit(20)).toBe(20);
  });

  it('only knows its own tools', () => {
    expect(isTool('leads')).toBe(true);
    expect(isTool('toString')).toBe(false);
    expect(isTool('drop_table')).toBe(false);
  });
});

describe('toCsv', () => {
  it('quotes and blocks spreadsheet formulas', () => {
    const csv = toCsv({
      title: 'x',
      total: 1,
      columns: [
        { key: 'a', label: 'Name' },
        { key: 'b', label: 'Note' },
      ],
      rows: [{ a: 'Sharma, Ravi', b: '=HYPERLINK("x")' }],
    });
    expect(csv).toBe('Name,Note\r\n"Sharma, Ravi","\'=HYPERLINK(""x"")"');
  });
});
