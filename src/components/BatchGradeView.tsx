import { useEffect, useRef, useState } from 'react';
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
  ArrowLeft,
  ArrowRight,
  RotateCcw,
  Cpu,
  Cloud,
  Eye,
  EyeOff,
  RefreshCw,
} from 'lucide-react';
import {
  BatchQueueItem,
  ClassGroupData,
  CompressionPreset,
  ExamWithVersions,
  GradingResultData,
  ParsedAiSheet,
  StudentAnswersMap,
} from '../types';
import {
  compressExamImage,
  formatBytes,
  getPresetMeta,
  recompressBase64,
} from '../lib/imageCompressor';
import {
  aiSheetToAnswersMap,
  evaluateStudentSheet,
  formatWrongMcqCorrectKeys,
  mergeParsedAiSheets,
} from '../lib/gradingEngine';
import { OcrFilterMode, runLocalOcrOnImages } from '../lib/localOcr';
import { makeSafeId } from '../lib/firebase';

const MAX_MULTI_PAGE_BASE64_BYTES = 2_600_000;

type GradingEngine = 'local_ocr' | 'ai';
type PreferredAiModel = 'auto' | 'gemini-helium' | 'gemini-3.5-flash-lite' | 'deepseek' | 'groq' | 'openrouter';

interface ProviderOption {
  id: PreferredAiModel;
  label: string;
  desc: string;
  available: boolean;
}

const DEFAULT_AI_PROVIDERS: ProviderOption[] = [
  {
    id: 'auto',
    label: 'Tự động (khuyên dùng)',
    desc: 'Tự ưu tiên Gemini Helium, chuyển Flash Lite / DeepSeek / dự phòng khi chạm hạn mức',
    available: true,
  },
  {
    id: 'gemini-helium',
    label: 'Gemini Helium',
    desc: 'Đọc chữ viết tay & giấy thi thấm mực chính xác nhất',
    available: true,
  },
  {
    id: 'gemini-3.5-flash-lite',
    label: 'Gemini 3.5 Flash Lite',
    desc: 'Nhanh, có hạn mức miễn phí riêng với Helium',
    available: true,
  },
  {
    id: 'deepseek',
    label: 'DeepSeek Vision',
    desc: 'Chưa cấu hình DEEPSEEK_API_KEY trên máy chủ',
    available: false,
  },
  {
    id: 'groq',
    label: 'Groq Vision',
    desc: 'Chưa cấu hình GROQ_API_KEY trên máy chủ',
    available: false,
  },
  {
    id: 'openrouter',
    label: 'OpenRouter Free Vision',
    desc: 'Chưa cấu hình OPENROUTER_API_KEY trên máy chủ',
    available: false,
  },
];

function getProviderDisplayLabel(provider?: string): string {
  switch (provider) {
    case 'gemini-helium':
      return 'Gemini Helium';
    case 'gemini-3.5-flash-lite':
      return 'Gemini 3.5 Flash Lite';
    case 'deepseek':
      return 'DeepSeek Vision';
    case 'groq':
      return 'Groq Vision';
    case 'openrouter':
      return 'OpenRouter Free Vision';
    default:
      return provider || '';
  }
}

const OCR_FILTER_META: Record<OcrFilterMode, { label: string; desc: string }> = {
  blue_ink: {
    label: 'Lọc mực xanh (chống thấm)',
    desc: 'Giữ nét bút bi xanh/tím than, xóa sạch chữ hằn xám từ mặt sau & dòng kẻ mờ.',
  },
  adaptive_dark: {
    label: 'Mực đen / bút chì',
    desc: 'Lọc ngưỡng thích ứng cục bộ cho bút đen, bút chì hoặc ảnh chụp thiếu sáng.',
  },
  enhanced: {
    label: 'Ảnh tăng nét',
    desc: 'Tăng tương phản đen trắng cơ bản, phù hợp phiếu trắc nghiệm in rõ nét.',
  },
};

interface ApiResult {
  ok: boolean;
  data?: ParsedAiSheet;
  error?: string;
  retryableTimeout?: boolean;
  retryableRateLimit?: boolean;
  dailyQuota?: boolean;
}

async function parseErrorResponse(res: Response): Promise<ApiResult> {
  const rawText = await res.text();
  let parsed: Record<string, unknown> | null = null;
  try {
    parsed = rawText ? (JSON.parse(rawText) as Record<string, unknown>) : null;
  } catch {
    parsed = null;
  }

  if (parsed && typeof parsed.error === 'string' && parsed.error.trim()) {
    const isTimeout = res.status === 504 || res.status === 502;
    const isDaily = Boolean(parsed.dailyQuota);
    const isRateLimit = res.status === 429 && !isDaily;
    return {
      ok: false,
      error: parsed.error,
      retryableTimeout: isTimeout,
      retryableRateLimit: isRateLimit,
      dailyQuota: isDaily,
    };
  }
  if (res.status === 413) {
    return {
      ok: false,
      error: 'Tổng dung lượng ảnh quá lớn (413). Hãy giảm số trang hoặc chọn chế độ nén Siêu nhanh.',
    };
  }
  if (res.status === 504 || res.status === 502) {
    return {
      ok: false,
      error: 'Máy chủ xử lý quá thời gian chờ. Hãy giảm số trang gửi cùng lúc hoặc thử lại.',
      retryableTimeout: true,
    };
  }
  return {
    ok: false,
    error: `Máy chủ trả lỗi (${res.status}). Hãy thử lại với ảnh nhỏ hơn hoặc chế độ nén Siêu nhanh.`,
  };
}

async function requestGradeSheet(
  payload: Record<string, unknown>,
  options?: { timeoutMs?: number; onProgress?: () => void }
): Promise<ApiResult> {
  const controller = new AbortController();
  const timeoutMs = options?.timeoutMs ?? 30_000;
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch('/api/grade-sheet', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...payload, stream: true }),
      signal: controller.signal,
    });

    if (!res.ok) {
      return await parseErrorResponse(res);
    }

    const contentType = res.headers.get('content-type') || '';
    if (contentType.includes('application/x-ndjson') && res.body) {
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let finalResult: ApiResult | null = null;

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';

        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line) continue;
          let evt: Record<string, unknown>;
          try {
            evt = JSON.parse(line) as Record<string, unknown>;
          } catch {
            continue;
          }
          if (evt.type === 'progress') {
            options?.onProgress?.();
          } else if (evt.type === 'result' && evt.data) {
            finalResult = { ok: true, data: evt.data as ParsedAiSheet };
          } else if (evt.type === 'error') {
            const st = Number(evt.status) || 500;
            const isDaily = Boolean(evt.dailyQuota);
            finalResult = {
              ok: false,
              error: typeof evt.error === 'string' ? evt.error : 'Không thể đọc ảnh bài làm lúc này.',
              retryableTimeout: st === 504 || st === 502 || st === 503,
              retryableRateLimit: st === 429 && !isDaily,
              dailyQuota: isDaily,
            };
          }
        }
      }

      if (buffer.trim() && !finalResult) {
        try {
          const evt = JSON.parse(buffer.trim()) as Record<string, unknown>;
          if (evt.type === 'result' && evt.data) {
            finalResult = { ok: true, data: evt.data as ParsedAiSheet };
          } else if (evt.type === 'error') {
            const st = Number(evt.status) || 500;
            const isDaily = Boolean(evt.dailyQuota);
            finalResult = {
              ok: false,
              error: typeof evt.error === 'string' ? evt.error : 'Không thể đọc ảnh bài làm lúc này.',
              retryableTimeout: st === 504 || st === 502 || st === 503,
              retryableRateLimit: st === 429 && !isDaily,
              dailyQuota: isDaily,
            };
          }
        } catch {
          // Ignore incomplete trailing line
        }
      }

      if (finalResult) return finalResult;
      return {
        ok: false,
        error: 'Kết nối đọc ảnh bị ngắt trước khi hoàn tất.',
        retryableTimeout: true,
      };
    }

    const rawText = await res.text();
    try {
      const parsed = JSON.parse(rawText) as ParsedAiSheet;
      return { ok: true, data: parsed };
    } catch {
      return {
        ok: false,
        error: 'Phản hồi từ máy chủ không đúng định dạng dữ liệu. Vui lòng thử lại.',
        retryableTimeout: true,
      };
    }
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      return {
        ok: false,
        error: 'Máy chủ xử lý quá thời gian chờ. Hãy giảm số trang gửi cùng lúc hoặc thử lại.',
        retryableTimeout: true,
      };
    }
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Lỗi kết nối mạng khi gửi ảnh.',
      retryableTimeout: true,
    };
  } finally {
    window.clearTimeout(timer);
  }
}

