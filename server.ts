import express from 'express';
import dotenv from 'dotenv';
import path from 'path';
import fs from 'fs';
import { GoogleGenAI } from '@google/genai';

dotenv.config();

const PORT = Number(process.env.PORT) || 3000;
const isProduction = process.env.NODE_ENV === 'production';

const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
});

interface GradeSheetImageInput {
  base64: string;
  mimeType: string;
}

interface GradeSheetBody {
  imageBase64?: string;
  mimeType?: string;
  images?: GradeSheetImageInput[];
  mcqCount?: number;
  tfCount?: number;
  saCount?: number;
  examCodes?: string[];
  pageIndex?: number;
  pageTotal?: number;
  stream?: boolean;
  preferredModel?: string;
}

type PreferredModelId = 'auto' | 'gemini-helium' | 'gemini-3.5-flash-lite' | 'deepseek' | 'groq' | 'openrouter';

const ALLOWED_PREFERRED_MODELS = new Set<PreferredModelId>([
  'auto',
  'gemini-helium',
  'gemini-3.5-flash-lite',
  'deepseek',
  'groq',
  'openrouter',
]);

function normalizePreferredModel(raw: unknown): PreferredModelId {
  if (typeof raw === 'string' && ALLOWED_PREFERRED_MODELS.has(raw as PreferredModelId)) {
    return raw as PreferredModelId;
  }
  return 'auto';
}

function getProvidersList() {
  const hasGemini = Boolean(process.env.GEMINI_API_KEY);
  const hasDeepSeek = Boolean(process.env.DEEPSEEK_API_KEY);
  const hasGroq = Boolean(process.env.GROQ_API_KEY);
  const hasOpenRouter = Boolean(process.env.OPENROUTER_API_KEY);
  return [
    {
      id: 'auto',
      label: 'Tự động (khuyên dùng · nhanh nhất)',
      desc: 'Ưu tiên Gemini 3.5 Flash Lite (3–6 giây), tự chuyển Helium / DeepSeek / dự phòng khi cần',
      available: hasGemini || hasDeepSeek || hasGroq || hasOpenRouter,
    },
    {
      id: 'gemini-3.5-flash-lite',
      label: 'Gemini 3.5 Flash Lite (nhanh nhất)',
      desc: 'Tốc độ cao (3–6 giây cho 2 ảnh), đọc tốt chữ viết tay & trắc nghiệm',
      available: hasGemini,
    },
    {
      id: 'gemini-helium',
      label: 'Gemini Helium (chậm hơn)',
      desc: 'Đọc sâu cho giấy thi quá mờ/thấm mực nặng nhưng có thể mất 10–20 giây',
      available: hasGemini,
    },
    {
      id: 'deepseek',
      label: 'DeepSeek Vision',
      desc: hasDeepSeek
        ? `Model: ${process.env.DEEPSEEK_VISION_MODEL || 'deepseek-flash'}`
        : 'Chưa cấu hình DEEPSEEK_API_KEY trên máy chủ',
      available: hasDeepSeek,
    },
    {
      id: 'groq',
      label: 'Groq Vision',
      desc: hasGroq
        ? `Model: ${process.env.GROQ_VISION_MODEL || 'qwen/qwen3.8-27b'}`
        : 'Chưa cấu hình GROQ_API_KEY trên máy chủ',
      available: hasGroq,
    },
    {
      id: 'openrouter',
      label: 'OpenRouter Free Vision',
      desc: hasOpenRouter
        ? `Model: ${process.env.OPENROUTER_VISION_MODEL || 'openrouter/free'}`
        : 'Chưa cấu hình OPENROUTER_API_KEY trên máy chủ',
      available: hasOpenRouter,
    },
  ];
}

const ALLOWED_MIME = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp']);
const MAX_PAGES = 8;

