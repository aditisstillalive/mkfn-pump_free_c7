// Bonding-curve arithmetic for marking positions: what a sell of `tokens` would pay now, after the
// curve's fees, and the real SOL a curve holds in SOL units. The engine fills on the reserves two
// slots later; these numbers are only for the desk's own exit and exposure decisions.

export const LAMPORTS = 1_000_000_000n;
export const BPS = 10_000n;

/** Protocol + creator fee bps the engine falls back to when a trade reports none. */
export const FALLBACK_FEE_BPS = 125n;

export interface Reserves {
  virtual_token_reserves: bigint;
  virtual_quote_reserves: bigint;
  real_quote_reserves: bigint;
}

/** SOL out for selling `tokens` into the curve now, curve fees taken, before tx fees. */
export function sellValue(r: Reserves, tokens: bigint, feeBps: bigint = FALLBACK_FEE_BPS): bigint {
  if (tokens <= 0n || r.virtual_token_reserves <= 0n) return 0n;
  let gross = (r.virtual_quote_reserves * tokens) / (r.virtual_token_reserves + tokens);
  if (gross > r.real_quote_reserves) gross = r.real_quote_reserves;
  return gross - (gross * feeBps) / BPS;
}

/** Lamports as a float SOL amount (for gates and logs only, never for order sizes). */
export function sol(lamports: bigint): number {
  return Number(lamports) / 1e9;
}

/** A float SOL amount as lamports. */
export function lamports(solAmount: number): bigint {
  return BigInt(Math.round(solAmount * 1e9));
}
