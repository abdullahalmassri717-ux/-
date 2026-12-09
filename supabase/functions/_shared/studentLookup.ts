// «نسيت رمزي؟» on the student link: a student types their full name (first
// name and family name at least) and gets their 4-digit code, only when exactly
// one student of that link's class has that name, and only the first time
// (owner's rule, 2026-12-09; see students.code_known_at). The wrong-try limit
// on the link stops guessing.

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
}

/**
 * The one student whose first name is the typed first name and whose full name
 * holds every other typed word (so «أحمد المصري» finds «أحمد محمود المصري»).
 * At least two words are needed. Null when none, or when two students fit.
 */
export function findStudent<T extends RosterStudent>(roster: T[], name: string): T | null {
  const typed = nameWords(name);
  if (typed.length < 2) return null;
  const hits = roster.filter((s) => {
    const real = nameWords(s.full_name);
    return real[0] === typed[0] && typed.slice(1).every((w) => real.includes(w));
  });
  const unique = new Map(hits.map((s) => [s.id, s]));
  return unique.size === 1 ? [...unique.values()][0] : null;
}