function buildAccurateMcqPrompt(body: GradeSheetBody, pageCount: number): string {
  const mcqCount = Math.min(Math.max(Number(body.mcqCount) || 0, 0), 100);
  const tfCount = Math.min(Math.max(Number(body.tfCount) || 0, 0), 40);
  const saCount = Math.min(Math.max(Number(body.saCount) || 0, 0), 40);
  const codes = Array.isArray(body.examCodes) ? body.examCodes.slice(0, 12).map(String) : [];
  const isSingleOfMany =
    pageCount === 1 &&
    typeof body.pageIndex === 'number' &&
    typeof body.pageTotal === 'number' &&
    body.pageTotal > 1;

  const lines: string[] = [
    pageCount > 1
      ? `Các ${pageCount} ảnh sau là các trang của CÙNG 1 HỌC SINH. Hãy đọc cẩn thận thông tin & TẤT CẢ đáp án trắc nghiệm (bỏ qua phần tự luận).`
      : isSingleOfMany
        ? `Đây là TRANG ${(body.pageIndex ?? 0) + 1}/${body.pageTotal} của 1 học sinh. CHỈ trả về các câu trắc nghiệm CÓ XUẤT HIỆN trên trang này (không liệt kê câu của trang khác). Bỏ qua phần tự luận.`
        : 'Hãy đọc thật cẩn thận thông tin học sinh & TẤT CẢ đáp án trắc nghiệm trên ảnh (bỏ qua phần tự luận).',
    '',
    'QUY TẮC ĐỌC CHÍNH XÁC (RẤT QUAN TRỌNG):',
    '- Hỗ trợ 3 kiểu bài Việt Nam: (a) giấy thi kẻ ngang học sinh tự viết tay dạng "Câu 1: A", "1. B", "1) C", "1-D"; (b) phiếu tô bong bóng OMR; (c) đề in sẵn học sinh khoanh tròn/gạch chân/đánh dấu X.',
    '- CHỐNG THẤM MỰC MẶT SAU: Giấy thi rất hay bị in mờ/thấm ngược chữ viết tay từ mặt sau (chữ ngược chiều gương, màu xám/mờ nhạt nằm sau dòng kẻ). BỎ QUA HOÀN TOÀN chữ ngược chiều/mờ đó! CHỈ đọc nét chữ viết tay rõ nét, xuôi chiều ở mặt trước (thường mực bút bi xanh hoặc đen đậm).',
    '- Bám đúng SỐ CÂU viết/in trên từng dòng (q). TUYỆT ĐỐI không lệch dòng khi có câu bỏ trống.',
    '- Nếu học sinh gạch bỏ đáp án cũ rồi viết/khoanh/tô rõ đáp án mới, chỉ lấy ĐÁP ÁN MỚI. Chỉ ghi "?" khi 2 đáp án cùng được chọn rõ ràng ngang nhau.',
    '- Kiểm tra lại từng cặp {q, a} trước khi xuất JSON.',
    '',
    '1. Thông tin học sinh (tìm ở khung đầu trang, VD mục "HỌ TÊN THÍ SINH", "SBD"):',
    '- studentName: họ tên học sinh (không thấy/mờ để "").',
    '- studentCode: SBD/mã học sinh (không thấy/trống để "").',
    '- examCode: mã đề (chỉ ghi nếu nhìn rõ; giấy kẻ ngang không ghi mã đề thì để "", KHÔNG đoán mò).',
  ];

  if (codes.length > 0) {
    lines.push(`  (Mã đề hợp lệ tham khảo: ${codes.join(', ')})`);
  }

  if (mcqCount > 0) {
    lines.push(
      `2. mcq — Trắc nghiệm nhiều lựa chọn (tối đa câu 1..${mcqCount}):`,
      '   Mỗi phần tử { "q": <số câu>, "a": <"A"|"B"|"C"|"D"|""|"?"> }.'
    );
  } else {
    lines.push('2. mcq: trả [].');
  }

  if (tfCount > 0) {
    lines.push(
      `3. tf — Đúng/Sai 4 ý a,b,c,d (tối đa câu 1..${tfCount}):`,
      '   Mỗi phần tử { "q": <số câu>, "a": "<4 ký tự theo thứ tự a,b,c,d>" }. Dùng D=Đúng, S=Sai, -=bỏ trống, ?=tô cả 2.'
    );
  } else {
    lines.push('3. tf: trả [].');
  }

  if (saCount > 0) {
    lines.push(
      `4. sa — Trả lời ngắn (tối đa câu 1..${saCount}):`,
      '   Mỗi phần tử { "q": <số câu>, "a": "<số/giá trị học sinh viết hoặc tô>" }. Dùng "." cho số thập phân.'
    );
  } else {
    lines.push('4. sa: trả [].');
  }

  lines.push(
    '5. uncertain: danh sách mã câu bị mờ/khó đọc (VD ["M4","ĐS2"]). Rõ hết để [].',
    '6. confidenceNote: "" hoặc ghi chú ngắn <= 12 từ nếu ảnh mờ/nghiêng.',
    'CHỈ trả về JSON hợp lệ đúng các khóa: studentName, studentCode, examCode, mcq, tf, sa, uncertain, confidenceNote.'
  );

  return lines.join('\n');
}

