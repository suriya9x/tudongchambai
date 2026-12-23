import { useEffect, useState } from 'react';
import { onAuthStateChanged, signOut, User } from 'firebase/auth';
import { auth, testConnection } from './lib/firebase';
import {
  batchCreateClasses,
  batchUpdateResults,
  createClassGroup,
  deleteClassGroup,
  deleteExam,
  deleteGradingResult,
  fetchClassResults,
  fetchUserClasses,
  fetchUserExams,
  saveGradingResult,
  saveNewExamWithVersions,
  syncClassSummaryStats,
  updateExamVersion,
} from './lib/firestoreService';
import { exportResultsToExcel } from './lib/excelUtils';
import { evaluateStudentSheet } from './lib/gradingEngine';
import {
  ClassGroupData,
  ExamVersionData,
  ExamWithVersions,
  GradingResultData,
} from './types';
import { ErrorBoundary } from './components/ErrorBoundary';
import { AuthGate } from './components/AuthGate';
import { AppTab, TopNav } from './components/TopNav';
import { OverviewView } from './components/OverviewView';
import { AnswerKeysView } from './components/AnswerKeysView';
import { BatchGradeView } from './components/BatchGradeView';
import { ResultsView } from './components/ResultsView';

function MainApp() {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);

  const [activeTab, setActiveTab] = useState<AppTab>('overview');
  const [exams, setExams] = useState<ExamWithVersions[]>([]);
  const [classes, setClasses] = useState<ClassGroupData[]>([]);
  const [selectedClassId, setSelectedClassId] = useState('');
  const [selectedExamId, setSelectedExamId] = useState('');
  const [results, setResults] = useState<GradingResultData[]>([]);
  const [loadingBootstrap, setLoadingBootstrap] = useState(false);
  const [loadingResults, setLoadingResults] = useState(false);
  const [toast, setToast] = useState('');

  function showToast(msg: string) {
    setToast(msg);
    setTimeout(() => setToast((cur) => (cur === msg ? '' : cur)), 3200);
  }

  useEffect(() => {
    testConnection();
    const unsub = onAuthStateChanged(auth, (u) => {
      setUser(u);
      setAuthReady(true);
    });
    return unsub;
  }, []);

  // Load user's exams & classes once authenticated
  useEffect(() => {
    if (!authReady || !user) {
      setExams([]);
      setClasses([]);
      setResults([]);
      return;
    }
    let cancelled = false;
    (async () => {
      setLoadingBootstrap(true);
      try {
        const [exList, clsList] = await Promise.all([
          fetchUserExams(user.uid),
          fetchUserClasses(user.uid),
        ]);
        if (cancelled) return;
        setExams(exList);
        setClasses(clsList);
        if (exList.length > 0 && !selectedExamId) setSelectedExamId(exList[0].id);
        if (clsList.length > 0 && !selectedClassId) setSelectedClassId(clsList[0].id);
      } finally {
        if (!cancelled) setLoadingBootstrap(false);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authReady, user?.uid]);

  // Load results for active class only (quota-efficient!)
  useEffect(() => {
    if (!authReady || !user || !selectedClassId) {
      setResults([]);
      return;
    }
    let cancelled = false;
    (async () => {
      setLoadingResults(true);
      try {
        const rows = await fetchClassResults(user.uid, selectedClassId);
        if (!cancelled) setResults(rows);
      } finally {
        if (!cancelled) setLoadingResults(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [authReady, user?.uid, selectedClassId]);

  if (!authReady) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center">
        <p className="text-sm text-slate-600">Đang khởi tạo ChấmBài...</p>
      </div>
    );
  }

  if (!user) {
    return <AuthGate />;
  }

  const uid = user.uid;
  const activeClass = classes.find((c) => c.id === selectedClassId) || null;
  const activeExam = exams.find((e) => e.id === selectedExamId) || exams[0] || null;

  async function handleCreateClass(name: string, grade: string, targetCount: number) {
    const created = await createClassGroup({ uid, name, grade, targetCount });
    setClasses((prev) => [...prev, created].sort((a, b) => a.name.localeCompare(b.name, 'vi')));
    setSelectedClassId(created.id);
    showToast(`Đã tạo lớp ${created.name}.`);
  }

  async function handleBatchCreateClasses(
    prefix: string,
    grade: string,
    count: number,
    targetCount: number
  ) {
    const created = await batchCreateClasses(uid, prefix, grade, count, targetCount);
    setClasses((prev) => [...prev, ...created].sort((a, b) => a.name.localeCompare(b.name, 'vi')));
    if (!selectedClassId && created[0]) setSelectedClassId(created[0].id);
    showToast(`Đã khởi tạo ${created.length} lớp học.`);
  }

  async function handleDeleteClass(classId: string) {
    const rows =
      classId === selectedClassId ? results : await fetchClassResults(uid, classId);
    await deleteClassGroup(
      classId,
      rows.map((r) => r.id)
    );
    const next = classes.filter((c) => c.id !== classId);
    setClasses(next);
    if (selectedClassId === classId) {
      setSelectedClassId(next[0]?.id || '');
      setResults([]);
    }
    showToast('Đã xóa lớp học.');
  }

  async function handleCreateExam(data: {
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
  }) {
    const created = await saveNewExamWithVersions({ uid, ...data });
    setExams((prev) => [...prev, created].sort((a, b) => a.title.localeCompare(b.title, 'vi')));
    setSelectedExamId(created.id);
    showToast(`Đã lưu bộ đáp án "${created.title}".`);
  }

  async function handleSaveVersion(examId: string, version: ExamVersionData) {
    await updateExamVersion(uid, examId, version);
    setExams((prev) =>
      prev.map((ex) =>
        ex.id === examId
          ? { ...ex, versions: { ...ex.versions, [version.examCode]: version } }
          : ex
      )
    );
  }

  async function handleDeleteExam(exam: ExamWithVersions) {
    await deleteExam(uid, exam);
    const next = exams.filter((e) => e.id !== exam.id);
    setExams(next);
    if (selectedExamId === exam.id) {
      setSelectedExamId(next[0]?.id || '');
    }
    showToast('Đã xóa bộ đáp án.');
  }

  async function handleSaveNewResult(item: Omit<GradingResultData, 'createdAt' | 'updatedAt'>) {
    await saveGradingResult(item, true);
    if (item.classId === selectedClassId) {
      setResults((prev) => {
        const next = [...prev, item as GradingResultData].sort((a, b) =>
          a.studentName.localeCompare(b.studentName, 'vi')
        );
        syncClassSummaryStats(item.classId, next).then(({ gradedCount, avgScore }) => {
          setClasses((clsPrev) =>
            clsPrev.map((c) => (c.id === item.classId ? { ...c, gradedCount, avgScore } : c))
          );
        });
        return next;
      });
    } else {
      const fresh = await fetchClassResults(uid, item.classId);
      const { gradedCount, avgScore } = await syncClassSummaryStats(item.classId, fresh);
      setClasses((clsPrev) =>
        clsPrev.map((c) => (c.id === item.classId ? { ...c, gradedCount, avgScore } : c))
      );
    }
  }

  async function handleUpdateResult(updated: Omit<GradingResultData, 'createdAt' | 'updatedAt'>) {
    await saveGradingResult(updated, false);
    const next = results
      .map((r) => (r.id === updated.id ? (updated as GradingResultData) : r))
      .sort((a, b) => a.studentName.localeCompare(b.studentName, 'vi'));
    setResults(next);
    const { gradedCount, avgScore } = await syncClassSummaryStats(updated.classId, next);
    setClasses((prev) =>
      prev.map((c) => (c.id === updated.classId ? { ...c, gradedCount, avgScore } : c))
    );
    showToast(`Đã cập nhật điểm ${updated.studentName}.`);
  }

  async function handleDeleteResult(resultId: string) {
    const target = results.find((r) => r.id === resultId);
    const classId = target?.classId || selectedClassId;
    if (!classId) return;
    await deleteGradingResult(classId, resultId);
    const next = results.filter((r) => r.id !== resultId);
    setResults(next);
    const { gradedCount, avgScore } = await syncClassSummaryStats(classId, next);
    setClasses((prev) =>
      prev.map((c) => (c.id === classId ? { ...c, gradedCount, avgScore } : c))
    );
    showToast(
      target ? `Đã xóa kết quả của ${target.studentName}.` : 'Đã xóa kết quả học sinh.'
    );
  }

  async function handleRegradeClass(exam: ExamWithVersions) {
    if (!selectedClassId || results.length === 0) return;
    const recalculated = results.map((r) => {
      if (
        r.reviewNote.includes('Nhập điểm thủ công') &&
        Object.keys(r.studentAnswers || {}).length === 0
      ) {
        return r;
      }
      const version =
        exam.versions[r.examCode] || Object.values(exam.versions)[0];
      if (!version) return r;
      return evaluateStudentSheet({
        id: r.id,
        ownerId: uid,
        classId: r.classId,
        examId: exam.id,
        maxScore: exam.maxScore,
        version,
        studentName: r.studentName,
        studentCode: r.studentCode,
        examCode: version.examCode,
        studentAnswers: r.studentAnswers,
        essayFeedback: r.essayFeedback,
        uncertain: [],
        confidenceNote: r.reviewNote,
      }) as GradingResultData;
    });

    await batchUpdateResults(recalculated);
    setResults(recalculated);
    const { gradedCount, avgScore } = await syncClassSummaryStats(selectedClassId, recalculated);
    setClasses((prev) =>
      prev.map((c) => (c.id === selectedClassId ? { ...c, gradedCount, avgScore } : c))
    );
  }

  function handleExportClass() {
    if (results.length === 0) {
      showToast('Chưa có kết quả trong lớp đang chọn để xuất.');
      return;
    }
    exportResultsToExcel({
      exam: activeExam,
      classes,
      results,
      fileNameSuffix: activeClass?.name || 'Lop',
    });
    showToast(`Đã xuất Excel lớp ${activeClass?.name || ''}.`);
  }

  async function handleExportAllClasses() {
    const all: GradingResultData[] = [];
    for (const cls of classes) {
      if (cls.gradedCount === 0 && cls.id !== selectedClassId) continue;
      const rows =
        cls.id === selectedClassId ? results : await fetchClassResults(uid, cls.id);
      all.push(...rows);
    }
    if (all.length === 0) {
      showToast('Chưa có kết quả nào để xuất.');
      return;
    }
    exportResultsToExcel({
      exam: activeExam,
      classes,
      results: all,
      fileNameSuffix: 'TatCa_CacLop',
    });
    showToast(`Đã xuất báo cáo tổng hợp ${all.length} học sinh.`);
  }

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col">
      <TopNav
        activeTab={activeTab}
        onChangeTab={setActiveTab}
        onExportQuick={handleExportClass}
        hasResults={results.length > 0}
        userName={user.displayName || user.email || 'Giáo viên'}
        onSignOut={() => signOut(auth)}
      />

      <main className="flex-1 w-full max-w-7xl mx-auto px-4 md:px-6 pt-6 pb-24 md:pb-12">
        {loadingBootstrap ? (
          <div className="space-y-4 animate-pulse">
            <div className="h-8 w-56 bg-slate-200 rounded" />
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
              {[1, 2, 3, 4].map((i) => (
                <div key={i} className="h-24 bg-white border border-slate-200 rounded-xl" />
              ))}
            </div>
          </div>
        ) : activeTab === 'overview' ? (
          <OverviewView
            classes={classes}
            exams={exams}
            results={results}
            selectedClassId={selectedClassId}
            onSelectClass={setSelectedClassId}
            onCreateClass={handleCreateClass}
            onBatchCreateClasses={handleBatchCreateClasses}
            onDeleteClass={handleDeleteClass}
            onNavigate={setActiveTab}
          />
        ) : activeTab === 'keys' ? (
          <AnswerKeysView
            exams={exams}
            selectedExamId={selectedExamId}
            onSelectExam={setSelectedExamId}
            onCreateExam={handleCreateExam}
            onSaveVersion={handleSaveVersion}
            onDeleteExam={handleDeleteExam}
            onRegradeClass={handleRegradeClass}
            hasClassResults={results.length > 0}
          />
        ) : activeTab === 'grade' ? (
          <BatchGradeView
            ownerId={uid}
            classes={classes}
            exams={exams}
            selectedClassId={selectedClassId}
            selectedExamId={selectedExamId}
            onSelectClass={setSelectedClassId}
            onSelectExam={setSelectedExamId}
            onSaveResult={handleSaveNewResult}
            onUpdateResult={handleUpdateResult}
            onGoToSetup={setActiveTab}
            onOpenResults={() => setActiveTab('results')}
          />
        ) : (
          <ResultsView
            ownerId={uid}
            classes={classes}
            exams={exams}
            selectedClassId={selectedClassId}
            results={results}
            loading={loadingResults}
            onSelectClass={setSelectedClassId}
            onExportClass={handleExportClass}
            onExportAllClasses={handleExportAllClasses}
            onSaveResult={async (item) => {
              await handleSaveNewResult(item);
              showToast(`Đã thêm kết quả của ${item.studentName}.`);
            }}
            onUpdateResult={handleUpdateResult}
            onDeleteResult={handleDeleteResult}
          />
        )}
      </main>

      {toast && (
        <div
          role="status"
          className="fixed bottom-20 md:bottom-6 left-1/2 -translate-x-1/2 z-50 bg-slate-900 text-white text-sm px-4 py-2.5 rounded-lg shadow-lg max-w-[90vw] truncate"
        >
          {toast}
        </div>
      )}
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <MainApp />
    </ErrorBoundary>
  );
}
