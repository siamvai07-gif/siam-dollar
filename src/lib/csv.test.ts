import { describe, expect, it } from 'vitest';
import { escapeCsvCell } from './csv';

describe('escapeCsvCell', () => {
  it('quotes cells and doubles embedded quotes', () => {
    expect(escapeCsvCell('Siam "Dollar"')).toBe('"Siam ""Dollar"""');
  });

  it.each(['=1+1', '+SUM(A1:A2)', '-2.50', '@SUM(A1)', '\t=HYPERLINK("https://example.test")', '  =cmd|'])('neutralizes formula-like values: %s', (value) => {
    const cell = escapeCsvCell(value);
    expect(cell.startsWith('"\'')).toBe(true);
  });

  it('keeps ordinary values and nulls as quoted text', () => {
    expect(escapeCsvCell('approved deposit')).toBe('"approved deposit"');
    expect(escapeCsvCell(null)).toBe('""');
  });
});