function getResponseSchema() {
  return {
    type: 'object',
    properties: {
      studentName: { type: 'string' },
      studentCode: { type: 'string' },
      examCode: { type: 'string' },
      mcq: {
        type: 'array',
        items: {
          type: 'object',
          properties: { q: { type: 'integer' }, a: { type: 'string' } },
          required: ['q', 'a'],
        },
      },
      tf: {
        type: 'array',
        items: {
          type: 'object',
          properties: { q: { type: 'integer' }, a: { type: 'string' } },
          required: ['q', 'a'],
        },
      },
      sa: {
        type: 'array',
        items: {
          type: 'object',
          properties: { q: { type: 'integer' }, a: { type: 'string' } },
          required: ['q', 'a'],
        },
      },
      uncertain: { type: 'array', items: { type: 'string' } },
      confidenceNote: { type: 'string' },
    },
    required: ['studentName', 'studentCode', 'examCode', 'mcq', 'tf', 'sa', 'uncertain', 'confidenceNote'],
  };
}

function sanitizeParsedResult(parsed: Record<string, unknown>): Record<string, unknown> {
  const mcqRaw = Array.isArray(parsed.mcq) ? parsed.mcq : [];
  const mcq = mcqRaw
    .filter((item): item is { q: unknown; a: unknown } => Boolean(item) && typeof item === 'object')
    .map((item) => {
      const q = Math.round(Number(item.q));
      const rawA = String(item.a || '').trim().toUpperCase();
      let cleanA = '';
      if (rawA === '?') {
        cleanA = '?';
      } else {
        const match = rawA.match(/\b([ABCD])\b/) || rawA.match(/^([ABCD])/);
        cleanA = match ? match[1] : '';
      }
      return { q, a: cleanA };
    })
    .filter((item) => Number.isFinite(item.q) && item.q >= 1 && item.q <= 100);

  const tfRaw = Array.isArray(parsed.tf) ? parsed.tf : [];
  const tf = tfRaw
    .filter((item): item is { q: unknown; a: unknown } => Boolean(item) && typeof item === 'object')
    .map((item) => ({
      q: Math.round(Number(item.q)),
      a: String(item.a || '').trim().toUpperCase(),
    }))
    .filter((item) => Number.isFinite(item.q) && item.q >= 1 && item.q <= 40);

  const saRaw = Array.isArray(parsed.sa) ? parsed.sa : [];
  const sa = saRaw
    .filter((item): item is { q: unknown; a: unknown } => Boolean(item) && typeof item === 'object')
    .map((item) => ({
      q: Math.round(Number(item.q)),
      a: String(item.a || '').trim(),
    }))
    .filter((item) => Number.isFinite(item.q) && item.q >= 1 && item.q <= 40);

  return {
    studentName: String(parsed.studentName || '').trim(),
    studentCode: String(parsed.studentCode || '').trim(),
    examCode: String(parsed.examCode || '').trim(),
    mcq,
    tf,
    sa,
    essay: [],
    uncertain: Array.isArray(parsed.uncertain)
      ? parsed.uncertain.map((x) => String(x || '').trim()).filter(Boolean)
      : [],
    confidenceNote: String(parsed.confidenceNote || '').trim(),
  };
}

function extractUsage(interaction: unknown): { inputTokens?: number; outputTokens?: number } {
  const record = interaction as {
    usage?: {
      total_input_tokens?: number;
      total_output_tokens?: number;
      input_tokens?: number;
      output_tokens?: number;
      promptTokenCount?: number;
      candidatesTokenCount?: number;
    };
  };
  const u = record?.usage;
  if (!u) return {};
  return {
    inputTokens: u.total_input_tokens ?? u.input_tokens ?? u.promptTokenCount,
    outputTokens: u.total_output_tokens ?? u.output_tokens ?? u.candidatesTokenCount,
  };
}

