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
  gray: Uint8Array<ArrayBuffer>;
}

interface TesseractLineNode {
  text?: string;
  bbox?: { x0: number; y0: number; x1: number; y1: number };
}

interface TesseractBlockNode {
  paragraphs?: Array<{ lines?: TesseractLineNode[] }>;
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
 * Gentle stroke bolding (4-neighbor min-filter blended on white background)
 * to heal hairline gaps caused by dotted notebook lines.
 */
function boldenInkSoft(src: Uint8Array, w: number, h: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(src.length);
  out.fill(255);
  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    for (let x = 1; x < w - 1; x++) {
      const c = src[row + x];
      const m = Math.min(c, src[row - w + x], src[row + w + x], src[row + x - 1], src[row + x + 1]);
      out[row + x] = Math.round(c * 0.35 + m * 0.65);
    }
  }
  return out;
}

/**
 * Slightly stronger disk-style bolding (3x3 cross/neighbor min) exclusively for cropped
 * single letters so open-loop handwritten "B" and thin "C" connect cleanly for PSM 10 OCR.
 */
function boldenInkForSingleChar(src: Uint8Array, w: number, h: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(src.length);
  out.fill(255);
  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    for (let x = 1; x < w - 1; x++) {
      const m = Math.min(
        src[row + x],
        src[row - w + x],
        src[row + w + x],
        src[row + x - 1],
        src[row + x + 1],
        src[row - w + x - 1],
        src[row - w + x + 1],
        src[row + w + x - 1],
        src[row + w + x + 1]
      );
      out[row + x] = m;
    }
  }
  return out;
}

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
      if (inkNeighbors <= 1) gray[idx] = 255;
    }
  }
}

function surfaceToDataUrl(surface: GraySurface, pad = 0): string {
  const { width, height, gray } = surface;
  const outW = width + pad * 2;
  const outH = height + pad * 2;
  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Trình duyệt không hỗ trợ xử lý ảnh.');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, outW, outH);

  const imgData = ctx.createImageData(width, height);
  const d = imgData.data;
  for (let i = 0; i < width * height; i++) {
    const v = gray[i];
    const p = i * 4;
    d[p] = v;
    d[p + 1] = v;
    d[p + 2] = v;
    d[p + 3] = 255;
  }
  ctx.putImageData(imgData, pad, pad);
  return canvas.toDataURL('image/png');
}

function cropSurface(surface: GraySurface, x0: number, y0: number, x1: number, y1: number): GraySurface {
  const sx = Math.max(0, Math.floor(x0));
  const sy = Math.max(0, Math.floor(y0));
  const ex = Math.min(surface.width - 1, Math.ceil(x1));
  const ey = Math.min(surface.height - 1, Math.ceil(y1));
  const width = Math.max(1, ex - sx + 1);
  const height = Math.max(1, ey - sy + 1);
  const gray = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    const sOff = (sy + y) * surface.width + sx;
    const dOff = y * width;
    gray.set(surface.gray.subarray(sOff, sOff + width), dOff);
  }
  return { width, height, gray };
}

function rotateSurface90(surface: GraySurface, dir: 'ccw' | 'cw'): GraySurface {
  const { width: W, height: H, gray } = surface;
  const out = new Uint8Array(W * H);
  if (dir === 'ccw') {
    for (let y = 0; y < H; y++) {
      const sOff = y * W;
      for (let x = 0; x < W; x++) {
        out[(W - 1 - x) * H + y] = gray[sOff + x];
      }
    }
  } else {
    for (let y = 0; y < H; y++) {
      const sOff = y * W;
      for (let x = 0; x < W; x++) {
        out[x * H + (H - 1 - y)] = gray[sOff + x];
      }
    }
  }
  return { width: H, height: W, gray: out };
}

