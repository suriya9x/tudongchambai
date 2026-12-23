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
        label: 'Tự động (khuyên dùng)',
        desc: 'Tự ưu tiên Gemini Helium, chuyển Flash Lite / DeepSeek / dự phòng khi chạm hạn mức',
        available: hasGemini || hasDeepSeek || hasGroq || hasOpenRouter,
      },
      {
        id: 'gemini-helium',
        label: 'Gemini Helium',
        desc: 'Đọc chữ viết tay & giấy thi thấm mực chính xác nhất',
        available: hasGemini,
      },
      {
        id: 'gemini-3.5-flash-lite',
        label: 'Gemini 3.5 Flash Lite',
        desc: 'Nhanh, có hạn mức miễn phí riêng với Helium',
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
