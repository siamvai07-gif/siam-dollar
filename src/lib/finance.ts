export type DepositQuote = {
  grossCents: number;
  feeCents: number;
  netCents: number;
};

/** Integer arithmetic mirrors the database's BDT/USD fee calculation. */
export function quoteDeposit(amountBdt: number, bdtPerUsd: number | null | undefined, feeBps: number): DepositQuote | null {
  if (!Number.isSafeInteger(amountBdt) || amountBdt <= 0) return null;
  if (typeof bdtPerUsd !== 'number' || !Number.isFinite(bdtPerUsd) || bdtPerUsd <= 0) return null;
  if (!Number.isInteger(feeBps) || feeBps < 0 || feeBps > 5000) return null;

  const rateTenThousandths = BigInt(Math.round(bdtPerUsd * 10_000));
  if (rateTenThousandths <= 0n) return null;

  const gross = (BigInt(amountBdt) * 1_000_000n) / rateTenThousandths;
  const fee = (gross * BigInt(feeBps)) / 10_000n;
  const net = gross - fee;
  if (gross > BigInt(Number.MAX_SAFE_INTEGER) || fee > BigInt(Number.MAX_SAFE_INTEGER) || net > BigInt(Number.MAX_SAFE_INTEGER)) return null;

  return { grossCents: Number(gross), feeCents: Number(fee), netCents: Number(net) };
}
