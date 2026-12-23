import ExcelJS from 'exceljs';
import * as XLSX from 'xlsx';
import { GradingResultData } from '../types';
import { roundScoreOneDecimal } from './gradingEngine';

export type ScoreValueType = 'total' | 'total_exact' | 'mcq' | 'essay';

export interface TemplateColumnOption {
  col: number; // 1-indexed
  letter: string;
  label: string;
}

export interface InspectedTemplate {
  sheetNames: string[];
  sheetName: string;
  headerRow: number; // 1-indexed
  dataStartRow: number; // 1-indexed
  columns: TemplateColumnOption[];
  detectedNameCol: number;
  detectedGivenNameCol: number | null;
  detectedMidtermCol: number;
  detectedFinalCol: number;
  rowCount: number;
  convertedFromXls: boolean;
}

export interface TemplateMatchRow {
  rowNumber: number; // 1-indexed Excel row
  templateName: string;
  existingValue: string;
  matchedResult: GradingResultData | null;
  matchKind: 'exact' | 'no_accent' | 'none';
  duplicateWarning: boolean;
  scoreToWrite: number | null;
}

export interface TemplateMatchPreview {
  rows: TemplateMatchRow[];
  unmatchedResults: GradingResultData[];
  matchedCount: number;
  blankCount: number;
  duplicateCount: number;
}

export function colNumberToLetter(col: number): string {
  let n = Math.max(1, Math.floor(col));
  let result = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    result = String.fromCharCode(65 + rem) + result;
    n = Math.floor((n - 1) / 26);
  }
  return result;
}

