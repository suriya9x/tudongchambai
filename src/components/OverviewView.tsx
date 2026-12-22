import { useMemo, useState } from 'react';
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  CartesianGrid,
} from 'recharts';
import { Plus, Layers, ArrowRight, Trash2, Users } from 'lucide-react';
import { ClassGroupData, ExamWithVersions, GradingResultData } from '../types';
import { AppTab } from './TopNav';

interface OverviewViewProps {
  classes: ClassGroupData[];
  exams: ExamWithVersions[];
  results: GradingResultData[];
  selectedClassId: string;
  onSelectClass: (classId: string) => void;
  onCreateClass: (name: string, grade: string, targetCount: number) => Promise<void>;
  onBatchCreateClasses: (
    prefix: string,
    grade: string,
    count: number,
    targetCount: number
  ) => Promise<void>;
  onDeleteClass: (classId: string) => Promise<void>;
  onNavigate: (tab: AppTab) => void;
}

export function OverviewView({
  classes,
  exams,
  results,
  selectedClassId,
  onSelectClass,
  onCreateClass,
  onBatchCreateClasses,
  onDeleteClass,
  onNavigate,
}: OverviewViewProps) {
  const [showAddSingle, setShowAddSingle] = useState(false);
  const [showAddBatch, setShowAddBatch] = useState(false);
  const [className, setClassName] = useState('');
  const [grade, setGrade] = useState('Khối 12');
  const [targetCount, setTargetCount] = useState(50);
  const [batchPrefix, setBatchPrefix] = useState('12A');
  const [batchCount, setBatchCount] = useState(20);
  const [busy, setBusy] = useState(false);

  const totalGraded = useMemo(
    () => classes.reduce((acc, c) => acc + (c.gradedCount || 0), 0),
    [classes]
  );
  const totalCapacity = useMemo(
    () => classes.reduce((acc, c) => acc + (c.targetCount || 50), 0),
    [classes]
  );

  const selectedClass = classes.find((c) => c.id === selectedClassId);
  const classAvg = useMemo(() => {
    if (results.length === 0) return 0;
    return Math.round((results.reduce((s, r) => s + r.totalScore, 0) / results.length) * 100) / 100;
  }, [results]);

  const needReviewCount = useMemo(
    () => results.filter((r) => r.needsReview).length,
    [results]
  );

  // Score distribution buckets for active class results
  const scoreBuckets = useMemo(() => {
    const bins = [
      { range: '0 - <3', count: 0 },
      { range: '3 - <5', count: 0 },
      { range: '5 - <6.5', count: 0 },
      { range: '6.5 - <8', count: 0 },
      { range: '8 - 10', count: 0 },
    ];
    for (const r of results) {
      const normalized = r.maxScore > 0 ? (r.totalScore / r.maxScore) * 10 : r.totalScore;
      if (normalized < 3) bins[0].count += 1;
      else if (normalized < 5) bins[1].count += 1;
      else if (normalized < 6.5) bins[2].count += 1;
      else if (normalized < 8) bins[3].count += 1;
      else bins[4].count += 1;
    }
    return bins;
  }, [results]);

  // Top 8 most missed questions in active class
  const topWrong = useMemo(() => {
    const map = new Map<string, number>();
    for (const r of results) {
      for (const wd of r.wrongDetails) {
        map.set(wd.q, (map.get(wd.q) || 0) + 1);
      }
    }
    return Array.from(map.entries())
      .map(([q, count]) => ({ q, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 8);
  }, [results]);

  async function handleAddSingle(e: React.FormEvent) {
    e.preventDefault();
    if (!className.trim()) return;
    setBusy(true);
    try {
      await onCreateClass(className.trim(), grade.trim(), targetCount);
      setClassName('');
      setShowAddSingle(false);
    } finally {
      setBusy(false);
    }
  }

  async function handleAddBatch(e: React.FormEvent) {
    e.preventDefault();
    if (!batchPrefix.trim()) return;
    setBusy(true);
    try {
      await onBatchCreateClasses(batchPrefix.trim(), grade.trim(), batchCount, targetCount);
      setShowAddBatch(false);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-8">
      {/* Page Title Row */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">Tổng quan chấm thi</h1>
          <p className="text-sm text-slate-600 mt-1">
            {classes.length} lớp · {exams.length} bộ đáp án · Đã chấm {totalGraded}/{totalCapacity || 0} bài
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setShowAddBatch((v) => !v);
              setShowAddSingle(false);
            }}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors min-h-[40px] cursor-pointer"
          >
            <Layers className="w-4 h-4" />
            <span>Tạo hàng loạt (20 lớp)</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setShowAddSingle((v) => !v);
              setShowAddBatch(false);
            }}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-sm font-medium text-white bg-teal-700 rounded-lg hover:bg-teal-800 transition-colors min-h-[40px] cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>Thêm lớp</span>
          </button>
        </div>
      </div>

      {/* Inline Forms */}
      {showAddSingle && (
        <form
          onSubmit={handleAddSingle}
          className="bg-white border border-slate-200 rounded-xl p-5 grid grid-cols-1 sm:grid-cols-4 gap-4 items-end"
        >
          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-slate-700">Tên lớp</span>
            <input
              type="text"
              required
              placeholder="VD: 12A1"
              value={className}
              onChange={(e) => setClassName(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600"
            />
          </label>
          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-slate-700">Khối</span>
            <input
              type="text"
              value={grade}
              onChange={(e) => setGrade(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600"
            />
          </label>
          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-slate-700">Sĩ số dự kiến</span>
            <input
              type="number"
              min={1}
              max={200}
              value={targetCount}
              onChange={(e) => setTargetCount(Number(e.target.value) || 50)}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600 tabular-nums"
            />
          </label>
          <div className="flex gap-2">
            <button
              type="submit"
              disabled={busy}
              className="flex-1 px-4 py-2 text-sm font-medium text-white bg-teal-700 rounded-lg hover:bg-teal-800 disabled:opacity-60 min-h-[40px]"
            >
              {busy ? 'Đang lưu...' : 'Lưu lớp'}
            </button>
            <button
              type="button"
              onClick={() => setShowAddSingle(false)}
              className="px-3 py-2 text-sm text-slate-600 border border-slate-300 rounded-lg hover:bg-slate-50 min-h-[40px]"
            >
              Hủy
            </button>
          </div>
        </form>
      )}

      {showAddBatch && (
        <form
          onSubmit={handleAddBatch}
          className="bg-white border border-slate-200 rounded-xl p-5 grid grid-cols-1 sm:grid-cols-5 gap-4 items-end"
        >
          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-slate-700">Tiền tố tên lớp</span>
            <input
              type="text"
              required
              placeholder="VD: 12A"
              value={batchPrefix}
              onChange={(e) => setBatchPrefix(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600"
            />
          </label>
          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-slate-700">Số lượng lớp</span>
            <input
              type="number"
              min={1}
              max={25}
              value={batchCount}
              onChange={(e) => setBatchCount(Math.min(25, Math.max(1, Number(e.target.value) || 1)))}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600 tabular-nums"
            />
          </label>
          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-slate-700">Khối</span>
            <input
              type="text"
              value={grade}
              onChange={(e) => setGrade(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600"
            />
          </label>
          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-slate-700">Sĩ số/lớp</span>
            <input
              type="number"
              min={1}
              max={200}
              value={targetCount}
              onChange={(e) => setTargetCount(Number(e.target.value) || 50)}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600 tabular-nums"
            />
          </label>
          <div className="flex gap-2">
            <button
              type="submit"
              disabled={busy}
              className="flex-1 px-4 py-2 text-sm font-medium text-white bg-teal-700 rounded-lg hover:bg-teal-800 disabled:opacity-60 min-h-[40px]"
            >
              {busy ? 'Đang tạo...' : `Tạo ${batchCount} lớp`}
            </button>
          </div>
        </form>
      )}

      {/* Key Metrics Strip (Flat hairline dividers, no card clutter) */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5">
          <p className="text-xs font-medium text-slate-500">Tổng bài đã chấm</p>
          <p className="text-2xl font-bold text-slate-900 mt-1 tabular-nums">{totalGraded}</p>
          <p className="text-xs text-slate-500 mt-1">Trên {classes.length} lớp học</p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5">
          <p className="text-xs font-medium text-slate-500">
            Điểm TB {selectedClass ? `lớp ${selectedClass.name}` : 'hiện tại'}
          </p>
          <p className="text-2xl font-bold text-slate-900 mt-1 tabular-nums">
            {results.length > 0 ? classAvg.toFixed(2) : '—'}
          </p>
          <p className="text-xs text-slate-500 mt-1">{results.length} bài trong lớp đang chọn</p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5">
          <p className="text-xs font-medium text-slate-500">Cần rà soát</p>
          <p className={`text-2xl font-bold mt-1 tabular-nums ${needReviewCount > 0 ? 'text-amber-700' : 'text-slate-900'}`}>
            {needReviewCount}
          </p>
          <p className="text-xs text-slate-500 mt-1">Ảnh mờ hoặc thiếu tên/SBD</p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5">
          <p className="text-xs font-medium text-slate-500">Bộ đáp án sẵn sàng</p>
          <p className="text-2xl font-bold text-slate-900 mt-1 tabular-nums">{exams.length}</p>
          <button
            type="button"
            onClick={() => onNavigate('keys')}
            className="text-xs font-medium text-teal-700 hover:underline mt-1 inline-flex items-center gap-1 cursor-pointer"
          >
            <span>Quản lý đáp án</span>
            <ArrowRight className="w-3 h-3" />
          </button>
        </div>
      </div>

      {/* Charts for Selected Class */}
      {results.length > 0 && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <h2 className="text-base font-semibold text-slate-900 mb-1">
              Phổ điểm lớp {selectedClass?.name || ''}
            </h2>
            <p className="text-xs text-slate-500 mb-4">Quy đổi theo thang 10 điểm</p>
            <div className="h-56 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={scoreBuckets} margin={{ top: 8, right: 8, left: -20, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                  <XAxis dataKey="range" tick={{ fontSize: 12, fill: '#475569' }} />
                  <YAxis allowDecimals={false} tick={{ fontSize: 12, fill: '#475569' }} />
                  <Tooltip
                    formatter={(value: unknown) => [`${String(value)} học sinh`, 'Số lượng']}
                    contentStyle={{ borderRadius: 8, borderColor: '#cbd5e1', fontSize: 12 }}
                  />
                  <Bar dataKey="count" fill="#0f766e" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <h2 className="text-base font-semibold text-slate-900 mb-1">
              Câu sai nhiều nhất ({selectedClass?.name || ''})
            </h2>
            <p className="text-xs text-slate-500 mb-4">Số học sinh làm sai theo mã câu</p>
            {topWrong.length === 0 ? (
              <div className="h-56 flex items-center justify-center text-sm text-slate-500">
                Cả lớp làm đúng toàn bộ các câu hỏi.
              </div>
            ) : (
              <div className="h-56 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={topWrong} margin={{ top: 8, right: 8, left: -20, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                    <XAxis dataKey="q" tick={{ fontSize: 12, fill: '#475569' }} />
                    <YAxis allowDecimals={false} tick={{ fontSize: 12, fill: '#475569' }} />
                    <Tooltip
                      formatter={(value: unknown) => [`${String(value)} học sinh sai`, 'Số lượt sai']}
                      contentStyle={{ borderRadius: 8, borderColor: '#cbd5e1', fontSize: 12 }}
                    />
                    <Bar dataKey="count" fill="#be123c" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Class Grid */}
      <section className="space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-semibold text-slate-900">Danh sách lớp học</h2>
          {classes.length > 0 && (
            <span className="text-xs text-slate-500">Chọn lớp để xem điểm hoặc chụp chấm bài</span>
          )}
        </div>

        {classes.length === 0 ? (
          <div className="bg-white border border-dashed border-slate-300 rounded-xl p-10 text-center space-y-3">
            <Users className="w-8 h-8 text-slate-400 mx-auto" />
            <h3 className="text-base font-semibold text-slate-900">Chưa có lớp học nào</h3>
            <p className="text-sm text-slate-600 max-w-md mx-auto">
              Tạo nhanh một lớp hoặc nhấn nút tạo hàng loạt để khởi tạo sẵn 20 lớp (mỗi lớp 50 học sinh) chỉ trong một thao tác.
            </p>
            <div className="pt-2 flex flex-wrap justify-center gap-2">
              <button
                type="button"
                onClick={() => setShowAddBatch(true)}
                className="px-4 py-2.5 text-sm font-medium text-white bg-teal-700 rounded-lg hover:bg-teal-800 min-h-[44px] cursor-pointer"
              >
                Khởi tạo 20 lớp mẫu
              </button>
              <button
                type="button"
                onClick={() => setShowAddSingle(true)}
                className="px-4 py-2.5 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 min-h-[44px] cursor-pointer"
              >
                Thêm 1 lớp
              </button>
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3">
            {classes.map((cls) => {
              const active = cls.id === selectedClassId;
              const pct = Math.min(100, Math.round(((cls.gradedCount || 0) / Math.max(1, cls.targetCount)) * 100));
              return (
                <div
                  key={cls.id}
                  onClick={() => onSelectClass(cls.id)}
                  className={`group rounded-xl border p-4 cursor-pointer transition-colors ${
                    active
                      ? 'bg-teal-50/60 border-teal-600'
                      : 'bg-white border-slate-200 hover:border-slate-300'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="text-base font-semibold text-slate-900">{cls.name}</p>
                      <p className="text-xs text-slate-500">{cls.grade}</p>
                    </div>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onDeleteClass(cls.id);
                      }}
                      title="Xóa lớp"
                      className="p-1.5 text-slate-400 hover:text-rose-700 rounded-md opacity-80 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <div className="mt-4 space-y-1.5">
                    <div className="flex items-baseline justify-between text-xs">
                      <span className="text-slate-600 tabular-nums">
                        {cls.gradedCount}/{cls.targetCount} HS
                      </span>
                      <span className="font-mono font-medium text-slate-900 tabular-nums">
                        {cls.gradedCount > 0 ? cls.avgScore.toFixed(2) : '—'}
                      </span>
                    </div>
                    <div className="h-1.5 bg-slate-100 rounded-full overflow-hidden">
                      <div
                        className="h-full bg-teal-700 transition-all"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