function cleanJsonText(rawText: string): string {
  const stripped = rawText
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '')
    .trim();
  const start = stripped.indexOf('{');
  const end = stripped.lastIndexOf('}');
  if (start >= 0 && end > start) {
    return stripped.slice(start, end + 1);
  }
  return stripped;
}

function isRateLimitError(error: unknown): boolean {
  const raw = error instanceof Error ? error.message : String(error);
  const status = (error as { status?: number })?.status;
  return status === 429 || raw.includes('RESOURCE_EXHAUSTED') || raw.includes('429');
}

function mapGeminiError(error: unknown): { status: number; message: string; dailyQuota?: boolean } {
  const raw = error instanceof Error ? error.message : String(error);
  const statusMatch = (error as { status?: number })?.status;
  if (raw.includes('API_KEY_INVALID') || raw.includes('PERMISSION_DENIED') || statusMatch === 403) {
    return {
      status: 403,
      message:
        'Khóa Gemini API không hợp lệ hoặc thiếu quyền. Vui lòng kiểm tra trong mục Settings > Secrets.',
    };
  }
  if (raw.includes('RESOURCE_EXHAUSTED') || statusMatch === 429) {
    const isDaily = /per\s*day|daily|PerDay/i.test(raw);
    return {
      status: 429,
      dailyQuota: isDaily,
      message: isDaily
        ? 'Các model Gemini miễn phí đã hết hạn mức hôm nay. Bạn có thể cấu hình thêm DEEPSEEK_API_KEY, GROQ_API_KEY hoặc OPENROUTER_API_KEY trong biến môi trường, hoặc bật thanh toán cho Gemini API.'
        : 'Đang chạm giới hạn tốc độ gọi API theo phút (429). Hệ thống sẽ tự động giãn cách và thử lại — hoặc giảm luồng song song về 1.',
    };
  }
  if (raw.includes('DEADLINE_EXCEEDED') || raw.includes('timeout') || statusMatch === 504) {
    return {
      status: 504,
      message:
        'Thời gian đọc ảnh quá lâu. Hệ thống sẽ tự thử tách từng trang hoặc bạn hãy giảm kích thước ảnh.',
    };
  }
  return {
    status: 500,
    message: 'Không thể đọc ảnh bài làm lúc này. Vui lòng thử lại với ảnh rõ nét hơn.',
  };
}

function normalizeImages(
  body: GradeSheetBody | undefined
): Array<{ data: string; mimeType: string }> {
  if (!body) return [];
  const rawList: GradeSheetImageInput[] =
    Array.isArray(body.images) && body.images.length > 0
      ? body.images.slice(0, MAX_PAGES)
      : typeof body.imageBase64 === 'string' && body.imageBase64.trim()
        ? [{ base64: body.imageBase64, mimeType: body.mimeType || 'image/jpeg' }]
        : [];

  return rawList
    .filter((item) => item && typeof item.base64 === 'string' && item.base64.trim().length > 0)
    .map((item) => {
      const m =
        typeof item.mimeType === 'string' && ALLOWED_MIME.has(item.mimeType.toLowerCase())
          ? item.mimeType.toLowerCase()
          : 'image/jpeg';
      return {
        mimeType: m === 'image/jpg' ? 'image/jpeg' : m,
        data: item.base64.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, ''),
      };
    });
}

