import { useRef, useState } from 'react';
import {
  Camera,
  Upload,
  Play,
  Square,
  Trash2,
  CheckCircle2,
  AlertTriangle,
  Loader2,
  XCircle,
} from 'lucide-react';
import {
  BatchQueueItem,
  ClassGroupData,
  CompressionPreset,
  ExamWithVersions,
  GradingResultData,
  ParsedAiSheet,
} from '../types';
import { compressExamImage, formatBytes, getPresetMeta } from '../lib/imageCompressor';
import { aiSheetToAnswersMap, evaluateStudentSheet } from '../lib/gradingEngine';
import { makeSafeId } from '../lib/firebase';

interface BatchGradeViewProps {
  ownerId: string;
  classes: ClassGroupData[];
  exams: ExamWithVersions[];
  selectedClassId: string;
  selectedExamId: string;
  onSelectClass: (classId: string) => void;
  onSelectExam: (examId: string) => void;
  onSaveResult: (result: Omit<GradingResultData, 'createdAt' | 'updatedAt'>) => Promise<void>;
  onGoToSetup: (target: 'overview' | 'keys') => void;
  onOpenResults: () => void;
}

export function BatchGradeView({
  ownerId,
  classes,
  exams,
  selectedClassId,
  selectedExamId,
  onSelectClass,
  onSelectExam,
  onSaveResult,
  onGoToSetup,
  onOpenResults,
}: BatchGradeViewProps) {
  const cameraRef = useRef<HTMLInputElement>(null);
  const galleryRef = useRef<HTMLInputElement>(null);
  const cancelRef = useRef(false);

  const [preset, setPreset] = useState<CompressionPreset>('balanced');
  const [concurrency, setConcurrency] = useState(3);
  const [defaultExamCode, setDefaultExamCode] = useState('');
  const [queue, setQueue] = useState<BatchQueueItem[]>([]);
  const [isRunning, setIsRunning] = useState(false);
  const [dragging, setDragging] = useState(false);

  const activeClass = classes.find((c) => c.id === selectedClassId) || classes[0] || null;
  const activeExam = exams.find((e) => e.id === selectedExamId) || exams[0] || null;

  const totalOrigBytes = queue.reduce((a, b) => a + b.originalSize, 0);
  const totalCompBytes = queue.reduce((a, b) => a + b.compressedSize, 0);
  const totalTokens = queue.reduce((a, b) => a + (b.tokensUsed || 0), 0);
  const doneCount = queue.filter((q) => q.status === 'done' || q.status === 'review').length;
  const errCount = queue.filter((q) => q.status === 'error').length;
  const queuedCount = queue.filter((q) => q.status === 'queued').length;

  async function enqueueFiles(fileList: FileList | File[]) {
    const files = Array.from(fileList).filter((f) => f.type.startsWith('image/')).slice(0, 60);
    if (files.length === 0) return;

    const placeholders: BatchQueueItem[] = files.map((file) => ({
      id: makeSafeId('img'),
      fileName: file.name,
      previewUrl: URL.createObjectURL(file),
      originalSize: file.size,
      compressedSize: file.size,
      status: 'compressing',
    }));

    setQueue((prev) => [...prev, ...placeholders]);

    // Compress in small parallel batches of 4 so mobile browsers stay silky smooth
    for (let i = 0; i < files.length; i += 4) {
      const sliceFiles = files.slice(i, i + 4);
      const sliceIds = placeholders.slice(i, i + 4).map((p) => p.id);
      await Promise.all(
        sliceFiles.map(async (file, idx) => {
          const itemId = sliceIds[idx];
          try {
            const comp = await compressExamImage(file, preset);
            setQueue((prev) =>
              prev.map((q) =>
                q.id === itemId
                  ? {
                      ...q,
                      compressedSize: comp.compressedSize,
                      compressedBase64: comp.base64,
                      mimeType: comp.mimeType,
                      status: 'queued',
                    }
                  : q
              )
            );
          } catch (err) {
            setQueue((prev) =>
              prev.map((q) =>
                q.id === itemId
                  ? {
                      ...q,
                      status: 'error',
                      errorMessage: err instanceof Error ? err.message : 'Lỗi nén ảnh',
                    }
                  : q
              )
            );
          }
        })
      );
    }
  }

  async function gradeSingleItem(item: BatchQueueItem): Promise<void> {
    if (!activeClass || !activeExam || !item.compressedBase64) return;
    const t0 = performance.now();

    setQueue((prev) =>
      prev.map((q) => (q.id === item.id ? { ...q, status: 'grading', errorMessage: undefined } : q))
    );

    const refCode = defaultExamCode || activeExam.examCodes[0];
    const refVersion = activeExam.versions[refCode] || Object.values(activeExam.versions)[0];

    try {
      const res = await fetch('/api/grade-sheet', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          imageBase64: item.compressedBase64,
          mimeType: item.mimeType || 'image/jpeg',
          mcqCount: activeExam.mcqCount,
          tfCount: activeExam.tfCount,
          saCount: activeExam.saCount,
          examCodes: activeExam.examCodes,
          essayRubric: refVersion?.essayItems || [],
        }),
      });

      const payload = await res.json();
      if (!res.ok) {
        throw new Error(payload?.error || `Lỗi máy chủ (${res.status})`);
      }

      const aiData = payload as ParsedAiSheet;
      const detectedCode = (aiData.examCode || '').trim();
      const matchedVersion =
        activeExam.versions[detectedCode] ||
        activeExam.versions[defaultExamCode] ||
        refVersion;

      if (!matchedVersion) {
        throw new Error('Không tìm thấy mã đề tương ứng trong bộ đáp án.');
      }

      const studentAnswers = aiSheetToAnswersMap(aiData);
      const evaluated = evaluateStudentSheet({
        id: makeSafeId('res'),
        ownerId,
        classId: activeClass.id,
        examId: activeExam.id,
        maxScore: activeExam.maxScore,
        version: matchedVersion,
        studentName: aiData.studentName || '',
        studentCode: aiData.studentCode || '',
        examCode: matchedVersion.examCode,
        studentAnswers,
        essayFeedback: aiData.essay || [],
        uncertain: aiData.uncertain || [],
        confidenceNote: aiData.confidenceNote || '',
      });

      await onSaveResult(evaluated);

      const tokensUsed = (aiData.usage?.inputTokens || 0) + (aiData.usage?.outputTokens || 0);
      const durationMs = Math.round(performance.now() - t0);

      setQueue((prev) =>
        prev.map((q) =>
          q.id === item.id
            ? {
                ...q,
                status: evaluated.needsReview ? 'review' : 'done',
                result: evaluated as GradingResultData,
                tokensUsed,
                durationMs,
                compressedBase64: undefined, // free memory on mobile!
              }
            : q
        )
      );
    } catch (err) {
      setQueue((prev) =>
        prev.map((q) =>
          q.id === item.id
            ? {
                ...q,
                status: 'error',
                errorMessage: err instanceof Error ? err.message : 'Lỗi đọc bài làm',
              }
            : q
        )
      );
    }
  }

  async function handleStartBatch() {
    if (!activeClass || !activeExam || isRunning) return;
    const pending = queue.filter((q) => q.status === 'queued' || q.status === 'error');
    if (pending.length === 0) return;

    cancelRef.current = false;
    setIsRunning(true);

    let cursor = 0;
    const workerCount = Math.min(Math.max(1, concurrency), pending.length);

    const workers = Array.from({ length: workerCount }, async () => {
      while (!cancelRef.current) {
        const idx = cursor;
        cursor += 1;
        if (idx >= pending.length) break;
        const item = pending[idx];
        if (!item.compressedBase64) continue;
        await gradeSingleItem(item);
      }
    });

    await Promise.all(workers);
    setIsRunning(false);
  }

  function handleClearDone() {
    setQueue((prev) => {
      prev.forEach((item) => {
        if (item.status === 'done' || item.status === 'review') {
          URL.revokeObjectURL(item.previewUrl);
        }
      });
      return prev.filter((item) => item.status !== 'done' && item.status !== 'review');
    });
  }

  function handleRemoveItem(id: string) {
    setQueue((prev) => {
      const target = prev.find((i) => i.id === id);
      if (target) URL.revokeObjectURL(target.previewUrl);
      return prev.filter((i) => i.id !== id);
    });
  }

  if (!activeClass || !activeExam) {
    return (
      <div className="bg-white border border-dashed border-slate-300 rounded-xl p-10 text-center space-y-4">
        <Camera className="w-8 h-8 text-slate-400 mx-auto" />
        <h2 className="text-lg font-semibold text-slate-900">
          Cần có lớp học và bộ đáp án trước khi chấm
        </h2>
        <p className="text-sm text-slate-600 max-w-md mx-auto">
          {!activeClass && !activeExam
            ? 'Hãy khởi tạo lớp học và tải lên file Excel đáp án trước khi chụp ảnh bài làm.'
            : !activeClass
              ? 'Hãy tạo ít nhất một lớp học để lưu kết quả chấm thi.'
              : 'Hãy tải lên hoặc nhập bộ đáp án để hệ thống đối chiếu điểm.'}
        </p>
        <div className="flex flex-wrap justify-center gap-3">
          {!activeClass && (
            <button
              type="button"
              onClick={() => onGoToSetup('overview')}
              className="px-4 py-2.5 text-sm font-medium text-white bg-teal-700 rounded-lg hover:bg-teal-800 min-h-[44px] cursor-pointer"
            >
              Tạo lớp học
            </button>
          )}
          {!activeExam && (
            <button
              type="button"
              onClick={() => onGoToSetup('keys')}
              className="px-4 py-2.5 text-sm font-medium text-white bg-teal-700 rounded-lg hover:bg-teal-800 min-h-[44px] cursor-pointer"
            >
              Nạp bộ đáp án
            </button>
          )}
        </div>
      </div>
    );
  }

  const presetMeta = getPresetMeta(preset);
  const savedPct =
    totalOrigBytes > 0 ? Math.max(0, Math.round((1 - totalCompBytes / totalOrigBytes) * 100)) : 0;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">Chụp & Chấm hàng loạt</h1>
        <p className="text-sm text-slate-600 mt-1">
          Tối ưu cho chụp trực tiếp bằng điện thoại và tải lên cả lớp 50 bài một lần
        </p>
      </div>

      {/* Controls Grid */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <label className="block space-y-1.5">
          <span className="text-xs font-medium text-slate-700">Lớp đang chấm</span>
          <select
            value={activeClass.id}
            onChange={(e) => onSelectClass(e.target.value)}
            className="w-full px-3 py-2.5 text-sm border border-slate-300 rounded-lg bg-white min-h-[44px]"
          >
            {classes.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name} ({c.gradedCount}/{c.targetCount})
              </option>
            ))}
          </select>
        </label>

        <label className="block space-y-1.5">
          <span className="text-xs font-medium text-slate-700">Bộ đáp án</span>
          <select
            value={activeExam.id}
            onChange={(e) => {
              onSelectExam(e.target.value);
              setDefaultExamCode('');
            }}
            className="w-full px-3 py-2.5 text-sm border border-slate-300 rounded-lg bg-white min-h-[44px]"
          >
            {exams.map((ex) => (
              <option key={ex.id} value={ex.id}>
                {ex.title}
              </option>
            ))}
          </select>
        </label>

        <label className="block space-y-1.5">
          <span className="text-xs font-medium text-slate-700">Mã đề dự phòng</span>
          <select
            value={defaultExamCode}
            onChange={(e) => setDefaultExamCode(e.target.value)}
            className="w-full px-3 py-2.5 text-sm font-mono border border-slate-300 rounded-lg bg-white min-h-[44px]"
          >
            <option value="">Tự động đọc trên phiếu</option>
            {activeExam.examCodes.map((code) => (
              <option key={code} value={code}>
                Mã {code}
              </option>
            ))}
          </select>
        </label>

        <label className="block space-y-1.5">
          <span className="text-xs font-medium text-slate-700">Luồng xử lý song song ({concurrency})</span>
          <input
            type="range"
            min={1}
            max={5}
            value={concurrency}
            onChange={(e) => setConcurrency(Number(e.target.value))}
            className="w-full accent-teal-700 mt-2.5"
          />
        </label>
      </div>

      {/* Compression Preset Selector */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg overflow-x-auto no-scrollbar">
          {(['fast', 'balanced', 'high'] as CompressionPreset[]).map((p) => {
            const meta = getPresetMeta(p);
            const active = preset === p;
            return (
              <button
                key={p}
                type="button"
                onClick={() => setPreset(p)}
                className={`px-3 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 min-h-[36px] cursor-pointer ${
                  active ? 'bg-white text-teal-800 shadow-sm' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {meta.label}
              </button>
            );
          })}
        </div>
        <p className="text-xs text-slate-600">{presetMeta.desc}</p>
      </div>

      {/* Capture / Upload Zone */}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          if (e.dataTransfer.files) enqueueFiles(e.dataTransfer.files);
        }}
        className={`rounded-xl border-2 border-dashed p-6 sm:p-8 text-center transition-colors ${
          dragging ? 'border-teal-600 bg-teal-50/50' : 'border-slate-300 bg-white'
        }`}
      >
        <div className="max-w-lg mx-auto space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <button
              type="button"
              onClick={() => cameraRef.current?.click()}
              className="inline-flex items-center justify-center gap-2 px-5 py-3.5 text-sm font-semibold text-white bg-teal-700 rounded-xl hover:bg-teal-800 active:scale-[0.99] transition-transform min-h-[52px] cursor-pointer"
            >
              <Camera className="w-5 h-5" />
              <span>Chụp bài làm (Camera)</span>
            </button>
            <button
              type="button"
              onClick={() => galleryRef.current?.click()}
              className="inline-flex items-center justify-center gap-2 px-5 py-3.5 text-sm font-semibold text-slate-800 bg-slate-100 border border-slate-300 rounded-xl hover:bg-slate-200/70 transition-colors min-h-[52px] cursor-pointer"
            >
              <Upload className="w-5 h-5" />
              <span>Chọn nhiều ảnh (tối đa 50)</span>
            </button>
          </div>
          <p className="text-xs text-slate-500">
            Hoặc kéo thả trực tiếp thư mục ảnh bài làm của cả lớp vào đây. Ảnh được tự động nén trước khi gửi.
          </p>
        </div>

        <input
          ref={cameraRef}
          type="file"
          accept="image/*"
          capture="environment"
          className="hidden"
          onChange={(e) => {
            if (e.target.files) enqueueFiles(e.target.files);
            e.target.value = '';
          }}
        />
        <input
          ref={galleryRef}
          type="file"
          accept="image/*"
          multiple
          className="hidden"
          onChange={(e) => {
            if (e.target.files) enqueueFiles(e.target.files);
            e.target.value = '';
          }}
        />
      </div>

      {/* Queue Action Bar & Live Bandwidth/Token Stats */}
      {queue.length > 0 && (
        <div className="space-y-4">
          <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600 tabular-nums">
              <span className="font-semibold text-slate-900">
                {doneCount}/{queue.length} bài hoàn tất
              </span>
              {errCount > 0 && <span className="text-rose-700">{errCount} lỗi</span>}
              <span>
                Nén: {formatBytes(totalOrigBytes)} → {formatBytes(totalCompBytes)} (-{savedPct}%)
              </span>
              {totalTokens > 0 && <span>Token AI: {totalTokens.toLocaleString('vi-VN')}</span>}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {isRunning ? (
                <button
                  type="button"
                  onClick={() => {
                    cancelRef.current = true;
                  }}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-rose-700 bg-rose-50 border border-rose-200 rounded-lg min-h-[40px] cursor-pointer"
                >
                  <Square className="w-4 h-4" />
                  <span>Dừng</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleStartBatch}
                  disabled={queuedCount + errCount === 0}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-semibold text-white bg-teal-700 rounded-lg hover:bg-teal-800 disabled:opacity-50 min-h-[40px] cursor-pointer"
                >
                  <Play className="w-4 h-4" />
                  <span>Chấm {queuedCount + errCount} bài</span>
                </button>
              )}
              {doneCount > 0 && (
                <>
                  <button
                    type="button"
                    onClick={handleClearDone}
                    className="px-3 py-2 text-xs font-medium text-slate-600 border border-slate-300 rounded-lg hover:bg-slate-50 min-h-[40px] cursor-pointer"
                  >
                    Dọn bài xong
                  </button>
                  <button
                    type="button"
                    onClick={onOpenResults}
                    className="px-3 py-2 text-xs font-medium text-teal-800 bg-teal-50 border border-teal-200 rounded-lg hover:bg-teal-100 min-h-[40px] cursor-pointer"
                  >
                    Xem bảng điểm
                  </button>
                </>
              )}
            </div>
          </div>

          {/* Queue Items List */}
          <div className="bg-white border border-slate-200 rounded-xl divide-y divide-slate-100 overflow-hidden">
            {queue.map((item) => (
              <div
                key={item.id}
                className="flex items-center gap-3 p-3 sm:px-4 hover:bg-slate-50/70 transition-colors"
              >
                <img
                  src={item.previewUrl}
                  alt={item.fileName}
                  className="w-12 h-14 object-cover rounded-md border border-slate-200 shrink-0 bg-slate-100"
                />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <p className="text-sm font-medium text-slate-900 truncate max-w-[200px] sm:max-w-xs">
                      {item.result ? item.result.studentName : item.fileName}
                    </p>
                    {item.result && (
                      <span className="text-xs font-mono text-slate-500">
                        {item.result.studentCode ? `SBD ${item.result.studentCode} · ` : ''}
                        Mã {item.result.examCode}
                      </span>
                    )}
                  </div>

                  <div className="text-xs text-slate-500 mt-0.5 tabular-nums">
                    {item.status === 'compressing' && 'Đang nén tối ưu ảnh...'}
                    {item.status === 'queued' &&
                      `Sẵn sàng · ${formatBytes(item.originalSize)} → ${formatBytes(item.compressedSize)}`}
                    {item.status === 'grading' && 'Đang đọc phiếu & chấm điểm...'}
                    {item.status === 'error' && (
                      <span className="text-rose-700">{item.errorMessage}</span>
                    )}
                    {item.result && (
                      <span className="text-slate-600">
                        Sai: {item.result.wrongList.length > 0 ? item.result.wrongList.join(', ') : 'Không có'}
                        {item.durationMs ? ` · ${(item.durationMs / 1000).toFixed(1)}s` : ''}
                      </span>
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-3 shrink-0">
                  {item.result && (
                    <div className="text-right">
                      <p className="text-base font-mono font-bold text-slate-900 tabular-nums">
                        {item.result.totalScore}
                      </p>
                      <p className="text-[11px] text-slate-500 tabular-nums">
                        /{item.result.maxScore}đ
                      </p>
                    </div>
                  )}

                  {item.status === 'grading' || item.status === 'compressing' ? (
                    <Loader2 className="w-5 h-5 text-teal-700 animate-spin" />
                  ) : item.status === 'done' ? (
                    <CheckCircle2 className="w-5 h-5 text-emerald-700" />
                  ) : item.status === 'review' ? (
                    <AlertTriangle className="w-5 h-5 text-amber-700" />
                  ) : item.status === 'error' ? (
                    <XCircle className="w-5 h-5 text-rose-700" />
                  ) : null}

                  <button
                    type="button"
                    onClick={() => handleRemoveItem(item.id)}
                    aria-label="Xóa ảnh khỏi hàng đợi"
                    className="p-2 text-slate-400 hover:text-rose-700 rounded-md cursor-pointer"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
