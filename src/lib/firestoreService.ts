import {
  collection,
  deleteDoc,
  doc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  ClassGroupData,
  ExamData,
  ExamVersionData,
  ExamWithVersions,
  GradingResultData,
} from '../types';
import { db, handleFirestoreError, makeSafeId, OperationType } from './firebase';

export async function fetchUserExams(uid: string): Promise<ExamWithVersions[]> {
  const path = 'exams';
  try {
    const q = query(collection(db, path), where('ownerId', '==', uid), limit(50));
    const snap = await getDocs(q);
    const exams: ExamWithVersions[] = [];

    for (const d of snap.docs) {
      const data = d.data() as Omit<ExamData, 'id'>;
      const exam: ExamWithVersions = {
        ...data,
        id: d.id,
        versions: {},
      };
      // Load answer key versions for each exam (bounded to 12 codes)
      const vPath = `exams/${d.id}/versions`;
      const vq = query(collection(db, vPath), where('ownerId', '==', uid), limit(15));
      const vSnap = await getDocs(vq);
      for (const vd of vSnap.docs) {
        const vData = vd.data() as Omit<ExamVersionData, 'id'>;
        exam.versions[vData.examCode] = { ...vData, id: vd.id };
      }
      exams.push(exam);
    }

    return exams.sort((a, b) => a.title.localeCompare(b.title, 'vi'));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function saveNewExamWithVersions(params: {
  uid: string;
  title: string;
  subject: string;
  maxScore: number;
  versions: Array<{
    examCode: string;
    mcqItems: ExamVersionData['mcqItems'];
    tfItems: ExamVersionData['tfItems'];
    saItems: ExamVersionData['saItems'];
    essayItems: ExamVersionData['essayItems'];
  }>;
}): Promise<ExamWithVersions> {
  const { uid, title, subject, maxScore, versions } = params;
  const examId = makeSafeId('exam');
  const trimmedVersions = versions.slice(0, 12);
  const first = trimmedVersions[0];

  const examDocData = {
    ownerId: uid,
    title: title.trim().slice(0, 160) || 'Bộ đáp án mới',
    subject: subject.trim().slice(0, 80) || 'Tổng hợp',
    maxScore: Number(maxScore) > 0 ? Number(maxScore) : 10,
    mcqCount: first ? first.mcqItems.length : 0,
    tfCount: first ? first.tfItems.length : 0,
    saCount: first ? first.saItems.length : 0,
    essayCount: first ? first.essayItems.length : 0,
    examCodes: trimmedVersions.map((v) => v.examCode),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  try {
    await setDoc(doc(db, 'exams', examId), examDocData);
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `exams/${examId}`);
  }

  const versionMap: Record<string, ExamVersionData> = {};
  const batch = writeBatch(db);
  for (const v of trimmedVersions) {
    const versionId = `v_${v.examCode}`.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 120);
    const vRef = doc(db, 'exams', examId, 'versions', versionId);
    const payload = {
      ownerId: uid,
      examId,
      examCode: v.examCode.slice(0, 24),
      mcqItems: v.mcqItems.slice(0, 100),
      tfItems: v.tfItems.slice(0, 40),
      saItems: v.saItems.slice(0, 40),
      essayItems: v.essayItems.slice(0, 20),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    batch.set(vRef, payload);
    versionMap[v.examCode] = {
      ...payload,
      id: versionId,
    };
  }

  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `exams/${examId}/versions`);
  }

  return {
    ...examDocData,
    id: examId,
    versions: versionMap,
  };
}

