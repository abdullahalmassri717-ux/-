// The same exam for more sections after it was made (the teacher forgot to tick
// them at the start). Each section gets its own copy, with its own student
// link and results, exactly like ticking them when the exam was created.
import type { AssessmentDetail, DataStore } from '../data/types';
import type { PrintLayout } from './printLayout';
import { linesFor } from './printLayout';

export async function copyExamToGroups(store: DataStore, exam: AssessmentDetail, layout: PrintLayout, groupIds: string[]): Promise<string[]> {
  const ids: string[] = [];
  for (const groupId of groupIds) {
    const id = await store.createAssessment({
      title: exam.title,
      kind: exam.type,
      groupId,
      subjectId: exam.subjectId,
      scheduledOn: exam.scheduledOn ?? null,
      submissionMode: exam.submissionMode,
      submissionOpensAt: exam.submissionOpensAt,
      submissionClosesAt: exam.submissionClosesAt,
      autoSendReports: exam.autoSendReports,
      questions: exam.questions.map((q) => ({
        text: q.text,
        type: q.type,
        maxScore: q.maxScore,
        modelAnswer: q.modelAnswer,
        lessonId: q.lessonId,
        section: q.section ?? '',
        answerLines: linesFor(layout, q),
        criteria: q.criteria,
      })),
    });
    // The paper looks the same: header, answer style and page count too.
    await store.savePrintLayout(id, layout);
    ids.push(id);
  }
  return ids;
}
