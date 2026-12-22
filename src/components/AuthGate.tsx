import { useState } from 'react';
import { signInWithPopup } from 'firebase/auth';
import { Download, ArrowRight, FileSpreadsheet, Camera, Layers } from 'lucide-react';
import { auth, googleProvider } from '../lib/firebase';
import { downloadSampleAnswerKeyExcel } from '../lib/excelUtils';

const HERO_IMG = '/src/assets/images/hero_grading_desk_1797900493438.jpg';

export function AuthGate() {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  async function handleLogin() {
    setLoading(true);
    setError('');
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg.includes('popup-closed-by-user')) {
        setError('Bạn đã đóng cửa sổ đăng nhập.');
      } else {
        setError('Không thể đăng nhập bằng Google. Vui lòng thử lại.');
      }
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col">
      <header className="w-full max-w-6xl mx-auto px-6 py-5 flex items-center justify-between gap-8">
        <span className="text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0">
          ChấmBài
        </span>
        <button
          type="button"
          onClick={handleLogin}
          disabled={loading}
          className="px-4 py-2 text-sm font-medium text-white bg-teal-700 rounded-lg hover:bg-teal-800 transition-colors disabled:opacity-60 whitespace-nowrap shrink-0 min-h-[40px]"
        >
          {loading ? 'Đang đăng nhập...' : 'Đăng nhập Google'}
        </button>
      </header>

      <main className="flex-1 w-full max-w-6xl mx-auto px-6 pb-16 pt-6 lg:pt-12">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-12 items-stretch">
          <div className="lg:col-span-6 flex flex-col justify-center space-y-6">
            <h1 className="text-3xl sm:text-4xl lg:text-5xl font-bold tracking-tight text-slate-900 leading-[1.15] text-balance">
              Chấm nhanh trắc nghiệm từ ảnh chụp, tự nhập điểm tự luận và xuất Excel tổng hợp
            </h1>
            <p className="text-base text-slate-600 leading-relaxed max-w-xl">
              Nạp đáp án sẵn từ Excel, chụp ảnh bài làm ngay trên điện thoại hoặc tải lên hàng loạt 50 bài mỗi lớp. Hệ thống tự động nén ảnh, đọc đáp án tiết kiệm token, so sánh tức thì và xuất báo cáo tổng hợp câu sai ra Excel.
            </p>

            {error && (
              <div className="text-sm text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-4 py-2.5">
                {error}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-3 pt-2">
              <button
                type="button"
                onClick={handleLogin}
                disabled={loading}
                className="inline-flex items-center gap-2 px-5 py-3 text-sm font-semibold text-white bg-teal-700 rounded-lg hover:bg-teal-800 transition-colors disabled:opacity-60 min-h-[44px]"
              >
                <span>{loading ? 'Đang kết nối...' : 'Bắt đầu với Google'}</span>
                <ArrowRight className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={downloadSampleAnswerKeyExcel}
                className="inline-flex items-center gap-2 px-5 py-3 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-100 transition-colors min-h-[44px]"
              >
                <Download className="w-4 h-4" />
                <span>Tải file đáp án mẫu</span>
              </button>
            </div>
          </div>

          <div className="lg:col-span-6">
            <div className="relative h-full min-h-[260px] lg:min-h-[380px] rounded-xl overflow-hidden border border-slate-200 bg-slate-200">
              <img
                src={HERO_IMG}
                alt="Bàn làm việc giáo viên chấm phiếu trắc nghiệm bằng điện thoại"
                referrerPolicy="no-referrer"
                className="w-full h-full object-cover"
              />
            </div>
          </div>
        </div>

        <section className="mt-12 pt-10 border-t border-slate-200 grid grid-cols-1 md:grid-cols-3 gap-8">
          <div className="space-y-2">
            <FileSpreadsheet className="w-5 h-5 text-teal-700" />
            <h2 className="text-base font-semibold text-slate-900">Đáp án chuẩn 3 phần</h2>
            <p className="text-sm text-slate-600 leading-relaxed">
              Hỗ trợ file Excel gồm trắc nghiệm nhiều lựa chọn, Đúng/Sai 4 ý, trả lời ngắn và thang chấm tự luận cho nhiều mã đề cùng lúc.
            </p>
          </div>
          <div className="space-y-2">
            <Camera className="w-5 h-5 text-teal-700" />
            <h2 className="text-base font-semibold text-slate-900">Tối ưu dung lượng & token</h2>
            <p className="text-sm text-slate-600 leading-relaxed">
              Tự động thu gọn ảnh từ 5 MB xuống khoảng 120 KB trước khi gửi. Điểm trắc nghiệm do máy tính so khớp 100%, không tốn token AI.
            </p>
          </div>
          <div className="space-y-2">
            <Layers className="w-5 h-5 text-teal-700" />
            <h2 className="text-base font-semibold text-slate-900">Quản lý trọn vẹn 20 lớp</h2>
            <p className="text-sm text-slate-600 leading-relaxed">
              Lưu kết quả đồng bộ giữa điện thoại, máy tính bảng và máy tính. Xuất Excel 4 sheet gồm danh sách câu sai và thống kê độ khó từng câu.
            </p>
          </div>
        </section>
      </main>
    </div>
  );
}
