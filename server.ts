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
}

interface CompactAiPayload {
  n?: string;
  id?: string;
  c?: string;
  m?: string;
  t?: string[];
  s?: string[];
  u?: string[];
}

const ALLOWED_MIME = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp']);
const MAX_PAGES = 8;

function buildMcqOnlyPrompt(body: GradeSheetBody, pageCount: number): string {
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
      ? `${pageCount} ảnh là các trang của 1 HS. CHỈ đọc thông tin & TRẮC NGHIỆM (bỏ qua tự luận).`
      : isSingleOfMany
        ? `Trang ${(body.pageIndex ?? 0) + 1}/${body.pageTotal} của 1 HS. CHỈ đọc thông tin & câu TRẮC NGHIỆM có trên trang này (bỏ qua tự luận).`
        : 'CHỈ đọc thông tin HS & TRẮC NGHIỆM trên ảnh (bỏ qua phần tự luận).',
    'n=họ tên, id=SBD, c=mã đề (không thấy để "").',
  ];

  if (codes.length > 0) {
    lines.push(`Mã đề hợp lệ: ${codes.join(',')}.`);
  }
  if (mcqCount > 0) {
    lines.push(
      `m=chuỗi đúng ${mcqCount} ký tự liền cho câu 1..${mcqCount} (A/B/C/D; "-"=trống/không có trên trang; "?"=tô>=2 ô).`
    );
  } else {
    lines.push('m=""');
  }
  if (tfCount > 0) {
    lines.push(
      `t=mảng ${tfCount} phần tử cho Đúng/Sai 1..${tfCount}, mỗi phần tử 4 ký tự liền (D/S/-/ ?, VD "DSDS").`
    );
  } else {
    lines.push('t=[]');
  }
  if (saCount > 0) {
    lines.push(
      `s=mảng ${saCount} chuỗi ngắn cho Trả lời ngắn 1..${saCount} (dùng "." cho thập phân; trống="").`
    );
  } else {
    lines.push('s=[]');
  }
  lines.push('u=mã câu mờ/nghi ngờ (VD ["M4","T2"], rõ hết=[]).');

  return lines.join('\n');
}

function getCompactSchema() {
  return {
    type: 'object',
    properties: {
      n: { type: 'string' },
      id: { type: 'string' },
      c: { type: 'string' },
      m: { type: 'string' },
      t: { type: 'array', items: { type: 'string' } },
      s: { type: 'array', items: { type: 'string' } },
      u: { type: 'array', items: { type: 'string' } },
    },
    required: ['n', 'id', 'c', 'm', 't', 's', 'u'],
  };
}

function expandCompactPayload(
  compact: CompactAiPayload,
  body: GradeSheetBody
): Record<string, unknown> {
  const mcqCount = Math.min(Math.max(Number(body.mcqCount) || 0, 0), 100);
  const tfCount = Math.min(Math.max(Number(body.tfCount) || 0, 0), 40);
  const saCount = Math.min(Math.max(Number(body.saCount) || 0, 0), 40);

  const rawMcq = String(compact.m || '')
    .toUpperCase()
    .replace(/\s+/g, '');
  const mcq: Array<{ q: number; a: string }> = [];
  for (let i = 0; i < Math.max(mcqCount, rawMcq.length) && i < 100; i++) {
    const ch = rawMcq[i] || '';
    if (!ch || ch === '-') {
      mcq.push({ q: i + 1, a: '' });
    } else if (/[ABCD?]/.test(ch)) {
      mcq.push({ q: i + 1, a: ch });
    } else {
      mcq.push({ q: i + 1, a: '' });
    }
  }

  const tfArr = Array.isArray(compact.t) ? compact.t : [];
  const tf: Array<{ q: number; a: string }> = [];
  for (let i = 0; i < Math.max(tfCount, tfArr.length) && i < 40; i++) {
    const raw = String(tfArr[i] || '').trim().toUpperCase();
    tf.push({ q: i + 1, a: raw || '----' });
  }

  const saArr = Array.isArray(compact.s) ? compact.s : [];
  const sa: Array<{ q: number; a: string }> = [];
  for (let i = 0; i < Math.max(saCount, saArr.length) && i < 40; i++) {
    sa.push({ q: i + 1, a: String(saArr[i] || '').trim() });
  }

  return {
    studentName: String(compact.n || '').trim(),
    studentCode: String(compact.id || '').trim(),
    examCode: String(compact.c || '').trim(),
    mcq,
    tf,
    sa,
    essay: [],
    uncertain: Array.isArray(compact.u)
      ? compact.u.map((x) => String(x || '').trim()).filter(Boolean)
      : [],
    confidenceNote: '',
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
  return rawText
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '')
    .trim();
}

