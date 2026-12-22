import { createWorker, Worker } from 'tesseract.js';
import { ParsedAiSheet } from '../types';

export type OcrFilterMode = 'blue_ink' | 'adaptive_dark' | 'enhanced';

export interface LocalOcrResult {
  parsed: ParsedAiSheet;
  rawText: string;
  filteredDataUrl: string;
  detectedCount: number;
  durationMs: number;
}

let cachedWorkerPromise: Promise<Worker> | null = null;
let lastProgressCb: ((pct: number, status: string) => void) | null = null;

function mapStatusText(status: string): string {
  if (status.includes('loading tesseract')) return 'Đang tải bộ đọc OCR...';
  if (status.includes('initializing tesseract')) return 'Đang khởi tạo bộ đọc...';
  if (status.includes('loading language')) return 'Đang tải gói nhận diện chữ số...';
  if (status.includes('initializing api')) return 'Sẵn sàng quét ảnh...';
  if (status.includes('recognizing text')) return 'Đang đọc từng dòng bài làm...';
  return 'Đang xử lý ảnh...';
}

async function getOcrWorker(onProgress?: (pct: number, status: string) => void): Promise<Worker> {
  lastProgressCb = onProgress || null;
  if (!cachedWorkerPromise) {
    cachedWorkerPromise = createWorker('eng', 1, {
      logger: (m) => {
        if (lastProgressCb && typeof m.progress === 'number') {
          lastProgressCb(Math.round(m.progress * 100), mapStatusText(m.status || ''));
        }
      },
    });
  }
  const worker = await cachedWorkerPromise;
  await worker.setParameters({
    tessedit_pageseg_mode: '6' as never, // Assume a single uniform block / vertical list of lines
  });
  return worker;
}

function loadImgFromSrc(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Không thể tải ảnh để lọc OCR.'));
    img.src = src;
  });
}

/**
 * Isolates blue/indigo ballpoint ink or dark pen strokes on lined Vietnamese exam paper,
 * stripping out gray mirrored back-page bleed-through and faint ruled lines.
 */
