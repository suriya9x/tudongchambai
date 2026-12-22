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
}

const ALLOWED_MIME = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp']);
const MAX_PAGES = 8;

async function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function buildCompactPrompt(body: GradeSheetBody, pageCount: number): { prompt: string; hasEssay: boolean } {
  const mcqCount = Math.min(Math.max(Number(body.mcqCount) || 0, 0), 100);
  const tfCount = Math.min(Math.max(Number(body.tfCount) || 0, 0), 40);
  const saCount = Math.min(Math.max(Number(body.saCount) || 0, 0), 40);
  const codes = Array.isArray(body.examCodes) ? body.examCodes.slice(0, 12).map(String) : [];
  const essays = Array.isArray(body.essayRubric) ? body.essayRubric.slice(0, 20) : [];
  const hasEssay = essays.length > 0;

  const lines: string[] = [
    pageCount > 1
      ? `Các ${pageCount} ảnh sau là các trang liên tiếp bài làm của CÙNG 1 HỌC SINH. Hãy đọc gộp toàn bộ các trang (không bỏ sót câu làm tiếp ở trang sau) và trả về JSON ngắn gọn đúng schema.`
      : 'Đọc ảnh bài làm học sinh và trả về JSON ngắn gọn đúng schema.',
    '1. Đọc họ tên (studentName), SBD/mã HS (studentCode), mã đề (examCode). Nếu mờ hoặc không thấy để "".',
  ];

  if (codes.length > 0) {
    lines.push(`Mã đề hợp lệ tham khảo: ${codes.join(', ')}.`);
  }
  if (mcqCount > 0) {
    lines.push(
      `2. Trắc nghiệm nhiều lựa chọn (1..${mcqCount}): chỉ ghi đáp án HS tô/khoanh (A/B/C/D). Trống="" ; tô >=2 ô="?"; mờ ghi kèm vào uncertain.`
    );
  }
  if (tfCount > 0) {
    lines.push(
      `3. Đúng/Sai 4 ý (1..${tfCount}): mỗi câu trả 4 ký tự liền (VD "DSDS", dùng D=Đúng, S=Sai, -=trống, ?=tô trùng).`
    );
  }
  if (saCount > 0) {
    lines.push(
      `4. Trả lời ngắn (1..${saCount}): ghi ngắn gọn giá trị số/chuỗi HS viết hoặc tô (dùng dấu chấm "." cho số thập phân).`
    );
  }

  if (hasEssay) {
    lines.push('5. Phần tự luận: tổng hợp lời giải qua tất cả các trang, đối chiếu với thang điểm sau, chấm công tâm, ghi chú ngắn <= 20 từ tiếng Việt:');
    for (const item of essays) {
      const rubricTxt = item.rubric ? ` | Thang: ${item.rubric}` : '';
      lines.push(
        `- ${item.q} (tối đa ${item.maxPoints}đ): YC="${String(item.prompt || '').slice(0, 180)}" | Đáp án mẫu="${String(item.modelAnswer || '').slice(0, 260)}"${rubricTxt}`
      );
    }
  } else {
    lines.push('Không có phần tự luận: trả mảng essay rỗng [].');
  }

  lines.push('Không giải thích dài dòng. Ghi mã câu bị mờ/khó đọc vào mảng uncertain (VD ["M4","TL1"]).');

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
    required: ['studentName', 'studentCode', 'examCode', 'mcq', 'tf', 'sa', 'essay', 'uncertain', 'confidenceNote'],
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

function mapGeminiError(error: unknown): { status: number; message: string } {
  const raw = error instanceof Error ? error.message : String(error);
  const statusMatch = (error as { status?: number })?.status;
  if (raw.includes('API_KEY_INVALID') || raw.includes('PERMISSION_DENIED') || statusMatch === 403) {
    return {
      status: 403,
      message: 'Khóa Gemini API không hợp lệ hoặc thiếu quyền. Vui lòng kiểm tra trong mục Settings > Secrets.',
    };
  }
  if (raw.includes('RESOURCE_EXHAUSTED') || statusMatch === 429) {
    return {
      status: 429,
      message: 'Hệ thống đang đạt giới hạn tốc độ tạm thời. Vui lòng giảm số ảnh chạy song song hoặc thử lại sau ít giây.',
    };
  }
  return {
    status: 500,
    message: 'Không thể đọc ảnh bài làm lúc này. Vui lòng thử lại với ảnh rõ nét hơn.',
  };
}

function normalizeImages(body: GradeSheetBody | undefined): Array<{ data: string; mimeType: string }> {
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

    const { prompt, hasEssay } = buildCompactPrompt(body!, normalizedImages.length);

    const inputBlocks: Array<
      | { type: 'image'; mime_type: string; data: string }
      | { type: 'text'; text: string }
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

    let lastError: unknown;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const interaction = await ai.interactions.create({
          model: 'gemini-helium',
          system_instruction:
            'Bạn là bộ đọc OMR/OCR phiếu trả lời thi học sinh Việt Nam. Chỉ xuất JSON chuẩn theo schema, ngắn gọn tối đa để tiết kiệm token.',
          input: inputBlocks,
          generation_config: {
            thinking_level: hasEssay ? 'low' : 'minimal',
          },
          response_format: {
            type: 'text',
            mime_type: 'application/json',
            schema: getResponseSchema(),
          },
          store: false,
        });

        const rawText = interaction.output_text?.trim();
        if (!rawText) {
          throw new Error('EMPTY_MODEL_OUTPUT');
        }
        const cleaned = rawText
          .replace(/^```(?:json)?\s*/i, '')
          .replace(/\s*```$/, '')
          .trim();
        const parsed = JSON.parse(cleaned);
        const usage = extractUsage(interaction);

        res.json({
          ...parsed,
          usage,
        });
        return;
      } catch (err) {
        lastError = err;
        const msg = err instanceof Error ? err.message : String(err);
        const status = (err as { status?: number })?.status;
        if (attempt === 0 && (status === 429 || status === 503 || msg.includes('503') || msg.includes('RESOURCE_EXHAUSTED'))) {
          await sleep(1200);
          continue;
        }
        break;
      }
    }

    console.error('[grade-sheet] Error:', lastError);
    const mapped = mapGeminiError(lastError);
    res.status(mapped.status).json({ error: mapped.message });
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