export async function updateExamVersion(
  uid: string,
  examId: string,
  version: ExamVersionData
): Promise<void> {
  const path = `exams/${examId}/versions/${version.id}`;
  try {
    await updateDoc(doc(db, 'exams', examId, 'versions', version.id), {
      ownerId: uid,
      examId,
      examCode: version.examCode,
      mcqItems: version.mcqItems.slice(0, 100),
      tfItems: version.tfItems.slice(0, 40),
      saItems: version.saItems.slice(0, 40),
      essayItems: version.essayItems.slice(0, 20),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function deleteExam(uid: string, exam: ExamWithVersions): Promise<void> {
  const path = `exams/${exam.id}`;
  try {
    const vList = Object.values(exam.versions);
    const batch = writeBatch(db);
    for (const v of vList) {
      batch.delete(doc(db, 'exams', exam.id, 'versions', v.id));
    }
    batch.delete(doc(db, 'exams', exam.id));
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `${path} (${uid})`);
  }
}

export async function fetchUserClasses(uid: string): Promise<ClassGroupData[]> {
  const path = 'classes';
  try {
    const q = query(collection(db, path), where('ownerId', '==', uid), limit(100));
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => ({ ...(d.data() as Omit<ClassGroupData, 'id'>), id: d.id }))
      .sort((a, b) => a.name.localeCompare(b.name, 'vi'));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function createClassGroup(params: {
  uid: string;
  name: string;
  grade: string;
  targetCount: number;
}): Promise<ClassGroupData> {
  const id = makeSafeId('cls');
  const payload = {
    ownerId: params.uid,
    name: params.name.trim().slice(0, 60),
    grade: params.grade.trim().slice(0, 30) || 'Khối 12',
    targetCount: Math.max(1, Math.min(200, Math.round(params.targetCount) || 50)),
    gradedCount: 0,
    avgScore: 0,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
  try {
    await setDoc(doc(db, 'classes', id), payload);
    return { ...payload, id };
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `classes/${id}`);
  }
}

export async function batchCreateClasses(
  uid: string,
  prefix: string,
  grade: string,
  count: number,
  targetCount: number
): Promise<ClassGroupData[]> {
  const safeCount = Math.max(1, Math.min(25, Math.round(count)));
  const batch = writeBatch(db);
  const created: ClassGroupData[] = [];

  for (let i = 1; i <= safeCount; i++) {
    const id = makeSafeId(`cls${i}`);
    const payload = {
      ownerId: uid,
      name: `${prefix.trim()}${i}`.slice(0, 60),
      grade: grade.trim().slice(0, 30) || 'Khối 12',
      targetCount: Math.max(1, Math.min(200, Math.round(targetCount) || 50)),
      gradedCount: 0,
      avgScore: 0,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    batch.set(doc(db, 'classes', id), payload);
    created.push({ ...payload, id });
  }

  try {
    await batch.commit();
    return created;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'classes');
  }
}

export async function deleteClassGroup(classId: string, resultIds: string[]): Promise<void> {
  try {
    const batch = writeBatch(db);
    for (const rid of resultIds.slice(0, 400)) {
      batch.delete(doc(db, 'classes', classId, 'results', rid));
    }
    batch.delete(doc(db, 'classes', classId));
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `classes/${classId}`);
  }
}

export async function fetchClassResults(uid: string, classId: string): Promise<GradingResultData[]> {
  const path = `classes/${classId}/results`;
  try {
    const q = query(collection(db, path), where('ownerId', '==', uid), limit(150));
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => ({ ...(d.data() as Omit<GradingResultData, 'id'>), id: d.id }))
      .sort((a, b) => a.studentName.localeCompare(b.studentName, 'vi'));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function saveGradingResult(
  result: Omit<GradingResultData, 'createdAt' | 'updatedAt'>,
  isNew: boolean
): Promise<void> {
  const path = `classes/${result.classId}/results/${result.id}`;
  const docRef = doc(db, 'classes', result.classId, 'results', result.id);
  const safePayload = {
    ownerId: result.ownerId,
    classId: result.classId,
    examId: result.examId,
    studentName: (result.studentName || 'Chưa rõ tên').slice(0, 120),
    studentCode: (result.studentCode || '').slice(0, 40),
    examCode: (result.examCode || '').slice(0, 24),
    mcqScore: Number.isFinite(result.mcqScore) ? result.mcqScore : 0,
    essayScore: Number.isFinite(result.essayScore) ? result.essayScore : 0,
    totalScore: Number.isFinite(result.totalScore) ? result.totalScore : 0,
    maxScore: Number.isFinite(result.maxScore) && result.maxScore >= 0.5 ? result.maxScore : 10,
    correctCount: Math.max(0, Math.round(result.correctCount || 0)),
    wrongCount: Math.max(0, Math.round(result.wrongCount || 0)),
    wrongList: (result.wrongList || []).slice(0, 150),
    wrongDetails: (result.wrongDetails || []).slice(0, 150),
    studentAnswers: result.studentAnswers || {},
    essayFeedback: (result.essayFeedback || []).slice(0, 20),
    needsReview: Boolean(result.needsReview),
    reviewNote: (result.reviewNote || '').slice(0, 400),
  };

  try {
    if (isNew) {
      await setDoc(docRef, {
        ...safePayload,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(docRef, {
        examId: safePayload.examId,
        studentName: safePayload.studentName,
        studentCode: safePayload.studentCode,
        examCode: safePayload.examCode,
        mcqScore: safePayload.mcqScore,
        essayScore: safePayload.essayScore,
        totalScore: safePayload.totalScore,
        maxScore: safePayload.maxScore,
        correctCount: safePayload.correctCount,
        wrongCount: safePayload.wrongCount,
        wrongList: safePayload.wrongList,
        wrongDetails: safePayload.wrongDetails,
        studentAnswers: safePayload.studentAnswers,
        essayFeedback: safePayload.essayFeedback,
        needsReview: safePayload.needsReview,
        reviewNote: safePayload.reviewNote,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, isNew ? OperationType.CREATE : OperationType.UPDATE, path);
  }
}

export async function deleteGradingResult(classId: string, resultId: string): Promise<void> {
  const path = `classes/${classId}/results/${resultId}`;
  try {
    await deleteDoc(doc(db, 'classes', classId, 'results', resultId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function syncClassSummaryStats(
  classId: string,
  results: GradingResultData[]
): Promise<{ gradedCount: number; avgScore: number }> {
  const gradedCount = results.length;
  const avgScore =
    gradedCount > 0
      ? Math.round((results.reduce((acc, r) => acc + r.totalScore, 0) / gradedCount) * 100) / 100
      : 0;
  try {
    await updateDoc(doc(db, 'classes', classId), {
      gradedCount,
      avgScore,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `classes/${classId}`);
  }
  return { gradedCount, avgScore };
}

export async function batchUpdateResults(
  items: Array<Omit<GradingResultData, 'createdAt' | 'updatedAt'>>
): Promise<void> {
  const chunkSize = 400;
  for (let i = 0; i < items.length; i += chunkSize) {
    const chunk = items.slice(i, i + chunkSize);
    const batch = writeBatch(db);
    for (const r of chunk) {
      batch.update(doc(db, 'classes', r.classId, 'results', r.id), {
        examId: r.examId,
        studentName: r.studentName,
        studentCode: r.studentCode,
        examCode: r.examCode,
        mcqScore: r.mcqScore,
        essayScore: r.essayScore,
        totalScore: r.totalScore,
        maxScore: r.maxScore,
        correctCount: r.correctCount,
        wrongCount: r.wrongCount,
        wrongList: r.wrongList,
        wrongDetails: r.wrongDetails,
        studentAnswers: r.studentAnswers,
        essayFeedback: r.essayFeedback,
        needsReview: r.needsReview,
        reviewNote: r.reviewNote,
        updatedAt: serverTimestamp(),
      });
    }
    try {
      await batch.commit();
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, 'classes/results');
    }
  }
}
