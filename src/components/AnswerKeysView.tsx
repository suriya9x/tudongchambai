import { useRef, useState } from 'react';
import {
  Download,
  Upload,
  Trash2,
  RefreshCw,
  FileSpreadsheet,
  Save,
  Plus,
} from 'lucide-react';
import { ExamVersionData, ExamWithVersions } from '../types';
import { downloadSampleAnswerKeyExcel, parseAnswerKeyFile } from '../lib/excelUtils';

const SAMPLE_SHEET_IMG = '/src/assets/images/guide_sample_sheet_1797900493425.jpg';

interface AnswerKeysViewProps {
  exams: ExamWithVersions[];
  selectedExamId: string;
  onSelectExam: (examId: string) => void;
  onCreateExam: (data: {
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
  }) => Promise<void>;
  onSaveVersion: (examId: string, version: ExamVersionData) => Promise<void>;
  onDeleteExam: (exam: ExamWithVersions) => Promise<void>;
  onRegradeClass: (exam: ExamWithVersions) => Promise<void>;
  hasClassResults: boolean;
}

export function AnswerKeysView({
  exams,
  selectedExamId,
  onSelectExam,
  onCreateExam,
  onSaveVersion,
  onDeleteExam,
  onRegradeClass,
  hasClassResults,
}: AnswerKeysViewProps) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [selectedCode, setSelectedCode] = useState<string>('');
  const [uploading, setUploading] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [regrading, setRegrading] = useState(false);
  const [showGuide, setShowGuide] = useState(false);
  const [draftVersion, setDraftVersion] = useState<ExamVersionData | null>(null);

  // Quick manual exam form
  const [showManual, setShowManual] = useState(false);
  const [manualTitle, setManualTitle] = useState('');
  const [manualSubject, setManualSubject] = useState('Toán');
  const [manualCodes, setManualCodes] = useState('101, 102');
  const [manualMcqString, setManualMcqString] = useState('A,B,C,D,A,B,C,D,A,B');
  const [manualMcqPoint, setManualMcqPoint] = useState(0.5);
  const [manualEssayCount, setManualEssayCount] = useState(2);
  const [manualEssayPoints, setManualEssayPoints] = useState(2.5);

  const activeExam = exams.find((e) => e.id === selectedExamId) || exams[0] || null;
  const availableCodes = activeExam ? activeExam.examCodes : [];
  const currentCode =
    selectedCode && availableCodes.includes(selectedCode) ? selectedCode : availableCodes[0] || '';
  const activeVersion =
    (draftVersion && draftVersion.examId === activeExam?.id && draftVersion.examCode === currentCode
      ? draftVersion
      : activeExam?.versions[currentCode]) || null;

  async function handleFileUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    setError('');
    setMessage('');
    try {
      const parsed = await parseAnswerKeyFile(file);
      if (parsed.warnings.length > 0 && parsed.versions.length === 0) {
        setError(parsed.warnings[0]);
        return;
      }
      await onCreateExam({
        title: parsed.title,
        subject: parsed.subject,
        maxScore: parsed.maxScore,
        versions: parsed.versions,
      });
      setMessage(
        `Đã nạp bộ đáp án "${parsed.title}" với ${parsed.versions.length} mã đề (${parsed.versions
          .map((v) => v.examCode)
          .join(', ')}).`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Không thể đọc file đáp án.');
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  }

  async function handleManualCreate(e: React.FormEvent) {
    e.preventDefault();
    setUploading(true);
    setError('');
    setMessage('');
    try {
      const codes = manualCodes
        .split(/[\s,;]+/)
        .map((c) => c.trim().replace(/[^a-zA-Z0-9_-]/g, ''))
        .filter(Boolean)
        .slice(0, 12);
      const ansList = manualMcqString
        .toUpperCase()
        .split(/[\s,;]+/)
        .map((a) => a.trim().slice(0, 1))
        .filter((a) => ['A', 'B', 'C', 'D'].includes(a));

      if (codes.length === 0) {
        setError('Vui lòng nhập ít nhất 1 mã đề.');
        return;
      }

      const versions = codes.map((code) => ({
        examCode: code,
        mcqItems: ansList.map((ans, idx) => ({
          q: idx + 1,
          answer: ans,
          points: manualMcqPoint,
          topic: 'Trắc nghiệm',
        })),
        tfItems: [],
        saItems: [],
        essayItems: Array.from({ length: Math.max(0, manualEssayCount) }, (_, idx) => ({
          q: `TL${idx + 1}`,
          prompt: `Câu tự luận ${idx + 1}`,
          modelAnswer: 'Điền đáp án mẫu / từ khóa cần có',
          maxPoints: manualEssayPoints,
          rubric: '',
          topic: 'Tự luận',
        })),
      }));

      const maxScore = Math.max(
        1,
        Math.round(
          (ansList.length * manualMcqPoint + Math.max(0, manualEssayCount) * manualEssayPoints) * 100
        ) / 100
      );

      await onCreateExam({
        title: manualTitle.trim() || 'Đề kiểm tra mới',
        subject: manualSubject.trim() || 'Tổng hợp',
        maxScore,
        versions,
      });
      setShowManual(false);
      setManualTitle('');
      setMessage(`Đã tạo nhanh bộ đáp án gồm ${codes.length} mã đề.`);
    } finally {
      setUploading(false);
    }
  }

  function updateMcqDraft(idx: number, field: 'answer' | 'points' | 'topic', value: string | number) {
    if (!activeVersion) return;
    const clone: ExamVersionData = {
      ...activeVersion,
      mcqItems: activeVersion.mcqItems.map((m, i) => (i === idx ? { ...m, [field]: value } : m)),
    };
    setDraftVersion(clone);
  }

  function updateTfDraft(idx: number, field: 'answer' | 'points' | 'topic', value: string | number) {
    if (!activeVersion) return;
    const clone: ExamVersionData = {
      ...activeVersion,
      tfItems: activeVersion.tfItems.map((t, i) => (i === idx ? { ...t, [field]: value } : t)),
    };
    setDraftVersion(clone);
  }

  function updateSaDraft(idx: number, field: 'answer' | 'points' | 'topic', value: string | number) {
    if (!activeVersion) return;
    const clone: ExamVersionData = {
      ...activeVersion,
      saItems: activeVersion.saItems.map((s, i) => (i === idx ? { ...s, [field]: value } : s)),
    };
    setDraftVersion(clone);
  }

  function updateEssayDraft(
    idx: number,
    field: 'prompt' | 'modelAnswer' | 'maxPoints' | 'rubric',
    value: string | number
  ) {
    if (!activeVersion) return;
    const clone: ExamVersionData = {
      ...activeVersion,
      essayItems: activeVersion.essayItems.map((es, i) =>
        i === idx ? { ...es, [field]: value } : es
      ),
    };
    setDraftVersion(clone);
  }

  async function handleSaveDraft() {
    if (!activeExam || !draftVersion) return;
    setSaving(true);
    setMessage('');
    try {
      await onSaveVersion(activeExam.id, draftVersion);
      setDraftVersion(null);
      setMessage(`Đã lưu thay đổi mã đề ${draftVersion.examCode}.`);
    } finally {
      setSaving(false);
    }
  }

  async function handleRegrade() {
    if (!activeExam) return;
    setRegrading(true);
    setMessage('');
    try {
      await onRegradeClass(activeExam);
      setMessage('Đã chấm lại toàn bộ lớp bằng bộ đáp án mới (0 token AI).');
    } finally {
      setRegrading(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">Bộ đáp án đề thi</h1>
          <p className="text-sm text-slate-600 mt-1">
            Đề xuất dùng file Excel (.xlsx) 3 sheet: TracNghiem, TuLuan và ThongTinDe
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={downloadSampleAnswerKeyExcel}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 min-h-[40px] cursor-pointer"
          >
            <Download className="w-4 h-4" />
            <span>Tải file mẫu Excel</span>
          </button>
          <button
            type="button"
            onClick={() => setShowManual((v) => !v)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 min-h-[40px] cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>Nhập nhanh</span>
          </button>
          <button
            type="button"
            onClick={() => fileRef.current?.click()}
            disabled={uploading}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-teal-700 rounded-lg hover:bg-teal-800 disabled:opacity-60 min-h-[40px] cursor-pointer"
          >
            <Upload className="w-4 h-4" />
            <span>{uploading ? 'Đang nạp...' : 'Tải lên đáp án (.xlsx)'}</span>
          </button>
          <input
            ref={fileRef}
            type="file"
            accept=".xlsx,.xls,.csv"
            className="hidden"
            onChange={handleFileUpload}
          />
        </div>
      </div>

      {message && (
        <div className="text-sm text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg px-4 py-2.5">
          {message}
        </div>
      )}
      {error && (
        <div className="text-sm text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-4 py-2.5">
          {error}
        </div>
      )}

      {/* Format Proposal & Guide Toggle */}
      <div className="bg-white border border-slate-200 rounded-xl p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              Cấu trúc file đáp án khuyến nghị (.xlsx / .csv)
            </h2>
            <p className="text-xs text-slate-600 mt-1">
              Sheet <span className="font-mono font-medium">TracNghiem</span> (MaDe, Cau, Loai: MCQ/TF/SA, DapAn, Diem, ChuDe) · Sheet <span className="font-mono font-medium">TuLuan</span> (MaDe, Cau, NoiDung, DapAnMau, DiemToiDa, ThangCham)
            </p>
          </div>
          <button
            type="button"
            onClick={() => setShowGuide((v) => !v)}
            className="text-xs font-medium text-teal-700 hover:underline whitespace-nowrap cursor-pointer"
          >
            {showGuide ? 'Ẩn hướng dẫn chụp ảnh' : 'Xem hướng dẫn phiếu & file'}
          </button>
        </div>

        {showGuide && (
          <div className="mt-5 pt-5 border-t border-slate-200 grid grid-cols-1 md:grid-cols-12 gap-6 items-start">
            <div className="md:col-span-4">
              <div className="rounded-lg overflow-hidden border border-slate-200 bg-slate-100 aspect-[3/4] max-w-[240px]">
                <img
                  src={SAMPLE_SHEET_IMG}
                  alt="Mẫu phiếu trả lời trắc nghiệm chụp phẳng rõ nét"
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-cover"
                />
              </div>
            </div>
            <div className="md:col-span-8 space-y-3 text-sm text-slate-700 leading-relaxed">
              <p>
                <strong>Vì sao nên dùng Excel (.xlsx)?</strong> Mỗi bộ đề chứa đồng thời cả trắc nghiệm (nhiều lựa chọn A/B/C/D, Đúng/Sai 4 ý 2025, Trả lời ngắn) và thang chấm tự luận cho 4–8 mã đề trong duy nhất 1 file nhẹ dưới 50 KB.
              </p>
              <p>
                <strong>Tiết kiệm token AI tối đa:</strong> Khi bạn tải file Excel lên, hệ thống lưu đáp án chuẩn ở định dạng có cấu trúc. AI chỉ cần đọc các ô tô và câu viết tay của học sinh (không gửi lại cả đề thi dài), còn toàn bộ việc so khớp & tính điểm trắc nghiệm chạy bằng thuật toán tất định (0 token).
              </p>
              <p>
                <strong>Mẹo chụp ảnh nhanh trên điện thoại:</strong> Đặt phiếu phẳng nơi đủ sáng, tránh bóng tay che mã đề và SBD, bật chế độ nén <em>Siêu nhanh</em> nếu chỉ có trắc nghiệm để gửi 50 ảnh chỉ trong vài chục giây.
              </p>
            </div>
          </div>
        )}
      </div>

      {/* Quick Manual Form */}
      {showManual && (
        <form
          onSubmit={handleManualCreate}
          className="bg-white border border-slate-200 rounded-xl p-5 space-y-4"
        >
          <h2 className="text-base font-semibold text-slate-900">Tạo nhanh bộ đáp án trực tiếp</h2>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-700">Tên bài kiểm tra</span>
              <input
                type="text"
                required
                placeholder="VD: Kiểm tra 15 phút chương 2"
                value={manualTitle}
                onChange={(e) => setManualTitle(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </label>
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-700">Môn học</span>
              <input
                type="text"
                value={manualSubject}
                onChange={(e) => setManualSubject(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </label>
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-700">Các mã đề (cách nhau dấu phẩy)</span>
              <input
                type="text"
                value={manualCodes}
                onChange={(e) => setManualCodes(e.target.value)}
                className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
              />
            </label>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
            <label className="block space-y-1.5 sm:col-span-2">
              <span className="text-xs font-medium text-slate-700">Đáp án trắc nghiệm (VD: A,B,C,D...)</span>
              <input
                type="text"
                value={manualMcqString}
                onChange={(e) => setManualMcqString(e.target.value)}
                className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
              />
            </label>
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-700">Điểm/câu TN</span>
              <input
                type="number"
                step="0.05"
                min="0.05"
                value={manualMcqPoint}
                onChange={(e) => setManualMcqPoint(Number(e.target.value) || 0.25)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg tabular-nums"
              />
            </label>
            <div className="grid grid-cols-2 gap-2">
              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-slate-700">Số câu TL</span>
                <input
                  type="number"
                  min={0}
                  max={10}
                  value={manualEssayCount}
                  onChange={(e) => setManualEssayCount(Number(e.target.value) || 0)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg tabular-nums"
                />
              </label>
              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-slate-700">Điểm/câu TL</span>
                <input
                  type="number"
                  step="0.25"
                  min="0.25"
                  value={manualEssayPoints}
                  onChange={(e) => setManualEssayPoints(Number(e.target.value) || 1)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg tabular-nums"
                />
              </label>
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowManual(false)}
              className="px-4 py-2 text-sm text-slate-600 border border-slate-300 rounded-lg hover:bg-slate-50"
            >
              Đóng
            </button>
            <button
              type="submit"
              disabled={uploading}
              className="px-4 py-2 text-sm font-medium text-white bg-teal-700 rounded-lg hover:bg-teal-800"
            >
              Tạo bộ đáp án
            </button>
          </div>
        </form>
      )}

      {/* Existing Exams Selector + Editor */}
      {exams.length === 0 ? (
        <div className="bg-white border border-dashed border-slate-300 rounded-xl p-10 text-center space-y-3">
          <FileSpreadsheet className="w-8 h-8 text-slate-400 mx-auto" />
          <h3 className="text-base font-semibold text-slate-900">Chưa có bộ đáp án nào</h3>
          <p className="text-sm text-slate-600 max-w-md mx-auto">
            Tải file mẫu Excel để xem định dạng chuẩn, sau đó nhấn Tải lên đáp án (.xlsx) để bắt đầu chấm thi.
          </p>
          <div className="pt-2 flex flex-wrap justify-center gap-2">
            <button
              type="button"
              onClick={downloadSampleAnswerKeyExcel}
              className="px-4 py-2.5 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 min-h-[44px] cursor-pointer"
            >
              Tải file mẫu Excel
            </button>
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              className="px-4 py-2.5 text-sm font-medium text-white bg-teal-700 rounded-lg hover:bg-teal-800 min-h-[44px] cursor-pointer"
            >
              Chọn file đáp án
            </button>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Exam List */}
          <div className="lg:col-span-4 space-y-2">
            {exams.map((ex) => {
              const active = ex.id === activeExam?.id;
              return (
                <div
                  key={ex.id}
                  onClick={() => {
                    onSelectExam(ex.id);
                    setSelectedCode(ex.examCodes[0] || '');
                    setDraftVersion(null);
                  }}
                  className={`p-4 rounded-xl border cursor-pointer transition-colors ${
                    active
                      ? 'bg-teal-50/60 border-teal-600'
                      : 'bg-white border-slate-200 hover:border-slate-300'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-slate-900 truncate">{ex.title}</p>
                      <p className="text-xs text-slate-500 mt-1">
                        {ex.subject} · Thang {ex.maxScore}đ · {ex.examCodes.length} mã đề
                      </p>
                      <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
                        {ex.mcqCount} MCQ · {ex.tfCount} Đ/S · {ex.saCount} TLN · {ex.essayCount} TL
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onDeleteExam(ex);
                      }}
                      title="Xóa bộ đáp án"
                      className="p-1.5 text-slate-400 hover:text-rose-700 rounded cursor-pointer shrink-0"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Active Exam Code Editor */}
          {activeExam && activeVersion && (
            <div className="lg:col-span-8 bg-white border border-slate-200 rounded-xl p-5 space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-4">
                <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg overflow-x-auto no-scrollbar">
                  {activeExam.examCodes.map((code) => (
                    <button
                      key={code}
                      type="button"
                      onClick={() => {
                        setSelectedCode(code);
                        setDraftVersion(null);
                      }}
                      className={`px-3 py-1.5 text-xs font-mono font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        code === currentCode
                          ? 'bg-white text-teal-800 shadow-sm'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      Mã {code}
                    </button>
                  ))}
                </div>

                <div className="flex items-center gap-2">
                  {draftVersion && (
                    <button
                      type="button"
                      onClick={handleSaveDraft}
                      disabled={saving}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-teal-700 rounded-lg hover:bg-teal-800 min-h-[36px] cursor-pointer"
                    >
                      <Save className="w-3.5 h-3.5" />
                      <span>{saving ? 'Đang lưu...' : 'Lưu đáp án'}</span>
                    </button>
                  )}
                  {hasClassResults && (
                    <button
                      type="button"
                      onClick={handleRegrade}
                      disabled={regrading}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 min-h-[36px] cursor-pointer"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${regrading ? 'animate-spin' : ''}`} />
                      <span>Chấm lại (0 token)</span>
                    </button>
                  )}
                </div>
              </div>

              {/* MCQ Table */}
              {activeVersion.mcqItems.length > 0 && (
                <div className="space-y-2">
                  <h3 className="text-sm font-semibold text-slate-900">
                    Phần I: Trắc nghiệm ({activeVersion.mcqItems.length} câu)
                  </h3>
                  <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2">
                    {activeVersion.mcqItems.map((m, idx) => (
                      <div
                        key={m.q}
                        className="flex items-center justify-between gap-2 px-3 py-2 border border-slate-200 rounded-lg"
                      >
                        <span className="text-xs font-mono font-medium text-slate-500">C{m.q}</span>
                        <select
                          value={m.answer}
                          onChange={(e) => updateMcqDraft(idx, 'answer', e.target.value)}
                          className="text-sm font-mono font-semibold text-teal-800 bg-transparent focus:outline-none cursor-pointer"
                        >
                          {['A', 'B', 'C', 'D'].map((opt) => (
                            <option key={opt} value={opt}>
                              {opt}
                            </option>
                          ))}
                        </select>
                        <input
                          type="number"
                          step="0.05"
                          value={m.points}
                          onChange={(e) => updateMcqDraft(idx, 'points', Number(e.target.value) || 0)}
                          className="w-12 text-right text-xs text-slate-600 tabular-nums focus:outline-none"
                        />
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* True/False Section */}
              {activeVersion.tfItems.length > 0 && (
                <div className="space-y-2">
                  <h3 className="text-sm font-semibold text-slate-900">
                    Phần II: Đúng/Sai 4 ý ({activeVersion.tfItems.length} câu)
                  </h3>
                  <div className="space-y-2">
                    {activeVersion.tfItems.map((t, idx) => (
                      <div
                        key={t.q}
                        className="flex flex-wrap items-center gap-3 px-3 py-2 border border-slate-200 rounded-lg text-sm"
                      >
                        <span className="text-xs font-mono font-medium text-slate-500 w-10">
                          ĐS{t.q}
                        </span>
                        <input
                          type="text"
                          value={t.answer}
                          onChange={(e) => updateTfDraft(idx, 'answer', e.target.value.toUpperCase())}
                          className="w-28 font-mono text-sm px-2 py-1 border border-slate-200 rounded"
                        />
                        <input
                          type="text"
                          value={t.topic || ''}
                          onChange={(e) => updateTfDraft(idx, 'topic', e.target.value)}
                          placeholder="Chủ đề"
                          className="flex-1 min-w-[140px] text-xs px-2 py-1 border border-slate-200 rounded"
                        />
                        <input
                          type="number"
                          step="0.25"
                          value={t.points}
                          onChange={(e) => updateTfDraft(idx, 'points', Number(e.target.value) || 0)}
                          className="w-14 text-right text-xs tabular-nums px-2 py-1 border border-slate-200 rounded"
                        />
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Short Answer Section */}
              {activeVersion.saItems.length > 0 && (
                <div className="space-y-2">
                  <h3 className="text-sm font-semibold text-slate-900">
                    Phần III: Trả lời ngắn ({activeVersion.saItems.length} câu)
                  </h3>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {activeVersion.saItems.map((s, idx) => (
                      <div
                        key={s.q}
                        className="flex items-center gap-2 px-3 py-2 border border-slate-200 rounded-lg"
                      >
                        <span className="text-xs font-mono font-medium text-slate-500 w-12">
                          TLN{s.q}
                        </span>
                        <input
                          type="text"
                          value={s.answer}
                          onChange={(e) => updateSaDraft(idx, 'answer', e.target.value)}
                          className="flex-1 font-mono text-sm px-2 py-1 border border-slate-200 rounded"
                        />
                        <input
                          type="number"
                          step="0.25"
                          value={s.points}
                          onChange={(e) => updateSaDraft(idx, 'points', Number(e.target.value) || 0)}
                          className="w-14 text-right text-xs tabular-nums px-2 py-1 border border-slate-200 rounded"
                        />
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Essay Rubric Section */}
              {activeVersion.essayItems.length > 0 && (
                <div className="space-y-3">
                  <h3 className="text-sm font-semibold text-slate-900">
                    Phần IV: Thang chấm tự luận ({activeVersion.essayItems.length} câu)
                  </h3>
                  {activeVersion.essayItems.map((es, idx) => (
                    <div key={es.q} className="border border-slate-200 rounded-lg p-3.5 space-y-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-mono font-semibold text-teal-800">{es.q}</span>
                        <label className="inline-flex items-center gap-1.5 text-xs text-slate-600">
                          <span>Điểm tối đa</span>
                          <input
                            type="number"
                            step="0.25"
                            value={es.maxPoints}
                            onChange={(e) =>
                              updateEssayDraft(idx, 'maxPoints', Number(e.target.value) || 0)
                            }
                            className="w-16 text-right font-mono px-2 py-1 border border-slate-200 rounded tabular-nums"
                          />
                        </label>
                      </div>
                      <input
                        type="text"
                        value={es.prompt}
                        onChange={(e) => updateEssayDraft(idx, 'prompt', e.target.value)}
                        placeholder="Yêu cầu đề bài ngắn gọn"
                        className="w-full text-xs px-2.5 py-1.5 border border-slate-200 rounded"
                      />
                      <textarea
                        rows={2}
                        value={es.modelAnswer}
                        onChange={(e) => updateEssayDraft(idx, 'modelAnswer', e.target.value)}
                        placeholder="Đáp án mẫu / ý chính cần có"
                        className="w-full text-xs px-2.5 py-1.5 border border-slate-200 rounded"
                      />
                      <input
                        type="text"
                        value={es.rubric || ''}
                        onChange={(e) => updateEssayDraft(idx, 'rubric', e.target.value)}
                        placeholder="Thang điểm chi tiết (VD: Ý 1: 0.5đ; Kết luận: 0.5đ)"
                        className="w-full text-xs px-2.5 py-1.5 border border-slate-200 rounded"
                      />
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
