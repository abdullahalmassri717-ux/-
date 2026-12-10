import { test, expect } from '@playwright/test';

// Tapping an exam card opens its questions; the teacher can edit and save them.
test('exam card opens the questions page and edits save', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/app/assignments');
  const card = page.getByTitle('عرض أسئلة الامتحان').first();
  await card.click();
  await expect(page).toHaveURL(/\/app\/assignments\/questions$/);
  await expect(page.getByRole('button', { name: 'تعديل الأسئلة' })).toBeVisible();
  const before = await page.locator('div[data-item]').count();
  await page.getByRole('button', { name: 'تعديل الأسئلة' }).click();
  await page.getByRole('button', { name: 'إضافة سؤال رئيسي جديد' }).click();
  await page.locator('textarea[placeholder="اكتب نص السؤال كما في الورقة"]').last().fill('سؤال جديد للتجربة');
  await page.getByRole('button', { name: 'حفظ' }).click();
  await expect(page.getByText('سؤال جديد للتجربة')).toBeVisible();
  await expect(page.locator('div[data-item]')).toHaveCount(before + 1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.screenshot({ path: 'test-results/exam-questions.png', fullPage: true });
});

// The questions are shown as the paper prints them: a main question with its
// instruction once, and its items under it; the instruction is edited once.
test('exam questions are grouped into main questions like the printed paper', async ({ page }) => {
  await page.setViewportSize({ width: 820, height: 1180 }); // iPad
  await page.goto('/app/ai-tools/generate-exam');
  await page.getByPlaceholder('مثلاً 20').fill('11');
  await page.getByRole('button', { name: /ولّد الأسئلة/ }).click();
  await expect(page.getByText('السؤال الأول:')).toBeVisible();
  await page.getByRole('button', { name: 'أنشئ الامتحان من هذه الأسئلة' }).click();
  await expect(page).toHaveURL(/\/app\/assignments\/new$/);
  // One instruction box per main question, not one per item.
  const boxes = page.getByLabel(/تعليمات السؤال/);
  await expect(boxes).toHaveCount(2); // the demo exam: 2 multiple choice + 3 written items
  const mains = 2;
  await expect(page.getByText(/^البند \d$/)).toHaveCount(5);
  await boxes.nth(1).fill('احسب ما يلي:\nقُذف جسم بزاوية 45° مع الأفقي.');
  await expect(boxes).toHaveCount(mains);
  await expect(boxes.nth(1)).toHaveValue('احسب ما يلي:\nقُذف جسم بزاوية 45° مع الأفقي.');
  const items = await page.getByText(/^البند \d$/).count();
  await page.getByRole('button', { name: 'إضافة بند لهذا السؤال' }).nth(1).click();
  await expect(page.getByText(/^البند \d$/)).toHaveCount(items + 1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(820);
});
