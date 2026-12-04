import { Icon } from '@tms/ui';
import { useI18n } from '../i18n';

/**
 * โครงหน้าระหว่างโหลด (PLAN §11 ข้อ 4) — class ใน src/boot.css (ชุดเดียวกับโครงใน index.html ก่อน JS ทำงาน)
 * ต้นแบบไม่มีสถานะนี้ → ประกอบจากค่าของต้นแบบ [DECISION — lead 5 ธ.ค. 2569, ย้อนได้; spec/12 §3]
 */

const bar = (w: string, kind?: 'title' | 'row') => (
  <span className={`tms-sk-bar${kind ? ` tms-sk-bar--${kind}` : ''}`} style={{ width: w }} />
);

/** เนื้อหาของหน้า (หัวหน้า + การ์ดรายการ) — fallback ของหน้าที่กำลังโหลด chunk หรือ /v1/me ภายใน shell */
export function ContentSkeleton() {
  const { t } = useI18n();
  return (
    <div
      className="tms-sk-content"
      role="progressbar"
      aria-busy="true"
      aria-label={t('shell.loading')}
      data-testid="page-skeleton"
    >
      <div className="tms-sk-title">
        {bar('220px', 'title')}
        {bar('360px')}
      </div>
      <div className="tms-sk-card">
        {bar('30%')}
        {['92%', '86%', '90%', '78%', '88%', '70%'].map((w, i) => (
          <span key={i}>{bar(w, 'row')}</span>
        ))}
      </div>
    </div>
  );
}

/** ทั้ง shell (sidebar + หัวหน้า + เนื้อหา) — ระหว่างตรวจ session (RequireAuth) ยังไม่รู้เมนู/บริษัท จึงเป็นแถบเทาทั้งหมด */
export function ShellSkeleton() {
  return (
    <div className="tms-sk-shell" data-testid="shell-skeleton">
      <aside className="tms-sk-side">
        <div className="tms-sk-side__card">
          <div className="tms-sk-side__co" />
          <div className="tms-sk-side__search" />
          <div className="tms-sk-side__items">
            {['60%', '72%', '54%', '66%', '48%', '70%', '58%', '62%'].map((w, i) => (
              <span key={i}>{bar(w)}</span>
            ))}
          </div>
        </div>
      </aside>
      <div className="tms-sk-body">
        <div className="tms-sk-head">{bar('180px')}</div>
        <main className="tms-sk-main">
          <ContentSkeleton />
        </main>
      </div>
    </div>
  );
}

/** หน้าไม่ใช่แอป (login, ลิงก์สาธารณะ, Console) ระหว่างโหลด chunk — ไอคอน loader ของต้นแบบกลางจอ (เหมือนใน index.html) */
export function PlainSkeleton() {
  const { t } = useI18n();
  return (
    <div
      className="tms-sk-center"
      role="progressbar"
      aria-busy="true"
      aria-label={t('shell.loading')}
      data-testid="plain-skeleton"
    >
      <Icon n="loader" s={24} />
    </div>
  );
}
