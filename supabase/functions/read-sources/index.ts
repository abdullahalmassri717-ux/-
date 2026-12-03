// Reads a teacher's scanned book (or many photos) on the server, so it goes on
// when the teacher leaves the app or locks the phone.
//
// The browser cuts the book into pieces of 6 pages, uploads them to the private
// bucket source-uploads, makes a row in public.source_read_jobs, then calls:
//   POST { jobId }  with the teacher's sign-in token  → starts (or resumes) it.
// The database calls this every minute with the internal token (x-daqa-cron) to
// go on with books whose reading stopped (each run has a time limit), and to
// clear old files. When every piece is read, the text is saved as the
// teacher's sources (in parts when long), the files are deleted and the
// teacher gets a notification.
import type { SupabaseClient } from '@supabase/supabase-js';
import { adminClient, corsHeaders, env, json, logFunctionError, runInBackground, userClient } from '../_shared/http.ts';
import { billingLock } from '../_shared/billingLock.ts';
import { toBase64 } from '../_shared/gradeSubmission.ts';
import { ClaudeToolModel, EscalatingToolModel, toolConfigFromEnv, type ContentPart } from '../_shared/aiTools/model.ts';
import { readSource } from '../_shared/aiTools/tools.ts';
import { assembleChunks, PART_CHARS, partTitle, splitParts, type ReadChunk } from '../_shared/sourceParts.ts';

const BUCKET = 'source-uploads';
const UUID = /^[0-9a-f-]{36}$/i;
/** Requests to the AI at the same time, for one book. */
const PARALLEL = 3;
/** Stop starting new pieces after this long (the platform ends a run at 150 s). */
const RUN_MS = 100_000;
/** Runs that may fail before the book is marked as failed. */
const MAX_ATTEMPTS = 6;

interface Job {
  id: string;
  organization_id: string;
  user_id: string;
  subject_id: string;
  lesson_ids: string[];
  title: string;
  kind: string;
  file_name: string | null;
  use_in_generation: boolean;
  chunks: ReadChunk[];
  texts: Record<string, string>;
  status: string;
  attempts: number;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
  const admin = adminClient();

  // The database's schedule: go on with stopped books, clear old ones.
  const cron = req.headers.get('x-daqa-cron');
  if (cron) {
    const { data: ok } = await admin.rpc('check_weekly_reports_token', { p_token: cron });
    if (ok !== true) return json({ error: 'Forbidden' }, 403);
    const { data: claimed } = await admin.rpc('claim_source_read_jobs', { p_job: null, p_limit: 2 });
    const ids = (claimed ?? []) as string[];
    runInBackground(Promise.all([...ids.map((id) => runJob(admin, id)), cleanup(admin)]));
    return json({ claimed: ids.length });
  }

  // The teacher: start or resume their own book.
  let jobId = '';
  try {
    jobId = String(((await req.json()) as { jobId?: unknown }).jobId ?? '');
  } catch {
    // handled below
  }
  if (!UUID.test(jobId)) return json({ error: 'الطلب غير صالح.' }, 400);
  const db = userClient(req);
  const { data: auth } = await db.auth.getUser();
  if (!auth.user) return json({ error: 'سجّل الدخول أولاً.' }, 401);
  // Read with the teacher's own permissions: only their own book is found.
  const { data: own } = await db.from('source_read_jobs').select('id, organization_id, status, chunks').eq('id', jobId).maybeSingle();
  const row = own as { id: string; organization_id: string; status: string; chunks: ReadChunk[] } | null;
  if (!row) return json({ error: 'لم نجد هذا الكتاب.' }, 404);
  if (row.status === 'done') return json({ status: 'done' });
  if (!env().ANTHROPIC_API_KEY) return json({ error: 'أدوات الذكاء الاصطناعي غير مفعّلة بعد. أبلغ مدير المنصة.' }, 503);
  const locked = await billingLock(admin, row.organization_id);
  if (locked) return json({ error: locked }, 402);

  if (row.status === 'uploading') {
    // Every piece must be in the bucket before reading starts.
    const missing = await missingFiles(admin, row.chunks);
    if (missing) return json({ error: 'لم يكتمل رفع الملف. أعد المحاولة.' }, 409);
  }
  if (row.status === 'uploading' || row.status === 'failed') {
    await admin.from('source_read_jobs').update({ status: 'queued', error: null, attempts: 0, lease_until: null, updated_at: new Date().toISOString() }).eq('id', jobId);
  }
  const { data: claimed } = await admin.rpc('claim_source_read_jobs', { p_job: jobId, p_limit: 1 });
  if ((claimed as string[] | null)?.length) runInBackground(runJob(admin, jobId));
  return json({ status: 'reading' });
});

