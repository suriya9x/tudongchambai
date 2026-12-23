import { useMemo, useState } from 'react';
import {
  Download,
  Search,
  Trash2,
  X,
  CheckCircle2,
  AlertTriangle,
  ChevronRight,
  Save,
  Plus,
  FileSpreadsheet,
} from 'lucide-react';
import {
  ClassGroupData,
  ExamWithVersions,
  GradingResultData,
  StudentAnswersMap,
  EssayFeedbackItem,
} from '../types';
import {
  classifyScore,
  evaluateStudentSheet,
  formatWrongMcqCorrectKeys,
  roundScoreOneDecimal,
} from '../lib/gradingEngine';
import { makeSafeId } from '../lib/firebase';
import { TemplateExportModal } from './TemplateExportModal';

const MANUAL_TAG = 'Nhập điểm thủ công';

function isManualResult(r: GradingResultData): boolean {
  return (
    r.reviewNote.includes(MANUAL_TAG) &&
    Object.keys(r.studentAnswers || {}).length === 0
  );
}

interface ResultsViewProps {
  ownerId: string;
  classes: ClassGroupData[];
  exams: ExamWithVersions[];
  selectedClassId: string;
  results: GradingResultData[];
  loading: boolean;
  onSelectClass: (classId: string) => void;
  onExportClass: () => void;
  onExportAllClasses: () => Promise<void>;
  onSaveResult: (result: Omit<GradingResultData, 'createdAt' | 'updatedAt'>) => Promise<void>;
  onUpdateResult: (updated: Omit<GradingResultData, 'createdAt' | 'updatedAt'>) => Promise<void>;
  onDeleteResult: (resultId: string) => Promise<void>;
}

