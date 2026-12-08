/**
 * "Explain this plan": a plain-language summary generated deterministically from the numbers on screen
 * (no AI model, no API key). English and Persian. Covered by src/lib/explain.test.ts.
 */
export type Lang = 'en' | 'fa';

export interface ExplainInput {
  pair: string; dex: string; depositUsd: number; days: number;
  feeApr7?: number;                     // average-LP fee APR on 7 d volume
  poolEff?: number | null;              // measured concentration of the pool's active liquidity (null = unknown)
  bt?: { feesUsd: number; ilUsd: number; pnlVsHodlUsd: number; pnlVsDepositUsd: number; maxDrawdown: number; days: number };
  risk?: { overall: 'green' | 'amber' | 'red' | 'grey'; flags: string[] };
  mc?: { p5: number; p50: number; p95: number; probLoss: number; probUnderHodl: number; days: number };
  sweep?: { bestWidth: number; bestMedianVsHodl: number; p10: number; p90: number; timeInRange: number; fullMedianVsHodl: number; upperBound?: boolean };
  grave?: { scanned: number; dead: number };
}

export type Verdict = 'avoid' | 'caution' | 'reasonable';

/** Verdict rules (shown in the UI): red risk → avoid; amber risk, or P(loss) > 50 %, or median MC outcome < 0 → caution. */
export function verdict(i: ExplainInput): Verdict {
  if (i.risk?.overall === 'red') return 'avoid';
  if (i.risk?.overall === 'amber') return 'caution';
  if (i.mc && (i.mc.probLoss > 0.5 || i.mc.p50 < 0)) return 'caution';
  return 'reasonable';
}

const FA_DIGITS = '۰۱۲۳۴۵۶۷۸۹';
export const toFaDigits = (s: string) => s.replace(/[0-9]/g, (d) => FA_DIGITS[Number(d)]).replace(/\./g, '٫');

function usd(x: number, lang: Lang): string {
  const a = Math.abs(x);
  const s = a >= 1e6 ? `$${(a / 1e6).toFixed(2)}M` : a >= 100 ? `$${Math.round(a).toLocaleString('en-US')}` : `$${a.toFixed(2)}`;
  const out = (x < 0 ? '−' : '') + s;
  return lang === 'fa' ? toFaDigits(out) : out;
}
function pct(x: number, lang: Lang, d = 1): string {
  const r = Math.abs(x * 100).toFixed(d);
  const s = `${x < 0 && Number(r) !== 0 ? '−' : ''}${r}%`;
  return lang === 'fa' ? toFaDigits(s) : s;
}
const n = (x: number, lang: Lang) => (lang === 'fa' ? toFaDigits(String(x)) : String(x));