async function missingFiles(admin: SupabaseClient, chunks: ReadChunk[]): Promise<boolean> {
  const paths = chunks.flatMap((c) => c.files);
  const folder = paths[0]?.split('/').slice(0, 3).join('/');
  if (!folder) return true;
  const { data } = await admin.storage.from(BUCKET).list(folder, { limit: 1000 });
  const have = new Set((data ?? []).map((f) => `${folder}/${f.name}`));
  return paths.some((p) => !have.has(p));
}

/** Reads the pieces still unread, until done or out of time; the schedule goes on after. */
async function runJob(admin: SupabaseClient, jobId: string): Promise<void> {
  const started = Date.now();
  try {
    const { data } = await admin.from('source_read_jobs').select('*').eq('id', jobId).maybeSingle();
    const job = data as Job | null;
    if (!job || job.status !== 'reading') return;
    // Only this teacher's own files for this book, at most 6 per piece.
    const prefix = `${job.organization_id}/${job.user_id}/${job.id}/`;
    if (!job.chunks.length || job.chunks.length > 60 || job.chunks.some((c) => !c.files.length || c.files.length > 6 || c.files.some((f) => !f.startsWith(prefix) || f.includes('..')))) {
      await admin.from('source_read_jobs').update({ status: 'failed', error: 'الملف المرفوع غير صالح. ارفعه من جديد.', updated_at: new Date().toISOString() }).eq('id', jobId);
      return;
    }
    const config = toolConfigFromEnv(env());
    const model = new EscalatingToolModel(new ClaudeToolModel(env().ANTHROPIC_API_KEY!), config.strongModel);
    const todo = job.chunks.map((_, i) => i).filter((i) => !(String(i) in job.texts));
    let failure: unknown = null;

    const worker = async () => {
      for (;;) {
        if (failure || Date.now() - started > RUN_MS) return;
        const i = todo.shift();
        if (i === undefined) return;
        const chunk = job.chunks[i];
        try {
          const pages: Exclude<ContentPart, { type: 'text' }>[] = [];
          for (const path of chunk.files) {
            const { data: blob, error } = await admin.storage.from(BUCKET).download(path);
            if (error || !blob) throw new Error(`download ${path}: ${error?.message ?? 'missing'}`);
            const b64 = toBase64(new Uint8Array(await blob.arrayBuffer()));
            if (path.endsWith('.pdf')) pages.push({ type: 'document', data: b64, mediaType: 'application/pdf' });
            else pages.push({ type: 'image', data: b64, mediaType: path.endsWith('.png') ? 'image/png' : path.endsWith('.webp') ? 'image/webp' : 'image/jpeg' });
          }
          const result = await readSource(model, config, { pages });
          const usage = [...model.takeFailedUsage(), ...result.usage];
          if (usage.length)
            await admin.from('ai_tool_runs').insert(
              usage.map((u) => ({
                organization_id: job.organization_id, user_id: job.user_id, task: 'read_source_job', model: u.model,
                input_tokens: u.inputTokens, output_tokens: u.outputTokens, cost_usd: u.costUsd, ok: true,
              })),
            );
          const { error } = await admin.rpc('save_source_read_chunk', {
            p_job: job.id, p_index: i, p_text: result.data.readable ? result.data.text : '', p_pages: chunk.pages,
          });
          if (error) throw new Error(error.message);
          job.texts[String(i)] = result.data.readable ? result.data.text : '';
        } catch (e) {
          failure ??= e;
        }
      }
    };
    await Promise.all(Array.from({ length: PARALLEL }, worker));

    // Cancelled by the teacher meanwhile: nothing more to do.
    const { data: still } = await admin.from('source_read_jobs').select('id').eq('id', jobId).maybeSingle();
    if (!still) return;

    if (failure) {
      console.error('read-sources', jobId, failure);
      const attempts = job.attempts + 1;
      const give_up = attempts >= MAX_ATTEMPTS;
      await admin
        .from('source_read_jobs')
        .update({
          status: give_up ? 'failed' : 'reading',
          attempts,
          // Try again a minute later (the schedule picks it up).
          lease_until: new Date(Date.now() + 60_000).toISOString(),
          error: give_up ? 'تعذّرت قراءة بعض الصفحات. اضغط «إعادة المحاولة» ليكمل من حيث توقف.' : null,
          updated_at: new Date().toISOString(),
        })
        .eq('id', jobId);
      if (give_up) await notify(admin, job, false);
      return;
    }
    if (job.chunks.some((_, i) => !(String(i) in job.texts))) {
      // Out of time: free it so the schedule goes on within a minute.
      await admin.from('source_read_jobs').update({ lease_until: new Date().toISOString() }).eq('id', jobId);
      return;
    }
    await finish(admin, job);
  } catch (e) {
    console.error('read-sources', jobId, e);
    await logFunctionError(admin, 'read-sources', e);
    await admin.from('source_read_jobs').update({ lease_until: new Date(Date.now() + 60_000).toISOString() }).eq('id', jobId);
  }
}