async function waitCancelable(ms: number, isCancelled?: () => boolean): Promise<boolean> {
  const step = 250;
  let elapsed = 0;
  while (elapsed < ms) {
    if (isCancelled?.()) return false;
    await new Promise((r) => window.setTimeout(r, Math.min(step, ms - elapsed)));
    elapsed += step;
  }
  return !isCancelled?.();
}

const RATE_LIMIT_DELAYS_MS = [5000, 10000, 18000];

async function requestGradeSheetWithRetry(
  payload: Record<string, unknown>,
  options?: {
    timeoutMs?: number;
    onProgress?: () => void;
    onRetryWait?: (secondsLeft: number, attempt: number) => void;
    isCancelled?: () => boolean;
  }
): Promise<ApiResult> {
  for (let attempt = 0; attempt <= RATE_LIMIT_DELAYS_MS.length; attempt++) {
    const res = await requestGradeSheet(payload, options);
    if (res.ok || !res.retryableRateLimit || attempt === RATE_LIMIT_DELAYS_MS.length) {
      return res;
    }
    const delayMs = RATE_LIMIT_DELAYS_MS[attempt];
    options?.onRetryWait?.(Math.round(delayMs / 1000), attempt + 1);
    const shouldContinue = await waitCancelable(delayMs, options?.isCancelled);
    if (!shouldContinue) {
      return { ok: false, error: 'Đã dừng theo yêu cầu.' };
    }
  }
  return { ok: false, error: 'Đã vượt giới hạn tốc độ gọi API.' };
}

type GradeMode = 'batch' | 'single';

interface BatchGradeViewProps {
  ownerId: string;
  classes: ClassGroupData[];
  exams: ExamWithVersions[];
  selectedClassId: string;
  selectedExamId: string;
  onSelectClass: (classId: string) => void;
  onSelectExam: (examId: string) => void;
  onSaveResult: (result: Omit<GradingResultData, 'createdAt' | 'updatedAt'>) => Promise<void>;
  onUpdateResult: (updated: Omit<GradingResultData, 'createdAt' | 'updatedAt'>) => Promise<void>;
  onGoToSetup: (target: 'overview' | 'keys') => void;
  onOpenResults: () => void;
}

const MAX_SINGLE_PAGES = 8;