export function ResultsView({
  ownerId,
  classes,
  exams,
  selectedClassId,
  results,
  loading,
  onSelectClass,
  onExportClass,
  onExportAllClasses,
  onSaveResult,
  onUpdateResult,
  onDeleteResult,
}: ResultsViewProps) {
  const [subView, setSubView] = useState<'table' | 'analysis'>('table');
  const [search, setSearch] = useState('');
  const [filterMode, setFilterMode] = useState<'all' | 'review' | 'low'>('all');
  const [exportingAll, setExportingAll] = useState(false);

  // Student Detail / Manual Edit Drawer
  const [editing, setEditing] = useState<GradingResultData | null>(null);
  const [editName, setEditName] = useState('');
  const [editCode, setEditCode] = useState('');
  const [editExamCode, setEditExamCode] = useState('');
  const [editAnswers, setEditAnswers] = useState<StudentAnswersMap>({});
  const [editEssay, setEditEssay] = useState<EssayFeedbackItem[]>([]);
  const [editEssayScoreInputs, setEditEssayScoreInputs] = useState<string[]>([]);
  const [editMcqScoreInput, setEditMcqScoreInput] = useState('');
  const [editManualEssayInput, setEditManualEssayInput] = useState('');
  const [editNote, setEditNote] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);
  const [editError, setEditError] = useState('');

  // In-app Add Student Manual Result Modal
  const [showAddModal, setShowAddModal] = useState(false);
  const [addName, setAddName] = useState('');
  const [addCode, setAddCode] = useState('');
  const [addExamId, setAddExamId] = useState('');
  const [addExamCode, setAddExamCode] = useState('');
  const [addMcqInput, setAddMcqInput] = useState('');
  const [addEssayInput, setAddEssayInput] = useState('');
  const [addNote, setAddNote] = useState('');
  const [addingResult, setAddingResult] = useState(false);
  const [addError, setAddError] = useState('');

  // In-app Template Export Modal
  const [showTemplateModal, setShowTemplateModal] = useState(false);

  // In-app Delete Confirmation
  const [deleteTarget, setDeleteTarget] = useState<GradingResultData | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');

  const activeClass = classes.find((c) => c.id === selectedClassId);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return results.filter((r) => {
      if (filterMode === 'review' && !r.needsReview) return false;
      if (filterMode === 'low') {
        const ratio = r.maxScore > 0 ? r.totalScore / r.maxScore : 0;
        if (ratio >= 0.5) return false;
      }
      if (!q) return true;
      return (
        r.studentName.toLowerCase().includes(q) ||
        r.studentCode.toLowerCase().includes(q) ||
        r.examCode.toLowerCase().includes(q)
      );
    });
  }, [results, search, filterMode]);

  const itemAnalysis = useMemo(() => {
    const map = new Map<
      string,
      { q: string; kind: string; topic: string; wrongCount: number; choices: Record<string, number> }
    >();
    for (const r of results) {
      for (const wd of r.wrongDetails) {
        const cur = map.get(wd.q) || {
          q: wd.q,
          kind: wd.kind,
          topic: wd.topic,
          wrongCount: 0,
          choices: {},
        };
        cur.wrongCount += 1;
        const c = wd.studentAns || 'Trống';
        cur.choices[c] = (cur.choices[c] || 0) + 1;
        map.set(wd.q, cur);
      }
    }
    const denom = Math.max(1, results.length);
    return Array.from(map.values())
      .sort((a, b) => b.wrongCount - a.wrongCount)
      .map((s) => {
        const top = Object.entries(s.choices).sort((a, b) => b[1] - a[1])[0];
        return {
          ...s,
          rate: Math.round((s.wrongCount / denom) * 1000) / 10,
          commonWrong: top ? `${top[0]} (${top[1]} HS)` : '—',
        };
      });
  }, [results]);

  function parseDecimal(raw: string): number {
    const num = Number(String(raw ?? '').trim().replace(',', '.'));
    return Number.isFinite(num) ? num : 0;
  }

  function openAddModal() {
    const defaultExam = exams[0] || null;
    setAddName('');
    setAddCode('');
    setAddExamId(defaultExam?.id || '');
    setAddExamCode(defaultExam?.examCodes[0] || '');
    setAddMcqInput('');
    setAddEssayInput('');
    setAddNote('');
    setAddError('');
    setShowAddModal(true);
  }

  async function handleAddStudent(e: React.FormEvent) {
    e.preventDefault();
    if (!activeClass || addingResult) return;
    const cleanName = addName.trim();
    if (!cleanName) {
      setAddError('Vui lòng nhập họ và tên học sinh.');
      return;
    }

    const selectedExam = exams.find((ex) => ex.id === addExamId) || null;
    const maxScore = selectedExam?.maxScore ?? 10;
    const mcqVal = Math.max(0, Math.round(parseDecimal(addMcqInput) * 100) / 100);
    const essayVal = Math.max(0, Math.round(parseDecimal(addEssayInput) * 100) / 100);
    const totalVal = Math.round((mcqVal + essayVal) * 100) / 100;

    if (totalVal > maxScore + 0.001) {
      setAddError(
        `Tổng điểm (${totalVal.toFixed(2)}đ) vượt quá thang điểm tối đa (${maxScore}đ). Vui lòng kiểm tra lại.`
      );
      return;
    }

    const noteText = addNote.trim();
    const reviewNote = noteText ? `${MANUAL_TAG} · ${noteText}` : MANUAL_TAG;

    setAddingResult(true);
    setAddError('');
    try {
      await onSaveResult({
        id: makeSafeId('res'),
        ownerId,
        classId: activeClass.id,
        examId: selectedExam?.id || '',
        studentName: cleanName,
        studentCode: addCode.trim(),
        examCode: addExamCode.trim() || selectedExam?.examCodes[0] || '',
        mcqScore: mcqVal,
        essayScore: essayVal,
        totalScore: Math.min(maxScore, totalVal),
        maxScore,
        correctCount: 0,
        wrongCount: 0,
        wrongList: [],
        wrongDetails: [],
        studentAnswers: {},
        essayFeedback: [],
        needsReview: false,
        reviewNote,
      });
      setShowAddModal(false);
    } catch (err) {
      console.error('[ResultsView] Add manual result failed:', err);
      const rawMsg = err instanceof Error ? err.message : String(err);
      if (rawMsg.includes('Missing or insufficient permissions')) {
        setAddError('Không có quyền thêm kết quả trên Firestore. Vui lòng đăng nhập lại và thử lại.');
      } else {
        setAddError(`Thêm kết quả thất bại: ${rawMsg.slice(0, 180)}`);
      }
    } finally {
      setAddingResult(false);
    }
  }

  function openEditor(r: GradingResultData) {
    setEditing(r);
    setEditName(r.studentName);
    setEditCode(r.studentCode);
    setEditExamCode(r.examCode);
    setEditAnswers({ ...r.studentAnswers });
    setEditMcqScoreInput(String(r.mcqScore));
    setEditManualEssayInput(String(r.essayScore));

    const exam = exams.find((e) => e.id === r.examId);
    const version =
      exam?.versions[r.examCode] || (exam ? Object.values(exam.versions)[0] : undefined);

    const initializedEssay: EssayFeedbackItem[] =
      r.essayFeedback.length > 0
        ? r.essayFeedback.map((e) => ({ ...e }))
        : version
          ? version.essayItems.map((it) => ({
              q: it.q,
              score: 0,
              maxPoints: it.maxPoints,
              studentSummary: '',
              note: '',
            }))
          : [];

    setEditEssay(initializedEssay);
    setEditEssayScoreInputs(initializedEssay.map((e) => String(e.score)));
    setEditNote(r.reviewNote);
    setEditError('');
  }

  function buildNormalizedEssay(): EssayFeedbackItem[] {
    return editEssay.map((es, idx) => {
      const raw = editEssayScoreInputs[idx] ?? String(es.score);
      const parsed = parseDecimal(raw);
      const clamped = Math.max(0, Math.min(es.maxPoints, Math.round(parsed * 100) / 100));
      return { ...es, score: clamped };
    });
  }

  async function handleSaveEdit() {
    if (!editing || savingEdit) return;
    const manual = isManualResult(editing);
    const exam = exams.find((e) => e.id === editing.examId);
    const version =
      exam?.versions[editExamCode] ||
      (exam ? Object.values(exam.versions)[0] : undefined);
    const normalizedEssay = buildNormalizedEssay();

    setSavingEdit(true);
    setEditError('');
    try {
      if (manual) {
        const mcqVal = Math.max(0, Math.round(parseDecimal(editMcqScoreInput) * 100) / 100);
        const essayVal = Math.max(0, Math.round(parseDecimal(editManualEssayInput) * 100) / 100);
        const totalVal = Math.round((mcqVal + essayVal) * 100) / 100;
        if (totalVal > editing.maxScore + 0.001) {
          setEditError(
            `Tổng điểm (${totalVal.toFixed(2)}đ) vượt quá thang điểm tối đa (${editing.maxScore}đ). Vui lòng kiểm tra lại.`
          );
          setSavingEdit(false);
          return;
        }
        const safeNote = editNote.trim().includes(MANUAL_TAG)
          ? editNote.trim()
          : editNote.trim()
            ? `${MANUAL_TAG} · ${editNote.trim()}`
            : MANUAL_TAG;
        await onUpdateResult({
          id: editing.id,
          ownerId: editing.ownerId,
          classId: editing.classId,
          examId: editing.examId,
          studentName: editName.trim() || 'Chưa rõ tên',
          studentCode: editCode.trim(),
          examCode: editExamCode.trim(),
          mcqScore: mcqVal,
          essayScore: essayVal,
          totalScore: Math.min(editing.maxScore, totalVal),
          maxScore: editing.maxScore,
          correctCount: editing.correctCount,
          wrongCount: editing.wrongCount,
          wrongList: [],
          wrongDetails: [],
          studentAnswers: {},
          essayFeedback: [],
          needsReview: false,
          reviewNote: safeNote,
        });
      } else if (exam && version) {
        const recalculated = evaluateStudentSheet({
          id: editing.id,
          ownerId,
          classId: editing.classId,
          examId: editing.examId,
          maxScore: exam.maxScore,
          version,
          studentName: editName,
          studentCode: editCode,
          examCode: version.examCode,
          studentAnswers: editAnswers,
          essayFeedback: normalizedEssay,
          uncertain: [],
          confidenceNote: editNote,
        });
        await onUpdateResult({ ...recalculated, needsReview: false });
      } else {
        const essaySum = Math.round(normalizedEssay.reduce((a, b) => a + b.score, 0) * 100) / 100;
        const total = Math.round(Math.min(editing.maxScore, editing.mcqScore + essaySum) * 100) / 100;
        await onUpdateResult({
          id: editing.id,
          ownerId: editing.ownerId,
          classId: editing.classId,
          examId: editing.examId,
          studentName: editName.trim() || 'Chưa rõ tên',
          studentCode: editCode.trim(),
          examCode: editExamCode.trim(),
          mcqScore: editing.mcqScore,
          essayScore: essaySum,
          totalScore: total,
          maxScore: editing.maxScore,
          correctCount: editing.correctCount,
          wrongCount: editing.wrongCount,
          wrongList: editing.wrongList,
          wrongDetails: editing.wrongDetails,
          studentAnswers: editAnswers,
          essayFeedback: normalizedEssay,
          needsReview: false,
          reviewNote: editNote,
        });
      }
      setEditing(null);
    } catch (err) {
      console.error('[ResultsView] Save edit failed:', err);
      const rawMsg = err instanceof Error ? err.message : String(err);
      if (rawMsg.includes('Missing or insufficient permissions')) {
        setEditError('Không có quyền cập nhật bài này trên Firestore. Vui lòng đăng nhập lại hoặc kiểm tra bộ quy tắc.');
      } else {
        setEditError(`Lưu không thành công: ${rawMsg.slice(0, 180)}`);
      }
    } finally {
      setSavingEdit(false);
    }
  }

  async function handleConfirmDelete() {
    if (!deleteTarget || deleting) return;
    setDeleting(true);
    setDeleteError('');
    try {
      await onDeleteResult(deleteTarget.id);
      if (editing?.id === deleteTarget.id) {
        setEditing(null);
      }
      setDeleteTarget(null);
    } catch (err) {
      console.error('[ResultsView] Delete failed:', err);
      const rawMsg = err instanceof Error ? err.message : String(err);
      if (rawMsg.includes('Missing or insufficient permissions')) {
        setDeleteError('Không có quyền xóa kết quả này. Vui lòng đăng nhập lại và thử lại.');
      } else {
        setDeleteError(`Xóa không thành công: ${rawMsg.slice(0, 160)}`);
      }
    } finally {
      setDeleting(false);
    }
  }

  async function handleExportAll() {
    setExportingAll(true);
    try {
      await onExportAllClasses();
    } finally {
      setExportingAll(false);
    }
  }

  const editingIsManual = editing ? isManualResult(editing) : false;
  const editingExam = editing ? exams.find((e) => e.id === editing.examId) : null;
  const editingVersion =
    editingExam?.versions[editExamCode] ||
    (editingExam ? Object.values(editingExam.versions)[0] : null);

  const previewMcqScore = editing
    ? editingIsManual
      ? Math.max(0, Math.round(parseDecimal(editMcqScoreInput) * 100) / 100)
      : editing.mcqScore
    : 0;
  const previewEssayScore = editing
    ? editingIsManual
      ? Math.max(0, Math.round(parseDecimal(editManualEssayInput) * 100) / 100)
      : Math.round(buildNormalizedEssay().reduce((sum, item) => sum + item.score, 0) * 100) / 100
    : 0;
  const previewTotalScore = editing
    ? Math.round((previewMcqScore + previewEssayScore) * 100) / 100
    : 0;

  const addSelectedExam = exams.find((ex) => ex.id === addExamId) || null;
  const addMaxScore = addSelectedExam?.maxScore ?? 10;
  const addPreviewMcq = Math.max(0, Math.round(parseDecimal(addMcqInput) * 100) / 100);
  const addPreviewEssay = Math.max(0, Math.round(parseDecimal(addEssayInput) * 100) / 100);
  const addPreviewTotal = Math.round((addPreviewMcq + addPreviewEssay) * 100) / 100;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Kết quả & tổng hợp câu sai
          </h1>
          <p className="text-sm text-slate-600 mt-1">
            {activeClass ? `Lớp ${activeClass.name}` : 'Chưa chọn lớp'} · {results.length} bài đã lưu
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={openAddModal}
            disabled={!activeClass}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-sm font-medium text-teal-800 bg-teal-50 border border-teal-200 rounded-lg hover:bg-teal-100 disabled:opacity-50 min-h-[40px] cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>Thêm kết quả học sinh</span>
          </button>
          <button
            type="button"
            onClick={handleExportAll}
            disabled={exportingAll || classes.length === 0}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-50 min-h-[40px] cursor-pointer"
          >
            <Download className="w-4 h-4" />
            <span>{exportingAll ? 'Đang gom 20 lớp...' : 'Xuất tất cả lớp'}</span>
          </button>
          <button
            type="button"
            onClick={() => setShowTemplateModal(true)}
            disabled={!activeClass}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-50 min-h-[40px] cursor-pointer"
          >
            <FileSpreadsheet className="w-4 h-4 text-teal-700" />
            <span>Xuất theo file mẫu</span>
          </button>
          <button
            type="button"
            onClick={onExportClass}
            disabled={results.length === 0}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-teal-700 rounded-lg hover:bg-teal-800 disabled:opacity-50 min-h-[40px] cursor-pointer"
          >
            <Download className="w-4 h-4" />
            <span>Xuất Excel lớp này</span>
          </button>
        </div>
      </div>

      {/* Filter Toolbar */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col lg:flex-row lg:items-center gap-3">
        <select
          value={selectedClassId}
          onChange={(e) => onSelectClass(e.target.value)}
          className="px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white min-h-[40px] lg:w-44"
        >
          {classes.length === 0 && <option value="">Chưa có lớp</option>}
          {classes.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name} ({c.gradedCount})
            </option>
          ))}
        </select>

        <div className="relative flex-1">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            placeholder="Tìm theo họ tên, SBD hoặc mã đề..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full pl-9 pr-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]"
          />
        </div>

        <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg overflow-x-auto no-scrollbar shrink-0">
          {[
            { id: 'all', label: 'Tất cả' },
            { id: 'review', label: 'Cần rà soát' },
            { id: 'low', label: 'Dưới 5đ' },
          ].map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setFilterMode(f.id as 'all' | 'review' | 'low')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap cursor-pointer ${
                filterMode === f.id
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg shrink-0">
          <button
            type="button"
            onClick={() => setSubView('table')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap cursor-pointer ${
              subView === 'table'
                ? 'bg-white text-teal-800 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Bảng điểm
          </button>
          <button
            type="button"
            onClick={() => setSubView('analysis')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap cursor-pointer ${
              subView === 'analysis'
                ? 'bg-white text-teal-800 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Phân tích câu sai
          </button>
        </div>
      </div>

      {loading ? (
        <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-3 animate-pulse">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-10 bg-slate-100 rounded" />
          ))}
        </div>
      ) : results.length === 0 ? (
        <div className="bg-white border border-dashed border-slate-300 rounded-xl p-10 text-center space-y-3 text-sm text-slate-600">
          <p>
            Lớp này chưa có bài chấm nào. Chuyển sang mục <strong>Chấm bài</strong> để chụp ảnh bài làm hoặc thêm điểm trực tiếp.
          </p>
          {activeClass && (
            <button
              type="button"
              onClick={openAddModal}
              className="inline-flex items-center gap-1.5 px-4 py-2.5 text-sm font-medium text-white bg-teal-700 rounded-lg hover:bg-teal-800 min-h-[42px] cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>Thêm kết quả học sinh</span>
            </button>
          )}
        </div>
      ) : subView === 'analysis' ? (
        <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
          <table className="w-full text-left border-collapse text-sm">
            <thead>
              <tr className="border-b border-slate-200 text-xs font-medium text-slate-500 bg-slate-50/70">
                <th className="py-3 px-4">Câu</th>
                <th className="py-3 px-4">Loại</th>
                <th className="py-3 px-4">Chủ đề</th>
                <th className="py-3 px-4 text-right">Số HS sai</th>
                <th className="py-3 px-4 text-right">Tỷ lệ sai</th>
                <th className="py-3 px-4">Lỗi phổ biến</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {itemAnalysis.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-8 text-center text-slate-500">
                    Không có câu sai nào trong lớp này.
                  </td>
                </tr>
              ) : (
                itemAnalysis.map((row) => (
                  <tr key={row.q} className="hover:bg-slate-50/80">
                    <td className="py-3 px-4 font-mono font-semibold text-slate-900">{row.q}</td>
                    <td className="py-3 px-4 text-slate-600">{row.kind}</td>
                    <td className="py-3 px-4 text-slate-700">{row.topic}</td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-rose-700 font-medium">
                      {row.wrongCount}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-900">
                      {row.rate}%
                    </td>
                    <td className="py-3 px-4 text-slate-600">{row.commonWrong}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      ) : (
        <>
          {/* Desktop High-Density Table */}
          <div className="hidden md:block bg-white border border-slate-200 rounded-xl overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-xs font-medium text-slate-500 bg-slate-50/70">
                  <th className="py-3 px-4">Học sinh</th>
                  <th className="py-3 px-3">SBD</th>
                  <th className="py-3 px-3">Mã đề</th>
                  <th className="py-3 px-3 text-right">Điểm TN</th>
                  <th className="py-3 px-3 text-right">Điểm TL</th>
                  <th className="py-3 px-3 text-right">Tổng</th>
                  <th className="py-3 px-3 text-right">Tổng làm tròn</th>
                  <th className="py-3 px-4">Các câu sai</th>
                  <th className="py-3 px-4">Đáp án TN đúng</th>
                  <th className="py-3 px-3">Trạng thái</th>
                  <th className="py-3 px-3 text-right">Thao tác</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filtered.map((r) => {
                  const mcqCorrectStr = formatWrongMcqCorrectKeys(r);
                  return (
                  <tr
                    key={r.id}
                    onClick={() => openEditor(r)}
                    className="hover:bg-slate-50 cursor-pointer transition-colors"
                  >
                    <td className="py-2.5 px-4 font-medium text-slate-900">{r.studentName}</td>
                    <td className="py-2.5 px-3 font-mono text-xs text-slate-600 tabular-nums">
                      {r.studentCode || '—'}
                    </td>
                    <td className="py-2.5 px-3 font-mono text-xs text-slate-600">{r.examCode}</td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-700">
                      {r.mcqScore.toFixed(2)}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-700">
                      {r.essayScore.toFixed(2)}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono font-bold tabular-nums text-slate-900">
                      {r.totalScore.toFixed(2)}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono font-bold tabular-nums text-teal-800">
                      {roundScoreOneDecimal(r.totalScore).toFixed(1)}
                    </td>
                    <td className="py-2.5 px-4 text-xs text-rose-700 max-w-[220px] truncate" title={isManualResult(r) ? 'Nhập thủ công' : r.wrongList.join(', ')}>
                      {isManualResult(r) ? (
                        <span className="text-slate-500">Nhập thủ công</span>
                      ) : r.wrongList.length > 0 ? (
                        r.wrongList.join(', ')
                      ) : (
                        'Đúng hết'
                      )}
                    </td>
                    <td className="py-2.5 px-4 text-xs font-mono text-teal-800 max-w-[240px] truncate" title={mcqCorrectStr}>
                      {mcqCorrectStr || '—'}
                    </td>
                    <td className="py-2.5 px-3 text-xs whitespace-nowrap">
                      {r.needsReview ? (
                        <span className="inline-flex items-center gap-1 text-amber-700 font-medium">
                          <AlertTriangle className="w-3.5 h-3.5" />
                          Rà soát
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-emerald-700">
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          {classifyScore(r.totalScore, r.maxScore)}
                        </span>
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-right">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setDeleteError('');
                          setDeleteTarget(r);
                        }}
                        title={`Xóa kết quả của ${r.studentName}`}
                        aria-label={`Xóa kết quả của ${r.studentName}`}
                        className="p-1.5 text-slate-400 hover:text-rose-700 hover:bg-rose-50 rounded transition-colors cursor-pointer"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </td>
                  </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Mobile Touch-Friendly Card List */}
          <div className="md:hidden bg-white border border-slate-200 rounded-xl divide-y divide-slate-100 overflow-hidden">
            {filtered.map((r) => {
              const mcqCorrectStr = formatWrongMcqCorrectKeys(r);
              return (
                <div
                  key={r.id}
                  onClick={() => openEditor(r)}
                  className="w-full text-left px-4 py-3.5 flex items-center gap-2.5 active:bg-slate-50 min-h-[64px] cursor-pointer"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <p className="text-sm font-semibold text-slate-900 truncate">
                        {r.studentName}
                      </p>
                      {r.needsReview && (
                        <AlertTriangle className="w-3.5 h-3.5 text-amber-700 shrink-0" />
                      )}
                    </div>
                    <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
                      {r.studentCode ? `SBD ${r.studentCode} · ` : ''}
                      {r.examCode ? `Mã ${r.examCode} · ` : ''}
                      {isManualResult(r)
                        ? 'Nhập thủ công'
                        : r.wrongList.length > 0
                          ? `Sai ${r.wrongList.length} câu`
                          : 'Đúng hết'}
                    </p>
                    {r.wrongList.length > 0 && (
                      <p className="text-xs text-rose-700 mt-0.5 truncate">
                        Sai: {r.wrongList.join(', ')}
                      </p>
                    )}
                    {mcqCorrectStr && (
                      <p className="text-xs font-mono text-teal-800 mt-0.5 truncate">
                        Đáp án TN đúng: {mcqCorrectStr}
                      </p>
                    )}
                  </div>
                  <div className="text-right shrink-0">
                    <p className="text-lg font-mono font-bold text-teal-800 tabular-nums">
                      {roundScoreOneDecimal(r.totalScore).toFixed(1)}
                    </p>
                    <p className="text-[11px] text-slate-500 font-mono tabular-nums">
                      Gốc {r.totalScore.toFixed(2)} · {classifyScore(r.totalScore, r.maxScore)}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setDeleteError('');
                      setDeleteTarget(r);
                    }}
                    aria-label={`Xóa kết quả của ${r.studentName}`}
                    className="p-2.5 text-slate-400 hover:text-rose-700 hover:bg-rose-50 rounded-lg shrink-0 min-w-[40px] min-h-[40px] flex items-center justify-center cursor-pointer"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                  <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
                </div>
              );
            })}
          </div>
        </>
      )}

      {/* Detail & Manual Correction Drawer / Modal */}
      {editing && (
        <div
          className="fixed inset-0 z-50 bg-black/40 backdrop-blur-[2px] flex items-end md:items-center justify-center p-0 md:p-4"
          onClick={() => setEditing(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full md:max-w-2xl max-h-[90vh] bg-white rounded-t-2xl md:rounded-xl border border-slate-200 flex flex-col overflow-hidden"
          >
            <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200">
              <div>
                <h2 className="text-base font-semibold text-slate-900">Chi tiết & chỉnh sửa bài chấm</h2>
                <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
                  TN: {previewMcqScore.toFixed(2)}đ · TL: {previewEssayScore.toFixed(2)}đ · Tổng:{' '}
                  <strong className={previewTotalScore > editing.maxScore + 0.001 ? 'text-rose-700' : 'text-teal-800'}>
                    {previewTotalScore.toFixed(2)}
                  </strong>
                  /{editing.maxScore}đ
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditing(null)}
                className="p-2 text-slate-500 hover:text-slate-900 rounded-lg cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-5">
              {editError && (
                <div className="text-xs sm:text-sm text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-3.5 py-2.5">
                  {editError}
                </div>
              )}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-slate-700">Họ và tên</span>
                  <input
                    type="text"
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-slate-700">SBD / Mã HS</span>
                  <input
                    type="text"
                    value={editCode}
                    onChange={(e) => setEditCode(e.target.value)}
                    className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-slate-700">Mã đề</span>
                  {editingExam ? (
                    <select
                      value={editExamCode}
                      onChange={(e) => setEditExamCode(e.target.value)}
                      className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg bg-white"
                    >
                      {editingExam.examCodes.map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      type="text"
                      value={editExamCode}
                      onChange={(e) => setEditExamCode(e.target.value)}
                      className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
                    />
                  )}
                </label>
              </div>

              {editingIsManual ? (
                <div className="space-y-3">
                  <p className="text-xs font-semibold text-teal-800">
                    Điểm nhập thủ công (không cần chi tiết từng câu trắc nghiệm)
                  </p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <label className="block space-y-1">
                      <span className="text-xs font-medium text-slate-700">Tổng điểm trắc nghiệm</span>
                      <input
                        type="text"
                        inputMode="decimal"
                        placeholder="0"
                        value={editMcqScoreInput}
                        onChange={(e) => {
                          if (!/^[0-9.,]*$/.test(e.target.value)) return;
                          setEditMcqScoreInput(e.target.value);
                        }}
                        className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg tabular-nums min-h-[42px]"
                      />
                    </label>
                    <label className="block space-y-1">
                      <span className="text-xs font-medium text-slate-700">Điểm tự luận</span>
                      <input
                        type="text"
                        inputMode="decimal"
                        placeholder="0"
                        value={editManualEssayInput}
                        onChange={(e) => {
                          if (!/^[0-9.,]*$/.test(e.target.value)) return;
                          setEditManualEssayInput(e.target.value);
                        }}
                        className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg tabular-nums min-h-[42px]"
                      />
                    </label>
                  </div>
                </div>
              ) : (
                <>
                  {editEssay.length > 0 && (
                    <div className="space-y-2">
                      <h3 className="text-xs font-semibold text-teal-800">
                        Điểm tự luận (giáo viên tự nhập)
                      </h3>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        {editEssay.map((es, idx) => (
                          <div key={es.q} className="border border-slate-200 bg-slate-50/60 rounded-lg p-3 space-y-2">
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-xs font-mono font-semibold text-teal-800">{es.q}</span>
                              <label className="inline-flex items-center gap-1.5 text-xs">
                                <span>Điểm</span>
                                <input
                                  type="text"
                                  inputMode="decimal"
                                  value={editEssayScoreInputs[idx] ?? String(es.score)}
                                  onChange={(e) => {
                                    const rawVal = e.target.value;
                                    if (!/^[0-9.,]*$/.test(rawVal)) return;
                                    setEditEssayScoreInputs((prev) =>
                                      prev.map((val, i) => (i === idx ? rawVal : val))
                                    );
                                  }}
                                  className="w-16 text-right font-mono px-2 py-1 bg-white border border-slate-300 rounded tabular-nums"
                                />
                                <span className="text-slate-500">/{es.maxPoints}</span>
                              </label>
                            </div>
                            <input
                              type="text"
                              value={es.note}
                              onChange={(e) =>
                                setEditEssay((prev) =>
                                  prev.map((it, i) => (i === idx ? { ...it, note: e.target.value } : it))
                                )
                              }
                              placeholder="Ghi chú tự luận (tùy chọn)"
                              className="w-full text-xs px-2.5 py-1.5 bg-white border border-slate-200 rounded"
                            />
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {editingVersion && editingVersion.mcqItems.length > 0 && (
                    <div className="space-y-2">
                      <h3 className="text-xs font-semibold text-slate-700">
                        Đáp án trắc nghiệm HS (chỉnh để tự chấm lại)
                      </h3>
                      <div className="grid grid-cols-3 sm:grid-cols-5 gap-2">
                        {editingVersion.mcqItems.map((m) => {
                          const val = editAnswers[`M${m.q}`] || '';
                          const ok = val.toUpperCase() === m.answer.toUpperCase();
                          return (
                            <div
                              key={m.q}
                              className={`flex items-center justify-between px-2.5 py-1.5 rounded-lg border text-xs ${
                                ok ? 'border-emerald-200 bg-emerald-50/40' : 'border-rose-200 bg-rose-50/50'
                              }`}
                            >
                              <span className="font-mono text-slate-600">C{m.q}</span>
                              <select
                                value={val}
                                onChange={(e) =>
                                  setEditAnswers((prev) => ({ ...prev, [`M${m.q}`]: e.target.value }))
                                }
                                className="font-mono font-bold bg-transparent focus:outline-none cursor-pointer"
                              >
                                <option value="">-</option>
                                {['A', 'B', 'C', 'D'].map((opt) => (
                                  <option key={opt} value={opt}>
                                    {opt}
                                  </option>
                                ))}
                              </select>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </>
              )}

              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-700">Ghi chú giáo viên</span>
                <input
                  type="text"
                  value={editNote}
                  onChange={(e) => setEditNote(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </label>
            </div>

            <div className="flex items-center justify-between gap-2 px-5 py-3.5 border-t border-slate-200 bg-slate-50">
              <button
                type="button"
                onClick={() => {
                  setDeleteError('');
                  setDeleteTarget(editing);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-sm font-medium text-rose-700 bg-rose-50 border border-rose-200 rounded-lg hover:bg-rose-100 min-h-[40px] cursor-pointer"
              >
                <Trash2 className="w-4 h-4" />
                <span>Xóa bài</span>
              </button>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setEditing(null)}
                  className="px-4 py-2 text-sm text-slate-700 border border-slate-300 bg-white rounded-lg hover:bg-slate-50 min-h-[40px] cursor-pointer"
                >
                  Hủy
                </button>
                <button
                  type="button"
                  onClick={handleSaveEdit}
                  disabled={savingEdit}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-semibold text-white bg-teal-700 rounded-lg hover:bg-teal-800 disabled:opacity-60 min-h-[40px] cursor-pointer"
                >
                  <Save className="w-4 h-4" />
                  <span>
                    {savingEdit
                      ? 'Đang lưu...'
                      : editingIsManual
                        ? 'Lưu thay đổi'
                        : 'Lưu & tính lại điểm'}
                  </span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {deleteTarget && (
        <div
          className="fixed inset-0 z-[60] bg-black/50 backdrop-blur-[2px] flex items-center justify-center p-4"
          onClick={() => {
            if (!deleting) setDeleteTarget(null);
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md bg-white rounded-xl border border-slate-200 p-5 space-y-4 shadow-xl"
          >
            <div className="space-y-1.5">
              <h3 className="text-base font-semibold text-slate-900">
                Xác nhận xóa kết quả học sinh
              </h3>
              <p className="text-sm text-slate-600">
                Bạn có chắc muốn xóa bài chấm của{' '}
                <strong className="text-slate-900">{deleteTarget.studentName}</strong>
                {deleteTarget.studentCode ? ` (SBD ${deleteTarget.studentCode})` : ''} —{' '}
                <span className="font-mono font-semibold text-slate-900">
                  {deleteTarget.totalScore.toFixed(2)}/{deleteTarget.maxScore}đ
                </span>
                ? Thao tác này không thể hoàn tác.
              </p>
            </div>
            {deleteError && (
              <p className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-3 py-2">
                {deleteError}
              </p>
            )}
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={deleting}
                onClick={() => setDeleteTarget(null)}
                className="px-4 py-2 text-sm text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-50 min-h-[40px] cursor-pointer"
              >
                Hủy
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={handleConfirmDelete}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-semibold text-white bg-rose-700 rounded-lg hover:bg-rose-800 disabled:opacity-60 min-h-[40px] cursor-pointer"
              >
                <Trash2 className="w-4 h-4" />
                <span>{deleting ? 'Đang xóa...' : 'Xóa kết quả'}</span>
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Add Student Result Modal */}
      {showAddModal && (
        <div
          className="fixed inset-0 z-50 bg-black/40 backdrop-blur-[2px] flex items-end md:items-center justify-center p-0 md:p-4"
          onClick={() => {
            if (!addingResult) setShowAddModal(false);
          }}
        >
          <form
            onSubmit={handleAddStudent}
            onClick={(e) => e.stopPropagation()}
            className="w-full md:max-w-lg max-h-[90vh] bg-white rounded-t-2xl md:rounded-xl border border-slate-200 flex flex-col overflow-hidden"
          >
            <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200">
              <div>
                <h2 className="text-base font-semibold text-slate-900">
                  Thêm kết quả học sinh
                </h2>
                <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
                  {activeClass ? `Lớp ${activeClass.name}` : ''} · Tổng:{' '}
                  <strong className={addPreviewTotal > addMaxScore + 0.001 ? 'text-rose-700' : 'text-teal-800'}>
                    {addPreviewTotal.toFixed(2)}
                  </strong>
                  /{addMaxScore}đ
                </p>
              </div>
              <button
                type="button"
                disabled={addingResult}
                onClick={() => setShowAddModal(false)}
                className="p-2 text-slate-500 hover:text-slate-900 rounded-lg cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-4">
              {addError && (
                <div className="text-xs sm:text-sm text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-3.5 py-2.5">
                  {addError}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="block space-y-1 sm:col-span-2">
                  <span className="text-xs font-medium text-slate-700">
                    Họ và tên học sinh <span className="text-rose-600">*</span>
                  </span>
                  <input
                    type="text"
                    required
                    placeholder="VD: Trần Thị Mai"
                    value={addName}
                    onChange={(e) => {
                      setAddName(e.target.value);
                      if (addError) setAddError('');
                    }}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[42px]"
                  />
                </label>

                <label className="block space-y-1">
                  <span className="text-xs font-medium text-slate-700">SBD / Mã HS (tùy chọn)</span>
                  <input
                    type="text"
                    placeholder="VD: 12015"
                    value={addCode}
                    onChange={(e) => setAddCode(e.target.value)}
                    className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg min-h-[42px]"
                  />
                </label>

                <label className="block space-y-1">
                  <span className="text-xs font-medium text-slate-700">Mã đề (tùy chọn)</span>
                  {addSelectedExam && addSelectedExam.examCodes.length > 0 ? (
                    <select
                      value={addExamCode}
                      onChange={(e) => setAddExamCode(e.target.value)}
                      className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg bg-white min-h-[42px]"
                    >
                      {addSelectedExam.examCodes.map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      type="text"
                      placeholder="VD: 101"
                      value={addExamCode}
                      onChange={(e) => setAddExamCode(e.target.value)}
                      className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg min-h-[42px]"
                    />
                  )}
                </label>

                <label className="block space-y-1 sm:col-span-2">
                  <span className="text-xs font-medium text-slate-700">Bộ đáp án / Đề kiểm tra</span>
                  {exams.length > 0 ? (
                    <select
                      value={addExamId}
                      onChange={(e) => {
                        const nextId = e.target.value;
                        setAddExamId(nextId);
                        const nextExam = exams.find((ex) => ex.id === nextId);
                        setAddExamCode(nextExam?.examCodes[0] || '');
                      }}
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white min-h-[42px]"
                    >
                      {exams.map((ex) => (
                        <option key={ex.id} value={ex.id}>
                          {ex.title} (thang {ex.maxScore}đ)
                        </option>
                      ))}
                    </select>
                  ) : (
                    <p className="text-xs text-slate-500 px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-lg">
                      Chưa có bộ đáp án — mặc định thang điểm 10đ
                    </p>
                  )}
                </label>

                <label className="block space-y-1">
                  <span className="text-xs font-medium text-slate-700">
                    Tổng điểm trắc nghiệm
                  </span>
                  <input
                    type="text"
                    inputMode="decimal"
                    placeholder="0"
                    value={addMcqInput}
                    onChange={(e) => {
                      if (!/^[0-9.,]*$/.test(e.target.value)) return;
                      setAddMcqInput(e.target.value);
                      if (addError) setAddError('');
                    }}
                    className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg tabular-nums min-h-[42px]"
                  />
                </label>

                <label className="block space-y-1">
                  <span className="text-xs font-medium text-slate-700">
                    Điểm tự luận
                  </span>
                  <input
                    type="text"
                    inputMode="decimal"
                    placeholder="0"
                    value={addEssayInput}
                    onChange={(e) => {
                      if (!/^[0-9.,]*$/.test(e.target.value)) return;
                      setAddEssayInput(e.target.value);
                      if (addError) setAddError('');
                    }}
                    className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg tabular-nums min-h-[42px]"
                  />
                </label>

                <label className="block space-y-1 sm:col-span-2">
                  <span className="text-xs font-medium text-slate-700">
                    Ghi chú (tùy chọn)
                  </span>
                  <input
                    type="text"
                    placeholder="VD: Chấm lại từ bài giấy..."
                    value={addNote}
                    onChange={(e) => setAddNote(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[42px]"
                  />
                </label>
              </div>
              <div className="bg-slate-50 border border-slate-200 rounded-lg px-3.5 py-2.5 flex items-center justify-between text-xs text-slate-600 tabular-nums">
                <span>
                  TN: <strong className="font-mono text-slate-900">{addPreviewMcq.toFixed(2)}đ</strong> · TL:{' '}
                  <strong className="font-mono text-slate-900">{addPreviewEssay.toFixed(2)}đ</strong>
                </span>
                <span className="text-sm font-mono font-bold text-teal-800">
                  {addPreviewTotal.toFixed(2)}/{addMaxScore}đ
                </span>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 px-5 py-3.5 border-t border-slate-200 bg-slate-50">
              <button
                type="button"
                disabled={addingResult}
                onClick={() => setShowAddModal(false)}
                className="px-4 py-2 text-sm text-slate-700 border border-slate-300 bg-white rounded-lg hover:bg-slate-50 min-h-[40px] cursor-pointer"
              >
                Hủy
              </button>
              <button
                type="submit"
                disabled={addingResult}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-semibold text-white bg-teal-700 rounded-lg hover:bg-teal-800 disabled:opacity-60 min-h-[40px] cursor-pointer"
              >
                <Save className="w-4 h-4" />
                <span>{addingResult ? 'Đang lưu...' : 'Lưu kết quả'}</span>
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Template Excel Export Modal */}
      {showTemplateModal && activeClass && (
        <TemplateExportModal
          ownerId={ownerId}
          activeClass={activeClass}
          results={results}
          onClose={() => setShowTemplateModal(false)}
        />
      )}
    </div>
  );
}
