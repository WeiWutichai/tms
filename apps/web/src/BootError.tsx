import { BOOT_CATALOGS } from './i18n/boot.gen';
import type { Lang } from './i18n/core';

/**
 * PLAN §11 ข้อ 4: โหลด chunk ของแอปไม่สำเร็จ (และ reload อัตโนมัติแล้วยังล้ม) — แสดงหน้าผิดพลาดเดิม (ErrorPage:
 * ข้อความ error.* + ปุ่ม "โหลดหน้าใหม่") แทนการค้างที่โครงหน้า · ใช้ได้โดยไม่ต้องมี @tms/ui/ชุดข้อความเต็ม (อยู่ใน chunk ที่โหลดไม่ได้)
 * หน้าตาเดียวกับ EmptyState variant="page" + Button secondary (class ใน src/boot.css)
 */
function lang(): Lang {
  try {
    const v = localStorage.getItem('tms.lang');
    if (v === 'en' || v === 'zh') return v;
  } catch {
    /* private mode */
  }
  return 'th';
}

export function BootError() {
  const l = lang();
  const t = (k: 'error.title' | 'error.desc' | 'error.reload') =>
    (BOOT_CATALOGS[l][k] ?? BOOT_CATALOGS.th[k] ?? k).replace('{requestId}', '—');
  const svg = {
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 2,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true,
  };
  return (
    <div className="tms-sk-center" data-testid="boot-error">
      <div className="tms-boot-err">
        {/* lucide triangle-alert */}
        <svg {...svg} width={40} height={40} style={{ color: '#C9CDC3' }}>
          <path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3" />
          <path d="M12 9v4" />
          <path d="M12 17h.01" />
        </svg>
        <span className="tms-boot-err__t">{t('error.title')}</span>
        <span className="tms-boot-err__d">{t('error.desc')}</span>
        <button
          type="button"
          className="tms-boot-err__btn"
          onClick={() => window.location.reload()}
        >
          {/* lucide refresh-cw */}
          <svg {...svg} width={16} height={16}>
            <path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8" />
            <path d="M21 3v5h-5" />
            <path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16" />
            <path d="M8 16H3v5" />
          </svg>
          {t('error.reload')}
        </button>
      </div>
    </div>
  );
}