export function BatchGradeView({
  ownerId,
  classes,
  exams,
  selectedClassId,
  selectedExamId,
  onSelectClass,
  onSelectExam,
  onSaveResult,
  onUpdateResult,
  onGoToSetup,
  onOpenResults,
}: BatchGradeViewProps) {
  const cameraRef = useRef<HTMLInputElement>(null);
  const galleryRef = useRef<HTMLInputElement>(null);
  const cancelRef = useRef(false);

  const [mode, setMode] = useState<GradeMode>('batch');
  const [engine, setEngine] = useState<GradingEngine>(() => {
    try {
      const saved = window.localStorage.getItem('chambai_engine');
      if (saved === 'local_ocr' || saved === 'ai') return saved;
    } catch {
      // ignore storage errors
    }
    return 'ai';
  });
  const [aiModel, setAiModel] = useState<PreferredAiModel>(() => {
    try {
      const saved = window.localStorage.getItem('chambai_ai_model');
      if (
        saved === 'auto' ||
        saved === 'gemini-helium' ||
        saved === 'gemini-3.5-flash-lite' ||
        saved === 'deepseek' ||
        saved === 'groq' ||
        saved === 'openrouter'
      ) {
        return saved;
      }
    } catch {
      // ignore storage errors
    }
    return 'auto';
  });
  const [providerOptions, setProviderOptions] = useState<ProviderOption[]>(DEFAULT_AI_PROVIDERS);
  const [ocrFilter, setOcrFilter] = useState<OcrFilterMode>('blue_ink');
  const [blueSensitivity, setBlueSensitivity] = useState(18);
  const [preset, setPreset] = useState<CompressionPreset>('balanced');
  const [concurrency, setConcurrency] = useState(1);
  const [defaultExamCode, setDefaultExamCode] = useState('');
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    try {
      window.localStorage.setItem('chambai_engine', engine);
    } catch {
      // ignore storage errors
    }
  }, [engine]);

  useEffect(() => {
    try {
      window.localStorage.setItem('chambai_ai_model', aiModel);
    } catch {
      // ignore storage errors
    }
  }, [aiModel]);

  useEffect(() => {
    let active = true;
    fetch('/api/providers')
      .then((res) => (res.ok ? res.json() : null))
      .then((json) => {
        if (!active || !json || !Array.isArray(json.providers)) return;
        const list = json.providers as ProviderOption[];
        setProviderOptions(list);
        setAiModel((curr) => {
          const found = list.find((p) => p.id === curr);
          return found && found.available ? curr : 'auto';
        });
      })
      .catch(() => {
        // Keep safe defaults
      });
    return () => {
      active = false;
    };
  }, []);

  // Batch queue (1 image = 1 student)
  const [queue, setQueue] = useState<BatchQueueItem[]>([]);
  const [isRunning, setIsRunning] = useState(false);

  // Single student multi-page state (up to 8 pages = 1 student)
  const [singlePages, setSinglePages] = useState<BatchQueueItem[]>([]);
  const [manualName, setManualName] = useState('');
  const [manualCode, setManualCode] = useState('');
  const [singleBusy, setSingleBusy] = useState(false);
  const [singleProgressText, setSingleProgressText] = useState('');
  const [singleError, setSingleError] = useState('');
  const [singleResult, setSingleResult] = useState<{
    result: GradingResultData;
    tokens: number;
    durationMs: number;
    pages: number;
    engineUsed: GradingEngine;
    providerUsed?: string;
  } | null>(null);
  const [singleOcrPreview, setSingleOcrPreview] = useState<{
    filteredUrl: string;
    rawText: string;
  } | null>(null);
  const [showRawOcr, setShowRawOcr] = useState(false);
  const [singleQuickAnswers, setSingleQuickAnswers] = useState<StudentAnswersMap>({});
  const [savingSingleAnswers, setSavingSingleAnswers] = useState(false);
  const [singleAnswersStatus, setSingleAnswersStatus] = useState('');
  const [singleEssayInputs, setSingleEssayInputs] = useState<string[]>([]);
  const [savingSingleEssay, setSavingSingleEssay] = useState(false);
  const [singleEssayStatus, setSingleEssayStatus] = useState('');

  const activeClass = classes.find((c) => c.id === selectedClassId) || classes[0] || null;
  const activeExam = exams.find((e) => e.id === selectedExamId) || exams[0] || null;

  const activeList = mode === 'single' ? singlePages : queue;
  const totalOrigBytes = activeList.reduce((a, b) => a + b.originalSize, 0);
  const totalCompBytes = activeList.reduce((a, b) => a + b.compressedSize, 0);
  const totalTokens = queue.reduce((a, b) => a + (b.tokensUsed || 0), 0);
  const doneCount = queue.filter((q) => q.status === 'done' || q.status === 'review').length;
  const errCount = queue.filter((q) => q.status === 'error').length;
  const queuedCount = queue.filter((q) => q.status === 'queued').length;

  async function enqueueFiles(fileList: FileList | File[]) {
    const isSingle = mode === 'single';
    const remainingSlots = isSingle ? Math.max(0, MAX_SINGLE_PAGES - singlePages.length) : 60;
    const files = Array.from(fileList)
      .filter((f) => f.type.startsWith('image/'))
      .slice(0, remainingSlots);
    if (files.length === 0) return;

    if (isSingle) {
      setSingleError('');
      setSingleResult(null);
    }

    const placeholders: BatchQueueItem[] = files.map((file) => ({
      id: makeSafeId('img'),
      fileName: file.name,
      previewUrl: URL.createObjectURL(file),
      originalSize: file.size,
      compressedSize: file.size,
      status: 'compressing',
    }));

    const setter = isSingle ? setSinglePages : setQueue;
    setter((prev) => [...prev, ...placeholders]);

    for (let i = 0; i < files.length; i += 4) {
      const sliceFiles = files.slice(i, i + 4);
      const sliceIds = placeholders.slice(i, i + 4).map((p) => p.id);
      await Promise.all(
        sliceFiles.map(async (file, idx) => {
          const itemId = sliceIds[idx];
          try {
            // Keep high-res color channels intact locally for crisp blue-ink isolation (never sent over network)
            const effectivePreset: CompressionPreset =
              engine === 'local_ocr' ? 'high' : preset;
            const comp = await compressExamImage(file, effectivePreset);
            setter((prev) =>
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
            setter((prev) =>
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

  async function gradeSingleStudentMultiPage(opts?: { reuseResultId?: string }) {
    if (!activeClass || !activeExam || singleBusy) return;
    const readyPages = singlePages.filter((p) => p.compressedBase64);
    if (readyPages.length === 0) {
      setSingleError('Vui lòng chụp hoặc chọn ít nhất 1 trang ảnh đã nén xong.');
      return;
    }

    const t0 = performance.now();
    setSingleBusy(true);
    setSingleError('');
    if (!opts?.reuseResultId) {
      setSingleResult(null);
      setSingleOcrPreview(null);
      setShowRawOcr(false);
    }
    setSingleAnswersStatus('');
    setSingleProgressText(`Đang tối ưu ${readyPages.length} trang...`);

    const refCode = defaultExamCode || activeExam.examCodes[0];
    const refVersion = activeExam.versions[refCode] || Object.values(activeExam.versions)[0];

    try {
      let aiData: ParsedAiSheet;
      let usedPerPageFallback = false;
      let ocrPreview: { filteredUrl: string; rawText: string } | null = null;

      if (engine === 'local_ocr') {
        const ocrRes = await runLocalOcrOnImages({
          images: readyPages.map((p) => ({
            base64: p.compressedBase64!,
            mimeType: p.mimeType || 'image/jpeg',
          })),
          mcqCount: activeExam.mcqCount,
          examCodes: activeExam.examCodes,
          filterMode: ocrFilter,
          blueSensitivity,
          onProgress: (pct, status) => {
            setSingleProgressText(pct > 0 && pct < 100 ? `${status} (${pct}%)` : status);
          },
        });
        aiData = ocrRes.parsed;
        ocrPreview = { filteredUrl: ocrRes.filteredDataUrl, rawText: ocrRes.rawText };
      } else {
        // Adaptive compression so multi-page payloads upload & tokenize quickly on serverless hosts
        let preparedImages = readyPages.map((p) => ({
          base64: p.compressedBase64!,
          mimeType: p.mimeType || 'image/jpeg',
        }));
        let totalLen = preparedImages.reduce((sum, img) => sum + img.base64.length, 0);
        if (readyPages.length > 1 && totalLen > MAX_MULTI_PAGE_BASE64_BYTES) {
          preparedImages = await Promise.all(
            preparedImages.map((img) => recompressBase64(img.base64, img.mimeType, 1280, 0.74))
          );
          totalLen = preparedImages.reduce((sum, img) => sum + img.base64.length, 0);
        }
        if (readyPages.length > 1 && totalLen > MAX_MULTI_PAGE_BASE64_BYTES) {
          preparedImages = await Promise.all(
            preparedImages.map((img) => recompressBase64(img.base64, img.mimeType, 1120, 0.66))
          );
        }

        const commonPayload = {
          mcqCount: activeExam.mcqCount,
          tfCount: activeExam.tfCount,
          saCount: activeExam.saCount,
          examCodes: activeExam.examCodes,
          preferredModel: aiModel,
        };

        setSingleProgressText(
          readyPages.length > 1
            ? `Đang đọc gộp ${readyPages.length} trang...`
            : 'Đang đọc bài làm...'
        );

        const combinedRes = await requestGradeSheetWithRetry(
          { ...commonPayload, images: preparedImages },
          {
            timeoutMs: readyPages.length > 1 ? 30_000 : 40_000,
            onProgress: () =>
              setSingleProgressText(
                readyPages.length > 1
                  ? `Đang phân tích ${readyPages.length} trang...`
                  : 'Đang phân tích bài làm...'
              ),
            onRetryWait: (sec, att) =>
              setSingleProgressText(`Chạm giới hạn tốc độ, tự thử lại lần ${att} sau ${sec}s...`),
          }
        );

        if (combinedRes.ok && combinedRes.data) {
          aiData = combinedRes.data;
        } else if (
          readyPages.length > 1 &&
          combinedRes.retryableTimeout &&
          !combinedRes.retryableRateLimit
        ) {
          // Automatic fallback: read 1 page per HTTP request to bypass strict serverless timeouts
          usedPerPageFallback = true;
          const pageResults: ParsedAiSheet[] = [];
          for (let i = 0; i < preparedImages.length; i++) {
            setSingleProgressText(
              `Mạng/máy chủ chậm, đang tách đọc trang ${i + 1}/${preparedImages.length}...`
            );
            const pageRes = await requestGradeSheetWithRetry(
              {
                ...commonPayload,
                images: [preparedImages[i]],
                pageIndex: i,
                pageTotal: preparedImages.length,
              },
              {
                timeoutMs: 40_000,
                onRetryWait: (sec, att) =>
                  setSingleProgressText(
                    `Trang ${i + 1}: chạm giới hạn tốc độ, thử lại lần ${att} sau ${sec}s...`
                  ),
              }
            );
            if (!pageRes.ok || !pageRes.data) {
              throw new Error(
                pageRes.error || `Không đọc được trang ${i + 1}/${preparedImages.length}.`
              );
            }
            pageResults.push(pageRes.data);
          }
          aiData = mergeParsedAiSheets(pageResults, activeExam.examCodes);
        } else {
          throw new Error(combinedRes.error || 'Không thể chấm bài học sinh này.');
        }
      }

      const detectedCode = (aiData.examCode || '').trim();
      const matchedVersion =
        activeExam.versions[detectedCode] ||
        activeExam.versions[defaultExamCode] ||
        refVersion;

      if (!matchedVersion) {
        throw new Error('Không tìm thấy mã đề tương ứng trong bộ đáp án.');
      }

      const studentAnswers = aiSheetToAnswersMap(aiData);
      const mergedNote = [
        readyPages.length > 1
          ? engine === 'local_ocr'
            ? `OCR cục bộ ${readyPages.length} trang`
            : usedPerPageFallback
              ? `Tách đọc & gộp ${readyPages.length} trang`
              : `Chấm gộp ${readyPages.length} trang`
          : '',
        aiData.confidenceNote || '',
      ]
        .filter(Boolean)
        .join(' · ');

      const evaluated = evaluateStudentSheet({
        id: opts?.reuseResultId || makeSafeId('res'),
        ownerId,
        classId: activeClass.id,
        examId: activeExam.id,
        maxScore: activeExam.maxScore,
        version: matchedVersion,
        studentName:
          manualName.trim() || aiData.studentName || (opts?.reuseResultId ? singleResult?.result.studentName || '' : ''),
        studentCode:
          manualCode.trim() || aiData.studentCode || (opts?.reuseResultId ? singleResult?.result.studentCode || '' : ''),
        examCode: matchedVersion.examCode,
        studentAnswers,
        essayFeedback: opts?.reuseResultId ? singleResult?.result.essayFeedback || [] : [],
        uncertain: aiData.uncertain || [],
        confidenceNote: mergedNote,
      });

      setSingleProgressText('Đang lưu kết quả...');
      if (opts?.reuseResultId) {
        await onUpdateResult(evaluated);
      } else {
        await onSaveResult(evaluated);
      }

      const tokens = (aiData.usage?.inputTokens || 0) + (aiData.usage?.outputTokens || 0);
      setSingleResult({
        result: evaluated as GradingResultData,
        tokens,
        durationMs: Math.round(performance.now() - t0),
        pages: readyPages.length,
        engineUsed: engine,
        providerUsed: aiData.provider,
      });
      setSingleOcrPreview(ocrPreview);
      setSingleQuickAnswers({ ...studentAnswers });
      setSingleEssayInputs((evaluated.essayFeedback || []).map((e) => (e.score ? String(e.score) : '')));
      setSingleEssayStatus('');
    } catch (err) {
      setSingleError(err instanceof Error ? err.message : 'Không thể chấm bài học sinh này.');
    } finally {
      setSingleBusy(false);
      setSingleProgressText('');
    }
  }

  async function handleSaveSingleAnswers() {
    if (!singleResult || savingSingleAnswers) return;
    const target = singleResult.result;
    const exam = exams.find((e) => e.id === target.examId);
    const version =
      exam?.versions[target.examCode] || (exam ? Object.values(exam.versions)[0] : undefined);
    if (!exam || !version) return;

    setSavingSingleAnswers(true);
    setSingleAnswersStatus('');
    try {
      const recalculated = evaluateStudentSheet({
        id: target.id,
        ownerId,
        classId: target.classId,
        examId: target.examId,
        maxScore: exam.maxScore,
        version,
        studentName: target.studentName,
        studentCode: target.studentCode,
        examCode: version.examCode,
        studentAnswers: singleQuickAnswers,
        essayFeedback: target.essayFeedback,
        uncertain: [],
        confidenceNote: 'Đã rà soát đáp án trắc nghiệm',
      });
      await onUpdateResult({ ...recalculated, needsReview: false });
      setSingleResult((prev) =>
        prev ? { ...prev, result: { ...recalculated, needsReview: false } as GradingResultData } : null
      );
      setSingleAnswersStatus('saved');
    } catch (err) {
      setSingleAnswersStatus(err instanceof Error ? err.message : 'Lỗi lưu đáp án trắc nghiệm.');
    } finally {
      setSavingSingleAnswers(false);
    }
  }

  async function handleSaveSingleEssay() {
    if (!singleResult || savingSingleEssay) return;
    const target = singleResult.result;
    const exam = exams.find((e) => e.id === target.examId);
    const version =
      exam?.versions[target.examCode] || (exam ? Object.values(exam.versions)[0] : undefined);
    if (!exam || !version) return;

    const updatedEssay = target.essayFeedback.map((ef, idx) => {
      const raw = (singleEssayInputs[idx] ?? '').trim().replace(',', '.');
      const parsed = raw === '' ? 0 : Number(raw);
      const clamped = Number.isFinite(parsed)
        ? Math.max(0, Math.min(ef.maxPoints, Math.round(parsed * 100) / 100))
        : 0;
      return { ...ef, score: clamped };
    });

    setSavingSingleEssay(true);
    setSingleEssayStatus('');
    try {
      const recalculated = evaluateStudentSheet({
        id: target.id,
        ownerId,
        classId: target.classId,
        examId: target.examId,
        maxScore: exam.maxScore,
        version,
        studentName: target.studentName,
        studentCode: target.studentCode,
        examCode: version.examCode,
        studentAnswers: target.studentAnswers,
        essayFeedback: updatedEssay,
        uncertain: [],
        confidenceNote: target.reviewNote,
      });
      await onUpdateResult({ ...recalculated, needsReview: target.needsReview });
      setSingleResult((prev) =>
        prev ? { ...prev, result: { ...recalculated, needsReview: target.needsReview } as GradingResultData } : null
      );
      setSingleEssayInputs(recalculated.essayFeedback.map((e) => String(e.score)));
      setSingleEssayStatus('saved');
    } catch (err) {
      setSingleEssayStatus(err instanceof Error ? err.message : 'Lỗi lưu điểm tự luận.');
    } finally {
      setSavingSingleEssay(false);
    }
  }

  function resetSingleStudent() {
    singlePages.forEach((p) => URL.revokeObjectURL(p.previewUrl));
    setSinglePages([]);
    setManualName('');
    setManualCode('');
    setSingleError('');
    setSingleResult(null);
    setSingleOcrPreview(null);
    setShowRawOcr(false);
    setSingleQuickAnswers({});
    setSingleAnswersStatus('');
    setSingleEssayInputs([]);
    setSingleEssayStatus('');
  }

  function moveSinglePage(index: number, delta: -1 | 1) {
    setSinglePages((prev) => {
      const target = index + delta;
      if (target < 0 || target >= prev.length) return prev;
      const copy = [...prev];
      const [moved] = copy.splice(index, 1);
      copy.splice(target, 0, moved);
      return copy;
    });
  }

  function removeSinglePage(id: string) {
    setSinglePages((prev) => {
      const target = prev.find((i) => i.id === id);
      if (target) URL.revokeObjectURL(target.previewUrl);
      return prev.filter((i) => i.id !== id);
    });
  }

  async function gradeBatchItem(item: BatchQueueItem): Promise<void> {
    if (!activeClass || !activeExam || !item.compressedBase64) return;
    const t0 = performance.now();

    setQueue((prev) =>
      prev.map((q) => (q.id === item.id ? { ...q, status: 'grading', errorMessage: undefined } : q))
    );

    const refCode = defaultExamCode || activeExam.examCodes[0];
    const refVersion = activeExam.versions[refCode] || Object.values(activeExam.versions)[0];

    try {
      let aiData: ParsedAiSheet;
      if (engine === 'local_ocr') {
        const ocrRes = await runLocalOcrOnImages({
          images: [{ base64: item.compressedBase64, mimeType: item.mimeType || 'image/jpeg' }],
          mcqCount: activeExam.mcqCount,
          examCodes: activeExam.examCodes,
          filterMode: ocrFilter,
          blueSensitivity,
          onProgress: (pct, status) => {
            setQueue((prev) =>
              prev.map((q) =>
                q.id === item.id
                  ? {
                      ...q,
                      errorMessage: pct > 0 && pct < 100 ? `${status} (${pct}%)` : status,
                    }
                  : q
              )
            );
          },
        });
        aiData = ocrRes.parsed;
      } else {
        const parsedRes = await requestGradeSheetWithRetry(
          {
            imageBase64: item.compressedBase64,
            mimeType: item.mimeType || 'image/jpeg',
            mcqCount: activeExam.mcqCount,
            tfCount: activeExam.tfCount,
            saCount: activeExam.saCount,
            examCodes: activeExam.examCodes,
            preferredModel: aiModel,
          },
          {
            timeoutMs: 38_000,
            isCancelled: () => cancelRef.current,
            onRetryWait: (sec, att) => {
              setQueue((prev) =>
                prev.map((q) =>
                  q.id === item.id
                    ? {
                        ...q,
                        errorMessage: `Chạm giới hạn tốc độ, tự thử lại lần ${att} sau ${sec}s...`,
                      }
                    : q
                )
              );
            },
          }
        );
        if (!parsedRes.ok || !parsedRes.data) {
          throw new Error(parsedRes.error || 'Lỗi máy chủ khi đọc phiếu.');
        }
        aiData = parsedRes.data;
      }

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
        essayFeedback: [],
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
                errorMessage: undefined,
                compressedBase64: undefined,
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
    const workerCount =
      engine === 'local_ocr' ? 1 : Math.min(Math.max(1, concurrency), pending.length);

    const workers = Array.from({ length: workerCount }, async () => {
      while (!cancelRef.current) {
        const idx = cursor;
        cursor += 1;
        if (idx >= pending.length) break;
        const item = pending[idx];
        if (!item.compressedBase64) continue;
        await gradeBatchItem(item);
        // Local OCR needs only a tiny yield; AI Cloud uses pacing to avoid HTTP 429 rate limits
        if (idx + workerCount < pending.length && !cancelRef.current) {
          const gapMs = engine === 'local_ocr' ? 60 : workerCount === 1 ? 1500 : 800;
          await waitCancelable(gapMs, () => cancelRef.current);
        }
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
  const readySingleCount = singlePages.filter((p) => p.compressedBase64).length;
  const compressingSingle = singlePages.some((p) => p.status === 'compressing');

  return (
    <div className="space-y-6">
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">Chụp & Chấm trắc nghiệm</h1>
          <p className="text-sm text-slate-600 mt-1">
            {engine === 'local_ocr'
              ? 'Đọc ảnh bằng Tesseract.js miễn phí ngay trên trình duyệt — 0 token, không bị timeout máy chủ'
              : 'AI chỉ đọc thông tin & đáp án trắc nghiệm — điểm tự luận do giáo viên tự nhập'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0 self-start lg:self-auto">
          {/* Engine Switcher */}
          <div className="flex items-center gap-1 p-1 bg-slate-200/80 rounded-lg">
            <button
              type="button"
              onClick={() => setEngine('local_ocr')}
              className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs sm:text-sm font-medium rounded-md whitespace-nowrap transition-colors min-h-[38px] cursor-pointer ${
                engine === 'local_ocr'
                  ? 'bg-white text-teal-800 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Cpu className="w-3.5 h-3.5" />
              <span>OCR miễn phí (Không AI)</span>
            </button>
            <button
              type="button"
              onClick={() => setEngine('ai')}
              className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs sm:text-sm font-medium rounded-md whitespace-nowrap transition-colors min-h-[38px] cursor-pointer ${
                engine === 'ai'
                  ? 'bg-white text-teal-800 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Cloud className="w-3.5 h-3.5" />
              <span>AI Cloud</span>
            </button>
          </div>

          {/* Mode Switcher */}
          <div className="flex items-center gap-1 p-1 bg-slate-200/80 rounded-lg">
            <button
              type="button"
              onClick={() => setMode('batch')}
              className={`px-3 py-2 text-xs sm:text-sm font-medium rounded-md whitespace-nowrap transition-colors min-h-[38px] cursor-pointer ${
                mode === 'batch' ? 'bg-white text-teal-800 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Hàng loạt (1 ảnh/HS)
            </button>
            <button
              type="button"
              onClick={() => setMode('single')}
              className={`px-3 py-2 text-xs sm:text-sm font-medium rounded-md whitespace-nowrap transition-colors min-h-[38px] cursor-pointer ${
                mode === 'single' ? 'bg-white text-teal-800 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              1 học sinh (nhiều trang)
            </button>
          </div>
        </div>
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

        {mode === 'batch' ? (
          engine === 'local_ocr' ? (
            <div className="space-y-1.5">
              <span className="text-xs font-medium text-slate-700 block">Chế độ xử lý</span>
              <p className="text-sm font-medium text-teal-800 pt-2">
                Chạy cục bộ trên máy · 0 token
              </p>
            </div>
          ) : (
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-700">
                Luồng xử lý song song ({concurrency})
              </span>
              <input
                type="range"
                min={1}
                max={6}
                value={concurrency}
                onChange={(e) => setConcurrency(Number(e.target.value))}
                className="w-full accent-teal-700 mt-2.5"
              />
            </label>
          )
        ) : (
          <div className="space-y-1.5">
            <span className="text-xs font-medium text-slate-700 block">Số trang tối đa</span>
            <p className="text-sm font-mono font-semibold text-slate-900 pt-2 tabular-nums">
              {singlePages.length}/{MAX_SINGLE_PAGES} trang / học sinh
            </p>
          </div>
        )}
      </div>

      {/* Optional Student Info Override in Single Multi-Page Mode */}
      {mode === 'single' && (
        <div className="bg-white border border-slate-200 rounded-xl p-4 grid grid-cols-1 sm:grid-cols-2 gap-3">
          <label className="block space-y-1">
            <span className="text-xs font-medium text-slate-700">
              Họ và tên học sinh (tùy chọn — bỏ trống để tự đọc)
            </span>
            <input
              type="text"
              placeholder="VD: Nguyễn Văn An"
              value={manualName}
              onChange={(e) => setManualName(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[42px]"
            />
          </label>
          <label className="block space-y-1">
            <span className="text-xs font-medium text-slate-700">
              SBD / Mã học sinh (tùy chọn)
            </span>
            <input
              type="text"
              placeholder="VD: 12014"
              value={manualCode}
              onChange={(e) => setManualCode(e.target.value)}
              className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg min-h-[42px]"
            />
          </label>
        </div>
      )}

      {/* Engine-specific Image Settings */}
      {engine === 'local_ocr' ? (
        <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg overflow-x-auto no-scrollbar">
              {(['blue_ink', 'adaptive_dark', 'enhanced'] as OcrFilterMode[]).map((f) => {
                const active = ocrFilter === f;
                return (
                  <button
                    key={f}
                    type="button"
                    onClick={() => setOcrFilter(f)}
                    className={`px-3 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 min-h-[36px] cursor-pointer ${
                      active ? 'bg-white text-teal-800 shadow-sm' : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {OCR_FILTER_META[f].label}
                  </button>
                );
              })}
            </div>
            <p className="text-xs text-slate-600">{OCR_FILTER_META[ocrFilter].desc}</p>
          </div>
          {ocrFilter === 'blue_ink' && (
            <div className="flex flex-col sm:flex-row sm:items-center gap-3 pt-2 border-t border-slate-100">
              <span className="text-xs font-medium text-slate-700 shrink-0 tabular-nums">
                Độ nhạy lọc mực xanh ({blueSensitivity})
              </span>
              <input
                type="range"
                min={8}
                max={40}
                value={blueSensitivity}
                onChange={(e) => setBlueSensitivity(Number(e.target.value))}
                className="w-full sm:w-56 accent-teal-700"
              />
              <span className="text-[11px] text-slate-500">
                Giảm nếu mất nét chữ nhạt · Tăng nếu còn lẫn bóng chữ mặt sau
              </span>
            </div>
          )}
        </div>
      ) : (
        <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 items-start">
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-700">Model AI đọc bài</span>
              <select
                value={aiModel}
                onChange={(e) => setAiModel(e.target.value as PreferredAiModel)}
                className="w-full px-3 py-2.5 text-sm border border-slate-300 rounded-lg bg-white min-h-[44px]"
              >
                {providerOptions.map((opt) => (
                  <option key={opt.id} value={opt.id} disabled={!opt.available}>
                    {opt.label}
                    {!opt.available ? ' (chưa cấu hình)' : ''}
                  </option>
                ))}
              </select>
              <p className="text-xs text-slate-500">
                {providerOptions.find((o) => o.id === aiModel)?.desc || ''}
              </p>
            </label>

            <div className="space-y-1.5">
              <span className="text-xs font-medium text-slate-700 block">Chất lượng ảnh gửi AI</span>
              <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg overflow-x-auto no-scrollbar">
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
              <p className="text-xs text-slate-500">{presetMeta.desc}</p>
            </div>
          </div>
        </div>
      )}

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
              disabled={mode === 'single' && singlePages.length >= MAX_SINGLE_PAGES}
              onClick={() => cameraRef.current?.click()}
              className="inline-flex items-center justify-center gap-2 px-5 py-3.5 text-sm font-semibold text-white bg-teal-700 rounded-xl hover:bg-teal-800 active:scale-[0.99] transition-transform disabled:opacity-50 min-h-[52px] cursor-pointer"
            >
              <Camera className="w-5 h-5" />
              <span>
                {mode === 'single'
                  ? singlePages.length > 0
                    ? `Chụp thêm trang ${singlePages.length + 1}`
                    : 'Chụp trang 1 (Camera)'
                  : 'Chụp bài làm (Camera)'}
              </span>
            </button>
            <button
              type="button"
              disabled={mode === 'single' && singlePages.length >= MAX_SINGLE_PAGES}
              onClick={() => galleryRef.current?.click()}
              className="inline-flex items-center justify-center gap-2 px-5 py-3.5 text-sm font-semibold text-slate-800 bg-slate-100 border border-slate-300 rounded-xl hover:bg-slate-200/70 transition-colors disabled:opacity-50 min-h-[52px] cursor-pointer"
            >
              <Upload className="w-5 h-5" />
              <span>
                {mode === 'single'
                  ? `Chọn các trang (tối đa ${MAX_SINGLE_PAGES})`
                  : 'Chọn nhiều ảnh (tối đa 50)'}
              </span>
            </button>
          </div>
          <p className="text-xs text-slate-500">
            {engine === 'local_ocr'
              ? 'OCR miễn phí đọc tốt nhất dạng "Câu 1: A", "1. B" rõ nét. Sau khi quét, bạn xem lại ảnh đã lọc và chỉnh nhanh câu đọc thiếu ngay bên dưới (chữ viết tay quá xấu nên chuyển sang AI Cloud).'
              : mode === 'single'
                ? 'Gộp nhiều trang ảnh phần trắc nghiệm của 1 học sinh. Khuyên dùng chế độ Cân bằng (giữ màu mực) để đọc đúng nét khoanh tròn & tô bút chì.'
                : 'Mỗi ảnh là 1 phiếu trắc nghiệm học sinh. Khuyên dùng chế độ Cân bằng (giữ màu mực 1280px) để đảm bảo độ chính xác cao nhất.'}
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

      {/* SINGLE STUDENT MULTI-PAGE WORKSPACE */}
      {mode === 'single' && (
        <div className="space-y-4">
          {singleError && (
            <div className="text-sm text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-4 py-3">
              {singleError}
            </div>
          )}

          {singlePages.length > 0 && (
            <div className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="text-xs text-slate-600 tabular-nums">
                  <span className="font-semibold text-slate-900">
                    {singlePages.length} trang ảnh
                  </span>{' '}
                  · Nén: {formatBytes(totalOrigBytes)} → {formatBytes(totalCompBytes)} (-{savedPct}%)
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={resetSingleStudent}
                    disabled={singleBusy}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-600 border border-slate-300 rounded-lg hover:bg-slate-50 min-h-[40px] cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Làm mới</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => gradeSingleStudentMultiPage()}
                    disabled={singleBusy || compressingSingle || readySingleCount === 0}
                    className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold text-white bg-teal-700 rounded-lg hover:bg-teal-800 disabled:opacity-50 min-h-[42px] cursor-pointer"
                  >
                    {singleBusy ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        <span>{singleProgressText || `Đang đọc ${readySingleCount} trang...`}</span>
                      </>
                    ) : (
                      <>
                        <Play className="w-4 h-4" />
                        <span>
                          {engine === 'local_ocr'
                            ? `Quét OCR miễn phí (${readySingleCount} trang)`
                            : `Chấm 1 học sinh (${readySingleCount} trang)`}
                        </span>
                      </>
                    )}
                  </button>
                </div>
              </div>

              {/* Ordered Pages Grid */}
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
                {singlePages.map((page, idx) => (
                  <div
                    key={page.id}
                    className="border border-slate-200 rounded-lg overflow-hidden bg-slate-50 flex flex-col"
                  >
                    <div className="relative aspect-[3/4] bg-slate-100">
                      <img
                        src={page.previewUrl}
                        alt={`Trang ${idx + 1}`}
                        className="w-full h-full object-cover"
                      />
                      <span className="absolute top-2 left-2 px-2 py-0.5 text-[11px] font-mono font-semibold bg-slate-900/80 text-white rounded">
                        Trang {idx + 1}
                      </span>
                      <button
                        type="button"
                        onClick={() => removeSinglePage(page.id)}
                        aria-label={`Xóa trang ${idx + 1}`}
                        className="absolute top-2 right-2 p-1.5 bg-white/90 text-slate-700 hover:text-rose-700 rounded-md shadow-sm cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    <div className="px-2 py-1.5 flex items-center justify-between gap-1 text-[11px] text-slate-600 bg-white border-t border-slate-200">
                      <button
                        type="button"
                        disabled={idx === 0}
                        onClick={() => moveSinglePage(idx, -1)}
                        title="Đưa lên trước"
                        className="p-1.5 rounded hover:bg-slate-100 disabled:opacity-30 cursor-pointer"
                      >
                        <ArrowLeft className="w-3.5 h-3.5" />
                      </button>
                      <span className="tabular-nums truncate">
                        {page.status === 'compressing'
                          ? 'Đang nén...'
                          : formatBytes(page.compressedSize)}
                      </span>
                      <button
                        type="button"
                        disabled={idx === singlePages.length - 1}
                        onClick={() => moveSinglePage(idx, 1)}
                        title="Đưa ra sau"
                        className="p-1.5 rounded hover:bg-slate-100 disabled:opacity-30 cursor-pointer"
                      >
                        <ArrowRight className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Immediate Result Card */}
          {singleResult && (
            <div className="bg-white border border-emerald-300 rounded-xl p-5 space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <div className="flex items-center gap-2 text-emerald-700 text-xs font-medium mb-1">
                    <CheckCircle2 className="w-4 h-4" />
                    <span>
                      Đã lưu kết quả lớp {activeClass.name} ({singleResult.pages} trang ·{' '}
                      {(singleResult.durationMs / 1000).toFixed(1)}s
                      {singleResult.providerUsed
                        ? ` · ${getProviderDisplayLabel(singleResult.providerUsed)}`
                        : ''}
                      {singleResult.tokens > 0 ? ` · ${singleResult.tokens.toLocaleString('vi-VN')} token` : ''})
                    </span>
                  </div>
                  <h2 className="text-lg font-bold text-slate-900">
                    {singleResult.result.studentName}
                  </h2>
                  <p className="text-xs text-slate-600 mt-0.5 font-mono">
                    {singleResult.result.studentCode ? `SBD ${singleResult.result.studentCode} · ` : ''}
                    Mã đề {singleResult.result.examCode}
                  </p>
                </div>

                <div className="text-right">
                  <p className="text-3xl font-mono font-bold text-teal-800 tabular-nums">
                    {singleResult.result.totalScore.toFixed(2)}
                    <span className="text-sm font-normal text-slate-500">
                      /{singleResult.result.maxScore}đ
                    </span>
                  </p>
                  <p className="text-xs text-slate-600 tabular-nums mt-0.5">
                    TN: {singleResult.result.mcqScore.toFixed(2)}đ · TL:{' '}
                    {singleResult.result.essayScore.toFixed(2)}đ
                  </p>
                </div>
              </div>

              <div className="pt-3 border-t border-slate-200 space-y-2 text-sm">
                <div>
                  <span className="font-medium text-slate-700">Các câu sai: </span>
                  <span className="text-rose-700 font-mono">
                    {singleResult.result.wrongList.length > 0
                      ? singleResult.result.wrongList.join(', ')
                      : 'Không có (Đúng toàn bộ)'}
                  </span>
                </div>
                {formatWrongMcqCorrectKeys(singleResult.result) && (
                  <div>
                    <span className="font-medium text-slate-700">Đáp án TN đúng: </span>
                    <span className="text-teal-800 font-mono font-medium">
                      {formatWrongMcqCorrectKeys(singleResult.result)}
                    </span>
                  </div>
                )}
                {singleResult.result.wrongDetails.filter((w) => w.kind !== 'ESSAY').length > 0 && (
                  <div className="pt-1">
                    <p className="text-xs font-medium text-slate-600 mb-1.5">
                      Đối chiếu bài đọc được (HS → Đáp án đúng)
                    </p>
                    <div className="flex flex-wrap gap-1.5">
                      {singleResult.result.wrongDetails
                        .filter((w) => w.kind !== 'ESSAY')
                        .map((wd) => (
                          <span
                            key={wd.q}
                            className="inline-flex items-center gap-1 px-2 py-0.5 text-xs font-mono bg-slate-100 border border-slate-200 rounded text-slate-800"
                          >
                            <span className="text-slate-500">{wd.q}:</span>
                            <span className="text-rose-700 font-semibold">{wd.studentAns}</span>
                            <span className="text-slate-400">→</span>
                            <span className="text-teal-800 font-semibold">{wd.correctAns}</span>
                          </span>
                        ))}
                    </div>
                  </div>
                )}
              </div>

              {/* Filtered OCR Image Preview & Quick Editable Answer Grid */}
              {(() => {
                const matchedExam = exams.find((e) => e.id === singleResult.result.examId);
                const matchedVersion =
                  matchedExam?.versions[singleResult.result.examCode] ||
                  (matchedExam ? Object.values(matchedExam.versions)[0] : undefined);
                const mcqItems = matchedVersion?.mcqItems || [];

                return (
                  <div className="pt-3 border-t border-slate-200 space-y-4">
                    {singleOcrPreview && (
                      <div className="space-y-2.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <p className="text-xs font-semibold text-slate-800">
                            Ảnh đã lọc cho Tesseract OCR (kiểm tra xem có bị mất nét mực không)
                          </p>
                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              onClick={() => setShowRawOcr((v) => !v)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200/70 rounded-md cursor-pointer"
                            >
                              {showRawOcr ? (
                                <EyeOff className="w-3.5 h-3.5" />
                              ) : (
                                <Eye className="w-3.5 h-3.5" />
                              )}
                              <span>{showRawOcr ? 'Ẩn văn bản OCR' : 'Xem văn bản OCR gốc'}</span>
                            </button>
                            {engine === 'local_ocr' && readySingleCount > 0 && (
                              <button
                                type="button"
                                disabled={singleBusy}
                                onClick={() =>
                                  gradeSingleStudentMultiPage({
                                    reuseResultId: singleResult.result.id,
                                  })
                                }
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-teal-800 bg-teal-50 border border-teal-200 hover:bg-teal-100 rounded-md disabled:opacity-50 cursor-pointer"
                              >
                                <RefreshCw className="w-3.5 h-3.5" />
                                <span>Quét lại với bộ lọc mới</span>
                              </button>
                            )}
                          </div>
                        </div>

                        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                          <div className="border border-slate-200 rounded-lg overflow-hidden bg-white max-h-64">
                            <img
                              src={singleOcrPreview.filteredUrl}
                              alt="Ảnh sau khi lọc OCR"
                              className="w-full h-full max-h-64 object-contain bg-slate-50"
                            />
                          </div>
                          {showRawOcr && (
                            <pre className="text-[11px] font-mono bg-slate-900 text-slate-100 p-3 rounded-lg overflow-auto max-h-64 whitespace-pre-wrap">
                              {singleOcrPreview.rawText || '(Không nhận diện được dòng văn bản nào)'}
                            </pre>
                          )}
                        </div>
                      </div>
                    )}

                    {mcqItems.length > 0 && (
                      <div className="space-y-2.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <p className="text-xs font-semibold text-slate-800">
                            Rà soát nhanh đáp án trắc nghiệm ({mcqItems.length} câu) — chạm để sửa nếu OCR đọc nhầm
                          </p>
                          {singleAnswersStatus === 'saved' && (
                            <span className="text-xs text-emerald-700 font-medium">
                              Đã lưu & tính lại điểm!
                            </span>
                          )}
                        </div>

                        <div className="grid grid-cols-4 sm:grid-cols-5 md:grid-cols-10 gap-1.5">
                          {mcqItems.map((item) => {
                            const key = `M${item.q}`;
                            const val = (singleQuickAnswers[key] || '').trim().toUpperCase();
                            const isEmpty = !val;
                            const isCorrect = !isEmpty && val === item.answer.trim().toUpperCase();
                            return (
                              <label
                                key={key}
                                className={`flex flex-col items-center p-1.5 rounded-lg border text-center ${
                                  isEmpty
                                    ? 'bg-amber-50 border-amber-300'
                                    : isCorrect
                                      ? 'bg-emerald-50 border-emerald-300'
                                      : 'bg-rose-50 border-rose-300'
                                }`}
                              >
                                <span className="text-[10px] font-mono font-semibold text-slate-600">
                                  C{item.q}
                                </span>
                                <select
                                  value={val}
                                  onChange={(e) => {
                                    setSingleAnswersStatus('');
                                    setSingleQuickAnswers((prev) => ({
                                      ...prev,
                                      [key]: e.target.value,
                                    }));
                                  }}
                                  className="w-full text-center font-mono text-xs font-bold bg-transparent text-slate-900 focus:outline-none cursor-pointer"
                                >
                                  <option value="">-</option>
                                  <option value="A">A</option>
                                  <option value="B">B</option>
                                  <option value="C">C</option>
                                  <option value="D">D</option>
                                </select>
                                {!isCorrect && (
                                  <span className="text-[9px] font-mono text-teal-800">
                                    ĐA:{item.answer}
                                  </span>
                                )}
                              </label>
                            );
                          })}
                        </div>

                        {singleAnswersStatus && singleAnswersStatus !== 'saved' && (
                          <p className="text-xs text-rose-700">{singleAnswersStatus}</p>
                        )}
                        <button
                          type="button"
                          disabled={savingSingleAnswers}
                          onClick={handleSaveSingleAnswers}
                          className="inline-flex items-center justify-center px-4 py-2 text-xs sm:text-sm font-semibold text-white bg-teal-700 rounded-lg hover:bg-teal-800 disabled:opacity-60 min-h-[40px] cursor-pointer"
                        >
                          {savingSingleAnswers
                            ? 'Đang lưu...'
                            : 'Lưu đáp án trắc nghiệm & tính lại điểm'}
                        </button>
                      </div>
                    )}
                  </div>
                );
              })()}

              {singleResult.result.essayFeedback.length > 0 && (
                <div className="space-y-2.5 pt-3 border-t border-slate-200">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-xs font-semibold text-slate-800">
                      Nhập điểm tự luận thủ công
                    </p>
                    {singleEssayStatus === 'saved' && (
                      <span className="text-xs text-emerald-700 font-medium">
                        Đã cập nhật điểm tổng!
                      </span>
                    )}
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {singleResult.result.essayFeedback.map((ef, idx) => (
                      <label
                        key={ef.q}
                        className="flex items-center justify-between gap-3 px-3 py-2 border border-slate-200 rounded-lg bg-slate-50/70"
                      >
                        <span className="text-xs font-mono font-semibold text-teal-800">{ef.q}</span>
                        <div className="flex items-center gap-1.5">
                          <input
                            type="text"
                            inputMode="decimal"
                            placeholder="0"
                            value={singleEssayInputs[idx] ?? ''}
                            onChange={(e) => {
                              const rawVal = e.target.value;
                              if (!/^[0-9.,]*$/.test(rawVal)) return;
                              setSingleEssayStatus('');
                              setSingleEssayInputs((prev) => {
                                const next = [...prev];
                                next[idx] = rawVal;
                                return next;
                              });
                            }}
                            className="w-20 text-right font-mono text-sm px-2.5 py-1.5 bg-white border border-slate-300 rounded-md tabular-nums"
                          />
                          <span className="text-xs text-slate-500 font-mono">/{ef.maxPoints}đ</span>
                        </div>
                      </label>
                    ))}
                  </div>
                  {singleEssayStatus && singleEssayStatus !== 'saved' && (
                    <p className="text-xs text-rose-700">{singleEssayStatus}</p>
                  )}
                  <button
                    type="button"
                    disabled={savingSingleEssay}
                    onClick={handleSaveSingleEssay}
                    className="inline-flex items-center justify-center px-4 py-2 text-xs sm:text-sm font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-60 min-h-[40px] cursor-pointer"
                  >
                    {savingSingleEssay ? 'Đang lưu...' : 'Lưu điểm tự luận'}
                  </button>
                </div>
              )}

              <div className="flex flex-wrap gap-2 pt-2">
                <button
                  type="button"
                  onClick={resetSingleStudent}
                  className="inline-flex items-center gap-1.5 px-4 py-2.5 text-sm font-semibold text-white bg-teal-700 rounded-lg hover:bg-teal-800 min-h-[42px] cursor-pointer"
                >
                  <Camera className="w-4 h-4" />
                  <span>Chấm học sinh tiếp theo</span>
                </button>
                <button
                  type="button"
                  onClick={onOpenResults}
                  className="px-4 py-2.5 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 min-h-[42px] cursor-pointer"
                >
                  Xem bảng điểm
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* BATCH QUEUE WORKSPACE */}
      {mode === 'batch' && queue.length > 0 && (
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
                    {item.status === 'grading' && (
                      <span className={item.errorMessage ? 'text-amber-700 font-medium' : ''}>
                        {item.errorMessage || 'Đang đọc phiếu & chấm điểm...'}
                      </span>
                    )}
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