export async function preprocessForLocalOcr(
  srcDataUrl: string,
  filterMode: OcrFilterMode = 'blue_ink',
  blueSensitivity = 18
): Promise<string> {
  const img = await loadImgFromSrc(srcDataUrl);
  const srcW = img.naturalWidth || img.width;
  const srcH = img.naturalHeight || img.height;

  // Upscale small photos or cap very large ones around 1800px for crisp OCR glyph edges
  const maxDim = Math.max(srcW, srcH);
  const targetMax = Math.min(2000, Math.max(1200, maxDim));
  const scale = targetMax / maxDim;
  const width = Math.max(1, Math.round(srcW * scale));
  const height = Math.max(1, Math.round(srcH * scale));

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Trình duyệt không hỗ trợ xử lý ảnh.');

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(img, 0, 0, width, height);

  const imageData = ctx.getImageData(0, 0, width, height);
  const d = imageData.data;
  const totalPixels = width * height;

  if (filterMode === 'blue_ink') {
    const mask = new Uint8Array(totalPixels);
    for (let i = 0; i < totalPixels; i++) {
      const p = i * 4;
      const r = d[p];
      const g = d[p + 1];
      const b = d[p + 2];
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      // Ballpoint blue/indigo ink has clearly elevated blue over red/green vs neutral gray bleed-through
      const blueVsRed = b - r;
      const blueVsGreen = b - g;
      const chroma = b - (0.65 * r + 0.35 * g);
      const isBlueInk =
        (blueVsRed >= blueSensitivity && blueVsGreen >= Math.max(4, blueSensitivity * 0.3) && lum < 215) ||
        (chroma >= blueSensitivity * 0.85 && lum < 175) ||
        (b > r + 10 && lum < 120);
      mask[i] = isBlueInk ? 1 : 0;
    }

    // Light 1-pass despeckle to drop isolated paper grain pixels while preserving pen strokes
    for (let y = 1; y < height - 1; y++) {
      for (let x = 1; x < width - 1; x++) {
        const idx = y * width + x;
        const p = idx * 4;
        let isInk = mask[idx] === 1;
        if (isInk) {
          const neighbors =
            mask[idx - 1] +
            mask[idx + 1] +
            mask[idx - width] +
            mask[idx + width] +
            mask[idx - width - 1] +
            mask[idx - width + 1] +
            mask[idx + width - 1] +
            mask[idx + width + 1];
          if (neighbors <= 1) isInk = false;
        }
        const v = isInk ? 0 : 255;
        d[p] = v;
        d[p + 1] = v;
        d[p + 2] = v;
      }
    }
    ctx.putImageData(imageData, 0, 0);
  } else if (filterMode === 'adaptive_dark') {
    // Fast integral-image adaptive thresholding for black ink / pencil under uneven lighting
    const gray = new Uint8Array(totalPixels);
    for (let i = 0; i < totalPixels; i++) {
      const p = i * 4;
      gray[i] = Math.round(0.299 * d[p] + 0.587 * d[p + 1] + 0.114 * d[p + 2]);
    }
    const stride = width + 1;
    const integral = new Uint32Array(stride * (height + 1));
    for (let y = 1; y <= height; y++) {
      let rowSum = 0;
      const gOff = (y - 1) * width;
      const iOff = y * stride;
      const pOff = (y - 1) * stride;
      for (let x = 1; x <= width; x++) {
        rowSum += gray[gOff + x - 1];
        integral[iOff + x] = integral[pOff + x] + rowSum;
      }
    }
    const radius = Math.max(12, Math.round(Math.min(width, height) / 48));
    for (let y = 0; y < height; y++) {
      const y1 = Math.max(0, y - radius);
      const y2 = Math.min(height - 1, y + radius);
      for (let x = 0; x < width; x++) {
        const x1 = Math.max(0, x - radius);
        const x2 = Math.min(width - 1, x + radius);
        const area = (x2 - x1 + 1) * (y2 - y1 + 1);
        const sum =
          integral[(y2 + 1) * stride + (x2 + 1)] -
          integral[y1 * stride + (x2 + 1)] -
          integral[(y2 + 1) * stride + x1] +
          integral[y1 * stride + x1];
        const mean = sum / area;
        const idx = y * width + x;
        const v = gray[idx] < mean - 22 ? 0 : 255;
        const p = idx * 4;
        d[p] = v;
        d[p + 1] = v;
        d[p + 2] = v;
      }
    }
    ctx.putImageData(imageData, 0, 0);
  } else {
    for (let i = 0; i < totalPixels; i++) {
      const p = i * 4;
      const lum = Math.round(0.299 * d[p] + 0.587 * d[p + 1] + 0.114 * d[p + 2]);
      const c = Math.max(0, Math.min(255, Math.round((lum - 128) * 1.25 + 128)));
      d[p] = c;
      d[p + 1] = c;
      d[p + 2] = c;
    }
    ctx.putImageData(imageData, 0, 0);
  }

  return canvas.toDataURL('image/png');
}

function normalizeQuestionDigits(raw: string): number {
  const fixed = raw
    .replace(/[lI|!]/g, '1')
    .replace(/[Oo]/g, '0')
    .replace(/[Ss]/g, '5')
    .replace(/[^0-9]/g, '');
  const n = parseInt(fixed, 10);
  return Number.isFinite(n) ? n : 0;
}

function normalizeOptionChar(raw: string): string {
  const s = raw.trim().toUpperCase().replace(/[^A-Z0-9()<>@]/g, '');
  if (!s) return '';
  const ch = s[0];
  if (ch === 'A' || ch === 'B' || ch === 'C' || ch === 'D') return ch;
  if (ch === '4' || ch === '@') return 'A';
  if (ch === '8') return 'B';
  if (ch === '(' || ch === '<' || ch === 'G') return 'C';
  return '';
}

/**
 * Extracts Vietnamese handwritten/printed MCQ answers like "Câu 1: A", "1. B", "1) C", "Eâu 12: B"
 * plus optional student header name from raw Tesseract OCR text.
 */
