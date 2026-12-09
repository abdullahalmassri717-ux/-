import { expect, test } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { expectNoHorizontalScroll, open, toast, watchErrors } from './helpers';

// PDF papers and Excel student lists are accepted, not only photos and CSV.
const fixture = (name: string) => fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));

test('a student sends a two-page PDF and gets two pages', async ({ page }) => {
  const errors = watchErrors(page);
  await open(page, '/s/demo');
  await page.getByPlaceholder('••••').fill('1042');
  // The code opens the exam; photos of a paper can still be sent.
  await expect(page.getByText(/^أهلاً/).first()).toBeVisible({ timeout: 10_000 });
  // The second picker is "photos or PDF" (the first one opens the camera).
  await page.locator('input[type=file]').nth(1).setInputFiles(fixture('two-pages.pdf'));
  await expect(page.getByText('الصفحة 2').first()).toBeVisible({ timeout: 15_000 });
  const send = page.getByRole('button', { name: 'إرسال للمدرّس' }).first();
  await expect(send).toBeEnabled();
  await send.click();
  await expect(page.getByText(/وصلت|تم استلام|شكراً/).first()).toBeVisible({ timeout: 10_000 });
  expect(errors).toEqual([]);
});

test('teacher scans an old exam from a PDF', async ({ page }) => {
  const errors = watchErrors(page);
  await open(page, '/app/ai-tools/convert-exam');
  await page.locator('input[type=file]').first().setInputFiles(fixture('two-pages.pdf'));
  await expect(page.getByRole('button', { name: 'حذف الصفحة 2' })).toBeAttached({ timeout: 15_000 });
  expect(errors).toEqual([]);
});

test('teacher imports students from an Excel file', async ({ page }) => {
  const errors = watchErrors(page);
  await open(page, '/app/groups');
  await page.getByRole('button', { name: 'استيراد قائمة طلاب' }).click();
  await page.locator('input[type=file][accept*=".xlsx"]').setInputFiles(fixture('students.xlsx'));
  await expect(page.getByText('جاهز لاستيراد 2 طالباً')).toBeVisible();
  await page.getByRole('button', { name: 'بدء الاستيراد' }).click();
  await expect(toast(page, /تم استيراد 2 طالباً|تمت إضافة 2/)).toBeVisible();
  expect(errors).toEqual([]);
});

test('an Excel file with stage and grade columns makes one group per class in one click', async ({ page }) => {
  const errors = watchErrors(page);
  await open(page, '/app/groups');
  await page.getByRole('button', { name: 'استيراد قائمة طلاب' }).click();
  await page.locator('input[type=file][accept*=".xlsx"]').setInputFiles(fixture('students-by-class.xlsx'));
  await expect(page.getByText('ملفك مقسّم على 2 صفوف')).toBeVisible();
  await page.getByRole('button', { name: 'أنشئ المجموعات واستورد 3 طالب' }).click();
  await expect(toast(page, /أنشأنا 2 مجموعة وأضفنا 3 طالباً/)).toBeVisible();
  await expect(page.getByRole('button', { name: /المرحلة الرابعة – الصف السابع/ }).first()).toBeVisible();
  expect(errors).toEqual([]);
});

test('a grade written as a number (9) and sections 1–4 make one class per section, after a preview', async ({ page }) => {
  const errors = watchErrors(page);
  await open(page, '/school/classes');
  await page.getByRole('button', { name: 'استيراد قائمة طلاب' }).click();
  await page.locator('input[type=file][accept*=".xlsx"]').setInputFiles(fixture('students-grade-number.xlsx'));
  // The preview shows each column and the first students as they will be saved.
  await expect(page.getByLabel('محتوى العمود 2')).toHaveValue('grade');
  await expect(page.getByLabel('محتوى العمود 3')).toHaveValue('section');
  await expect(page.getByText('الصف التاسع – شعبة 1').first()).toBeVisible();
  await expect(page.getByText('0599100201')).toBeVisible();
  await expect(page.getByText('ملفك مقسّم على 3 صفوف')).toBeVisible();
  await page.getByRole('button', { name: 'أنشئ المجموعات واستورد 4 طالب' }).click();
  await expect(toast(page, /أنشأنا 3 مجموعة وأضفنا 4 طالباً/)).toBeVisible();
  expect(errors).toEqual([]);
});

