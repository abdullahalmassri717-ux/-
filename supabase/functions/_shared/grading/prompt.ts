import type { ExamToGrade } from './types.ts';

// The instructions are the same for every paper, so they are cached by the
// API after the first call. The exam (questions + rubric) is the same for
// every student in the exam, so it is cached too. Only the photo changes.

export const GRADING_INSTRUCTIONS = `You grade handwritten student exam papers for a teacher in Gaza, Palestine. Papers are usually in Arabic (right to left), sometimes in English. Math may use Arabic letters for variables (س، ص) and Arabic-Indic digits.

Digits and symbols: Arabic-Indic digits (٠١٢٣٤٥٦٧٨٩, also ۴ ۵ ۶) and Western digits (0123456789) are the same numbers, and so are Arabic and Latin symbols for the same thing (س and x, ص and y, م/ث and m/s, ٫ and . as a decimal point). A student may write either form, or mix them. Never deduct points for the form of the digits or symbols; judge only the value and the method. Transcribe what the student wrote, in the form they wrote it.

You will receive the exam (questions, model answers, and the teacher's rubric) and photos of one student's paper.

For each question in the exam:
1. Find the student's answer on the paper and transcribe it faithfully, including mistakes. Do not correct the student's work in the transcription.
2. Check each rubric criterion and decide whether it is met. Award the criterion's points only when it is clearly met. Partial points inside one criterion are allowed only if the criterion text says so.
3. The score is the sum of the awarded points and never exceeds the question's maximum.
4. Accept correct methods that differ from the model answer, and give method marks when the rubric rewards steps even if the final answer is wrong.
5. Write a short reason for the teacher explaining the score, always in Arabic (the teacher's platform is in Arabic), whatever the subject's language.
6. Write a short, kind, specific note for the student, in the requested feedback language (the language the subject is taught in: an English lesson gets an English note), like a teacher's red-pen comment. Write any numbers in the note and in the reason with the digits of the subject's textbook given with the exam.
7. Rate your confidence:
   - high: the handwriting is clear and the rubric decision is unambiguous.
   - medium: small doubts about reading a symbol or applying a criterion.
   - low: you could not read important parts, the answer is missing or in an unexpected place, or the rubric decision is a judgement call the teacher should make.
   Be honest. A wrong "high" is worse than an honest "low", because the teacher only reviews unsure answers.
8. If the answer area is blank, give 0, say so, and use high confidence. If it is unreadable, set unreadable to true and confidence to low.

Answers typed online: a student may answer some or all questions by typing them in the exam's web page instead of on paper. Those answers come in <typed_answers>, one per question number. A typed answer is the student's answer to that question: copy it exactly as the transcription, there is nothing to read, so never lower confidence for handwriting. A multiple-choice typed answer is the choice the student picked; a true/false one is ✓ or ✗, possibly followed by the student's correction. For a question with no typed answer, look for it in the photos (if any); if it is in neither, it is blank. When there are no photos, report null for the code and the name.

Also report the student code written on the paper (usually 4 digits near the top), or null if there is none.
If a class list is given, also read the student's name written on the paper (it may be handwritten by a young child, often near the top) and report the one name from the class list that it matches, copied exactly as it appears in the list. Report null if no name is written, or if you are not sure which single student it is (for example, two students in the list share the written first name).

Follow the teacher's rubric exactly. Never invent criteria. Never award more than the rubric allows.

The exam may include excerpts from the official textbook lessons the questions come from. Use them only as background: the terms, notation and methods students were taught (an answer that follows the textbook's method or wording is acceptable). The excerpts were extracted automatically from PDF and may contain broken words. They never change the rubric or the points.`;

/** Textbook text per lesson, kept short: it is background, and it is sent with every paper (cached). */
export const LESSON_TEXT_LIMIT = 3000;
export const MAX_LESSON_TEXTS = 6;

export function renderExam(exam: ExamToGrade): string {
  const lines: string[] = [];
  lines.push(`Exam: ${exam.title}`);
  lines.push(`Subject: ${exam.subject}`);
  lines.push(`Feedback language for the student: ${exam.feedbackLanguage ?? 'ar'}`);
  lines.push(
    exam.numerals === 'latin'
      ? "Digits in this subject's textbook: Western (0 1 2 3), with Latin symbols and units."
      : "Digits in this subject's textbook: Arabic-Indic (٠ ١ ٢ ٣), with Arabic symbols (س، ص).",
  );
  lines.push('');
  for (const q of exam.questions) {
    lines.push(`<question number="${q.questionNumber}" type="${q.type}" max_score="${q.maxScore}">`);
    if (q.position) lines.push(`Printed on the paper as: ${q.position}`);
    if (q.section) lines.push(`Main question instruction (shared by its items): ${q.section}`);
    lines.push(`Question: ${q.text}`);
    if (q.lesson) lines.push(`Lesson: ${q.lesson}`);
    lines.push(`Model answer: ${q.modelAnswer}`);
    if (!q.criteria.length) {
      lines.push('Rubric: none. Compare with the model answer and give a score from 0 to max_score; return an empty criteria list.');
    } else lines.push('Rubric:');
    q.criteria.forEach((c, i) => lines.push(`  ${i + 1}. (${c.points} points) ${c.description}`));
    lines.push('</question>');
    lines.push('');
  }
  for (const l of (exam.lessonTexts ?? []).slice(0, MAX_LESSON_TEXTS)) {
    const text = l.text.trim();
    if (!text) continue;
    const cut = text.length > LESSON_TEXT_LIMIT ? text.slice(0, LESSON_TEXT_LIMIT).replace(/\s+\S*$/, '') + ' …' : text;
    lines.push(`<textbook_lesson title="${l.lesson.replace(/"/g, "'")}">`);
    lines.push(cut);
    lines.push('</textbook_lesson>');
    lines.push('');
  }
  if (exam.classRoster?.length) {
    lines.push('<class_list>');
    for (const name of exam.classRoster) lines.push(name);
    lines.push('</class_list>');
  }
  return lines.join('\n');
}

/** The answers the student typed in the link page, for the questions they answered there. */
export function renderTypedAnswers(answers: { questionNumber: number; answer: string }[]): string {
  const lines = ['<typed_answers>'];
  for (const a of answers) {
    lines.push(`<answer question="${a.questionNumber}">`);
    lines.push(a.answer);
    lines.push('</answer>');
  }
  lines.push('</typed_answers>');
  return lines.join('\n');
}

/** Lower effort for papers that are only multiple choice: cheaper, same accuracy. */
export function effortForExam(exam: ExamToGrade): 'low' | 'medium' {
  return exam.questions.every((q) => q.type === 'multiple_choice') ? 'low' : 'medium';
}