export function parseOcrAnswersFromText(
  rawText: string,
  mcqCount: number,
  validExamCodes: string[] = []
): { parsed: ParsedAiSheet; detectedCount: number } {
  const maxQ = Math.max(1, mcqCount || 40);
  const mcqMap = new Map<number, string>();
  let studentName = '';
  let studentCode = '';
  let examCode = '';

  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  // Header metadata scan
  for (const line of lines.slice(0, 12)) {
    const nameMatch = line.match(/(?:H[O0]\s*T[EÊ]N(?:\s*TH[I1]\s*SINH)?|TEN)\s*[:.]\s*(.+)/i);
    if (nameMatch && !studentName) {
      studentName = nameMatch[1].replace(/[|_]{2,}/g, ' ').trim().slice(0, 60);
    }
    const sbdMatch = line.match(/\bSBD\s*[:.]?\s*([0-9A-Z]{2,12})/i);
    if (sbdMatch && !studentCode) {
      studentCode = sbdMatch[1].trim();
    }
    if (!examCode && validExamCodes.length > 0) {
      for (const code of validExamCodes) {
        const re = new RegExp(`\\b${code.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`);
        if (re.test(line) && /ma\s*de|de\b|code/i.test(line)) {
          examCode = code;
          break;
        }
      }
    }
  }

  // Primary pattern: handwritten/printed "Câu 1: A", "Cau 1. B", "Eâu 1 : A", "C1: D"
  const cauRegex =
    /(?:[CEGL][aâăàuư]{1,3}|c[au]{1,2}|c)\s*([0-9lI|OoS]{1,3})\s*[:.;=\-)\]]*\s*([ABCD48@(<])\b/gi;

  // Secondary pattern: compact list lines "1. A", "12: B", "15) C", "18 - D"
  const numOptRegex = /(?:^|\s)([0-9lI|]{1,2})\s*[:.;=\-)\]]+\s*([ABCD48@(<])(?=\s|$|[.,;])/gi;

  for (const line of lines) {
    let matchedAny = false;
    cauRegex.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = cauRegex.exec(line)) !== null) {
      const q = normalizeQuestionDigits(m[1]);
      const opt = normalizeOptionChar(m[2]);
      if (q >= 1 && q <= maxQ && opt) {
        mcqMap.set(q, opt);
        matchedAny = true;
      }
    }

    if (!matchedAny) {
      numOptRegex.lastIndex = 0;
      while ((m = numOptRegex.exec(line)) !== null) {
        const q = normalizeQuestionDigits(m[1]);
        const opt = normalizeOptionChar(m[2]);
        if (q >= 1 && q <= maxQ && opt && !mcqMap.has(q)) {
          mcqMap.set(q, opt);
        }
      }
    }
  }

  const mcq: Array<{ q: number; a: string }> = [];
  const uncertain: string[] = [];
  for (let q = 1; q <= maxQ; q++) {
    const a = mcqMap.get(q) || '';
    mcq.push({ q, a });
    if (!a) uncertain.push(`M${q}`);
  }

  return {
    parsed: {
      studentName,
      studentCode,
      examCode,
      mcq,
      tf: [],
      sa: [],
      essay: [],
      uncertain,
      confidenceNote:
        uncertain.length > 0
          ? `OCR cục bộ đọc được ${mcqMap.size}/${maxQ} câu — vui lòng rà soát câu thiếu`
          : `OCR cục bộ (0 token) đọc đủ ${mcqMap.size}/${maxQ} câu`,
    },
    detectedCount: mcqMap.size,
  };
}

export async function runLocalOcrOnImages(params: {
  images: Array<{ base64: string; mimeType: string }>;
  mcqCount: number;
  examCodes: string[];
  filterMode?: OcrFilterMode;
  blueSensitivity?: number;
  onProgress?: (pct: number, status: string) => void;
}): Promise<LocalOcrResult> {
  const t0 = performance.now();
  const filterMode = params.filterMode ?? 'blue_ink';
  const blueSensitivity = params.blueSensitivity ?? 18;
  const worker = await getOcrWorker(params.onProgress);

  const textParts: string[] = [];
  let firstFilteredUrl = '';

  for (let i = 0; i < params.images.length; i++) {
    const img = params.images[i];
    params.onProgress?.(
      Math.round((i / params.images.length) * 100),
      `Đang lọc ảnh trang ${i + 1}/${params.images.length}...`
    );
    const srcUrl = `data:${img.mimeType || 'image/jpeg'};base64,${img.base64}`;
    const filteredUrl = await preprocessForLocalOcr(srcUrl, filterMode, blueSensitivity);
    if (i === 0) firstFilteredUrl = filteredUrl;

    const { data } = await worker.recognize(filteredUrl);
    if (data?.text) textParts.push(data.text);
  }

  const rawText = textParts.join('\n');
  const { parsed, detectedCount } = parseOcrAnswersFromText(
    rawText,
    params.mcqCount,
    params.examCodes
  );

  return {
    parsed,
    rawText,
    filteredDataUrl: firstFilteredUrl,
    detectedCount,
    durationMs: Math.round(performance.now() - t0),
  };
}
