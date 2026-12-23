import * as XLSX from 'xlsx';
import {
  ClassGroupData,
  EssayKeyItem,
  ExamWithVersions,
  GradingResultData,
  McqKeyItem,
  SaKeyItem,
  TfKeyItem,
} from '../types';
import { classifyScore, formatWrongMcqCorrectKeys, roundScoreOneDecimal } from './gradingEngine';

export interface ParsedAnswerKeyWorkbook {
  title: string;
  subject: string;
  maxScore: number;
  versions: Array<{
    examCode: string;
    mcqItems: McqKeyItem[];
    tfItems: TfKeyItem[];
    saItems: SaKeyItem[];
    essayItems: EssayKeyItem[];
  }>;
  warnings: string[];
}

/**
 * Generates and downloads a standardized Vietnamese Excel answer key template
 * with 3 sheets: TracNghiem, TuLuan, and ThongTinDe.
 */
export function downloadSampleAnswerKeyExcel() {
  const wb = XLSX.utils.book_new();

  const infoRows = [
    ['TenDe', 'Kiểm tra giữa kỳ I - Toán 12 (Mẫu chuẩn)'],
    ['MonHoc', 'Toán'],
    ['TongDiem', 10],
    [''],
    ['HƯỚNG DẪN NHẬP ĐÁP ÁN', ''],
    ['1. Sheet TracNghiem', 'Cột Loai nhận: MCQ (4 lựa chọn A/B/C/D), TF (Đúng/Sai 4 ý dạng D,S,D,S), SA (Trả lời ngắn số/chữ).'],
    ['2. Sheet TuLuan', 'Nhập mã đề, mã câu (TL1, TL2...), yêu cầu ngắn gọn, đáp án mẫu, điểm tối đa và thang chấm chi tiết.'],
    ['3. Nhiều mã đề', 'Thêm các dòng với MaDe khác nhau (101, 102, 103, 104...).'],
    ['4. Tối ưu tốc độ & token', 'AI chỉ đọc đáp án trắc nghiệm (MCQ/TF/SA) bám theo đúng số câu để tránh lệch dòng; điểm được so sánh 0 token bằng code, tự luận do giáo viên tự nhập.'],
  ];
  const wsInfo = XLSX.utils.aoa_to_sheet(infoRows);
  wsInfo['!cols'] = [{ wch: 24 }, { wch: 80 }];
  XLSX.utils.book_append_sheet(wb, wsInfo, 'ThongTinDe');

  const mcqRows: Array<Record<string, string | number>> = [];
  const sampleMcq101 = ['A', 'C', 'B', 'D', 'A', 'B', 'C', 'D', 'B', 'A', 'C', 'D'];
  const sampleMcq102 = ['B', 'A', 'D', 'C', 'B', 'C', 'A', 'D', 'C', 'B', 'D', 'A'];
  const topics = ['Hàm số', 'Tích phân', 'Hình học', 'Xác suất', 'Logarit', 'Số phức'];

  sampleMcq101.forEach((ans, idx) => {
    mcqRows.push({
      MaDe: '101',
      Cau: idx + 1,
      Loai: 'MCQ',
      DapAn: ans,
      Diem: 0.25,
      ChuDe: topics[idx % topics.length],
    });
  });
  mcqRows.push(
    { MaDe: '101', Cau: 1, Loai: 'TF', DapAn: 'D,S,D,S', Diem: 1, ChuDe: 'Khảo sát hàm số' },
    { MaDe: '101', Cau: 2, Loai: 'TF', DapAn: 'S,D,D,S', Diem: 1, ChuDe: 'Vectơ không gian' },
    { MaDe: '101', Cau: 1, Loai: 'SA', DapAn: '12.5', Diem: 0.5, ChuDe: 'Thể tích khối' },
    { MaDe: '101', Cau: 2, Loai: 'SA', DapAn: '-3', Diem: 0.5, ChuDe: 'Phương trình' }
  );

  sampleMcq102.forEach((ans, idx) => {
    mcqRows.push({
      MaDe: '102',
      Cau: idx + 1,
      Loai: 'MCQ',
      DapAn: ans,
      Diem: 0.25,
      ChuDe: topics[idx % topics.length],
    });
  });
  mcqRows.push(
    { MaDe: '102', Cau: 1, Loai: 'TF', DapAn: 'D,D,S,S', Diem: 1, ChuDe: 'Khảo sát hàm số' },
    { MaDe: '102', Cau: 2, Loai: 'TF', DapAn: 'D,S,S,D', Diem: 1, ChuDe: 'Vectơ không gian' },
    { MaDe: '102', Cau: 1, Loai: 'SA', DapAn: '8', Diem: 0.5, ChuDe: 'Thể tích khối' },
    { MaDe: '102', Cau: 2, Loai: 'SA', DapAn: '4.5', Diem: 0.5, ChuDe: 'Phương trình' }
  );

  const wsMcq = XLSX.utils.json_to_sheet(mcqRows);
  wsMcq['!cols'] = [{ wch: 10 }, { wch: 8 }, { wch: 10 }, { wch: 14 }, { wch: 10 }, { wch: 24 }];
  XLSX.utils.book_append_sheet(wb, wsMcq, 'TracNghiem');

  const essayRows = [
    {
      MaDe: '101',
      Cau: 'TL1',
      NoiDung: 'Tìm giá trị cực đại của hàm số bậc 3',
      DapAnMau: 'Tính đạo hàm y\', giải y\'=0 tìm x=1, lập bảng biến thiên, kết luận y_CĐ = 4',
      DiemToiDa: 2,
      ThangCham: 'Đạo hàm đúng: 0.5đ; Tìm nghiệm: 0.5đ; Lập BBT: 0.5đ; Kết luận đúng: 0.5đ',
      ChuDe: 'Cực trị hàm số',
    },
    {
      MaDe: '101',
      Cau: 'TL2',
      NoiDung: 'Tính xác suất có điều kiện',
      DapAnMau: 'Xác định biến cố A, B và áp dụng công thức P(A|B) = 0.6',
      DiemToiDa: 2,
      ThangCham: 'Gọi đúng biến cố: 0.5đ; Viết đúng công thức: 0.5đ; Tính đúng kết quả: 1.0đ',
      ChuDe: 'Xác suất',
    },
    {
      MaDe: '102',
      Cau: 'TL1',
      NoiDung: 'Tìm giá trị cực tiểu của hàm số bậc 3',
      DapAnMau: 'Tính đạo hàm y\', giải y\'=0 tìm x=2, lập bảng biến thiên, kết luận y_CT = -1',
      DiemToiDa: 2,
      ThangCham: 'Đạo hàm đúng: 0.5đ; Tìm nghiệm: 0.5đ; Lập BBT: 0.5đ; Kết luận đúng: 0.5đ',
      ChuDe: 'Cực trị hàm số',
    },
    {
      MaDe: '102',
      Cau: 'TL2',
      NoiDung: 'Tính xác suất có điều kiện',
      DapAnMau: 'Xác định biến cố A, B và áp dụng công thức P(A|B) = 0.4',
      DiemToiDa: 2,
      ThangCham: 'Gọi đúng biến cố: 0.5đ; Viết đúng công thức: 0.5đ; Tính đúng kết quả: 1.0đ',
      ChuDe: 'Xác suất',
    },
  ];
  const wsEssay = XLSX.utils.json_to_sheet(essayRows);
  wsEssay['!cols'] = [
    { wch: 10 },
    { wch: 8 },
    { wch: 30 },
    { wch: 44 },
    { wch: 12 },
    { wch: 44 },
    { wch: 20 },
  ];
  XLSX.utils.book_append_sheet(wb, wsEssay, 'TuLuan');

  XLSX.writeFile(wb, 'Mau_Dap_An_ChamBai.xlsx');
}

