import { Camera, ClipboardList, FileSpreadsheet, LayoutDashboard, Download } from 'lucide-react';

export type AppTab = 'overview' | 'keys' | 'grade' | 'results';

interface TopNavProps {
  activeTab: AppTab;
  onChangeTab: (tab: AppTab) => void;
  onExportQuick: () => void;
  hasResults: boolean;
  userName: string;
  onSignOut: () => void;
}

const NAV_ITEMS: Array<{ id: AppTab; label: string; icon: typeof LayoutDashboard }> = [
  { id: 'overview', label: 'Tổng quan', icon: LayoutDashboard },
  { id: 'keys', label: 'Đáp án', icon: FileSpreadsheet },
  { id: 'grade', label: 'Chấm bài', icon: Camera },
  { id: 'results', label: 'Kết quả', icon: ClipboardList },
];

export function TopNav({
  activeTab,
  onChangeTab,
  onExportQuick,
  hasResults,
  userName,
  onSignOut,
}: TopNavProps) {
  return (
    <>
      {/* Desktop & Mobile Top Bar (follows 3-zone contract; mobile height = 52px) */}
      <header className="sticky top-0 z-30 bg-white/95 backdrop-blur-md border-b border-slate-200">
        <div className="max-w-7xl mx-auto px-4 md:px-6 h-[52px] md:h-16 flex items-center justify-between gap-8">
          <button
            type="button"
            onClick={() => onChangeTab('overview')}
            className="text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0 cursor-pointer"
          >
            ChấmBài
          </button>

          <nav className="hidden md:flex items-center gap-7" aria-label="Điều hướng chính">
            {NAV_ITEMS.map((item) => {
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onChangeTab(item.id)}
                  className={`relative py-2 text-sm font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                    active ? 'text-teal-700' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {item.label}
                  {active && (
                    <span className="absolute left-0 right-0 -bottom-[17px] h-[2px] bg-teal-700" />
                  )}
                </button>
              );
            })}
          </nav>

          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={hasResults ? onExportQuick : () => onChangeTab('grade')}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs md:text-sm font-medium text-white bg-teal-700 rounded-lg hover:bg-teal-800 transition-colors whitespace-nowrap shrink-0 min-h-[36px] md:min-h-[40px] cursor-pointer"
            >
              {hasResults ? (
                <>
                  <Download className="w-4 h-4" />
                  <span>Xuất Excel</span>
                </>
              ) : (
                <>
                  <Camera className="w-4 h-4" />
                  <span>Chấm ngay</span>
                </>
              )}
            </button>
            <button
              type="button"
              onClick={onSignOut}
              title={`Đăng xuất (${userName})`}
              className="hidden sm:inline-flex items-center text-xs font-medium text-slate-600 hover:text-slate-900 px-2.5 py-2 whitespace-nowrap shrink-0 cursor-pointer"
            >
              Đăng xuất
            </button>
          </div>
        </div>
      </header>

      {/* Mobile Bottom Tab Bar (height = 60px; 52+60 = 112px <= 15% of 812px viewport) */}
      <nav
        className="md:hidden fixed bottom-0 left-0 right-0 z-40 bg-white/95 backdrop-blur-md border-t border-slate-200 pb-safe"
        aria-label="Điều hướng di động"
      >
        <div className="grid grid-cols-4 h-[60px]">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onChangeTab(item.id)}
                className={`flex flex-col items-center justify-center gap-0.5 min-h-[44px] transition-colors cursor-pointer ${
                  active ? 'text-teal-700' : 'text-slate-500'
                }`}
              >
                <Icon className="w-5 h-5" strokeWidth={active ? 2.25 : 1.75} />
                <span className="text-[11px] font-medium leading-tight whitespace-nowrap">
                  {item.label}
                </span>
              </button>
            );
          })}
        </div>
      </nav>
    </>
  );
}
