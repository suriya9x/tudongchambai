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

interface EssayRubricInput {
  q: string;
  prompt: string;
  modelAnswer: string;
  maxPoints: number;
  rubric?: string;
}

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
  essayRubric?: EssayRubricInput[];
  pageIndex?: number;
  pageTotal?: number;
  stream?: boolean;
}

const ALLOWED_MIME = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp']);
const MAX_PAGES = 8;

function buildCompactPrompt(
  body: GradeSheetBody,
  pageCount: number
): { prompt: string; hasEssay: boolean } {
  const mcqCount = Math.min(Math.max(Number(body.mcqCount) || 0, 0), 100);
  const tfCount = Math.min(Math.max(Number(body.tfCount) || 0, 0), 40);
  const saCount = Math.min(Math.max(Number(body.saCount) || 0, 0), 40);
  const codes = Array.isArray(body.examCodes) ? body.examCodes.slice(0, 12).map(String) : [];
  const essays = Array.isArray(body.essayRubric) ? body.essayRubric.slice(0, 20) : [];
  const hasEssay = essays.length > 0;
  const isSingleOfMany =
    pageCount === 1 &&
    typeof body.pageIndex === 'number' &&
    typeof body.pageTotal === 'number' &&
    body.pageTotal > 1;

  const lines: string[] = [
    pageCount > 1
      ? `${pageCount} ảnh sau là các trang của CÙNG 1 HỌC SINH. Đọc gộp toàn bộ, trả JSON ngắn gọn đúng schema.`
      : isSingleOfMany
        ? `Đây là TRANG ${(body.pageIndex ?? 0) + 1}/${body.pageTotal} của 1 học sinh. Chỉ ghi những câu/phần CÓ XUẤT HIỆN trên trang này (phần không có trên trang để rỗng/bỏ qua).`
        : 'Đọc ảnh bài làm học sinh, trả JSON ngắn gọn đúng schema.',
    '1. Họ tên (studentName), SBD (studentCode), mã đề (examCode). Không thấy để "".',
  ];

  if (codes.length > 0) {
    lines.push(`Mã đề hợp lệ: ${codes.join(', ')}.`);
  }
  if (mcqCount > 0) {
    lines.push(
      `2. TN (1..${mcqCount}): chỉ ghi A/B/C/D. Trống=""; tô>=2="?"; mờ thêm vào uncertain.`
    );
  }
  if (tfCount > 0) {
    lines.push(`3. Đúng/Sai (1..${tfCount}): 4 ký tự liền (VD "DSDS", D/S/-/ ?).`);
  }
  if (saCount > 0) {
    lines.push(`4. Trả lời ngắn (1..${saCount}): số/chuỗi ngắn gọn (dùng dấu chấm ".").`);
  }

  if (hasEssay) {
    lines.push('5. Tự luận: đối chiếu thang điểm, chấm công tâm, ghi chú <= 15 từ:');
    for (const item of essays) {
      const rubricTxt = item.rubric ? ` | Thang:${item.rubric.slice(0, 120)}` : '';
      lines.push(
        `- ${item.q} (${item.maxPoints}đ): YC="${String(item.prompt || '').slice(0, 120)}" | ĐA="${String(item.modelAnswer || '').slice(0, 180)}"${rubricTxt}`
      );
    }
    if (isSingleOfMany) {
      lines.push('Nếu trang này không có lời giải câu tự luận nào thì bỏ qua câu đó.');
    }
  } else {
    lines.push('Không có tự luận: essay=[].');
  }

  lines.push('Ghi mã câu mờ vào uncertain (VD ["M4","TL1"]). Ngắn gọn tối đa.');

  return { prompt: lines.join('\n'), hasEssay };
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
          properties: {
            q: { type: 'integer' },
            a: { type: 'string' },
          },
          required: ['q', 'a'],
        },
      },
      tf: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            q: { type: 'integer' },
            a: { type: 'string' },
          },
          required: ['q', 'a'],
        },
      },
      sa: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            q: { type: 'integer' },
            a: { type: 'string' },
          },
          required: ['q', 'a'],
        },
      },
      essay: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            q: { type: 'string' },
            score: { type: 'number' },
            maxPoints: { type: 'number' },
            studentSummary: { type: 'string' },
            note: { type: 'string' },
          },
          required: ['q', 'score', 'maxPoints', 'studentSummary', 'note'],
        },
      },
      uncertain: {
        type: 'array',
        items: { type: 'string' },
      },
      confidenceNote: { type: 'string' },
    },
    required: [
      'studentName',
      'studentCode',
      'examCode',
      'mcq',
      'tf',
      'sa',
      'essay',
      'uncertain',
      'confidenceNote',
    ],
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
      message: 'Thời gian đọc ảnh quá lâu. Hệ thống sẽ tự thử tách từng trang hoặc bạn hãy giảm kích thước ảnh.',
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

    const { prompt } = buildCompactPrompt(body!, normalizedImages.length);
    const wantsStream = Boolean(body?.stream);

    const inputBlocks: Array<
      { type: 'image'; mime_type: string; data: string } | { type: 'text'; text: string }
    > = [];
    normalizedImages.forEach((img, idx) => {
      if (normalizedImages.length > 1) {
        inputBlocks.push({ type: 'text', text: `[Trang ${idx + 1}/${normalizedImages.length}]` });
      }
      inputBlocks.push({
        type: 'image',
        mime_type: img.mimeType,
        data: img.data,
      });
    });
    inputBlocks.push({ type: 'text', text: prompt });

    const commonConfig = {
      model: 'gemini-helium' as const,
      system_instruction:
        'Bộ đọc OMR/OCR phiếu thi học sinh Việt Nam. Chỉ xuất JSON chuẩn theo schema, cực kỳ ngắn gọn.',
      input: inputBlocks,
      generation_config: {
        // Minimal thinking minimizes latency & prevents gateway 504 timeouts on multi-page scans
        thinking_level: 'minimal' as const,
      },
      response_format: {
        type: 'text' as const,
        mime_type: 'application/json' as const,
        schema: getResponseSchema(),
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
            if (now - lastTick > 700) {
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
        const parsed = JSON.parse(cleaned);
        sendLine({ type: 'result', data: { ...parsed, usage } });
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
      const parsed = JSON.parse(cleanJsonText(rawText));
      const usage = extractUsage(interaction);

      res.json({
        ...parsed,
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