test('a file split by class can still go into existing groups one class at a time', async ({ page }) => {
  const errors = watchErrors(page);
  await open(page, '/app/groups');
  await page.getByRole('button', { name: 'استيراد قائمة طلاب' }).click();
  await page.locator('input[type=file][accept*=".xlsx"]').setInputFiles(fixture('students-by-class.xlsx'));
  await page.getByRole('button', { name: 'أو اختر بنفسك مجموعة موجودة لكل صف' }).click();
  await expect(page.getByText('ملفك فيه 2 صفوف')).toBeVisible();
  await expect(page.getByText('جاهز لاستيراد 2 طالباً')).toBeVisible();
  await page.locator('select').filter({ hasText: 'اختر المجموعة' }).selectOption({ index: 1 });
  await page.getByRole('button', { name: 'بدء الاستيراد' }).click();
  await expect(toast(page, /تم استيراد 2 طالباً/)).toBeVisible();
  await expect(page.getByText('جاهز لاستيراد 1 طالباً')).toBeVisible();
  expect(errors).toEqual([]);
});

test('a school imports students by class, then gives a teacher a class and subject', async ({ page }) => {
  const errors = watchErrors(page);
  await open(page, '/school/classes');
  await page.getByRole('button', { name: 'استيراد قائمة طلاب' }).click();
  await page.locator('input[type=file][accept*=".xlsx"]').setInputFiles(fixture('students-by-class.xlsx'));
  // A school picks no subject here: teachers and subjects come later.
  await expect(page.getByText('شو المواد اللي بتدرّسها')).toHaveCount(0);
  await page.getByRole('button', { name: 'أنشئ المجموعات واستورد 3 طالب' }).click();
  await expect(toast(page, /أنشأنا 2 مجموعة وأضفنا 3 طالباً/)).toBeVisible();

  // Demo data lives in memory, so move through the app instead of reloading.
  await page.evaluate(() => {
    history.pushState({}, '', '/school/teachers');
    dispatchEvent(new PopStateEvent('popstate'));
  });
  await page.getByRole('button', { name: 'الصفوف', exact: true }).first().click();
  await page.locator('label', { hasText: /^المرحلة الثالثة – الصف السادس\s*\(1 طالب\)$/ }).locator('input').check();
  await page.locator('select').filter({ hasText: 'اختر المادة' }).selectOption({ index: 1 });
  await page.getByRole('button', { name: 'أسند', exact: true }).click();
  await expect(toast(page, /أسندنا «المرحلة الثالثة – الصف السادس – /)).toBeVisible();
  await expect(page.locator('label', { hasText: 'المرحلة الثالثة – الصف السادس – ' }).locator('input')).toBeChecked();
  expect(errors).toEqual([]);
});

test('a school gives a teacher several classes with one subject in one press', async ({ page }) => {
  const errors = watchErrors(page);
  await open(page, '/school/classes');
  await page.getByRole('button', { name: 'استيراد قائمة طلاب' }).click();
  await page.locator('input[type=file][accept*=".xlsx"]').setInputFiles(fixture('students-two-sections.xlsx'));
  await page.getByRole('button', { name: 'أنشئ المجموعات واستورد 2 طالب' }).click();
  await expect(toast(page, /أنشأنا 2 مجموعة/)).toBeVisible();
  await page.evaluate(() => {
    history.pushState({}, '', '/school/teachers');
    dispatchEvent(new PopStateEvent('popstate'));
  });
  await page.getByRole('button', { name: 'الصفوف', exact: true }).first().click();
  // Two sections of the same grade, ticked together.
  await page.locator('label', { hasText: /^شعبة 1/ }).locator('input').check();
  await page.locator('label', { hasText: /^شعبة 2/ }).locator('input').check();
  await page.locator('select').filter({ hasText: 'اختر المادة' }).selectOption({ index: 1 });
  await expectNoHorizontalScroll(page);
  await page.getByRole('button', { name: 'أسند 2 صفوف' }).click();
  await expect(toast(page, /أسندنا 2 صفوف/)).toBeVisible();
  await expect(page.locator('label', { hasText: /^شعبة 1 – الصف السادس – / }).locator('input')).toBeChecked();
  await expect(page.locator('label', { hasText: /^شعبة 2 – الصف السادس – / }).locator('input')).toBeChecked();
  expect(errors).toEqual([]);
});

