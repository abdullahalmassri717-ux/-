// Shared types for AI grading.
//
// This folder is plain TypeScript with no Node- or Deno-only APIs, so the same
// code runs in the local dev server, the accuracy-test script, and later in a
// Supabase Edge Function. Keys are passed in by the caller, never read here.

export type QuestionType = 'multiple_choice' | 'short_answer' | 'problem_solving' | 'essay';
export type Confidence = 'high' | 'medium' | 'low';

export interface RubricCriterion {
  description: string;
  points: number;
}

export interface QuestionToGrade {
  questionNumber: number;
  text: string;
  type: QuestionType;
  maxScore: number;
  modelAnswer: string;
  criteria: RubricCriterion[];
  lesson?: string;
  /** The main question's instruction (and shared reading passage) this item sits under on the paper. */
  section?: string;
  /** Where it is printed, e.g. «السؤال الثاني، البند 3». */
  position?: string;
}

export interface ExamToGrade {
  title: string;
  subject: string;
  /** Language the student-facing feedback should be written in, e.g. "ar" or "en". */
  feedbackLanguage?: string;
  questions: QuestionToGrade[];
  /** Text of the curriculum lessons the questions come from (from the textbook), for background. */
  lessonTexts?: { lesson: string; text: string }[];
  /** How the subject's textbook writes digits: Arabic-Indic (arabic) or Western (latin). Default arabic. */
  numerals?: 'arabic' | 'latin';
  /** Names of the students in the exam's class, so the AI can tell whose paper it is from a handwritten name. */
  classRoster?: string[];
}

export interface PaperImage {
  /** Base64 data without the "data:...;base64," prefix. */
  data: string;
  mediaType: 'image/jpeg' | 'image/png' | 'image/webp';
}

/** An answer the student typed in the exam page of the submission link (no handwriting to read). */
export interface TypedAnswer {
  questionNumber: number;
  answer: string;
}

export interface GradePaperInput {
  exam: ExamToGrade;
  /** Photographed pages of the same student's paper, in order (may be empty when every answer was typed). */
  pages: PaperImage[];
  /** Answers typed online in the submission link. A paper has photos, typed answers, or both. */
  typedAnswers?: TypedAnswer[];
}

export interface CriterionResult {
  criterion: string;
  met: boolean;
  pointsAwarded: number;
}

export interface QuestionResult {
  questionNumber: number;
  /** What the student wrote, as read from the paper. */
  transcription: string;
  score: number;
  maxScore: number;
  /** Why this score was given (for the teacher). */
  reason: string;
  /** Short note in the red pen style that the student will see. */
  feedbackForStudent: string;
  criteria: CriterionResult[];
  confidence: Confidence;
  /** True when the answer area could not be read clearly. */
  unreadable: boolean;
  /** Model that produced this answer (set by gradePaper; differs per question after escalation). */
  model?: string;
}

export interface ModelAttempt {
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsd: number;
  /** Why this attempt was not the final one, if it was replaced. */
  replacedBecause?: string;
}

export interface GradePaperResult {
  /** Student code as written on the paper, or null if not found. */
  studentCodeOnPaper: string | null;
  /** The class-list name the AI matched to the name written on the paper, or null if unsure. */
  studentNameOnPaper: string | null;
  questions: QuestionResult[];
  totalScore: number;
  totalMaxScore: number;
  /** The model whose answers are used for most questions (the primary one unless it failed). */
  model: string;
  /** Question numbers that were re-graded by the stronger model. */
  escalatedQuestions: number[];
  /** Every model call made for this paper (more than one when escalated). */
  attempts: ModelAttempt[];
  totalCostUsd: number;
}

/**
 * A grading provider wraps one AI vendor (Claude now, Gemini can be added
 * later). It grades one paper with one model and reports token usage.
 */
export interface GradingProvider {
  readonly name: string;
  gradeOnce(input: GradePaperInput, model: string, options: GradeOnceOptions): Promise<ProviderOutput>;
}

export interface GradeOnceOptions {
  /** How hard the model should think. Lower is cheaper. */
  effort: 'low' | 'medium' | 'high';
}

export interface ProviderOutput {
  studentCodeOnPaper: string | null;
  studentNameOnPaper: string | null;
  questions: QuestionResult[];
  usage: Omit<ModelAttempt, 'model' | 'costUsd' | 'replacedBecause'>;
}

export class GradingError extends Error {
  constructor(
    message: string,
    /** Arabic message safe to show to the teacher. */
    public readonly userMessage: string,
    public readonly retryable = false,
  ) {
    super(message);
    this.name = 'GradingError';
  }
}
