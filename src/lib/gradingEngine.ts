import {
  EssayFeedbackItem,
  ExamVersionData,
  GradingResultData,
  ParsedAiSheet,
  StudentAnswersMap,
  WrongDetailItem,
} from '../types';

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function normalizeTfString(raw: string): string {
  const s = (raw || '')
    .toUpperCase()
    .replace(/Đ/g, 'D')
    .replace(/T/g, 'D')
    .replace(/F/g, 'S')
    .replace(/[^DS?-]/g, '');
  if (!s) return '----';
  return (s + '----').slice(0, 4);
}

export function normalizeShortAnswer(raw: string): string {
  return (raw || '')
    .trim()
    .replace(/\s+/g, '')
    .replace(/,/g, '.')
    .replace(/−/g, '-')
    .toUpperCase();
}

export function compareShortAnswer(studentRaw: string, keyRaw: string): boolean {
  const s = normalizeShortAnswer(studentRaw);
  const k = normalizeShortAnswer(keyRaw);
  if (!s) return false;
  if (s === k) return true;
  const sn = Number(s);
  const kn = Number(k);
  if (!Number.isNaN(sn) && !Number.isNaN(kn) && Number.isFinite(sn) && Number.isFinite(kn)) {
    return Math.abs(sn - kn) <= 0.001;
  }
  return false;
}

/**
 * Vietnamese GDPT 2025 scoring rule for 4-statement True/False items:
 * 1 right = 10%, 2 right = 25%, 3 right = 50%, 4 right = 100% of max item points.
 */
function calcTfPoints(correctStatements: number, maxPoints: number): number {
  if (correctStatements === 4) return maxPoints;
  if (correctStatements === 3) return maxPoints * 0.5;
  if (correctStatements === 2) return maxPoints * 0.25;
  if (correctStatements === 1) return maxPoints * 0.1;
  return 0;
}

