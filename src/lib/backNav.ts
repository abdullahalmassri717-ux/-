import { ScreenId } from '../types';
import { pathForScreen, roleForPath, screenForPath } from '../routes';

// The clear «رجوع» button at the top of every inner page (see BackBar).
// It goes back to the page the person really came from. When there is no such
// page inside the app (the page was opened from a link, a notification, or the
// home-screen app was just started), it goes up to the page this one belongs to.

// Page names, as the menu shows them.
const TITLES: Partial<Record<ScreenId, string>> = {
  B1: 'الرئيسية',
  B2: 'الطلاب والمجموعات',
  B3: 'ملف الطالب',
  B4: 'الامتحانات والواجبات',
  B5: 'إعدادات الامتحان',
  B6: 'طباعة أوراق الإجابة',
  B7: 'رفع الأوراق',
  B8: 'مراجعة التصحيح',
  B9: 'نتائج الامتحان',
  B10: 'تقارير الأهالي',
  B11: 'الاشتراك والفواتير',
  B12: 'الورقة المصححة',
  B13: 'أسئلة الامتحان',
  B14: 'وين وصلنا',
  B15: 'تشخيص طلابي',
  SUPPORT: 'الدعم الفني',
  C_HUB: 'أدوات الذكاء الاصطناعي',
  C1: 'توليد امتحان',
  C2: 'التمارين العلاجية',
  C3: 'بنك الأسئلة',
  C4: 'أدوات الذكاء الاصطناعي',
  C5: 'تحويل امتحان قديم',
  C6: 'المراجعة سؤالاً سؤالاً',
  C7: 'خطة الدراسة',
  C8: 'الطلاب المعرّضون للتعثر',
  C9: 'ردود الأهالي',
  C_FILES: 'إدارة المصادر',
  C10: 'الألعاب التعليمية',
  D1: 'لوحة المدرسة',
  D2: 'المعلمون والصفوف',
  D3: 'تقرير المدرسة',
  D4: 'مقارنة المعلمين',
  E1: 'لوحة الإشراف',
  E2: 'العملاء والفواتير',
  E3: 'جودة التصحيح',
  E4: 'المناهج والكتب',
  E5: 'الدعم الفني',
  E6: 'الصفحة التعريفية',
  E7: 'طاقم الإدارة',
  E8: 'متابعة العملاء',
};

// Inside the school area a few pages carry the school's own names.
const SCHOOL_TITLES: Partial<Record<ScreenId, string>> = {
  B2: 'الطلاب والصفوف',
  B8: 'جودة التصحيح',
  B11: 'عقد واشتراك المدرسة',
};

// The page each page belongs to, used when there is no earlier page to return to.
const PARENT: Partial<Record<ScreenId, ScreenId>> = {
  B2: 'B1',
  B3: 'B2',
  B4: 'B1',
  B5: 'B4',
  B6: 'B4',
  B7: 'B4',
  B8: 'B4',
  B9: 'B4',
  B10: 'B9',
  B11: 'B1',
  B12: 'B8',
  B13: 'B4',
  B14: 'B1',
  B15: 'B1',
  SUPPORT: 'B1',
  C_HUB: 'B1',
  C1: 'C_HUB',
  C2: 'C_HUB',
  C3: 'C_HUB',
  C4: 'C_HUB',
  C5: 'C_HUB',
  C6: 'B8',
  C7: 'C_HUB',
  C8: 'C_HUB',
  C9: 'C_HUB',
  C_FILES: 'B1',
  C10: 'B1',
  D2: 'D1',
  D3: 'D1',
  D4: 'D1',
  E2: 'E1',
  E3: 'E1',
  E4: 'E1',
  E5: 'E1',
  E6: 'E1',
  E7: 'E1',
  E8: 'E1',
};

// The start page of each area has nothing to go back to.
const HOME_SCREENS = new Set<ScreenId>(['B1', 'D1', 'E1']);

const isAccountArea = (path: string) => {
  const role = roleForPath(path);
  return role === 'teacher' || role === 'school_principal' || role === 'platform_admin';
};

export function titleForPath(path: string): string {
  const screen = screenForPath(path);
  const inSchool = roleForPath(path) === 'school_principal';
  if (inSchool && screen === 'B1') return 'لوحة المدرسة';
  return (inSchool && SCHOOL_TITLES[screen]) || TITLES[screen] || 'الصفحة السابقة';
}

/** Whether this address gets the back button. */
export function hasBackButton(path: string): boolean {
  return isAccountArea(path) && !HOME_SCREENS.has(screenForPath(path));
}

/** The page above this one, in the same area. */
export function parentPathFor(path: string): string {
  const role = roleForPath(path);
  const screen = screenForPath(path);
  const fallback: ScreenId = role === 'platform_admin' ? 'E1' : role === 'school_principal' ? 'D1' : 'B1';
  return pathForScreen(PARENT[screen] ?? fallback, role === 'school_principal');
}

// ---- The pages visited in this tab, by their place in the browser history ----

const KEY = 'daqa.visited';

const historyIndex = (): number => {
  const idx = (window.history.state as { idx?: unknown } | null)?.idx;
  return typeof idx === 'number' ? idx : 0;
};

const readVisited = (): string[] => {
  try {
    const raw = sessionStorage.getItem(KEY);
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
};

/** Call on every change of address. A new page drops the pages that were "forward". */
export function recordVisit(fullPath: string, isNewPage: boolean): void {
  const idx = historyIndex();
  let list = readVisited();
  if (isNewPage) list = list.slice(0, idx);
  list[idx] = fullPath;
  try {
    sessionStorage.setItem(KEY, JSON.stringify(list));
  } catch {
    // Private browsing: the button then always goes up to the page above.
  }
}

/** The page just before this one in the app, if it is a page of the account area. */
export function previousInAppPath(): string | null {
  const idx = historyIndex();
  if (idx <= 0) return null;
  const prev = readVisited()[idx - 1];
  if (typeof prev !== 'string') return null;
  const prevPath = prev.split(/[?#]/)[0];
  return isAccountArea(prevPath) ? prev : null;
}