async function callOpenAiCompatibleVision(params: {
  url: string;
  apiKey: string;
  model: string;
  prompt: string;
  images: Array<{ data: string; mimeType: string }>;
  extraHeaders?: Record<string, string>;
}): Promise<{ data: Record<string, unknown>; usage: { inputTokens?: number; outputTokens?: number } }> {
  const content: Array<
    | { type: 'text'; text: string }
    | { type: 'image_url'; image_url: { url: string } }
  > = [];

  params.images.forEach((img, idx) => {
    if (params.images.length > 1) {
      content.push({ type: 'text', text: `[Trang ${idx + 1}/${params.images.length}]` });
    }
    content.push({
      type: 'image_url',
      image_url: { url: `data:${img.mimeType};base64,${img.data}` },
    });
  });
  content.push({ type: 'text', text: params.prompt });

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12_000);
  let resp: Response;
  try {
    resp = await fetch(params.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${params.apiKey}`,
        ...(params.extraHeaders || {}),
      },
      body: JSON.stringify({
        model: params.model,
        messages: [
          {
            role: 'system',
            content:
              'Bạn là chuyên gia OCR bài thi viết tay và phiếu trắc nghiệm Việt Nam. Bỏ qua chữ thấm ngược mờ từ mặt sau. Chỉ trả về một đối tượng JSON hợp lệ đúng mẫu: {"studentName":"","studentCode":"","examCode":"","mcq":[{"q":1,"a":"A"}],"tf":[],"sa":[],"uncertain":[],"confidenceNote":""}. Không kèm markdown hay giải thích.',
          },
          { role: 'user', content },
        ],
        temperature: 0,
        max_tokens: 1024,
        response_format: { type: 'json_object' },
      }),
      signal: controller.signal,
    });
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error('DEADLINE_EXCEEDED: provider timed out');
    }
    throw err;
  } finally {
    clearTimeout(timeout);
  }

  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    const e = new Error(`${resp.status}: ${errText.slice(0, 200)}`) as Error & { status?: number };
    e.status = resp.status;
    throw e;
  }

  const json = (await resp.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
    usage?: { prompt_tokens?: number; completion_tokens?: number };
  };
  const raw = json.choices?.[0]?.message?.content?.trim() || '';
  if (!raw) throw new Error('EMPTY_MODEL_OUTPUT');
  const parsed = sanitizeParsedResult(JSON.parse(cleanJsonText(raw)) as Record<string, unknown>);
  return {
    data: parsed,
    usage: {
      inputTokens: json.usage?.prompt_tokens,
      outputTokens: json.usage?.completion_tokens,
    },
  };
}

const providerCooldownUntil = new Map<string, number>();

function recordProviderFailure(id: string, err: unknown) {
  const raw = err instanceof Error ? err.message : String(err);
  const status = (err as { status?: number })?.status;
  const isDaily = /per\s*day|daily|PerDay/i.test(raw);
  if (status === 401 || status === 403 || status === 404 || isDaily) {
    // Skip dead/invalid/daily-exhausted providers for 10 minutes
    providerCooldownUntil.set(id, Date.now() + 10 * 60_000);
  } else {
    // Transient timeout/429/error: cool down briefly (45s) so next request jumps to healthy model
    providerCooldownUntil.set(id, Date.now() + 45_000);
  }
}

async function runWithProviderFallback(params: {
  images: Array<{ data: string; mimeType: string }>;
  prompt: string;
  preferredModel?: PreferredModelId;
  onProgress?: () => void;
}): Promise<{ data: Record<string, unknown>; usage: { inputTokens?: number; outputTokens?: number }; provider: string }> {
  const inputBlocks: Array<
    { type: 'image'; mime_type: string; data: string } | { type: 'text'; text: string }
  > = [];
  params.images.forEach((img, idx) => {
    if (params.images.length > 1) {
      inputBlocks.push({ type: 'text', text: `[Trang ${idx + 1}/${params.images.length}]` });
    }
    inputBlocks.push({
      type: 'image',
      mime_type: img.mimeType,
      data: img.data,
    });
  });
  inputBlocks.push({ type: 'text', text: params.prompt });

  const preferred = params.preferredModel || 'auto';
  let lastError: unknown;

  const tryGeminiModel = async (
    model: 'gemini-helium' | 'gemini-3.5-flash-lite',
    timeoutMs: number
  ) => {
    const timeoutErr = new Error('DEADLINE_EXCEEDED: provider timed out');
    return await Promise.race([
      (async () => {
        const stream = await ai.interactions.create({
          model,
          system_instruction:
            'Bạn là chuyên gia OMR/OCR phiếu thi và giấy thi viết tay Việt Nam. Bỏ qua chữ thấm mực ngược từ mặt sau. Chỉ xuất JSON chuẩn theo schema.',
          input: inputBlocks,
          generation_config: { thinking_level: 'low' },
          response_format: {
            type: 'text',
            mime_type: 'application/json',
            schema: getResponseSchema(),
          },
          stream: true,
          store: false,
        });

        let accumulated = '';
        let usage: { inputTokens?: number; outputTokens?: number } = {};
        let lastTick = 0;

        for await (const event of stream) {
          if (event.event_type === 'step.delta' && event.delta.type === 'text' && event.delta.text) {
            accumulated += event.delta.text;
            const now = Date.now();
            if (now - lastTick > 600) {
              lastTick = now;
              params.onProgress?.();
            }
          } else if (event.event_type === 'interaction.completed') {
            usage = extractUsage(event.interaction);
          }
        }

        const cleaned = cleanJsonText(accumulated);
        if (!cleaned) throw new Error('EMPTY_MODEL_OUTPUT');
        const parsed = sanitizeParsedResult(JSON.parse(cleaned) as Record<string, unknown>);
        return { data: parsed, usage, provider: model };
      })(),
      new Promise<never>((_, reject) => setTimeout(() => reject(timeoutErr), timeoutMs)),
    ]);
  };

  const tryDeepSeek = async () => {
    params.onProgress?.();
    const dsRes = await callOpenAiCompatibleVision({
      url: 'https://api.deepseek.com/chat/completions',
      apiKey: process.env.DEEPSEEK_API_KEY!,
      model: process.env.DEEPSEEK_VISION_MODEL || 'deepseek-flash',
      prompt: params.prompt,
      images: params.images,
    });
    return { ...dsRes, provider: 'deepseek' };
  };

  const tryGroq = async () => {
    params.onProgress?.();
    const groqRes = await callOpenAiCompatibleVision({
      url: 'https://api.groq.com/openai/v1/chat/completions',
      apiKey: process.env.GROQ_API_KEY!,
      model: process.env.GROQ_VISION_MODEL || 'qwen/qwen3.8-27b',
      prompt: params.prompt,
      images: params.images,
    });
    return { ...groqRes, provider: 'groq' };
  };

  const tryOpenRouter = async () => {
    params.onProgress?.();
    const orRes = await callOpenAiCompatibleVision({
      url: 'https://openrouter.ai/api/v1/chat/completions',
      apiKey: process.env.OPENROUTER_API_KEY!,
      model: process.env.OPENROUTER_VISION_MODEL || 'openrouter/free',
      prompt: params.prompt,
      images: params.images,
      extraHeaders: { 'X-Title': 'ChamBai' },
    });
    return { ...orRes, provider: 'openrouter' };
  };

  // Fastest reliable model first in auto mode (flash-lite reads 2 photos in 2.5–6s)
  const attempts: Array<{ id: string; run: () => Promise<{ data: Record<string, unknown>; usage: { inputTokens?: number; outputTokens?: number }; provider: string }> }> = [];
  const hasGemini = Boolean(process.env.GEMINI_API_KEY);
  const hasDeepSeek = Boolean(process.env.DEEPSEEK_API_KEY);
  const hasGroq = Boolean(process.env.GROQ_API_KEY);
  const hasOpenRouter = Boolean(process.env.OPENROUTER_API_KEY);

  const pushIf = (id: string) => {
    if (attempts.some((a) => a.id === id)) return;
    if ((id === 'gemini-helium' || id === 'gemini-3.5-flash-lite') && hasGemini) {
      const timeoutMs = preferred === id ? 18_000 : 14_000;
      attempts.push({ id, run: () => tryGeminiModel(id, timeoutMs) });
    } else if (id === 'deepseek' && hasDeepSeek) {
      attempts.push({ id, run: tryDeepSeek });
    } else if (id === 'groq' && hasGroq) {
      attempts.push({ id, run: tryGroq });
    } else if (id === 'openrouter' && hasOpenRouter) {
      attempts.push({ id, run: tryOpenRouter });
    }
  };

  if (preferred !== 'auto') pushIf(preferred);
  pushIf('gemini-3.5-flash-lite');
  pushIf('gemini-helium');
  pushIf('deepseek');
  pushIf('groq');
  pushIf('openrouter');

  const now = Date.now();
  const healthyAttempts = attempts.filter(
    (a) => a.id === preferred || (providerCooldownUntil.get(a.id) || 0) <= now
  );
  const runOrder = healthyAttempts.length > 0 ? healthyAttempts : attempts;

  for (const attempt of runOrder) {
    try {
      const result = await attempt.run();
      providerCooldownUntil.delete(attempt.id);
      return result;
    } catch (err) {
      lastError = err;
      recordProviderFailure(attempt.id, err);
      console.warn(`[grade-sheet] ${attempt.id} failed:`, err instanceof Error ? err.message : err);
      const msg = String(err);
      if (
        isRateLimitError(err) ||
        msg.includes('DEADLINE_EXCEEDED') ||
        msg.includes('EMPTY_MODEL_OUTPUT') ||
        attempt.id === 'deepseek' ||
        attempt.id === 'groq' ||
        attempt.id === 'openrouter'
      ) {
        continue;
      }
      if (preferred === attempt.id) break;
    }
  }

  throw lastError || new Error('Chưa cấu hình GEMINI_API_KEY / DEEPSEEK_API_KEY / GROQ_API_KEY / OPENROUTER_API_KEY.');
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '16mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  app.get('/api/providers', (_req, res) => {
    res.json({ providers: getProvidersList() });
  });

  app.post('/api/grade-sheet', async (req, res) => {
    const body = req.body as GradeSheetBody | undefined;
    const normalizedImages = normalizeImages(body);
    if (normalizedImages.length === 0) {
      res.status(400).json({ error: 'Thiếu dữ liệu hình ảnh bài làm.' });
      return;
    }

    const totalBase64Len = normalizedImages.reduce((sum, img) => sum + img.data.length, 0);
    if (totalBase64Len > 14_000_000) {
      res.status(413).json({ error: 'Tổng dung lượng các trang ảnh vượt quá giới hạn cho phép.' });
      return;
    }

    if (
      !process.env.GEMINI_API_KEY &&
      !process.env.DEEPSEEK_API_KEY &&
      !process.env.GROQ_API_KEY &&
      !process.env.OPENROUTER_API_KEY
    ) {
      res.status(500).json({
        error: 'Chưa cấu hình khóa API đọc ảnh trên máy chủ (GEMINI_API_KEY, DEEPSEEK_API_KEY, GROQ_API_KEY hoặc OPENROUTER_API_KEY).',
      });
      return;
    }

    const prompt = buildAccurateMcqPrompt(body!, normalizedImages.length);
    const preferredModel = normalizePreferredModel(body?.preferredModel);
    const wantsStream = Boolean(body?.stream);

    if (wantsStream) {
      res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('X-Accel-Buffering', 'no');
      if (typeof res.flushHeaders === 'function') {
        res.flushHeaders();
      }
      const sendLine = (obj: Record<string, unknown>) => {
        if (!res.writableEnded) {
          res.write(`${JSON.stringify(obj)}\n`);
        }
      };

      sendLine({ type: 'start', pages: normalizedImages.length });
      const heartbeat = setInterval(() => sendLine({ type: 'ping' }), 2000);

      try {
        const result = await runWithProviderFallback({
          images: normalizedImages,
          prompt,
          preferredModel,
          onProgress: () => sendLine({ type: 'progress' }),
        });
        clearInterval(heartbeat);
        console.log(`[grade-sheet] Graded via ${result.provider}`);
        sendLine({
          type: 'result',
          data: { ...result.data, usage: result.usage, provider: result.provider },
        });
        res.end();
        return;
      } catch (err) {
        clearInterval(heartbeat);
        console.error('[grade-sheet] Error:', err);
        const mapped = mapGeminiError(err);
        sendLine({
          type: 'error',
          status: mapped.status,
          error: mapped.message,
          dailyQuota: Boolean(mapped.dailyQuota),
        });
        res.end();
        return;
      }
    }

    try {
      const result = await runWithProviderFallback({
        images: normalizedImages,
        prompt,
        preferredModel,
      });
      console.log(`[grade-sheet] Graded via ${result.provider}`);
      res.json({ ...result.data, usage: result.usage, provider: result.provider });
    } catch (err) {
      console.error('[grade-sheet] Error:', err);
      const mapped = mapGeminiError(err);
      res.status(mapped.status).json({ error: mapped.message, dailyQuota: Boolean(mapped.dailyQuota) });
    }
  });

  if (isProduction) {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const indexHtml = path.join(distDir, 'index.html');
      if (fs.existsSync(indexHtml)) {
        res.sendFile(indexHtml);
      } else {
        res.status(404).send('Build output not found.');
      }
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`ChấmBài server listening on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
