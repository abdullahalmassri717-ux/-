// The assistant's guide: every screen it can link to really exists, and the
// instructions keep it on the platform.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GUIDE_SCREENS, assistantSystemPrompt, screensForArea } from '../../supabase/functions/_shared/platformGuide.ts';
import { SCREEN_PATHS } from '../../src/routes.ts';

test('every guide screen is a real screen', () => {
  for (const s of GUIDE_SCREENS) assert.ok(s.id in SCREEN_PATHS, `${s.id} has no address`);
});

test('each area only lists its own screens', () => {
  const teacher = screensForArea('teacher').map((s) => s.id);
  assert.ok(teacher.includes('B7'));
  assert.ok(!teacher.includes('E1'));
  assert.ok(!teacher.includes('D2'));
  const school = screensForArea('school').map((s) => s.id);
  assert.ok(school.includes('D2'));
  assert.ok(!school.includes('E2'));
});

test('the instructions refuse off-topic use and name the current screen', () => {
  const p = assistantSystemPrompt('teacher', 'B7');
  assert.match(p, /ممنوع/);
  assert.match(p, /على شاشة «رفع وتصوير الأوراق»/);
  assert.match(p, /\(#B7\)/);
  assert.doesNotMatch(assistantSystemPrompt('teacher'), /إدارة المناهج/);
});