export function normalizeViNameExact(raw: string): string {
  return (raw || '')
    .normalize('NFC')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

export function normalizeViNameNoAccent(raw: string): string {
  return normalizeViNameExact(raw)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractCellText(cell: ExcelJS.Cell): string {
  const val = cell.value;
  if (val === null || val === undefined) return '';
  if (typeof val === 'string') return val.trim();
  if (typeof val === 'number' || typeof val === 'boolean') return String(val).trim();
  if (val instanceof Date) {
    const d = String(val.getDate()).padStart(2, '0');
    const m = String(val.getMonth() + 1).padStart(2, '0');
    return `${d}/${m}/${val.getFullYear()}`;
  }
  if (typeof val === 'object') {
    if ('richText' in val && Array.isArray(val.richText)) {
      return val.richText.map((part) => part.text || '').join('').trim();
    }
    if ('result' in val && val.result !== undefined && val.result !== null) {
      return String(val.result).trim();
    }
    if ('text' in val && typeof val.text === 'string') {
      return val.text.trim();
    }
  }
  return '';
}

function getStudentNameFromRow(
  row: ExcelJS.Row,
  nameCol: number,
  givenNameCol: number | null
): string {
  const primary = extractCellText(row.getCell(nameCol));
  if (givenNameCol && givenNameCol !== nameCol) {
    const given = extractCellText(row.getCell(givenNameCol));
    return `${primary} ${given}`.replace(/\s+/g, ' ').trim();
  }
  return primary.replace(/\s+/g, ' ').trim();
}

function isLikelyHeaderText(text: string): boolean {
  const norm = normalizeViNameNoAccent(text);
  if (!norm) return true;
  if (
    /^(ho va ten|ho ten|ho dem|ho va dem|ho|ten|ten hoc sinh|hoc sinh|stt|so tt|tt|ma hs|sbd|lop|ghi chu|tong|trung binh|tb|dtb|diem)$/.test(
      norm
    )
  ) {
    return true;
  }
  if (norm.includes('ho va ten') || norm.includes('danh sach') || norm.includes('bang diem')) {
    return true;
  }
  return false;
}

function isLikelySummaryRow(text: string): boolean {
  const norm = normalizeViNameNoAccent(text);
  if (!norm) return true;
  return /^(tong|tong cong|tong so|trung binh|binh quan|ti le|ty le|ghi chu|nguoi lap|giao vien|hieu truong|ky ten|truong|lop|si so)/.test(
    norm
  );
}

/**
 * Loads an uploaded Excel file into an ExcelJS Workbook.
 * For .xlsx files, preserves 100% of original formatting, borders, merged cells, and formulas.
 * For legacy .xls files, transparently converts to .xlsx via SheetJS first.
 */
export async function loadWorkbookFromBuffer(
  buffer: ArrayBuffer,
  fileName: string
): Promise<{ workbook: ExcelJS.Workbook; convertedFromXls: boolean }> {
  const lower = (fileName || '').toLowerCase();
  const workbook = new ExcelJS.Workbook();

  if (lower.endsWith('.xls') && !lower.endsWith('.xlsx')) {
    const legacyWb = XLSX.read(buffer.slice(0), { type: 'array' });
    const xlsxOut = XLSX.write(legacyWb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
    await workbook.xlsx.load(xlsxOut);
    return { workbook, convertedFromXls: true };
  }

  // Always copy the buffer slice because ExcelJS/JSZip may detach or mutate views
  await workbook.xlsx.load(buffer.slice(0));
  return { workbook, convertedFromXls: false };
}

function getColumnHeaderLabel(
  ws: ExcelJS.Worksheet,
  headerRow: number,
  col: number
): string {
  const main = extractCellText(ws.getRow(headerRow).getCell(col));
  const below = headerRow + 1 <= ws.rowCount ? extractCellText(ws.getRow(headerRow + 1).getCell(col)) : '';
  const above = headerRow > 1 ? extractCellText(ws.getRow(headerRow - 1).getCell(col)) : '';

  const parts: string[] = [];
  const mainNorm = normalizeViNameNoAccent(main);
  const aboveNorm = normalizeViNameNoAccent(above);
  const belowNorm = normalizeViNameNoAccent(below);

  // Include concise parent header when the current row is a sub-header (e.g., "Điểm" -> "CK")
  if (above && above.length <= 28 && aboveNorm !== mainNorm && !aboveNorm.includes('danh sach') && !aboveNorm.includes('truong') && !aboveNorm.includes('ubnd')) {
    parts.push(above);
  }
  if (main) {
    parts.push(main);
  } else if (below && isLikelyHeaderText(below)) {
    parts.push(below);
  } else if (below && below.length <= 24 && /^(tx|gk|ck|kt|dgtx|dggk|dgck|hk|tb|dtb)/i.test(belowNorm)) {
    parts.push(below);
  }

  const label = parts.join(' / ').replace(/\s+/g, ' ').trim();
  return label.slice(0, 48);
}

function detectHeaderRow(ws: ExcelJS.Worksheet): number {
  const maxScan = Math.min(20, ws.rowCount);
  let bestRow = 1;
  let bestScore = -1;

  for (let r = 1; r <= maxScan; r++) {
    const row = ws.getRow(r);
    let score = 0;
    const maxCol = Math.min(40, ws.columnCount || 20);
    for (let c = 1; c <= maxCol; c++) {
      const txt = normalizeViNameNoAccent(extractCellText(row.getCell(c)));
      if (!txt) continue;
      if (txt === 'ho va ten' || txt === 'ho ten' || txt === 'ten hoc sinh') score += 6;
      else if (txt.includes('ho va ten') || txt.includes('ho ten')) score += 5;
      else if (txt === 'ho dem' || txt === 'ho va dem' || txt === 'ten') score += 3;
      else if (txt === 'stt' || txt === 'tt' || txt === 'so tt') score += 3;
      else if (txt.includes('giua ky') || txt === 'gk' || txt === 'ddggk' || txt === 'dggk') score += 2;
      else if (txt.includes('cuoi ky') || txt === 'ck' || txt === 'ddgck' || txt === 'dgck') score += 2;
      else if (txt.includes('diem') || txt === 'lop' || txt.includes('ngay sinh')) score += 1;
    }
    // Prefer lower sub-header row slightly on ties so labels like "GK"/"CK" are picked cleanly
    if (score > bestScore || (score === bestScore && score >= 4 && r === bestRow + 1)) {
      bestScore = score;
      bestRow = r;
    }
  }
  return bestRow;
}

function detectColumns(
  ws: ExcelJS.Worksheet,
  headerRow: number,
  columns: TemplateColumnOption[]
): {
  nameCol: number;
  givenNameCol: number | null;
  midtermCol: number;
  finalCol: number;
} {
  let nameCol = 0;
  let givenNameCol: number | null = null;
  let hoDemCol = 0;
  let tenCol = 0;
  let midtermCol = 0;
  let finalCol = 0;

  for (const colOpt of columns) {
    const rawHeader = extractCellText(ws.getRow(headerRow).getCell(colOpt.col));
    const norm = normalizeViNameNoAccent(rawHeader);
    const fullNorm = normalizeViNameNoAccent(colOpt.label);

    // Detect combined full name column
    if (!nameCol && (norm === 'ho va ten' || norm === 'ho ten' || norm === 'ten hoc sinh' || norm.includes('ho va ten'))) {
      nameCol = colOpt.col;
    }
    // Detect split Họ đệm + Tên columns
    if (!hoDemCol && (norm === 'ho dem' || norm === 'ho va dem' || norm === 'ho')) {
      hoDemCol = colOpt.col;
    }
    if (!tenCol && (norm === 'ten' || norm === 'ten hs')) {
      tenCol = colOpt.col;
    }

    // Detect Midterm column (Giữa kỳ / GK / ĐĐGgk)
    if (
      !midtermCol &&
      (fullNorm.includes('giua ky') ||
        fullNorm.includes('giua ki') ||
        /\bgk\b/.test(fullNorm) ||
        fullNorm.includes('dggk') ||
        fullNorm.includes('ddggk') ||
        fullNorm.includes('ktgk'))
    ) {
      midtermCol = colOpt.col;
    }

    // Detect Final column (Cuối kỳ / CK / ĐĐGck)
    if (
      !finalCol &&
      (fullNorm.includes('cuoi ky') ||
        fullNorm.includes('cuoi ki') ||
        /\bck\b/.test(fullNorm) ||
        fullNorm.includes('dgck') ||
        fullNorm.includes('ddgck') ||
        fullNorm.includes('ktck'))
    ) {
      finalCol = colOpt.col;
    }
  }

  // Fallback for split Vietnamese names (e.g. Col B = Họ đệm, Col C = Tên)
  if (!nameCol && hoDemCol && tenCol) {
    nameCol = hoDemCol;
    givenNameCol = tenCol;
  } else if (!nameCol && tenCol) {
    nameCol = tenCol;
  } else if (!nameCol) {
    nameCol = columns.length >= 2 ? 2 : 1;
  }

  const maxCol = columns.length > 0 ? columns[columns.length - 1].col : 12;
  // Default to J (10) and K (11) when available, matching Vietnamese school gradebooks
  if (!midtermCol) {
    midtermCol = maxCol >= 10 ? 10 : Math.max(1, maxCol - 1);
  }
  if (!finalCol) {
    finalCol = maxCol >= 11 ? 11 : maxCol;
  }

  return { nameCol, givenNameCol, midtermCol, finalCol };
}

function detectDataStartRow(
  ws: ExcelJS.Worksheet,
  headerRow: number,
  nameCol: number,
  givenNameCol: number | null
): number {
  const maxCheck = Math.min(ws.rowCount, headerRow + 6);
  for (let r = headerRow + 1; r <= maxCheck; r++) {
    const name = getStudentNameFromRow(ws.getRow(r), nameCol, givenNameCol);
    if (name.length >= 2 && !isLikelyHeaderText(name) && !isLikelySummaryRow(name)) {
      return r;
    }
  }
  return Math.min(Math.max(1, ws.rowCount), headerRow + 1);
}

export async function inspectTemplateWorkbook(
  buffer: ArrayBuffer,
  fileName: string,
  preferredSheet?: string,
  preferredHeaderRow?: number
): Promise<InspectedTemplate> {
  const { workbook, convertedFromXls } = await loadWorkbookFromBuffer(buffer, fileName);
  const sheetNames = workbook.worksheets.map((ws) => ws.name);
  if (sheetNames.length === 0) {
    throw new Error('File Excel không có trang tính (sheet) nào.');
  }

  const sheetName =
    preferredSheet && sheetNames.includes(preferredSheet)
      ? preferredSheet
      : sheetNames[0];
  const ws = workbook.getWorksheet(sheetName)!;

  const headerRow =
    preferredHeaderRow && preferredHeaderRow >= 1 && preferredHeaderRow <= ws.rowCount
      ? preferredHeaderRow
      : detectHeaderRow(ws);

  const detectedMaxCol = Math.max(12, Math.min(60, ws.columnCount || 12));
  const columns: TemplateColumnOption[] = [];
  for (let c = 1; c <= detectedMaxCol; c++) {
    const letter = colNumberToLetter(c);
    const headerLabel = getColumnHeaderLabel(ws, headerRow, c);
    columns.push({
      col: c,
      letter,
      label: headerLabel ? `${letter} — ${headerLabel}` : `Cột ${letter}`,
    });
  }

  const detected = detectColumns(ws, headerRow, columns);
  const dataStartRow = detectDataStartRow(ws, headerRow, detected.nameCol, detected.givenNameCol);

  return {
    sheetNames,
    sheetName,
    headerRow,
    dataStartRow,
    columns,
    detectedNameCol: detected.nameCol,
    detectedGivenNameCol: detected.givenNameCol,
    detectedMidtermCol: detected.midtermCol,
    detectedFinalCol: detected.finalCol,
    rowCount: ws.rowCount,
    convertedFromXls,
  };
}

function pickScoreValue(result: GradingResultData, scoreType: ScoreValueType): number {
  if (scoreType === 'mcq') return Math.round(result.mcqScore * 100) / 100;
  if (scoreType === 'essay') return Math.round(result.essayScore * 100) / 100;
  if (scoreType === 'total_exact') return Math.round(result.totalScore * 100) / 100;
  return roundScoreOneDecimal(result.totalScore);
}

export async function buildTemplateMatchPreview(params: {
  buffer: ArrayBuffer;
  fileName: string;
  sheetName: string;
  dataStartRow: number;
  nameCol: number;
  givenNameCol: number | null;
  targetCol: number;
  scoreType: ScoreValueType;
  results: GradingResultData[];
}): Promise<TemplateMatchPreview> {
  const {
    buffer,
    fileName,
    sheetName,
    dataStartRow,
    nameCol,
    givenNameCol,
    targetCol,
    scoreType,
    results,
  } = params;

  const { workbook } = await loadWorkbookFromBuffer(buffer, fileName);
  const ws = workbook.getWorksheet(sheetName) || workbook.worksheets[0];
  if (!ws) {
    return {
      rows: [],
      unmatchedResults: [...results],
      matchedCount: 0,
      blankCount: 0,
      duplicateCount: 0,
    };
  }

  // Gather candidate student rows from template
  const rawRows: Array<{ rowNumber: number; templateName: string; existingValue: string }> = [];
  for (let r = Math.max(1, dataStartRow); r <= ws.rowCount; r++) {
    const row = ws.getRow(r);
    const name = getStudentNameFromRow(row, nameCol, givenNameCol);
    if (!name || name.length < 2) continue;
    if (isLikelySummaryRow(name)) continue;
    rawRows.push({
      rowNumber: r,
      templateName: name,
      existingValue: extractCellText(row.getCell(targetCol)),
    });
  }

  // Count duplicate normalized names in template so we warn teachers accurately
  const templateExactCounts = new Map<string, number>();
  for (const r of rawRows) {
    const k = normalizeViNameExact(r.templateName);
    templateExactCounts.set(k, (templateExactCounts.get(k) || 0) + 1);
  }

  // Build exact & accent-insensitive queues for unused results
  const usedIds = new Set<string>();
  const exactMap = new Map<string, GradingResultData[]>();
  const noAccentMap = new Map<string, GradingResultData[]>();

  for (const res of results) {
    const exactKey = normalizeViNameExact(res.studentName);
    if (exactKey) {
      const list = exactMap.get(exactKey) || [];
      list.push(res);
      exactMap.set(exactKey, list);
    }
    const noAccKey = normalizeViNameNoAccent(res.studentName);
    if (noAccKey) {
      const list = noAccentMap.get(noAccKey) || [];
      list.push(res);
      noAccentMap.set(noAccKey, list);
    }
  }

  const matchedRows: TemplateMatchRow[] = rawRows.map((r) => ({
    rowNumber: r.rowNumber,
    templateName: r.templateName,
    existingValue: r.existingValue,
    matchedResult: null,
    matchKind: 'none',
    duplicateWarning: (templateExactCounts.get(normalizeViNameExact(r.templateName)) || 0) > 1,
    scoreToWrite: null,
  }));

  // Pass 1: exact Vietnamese name match (with diacritics)
  for (const mr of matchedRows) {
    const exactKey = normalizeViNameExact(mr.templateName);
    const candidates = exactMap.get(exactKey);
    if (!candidates) continue;
    const picked = candidates.find((c) => !usedIds.has(c.id));
    if (picked) {
      usedIds.add(picked.id);
      mr.matchedResult = picked;
      mr.matchKind = 'exact';
      mr.scoreToWrite = pickScoreValue(picked, scoreType);
    }
  }

  // Pass 2: safe fallback accent-insensitive match (only if unambiguous single unused result)
  for (const mr of matchedRows) {
    if (mr.matchedResult) continue;
    const noAccKey = normalizeViNameNoAccent(mr.templateName);
    const candidates = (noAccentMap.get(noAccKey) || []).filter((c) => !usedIds.has(c.id));
    if (candidates.length === 1) {
      const picked = candidates[0];
      usedIds.add(picked.id);
      mr.matchedResult = picked;
      mr.matchKind = 'no_accent';
      mr.scoreToWrite = pickScoreValue(picked, scoreType);
    }
  }

  const unmatchedResults = results.filter((r) => !usedIds.has(r.id));
  const matchedCount = matchedRows.filter((r) => r.matchedResult !== null).length;
  const blankCount = matchedRows.length - matchedCount;
  const duplicateCount = matchedRows.filter((r) => r.duplicateWarning).length;

  return {
    rows: matchedRows,
    unmatchedResults,
    matchedCount,
    blankCount,
    duplicateCount,
  };
}

export async function exportFilledTemplateExcel(params: {
  buffer: ArrayBuffer;
  fileName: string;
  sheetName: string;
  targetCol: number;
  slotLabel: string;
  className: string;
  preview: TemplateMatchPreview;
}): Promise<{ downloadedName: string; writtenCount: number }> {
  const { buffer, fileName, sheetName, targetCol, slotLabel, className, preview } = params;
  const { workbook } = await loadWorkbookFromBuffer(buffer, fileName);
  const ws = workbook.getWorksheet(sheetName) || workbook.worksheets[0];
  if (!ws) {
    throw new Error('Không tìm thấy sheet để xuất dữ liệu.');
  }

  let writtenCount = 0;
  for (const row of preview.rows) {
    if (row.matchedResult === null || row.scoreToWrite === null) {
      // Leave unmatched student rows untouched / blank
      continue;
    }
    const cell = ws.getCell(row.rowNumber, targetCol);
    cell.value = row.scoreToWrite;
    writtenCount += 1;
  }

  const outBuffer = await workbook.xlsx.writeBuffer();
  const blob = new Blob([outBuffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });

  const baseName = fileName.replace(/\.(xlsx|xls)$/i, '').replace(/[^\p{L}\p{N}_-]+/gu, '_');
  const safeClass = className.replace(/[^\p{L}\p{N}_-]+/gu, '_');
  const colLetter = colNumberToLetter(targetCol);
  const dateStr = new Date().toISOString().slice(0, 10);
  const downloadedName = `${baseName || safeClass}_${slotLabel}_Cot${colLetter}_${dateStr}.xlsx`;

  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = downloadedName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);

  return { downloadedName, writtenCount };
}