export function explainPlan(i: ExplainInput, lang: Lang = 'en'): { verdict: Verdict; headline: string; lines: string[] } {
  const v = verdict(i);
  const fa = lang === 'fa';
  const lines: string[] = [];
  const headline = fa
    ? { avoid: 'توصیه نمی‌شود: این استخر پرچم قرمز ریسک دارد.', caution: 'با احتیاط: نکات زیر را قبل از ورود بخوانید.', reasonable: 'منطقی به نظر می‌رسد، با فرض‌های زیر.' }[v]
    : { avoid: 'Not recommended: this pool has a red risk flag.', caution: 'Proceed with caution — read the points below first.', reasonable: 'Looks reasonable, under the assumptions below.' }[v];

  lines.push(fa
    ? `شما ${usd(i.depositUsd, lang)} را در استخر ${i.pair} روی ${i.dex} برای ${n(i.days, lang)} روز در نظر گرفته‌اید.`
    : `You are planning ${usd(i.depositUsd, lang)} into the ${i.pair} pool on ${i.dex} for ${i.days} days.`);

  if (i.feeApr7 != null && Number.isFinite(i.feeApr7)) lines.push(fa
    ? `بر اساس حجم ۷ روز گذشته، یک تأمین‌کننده نقدینگی معمولی سالانه حدود ${pct(i.feeApr7, lang)} کارمزد گرفته است.`
    : `Based on the last 7 days of volume, an average LP here earned about ${pct(i.feeApr7, lang)} a year in fees.`);
  if (i.feeApr7 != null && Number.isFinite(i.feeApr7) && i.poolEff && i.poolEff > 1.05) lines.push(fa
    ? `اما نقدینگی فعال این استخر حدود ${n(Number(i.poolEff.toFixed(1)), lang)} برابر متمرکزتر از یک استخر بازه‌کامل است (خوانده‌شده از زنجیره)، پس یک موقعیت بازه‌کامل فقط حدود ${pct(i.feeApr7 / i.poolEff, lang)} سالانه می‌گیرد.`
    : `But this pool's active liquidity is about ${i.poolEff.toFixed(1)}× more concentrated than a full-range pool (read on-chain), so a full-range position earns only about ${pct(i.feeApr7 / i.poolEff, lang)} a year.`);

  if (i.bt) {
    const b = i.bt, covered = b.feesUsd + b.ilUsd >= 0;
    lines.push(fa
      ? `در بک‌تست ${n(Math.round(b.days), lang)} روزه، کارمزدها ${usd(b.feesUsd, lang)} بود و زیان ناپایدار ${usd(b.ilUsd, lang)}؛ یعنی کارمزدها زیان ناپایدار را ${covered ? '' : 'نه '}پوشش دادند.`
      : `In the ${Math.round(b.days)}-day backtest, fees were ${usd(b.feesUsd, lang)} and impermanent loss was ${usd(b.ilUsd, lang)}, so fees ${covered ? 'did' : 'did not'} cover impermanent loss.`);
    lines.push(fa
      ? `نتیجه نسبت به نگه‌داشتن ساده (HODL): ${usd(b.pnlVsHodlUsd, lang)}؛ نسبت به سپرده: ${usd(b.pnlVsDepositUsd, lang)}؛ بیشترین افت: ${pct(b.maxDrawdown, lang)}.`
      : `Versus simply holding the two tokens (HODL) you would be ${b.pnlVsHodlUsd >= 0 ? 'ahead' : 'behind'} by ${usd(Math.abs(b.pnlVsHodlUsd), lang)}; versus your deposit, ${usd(b.pnlVsDepositUsd, lang)}; worst drawdown ${pct(b.maxDrawdown, lang)}.`);
  }

  if (i.mc) {
    const m = i.mc;
    lines.push(fa
      ? `در ${n(1000, lang)} مسیر قیمتی شبیه‌سازی‌شده برای ${n(m.days, lang)} روز آینده، نتیجه میانه ${pct(m.p50, lang)} است (۵٪ بدترین: ${pct(m.p5, lang)}، ۵٪ بهترین: ${pct(m.p95, lang)}). احتمال از دست دادن پول: ${pct(m.probLoss, lang, 0)}؛ احتمال عقب ماندن از HODL: ${pct(m.probUnderHodl, lang, 0)}.`
      : `Across 1,000 simulated ${m.days}-day price paths, the median outcome is ${pct(m.p50, lang)} (worst 5 %: ${pct(m.p5, lang)}, best 5 %: ${pct(m.p95, lang)}). Chance of losing money: ${pct(m.probLoss, lang, 0)}; chance of trailing HODL: ${pct(m.probUnderHodl, lang, 0)}.`);
  }

  if (i.sweep) {
    const s = i.sweep;
    const full = !Number.isFinite(s.bestWidth);
    lines.push(fa
      ? (full ? `بهینه‌ساز بازه، بازه کامل (بدون تمرکز) را بهتر از بازه‌های باریک یافت.` : `بهینه‌ساز بازه: بهترین پهنا حدود ±${pct(s.bestWidth, lang, 0)} بود، با میانه ${pct(s.bestMedianVsHodl, lang)} نسبت به HODL (بازه اطمینان ۱۰ تا ۹۰٪: ${pct(s.p10, lang)} تا ${pct(s.p90, lang)}) و ${pct(s.timeInRange, lang, 0)} زمان داخل بازه. ${s.upperBound ? 'این یک تقریب و سقف خوش‌بینانه است.' : 'این یک تقریب است.'}`)
      : (full ? 'The range optimizer found full range beat every concentrated width over these windows.' : `Range optimizer: the best width was about ±${pct(s.bestWidth, lang, 0)}, median ${pct(s.bestMedianVsHodl, lang)} vs HODL (10–90 % band ${pct(s.p10, lang)} to ${pct(s.p90, lang)}), in range ${pct(s.timeInRange, lang, 0)} of the time. ${s.upperBound ? 'This is an approximation and an optimistic upper bound.' : 'This is an approximation.'}`));
  }

  if (i.risk?.flags.length) lines.push(fa ? `هشدارهای ریسک: ${i.risk.flags.join('؛ ')}.` : `Risk flags: ${i.risk.flags.join('; ')}.`);

  if (i.grave && i.grave.scanned > 0) lines.push(fa
    ? `از ${n(i.grave.scanned, lang)} استخر این جفت که بررسی شد، ${n(i.grave.dead, lang)} استخر مرده، بی‌استفاده یا جعلی‌اند؛ فهرست اصلی فقط بازماندگان را نشان می‌دهد.`
    : `Of ${i.grave.scanned} pools scanned for this pair, ${i.grave.dead} are dead, unused or fake — the main list only shows survivors.`);

  lines.push(fa ? 'این توصیه مالی نیست؛ عملکرد گذشته آینده را پیش‌بینی نمی‌کند.' : 'Not financial advice; past results do not predict future returns.');
  return { verdict: v, headline, lines };
}