function getField(row: Record<string, unknown>, candidates: string[]): string {
  const keys = Object.keys(row);
  for (const cand of candidates) {
    const found = keys.find(
      (k) =>
        k
          .trim()
          .toLowerCase()
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .replace(/đ/g, 'd')
          .replace(/[^a-z0-9]/g, '') === cand
    );
    if (found && row[found] !== undefined && row[found] !== null) {
      return String(row[found]).trim();
    }
  }
  return '';
}

function cleanCode(code: string): string {
  const c = (code || '101').trim().replace(/[^a-zA-Z0-9_-]/g, '');
  return (c || '101').slice(0, 24);
}

/**
 * Parses an uploaded Excel (.xlsx/.xls) or CSV answer key file into structured versions.
 */
export async function parseAnswerKeyFile(file: File): Promise<ParsedAnswerKeyWorkbook> {
  const buf = await file.arrayBuffer();
  const wb = XLSX.read(buf, { type: 'array' });
  const warnings: string[] = [];

  let title = file.name.replace(/\.(xlsx|xls|csv)$/i, '');
  let subject = 'Tổng hợp';
  let maxScore = 10;

  // Read optional info sheet
  const infoSheetName = wb.SheetNames.find((n) =>
    n.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').includes('thongtin')
  );
  if (infoSheetName) {
    const rows = XLSX.utils.sheet_to_json<(string | number)[]>(wb.Sheets[infoSheetName], { header: 1 });
    for (const r of rows) {
      const k = String(r[0] || '').trim().toLowerCase();
      const v = String(r[1] || '').trim();
      if (k === 'tende' && v) title = v;
      if (k === 'monhoc' && v) subject = v;
      if (k === 'tongdiem' && Number(v) > 0) maxScore = Number(v);
    }
  }

  const versionMap = new Map<
    string,
    {
      examCode: string;
      mcqItems: McqKeyItem[];
      tfItems: TfKeyItem[];
      saItems: SaKeyItem[];
      essayItems: EssayKeyItem[];
    }
  >();

  const ensureVersion = (code: string) => {
    const safe = cleanCode(code);
    if (!versionMap.has(safe)) {
      versionMap.set(safe, {
        examCode: safe,
        mcqItems: [],
        tfItems: [],
        saItems: [],
        essayItems: [],
      });
    }
    return versionMap.get(safe)!;
  };

  // Parse TracNghiem sheet (or first sheet fallback)
  const mcqSheetName =
    wb.SheetNames.find((n) => {
      const norm = n.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      return norm.includes('tracnghiem') || norm.includes('mcq') || norm.includes('dapan');
    }) || wb.SheetNames[0];

  if (mcqSheetName) {
    const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(wb.Sheets[mcqSheetName], { defval: '' });
    for (const row of rows) {
      const code = getField(row, ['made', 'code', 'examcode', 'ma']) || '101';
      const cauRaw = getField(row, ['cau', 'question', 'q', 'stt']);
      const ans = getField(row, ['dapan', 'answer', 'ans', 'key']);
      if (!cauRaw || !ans) continue;

      const kindRaw = (getField(row, ['loai', 'type', 'kind', 'phan']) || 'MCQ').toUpperCase();
      const diemRaw = Number(getField(row, ['diem', 'points', 'point', 'score']).replace(',', '.'));
      const topic = getField(row, ['chude', 'topic', 'skill', 'kienthuc']).slice(0, 60);
      const qNum = parseInt(cauRaw.replace(/[^0-9]/g, ''), 10);
      if (!Number.isFinite(qNum)) continue;

      const v = ensureVersion(code);
      if (kindRaw === 'TF' || kindRaw.includes('DUNG') || kindRaw.includes('ĐS')) {
        v.tfItems.push({
          q: qNum,
          answer: ans.toUpperCase(),
          points: diemRaw > 0 ? diemRaw : 1,
          topic: topic || 'Đúng/Sai',
        });
      } else if (kindRaw === 'SA' || kindRaw.includes('NGAN') || kindRaw.includes('TLN')) {
        v.saItems.push({
          q: qNum,
          answer: ans,
          points: diemRaw > 0 ? diemRaw : 0.5,
          topic: topic || 'Trả lời ngắn',
        });
      } else {
        v.mcqItems.push({
          q: qNum,
          answer: ans.toUpperCase().slice(0, 1),
          points: diemRaw > 0 ? diemRaw : 0.25,
          topic: topic || 'Trắc nghiệm',
        });
      }
    }
  }

  // Parse TuLuan sheet if present
  const essaySheetName = wb.SheetNames.find((n) => {
    const norm = n.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    return norm.includes('tuluan') || norm.includes('essay') || norm.includes('tl');
  });

  if (essaySheetName) {
    const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(wb.Sheets[essaySheetName], { defval: '' });
    for (const row of rows) {
      const code = getField(row, ['made', 'code', 'examcode']) || '101';
      const cau = getField(row, ['cau', 'question', 'q', 'macau']);
      const maxPtsRaw = Number(
        getField(row, ['diemtoida', 'diem', 'maxpoints', 'points']).replace(',', '.')
      );
      if (!cau) continue;

      const v = ensureVersion(code);
      v.essayItems.push({
        q: cau.toUpperCase().slice(0, 12),
        prompt: getField(row, ['noidung', 'prompt', 'debai', 'yeucau']).slice(0, 260),
        modelAnswer: getField(row, ['dapanmau', 'dapan', 'modelanswer', 'key']).slice(0, 400),
        maxPoints: maxPtsRaw > 0 ? maxPtsRaw : 1,
        rubric: getField(row, ['thangcham', 'rubric', 'bieudiem']).slice(0, 300),
        topic: getField(row, ['chude', 'topic', 'skill']).slice(0, 60) || 'Tự luận',
      });
    }
  }

  const versions = Array.from(versionMap.values());
  if (versions.length === 0) {
    warnings.push('Không tìm thấy dữ liệu đáp án hợp lệ trong file. Hãy kiểm tra tên cột theo file mẫu.');
  }

  for (const v of versions) {
    v.mcqItems.sort((a, b) => a.q - b.q);
    v.tfItems.sort((a, b) => a.q - b.q);
    v.saItems.sort((a, b) => a.q - b.q);
  }

  return {
    title: title.slice(0, 160),
    subject: subject.slice(0, 80),
    maxScore,
    versions: versions.slice(0, 12),
    warnings,
  };
}

