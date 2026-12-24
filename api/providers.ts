interface VercelReq {
  method?: string;
}

interface VercelRes {
  status: (code: number) => VercelRes;
  json: (data: unknown) => void;
  setHeader: (name: string, value: string) => void;
}

export default function handler(req: VercelReq, res: VercelRes) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    res.status(405).json({ error: 'Method Not Allowed' });
    return;
  }

  const hasGemini = Boolean(process.env.GEMINI_API_KEY);
  const hasDeepSeek = Boolean(process.env.DEEPSEEK_API_KEY);
  const hasGroq = Boolean(process.env.GROQ_API_KEY);
  const hasOpenRouter = Boolean(process.env.OPENROUTER_API_KEY);

  res.status(200).json({
    providers: [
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
          : 'Chưa cấu hình DEEPSEEK_API_KEY trên Vercel',
        available: hasDeepSeek,
      },
      {
        id: 'groq',
        label: 'Groq Vision',
        desc: hasGroq
          ? `Model: ${process.env.GROQ_VISION_MODEL || 'qwen/qwen3.8-27b'}`
          : 'Chưa cấu hình GROQ_API_KEY trên Vercel',
        available: hasGroq,
      },
      {
        id: 'openrouter',
        label: 'OpenRouter Free Vision',
        desc: hasOpenRouter
          ? `Model: ${process.env.OPENROUTER_VISION_MODEL || 'openrouter/free'}`
          : 'Chưa cấu hình OPENROUTER_API_KEY trên Vercel',
        available: hasOpenRouter,
      },
    ],
  });
}
