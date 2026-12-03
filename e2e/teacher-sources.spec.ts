import { test, expect } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { expectNoHorizontalScroll, watchErrors } from './helpers';

const fixture = (name: string) => fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));

// «إدارة المصادر»: the home page button opens the add form, the teacher adds a
// Word file and a pasted note, and sees them offered on the exam generator.
test('teacher adds sources and they show on exam generation', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto('/app');
  await page.getByRole('button', { name: 'إضافة مصادر' }).click();
  await expect(page).toHaveURL(/\/app\/sources$/);
  await expect(page.getByRole('heading', { name: 'إدارة المصادر' })).toBeVisible();
  // The add form is already open.
  await expect(page.getByRole('heading', { name: 'إضافة مصدر للذكاء الاصطناعي' })).toBeVisible();
  // Word file: read in the browser, text shown for review before saving.
  await page.locator('input[type=file]').setInputFiles(fixture('worksheet.docx'));
  await expect(page.locator('textarea')).toHaveValue(/Write the past form of: go, eat, play\./);
  await expect(page.locator('textarea')).toHaveValue(/ورقة عمل الأستاذ/);
  await expect(page.locator('input[placeholder="مثال: ملخص الوحدة الأولى"]')).toHaveValue('worksheet');
  await page.getByRole('button', { name: 'ورقة عمل' }).click();
  await page.getByRole('button', { name: 'حفظ المصدر' }).click();
  await expect(page.getByRole('heading', { name: 'worksheet' })).toBeVisible();

  // Pasted text.
  await page.getByRole('button', { name: 'إضافة مصدر' }).first().click();
  await page.getByRole('button', { name: 'كتابة أو لصق نص' }).click();
  await page.locator('input[placeholder="مثال: ملخص الوحدة الأولى"]').fill('ملاحظاتي على الوحدة');
  await page.locator('textarea').fill('أركّز في امتحاناتي على أسئلة التطبيق والمسائل الحياتية.');
  await page.getByRole('button', { name: 'حفظ المصدر' }).click();
  await expect(page.getByRole('heading', { name: 'ملاحظاتي على الوحدة' })).toBeVisible();
  await expectNoHorizontalScroll(page);
  await page.screenshot({ path: `test-results/teacher-sources-${test.info().project.name}.png`, fullPage: true });

  // Photos go to the AI reader (demo answer) and come back as editable text.
  await page.getByRole('button', { name: 'إضافة مصدر' }).first().click();
  await page.locator('input[type=file]').setInputFiles(fixture('two-pages.pdf'));
  await expect(page.locator('textarea')).toHaveValue(/نص تجريبي/, { timeout: 20000 });
  await page.getByRole('button', { name: 'إلغاء' }).click();

  // Delete takes two taps.
  const card = page.locator('div.rounded-2xl', { has: page.getByRole('heading', { name: 'ملاحظاتي على الوحدة' }) }).last();
  await card.getByTitle('حذف').click();
  await card.getByRole('button', { name: 'تأكيد الحذف' }).click();
  await expect(page.getByRole('heading', { name: 'ملاحظاتي على الوحدة' })).toHaveCount(0);

  // The exam generator lists the remaining source (same page session: demo data lives in memory).
  await page.getByRole('button', { name: 'توليد امتحان بالاعتماد عليها' }).click();
  await expect(page).toHaveURL(/generate-exam/);
  await expect(page.getByText('مصادرك التي يعتمد عليها الذكاء')).toBeVisible();
  await expect(page.getByText('worksheet', { exact: true })).toBeVisible();
  await expectNoHorizontalScroll(page);
  expect(errors).toEqual([]);
});

// Several files at once: each file is its own source, photos picked together are
// one source, a bad file fails alone and can be removed, and the rest are saved.
test('teacher adds several files in one go', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto('/app/sources');
  await page.getByRole('button', { name: /مصادري/ }).click();
  await page.getByRole('button', { name: 'إضافة مصدر' }).first().click();
  await page.locator('input[type=file]').setInputFiles([
    fixture('worksheet.docx'),
    fixture('two-pages.pdf'),
    fixture('class-list-photo.jpg'),
    fixture('students-old.xls'),
  ]);
  const titles = page.locator('input[aria-label="عنوان المصدر"]');
  await expect(titles).toHaveCount(4);
  await expect(titles.nth(0)).toHaveValue('worksheet');
  await expect(titles.nth(1)).toHaveValue('two pages');
  // The old .xls fails on its own with a clear message.
  await expect(page.getByText('هذه صيغة قديمة')).toBeVisible();
  await expect(page.getByRole('button', { name: 'حفظ 3 مصادر' })).toBeEnabled({ timeout: 30000 });
  await titles.nth(0).fill('ورقة عمل الماضي');
  // More files can be added (iPhone picks photos and files separately).
  await page.locator('input[type=file]').setInputFiles(fixture('students-lines.txt'));
  await expect(titles).toHaveCount(5);
  await expect(page.getByRole('button', { name: 'حفظ 4 مصادر' })).toBeEnabled({ timeout: 30000 });
  await page.locator('li', { hasText: 'هذه صيغة قديمة' }).getByTitle('إزالة من القائمة').click();
  await expectNoHorizontalScroll(page);
  await page.screenshot({ path: `test-results/sources-many-${test.info().project.name}.png`, fullPage: true });
  await page.getByRole('button', { name: 'حفظ 4 مصادر' }).click();
  await expect(page.getByRole('heading', { name: 'إضافة مصدر للذكاء الاصطناعي' })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'ورقة عمل الماضي' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'two pages' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'students lines' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'class list photo' })).toBeVisible();
  expect(errors).toEqual([]);
});

