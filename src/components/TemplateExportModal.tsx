import { useEffect, useRef, useState } from 'react';
import {
  FileSpreadsheet,
  Upload,
  Download,
  X,
  Trash2,
  CheckCircle2,
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Loader2,
} from 'lucide-react';
import { ClassGroupData, GradingResultData } from '../types';
import {
  deleteClassTemplate,
  loadClassTemplate,
  makeTemplateKey,
  saveClassTemplate,
  ScoreColumnSlot,
  StoredClassTemplate,
} from '../lib/templateStorage';
import {
  buildTemplateMatchPreview,
  colNumberToLetter,
  exportFilledTemplateExcel,
  InspectedTemplate,
  inspectTemplateWorkbook,
  ScoreValueType,
  TemplateMatchPreview,
} from '../lib/templateExcel';
import { roundScoreOneDecimal } from '../lib/gradingEngine';

interface TemplateExportModalProps {
  ownerId: string;
  activeClass: ClassGroupData;
  results: GradingResultData[];
  onClose: () => void;
  onExportSuccess?: (message: string) => void;
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function TemplateExportModal({
  ownerId,
  activeClass,
  results,
  onClose,
  onExportSuccess,
}: TemplateExportModalProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [loading, setLoading] = useState(true);
  const [busyFile, setBusyFile] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState('');
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);

  const [template, setTemplate] = useState<StoredClassTemplate | null>(null);
  const [inspected, setInspected] = useState<InspectedTemplate | null>(null);
  const [preview, setPreview] = useState<TemplateMatchPreview | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [scoreType, setScoreType] = useState<ScoreValueType>('total');

  // Load persisted template for this class on open
  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    (async () => {
      try {
        const saved = await loadClassTemplate(ownerId, activeClass.id);
        if (!active) return;
        if (saved) {
          const info = await inspectTemplateWorkbook(
            saved.buffer,
            saved.fileName,
            saved.sheetName,
            saved.headerRow
          );
          if (!active) return;
          setTemplate(saved);
          setInspected(info);
        } else {
          setTemplate(null);
          setInspected(null);
          setPreview(null);
        }
      } catch (err) {
        if (active) {
          setError(err instanceof Error ? err.message : 'Không đọc được file Excel mẫu đã lưu.');
        }
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [ownerId, activeClass.id]);

  // Rebuild live name-match preview whenever mapping, active slot, scoreType, or results change
  useEffect(() => {
    if (!template || !inspected) {
      setPreview(null);
      return;
    }
    let active = true;
    const targetCol =
      template.activeSlot === 'midterm' ? template.midtermCol : template.finalCol;

    setPreviewBusy(true);
    buildTemplateMatchPreview({
      buffer: template.buffer,
      fileName: template.fileName,
      sheetName: template.sheetName,
      dataStartRow: template.dataStartRow,
      nameCol: template.nameCol,
      givenNameCol: template.givenNameCol,
      targetCol,
      scoreType,
      results,
    })
      .then((res) => {
        if (!active) return;
        setPreview(res);
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : 'Lỗi đối chiếu danh sách học sinh.');
      })
      .finally(() => {
        if (active) setPreviewBusy(false);
      });

    return () => {
      active = false;
    };
  }, [
    template?.buffer,
    template?.fileName,
    template?.sheetName,
    template?.dataStartRow,
    template?.nameCol,
    template?.givenNameCol,
    template?.midtermCol,
    template?.finalCol,
    template?.activeSlot,
    scoreType,
    results,
    inspected,
  ]);

  async function persistTemplate(next: StoredClassTemplate) {
    setTemplate(next);
    try {
      await saveClassTemplate(next);
    } catch (err) {
      console.error('[TemplateExportModal] Persist template failed:', err);
    }
  }

  async function handleFileSelected(file: File) {
    setError('');
    setBusyFile(true);
    setConfirmRemove(false);
    try {
      const lower = file.name.toLowerCase();
      if (!lower.endsWith('.xlsx') && !lower.endsWith('.xls')) {
        throw new Error('Vui lòng chọn file Excel định dạng .xlsx hoặc .xls.');
      }
      const buffer = await file.arrayBuffer();
      const info = await inspectTemplateWorkbook(buffer, file.name);
      const next: StoredClassTemplate = {
        key: makeTemplateKey(ownerId, activeClass.id),
        ownerId,
        classId: activeClass.id,
        fileName: file.name,
        fileSize: file.size,
        buffer,
        sheetName: info.sheetName,
        headerRow: info.headerRow,
        dataStartRow: info.dataStartRow,
        nameCol: info.detectedNameCol,
        givenNameCol: info.detectedGivenNameCol,
        midtermCol: info.detectedMidtermCol,
        finalCol: info.detectedFinalCol,
        activeSlot: template?.activeSlot || 'final',
        updatedAt: Date.now(),
      };
      await saveClassTemplate(next);
      setInspected(info);
      setTemplate(next);
      setShowAdvanced(true);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Không đọc được file Excel mẫu. Hãy kiểm tra định dạng file.'
      );
    } finally {
      setBusyFile(false);
    }
  }

