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

interface BBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  w: number;
  h: number;
  mass?: number;
  text?: string;
}

interface GraySurface {
  width: number;
  height: number;
  gray: Uint8Array;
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
  return cachedWorkerPromise;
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
 * Smooth grayscale dilation (actually min-filter on white background = boldens dark ink strokes 1px)
 * so pen strokes broken by printed dotted lines reconnect cleanly without adding noise.
 */
function boldenInkSoft(src: Uint8Array, w: number, h: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(src.length);
  out.fill(255);
  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    for (let x = 1; x < w - 1; x++) {
      // Soft 4-neighbor + center minimum (slightly gentler than full 3x3 square)
      const c = src[row + x];
      const u = src[row - w + x];
      const d = src[row + w + x];
      const l = src[row + x - 1];
      const r = src[row + x + 1];
      const m = Math.min(c, u, d, l, r);
      out[row + x] = Math.round(c * 0.35 + m * 0.65);
    }
  }
  return out;
}

/**
 * Removes tiny 1-pixel isolated speckles from a grayscale ink map (white = 255).
 */
function despeckleGray(gray: Uint8Array, w: number, h: number, threshold = 215): void {
  const copy = new Uint8Array(gray);
  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    for (let x = 1; x < w - 1; x++) {
      const idx = row + x;
      if (copy[idx] >= threshold) continue;
      let inkNeighbors = 0;
      if (copy[idx - 1] < threshold) inkNeighbors++;
      if (copy[idx + 1] < threshold) inkNeighbors++;
      if (copy[idx - w] < threshold) inkNeighbors++;
      if (copy[idx + w] < threshold) inkNeighbors++;
      if (copy[idx - w - 1] < threshold) inkNeighbors++;
      if (copy[idx - w + 1] < threshold) inkNeighbors++;
      if (copy[idx + w - 1] < threshold) inkNeighbors++;
      if (copy[idx + w + 1] < threshold) inkNeighbors++;
      if (inkNeighbors <= 1) {
        gray[idx] = 255;
      }
    }
  }
}

/**
 * Smooth continuous blue-ink isolation or adaptive dark-ink thresholding.
 * Returns both a data URL for preview/Tesseract and the raw grayscale surface for crop-level PSM 10 OCR.
 */
async function preprocessSurface(
  srcDataUrl: string,
  filterMode: OcrFilterMode = 'blue_ink',
  blueSensitivity = 18
): Promise<{ dataUrl: string; surface: GraySurface }> {
  const img = await loadImgFromSrc(srcDataUrl);
  const srcW = img.naturalWidth || img.width;
  const srcH = img.naturalHeight || img.height;

  const maxDim = Math.max(srcW, srcH);
  const targetMax = Math.min(1500, Math.max(1200, maxDim));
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
  let gray = new Uint8Array(totalPixels);

  if (filterMode === 'blue_ink') {
    // Map slider (8..40, default 18) to normalized blue-excess floor (~0.02..0.09, default ~0.036)
    const floor = 0.012 + (blueSensitivity - 8) * 0.0024;
    for (let i = 0; i < totalPixels; i++) {
      const p = i * 4;
      const r = d[p] / 255;
      const g = d[p + 1] / 255;
      const b = d[p + 2] / 255;
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      // Continuous blue/indigo excess rejects neutral gray bleed-through & black printed rules completely
      const blueExcess = b - Math.max(r, g * 0.92);
      if (blueExcess > floor && lum < 0.89) {
        // Strong gamma boost keeps faint bottom-of-page pen strokes crisp and dark
        const strength = Math.min(1, Math.pow((blueExcess - floor) * 7.8, 0.82));
        gray[i] = Math.round(255 * (1 - strength));
      } else {
        gray[i] = 255;
      }
    }
    despeckleGray(gray, width, height, 215);
    gray = boldenInkSoft(gray, width, height);
    // Crisp contrast stretch while keeping smooth anti-aliased edges for LSTM OCR
    for (let i = 0; i < totalPixels; i++) {
      const norm = gray[i] / 255;
      if (norm >= 0.86) gray[i] = 255;
      else if (norm <= 0.18) gray[i] = 0;
      else gray[i] = Math.round(((norm - 0.18) / (0.86 - 0.18)) * 255);
    }
  } else if (filterMode === 'adaptive_dark') {
    const rawLum = new Uint8Array(totalPixels);
    for (let i = 0; i < totalPixels; i++) {
      const p = i * 4;
      rawLum[i] = Math.round(0.299 * d[p] + 0.587 * d[p + 1] + 0.114 * d[p + 2]);
    }
    const stride = width + 1;
    const integral = new Uint32Array(stride * (height + 1));
    for (let y = 1; y <= height; y++) {
      let rowSum = 0;
      const gOff = (y - 1) * width;
      const iOff = y * stride;
      const pOff = (y - 1) * stride;
      for (let x = 1; x <= width; x++) {
        rowSum += rawLum[gOff + x - 1];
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
        gray[idx] = rawLum[idx] < mean - 22 ? 0 : 255;
      }
    }
  } else {
    for (let i = 0; i < totalPixels; i++) {
      const p = i * 4;
      const lum = Math.round(0.299 * d[p] + 0.587 * d[p + 1] + 0.114 * d[p + 2]);
      gray[i] = Math.max(0, Math.min(255, Math.round((lum - 128) * 1.25 + 128)));
    }
  }

  for (let i = 0; i < totalPixels; i++) {
    const p = i * 4;
    const v = gray[i];
    d[p] = v;
    d[p + 1] = v;
    d[p + 2] = v;
    d[p + 3] = 255;
  }
  ctx.putImageData(imageData, 0, 0);

  return {
    dataUrl: canvas.toDataURL('image/png'),
    surface: { width, height, gray },
  };
}