/**
 * Smooth continuous blue-ink isolation or adaptive dark-ink thresholding.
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
  let gray: Uint8Array<ArrayBuffer> = new Uint8Array(totalPixels);

  if (filterMode === 'blue_ink') {
    const floor = 0.015 + (blueSensitivity - 8) * 0.0026;
    for (let i = 0; i < totalPixels; i++) {
      const p = i * 4;
      const r = d[p] / 255;
      const g = d[p + 1] / 255;
      const b = d[p + 2] / 255;
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      const blueExcess = b - Math.max(r, g * 0.92);
      if (blueExcess > floor && lum < 0.89) {
        const strength = Math.min(1, Math.pow((blueExcess - floor) * 8.0, 0.82));
        gray[i] = Math.round(255 * (1 - strength));
      } else {
        gray[i] = 255;
      }
    }
    despeckleGray(gray, width, height, 215);
    gray = boldenInkSoft(gray, width, height);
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

  const surface: GraySurface = { width, height, gray };
  return { dataUrl: surfaceToDataUrl(surface, 0), surface };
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
 * Splits a clean ink page into vertical columns left-to-right (e.g. Q1..20 | Q21..24)
 * whenever separated by a blank gap >= 10% of the page width.
 */
function splitSurfaceIntoColumns(surface: GraySurface): GraySurface[] {
  const { width: W, height: H, gray } = surface;
  const colInk = new Int32Array(W);
  for (let y = 0; y < H; y++) {
    const row = y * W;
    for (let x = 0; x < W; x++) {
      if (gray[row + x] < 210) colInk[x]++;
    }
  }

  const minGap = Math.max(40, Math.round(W * 0.10));
  const rawCols: Array<{ x0: number; x1: number; mass: number }> = [];
  let inCol = false;
  let cs = 0;
  let gap = 0;
  let mass = 0;

  for (let x = 0; x < W; x++) {
    if (colInk[x] >= 3) {
      if (!inCol) {
        inCol = true;
        cs = x;
        mass = 0;
      }
      mass += colInk[x];
      gap = 0;
    } else if (inCol) {
      gap++;
      if (gap >= minGap) {
        if (mass > 220) {
          rawCols.push({
            x0: Math.max(0, cs - 18),
            x1: Math.min(W - 1, x - gap + 18),
            mass,
          });
        }
        inCol = false;
      }
    }
  }
  if (inCol && mass > 220) {
    rawCols.push({ x0: Math.max(0, cs - 18), x1: W - 1, mass });
  }

  if (rawCols.length === 0) return [surface];

  // Tightly trim top/bottom & pad each column with clean white margin for Tesseract
  return rawCols.map((c) => {
    let minY = H;
    let maxY = -1;
    for (let y = 0; y < H; y++) {
      const row = y * W;
      for (let x = c.x0; x <= c.x1; x++) {
        if (gray[row + x] < 215) {
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
          break;
        }
      }
    }
    if (maxY < minY) return cropSurface(surface, c.x0, 0, c.x1, H - 1);
    const cropped = cropSurface(surface, c.x0, Math.max(0, minY - 14), c.x1, Math.min(H - 1, maxY + 14));
    // Embed with 28px white border
    const pad = 28;
    const pw = cropped.width + pad * 2;
    const ph = cropped.height + pad * 2;
    const pGray = new Uint8Array(pw * ph);
    pGray.fill(255);
    for (let y = 0; y < cropped.height; y++) {
      pGray.set(
        cropped.gray.subarray(y * cropped.width, (y + 1) * cropped.width),
        (y + pad) * pw + pad
      );
    }
    return { width: pw, height: ph, gray: pGray };
  });
}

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
 * Preserves widely spaced answer letters inside a single row (e.g. "Câu 10   C")
 * by merging clusters separated by <= maxGap and discarding only tiny specks.
 */
