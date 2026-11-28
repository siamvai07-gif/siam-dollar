import { describe, expect, it } from 'vitest';
import { quoteDeposit } from './finance';

describe('quoteDeposit', () => {
  it('converts whole BDT to USD cents using the configured rate', () => {
    expect(quoteDeposit(500, 125, 0)).toEqual({ grossCents: 400, feeCents: 0, netCents: 400 });
  });

  it('uses the same floor rounding for fees as the database ledger function', () => {
    expect(quoteDeposit(500, 125, 150)).toEqual({ grossCents: 400, feeCents: 6, netCents: 394 });
  });

  it('floors fractional USD cents rather than rounding customer credits up', () => {
    expect(quoteDeposit(501, 125, 0)).toEqual({ grossCents: 400, feeCents: 0, netCents: 400 });
  });

  it('supports the database rate precision without floating-point fee drift', () => {
    expect(quoteDeposit(1_000, 123.4567, 125)).toEqual({ grossCents: 810, feeCents: 10, netCents: 800 });
  });

  it('rejects invalid inputs and fee settings', () => {
    expect(quoteDeposit(0, 125, 0)).toBeNull();
    expect(quoteDeposit(1.5, 125, 0)).toBeNull();
    expect(quoteDeposit(100, null, 0)).toBeNull();
    expect(quoteDeposit(100, 125, 5001)).toBeNull();
  });
});
