/**
 * Number boxes: what may be typed, and when a value is not finished yet.
 * Phone keyboards only SUGGEST digits (keyboardType); a laptop keyboard or a paste can type
 * anything, so every number box cleans what it gets. The real checks stay where they were
 * (screens on Save, and the database), these only stop obvious mistakes while typing.
 */
export type NumericKind = 'money' | 'signed-money' | 'quantity' | 'integer' | 'phone';

const DECIMALS: Record<'money' | 'signed-money' | 'quantity', number> = { 'money': 2, 'signed-money': 2, 'quantity': 3 };
const WHOLE_DIGITS: Record<'money' | 'signed-money' | 'quantity', number> = { 'money': 8, 'signed-money': 8, 'quantity': 6 };
/** Same ceiling as money.ts MAX_PAISE: ₹1 crore for any single amount. */
export const MAX_RUPEES = 1_00_00_000;

/** Keep only what this kind of box may contain ("₹1,200.505" -> "1200.50", "12abc" -> "12"). */
export function cleanNumericInput(kind: NumericKind, raw: string): string {
  const text = raw ?? '';
  if (kind === 'phone') {
    const plus = /^\s*\+/.test(text);
    const rest = text.replace(/[^\d\s-]/g, '').replace(/\s{2,}/g, ' ').replace(/-{2,}/g, '-').replace(/^[\s-]+/, '');
    const out = (plus ? '+' : '') + rest;
    // no more digits than a phone number can have: 10, or 0 + 10, or +91 + 10
    const cap = plus ? 12 : rest.startsWith('0') ? 11 : 10;
    let digits = 0;
    for (let i = 0; i < out.length; i++) if (/\d/.test(out[i]!) && ++digits === cap) return out.slice(0, i + 1);
    return out;
  }
  if (kind === 'integer') return text.replace(/\D/g, '');
  const negative = kind === 'signed-money' && /^\s*[-−–]/.test(text);
  const kept = text.replace(/[^\d.]/g, '');
  const dot = kept.indexOf('.');
  let whole = dot === -1 ? kept : kept.slice(0, dot);
  let frac = dot === -1 ? '' : kept.slice(dot + 1).replace(/\./g, '');
  whole = whole.slice(0, WHOLE_DIGITS[kind]);
  frac = frac.slice(0, DECIMALS[kind]);
  return (negative ? '-' : '') + whole + (dot === -1 ? '' : '.' + frac);
}

export type NumericProblem = 'unfinished' | 'range' | 'too-large' | 'phone' | null;

/**
 * Indian phone numbers: 10 digits (mobile, or landline with its area code), optionally
 * written with a leading 0 or +91. Spaces and dashes are fine: "98200 12345", "+91 98200-12345", "022 2345 6789".
 */
export function isValidPhone(raw: string): boolean {
  const v = (raw ?? '').trim();
  if (!/^\+?[\d\s-]{1,30}$/.test(v)) return false;
  const digits = v.replace(/\D/g, '');
  const national = v.startsWith('+') ? (digits.startsWith('91') ? digits.slice(2) : '') : digits.startsWith('0') ? digits.slice(1) : digits;
  return /^[1-9]\d{9}$/.test(national);
}

/** Longest email address there can be (RFC 5321). */
export const MAX_EMAIL_LENGTH = 254;
/** name@domain.tld: one @, a dot in the domain, letters after the last dot. Bounded: no slow regex. */
export function isValidEmail(raw: string): boolean {
  const v = (raw ?? '').trim();
  return v.length <= MAX_EMAIL_LENGTH
    && /^[A-Za-z0-9._%+'-]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63}){0,8}\.[A-Za-z]{2,24}$/.test(v);
}

/** Longest text each kind of number box needs (stops pasting a paragraph into a number box). */
export const NUMERIC_MAX_LENGTH: Record<NumericKind, number> = { 'money': 12, 'signed-money': 13, 'quantity': 11, 'integer': 9, 'phone': 16 };

/** Why a cleaned value can't be used yet (shown under the box while typing). Empty = no problem. */
export function numericInputProblem(kind: NumericKind, value: string, range?: { min?: number; max?: number }): NumericProblem {
  const v = (value ?? '').trim();
  if (v === '') return null;
  if (kind === 'phone') return isValidPhone(v) ? null : 'phone';
  if (kind !== 'integer' && (/^-?\.?$/.test(v) || v.endsWith('.'))) return 'unfinished';
  const n = Number(v);
  if (!Number.isFinite(n)) return 'unfinished';
  if (kind !== 'integer' && kind !== 'quantity' && Math.abs(n) > MAX_RUPEES) return 'too-large';
  if (range && ((range.min !== undefined && n < range.min) || (range.max !== undefined && n > range.max))) return 'range';
  return null;
}