/**
 * Exports a comprehensive 4-sheet Excel workbook synthesizing scores,
 * wrong questions per student, item difficulty statistics, and answer matrix.
 */
export function exportResultsToExcel(params: {
  exam: ExamWithVersions | null;
  classes: ClassGroupData[];
  results: GradingResultData[];
  fileNameSuffix: string;
}) {
  const { exam, classes, results, fileNameSuffix } = params;
  const classNameMap = new Map(classes.map((c) => [c.id, c.name]));

  const sorted = [...results].sort((a, b) => {
    const ca = classNameMap.get(a.classId) || '';
    const cb = classNameMap.get(b.classId) || '';
    if (ca !== cb) return ca.localeCompare(cb, 'vi');
    return a.studentName.localeCompare(b.studentName, 'vi');
  });

  const wb = XLSX.utils.book_new();

  // Sheet 1: Tổng hợp điểm & câu sai
  const summaryRows = sorted.map((r, i) => ({
    STT: i + 1,
    Lớp: classNameMap.get(r.classId) || '',
    'Họ và tên': r.studentName,
    SBD: r.studentCode,
    'Mã đề': r.examCode,
    'Điểm TN': r.mcqScore,
    'Điểm TL': r.essayScore,
    'Tổng điểm': r.totalScore,
    'Tổng làm tròn': roundScoreOneDecimal(r.totalScore),
    'Thang điểm': r.maxScore,
    'Số câu đúng': r.correctCount,
    'Số câu sai': r.wrongCount,
    'Danh sách câu sai': r.wrongList.join(', '),
    'Đáp án TN đúng': formatWrongMcqCorrectKeys(r),
    'Xếp loại': classifyScore(r.totalScore, r.maxScore),
    'Cần rà soát': r.needsReview ? 'Có' : 'Không',
    'Ghi chú': r.reviewNote,
  }));
  const wsSummary = XLSX.utils.json_to_sheet(summaryRows);
  wsSummary['!cols'] = [
    { wch: 6 },
    { wch: 10 },
    { wch: 24 },
    { wch: 12 },
    { wch: 8 },
    { wch: 10 },
    { wch: 10 },
    { wch: 11 },
    { wch: 14 },
    { wch: 11 },
    { wch: 12 },
    { wch: 11 },
    { wch: 30 },
    { wch: 34 },
    { wch: 12 },
    { wch: 12 },
    { wch: 28 },
  ];
  XLSX.utils.book_append_sheet(wb, wsSummary, 'TongHopDiem');

  // Sheet 2: Chi tiết từng câu sai
  const detailRows: Array<Record<string, string | number>> = [];
  for (const r of sorted) {
    const className = classNameMap.get(r.classId) || '';
    for (const wd of r.wrongDetails) {
      detailRows.push({
        Lớp: className,
        'Họ và tên': r.studentName,
        SBD: r.studentCode,
        'Mã đề': r.examCode,
        Câu: wd.q,
        Loại: wd.kind,
        'Chủ đề': wd.topic,
        'HS trả lời': wd.studentAns,
        'Đáp án đúng': wd.correctAns,
        'Điểm mất': wd.lostPoints,
      });
    }
  }
  const wsDetail = XLSX.utils.json_to_sheet(
    detailRows.length > 0 ? detailRows : [{ GhiChu: 'Không có câu sai nào.' }]
  );
  wsDetail['!cols'] = [
    { wch: 10 },
    { wch: 24 },
    { wch: 12 },
    { wch: 8 },
    { wch: 10 },
    { wch: 10 },
    { wch: 22 },
    { wch: 16 },
    { wch: 16 },
    { wch: 10 },
  ];
  XLSX.utils.book_append_sheet(wb, wsDetail, 'ChiTietCauSai');

  // Sheet 3: Thống kê theo câu hỏi (Item Analysis)
  const itemStats = new Map<
    string,
    { q: string; kind: string; topic: string; wrongCount: number; choices: Record<string, number> }
  >();
  for (const r of sorted) {
    for (const wd of r.wrongDetails) {
      const existing = itemStats.get(wd.q) || {
        q: wd.q,
        kind: wd.kind,
        topic: wd.topic,
        wrongCount: 0,
        choices: {},
      };
      existing.wrongCount += 1;
      const c = wd.studentAns || 'Trống';
      existing.choices[c] = (existing.choices[c] || 0) + 1;
      itemStats.set(wd.q, existing);
    }
  }
  const totalStudents = Math.max(1, sorted.length);
  const statRows = Array.from(itemStats.values())
    .sort((a, b) => b.wrongCount - a.wrongCount)
    .map((s) => {
      const topDistractor = Object.entries(s.choices).sort((a, b) => b[1] - a[1])[0];
      return {
        Câu: s.q,
        Loại: s.kind,
        'Chủ đề': s.topic,
        'Số HS sai': s.wrongCount,
        'Số HS đúng': Math.max(0, sorted.length - s.wrongCount),
        'Tỷ lệ sai (%)': Number(((s.wrongCount / totalStudents) * 100).toFixed(1)),
        'Đáp án sai phổ biến': topDistractor ? `${topDistractor[0]} (${topDistractor[1]} HS)` : '',
      };
    });
  const wsStats = XLSX.utils.json_to_sheet(
    statRows.length > 0 ? statRows : [{ GhiChu: 'Chưa có thống kê câu sai.' }]
  );
  wsStats['!cols'] = [{ wch: 10 }, { wch: 10 }, { wch: 24 }, { wch: 12 }, { wch: 12 }, { wch: 14 }, { wch: 24 }];
  XLSX.utils.book_append_sheet(wb, wsStats, 'ThongKeTheoCau');

  // Sheet 4: Ma trận đáp án
  const firstVersion = exam ? Object.values(exam.versions)[0] : undefined;
  if (firstVersion && (firstVersion.mcqItems.length > 0 || firstVersion.tfItems.length > 0 || firstVersion.saItems.length > 0)) {
    const matrixRows = sorted.map((r) => {
      const row: Record<string, string | number> = {
        Lớp: classNameMap.get(r.classId) || '',
        'Họ và tên': r.studentName,
        'Mã đề': r.examCode,
        'Điểm': r.totalScore,
      };
      const v = exam?.versions[r.examCode] || firstVersion;
      for (const m of v.mcqItems) {
        const sAns = r.studentAnswers[`M${m.q}`] || '';
        row[`C${m.q}`] = sAns === m.answer ? '✓' : sAns || '-';
      }
      for (const t of v.tfItems) {
        row[`ĐS${t.q}`] = r.studentAnswers[`T${t.q}`] || '-';
      }
      for (const s of v.saItems) {
        row[`TLN${s.q}`] = r.studentAnswers[`S${s.q}`] || '-';
      }
      return row;
    });
    const wsMatrix = XLSX.utils.json_to_sheet(matrixRows);
    XLSX.utils.book_append_sheet(wb, wsMatrix, 'MaTranDapAn');
  }

  const safeSuffix = fileNameSuffix.replace(/[^a-zA-Z0-9_-]/g, '_');
  const dateStr = new Date().toISOString().slice(0, 10);
  XLSX.writeFile(wb, `KetQua_CauSai_${safeSuffix}_${dateStr}.xlsx`);
}