  async function handleChangeSheetOrHeader(nextSheet: string, nextHeaderRow?: number) {
    if (!template) return;
    setError('');
    setBusyFile(true);
    try {
      const info = await inspectTemplateWorkbook(
        template.buffer,
        template.fileName,
        nextSheet,
        nextHeaderRow
      );
      setInspected(info);
      await persistTemplate({
        ...template,
        sheetName: info.sheetName,
        headerRow: info.headerRow,
        dataStartRow: info.dataStartRow,
        nameCol: nextHeaderRow ? template.nameCol : info.detectedNameCol,
        givenNameCol: nextHeaderRow ? template.givenNameCol : info.detectedGivenNameCol,
        midtermCol: nextHeaderRow ? template.midtermCol : info.detectedMidtermCol,
        finalCol: nextHeaderRow ? template.finalCol : info.detectedFinalCol,
        updatedAt: Date.now(),
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Không đọc được trang tính đã chọn.');
    } finally {
      setBusyFile(false);
    }
  }

  async function handleRemoveTemplate() {
    setError('');
    try {
      await deleteClassTemplate(ownerId, activeClass.id);
      setTemplate(null);
      setInspected(null);
      setPreview(null);
      setConfirmRemove(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Không xóa được file mẫu.');
    }
  }

  async function handleExport() {
    if (!template || !preview || exporting) return;
    setExporting(true);
    setError('');
    try {
      const targetCol =
        template.activeSlot === 'midterm' ? template.midtermCol : template.finalCol;
      const slotLabel = template.activeSlot === 'midterm' ? 'GiuaKy' : 'CuoiKy';
      const { downloadedName, writtenCount } = await exportFilledTemplateExcel({
        buffer: template.buffer,
        fileName: template.fileName,
        sheetName: template.sheetName,
        targetCol,
        slotLabel,
        className: activeClass.name,
        preview,
      });
      onExportSuccess?.(
        `Đã xuất ${downloadedName} — điền ${writtenCount} HS vào cột ${colNumberToLetter(targetCol)}.`
      );
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Xuất file Excel theo mẫu thất bại.');
    } finally {
      setExporting(false);
    }
  }

  const activeSlot: ScoreColumnSlot = template?.activeSlot || 'final';
  const targetCol = template
    ? activeSlot === 'midterm'
      ? template.midtermCol
      : template.finalCol
    : 11;
  const targetColLetter = colNumberToLetter(targetCol);

  return (
    <div
      className="fixed inset-0 z-50 bg-black/45 backdrop-blur-[2px] flex items-end md:items-center justify-center p-0 md:p-4"
      onClick={() => {
        if (!exporting && !busyFile) onClose();
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full md:max-w-3xl max-h-[92vh] bg-white rounded-t-2xl md:rounded-xl border border-slate-200 flex flex-col overflow-hidden shadow-xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-lg bg-teal-50 text-teal-700 flex items-center justify-center shrink-0">
              <FileSpreadsheet className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h2 className="text-base font-semibold text-slate-900 truncate">
                Xuất Excel theo file mẫu — Lớp {activeClass.name}
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Giữ nguyên định dạng template, đối chiếu theo họ tên (không khớp thì để trống điểm)
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={exporting || busyFile}
            onClick={onClose}
            className="p-2 text-slate-500 hover:text-slate-900 rounded-lg cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {error && (
            <div className="text-xs sm:text-sm text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-3.5 py-2.5">
              {error}
            </div>
          )}

          <input
            ref={fileInputRef}
            type="file"
            accept=".xlsx,.xls,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) handleFileSelected(f);
              e.target.value = '';
            }}
          />

          {loading ? (
            <div className="py-12 flex flex-col items-center justify-center gap-2 text-sm text-slate-500">
              <Loader2 className="w-5 h-5 animate-spin text-teal-700" />
              <span>Đang tải file mẫu đã lưu...</span>
            </div>
          ) : !template || !inspected ? (
            <div className="border-2 border-dashed border-slate-300 rounded-xl p-8 text-center space-y-3 bg-slate-50/50">
              <FileSpreadsheet className="w-9 h-9 text-slate-400 mx-auto" />
              <div className="space-y-1">
                <p className="text-sm font-semibold text-slate-900">
                  Tải lên file Excel danh sách lớp {activeClass.name}
                </p>
                <p className="text-xs text-slate-600 max-w-md mx-auto">
                  Hỗ trợ file <span className="font-mono">.xlsx</span> (khuyên dùng để giữ nguyên viền, font chữ, màu ô, công thức) và <span className="font-mono">.xls</span>. File mẫu được lưu riêng cho lớp này trên trình duyệt.
                </p>
              </div>
              <button
                type="button"
                disabled={busyFile}
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold text-white bg-teal-700 rounded-lg hover:bg-teal-800 disabled:opacity-60 min-h-[44px] cursor-pointer"
              >
                {busyFile ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Đang đọc file mẫu...</span>
                  </>
                ) : (
                  <>
                    <Upload className="w-4 h-4" />
                    <span>Chọn file Excel mẫu</span>
                  </>
                )}
              </button>
            </div>
          ) : (
            <>
              {/* Saved Template Summary */}
              <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-slate-900 truncate">
                    {template.fileName}
                  </p>
                  <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
                    Sheet: <strong className="text-slate-700">{template.sheetName}</strong> ·{' '}
                    {formatFileSize(template.fileSize)} · {inspected.rowCount} dòng
                  </p>
                  {inspected.convertedFromXls && (
                    <p className="text-[11px] text-amber-700 mt-1">
                      File .xls cũ sẽ được chuyển sang .xlsx khi xuất — nên dùng file gốc .xlsx để giữ 100% định dạng.
                    </p>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={busyFile}
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 min-h-[38px] cursor-pointer"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    <span>Đổi file mẫu</span>
                  </button>
                  {confirmRemove ? (
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={handleRemoveTemplate}
                        className="px-3 py-2 text-xs font-semibold text-white bg-rose-700 rounded-lg hover:bg-rose-800 min-h-[38px] cursor-pointer"
                      >
                        Xác nhận xóa
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmRemove(false)}
                        className="px-2.5 py-2 text-xs text-slate-600 bg-white border border-slate-300 rounded-lg min-h-[38px] cursor-pointer"
                      >
                        Hủy
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmRemove(true)}
                      aria-label="Xóa file mẫu"
                      className="p-2 text-slate-500 hover:text-rose-700 hover:bg-rose-50 rounded-lg min-h-[38px] min-w-[38px] flex items-center justify-center cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  )}
                </div>
              </div>

              {/* 2 Fixed Score Columns Selector */}
              <div className="space-y-2.5">
                <p className="text-xs font-semibold text-slate-800">
                  Chọn cột điểm để xuất (cố định 2 cột giữa kỳ & cuối kỳ theo file mẫu)
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {/* Midterm Slot */}
                  <div
                    onClick={() =>
                      persistTemplate({ ...template, activeSlot: 'midterm', updatedAt: Date.now() })
                    }
                    className={`rounded-xl border p-3.5 space-y-2.5 cursor-pointer transition-colors ${
                      activeSlot === 'midterm'
                        ? 'border-teal-600 bg-teal-50/50 ring-1 ring-teal-600/20'
                        : 'border-slate-200 bg-white hover:bg-slate-50/70'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <input
                          type="radio"
                          name="scoreSlot"
                          checked={activeSlot === 'midterm'}
                          onChange={() =>
                            persistTemplate({
                              ...template,
                              activeSlot: 'midterm',
                              updatedAt: Date.now(),
                            })
                          }
                          className="accent-teal-700 cursor-pointer"
                        />
                        <span className="text-sm font-semibold text-slate-900">
                          Điểm giữa kỳ
                        </span>
                      </div>
                      <span className="text-xs font-mono font-bold text-teal-800">
                        Cột {colNumberToLetter(template.midtermCol)}
                      </span>
                    </div>
                    <select
                      value={template.midtermCol}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) =>
                        persistTemplate({
                          ...template,
                          midtermCol: Number(e.target.value),
                          activeSlot: 'midterm',
                          updatedAt: Date.now(),
                        })
                      }
                      className="w-full px-2.5 py-2 text-xs sm:text-sm border border-slate-300 rounded-lg bg-white min-h-[40px]"
                    >
                      {inspected.columns.map((c) => (
                        <option key={c.col} value={c.col}>
                          {c.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  {/* Final Slot */}
                  <div
                    onClick={() =>
                      persistTemplate({ ...template, activeSlot: 'final', updatedAt: Date.now() })
                    }
                    className={`rounded-xl border p-3.5 space-y-2.5 cursor-pointer transition-colors ${
                      activeSlot === 'final'
                        ? 'border-teal-600 bg-teal-50/50 ring-1 ring-teal-600/20'
                        : 'border-slate-200 bg-white hover:bg-slate-50/70'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <input
                          type="radio"
                          name="scoreSlot"
                          checked={activeSlot === 'final'}
                          onChange={() =>
                            persistTemplate({
                              ...template,
                              activeSlot: 'final',
                              updatedAt: Date.now(),
                            })
                          }
                          className="accent-teal-700 cursor-pointer"
                        />
                        <span className="text-sm font-semibold text-slate-900">
                          Điểm cuối kỳ
                        </span>
                      </div>
                      <span className="text-xs font-mono font-bold text-teal-800">
                        Cột {colNumberToLetter(template.finalCol)}
                      </span>
                    </div>
                    <select
                      value={template.finalCol}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) =>
                        persistTemplate({
                          ...template,
                          finalCol: Number(e.target.value),
                          activeSlot: 'final',
                          updatedAt: Date.now(),
                        })
                      }
                      className="w-full px-2.5 py-2 text-xs sm:text-sm border border-slate-300 rounded-lg bg-white min-h-[40px]"
                    >
                      {inspected.columns.map((c) => (
                        <option key={c.col} value={c.col}>
                          {c.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              </div>

              {/* Advanced Mapping (Sheet, Header Row, Data Start Row, Name Column) */}
              <div className="border border-slate-200 rounded-xl overflow-hidden">
                <button
                  type="button"
                  onClick={() => setShowAdvanced((v) => !v)}
                  className="w-full px-4 py-2.5 bg-slate-50/80 flex items-center justify-between text-xs font-semibold text-slate-700 hover:bg-slate-100/70 cursor-pointer min-h-[42px]"
                >
                  <span>
                    Cấu hình cột Họ tên & dòng dữ liệu (đang đọc cột{' '}
                    <span className="font-mono text-teal-800">
                      {colNumberToLetter(template.nameCol)}
                      {template.givenNameCol
                        ? ` + ${colNumberToLetter(template.givenNameCol)}`
                        : ''}
                    </span>{' '}
                    từ dòng <span className="font-mono text-teal-800">{template.dataStartRow}</span>)
                  </span>
                  {showAdvanced ? (
                    <ChevronUp className="w-4 h-4 shrink-0" />
                  ) : (
                    <ChevronDown className="w-4 h-4 shrink-0" />
                  )}
                </button>

                {showAdvanced && (
                  <div className="p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 bg-white border-t border-slate-200">
                    <label className="block space-y-1">
                      <span className="text-xs font-medium text-slate-700">Trang tính (Sheet)</span>
                      <select
                        value={template.sheetName}
                        onChange={(e) => handleChangeSheetOrHeader(e.target.value)}
                        className="w-full px-2.5 py-2 text-xs border border-slate-300 rounded-lg bg-white min-h-[40px]"
                      >
                        {inspected.sheetNames.map((s) => (
                          <option key={s} value={s}>
                            {s}
                          </option>
                        ))}
                      </select>
                    </label>

                    <label className="block space-y-1">
                      <span className="text-xs font-medium text-slate-700">Dòng tiêu đề</span>
                      <input
                        type="number"
                        min={1}
                        max={Math.max(1, inspected.rowCount)}
                        value={template.headerRow}
                        onChange={(e) => {
                          const r = Math.max(
                            1,
                            Math.min(inspected.rowCount, Number(e.target.value) || 1)
                          );
                          handleChangeSheetOrHeader(template.sheetName, r);
                        }}
                        className="w-full px-2.5 py-2 text-xs font-mono border border-slate-300 rounded-lg min-h-[40px]"
                      />
                    </label>

                    <label className="block space-y-1">
                      <span className="text-xs font-medium text-slate-700">
                        Dòng bắt đầu học sinh
                      </span>
                      <input
                        type="number"
                        min={1}
                        max={Math.max(1, inspected.rowCount)}
                        value={template.dataStartRow}
                        onChange={(e) => {
                          const r = Math.max(
                            1,
                            Math.min(inspected.rowCount, Number(e.target.value) || 1)
                          );
                          persistTemplate({
                            ...template,
                            dataStartRow: r,
                            updatedAt: Date.now(),
                          });
                        }}
                        className="w-full px-2.5 py-2 text-xs font-mono border border-slate-300 rounded-lg min-h-[40px]"
                      />
                    </label>

                    <label className="block space-y-1">
                      <span className="text-xs font-medium text-slate-700">
                        Cột Họ và tên (hoặc Họ đệm)
                      </span>
                      <select
                        value={template.nameCol}
                        onChange={(e) =>
                          persistTemplate({
                            ...template,
                            nameCol: Number(e.target.value),
                            updatedAt: Date.now(),
                          })
                        }
                        className="w-full px-2.5 py-2 text-xs border border-slate-300 rounded-lg bg-white min-h-[40px]"
                      >
                        {inspected.columns.map((c) => (
                          <option key={c.col} value={c.col}>
                            {c.label}
                          </option>
                        ))}
                      </select>
                    </label>

                    <label className="block space-y-1">
                      <span className="text-xs font-medium text-slate-700">
                        Cột Tên tách riêng (nếu có)
                      </span>
                      <select
                        value={template.givenNameCol ?? ''}
                        onChange={(e) =>
                          persistTemplate({
                            ...template,
                            givenNameCol: e.target.value ? Number(e.target.value) : null,
                            updatedAt: Date.now(),
                          })
                        }
                        className="w-full px-2.5 py-2 text-xs border border-slate-300 rounded-lg bg-white min-h-[40px]"
                      >
                        <option value="">Không tách (chung 1 cột)</option>
                        {inspected.columns.map((c) => (
                          <option key={c.col} value={c.col}>
                            {c.label}
                          </option>
                        ))}
                      </select>
                    </label>

                    <label className="block space-y-1">
                      <span className="text-xs font-medium text-slate-700">Loại điểm ghi vào</span>
                      <select
                        value={scoreType}
                        onChange={(e) => setScoreType(e.target.value as ScoreValueType)}
                        className="w-full px-2.5 py-2 text-xs border border-slate-300 rounded-lg bg-white min-h-[40px]"
                      >
                        <option value="total">Tổng làm tròn — 1 số thập phân (mặc định)</option>
                        <option value="total_exact">Tổng điểm gốc (2 số thập phân)</option>
                        <option value="mcq">Chỉ điểm trắc nghiệm</option>
                        <option value="essay">Chỉ điểm tự luận</option>
                      </select>
                    </label>
                  </div>
                )}
              </div>

              {/* Match Summary & Preview Table */}
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex flex-wrap items-center gap-3 tabular-nums">
                    <span className="inline-flex items-center gap-1 font-semibold text-emerald-700">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      Khớp: {preview?.matchedCount ?? 0}/{preview?.rows.length ?? 0} HS
                    </span>
                    <span className="text-slate-600">
                      Để trống: <strong>{preview?.blankCount ?? 0}</strong> dòng
                    </span>
                    {(preview?.duplicateCount ?? 0) > 0 && (
                      <span className="inline-flex items-center gap-1 text-amber-700 font-medium">
                        <AlertTriangle className="w-3.5 h-3.5" />
                        Trùng tên: {preview?.duplicateCount} dòng
                      </span>
                    )}
                  </div>
                  {previewBusy && (
                    <span className="inline-flex items-center gap-1 text-slate-500">
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      Đang đối chiếu...
                    </span>
                  )}
                </div>

                {preview && preview.unmatchedResults.length > 0 && (
                  <div className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3.5 py-2.5 space-y-1">
                    <p className="font-semibold">
                      {preview.unmatchedResults.length} học sinh có điểm trên app nhưng chưa khớp tên trong file mẫu:
                    </p>
                    <p className="leading-relaxed">
                      {preview.unmatchedResults
                        .map((r) => `${r.studentName} (${roundScoreOneDecimal(r.totalScore).toFixed(1)}đ)`)
                        .join(', ')}
                    </p>
                  </div>
                )}

                <div className="border border-slate-200 rounded-xl overflow-hidden">
                  <div className="max-h-64 overflow-y-auto">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-slate-600">
                        <tr>
                          <th className="py-2 px-3 w-14">Dòng</th>
                          <th className="py-2 px-3">Họ tên (trong file mẫu)</th>
                          <th className="py-2 px-3">Trạng thái khớp</th>
                          <th className="py-2 px-3 text-right">
                            Điểm cột {targetColLetter}
                            {scoreType === 'total' ? ' (làm tròn)' : ''}
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {!preview || preview.rows.length === 0 ? (
                          <tr>
                            <td colSpan={4} className="py-8 text-center text-slate-500">
                              Chưa đọc được tên học sinh nào. Hãy mở mục{' '}
                              <strong>Cấu hình cột Họ tên & dòng dữ liệu</strong> để chọn đúng cột.
                            </td>
                          </tr>
                        ) : (
                          preview.rows.map((row) => (
                            <tr
                              key={row.rowNumber}
                              className={row.matchedResult ? 'bg-white' : 'bg-slate-50/50'}
                            >
                              <td className="py-2 px-3 font-mono text-slate-500 tabular-nums">
                                {row.rowNumber}
                              </td>
                              <td className="py-2 px-3 font-medium text-slate-900">
                                {row.templateName}
                                {row.duplicateWarning && (
                                  <span className="ml-1.5 text-[11px] text-amber-700 font-normal">
                                    (trùng tên)
                                  </span>
                                )}
                              </td>
                              <td className="py-2 px-3">
                                {row.matchKind === 'exact' ? (
                                  <span className="text-emerald-700">Khớp chính xác</span>
                                ) : row.matchKind === 'no_accent' ? (
                                  <span className="text-amber-700">
                                    Khớp gần đúng ({row.matchedResult?.studentName})
                                  </span>
                                ) : (
                                  <span className="text-slate-400">Không có điểm</span>
                                )}
                              </td>
                              <td className="py-2 px-3 text-right font-mono tabular-nums">
                                {row.scoreToWrite !== null ? (
                                  <span className="font-bold text-teal-800">
                                    {scoreType === 'total'
                                      ? row.scoreToWrite.toFixed(1)
                                      : row.scoreToWrite.toFixed(2)}
                                  </span>
                                ) : (
                                  <span className="text-slate-400">Để trống</span>
                                )}
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            </>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2 px-5 py-3.5 border-t border-slate-200 bg-slate-50">
          <button
            type="button"
            disabled={exporting}
            onClick={onClose}
            className="px-4 py-2 text-sm text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 min-h-[40px] cursor-pointer"
          >
            Đóng
          </button>
          <button
            type="button"
            disabled={!template || !preview || exporting || previewBusy}
            onClick={handleExport}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-semibold text-white bg-teal-700 rounded-lg hover:bg-teal-800 disabled:opacity-50 min-h-[40px] cursor-pointer"
          >
            {exporting ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>Đang xuất Excel...</span>
              </>
            ) : (
              <>
                <Download className="w-4 h-4" />
                <span>
                  Xuất Excel ({activeSlot === 'midterm' ? 'Giữa kỳ' : 'Cuối kỳ'} · cột{' '}
                  {targetColLetter})
                </span>
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
