export type QuestionKind = 'MCQ' | 'TF' | 'SA' | 'ESSAY';

export interface McqKeyItem {
  q: number;
  answer: string; // "A" | "B" | "C" | "D"
  points: number;
  topic?: string;
}

export interface TfKeyItem {
  q: number;
  answer: string; // e.g., "D,S,D,S"
  points: number; // max points for all 4 statements (standard 1.0)
  topic?: string;
}

export interface SaKeyItem {
  q: number;
  answer: string; // e.g., "12.5" or "-3"
  points: number;
  topic?: string;
}

export interface EssayKeyItem {
  q: string; // e.g., "TL1"
  prompt: string;
  modelAnswer: string;
  maxPoints: number;
  rubric?: string;
  topic?: string;
}

export interface ExamVersionData {
  id: string;
  ownerId: string;
  examId: string;
  examCode: string;
  mcqItems: McqKeyItem[];
  tfItems: TfKeyItem[];
  saItems: SaKeyItem[];
  essayItems: EssayKeyItem[];
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface ExamData {
  id: string;
  ownerId: string;
  title: string;
  subject: string;
  maxScore: number;
  mcqCount: number;
  tfCount: number;
  saCount: number;
  essayCount: number;
  examCodes: string[];
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface ExamWithVersions extends ExamData {
  versions: Record<string, ExamVersionData>;
}

export interface ClassGroupData {
  id: string;
  ownerId: string;
  name: string;
  grade: string;
  targetCount: number;
  gradedCount: number;
  avgScore: number;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface WrongDetailItem {
  q: string; // "1", "DS2", "TLN1", "TL1"
  kind: QuestionKind;
  topic: string;
  studentAns: string;
  correctAns: string;
  lostPoints: number;
}

export interface EssayFeedbackItem {
  q: string;
  score: number;
  maxPoints: number;
  studentSummary: string;
  note: string;
}

export interface StudentAnswersMap {
  [key: string]: string; // e.g., "M1": "A", "T1": "DSDS", "S1": "12.5"
}

export interface GradingResultData {
  id: string;
  ownerId: string;
  classId: string;
  examId: string;
  studentName: string;
  studentCode: string;
  examCode: string;
  mcqScore: number;
  essayScore: number;
  totalScore: number;
  maxScore: number;
  correctCount: number;
  wrongCount: number;
  wrongList: string[];
  wrongDetails: WrongDetailItem[];
  studentAnswers: StudentAnswersMap;
  essayFeedback: EssayFeedbackItem[];
  needsReview: boolean;
  reviewNote: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface ParsedAiSheet {
  studentName: string;
  studentCode: string;
  examCode: string;
  mcq: Array<{ q: number; a: string }>;
  tf: Array<{ q: number; a: string }>;
  sa: Array<{ q: number; a: string }>;
  essay: Array<{ q: string; score: number; maxPoints: number; studentSummary: string; note: string }>;
  uncertain: string[];
  confidenceNote: string;
  usage?: {
    inputTokens?: number;
    outputTokens?: number;
  };
  provider?: string;
}

export type CompressionPreset = 'fast' | 'balanced' | 'high';

export interface BatchQueueItem {
  id: string;
  fileName: string;
  previewUrl: string;
  originalSize: number;
  compressedSize: number;
  compressedBase64?: string;
  mimeType?: string;
  status: 'compressing' | 'queued' | 'grading' | 'done' | 'review' | 'error';
  errorMessage?: string;
  result?: GradingResultData;
  tokensUsed?: number;
  durationMs?: number;
}
