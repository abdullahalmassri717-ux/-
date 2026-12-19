// «امتحان لهذا الدرس» in «وين وصلنا» opens the exam generator locked to one
// group, one subject and the chosen lesson(s). The scope lives in the tab's
// session so a page reload keeps it; any other navigation clears it.

export interface ExamScope {
  groupId: string;
  subjectId: string;
  lessonIds: string[];
  /** «واجب لهذا الدرس» opens the generator on homework. */
  kind?: 'exam' | 'homework';
}

const KEY = 'daqa.examScope';

export function setExamScope(scope: ExamScope | null) {
  try {
    if (scope) sessionStorage.setItem(KEY, JSON.stringify(scope));
    else sessionStorage.removeItem(KEY);
  } catch {
    // Private mode: the generator just opens unscoped.
  }
}

export function getExamScope(): ExamScope | null {
  try {
    const raw = sessionStorage.getItem(KEY);
    const s = raw ? (JSON.parse(raw) as ExamScope) : null;
    return s && s.groupId && Array.isArray(s.lessonIds) && s.lessonIds.length ? s : null;
  } catch {
    return null;
  }
}

// «لعبة لهذا الدرس» in «وين وصلنا» opens the games screen with a new game
// for that group and lesson (same idea as the exam scope, its own key).
const GAME_KEY = 'daqa.gameScope';

export function setGameScope(scope: ExamScope | null) {
  try {
    if (scope) sessionStorage.setItem(GAME_KEY, JSON.stringify(scope));
    else sessionStorage.removeItem(GAME_KEY);
  } catch {
    // Private mode: the games screen just opens without a lesson.
  }
}

/** Reads the scope once (it is cleared, so going back to the screen later starts fresh). */
export function takeGameScope(): ExamScope | null {
  try {
    const raw = sessionStorage.getItem(GAME_KEY);
    sessionStorage.removeItem(GAME_KEY);
    const s = raw ? (JSON.parse(raw) as ExamScope) : null;
    return s && s.groupId && Array.isArray(s.lessonIds) && s.lessonIds.length ? s : null;
  } catch {
    return null;
  }
}