function getCleanLineBox(
  surface: GraySurface,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  maxGap = 95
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
        if (mass >= 30) clusters.push({ x0: rx0 + cs, x1: rx0 + i - gap, mass });
        inC = false;
      }
    }
  }
  if (inC && mass >= 30) clusters.push({ x0: rx0 + cs, x1: rx0 + col.length - 1, mass });
  if (clusters.length === 0) return null;

  // Keep the dominant cluster and any adjacent substantial clusters (e.g. a widely spaced answer letter)
  const main = clusters.reduce((best, c) => (c.mass > best.mass ? c : best), clusters[0]);
  const kept = clusters.filter((c) => {
    if (c === main) return true;
    const dist = c.x0 > main.x1 ? c.x0 - main.x1 : main.x0 > c.x1 ? main.x0 - c.x1 : 0;
    return dist <= maxGap && c.mass >= 45;
  });

  const fx0 = Math.min(...kept.map((c) => c.x0));
  const fx1 = Math.max(...kept.map((c) => c.x1));
  const totalMass = kept.reduce((s, c) => s + c.mass, 0);

  let minY = H;
  let maxY = -1;
  for (let y = ry0; y <= ry1; y++) {
    const row = y * W;
    for (let x = fx0; x <= fx1; x++) {
      if (gray[row + x] < 220) {
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxY < minY) return null;

  return {
    x0: fx0,
    x1: fx1,
    y0: minY,
    y1: maxY,
    w: fx1 - fx0,
    h: maxY - minY,
    mass: totalMass,
  };
}

/**
 * Finds the rightmost single-letter answer bounding box inside a same-line row
 * like "Câu 1: A", "2 A", "12B", "21 A", "24 B", ignoring trailing specks/descenders.
 */
function findRightmostCharBox(surface: GraySurface, box: BBox): BBox {
  const { width: W, height: H, gray } = surface;
  const rx0 = Math.max(0, Math.floor(box.x0));
  const rx1 = Math.min(W - 1, Math.ceil(box.x1));
  const ry0 = Math.max(0, Math.floor(box.y0));
  const ry1 = Math.min(H - 1, Math.ceil(box.y1));
  const rowH = Math.max(12, ry1 - ry0);

  const col = new Int32Array(rx1 - rx0 + 1);
  for (let y = ry0; y <= ry1; y++) {
    const row = y * W;
    for (let x = rx0; x <= rx1; x++) {
      if (gray[row + x] < 215) col[x - rx0]++;
    }
  }

  const measureSegY = (sx0: number, sx1: number) => {
    let minY = ry1;
    let maxY = ry0;
    for (let y = ry0; y <= ry1; y++) {
      const row = y * W;
      for (let x = sx0; x <= sx1; x++) {
        if (gray[row + x] < 215) {
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
          break;
        }
      }
    }
    if (maxY < minY) return { y0: ry0, y1: ry1, h: rowH };
    return { y0: minY, y1: maxY, h: maxY - minY };
  };

  const segs: Array<{ x0: number; x1: number; w: number; mass: number; y0: number; y1: number; h: number }> = [];
  let inS = false;
  let ss = 0;
  let segMass = 0;
  for (let i = 0; i < col.length; i++) {
    if (col[i] > 1) {
      if (!inS) {
        inS = true;
        ss = i;
        segMass = 0;
      }
      segMass += col[i];
    } else if (inS) {
      if (i - ss >= 5 && segMass >= 22) {
        const yInfo = measureSegY(rx0 + ss, rx0 + i - 1);
        segs.push({ x0: rx0 + ss, x1: rx0 + i - 1, w: i - ss, mass: segMass, ...yInfo });
      }
      inS = false;
    }
  }
  if (inS && col.length - ss >= 5 && segMass >= 22) {
    const yInfo = measureSegY(rx0 + ss, rx1);
    segs.push({ x0: rx0 + ss, x1: rx1, w: col.length - ss, mass: segMass, ...yInfo });
  }

  // Drop trailing punctuation specks and upper-line descender loops (e.g. "g"/"ệ" above Q1)
  while (segs.length >= 2) {
    const tail = segs[segs.length - 1];
    const isTinySpeck = tail.mass < 35 && tail.w < 12;
    const isShortFragment = tail.h < Math.max(18, rowH * 0.44) && tail.mass < 110;
    const isUpperDescender = tail.y1 < ry0 + rowH * 0.52;
    if (isTinySpeck || isShortFragment || isUpperDescender) {
      segs.pop();
    } else {
      break;
    }
  }

  if (segs.length >= 2) {
    const last = segs[segs.length - 1];
    if (last.w >= 10 && last.w <= 68) {
      return { x0: last.x0, x1: last.x1, y0: last.y0, y1: last.y1, w: last.w, h: last.h };
    }
  }

  // Fallback when touching (e.g., "13A", "20A", "7C")
  const lw = Math.max(10, rx1 - rx0);
  const sliceW = Math.min(Math.round(lw * 0.38), 44);
  const sx0 = Math.max(rx0, rx1 - sliceW);
  const yInfo = measureSegY(sx0, rx1);
  return { x0: sx0, x1: rx1, y0: yInfo.y0, y1: yInfo.y1, w: rx1 - sx0, h: yInfo.h };
}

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
    for (let x = box.x0; x <= box.x1; x++) ink += 255 - gray[row + x];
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

function renderPaddedCharCrop(surface: GraySurface, box: BBox, strongBold = true): string {
  const padSrc = 7;
  const sx = Math.max(0, Math.floor(box.x0 - padSrc));
  const sy = Math.max(0, Math.floor(box.y0 - padSrc));
  const ex = Math.min(surface.width - 1, Math.ceil(box.x1 + padSrc));
  const ey = Math.min(surface.height - 1, Math.ceil(box.y1 + padSrc));
  const sw = Math.max(6, ex - sx + 1);
  const sh = Math.max(6, ey - sy + 1);

  const cropped = cropSurface(surface, sx, sy, ex, ey);
  const bold = strongBold ? boldenInkForSingleChar(cropped.gray, sw, sh) : boldenInkSoft(cropped.gray, sw, sh);

  const srcCanvas = document.createElement('canvas');
  srcCanvas.width = sw;
  srcCanvas.height = sh;
  const sCtx = srcCanvas.getContext('2d')!;
  const imgData = sCtx.createImageData(sw, sh);
  for (let i = 0; i < sw * sh; i++) {
    const v = bold[i] < 210 ? bold[i] : 255;
    const p = i * 4;
    imgData.data[p] = v;
    imgData.data[p + 1] = v;
    imgData.data[p + 2] = v;
    imgData.data[p + 3] = 255;
  }
  sCtx.putImageData(imgData, 0, 0);

  const targetH = 80;
  const scale = targetH / sh;
  const drawW = Math.max(8, Math.round(sw * scale));
  const border = 30;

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

/**
 * Maps single-character OCR fallback predictions (when strict ABCD whitelist returned empty
 * on open-loop handwritten B or angled A/C/D).
 */
function mapSingleCharGuess(raw: string): string {
  const c = (raw || '').trim().toUpperCase().replace(/\s+/g, '');
  if (!c) return '';
  for (const ch of c) {
    if (ch === 'A' || ch === 'B' || ch === 'C' || ch === 'D') return ch;
    if ('4@HK'.includes(ch)) return 'A';
    if ('8PR3E)]}'.includes(ch)) return 'B';
    if ('([<G'.includes(ch)) return 'C';
    if ('0O'.includes(ch)) return 'D';
  }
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

function normalizeViPlain(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

function isEssayHeadingLine(text: string): boolean {
  const norm = normalizeViPlain(text).trim();
  if (/\btu\s*lu[aao0u]{1,3}n?\b/.test(norm)) return true;
  if (/\blu[aao0]n\b|\bu[o0]tn\b|\bjuco\b/.test(norm)) return true;
  if (/\bphan\s*ii\b/.test(norm)) return true;
  // Require non-answer tail so rows like "11 A" or "II B" never trigger essay stop
  if (
    /^(?:ii|tt|il|tj|ij)\s*[.,:\[\s]+[a-z\[].{2,}$/.test(norm) &&
    !hasTrailingSingleLetter(text)
  ) {
    return true;
  }
  return false;
}

function isMcqSectionHeadingLine(text: string): boolean {
  const norm = normalizeViPlain(text).trim();
  if (/\btrac\b|\bnghiem\b|\bnghi\s*em\b|\bphan\s*(?:i|1)\b/.test(norm)) return true;
  // Handwritten "I. Trắc Nghiệm" often OCRs as "T Tan¢ Nokon", "I. Tnac Nghiem", etc.
  if (/^[it1l|]\s*[.,:\s]+\s*[tf][a-z¢]{2,5}\s+[a-z]{3,}/i.test(norm)) return true;
  return false;
}

function isMetadataHeaderLine(text: string): boolean {
  const norm = normalizeViPlain(text);
  return /\b(ho\s*va?\s*ten|truong|lop\b|mon\b|sbd|thcs|thpt|kiem\s*tra)\b/.test(norm);
}

function hasTrailingSingleLetter(text: string): boolean {
  const t = (text || '').trim();
  return /(?:^|[\s:.;=\-)\]#])([ABCD48@(<])[.,:;®°"'`|\s]*$/i.test(t);
}

async function recognizeSingleAnswerLetter(
  worker: Worker,
  surface: GraySurface,
  box: BBox,
  fallbackText = ''
): Promise<string> {
  const cropUrl = renderPaddedCharCrop(surface, box, true);

  // Pass 1: strict single-character ABCD mode (highest precision, zero digit confusion)
  await worker.setParameters({
    tessedit_pageseg_mode: '10' as never,
    tessedit_char_whitelist: 'ABCD',
  });
  const r1 = await worker.recognize(cropUrl);
  let ch = (r1.data.text || '').trim().toUpperCase().replace(/[^ABCD]/g, '')[0] || '';

  // Pass 2: open single-character mode with shape-aware mapping (catches handwritten B -> 3/8/P/R/)/])
  if (!ch) {
    await worker.setParameters({
      tessedit_pageseg_mode: '10' as never,
      tessedit_char_whitelist: '',
    });
    const r2 = await worker.recognize(cropUrl);
    ch = mapSingleCharGuess(r2.data.text || '');
  }

  // Pass 3: full-line tail fallback
  if (!ch && fallbackText) {
    ch = mapSingleCharGuess(fallbackText.slice(-2));
  }

  return ch;
}

function flattenLines(blocks: unknown[] | null | undefined, surface: GraySurface): Array<{ text: string; box: BBox }> {
  const out: Array<{ text: string; box: BBox }> = [];
  if (!Array.isArray(blocks)) return out;
  const lineGap = Math.max(70, Math.min(110, Math.round(surface.width * 0.16)));
  for (const block of blocks as TesseractBlockNode[]) {
    for (const para of block.paragraphs || []) {
      for (const line of para.lines || []) {
        const text = (line.text || '').trim();
        const b = line.bbox;
        if (!text || !b) continue;
        const clean = getCleanLineBox(surface, b.x0, b.y0, b.x1, b.y1, lineGap);
        if (!clean || clean.h < 12) continue;
        out.push({ text, box: clean });
      }
    }
  }
  return out;
}

/**
 * Extracts single-letter MCQ answers from ONE clean ink column.
 * Automatically picks:
 *  - Alternating 2-line mode ("Câu 1:\nA\nCâu 2:\nC...")
 *  - Compact same-line mode ("Câu 1: A", "2 A", "12B", "21 A", "24 B")
 */
async function extractColumnAnswers(
  worker: Worker,
  colSurface: GraySurface,
  maxExpected: number,
  pageWidth: number
): Promise<{ answers: string[]; matched: boolean; modeLabel: string; rawText: string }> {
  await worker.setParameters({
    tessedit_pageseg_mode: '6' as never,
    tessedit_char_whitelist: '',
  });
  const colUrl = surfaceToDataUrl(colSurface, 0);
  const res = await worker.recognize(colUrl, {}, { blocks: true });
  const rawText = res.data?.text || '';
  const rawLines = flattenLines(res.data?.blocks, colSurface);

  if (rawLines.length < 2) {
    return { answers: [], matched: false, modeLabel: 'empty', rawText };
  }

  const heights = rawLines.map((l) => l.box.h).sort((a, b) => a - b);
  const medianH = heights[Math.floor(heights.length * 0.45)] || 40;

  // Compute early compact width baseline against FULL PAGE width so tightly-cropped
  // 1-column MCQ sheets are never falsely flagged as essay prose.
  const proseCutoffW = Math.max(460, Math.round(pageWidth * 0.48));
  const earlyCompactWidths = rawLines
    .slice(1, Math.min(rawLines.length, 9))
    .map((l) => l.box.w)
    .filter((w) => w < proseCutoffW)
    .sort((a, b) => a - b);
  const earlyHeaderW =
    earlyCompactWidths.length >= 2
      ? earlyCompactWidths[Math.floor(earlyCompactWidths.length * 0.7)]
      : rawLines
          .map((l) => l.box.w)
          .filter((w) => w < proseCutoffW)
          .sort((a, b) => a - b)[0] || 180;

  // Skip top metadata lines ("Họ và tên...", "Lớp...") and MCQ section heading ("I. Trắc Nghiệm"),
  // and clamp any vertically overlapping first MCQ row below the skipped heading instead of splitting it.
  let startIdx = 0;
  let lastSkippedY1 = -1;
  while (startIdx < Math.min(5, rawLines.length - 2)) {
    const l = rawLines[startIdx];
    const isMeta = isMetadataHeaderLine(l.text);
    const isMcqHead =
      isMcqSectionHeadingLine(l.text) ||
      (startIdx === 0 &&
        rawLines.length >= 5 &&
        l.box.w > earlyHeaderW * 1.38 &&
        l.box.w < proseCutoffW &&
        !hasTrailingSingleLetter(l.text));
    if (isMeta || isMcqHead) {
      lastSkippedY1 = Math.max(lastSkippedY1, l.box.y1);
      startIdx++;
      continue;
    }
    break;
  }

  const boxes: BBox[] = [];
  const lineGap = Math.max(70, Math.min(110, Math.round(colSurface.width * 0.16)));
  for (let li = startIdx; li < rawLines.length; li++) {
    const l = rawLines[li];
    let box = l.box;
    // If first MCQ row's bbox absorbed a descender from "I. Trắc Nghiệm", trim it cleanly below heading
    if (li === startIdx && lastSkippedY1 > 0 && box.y0 < lastSkippedY1 && box.h > medianH * 1.35) {
      const clamped = getCleanLineBox(colSurface, box.x0, lastSkippedY1 + 2, box.x1, box.y1, lineGap);
      if (clamped && clamped.h >= 12) {
        boxes.push({ ...clamped, text: l.text });
        continue;
      }
    }
    const splits = splitTallLineBox(colSurface, box, medianH);
    for (const sp of splits) {
      const tight = getCleanLineBox(colSurface, sp.x0, sp.y0, sp.x1, sp.y1, lineGap);
      if (tight && tight.h >= 12) {
        boxes.push({ ...tight, text: splits.length === 1 ? l.text : '' });
      }
    }
  }

  // Filter rows and cut cleanly at essay section ("II. Tự luận", "Câu 1:", or full-width prose jump)
  const filtered: BBox[] = [];
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i];
    if (filtered.length >= 3) {
      const isProseJump = b.w > proseCutoffW;
      if (isProseJump) {
        // Trim trailing "Câu 1:" sub-heading and "II. Tự luận" heading right before the prose jump
        if (filtered.length >= 4) {
          const prev = filtered[filtered.length - 1];
          const prevIsSubHead =
            prev.w < earlyHeaderW * 0.72 ||
            (prev.text ? /^c[au(].*[:;.]\s*$/i.test(prev.text.trim()) : false);
          if (prevIsSubHead) {
            filtered.pop();
            if (filtered.length >= 4) {
              const prev2 = filtered[filtered.length - 1];
              if (
                (prev2.text && isEssayHeadingLine(prev2.text)) ||
                prev2.w > earlyHeaderW * 1.06
              ) {
                filtered.pop();
              }
            }
          } else if (prev.text && isEssayHeadingLine(prev.text)) {
            filtered.pop();
          }
        }
        break;
      }
      if (b.text && isEssayHeadingLine(b.text)) {
        break;
      }
    }
    filtered.push(b);
  }

  if (filtered.length < 2) {
    return { answers: [], matched: false, modeLabel: 'few', rawText };
  }

  // Compute typicalHeaderW STRICTLY from the pre-essay filtered MCQ lines!
  const wSorted = filtered.map((b) => b.w).sort((a, b) => a - b);
  const typicalHeaderW = wSorted[Math.floor(wSorted.length * 0.72)] || earlyHeaderW;

  // Check if this column genuinely uses alternating 2-line layout ("Câu 1:\nA\nCâu 2:\nC...")
  // Using strictly relative header width + high transition ratio (>= 60%) prevents compact
  // same-line lists ("2 A", "3 A", "10 C") from ever being misclassified as 2-line layout.
  const narrowCutoff = typicalHeaderW * 0.56;
  const isNarrow = filtered.map((b) => b.w < narrowCutoff);
  let narrowCount = 0;
  let transitions = 0;
  for (let i = 0; i < isNarrow.length; i++) {
    if (isNarrow[i]) narrowCount++;
    if (i > 0 && isNarrow[i] !== isNarrow[i - 1]) transitions++;
  }

  const transitionRatio = transitions / Math.max(1, filtered.length - 1);
  const isAlternating =
    filtered.length >= 4 &&
    narrowCount >= Math.floor(filtered.length * 0.35) &&
    transitionRatio >= 0.60;

  if (isAlternating) {
    const answerBoxes: BBox[] = [];
    for (let i = 0; i < filtered.length; i++) {
      const prevWide = i > 0 && !isNarrow[i - 1];
      const nextWide = i === filtered.length - 1 || !isNarrow[i + 1];
      const tight =
        getCleanMainCluster(colSurface, filtered[i].x0, filtered[i].y0, filtered[i].x1, filtered[i].y1, 20) ||
        filtered[i];
      if (tight.w < narrowCutoff && (prevWide || answerBoxes.length === 0 || i > 0)) {
        answerBoxes.push(tight);
      } else if (prevWide && nextWide && tight.w < typicalHeaderW * 0.72) {
        answerBoxes.push(tight);
      }
    }

    if (
      filtered.length >= 6 &&
      filtered.length % 2 === 0 &&
      !isNarrow[0] &&
      isNarrow[1] &&
      answerBoxes.length < filtered.length / 2
    ) {
      answerBoxes.length = 0;
      for (let i = 1; i < filtered.length; i += 2) {
        const b = filtered[i];
        answerBoxes.push(getCleanMainCluster(colSurface, b.x0, b.y0, b.x1, b.y1, 20) || b);
      }
    }

    const targets = answerBoxes.slice(0, Math.max(1, maxExpected));
    const answers: string[] = [];
    for (const b of targets) {
      answers.push(await recognizeSingleAnswerLetter(worker, colSurface, b, b.text || ''));
    }

    return { answers, matched: answers.length >= 2, modeLabel: '2-dòng', rawText };
  }

  // Otherwise: compact same-line column ("Câu 1: A", "2 A", "12B", "21 A", "24 B")
  const targets = filtered.slice(0, Math.max(1, maxExpected));
  const answers: string[] = [];
  for (const b of targets) {
    const charBox = findRightmostCharBox(colSurface, b);
    answers.push(await recognizeSingleAnswerLetter(worker, colSurface, charBox, b.text || ''));
  }

  const validCount = answers.filter(Boolean).length;
  return {
    answers,
    matched: validCount >= Math.min(2, targets.length),
    modeLabel: 'cùng-dòng',
    rawText,
  };
}

/**
 * Text-based fallback parser supporting:
 *  - "Câu 1: A", "1. B", "1) C"
 *  - "2 A", "21 A" (whitespace only, no punctuation!)
 *  - Two-line "Câu 1:" followed by standalone "A"
 * Stops automatically upon hitting "II. Tự luận".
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
  const numOptPunctRegex = /(?:^|\s)([0-9lI|]{1,2})\s*[:.;=\-)\]]+\s*([ABCD48@(<])(?=\s|$|[.,;])/gi;
  const numOptSpaceRegex = /^([0-9lI|]{1,2})\s*([ABCD48@(<])\s*$/i;
  const headerOnlyRegex = /(?:[CEGL(][aâăàuưi]{1,4}|cau|c)\s*([0-9lI|OoS]{1,3})\s*[:.;=\-)]*$/i;
  const standaloneOptRegex = /^[ABCD48@(<[\]]{1}[.,:;_\-\s]*$/i;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (mcqMap.size >= 3 && isEssayHeadingLine(line)) break;

    let matchedAny = false;
    cauSameLineRegex.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = cauSameLineRegex.exec(line)) !== null) {
      const q = normalizeQuestionDigits(m[1]);
      const opt = mapSingleCharGuess(m[2]);
      if (q >= 1 && q <= maxQ && opt) {
        mcqMap.set(q, opt);
        matchedAny = true;
      }
    }

    if (!matchedAny) {
      numOptPunctRegex.lastIndex = 0;
      while ((m = numOptPunctRegex.exec(line)) !== null) {
        const q = normalizeQuestionDigits(m[1]);
        const opt = mapSingleCharGuess(m[2]);
        if (q >= 1 && q <= maxQ && opt && !mcqMap.has(q)) {
          mcqMap.set(q, opt);
          matchedAny = true;
        }
      }
    }

    if (!matchedAny) {
      const sm = line.match(numOptSpaceRegex);
      if (sm) {
        const q = normalizeQuestionDigits(sm[1]);
        const opt = mapSingleCharGuess(sm[2]);
        if (q >= 1 && q <= maxQ && opt && !mcqMap.has(q)) {
          mcqMap.set(q, opt);
          matchedAny = true;
        }
      }
    }

    if (!matchedAny && i + 1 < lines.length) {
      const hm = line.match(headerOnlyRegex);
      if (hm && standaloneOptRegex.test(lines[i + 1])) {
        const q = normalizeQuestionDigits(hm[1]);
        const opt = mapSingleCharGuess(lines[i + 1]);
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
  const modeTags = new Set<string>();
  let usedColumnOcr = false;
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

    const runSurfacePass = async (surf: GraySurface, labelPrefix: string) => {
      const cols = splitSurfaceIntoColumns(surf);
      const ans: string[] = [];
      const texts: string[] = [];
      const tags = new Set<string>();
      let matchedAny = false;
      if (cols.length > 1) {
        texts.push(`--- Trang ${i + 1}${labelPrefix}: phát hiện ${cols.length} cột ---`);
      }
      for (let ci = 0; ci < cols.length; ci++) {
        const remainingQ = Math.max(1, maxQ - sequentialAnswers.length - ans.length);
        if (sequentialAnswers.length + ans.length >= maxQ) break;
        const prog = Math.round(((i + (ci + 0.5) / cols.length) / params.images.length) * 100);
        params.onProgress?.(
          prog,
          cols.length > 1
            ? `Đang đọc trang ${i + 1} · cột ${ci + 1}/${cols.length}...`
            : `Đang nhận diện từng đáp án trang ${i + 1}/${params.images.length}...`
        );
        const colRes = await extractColumnAnswers(worker, cols[ci], remainingQ, surf.width);
        if (colRes.rawText.trim()) texts.push(colRes.rawText.trim());
        if (colRes.matched) {
          matchedAny = true;
          tags.add(colRes.modeLabel);
          const startQ = sequentialAnswers.length + ans.length + 1;
          ans.push(...colRes.answers);
          texts.push(
            `[Tách ${colRes.modeLabel} · Cột ${ci + 1}]\n` +
              colRes.answers.map((a, idx) => `Câu ${startQ + idx}: ${a || '?'}`).join('\n')
          );
        }
      }
      return { ans, texts, tags, matchedAny, validCount: ans.filter(Boolean).length };
    };

    let best = await runSurfacePass(surface, '');

    // Automatic orientation rescue for sideways photos (e.g. EXIF=8 stripped on older WebViews)
    if (surface.width > surface.height * 1.12 && best.validCount < 4) {
      params.onProgress?.(
        Math.round(((i + 0.5) / params.images.length) * 100),
        `Ảnh trang ${i + 1} nằm ngang — đang tự xoay thẳng để đọc lại...`
      );
      for (const dir of ['ccw', 'cw'] as const) {
        const rot = rotateSurface90(surface, dir);
        const cand = await runSurfacePass(rot, dir === 'ccw' ? ' (xoay trái 90°)' : ' (xoay phải 90°)');
        if (cand.validCount > best.validCount) {
          best = cand;
          if (i === 0) firstFilteredUrl = surfaceToDataUrl(rot, 0);
        }
        if (best.validCount >= 8) break;
      }
    }

    rawTextParts.push(...best.texts);
    if (best.matchedAny) {
      usedColumnOcr = true;
      best.tags.forEach((t) => modeTags.add(t));
      sequentialAnswers.push(...best.ans);
    }
  }

  // Restore default mode cleanly for any subsequent call
  await worker.setParameters({
    tessedit_pageseg_mode: '6' as never,
    tessedit_char_whitelist: '',
  });

  const rawText = rawTextParts.join('\n');

  if (usedColumnOcr && sequentialAnswers.length >= 2) {
    const mcq: Array<{ q: number; a: string }> = [];
    const uncertain: string[] = [];
    let detectedCount = 0;

    for (let q = 1; q <= maxQ; q++) {
      const a = (sequentialAnswers[q - 1] || '').toUpperCase();
      mcq.push({ q, a });
      if (a) detectedCount++;
      else uncertain.push(`M${q}`);
    }

    const tagText = Array.from(modeTags).join('/');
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
            ? `OCR ${tagText} (0 token) đọc được ${detectedCount}/${maxQ} câu — vui lòng rà soát câu thiếu`
            : `OCR ${tagText} (0 token) đọc đủ ${detectedCount}/${maxQ} câu`,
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