// A whole book is read to the end and saved in parts, not cut off.
test('a long book is saved whole, in parts', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto('/app/sources');
  await page.getByRole('button', { name: /مصادري/ }).click();
  await page.getByRole('button', { name: 'إضافة مصدر' }).first().click();
  const book = Array.from({ length: 140 }, (_, i) => `[صفحة ${i + 1}]\n${'Unit text for the whole book. '.repeat(30)}`).join('\n\n');
  await page.locator('input[type=file]').setInputFiles({ name: 'master-book.txt', mimeType: 'text/plain', buffer: Buffer.from(book) });
  await expect(page.getByText(/كتاب طويل: يُحفظ كاملاً في 3 أجزاء/)).toBeVisible();
  await expectNoHorizontalScroll(page);
  await page.getByRole('button', { name: 'حفظ 3 مصادر' }).click();
  await expect(page.getByRole('heading', { name: 'master book (جزء 1 من 3)' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'master book (جزء 3 من 3)' })).toBeVisible();
  // A scanned book is read on the server (it goes on if the teacher leaves the app).
  await page.getByRole('button', { name: 'إضافة مصدر' }).first().click();
  await page.locator('input[type=file]').setInputFiles(fixture('scanned-14-pages.pdf'));
  await expect(page.getByText(/كتاب مصوّر \((14|١٤) صفحة\): بعد الحفظ نرفعه ويقرؤه الخادم/)).toBeVisible({ timeout: 20000 });
  await page.getByRole('button', { name: 'حفظ مصدر واحد' }).click();
  await expect(page.getByText(/يقرؤه الخادم: .* من (14|١٤) صفحة/)).toBeVisible();
  await expectNoHorizontalScroll(page);
  await page.screenshot({ path: `test-results/sources-server-read-${test.info().project.name}.png`, fullPage: true });
  await expect(page.getByRole('heading', { name: 'scanned 14 pages' })).toBeVisible({ timeout: 20000 });
  await expect(page.getByText(/يقرؤه الخادم/)).toHaveCount(0);
  // The exam generator shows the book as one line.
  await page.getByRole('button', { name: 'توليد امتحان بالاعتماد عليها' }).click();
  await expect(page.getByText('(كتاب كامل، 3 أجزاء)')).toBeVisible();
  expect(errors).toEqual([]);
});

// The curriculum books the AI relies on: subjects of the teacher's groups, units,
// lessons, and the text of a lesson.
test('teacher browses the curriculum books', async ({ page }) => {
  const errors = watchErrors(page);
  // The old address still opens the page.
  await page.goto('/app/ai-tools/my-files');
  await expect(page.getByRole('heading', { name: 'إدارة المصادر' })).toBeVisible();
  await page.getByRole('button', { name: /كتب المنهاج/ }).click();
  const book = page.locator('div.rounded-2xl', { has: page.getByText(/وحدة •/) }).first();
  await book.locator('button').first().click();
  await book.locator('button', { hasText: '/' }).first().click();
  await book.locator('button', { has: page.locator('span', { hasText: /نص الكتاب|العنوان والأهداف/ }) }).first().click();
  await expect(page.getByText('نص الدرس الذي يقرؤه الذكاء الاصطناعي')).toBeVisible();
  await expectNoHorizontalScroll(page);
  await page.screenshot({ path: `test-results/curriculum-books-${test.info().project.name}.png`, fullPage: true });
  await page.getByTitle('إغلاق').click();
  expect(errors).toEqual([]);
});

// School owners see the books of their school; teachers' own sources stay private.
test('school owner sees the curriculum books only', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto('/school/sources');
  await expect(page.getByRole('heading', { name: 'إدارة المصادر' })).toBeVisible();
  await expect(page.getByText('المصادر التي يضيفها كل معلم خاصة به وحده')).toBeVisible();
  await expect(page.getByRole('button', { name: /مصادري/ })).toHaveCount(0);
  await expectNoHorizontalScroll(page);
  expect(errors).toEqual([]);
});