function mapGeminiError(error: unknown): { status: number; message: string } {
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
    return {
      status: 429,
      message:
        'Hệ thống đang đạt giới hạn tốc độ tạm thời. Vui lòng giảm số ảnh chạy song song hoặc thử lại sau ít giây.',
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

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '16mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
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

    if (!process.env.GEMINI_API_KEY) {
      res.status(500).json({
        error: 'Chưa cấu hình GEMINI_API_KEY trên máy chủ. Vui lòng kiểm tra Settings > Secrets.',
      });
      return;
    }

    const prompt = buildMcqOnlyPrompt(body!, normalizedImages.length);
    const wantsStream = Boolean(body?.stream);

    const inputBlocks: Array<
      { type: 'image'; mime_type: string; data: string } | { type: 'text'; text: string }
    > = [];
    normalizedImages.forEach((img, idx) => {
      if (normalizedImages.length > 1) {
        inputBlocks.push({ type: 'text', text: `[T${idx + 1}]` });
      }
      inputBlocks.push({
        type: 'image',
        mime_type: img.mimeType,
        data: img.data,
      });
    });
    inputBlocks.push({ type: 'text', text: prompt });

    const commonConfig = {
      // Flash Lite + minimal thinking = zero thinking tokens, fastest latency & lowest token cost
      model: 'gemini-3.5-flash-lite' as const,
      system_instruction:
        'OMR phiếu thi Việt Nam. Bỏ qua tự luận. Chỉ xuất JSON cực ngắn theo schema.',
      input: inputBlocks,
      generation_config: {
        thinking_level: 'minimal' as const,
      },
      response_format: {
        type: 'text' as const,
        mime_type: 'application/json' as const,
        schema: getCompactSchema(),
      },
      store: false,
    };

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
      const heartbeat = setInterval(() => {
        sendLine({ type: 'ping' });
      }, 2000);

      try {
        const stream = await ai.interactions.create({
          ...commonConfig,
          stream: true,
        });

        let accumulated = '';
        let usage: { inputTokens?: number; outputTokens?: number } = {};
        let lastTick = 0;

        for await (const event of stream) {
          if (event.event_type === 'step.delta' && event.delta.type === 'text' && event.delta.text) {
            accumulated += event.delta.text;
            const now = Date.now();
            if (now - lastTick > 500) {
              lastTick = now;
              sendLine({ type: 'progress', chars: accumulated.length });
            }
          } else if (event.event_type === 'interaction.completed') {
            usage = extractUsage(event.interaction);
          }
        }

        clearInterval(heartbeat);
        const cleaned = cleanJsonText(accumulated);
        if (!cleaned) {
          throw new Error('EMPTY_MODEL_OUTPUT');
        }
        const compact = JSON.parse(cleaned) as CompactAiPayload;
        const expanded = expandCompactPayload(compact, body!);
        sendLine({ type: 'result', data: { ...expanded, usage } });
        res.end();
        return;
      } catch (err) {
        clearInterval(heartbeat);
        console.error('[grade-sheet stream] Error:', err);
        const mapped = mapGeminiError(err);
        sendLine({ type: 'error', status: mapped.status, error: mapped.message });
        res.end();
        return;
      }
    }

    try {
      const interaction = await ai.interactions.create(commonConfig);
      const rawText = interaction.output_text?.trim();
      if (!rawText) {
        throw new Error('EMPTY_MODEL_OUTPUT');
      }
      const compact = JSON.parse(cleanJsonText(rawText)) as CompactAiPayload;
      const expanded = expandCompactPayload(compact, body!);
      const usage = extractUsage(interaction);

      res.json({
        ...expanded,
        usage,
      });
    } catch (err) {
      console.error('[grade-sheet] Error:', err);
      const mapped = mapGeminiError(err);
      res.status(mapped.status).json({ error: mapped.message });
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
