import { CompressionPreset } from '../types';

export interface CompressedImageResult {
  base64: string;
  dataUrl: string;
  mimeType: string;
  originalSize: number;
  compressedSize: number;
  width: number;
  height: number;
}

const PRESET_CONFIG: Record<
  CompressionPreset,
  { maxDim: number; quality: number; grayscale: boolean; label: string; desc: string }
> = {
  fast: {
    maxDim: 1080,
    quality: 0.72,
    grayscale: true,
    label: 'Nhanh (Phiếu in)',
    desc: '1080px · Đen trắng · Chỉ dùng cho phiếu tô in sạch (không nên dùng cho giấy viết tay thấm mực)',
  },
  balanced: {
    maxDim: 1280,
    quality: 0.8,
    grayscale: false,
    label: 'Cân bằng (Khuyên dùng)',
    desc: '1280px · Giữ màu mực xanh · Tách rõ chữ viết mặt trước với nét thấm mực mặt sau',
  },
  high: {
    maxDim: 1600,
    quality: 0.85,
    grayscale: false,
    label: 'Độ nét cao',
    desc: '1600px · Rất nét · Khi giấy bị thấm mực nhiều, chụp xa hoặc chữ viết nhỏ',
  },
};

export function getPresetMeta(preset: CompressionPreset) {
  return PRESET_CONFIG[preset];
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function loadImage(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error(`Không thể đọc ảnh: ${file.name}`));
    };
    img.src = url;
  });
}

/**
 * Resizes and compresses phone/tablet camera photos before uploading to save
 * bandwidth, batch latency, and Gemini vision tokens.
 */
export async function compressExamImage(
  file: File,
  preset: CompressionPreset = 'balanced'
): Promise<CompressedImageResult> {
  const cfg = PRESET_CONFIG[preset];
  const img = await loadImage(file);

  const srcW = img.naturalWidth || img.width;
  const srcH = img.naturalHeight || img.height;
  const scale = Math.min(1, cfg.maxDim / Math.max(srcW, srcH));
  const width = Math.max(1, Math.round(srcW * scale));
  const height = Math.max(1, Math.round(srcH * scale));

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Trình duyệt không hỗ trợ xử lý ảnh.');
  }

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);

  if (cfg.grayscale) {
    // Mild grayscale contrast without blowing out light pencil or ink marks
    ctx.filter = 'grayscale(1) contrast(1.08)';
  } else {
    ctx.filter = 'contrast(1.04)';
  }

  ctx.drawImage(img, 0, 0, width, height);
  ctx.filter = 'none';

  const mimeType = 'image/jpeg';
  const dataUrl = canvas.toDataURL(mimeType, cfg.quality);
  const base64 = dataUrl.split(',')[1] || '';
  const compressedSize = Math.round((base64.length * 3) / 4);

  return {
    base64,
    dataUrl,
    mimeType,
    originalSize: file.size,
    compressedSize,
    width,
    height,
  };
}

/**
 * Re-compresses an already compressed JPEG base64 string to a smaller dimension/quality
 * when bundling multiple pages into one request so serverless body limits (4.5 MB) are respected.
 */
export async function recompressBase64(
  base64: string,
  mimeType: string,
  maxDim: number,
  quality: number
): Promise<{ base64: string; mimeType: string; size: number }> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const srcW = img.naturalWidth || img.width;
      const srcH = img.naturalHeight || img.height;
      const scale = Math.min(1, maxDim / Math.max(srcW, srcH));
      const width = Math.max(1, Math.round(srcW * scale));
      const height = Math.max(1, Math.round(srcH * scale));
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        reject(new Error('Không thể nén lại ảnh.'));
        return;
      }
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, width, height);
      ctx.drawImage(img, 0, 0, width, height);
      const outUrl = canvas.toDataURL('image/jpeg', quality);
      const outBase64 = outUrl.split(',')[1] || '';
      resolve({
        base64: outBase64,
        mimeType: 'image/jpeg',
        size: Math.round((outBase64.length * 3) / 4),
      });
    };
    img.onerror = () => reject(new Error('Không thể đọc lại ảnh để nén.'));
    img.src = `data:${mimeType || 'image/jpeg'};base64,${base64}`;
  });
}
