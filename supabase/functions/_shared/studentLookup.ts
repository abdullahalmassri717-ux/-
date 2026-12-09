// «نسيت رمزي؟» on the student link: a student types their name and a phone
// number the teacher saved (theirs or a parent's), and gets their 4-digit code.
// The phone is what proves who they are; the name only tells apart brothers and
// sisters who share one parent's number.

/** The last 9 digits: 0599…, +970599… and +972599… are the same mobile. */
export function phoneKey(input: string | null | undefined): string {
  const digits = String(input ?? '')
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/\D/g, '');
  return digits.length >= 9 ? digits.slice(-9) : '';
}

/** Spaces, hamza forms, taa marbuta, alef maqsura and diacritics don't matter. */
export function nameWords(name: string): string[] {
  return name
    .replace(/[ً-ْـ]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w.replace(/^ال/, ''));
}

export interface RosterStudent {
  id: string;
  full_name: string;
  student_code: string;
  parent_phone: string | null;
  student_phone: string | null;
}

/**
 * The one student whose phone matches, whose first name is the typed first
 * name, and whose full name holds every other typed word (so «أحمد المصري»
 * finds «أحمد محمود المصري»). Null when none, or when it is not clear.
 */
export function findStudent(roster: RosterStudent[], name: string, phone: string): RosterStudent | null {
  const key = phoneKey(phone);
  const typed = nameWords(name);
  if (!key || !typed.length) return null;
  const hits = roster.filter((s) => {
    if (phoneKey(s.parent_phone) !== key && phoneKey(s.student_phone) !== key) return false;
    const real = nameWords(s.full_name);
    return real[0] === typed[0] && typed.slice(1).every((w) => real.includes(w));
  });
  const unique = new Map(hits.map((s) => [s.id, s]));
  return unique.size === 1 ? [...unique.values()][0] : null;
}
