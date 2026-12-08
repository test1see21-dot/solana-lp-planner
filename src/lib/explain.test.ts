import { describe, it, expect } from 'vitest';
import { explainPlan, verdict, toFaDigits } from './explain';

const base = { pair: 'SOL / USDC', dex: 'Orca', depositUsd: 1000, days: 30 };

describe('explain this plan', () => {
  it('verdict follows the stated rules', () => {
    expect(verdict({ ...base, risk: { overall: 'red', flags: [] } })).toBe('avoid');
    expect(verdict({ ...base, risk: { overall: 'amber', flags: [] } })).toBe('caution');
    expect(verdict({ ...base, risk: { overall: 'green', flags: [] }, mc: { p5: -0.1, p50: -0.01, p95: 0.1, probLoss: 0.4, probUnderHodl: 0.5, days: 30 } })).toBe('caution');
    expect(verdict({ ...base, risk: { overall: 'green', flags: [] }, mc: { p5: -0.1, p50: 0.01, p95: 0.1, probLoss: 0.4, probUnderHodl: 0.5, days: 30 } })).toBe('reasonable');
  });
  it('uses the numbers it is given, in English', () => {
    const r = explainPlan({ ...base, feeApr7: 0.2, bt: { feesUsd: 12.5, ilUsd: -20, pnlVsHodlUsd: -7.5, pnlVsDepositUsd: 30, maxDrawdown: -0.05, days: 30 } });
    const t = r.lines.join(' ');
    expect(t).toContain('$1,000');
    expect(t).toContain('20.0%');
    expect(t).toContain('fees were $12.50 and impermanent loss was −$20.00, so fees did not cover');
    expect(t).toContain('behind by $7.50');
  });
  it('renders Persian with Persian digits', () => {
    expect(toFaDigits('12.5%')).toBe('۱۲٫۵%');
    const r = explainPlan({ ...base, grave: { scanned: 60, dead: 9 } }, 'fa');
    const t = r.lines.join(' ');
    expect(t).toContain('۶۰');
    expect(t).toContain('۹');
    expect(t).not.toMatch(/[0-9]/);
  });
  it('is deterministic', () => {
    const i = { ...base, mc: { p5: -0.1, p50: 0.01, p95: 0.1, probLoss: 0.4, probUnderHodl: 0.5, days: 30 } };
    expect(explainPlan(i)).toEqual(explainPlan(i));
  });
});

describe('explain: concentration and rounding', () => {
  it('explains the full-range APR in a concentrated pool', () => {
    const t = explainPlan({ ...base, feeApr7: 1.2, poolEff: 12 }).lines.join(' ');
    expect(t).toContain('12.0× more concentrated');
    expect(t).toContain('only about 10.0% a year');
  });
  it('never prints a negative zero', () => {
    const t = explainPlan({ ...base, mc: { p5: -0.1, p50: -0.0004, p95: 0.1, probLoss: 0.5, probUnderHodl: 0.2, days: 30 } }).lines.join(' ');
    expect(t).toContain('median outcome is 0.0%');
  });
});