/** Saves the book as the teacher's sources, deletes the files, tells the teacher. */
async function finish(admin: SupabaseClient, job: Job): Promise<void> {
  const { text, unread } = assembleChunks(job.chunks, job.texts);
  const parts = splitParts(text, PART_CHARS);
  if (!parts.length) {
    await admin
      .from('source_read_jobs')
      .update({ status: 'failed', error: 'لم نتمكن من قراءة الصفحات. صوّر الكتاب بوضوح أو ارفع نسخة أوضح.', updated_at: new Date().toISOString() })
      .eq('id', job.id);
    await removeFiles(admin, job);
    await notify(admin, job, false);
    return;
  }
  const rows = parts.map((content, i) => ({
    organization_id: job.organization_id,
    user_id: job.user_id,
    subject_id: job.subject_id,
    lesson_ids: job.lesson_ids,
    title: partTitle(job.title, i, parts.length),
    kind: job.kind,
    origin: 'ai_read',
    file_name: job.file_name,
    content,
    use_in_generation: job.use_in_generation,
  }));
  const { data, error } = await admin.from('teacher_sources').insert(rows).select('id');
  if (error) {
    // Usually the sources limit: the text stays here, the teacher deletes old sources and retries.
    await admin
      .from('source_read_jobs')
      .update({
        status: 'failed',
        error: /[؀-ۿ]/.test(error.message) ? error.message : 'تعذّر حفظ الكتاب. اضغط «إعادة المحاولة».',
        updated_at: new Date().toISOString(),
      })
      .eq('id', job.id);
    await notify(admin, job, false);
    return;
  }
  await admin
    .from('source_read_jobs')
    .update({
      status: 'done',
      source_ids: ((data ?? []) as { id: string }[]).map((r) => r.id),
      error: unread ? 'بعض الصفحات لم تُقرأ بوضوح.' : null,
      texts: {},
      lease_until: null,
      updated_at: new Date().toISOString(),
    })
    .eq('id', job.id);
  await removeFiles(admin, job);
  await notify(admin, job, true, parts.length);
}

async function removeFiles(admin: SupabaseClient, job: Pick<Job, 'chunks'>): Promise<void> {
  const paths = job.chunks.flatMap((c) => c.files);
  for (let i = 0; i < paths.length; i += 100) await admin.storage.from(BUCKET).remove(paths.slice(i, i + 100));
}

async function notify(admin: SupabaseClient, job: Job, ok: boolean, parts = 1): Promise<void> {
  await admin.from('notifications').upsert(
    {
      user_id: job.user_id,
      organization_id: job.organization_id,
      kind: ok ? 'source_ready' : 'source_failed',
      title: ok ? `انتهت قراءة «${job.title.slice(0, 80)}»` : `توقفت قراءة «${job.title.slice(0, 80)}»`,
      body: ok
        ? parts > 1
          ? `حُفظ كاملاً في ${parts} أجزاء ضمن مصادرك، وسيعتمد عليه الذكاء الاصطناعي.`
          : 'حُفظ ضمن مصادرك، وسيعتمد عليه الذكاء الاصطناعي.'
        : 'افتح «إدارة المصادر» واضغط «إعادة المحاولة».',
      link: `/app/sources?org=${job.organization_id}`,
      dedupe_key: `source_read:${job.id}:${ok ? 'done' : 'failed'}`,
    },
    { onConflict: 'user_id,dedupe_key', ignoreDuplicates: true },
  );
}

/** Books finished or abandoned more than 7 days ago: their files and rows go. */
async function cleanup(admin: SupabaseClient): Promise<void> {
  const before = new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString();
  const { data } = await admin.from('source_read_jobs').select('id, chunks').in('status', ['done', 'failed', 'uploading']).lt('updated_at', before).limit(20);
  for (const j of (data ?? []) as { id: string; chunks: ReadChunk[] }[]) {
    await removeFiles(admin, j);
    await admin.from('source_read_jobs').delete().eq('id', j.id);
  }
}
