// Pricing math. Prices are in dollars (0.25 = 25¢). Pure functions; tested by tests/lib.test.mjs.

// Standard normal CDF (Abramowitz & Stegun 26.2.17, error < 1e-6).
export function Phi(x) {
  const t = 1 / (1 + 0.2316419 * Math.abs(x));
  const p = 0.3989423 * Math.exp((-x * x) / 2) * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
  return x > 0 ? 1 - p : p;
}

export const fee = (p, theta) => theta * p * (1 - p); // per contract

// The close is the average of the last 60s of the index, so from tau seconds out its variance
// equals tau-40 seconds of random walk (tau >= 60), or tau^3/10800 inside the final minute.
export const effSeconds = (tau) => (tau >= 60 ? tau - 40 : tau ** 3 / 10800);

// Distance to the line in standard deviations of the close. In the final minute the part of the
// average already printed (lockedAvg) is fixed and only the rest still moves.
export function zScore({ S, K, sigma, tau, lockedAvg = null }) {
  const center = tau < 60 && lockedAvg != null ? ((60 - tau) * lockedAvg + tau * S) / 60 : S;
  return Math.log(center / K) / (sigma * Math.sqrt(Math.max(effSeconds(tau), 1e-6)));
}

export const fairUp = (args) => Phi(zScore(args));

// A fairly priced contract is a martingale ending at 0 or 1, so it trades up to X before the close
// with probability price / X (it can't reach $1 without passing X).
export const touchChance = (p, X) => Math.min(1, p / X);

// Win rate a buy-at-entry, sell-at-X round trip needs to break even (theta = 0 for limit orders).
// A miss is counted as a total loss, which is what holding a losing side to the close costs.
export const breakEven = (entry, X, theta) => (entry + fee(entry, theta)) / (X - fee(X, theta));

// Per-second volatility from evenly spaced prices (oldest first) `stepS` seconds apart: stdev of log returns / sqrt(step).
export function sigmaFrom(prices, stepS = 60) {
  const r = [];
  for (let i = 1; i < prices.length; i++) if (prices[i] > 0 && prices[i - 1] > 0) r.push(Math.log(prices[i] / prices[i - 1]));
  if (r.length < 20) return null;
  const m = r.reduce((s, x) => s + x, 0) / r.length;
  return Math.sqrt(r.reduce((s, x) => s + (x - m) ** 2, 0) / r.length / stepS);
}