export function evaluateStudentSheet(params: {
  id: string;
  ownerId: string;
  classId: string;
  examId: string;
  maxScore: number;
  version: ExamVersionData;
  studentName: string;
  studentCode: string;
  examCode: string;
  studentAnswers: StudentAnswersMap;
  essayFeedback: EssayFeedbackItem[];
  uncertain?: string[];
  confidenceNote?: string;
}): Omit<GradingResultData, 'createdAt' | 'updatedAt'> {
  const {
    id,
    ownerId,
    classId,
    examId,
    maxScore,
    version,
    studentName,
    studentCode,
    examCode,
    studentAnswers,
    essayFeedback,
    uncertain = [],
    confidenceNote = '',
  } = params;

  let mcqScore = 0;
  let correctCount = 0;
  let wrongCount = 0;
  const wrongList: string[] = [];
  const wrongDetails: WrongDetailItem[] = [];

  // 1. Standard Multiple Choice (A/B/C/D)
  for (const item of version.mcqItems) {
    const key = `M${item.q}`;
    const studentAns = (studentAnswers[key] || '').trim().toUpperCase();
    const expected = item.answer.trim().toUpperCase();
    if (studentAns === expected && expected !== '') {
      mcqScore += item.points;
      correctCount += 1;
    } else {
      wrongCount += 1;
      const qLabel = `C${item.q}`;
      wrongList.push(qLabel);
      wrongDetails.push({
        q: qLabel,
        kind: 'MCQ',
        topic: (item.topic || 'Trắc nghiệm').slice(0, 60),
        studentAns: studentAns || 'Trống',
        correctAns: expected,
        lostPoints: round2(item.points),
      });
    }
  }

  // 2. True/False 4-statement items (GDPT 2025)
  for (const item of version.tfItems) {
    const key = `T${item.q}`;
    const sNorm = normalizeTfString(studentAnswers[key] || '');
    const kNorm = normalizeTfString(item.answer);
    let matches = 0;
    const wrongSubs: string[] = [];
    const labels = ['a', 'b', 'c', 'd'];
    for (let i = 0; i < 4; i++) {
      if (sNorm[i] === kNorm[i] && (kNorm[i] === 'D' || kNorm[i] === 'S')) {
        matches += 1;
      } else {
        wrongSubs.push(labels[i]);
      }
    }
    const earned = calcTfPoints(matches, item.points);
    mcqScore += earned;
    if (matches === 4) {
      correctCount += 1;
    } else {
      wrongCount += 1;
      const qLabel = `ĐS${item.q}(${wrongSubs.join('')})`;
      wrongList.push(qLabel);
      wrongDetails.push({
        q: `ĐS${item.q}`,
        kind: 'TF',
        topic: (item.topic || 'Đúng/Sai').slice(0, 60),
        studentAns: sNorm,
        correctAns: kNorm,
        lostPoints: round2(item.points - earned),
      });
    }
  }

  // 3. Short Answer items
  for (const item of version.saItems) {
    const key = `S${item.q}`;
    const studentAns = studentAnswers[key] || '';
    if (compareShortAnswer(studentAns, item.answer)) {
      mcqScore += item.points;
      correctCount += 1;
    } else {
      wrongCount += 1;
      const qLabel = `TLN${item.q}`;
      wrongList.push(qLabel);
      wrongDetails.push({
        q: qLabel,
        kind: 'SA',
        topic: (item.topic || 'Trả lời ngắn').slice(0, 60),
        studentAns: studentAns.trim() || 'Trống',
        correctAns: item.answer.trim(),
        lostPoints: round2(item.points),
      });
    }
  }

  // 4. Essay items (already scored by AI against rubric or edited by teacher)
  let essayScore = 0;
  const normalizedEssay: EssayFeedbackItem[] = [];
  version.essayItems.forEach((rubricItem, idx) => {
    const targetQ = rubricItem.q.trim().toUpperCase();
    const found =
      essayFeedback.find((e) => (e.q || '').trim().toUpperCase() === targetQ) ||
      (essayFeedback.length === version.essayItems.length ? essayFeedback[idx] : undefined);
    const parsedScore = found ? Number(String(found.score).replace(',', '.')) : 0;
    const clampedScore = Number.isFinite(parsedScore)
      ? Math.max(0, Math.min(rubricItem.maxPoints, round2(parsedScore)))
      : 0;
    essayScore += clampedScore;
    normalizedEssay.push({
      q: rubricItem.q,
      score: clampedScore,
      maxPoints: rubricItem.maxPoints,
      studentSummary: (found?.studentSummary || '').slice(0, 220),
      note: (found?.note || '').slice(0, 180),
    });

    if (clampedScore < rubricItem.maxPoints) {
      wrongList.push(rubricItem.q);
      wrongDetails.push({
        q: rubricItem.q,
        kind: 'ESSAY',
        topic: (rubricItem.topic || 'Tự luận').slice(0, 60),
        studentAns: `${clampedScore}/${rubricItem.maxPoints}đ`,
        correctAns: `${rubricItem.maxPoints}đ`,
        lostPoints: round2(rubricItem.maxPoints - clampedScore),
      });
    }
  });

  mcqScore = round2(mcqScore);
  essayScore = round2(essayScore);
  const totalScore = round2(Math.min(maxScore, mcqScore + essayScore));

  const hasUncertain = uncertain.length > 0;
  const needsReview = hasUncertain || !studentName.trim() || studentName === 'Chưa rõ tên';
  const noteParts: string[] = [];
  if (hasUncertain) noteParts.push(`Cần rà soát: ${uncertain.slice(0, 6).join(', ')}`);
  if (confidenceNote) noteParts.push(confidenceNote);

  return {
    id,
    ownerId,
    classId,
    examId,
    studentName: (studentName.trim() || 'Chưa rõ tên').slice(0, 120),
    studentCode: (studentCode.trim() || '').slice(0, 40),
    examCode: (examCode.trim() || version.examCode).slice(0, 24),
    mcqScore,
    essayScore,
    totalScore,
    maxScore,
    correctCount,
    wrongCount,
    wrongList: wrongList.slice(0, 150),
    wrongDetails: wrongDetails.slice(0, 150),
    studentAnswers,
    essayFeedback: normalizedEssay.slice(0, 20),
    needsReview,
    reviewNote: noteParts.join(' · ').slice(0, 400),
  };
}

export function aiSheetToAnswersMap(parsed: ParsedAiSheet): StudentAnswersMap {
  const map: StudentAnswersMap = {};
  for (const m of parsed.mcq || []) {
    if (m && Number.isFinite(m.q)) {
      map[`M${m.q}`] = String(m.a || '').trim().toUpperCase().slice(0, 4);
    }
  }
  for (const t of parsed.tf || []) {
    if (t && Number.isFinite(t.q)) {
      map[`T${t.q}`] = normalizeTfString(String(t.a || ''));
    }
  }
  for (const s of parsed.sa || []) {
    if (s && Number.isFinite(s.q)) {
      map[`S${s.q}`] = String(s.a || '').trim().slice(0, 24);
    }
  }
  return map;
}

export function classifyScore(score: number, maxScore: number): string {
  const ratio = maxScore > 0 ? score / maxScore : 0;
  if (ratio >= 0.85) return 'Giỏi';
  if (ratio >= 0.65) return 'Khá';
  if (ratio >= 0.5) return 'Đạt';
  return 'Cần ôn tập';
}

/**
 * Formats the correct answer keys ONLY for wrong standard multiple-choice (MCQ) questions.
 * Example: "C3: B, C7: D, C14: A"
 */
export function formatWrongMcqCorrectKeys(result: Pick<GradingResultData, 'wrongDetails'>): string {
  const items = (result.wrongDetails || []).filter(
    (wd) => wd.kind === 'MCQ' && wd.correctAns && wd.correctAns.trim() !== ''
  );
  if (items.length === 0) return '';
  return items.map((wd) => `${wd.q}: ${wd.correctAns}`).join(', ');
}
