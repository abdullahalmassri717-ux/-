// Phone numbers are stored in international form (E.164), e.g. +970599123456.
// Teachers usually type the local form (0599123456), so we convert it using the
// default country code from settings.

const DEFAULT_COUNTRY_CODE = String(import.meta.env?.VITE_DEFAULT_COUNTRY_CODE ?? '970').replace(/\D/g, '');

/** Converts what the user typed into +<country><number>, or null if it can't be a valid number. */
export function toInternationalPhone(input: string): string | null {
  // Accept Arabic-Indic digits too (٠١٢٣٤٥٦٧٨٩ and ۰۱۲۳۴۵۶۷۸۹).
  const latin = input
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
  const trimmed = latin.trim();
  let digits = trimmed.replace(/\D/g, '');
  if (!digits) return null;

  if (trimmed.startsWith('+')) {
    // already international
  } else if (digits.startsWith('00')) {
    digits = digits.slice(2);
  } else if (digits.startsWith('0')) {
    digits = DEFAULT_COUNTRY_CODE + digits.slice(1);
  } else if (digits.length <= 9) {
    digits = DEFAULT_COUNTRY_CODE + digits;
  }

  // E.164 allows at most 15 digits; a real mobile number has at least 10 with its country code.
  if (digits.length < 10 || digits.length > 15) return null;
  return `+${digits}`;
}

// Palestinian mobiles (Jawwal 059, Ooredoo 056 …) work under both +970 and +972.
// Calls and SMS reach the person either way, but a WhatsApp account is tied to the
// code it was opened with, so we can't know which one it is. We keep the number as
// it was saved, show it locally (059…), and offer WhatsApp on both codes.
const DUAL_CODE = /^(970|972)(5\d{8})$/;

/** +970599123456 or +972599123456 -> 0599123456. Other numbers stay as they are. */
export function localPhone(phone: string | null | undefined): string {
  const p = String(phone ?? '').trim();
  const m = p.replace(/\D/g, '').match(DUAL_CODE);
  return m ? `0${m[2]}` : p;
}

/**
 * The numbers (digits only, as wa.me wants them) to try on WhatsApp: the saved one
 * first, then the same mobile under the other code (972 ↔ 970).
 */
export function whatsappNumbers(phone: string | null | undefined): string[] {
  const raw = String(phone ?? '').trim();
  if (!raw) return [];
  const intl = toInternationalPhone(raw);
  if (!intl) return [];
  const digits = intl.slice(1);
  const m = digits.match(DUAL_CODE);
  if (!m) return [digits];
  const other = m[1] === '970' ? '972' : '970';
  return [digits, `${other}${m[2]}`];
}

/** "970" or "972" from a wa.me number, for button labels. */
export const countryCodeOf = (waNumber: string) => waNumber.slice(0, 3);
