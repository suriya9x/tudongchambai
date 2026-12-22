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
      ? `Các ${pageCount} ảnh sau là các trang của CÙNG 1 HỌC SINH. Hãy đọc cẩn thận và chính xác thông tin & TẤT CẢ đáp án trắc nghiệm (bỏ qua phần tự luận).`
      : isSingleOfMany
        ? `Đây là TRANG ${(body.pageIndex ?? 0) + 1}/${body.pageTotal} của 1 học sinh. CHỈ trả về các câu trắc nghiệm CÓ XUẤT HIỆN trên trang này (không liệt kê câu của trang khác). Bỏ qua phần tự luận.`
        : 'Hãy đọc thật cẩn thận và chính xác thông tin học sinh & TẤT CẢ đáp án trắc nghiệm trên ảnh (bỏ qua phần tự luận).',
    '',
    'QUY TẮC ĐỌC CHÍNH XÁC (RẤT QUAN TRỌNG):',
    '- Hỗ trợ cả phiếu tô bong bóng (OMR) LẪN đề thi in sẵn học sinh khoanh tròn, gạch chân, đánh dấu X/✓ hoặc viết chữ A/B/C/D bên cạnh.',
    '- Nếu phiếu chia nhiều cột (VD: 1-10, 11-20, 21-30...), bám đúng SỐ CÂU in sẵn trên từng dòng. TUYỆT ĐỐI không lệch dòng khi có câu bỏ trống.',
    '- Nếu học sinh gạch bỏ đáp án cũ rồi khoanh/tô rõ đáp án mới, chỉ lấy ĐÁP ÁN MỚI. Chỉ ghi "?" khi 2 đáp án cùng được chọn rõ ràng ngang nhau.',
    '- Kiểm tra lại từng số câu "q" trước khi xuất JSON.',
    '',
    '1. Thông tin học sinh:',
    '- studentName: họ tên học sinh (không thấy/mờ để "").',
    '- studentCode: SBD/mã học sinh (không thấy/mờ để "").',
    '- examCode: mã đề in/tô trên bài (chỉ ghi nếu nhìn rõ; không chắc để "", KHÔNG đoán mò).',
  ];

  if (codes.length > 0) {
    lines.push(`  (Mã đề hợp lệ của bộ đề: ${codes.join(', ')})`);
  }

  if (mcqCount > 0) {
    lines.push(
      `2. mcq — Trắc nghiệm nhiều lựa chọn (tối đa câu 1..${mcqCount}):`,
      '   Mỗi phần tử { "q": <số câu in trên giấy>, "a": <"A"|"B"|"C"|"D"|""|"?"> }.',
      '   Không làm/bỏ trống thì "a": "". Nếu nhìn không chắc chắn giữa 2 ô, vẫn ghi đáp án khả năng cao nhất và thêm "M<số câu>" vào mảng uncertain.'
    );
  } else {
    lines.push('2. mcq: trả [].');
  }

  if (tfCount > 0) {
    lines.push(
      `3. tf — Đúng/Sai 4 ý a,b,c,d (tối đa câu 1..${tfCount}):`,
      '   Mỗi phần tử { "q": <số câu>, "a": "<4 ký tự theo thứ tự a,b,c,d>" }.',
      '   Dùng D=Đúng (Đ/✓ cột Đúng), S=Sai (✗/✓ cột Sai), -=bỏ trống, ?=tô cả 2. VD: "DSDS", "DD-S".'
    );
  } else {
    lines.push('3. tf: trả [].');
  }

  if (saCount > 0) {
    lines.push(
      `4. sa — Trả lời ngắn (tối đa câu 1..${saCount}):`,
      '   Mỗi phần tử { "q": <số câu>, "a": "<số/giá trị học sinh viết hoặc tô>" }. Dùng dấu chấm "." cho số thập phân. Không làm để "".'
    );
  } else {
    lines.push('4. sa: trả [].');
  }

  lines.push(
    '5. uncertain: danh sách mã câu bị mờ, tẩy xóa hoặc khó đọc (VD ["M4","ĐS2","TLN1"]). Nếu rõ hết để [].',
    '6. confidenceNote: để "" hoặc ghi chú ngắn <= 12 từ nếu ảnh mờ/nghiêng/khó đọc.'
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
      uncertain: {
        type: 'array',
        items: { type: 'string' },
      },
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
  return rawText
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '')
    .trim();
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
        ? 'Khóa Gemini API đã chạm hạn mức lượt gọi trong ngày. Vui lòng thử lại vào ngày mai hoặc bật gói trả phí (billing) cho khóa API.'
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

    const prompt = buildAccurateMcqPrompt(body!, normalizedImages.length);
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
      // gemini-helium + low thinking delivers far higher OMR/circle/row-alignment accuracy than flash-lite minimal
      model: 'gemini-helium' as const,
      system_instruction:
        'Bạn là chuyên gia OMR/OCR phiếu thi và đề thi học sinh Việt Nam. Ưu tiên đọc ĐÚNG SỐ CÂU và ĐÁP ÁN tuyệt đối, không lệch dòng, bỏ qua phần tự luận. Chỉ xuất JSON chuẩn theo schema.',
      input: inputBlocks,
      generation_config: {
        thinking_level: 'low' as const,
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
            if (now - lastTick > 600) {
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
        const parsed = sanitizeParsedResult(JSON.parse(cleaned) as Record<string, unknown>);
        sendLine({ type: 'result', data: { ...parsed, usage } });
        res.end();
        return;
      } catch (err) {
        clearInterval(heartbeat);
        console.error('[grade-sheet stream] Error:', err);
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
      const interaction = await ai.interactions.create(commonConfig);
      const rawText = interaction.output_text?.trim();
      if (!rawText) {
        throw new Error('EMPTY_MODEL_OUTPUT');
      }
      const parsed = sanitizeParsedResult(JSON.parse(cleanJsonText(rawText)) as Record<string, unknown>);
      const usage = extractUsage(interaction);

      res.json({
        ...parsed,
        usage,
      });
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
