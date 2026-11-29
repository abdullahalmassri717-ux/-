// The language a subject is taught in, as in its textbook. This is curriculum
// data (subjects.language), set per subject by the platform admin, never by
// subject names in code. Most subjects are taught in Arabic; the English
// subject is taught in English, a French subject in French, and so on.
//
// The AI writes questions, model answers, marking criteria and the student's
// notes in this language. What the teacher reads about the AI's work (reasons,
// checks) stays in Arabic, like the rest of the platform.
//
// Plain TypeScript (no Deno APIs), so the same code runs anywhere.

export type SubjectLanguage = string;

/** Languages the admin can pick for a subject. Codes are ISO 639-1. */
export const SUBJECT_LANGUAGES: Record<string, { ar: string; en: string }> = {
  ar: { ar: 'العربية', en: 'Arabic' },
  en: { ar: 'الإنجليزية', en: 'English' },
  fr: { ar: 'الفرنسية', en: 'French' },
  he: { ar: 'العبرية', en: 'Hebrew' },
  de: { ar: 'الألمانية', en: 'German' },
  es: { ar: 'الإسبانية', en: 'Spanish' },
  tr: { ar: 'التركية', en: 'Turkish' },
};

export function asLanguage(v: unknown): SubjectLanguage {
  return typeof v === 'string' && v in SUBJECT_LANGUAGES ? v : 'ar';
}

/** One instruction for the model: which language the exam content is written in. */
export function languageInstruction(lang: SubjectLanguage): string {
  if (lang === 'ar') {
    return 'لغة المحتوى: اكتب الأسئلة ونماذج الإجابة ومعايير التصحيح بالعربية الفصحى البسيطة المناسبة لعمر الطلاب، كما في كتاب المادة.';
  }
  const name = SUBJECT_LANGUAGES[lang] ?? SUBJECT_LANGUAGES.en;
  return [
    `لغة المحتوى: هذه المادة تُدرّس باللغة ${name.ar} وكتابها مكتوب بها. اكتب نص كل سؤال ونموذج إجابته ومعايير تصحيحه باللغة ${name.ar} فقط، بمستوى مناسب لطلاب هذا الصف وبنفس كلمات وتراكيب الدروس المعطاة.`,
    'لا تكتب الأسئلة بالعربية ولا تترجمها. العربية تُستخدم فقط إذا كان السؤال نفسه يطلب ترجمة من العربية أو إليها.',
    `Content language: this subject is taught in ${name.en}. Write every question, model answer and marking criterion in ${name.en}, as in the textbook.`,
  ].join('\n');
}

/** The default marking criterion, in the subject's language. */
export function fullAnswerCriterion(lang: SubjectLanguage): string {
  return lang === 'en' ? 'Complete correct answer' : lang === 'fr' ? 'Réponse complète et correcte' : 'الإجابة الصحيحة الكاملة';
}