// Student lists in any format: old Excel, Word, PDF, LibreOffice, text lines, and a photo read by the AI.
for (const c of [
  { file: 'students-old.xls', classes: 'صف واحد', count: 2, sample: 'نور حسام بدر' },
  { file: 'students-list.docx', classes: '2 صفوف', count: 3, sample: 'سلمى فادي حجازي', dupes: true },
  { file: 'students-list.pdf', classes: '2 صفوف', count: 3, sample: 'هبة ناصر الزين', dupes: true },
  { file: 'students-lines.txt', classes: 'صف واحد', count: 2, sample: 'جنى محمود ياسين' },
  { file: 'students-sheets.ods', classes: '2 صفوف', count: 303, sample: 'أحمد محمد علي حسن' },
  { file: 'students-rtl.pdf', classes: 'صف واحد', count: 3, sample: 'عبد الرحمن محمد يوسف أبو شمالة', aiOffer: true },
  { file: 'students-web-export.xls', classes: 'صف واحد', count: 3, sample: 'تسنيم أحمد خليل الحلو' },
  { file: 'class-list-photo.jpg', classes: 'صف واحد', count: 3, sample: 'يوسف أحمد الشامي', ai: true },
]) {
  test(`a student list from ${c.file} is read and previewed before saving`, async ({ page }) => {
    const errors = watchErrors(page);
    await open(page, '/app/groups');
    await page.getByRole('button', { name: 'استيراد قائمة طلاب' }).click();
    await page.locator('input[type=file][accept*=".docx"]').setInputFiles(fixture(c.file));
    await expect(page.getByText(`ملفك مقسّم على ${c.classes} (${c.count} طالب)`)).toBeVisible({ timeout: 20_000 });
    if (c.classes === 'صف واحد') await expect(page.getByText(/^الصف /).first()).toBeVisible();
    await expect(page.getByText(c.sample).first()).toBeVisible();
    if (c.ai) await expect(page.getByText(/الذكاء الاصطناعي قرأ الأسماء/)).toBeVisible();
    if (c.aiOffer) await expect(page.getByRole('button', { name: /الذكاء الاصطناعي يقرأ/ })).toBeVisible();
    if (c.dupes) await expect(page.getByText('1 اسم مكرّر بالملف، حسبناه مرة وحدة.')).toBeVisible();
    await expect(page.getByText('توقيع')).toHaveCount(0);
    await expectNoHorizontalScroll(page);
    await page.getByRole('button', { name: `أنشئ المجموعات واستورد ${c.count} طالب` }).click();
    await expect(toast(page, new RegExp(`وأضفنا ${c.count} طالباً`))).toBeVisible({ timeout: 20_000 });
    expect(errors).toEqual([]);
  });
}

test('a PDF list whose letters come out wrong can be read again by the AI', async ({ page }) => {
  const errors = watchErrors(page);
  await open(page, '/app/groups');
  await page.getByRole('button', { name: 'استيراد قائمة طلاب' }).click();
  await page.locator('input[type=file][accept*=".docx"]').setInputFiles(fixture('students-rtl.pdf'));
  await page.getByRole('button', { name: /الذكاء الاصطناعي يقرأ/ }).click();
  await expect(page.getByText(/الذكاء الاصطناعي قرأ الأسماء/)).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText('يوسف أحمد الشامي').first()).toBeVisible();
  expect(errors).toEqual([]);
});
