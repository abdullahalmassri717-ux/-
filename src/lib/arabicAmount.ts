/**
 * Writes an amount of money in Arabic words, as on a receipt voucher (سند قبض):
 * 1250.5 ILS → «فقط ألف ومئتان وخمسون شيكلاً وخمسون أغورة لا غير».
 * The currency's word forms come from CURRENCY_WORDS by currency code; an unknown
 * code falls back to the currency's own name from settings, used as is.
 */

type Gender = 'm' | 'f';
interface NounForms {
  gender: Gender;
  one: string; // شيكل (with 1, 100+, 1000…)
  two: string; // شيكلان
  few: string; // شواكل (3–10)
  many: string; // شيكلاً (11–99)
}
interface CurrencyWords {
  major: NounForms;
  minor: NounForms | null;
  /** Minor units per major unit. */
  per: number;
}

export const CURRENCY_WORDS: Record<string, CurrencyWords> = {
  ILS: {
    major: { gender: 'm', one: 'شيكل', two: 'شيكلان', few: 'شواكل', many: 'شيكلاً' },
    minor: { gender: 'f', one: 'أغورة', two: 'أغورتان', few: 'أغورات', many: 'أغورة' },
    per: 100,
  },
  USD: {
    major: { gender: 'm', one: 'دولار', two: 'دولاران', few: 'دولارات', many: 'دولاراً' },
    minor: { gender: 'm', one: 'سنت', two: 'سنتان', few: 'سنتات', many: 'سنتاً' },
    per: 100,
  },
  JOD: {
    major: { gender: 'm', one: 'دينار', two: 'ديناران', few: 'دنانير', many: 'ديناراً' },
    minor: { gender: 'm', one: 'فلس', two: 'فلسان', few: 'فلوس', many: 'فلساً' },
    per: 1000,
  },
};

// Number words for a counted noun of the given gender (Arabic number agreement:
// 3–10 take the opposite gender of the noun).
const ONES_M = ['', 'واحد', 'اثنان', 'ثلاثة', 'أربعة', 'خمسة', 'ستة', 'سبعة', 'ثمانية', 'تسعة'];
const ONES_F = ['', 'واحدة', 'اثنتان', 'ثلاث', 'أربع', 'خمس', 'ست', 'سبع', 'ثماني', 'تسع'];
const TENS = ['', 'عشرة', 'عشرون', 'ثلاثون', 'أربعون', 'خمسون', 'ستون', 'سبعون', 'ثمانون', 'تسعون'];
const HUNDREDS = ['', 'مئة', 'مئتان', 'ثلاثمئة', 'أربعمئة', 'خمسمئة', 'ستمئة', 'سبعمئة', 'ثمانمئة', 'تسعمئة'];

/** 1–99 for a noun of gender g. */
function below100(n: number, g: Gender): string {
  const ones = g === 'm' ? ONES_M : ONES_F;
  if (n < 10) return ones[n];
  if (n === 10) return g === 'm' ? 'عشرة' : 'عشر';
  if (n < 20) {
    const u = n - 10;
    if (u === 1) return g === 'm' ? 'أحد عشر' : 'إحدى عشرة';
    if (u === 2) return g === 'm' ? 'اثنا عشر' : 'اثنتا عشرة';
    return `${ones[u]} ${g === 'm' ? 'عشر' : 'عشرة'}`;
  }
  const t = Math.floor(n / 10);
  const u = n % 10;
  if (!u) return TENS[t];
  const unit = u === 1 ? (g === 'm' ? 'واحد' : 'إحدى') : ones[u];
  return `${unit} و${TENS[t]}`;
}

/** 1–999 for a noun of gender g. */
function below1000(n: number, g: Gender): string {
  const h = Math.floor(n / 100);
  const r = n % 100;
  const parts: string[] = [];
  if (h) parts.push(HUNDREDS[h]);
  if (r) parts.push(below100(r, g));
  return parts.join(' و');
}

/** Form of a counted noun after the number n. */
function nounFor(n: number, f: NounForms): string {
  const r = n % 100;
  if (n >= 3 && r >= 3 && r <= 10) return f.few;
  if (r >= 11 && r <= 99) return f.many;
  return f.one;
}

const SCALES: { value: number; forms: NounForms }[] = [
  { value: 1e9, forms: { gender: 'm', one: 'مليار', two: 'ملياران', few: 'مليارات', many: 'ملياراً' } },
  { value: 1e6, forms: { gender: 'm', one: 'مليون', two: 'مليونان', few: 'ملايين', many: 'مليوناً' } },
  { value: 1e3, forms: { gender: 'm', one: 'ألف', two: 'ألفان', few: 'آلاف', many: 'ألفاً' } },
];

/** A whole number with its counted noun: (1250, شيكل) → «ألف ومئتان وخمسون شيكلاً». */
export function countWords(n: number, noun: NounForms): string {
  n = Math.floor(Math.abs(n));
  if (n === 0) return `صفر ${noun.one}`;
  if (n === 1) return `${noun.one} ${noun.gender === 'm' ? 'واحد' : 'واحدة'}`;
  if (n === 2) return noun.two;
  const parts: string[] = [];
  let rest = n;
  for (const s of SCALES) {
    const k = Math.floor(rest / s.value);
    rest %= s.value;
    if (!k) continue;
    if (k === 1) parts.push(s.forms.one);
    else if (k === 2) parts.push(s.forms.two);
    // «خمسة عشر ألفاً ومئة» but «خمسة عشر ألف شيكل» (nothing after it).
    else parts.push(`${below1000(k, 'm')} ${nounFor(k, s.forms) === s.forms.many && !rest ? s.forms.one : nounFor(k, s.forms)}`);
  }
  if (rest) parts.push(below1000(rest, noun.gender));
  // A dual right before the noun drops its ن: «مئتا شيكل»، «ألفا شيكل».
  const last = parts.length - 1;
  parts[last] = parts[last].replace(/(مئت|ألف|مليون|مليار)ان$/, '$1ا');
  return `${parts.join(' و')} ${nounFor(n, noun)}`;
}

/** «فقط … لا غير». `fallbackName` is the currency's name from settings, for codes we have no word forms for. */
export function amountInWords(amount: number, currencyCode: string, fallbackName = ''): string {
  const c = CURRENCY_WORDS[currencyCode.toUpperCase()];
  const value = Math.abs(Number(amount) || 0);
  if (!c) {
    const plain: NounForms = { gender: 'm', one: fallbackName, two: fallbackName, few: fallbackName, many: fallbackName };
    const whole = Math.round(value * 100) / 100;
    const text = countWords(Math.floor(whole), plain).trim();
    const cents = Math.round((whole - Math.floor(whole)) * 100);
    return `فقط ${text}${cents ? ` و${cents}/100` : ''} لا غير`;
  }
  const total = Math.round(value * c.per);
  const major = Math.floor(total / c.per);
  const minor = total % c.per;
  const parts: string[] = [];
  if (major || !minor) parts.push(countWords(major, c.major));
  if (minor && c.minor) parts.push(countWords(minor, c.minor));
  return `فقط ${parts.join(' و')} لا غير`;
}