export async function preprocessForLocalOcr(
  srcDataUrl: string,
  filterMode: OcrFilterMode = 'blue_ink',
  blueSensitivity = 18
): Promise<string> {
  const { dataUrl } = await preprocessSurface(srcDataUrl, filterMode, blueSensitivity);
  return dataUrl;
}

/**
 * Finds the dominant horizontal ink cluster inside [x0..x1, y0..y1], rejecting isolated
 * right-margin dust or bleed-through specks.
 */
function getCleanMainCluster(
  surface: GraySurface,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  maxGap: number
): BBox | null {
  const { width: W, height: H, gray } = surface;
  const rx0 = Math.max(0, Math.min(W - 1, Math.floor(x0)));
  const rx1 = Math.max(rx0, Math.min(W - 1, Math.ceil(x1)));
  const ry0 = Math.max(0, Math.min(H - 1, Math.floor(y0)));
  const ry1 = Math.max(ry0, Math.min(H - 1, Math.ceil(y1)));

  const col = new Int32Array(rx1 - rx0 + 1);
  for (let y = ry0; y <= ry1; y++) {
    const row = y * W;
    for (let x = rx0; x <= rx1; x++) {
      if (gray[row + x] < 220) col[x - rx0]++;
    }
  }

  const clusters: Array<{ x0: number; x1: number; mass: number }> = [];
  let inC = false;
  let cs = 0;
  let gap = 0;
  let mass = 0;
  for (let i = 0; i < col.length; i++) {
    if (col[i] > 0) {
      if (!inC) {
        inC = true;
        cs = i;
        mass = 0;
      }
      mass += col[i];
      gap = 0;
    } else if (inC) {
      gap++;
      if (gap > maxGap) {
        clusters.push({ x0: rx0 + cs, x1: rx0 + i - gap, mass });
        inC = false;
      }
    }
  }
  if (inC) clusters.push({ x0: rx0 + cs, x1: rx0 + col.length - 1, mass });
  if (clusters.length === 0) return null;

  clusters.sort((a, b) => b.mass - a.mass);
  const main = clusters[0];
  let minY = H;
  let maxY = -1;
  for (let y = ry0; y <= ry1; y++) {
    const row = y * W;
    for (let x = main.x0; x <= main.x1; x++) {
      if (gray[row + x] < 220) {
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxY < minY) return null;

  return {
    x0: main.x0,
    x1: main.x1,
    y0: minY,
    y1: maxY,
    w: main.x1 - main.x0,
    h: maxY - minY,
    mass: main.mass,
  };
}

/**
 * Splits a tall bounding box where Tesseract accidentally merged a "Câu X:" header
 * and its answer letter on the next line.
 */
function splitTallLineBox(surface: GraySurface, box: BBox, medianH: number): BBox[] {
  const splitThreshold = Math.max(62, medianH * 1.48);
  if (box.h < splitThreshold) return [box];

  const rStart = box.y0 + Math.floor(box.h * 0.30);
  const rEnd = box.y0 + Math.floor(box.h * 0.72);
  let bestY = Math.floor((rStart + rEnd) / 2);
  let bestInk = Infinity;
  const { width: W, gray } = surface;

  for (let y = rStart; y <= rEnd; y++) {
    const row = y * W;
    let ink = 0;
    for (let x = box.x0; x <= box.x1; x++) {
      ink += 255 - gray[row + x];
    }
    if (ink < bestInk) {
      bestInk = ink;
      bestY = y;
    }
  }

  return [
    { ...box, y1: bestY, h: bestY - box.y0, text: '' },
    { ...box, y0: bestY, h: box.y1 - bestY, text: '' },
  ];
}

/**
 * Crops a single handwritten answer letter from the grayscale surface, boldens slightly,
 * rescales aspect-preserving to 76px height, and adds generous white padding for PSM 10 OCR.
 */
function renderPaddedCharCrop(surface: GraySurface, box: BBox): string {
  const tight = getCleanMainCluster(surface, box.x0, box.y0, box.x1, box.y1, 20) || box;
  const padSrc = 8;
  const sx = Math.max(0, tight.x0 - padSrc);
  const sy = Math.max(0, tight.y0 - padSrc);
  const sw = Math.max(6, Math.min(surface.width - sx, tight.w + padSrc * 2));
  const sh = Math.max(6, Math.min(surface.height - sy, tight.h + padSrc * 2));

  const srcCanvas = document.createElement('canvas');
  srcCanvas.width = sw;
  srcCanvas.height = sh;
  const sCtx = srcCanvas.getContext('2d')!;
  const imgData = sCtx.createImageData(sw, sh);

  // Extract grayscale crop & mildly bolden strokes to close tiny gaps
  const cropGray = new Uint8Array(sw * sh);
  for (let y = 0; y < sh; y++) {
    const sRow = (sy + y) * surface.width;
    const dRow = y * sw;
    for (let x = 0; x < sw; x++) {
      cropGray[dRow + x] = surface.gray[sRow + sx + x];
    }
  }
  const bold = boldenInkSoft(cropGray, sw, sh);
  for (let i = 0; i < sw * sh; i++) {
    const v = bold[i] < 205 ? bold[i] : 255;
    const p = i * 4;
    imgData.data[p] = v;
    imgData.data[p + 1] = v;
    imgData.data[p + 2] = v;
    imgData.data[p + 3] = 255;
  }
  sCtx.putImageData(imgData, 0, 0);

  const targetH = 76;
  const scale = targetH / sh;
  const drawW = Math.max(8, Math.round(sw * scale));
  const border = 28;

  const outCanvas = document.createElement('canvas');
  outCanvas.width = drawW + border * 2;
  outCanvas.height = targetH + border * 2;
  const oCtx = outCanvas.getContext('2d')!;
  oCtx.fillStyle = '#ffffff';
  oCtx.fillRect(0, 0, outCanvas.width, outCanvas.height);
  oCtx.imageSmoothingEnabled = true;
  oCtx.imageSmoothingQuality = 'high';
  oCtx.drawImage(srcCanvas, 0, 0, sw, sh, border, border, drawW, targetH);

  return outCanvas.toDataURL('image/png');
}

function guessOptionFromText(raw: string): string {
  const s = raw.trim().toUpperCase().replace(/[^A-Z0-9()<>@[\]]/g, '');
  if (!s) return '';
  const ch = s[0];
  if (ch === 'A' || ch === 'B' || ch === 'C' || ch === 'D') return ch;
  if (ch === '4' || ch === '@') return 'A';
  if (ch === '8' || ch === 'P' || ch === 'N') return 'B';
  if (ch === '(' || ch === '<' || ch === '[' || ch === 'G') return 'C';
  if (ch === '0' || ch === 'O') return 'D';
  return '';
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

function isEssayHeadingLine(text: string): boolean {
  const norm = text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
  return /\btu\s*luan\b/.test(norm) || /^ii\s*[.,:]/.test(norm) || /\bphan\s*ii\b/.test(norm);
}

/**
 * Extracts single-letter MCQ answers when written in alternating 2-line format:
 *   Câu 1:
 *   A
 *   Câu 2:
 *   C
 * Stops automatically upon hitting "II. Tự luận" / essay heading.
 */
async function tryExtractAlternatingLines(
  worker: Worker,
  surface: GraySurface,
  blocks: unknown[] | null | undefined,
  maxExpectedOnPage: number
): Promise<{ answers: string[]; matched: boolean; logLines: string[] }> {
  if (!Array.isArray(blocks) || blocks.length === 0) {
    return { answers: [], matched: false, logLines: [] };
  }

  const rawLines: Array<{ text: string; box: BBox }> = [];
  for (const block of blocks as Array<{ paragraphs?: Array<{ lines?: Array<{ text?: string; bbox?: { x0: number; y0: number; x1: number; y1: number } }> }> }>) {
    for (const para of block.paragraphs || []) {
      for (const line of para.lines || []) {
        const text = (line.text || '').trim();
        const b = line.bbox;
        if (!text || !b) continue;
        const clean = getCleanMainCluster(surface, b.x0, b.y0, b.x1, b.y1, 46);
        if (!clean || clean.h < 12) continue;
        rawLines.push({ text, box: clean });
      }
    }
  }

  if (rawLines.length < 4) return { answers: [], matched: false, logLines: [] };

  const heights = rawLines.map((l) => l.box.h).sort((a, b) => a - b);
  const medianH = heights[Math.floor(heights.length * 0.45)] || 42;

  const boxes: BBox[] = [];
  for (const l of rawLines) {
    const splits = splitTallLineBox(surface, l.box, medianH);
    for (const sp of splits) {
      const tight = getCleanMainCluster(surface, sp.x0, sp.y0, sp.x1, sp.y1, 40);
      if (tight && tight.h >= 12) {
        boxes.push({ ...tight, text: splits.length === 1 ? l.text : '' });
      }
    }
  }

  // Stop at wide essay heading (e.g. "II, Tự luận:") after initial MCQ rows
  const cutBoxes: BBox[] = [];
  const headerCandidateWidths = boxes.map((b) => b.w).sort((a, b) => a - b);
  const typicalHeaderW = headerCandidateWidths[Math.floor(headerCandidateWidths.length * 0.72)] || 160;
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i];
    if (i >= 4 && ((b.text && isEssayHeadingLine(b.text)) || b.w > typicalHeaderW * 1.28)) {
      break;
    }
    cutBoxes.push(b);
  }

  if (cutBoxes.length < 4) return { answers: [], matched: false, logLines: [] };

  // Check if at least 3 rows are narrow standalone single-letter answers under wider headers
  const narrowCutoff = Math.max(82, typicalHeaderW * 0.56);
  const isNarrowFlags = cutBoxes.map((b) => b.w < narrowCutoff);
  let narrowCount = 0;
  let alternatingTransitions = 0;
  for (let i = 0; i < isNarrowFlags.length; i++) {
    if (isNarrowFlags[i]) narrowCount++;
    if (i > 0 && isNarrowFlags[i] !== isNarrowFlags[i - 1]) alternatingTransitions++;
  }

  if (narrowCount < 3 || alternatingTransitions < 3) {
    return { answers: [], matched: false, logLines: [] };
  }

  // Select answer boxes: prefer strict narrow boxes paired after a wide header;
  // also catch an answer row whose stray dot pushed its width slightly above narrowCutoff
  // when positioned strictly between two wide headers (e.g., Q9 "A" in real photo).
  const answerBoxes: BBox[] = [];
  for (let i = 0; i < cutBoxes.length; i++) {
    const prevWide = i > 0 && !isNarrowFlags[i - 1];
    const nextWide = i === cutBoxes.length - 1 || !isNarrowFlags[i + 1];
    const box = cutBoxes[i];
    const tightBox = getCleanMainCluster(surface, box.x0, box.y0, box.x1, box.y1, 20) || box;

    if (tightBox.w < narrowCutoff && (prevWide || answerBoxes.length === 0 || i > 0)) {
      answerBoxes.push(tightBox);
    } else if (prevWide && nextWide && tightBox.w < typicalHeaderW * 0.72) {
      answerBoxes.push(tightBox);
    }
  }

  // Fallback: if alternating count matches nearly even pairs, take every odd index (1, 3, 5, ...)
  if (
    cutBoxes.length >= 6 &&
    cutBoxes.length % 2 === 0 &&
    !isNarrowFlags[0] &&
    isNarrowFlags[1] &&
    answerBoxes.length < cutBoxes.length / 2
  ) {
    answerBoxes.length = 0;
    for (let i = 1; i < cutBoxes.length; i += 2) {
      const b = cutBoxes[i];
      const tight = getCleanMainCluster(surface, b.x0, b.y0, b.x1, b.y1, 20) || b;
      answerBoxes.push(tight);
    }
  }

  const finalBoxes = answerBoxes.slice(0, Math.max(1, maxExpectedOnPage));
  const answers: string[] = [];
  const logLines: string[] = [];

  for (let i = 0; i < finalBoxes.length; i++) {
    const b = finalBoxes[i];
    const cropUrl = renderPaddedCharCrop(surface, b);

    await worker.setParameters({
      tessedit_pageseg_mode: '10' as never,
      tessedit_char_whitelist: 'ABCD',
    });
    const r1 = await worker.recognize(cropUrl);
    let ch = (r1.data.text || '').trim().toUpperCase().replace(/[^ABCD]/g, '')[0] || '';

    if (!ch) {
      await worker.setParameters({
        tessedit_pageseg_mode: '8' as never,
        tessedit_char_whitelist: 'ABCD',
      });
      const r2 = await worker.recognize(cropUrl);
      ch = (r2.data.text || '').trim().toUpperCase().replace(/[^ABCD]/g, '')[0] || '';
    }

    if (!ch && b.text) {
      ch = guessOptionFromText(b.text);
    }

    answers.push(ch || '');
    logLines.push(`Dòng ${i + 1}: ${ch || '?'}`);
  }

  // Restore full-page mode for subsequent pages
  await worker.setParameters({
    tessedit_pageseg_mode: '6' as never,
    tessedit_char_whitelist: '',
  });

  return { answers, matched: answers.length >= 3, logLines };
}

/**
 * Extracts Vietnamese handwritten/printed MCQ answers from raw Tesseract OCR text.
 * Supports BOTH:
 *  - Same-line: "Câu 1: A", "1. B", "1) C"
 *  - Two-line: "Câu 1:" on one line and standalone "A" on the next line
 * Stops automatically upon hitting "II. Tự luận" / essay heading.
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

  const cauSameLineRegex =
    /(?:[CEGL][aâăàuư]{1,3}|c[au]{1,2}|c)\s*([0-9lI|OoS]{1,3})\s*[:.;=\-)\]]*\s*([ABCD48@(<])\b/gi;
  const numOptRegex = /(?:^|\s)([0-9lI|]{1,2})\s*[:.;=\-)\]]+\s*([ABCD48@(<])(?=\s|$|[.,;])/gi;
  const headerOnlyRegex =
    /(?:[CEGL(][aâăàuưi]{1,4}|cau|c)\s*([0-9lI|OoS]{1,3})\s*[:.;=\-)]*$/i;
  const standaloneOptRegex = /^[ABCD48@(<[\]]{1}[.,:;_\-\s]*$/i;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (mcqMap.size >= 3 && isEssayHeadingLine(line)) {
      break;
    }

    let matchedAny = false;
    cauSameLineRegex.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = cauSameLineRegex.exec(line)) !== null) {
      const q = normalizeQuestionDigits(m[1]);
      const opt = guessOptionFromText(m[2]);
      if (q >= 1 && q <= maxQ && opt) {
        mcqMap.set(q, opt);
        matchedAny = true;
      }
    }

    if (!matchedAny) {
      numOptRegex.lastIndex = 0;
      while ((m = numOptRegex.exec(line)) !== null) {
        const q = normalizeQuestionDigits(m[1]);
        const opt = guessOptionFromText(m[2]);
        if (q >= 1 && q <= maxQ && opt && !mcqMap.has(q)) {
          mcqMap.set(q, opt);
          matchedAny = true;
        }
      }
    }

    // Two-line fallback: "Câu 1:" followed on the next line by standalone "A"
    if (!matchedAny && i + 1 < lines.length) {
      const hm = line.match(headerOnlyRegex);
      if (hm && standaloneOptRegex.test(lines[i + 1])) {
        const q = normalizeQuestionDigits(hm[1]);
        const opt = guessOptionFromText(lines[i + 1]);
        if (q >= 1 && q <= maxQ && opt && !mcqMap.has(q)) {
          mcqMap.set(q, opt);
          i++;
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
  const maxQ = Math.max(1, params.mcqCount || 40);
  const worker = await getOcrWorker(params.onProgress);

  const rawTextParts: string[] = [];
  const sequentialAnswers: string[] = [];
  let usedAlternatingMode = false;
  let firstFilteredUrl = '';

  for (let i = 0; i < params.images.length; i++) {
    const img = params.images[i];
    params.onProgress?.(
      Math.round((i / params.images.length) * 100),
      `Đang lọc mực ảnh trang ${i + 1}/${params.images.length}...`
    );
    const srcUrl = `data:${img.mimeType || 'image/jpeg'};base64,${img.base64}`;
    const { dataUrl, surface } = await preprocessSurface(srcUrl, filterMode, blueSensitivity);
    if (i === 0) firstFilteredUrl = dataUrl;

    await worker.setParameters({
      tessedit_pageseg_mode: '6' as never,
      tessedit_char_whitelist: '',
    });
    const res = await worker.recognize(dataUrl, {}, { blocks: true });
    if (res.data?.text) rawTextParts.push(res.data.text);

    // Try high-accuracy alternating 2-line extractor ("Câu 1:\nA")
    params.onProgress?.(
      Math.round(((i + 0.5) / params.images.length) * 100),
      `Đang nhận diện từng đáp án trang ${i + 1}/${params.images.length}...`
    );
    const remainingQ = Math.max(1, maxQ - sequentialAnswers.length);
    const alt = await tryExtractAlternatingLines(worker, surface, res.data?.blocks, remainingQ);

    if (alt.matched) {
      usedAlternatingMode = true;
      sequentialAnswers.push(...alt.answers);
      rawTextParts.push(
        `--- Kết quả tách dòng trang ${i + 1} ---\n` +
          alt.answers
            .map((a, idx) => `Câu ${sequentialAnswers.length - alt.answers.length + idx + 1}: ${a || '?'}`)
            .join('\n')
      );
    }
  }

  const rawText = rawTextParts.join('\n');

  if (usedAlternatingMode && sequentialAnswers.length >= 3) {
    const mcq: Array<{ q: number; a: string }> = [];
    const uncertain: string[] = [];
    let detectedCount = 0;

    for (let q = 1; q <= maxQ; q++) {
      const a = (sequentialAnswers[q - 1] || '').toUpperCase();
      mcq.push({ q, a });
      if (a) detectedCount++;
      else uncertain.push(`M${q}`);
    }

    return {
      parsed: {
        studentName: '',
        studentCode: '',
        examCode: '',
        mcq,
        tf: [],
        sa: [],
        essay: [],
        uncertain,
        confidenceNote:
          uncertain.length > 0
            ? `OCR tách dòng (0 token) đọc được ${detectedCount}/${maxQ} câu — vui lòng rà soát câu thiếu/mờ`
            : `OCR tách dòng (0 token) đọc đủ ${detectedCount}/${maxQ} câu`,
      },
      rawText,
      filteredDataUrl: firstFilteredUrl,
      detectedCount,
      durationMs: Math.round(performance.now() - t0),
    };
  }

  const { parsed, detectedCount } = parseOcrAnswersFromText(rawText, maxQ, params.examCodes);
  return {
    parsed,
    rawText,
    filteredDataUrl: firstFilteredUrl,
    detectedCount,
    durationMs: Math.round(performance.now() - t0),
  };
}
