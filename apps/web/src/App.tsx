import { QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { RequireAuth } from './auth/RequireAuth';
import { queryClient } from './api';
import { I18nProvider } from './i18n';
import { BILLING_MANAGE, BILLING_VIEW, can, canAny, featureOf, isLocked, NAV, permOf } from './nav';
import { LockedPage, NoAccess, NotFound, NotReady } from './pages/Simple';
import { PrivateLinkLayout } from './public/privacyMeta';
import { AppShell, useMe } from './shell/AppShell';
import { PageBoundary } from './shell/PageBoundary';
import { ContentSkeleton, PlainSkeleton } from './shell/Skeleton';
import type { ReactNode } from 'react';
// PLAN §11 ข้อ 4: หน้าโหลดแยก chunk (React.lazy) — ห่อด้วย PageBoundary / Router ด้านล่าง
import {
  ApiKeysPage,
  BillingAccountPage,
  BillPage,
  CarrierDocsLinkPage,
  CarrierPayLinkPage,
  CarriersPage,
  CashAdvancesPage,
  ConsoleApp,
  CustomersPage,
  Dashboard,
  DesignSystem,
  DevImportPage,
  DoPage,
  DvirPage,
  ErpPage,
  ExceptionsPage,
  ExportPage,
  FleetDocsPage,
  ForgotPasswordPage,
  FuelPage,
  HoldPage,
  ImpersonatePage,
  IncidentsPage,
  InvitePage,
  LoginPage,
  OfferLinkPage,
  OrdersPage,
  PayPage,
  PlanningPage,
  PodLinkPage,
  ProductsPage,
  ProfilePage,
  RateCardsPage,
  ReportPage,
  ResetPasswordPage,
  RoutesPage,
  ServiceItemsPage,
  SettingsPage,
  SettlementLinkPage,
  SettlePage,
  SitesPage,
  SubPage,
  TankPage,
  DrivingScorePage,
  TrackingPage,
  TrackPage,
  TripsPage,
  VehicleProfilePage,
  VehiclesPage,
  VehicleTypesPage,
  WorkOrdersPage,
  VendorsPage,
  MaintenanceCalendarPage,
} from './lazyPages';

/** กันเข้าทาง URL ตรง — ไม่มีสิทธิ์ตามเมนู → หน้า "ไม่มีสิทธิ์" (API ยังตอบ 403 เองอีกชั้น) */
function Guard({ perm, path, children }: { perm?: string[]; path?: string; children: ReactNode }) {
  const me = useMe();
  // ระหว่างโหลด /v1/me — โครงเนื้อหาแทนพื้นที่ว่าง (PLAN §11 ข้อ 4)
  if (!me.data) return <ContentSkeleton />;
  if (!canAny(me.data.scopes, perm)) return <NoAccess role={me.data.user?.roles[0] ?? '—'} />;
  // ฟีเจอร์ไม่อยู่ในแพ็กเกจ → หน้า "ไม่รวมในแพ็กเกจ" (ST1-T18; PLT-076)
  // ฟีเจอร์ที่ปิดเพราะสถานะ tenant (ระงับ ฯลฯ) ไม่อยู่ใน locks → หน้าเปิดได้แต่ API ตอบ 403
  // TODO(P1-ST1-T05): banner สถานะ + หน้าที่เข้าได้ตอน suspended เป็นคนบอกผู้ใช้ — ไม่ใช่ 🔒
  const feature = path ? featureOf(path) : undefined;
  if (feature && isLocked(feature, me.data.locks))
    return (
      <LockedPage
        feature={feature}
        plan={me.data.plan.name}
        lock={me.data.locks[feature]}
        canManage={can(me.data.scopes, BILLING_MANAGE)}
      />
    );
  return <>{children}</>;
}

/** หน้านอก shell (login, ลิงก์สาธารณะ, Console) — fallback ไอคอน loader กลางจอ */
function Router({ children }: { children: ReactNode }) {
  return (
    <BrowserRouter>
      <PageBoundary fallback={<PlainSkeleton />}>{children}</PageBoundary>
    </BrowserRouter>
  );
}

/** หน้าที่ทำแล้ว (path → หน้า) — เมนูอื่นที่ยังไม่ทำแสดง "ยังไม่เปิดใช้" */
const READY: Record<string, () => ReactNode> = {
  '/plan': () => <PlanningPage />,
  '/trips': () => <TripsPage />,
  '/track': () => <TrackPage />,
  '/so': () => <OrdersPage />,
  '/so/hold': () => <HoldPage />,
  '/do': () => <DoPage />,
  '/sub': () => <SubPage />,
  '/bill': () => <BillPage />,
  '/pay': () => <PayPage />,
  '/settle': () => <SettlePage />,
  '/adv': () => <CashAdvancesPage />,
  '/fleet/fuel': () => <FuelPage />,
  '/erp': () => <ErpPage />,
  '/exceptions': () => <ExceptionsPage />,
  '/master/customers': () => <CustomersPage />,
  '/master/locations': () => <SitesPage />,
  '/master/routes': () => <RoutesPage />,
  '/master/products': () => <ProductsPage />,
  '/master/vehicle-types': () => <VehicleTypesPage />,
  '/master/accessorials': () => <ServiceItemsPage />,
  '/master/rate-cards': () => <RateCardsPage />,
  '/fleet/drivers': () => <CarriersPage />,
  '/fleet/vehicles': () => <VehiclesPage />,
  '/fleet/documents': () => <FleetDocsPage />,
  '/fleet/work-orders': () => <WorkOrdersPage />,
  '/fleet/maintenance': () => <MaintenanceCalendarPage />,
  '/master/vendors': () => <VendorsPage />,
  '/fleet/incidents': () => <IncidentsPage />,
  '/fleet/dvir': () => <DvirPage />,
  '/fleet/fuel-tank': () => <TankPage />,
  '/fleet/driving-score': () => <DrivingScorePage />,
  '/settings/api': () => <ApiKeysPage />,
  // P1-ST3-T03 (ปลายทางปุ่ม "เลือกแพ็กเกจ/ชำระเงิน" ของแถบสถานะ P1-ST1-T05 ด้วย)
  '/billing': () => <BillingAccountPage />,
};

function Inside() {
  const pending = NAV.flatMap((g) =>
    (g.kids ?? [])
      .filter(() => g.key !== 'fav')
      .filter((k) => k.key !== 'settings')
      .map((k) => ({ path: k.path.split('?')[0]!, page: k.page, stage: k.stage, perm: k.perm })),
  );
  const settingsPerm = NAV.find((g) => g.key === 'setg')?.kids?.[0]?.perm;
  return (
    <AppShell>
      {/* ระหว่างโหลด chunk ของหน้า: โครงเนื้อหาใน shell (sidebar คงอยู่) */}
      <PageBoundary fallback={<ContentSkeleton />}>
        <Routes>
          <Route path="/" element={<Dashboard />} />
          {/* ระบบดีไซน์ = หน้าทีมพัฒนา ไม่มีใน build จริง (PO 4 ธ.ค. 2569) */}
          {import.meta.env.DEV && <Route path="/design-system" element={<DesignSystem />} />}
          {/* ST1-T09 โปรไฟล์ของผู้ใช้เอง — ทุก role (API /v1/me/* ไม่ต้องมี scope) · PO 24 พ.ย. 2569 ประกอบจากโครงสร้างต้นแบบ */}
          <Route path="/profile" element={<ProfilePage />} />
          {import.meta.env.DEV && <Route path="/dev/import" element={<DevImportPage />} />}
          <Route
            path="/reports"
            element={
              <Guard perm={NAV.find((g) => g.key === 'report')?.perm} path="/reports">
                <ReportPage />
              </Guard>
            }
          />
          <Route
            path="/settings"
            element={
              <Guard perm={settingsPerm}>
                <SettingsPage />
              </Guard>
            }
          />
          {/* โปรไฟล์รถ (ST2-T07) — หน้าย่อยของทะเบียนรถ: สิทธิ์/แพ็กเกจเดียวกัน */}
          {/* P1-ST1-T02 ปลายทางของปุ่ม "อัปเกรด/ซื้อ Add-on/เทียบแพ็กเกจ" ในหน้าโมดูลที่ล็อก (`?plan=` / `?addon=`) → หน้าแพ็กเกจ (P1-ST3-T03) */}
          <Route
            path="/settings/billing"
            element={
              <Guard perm={[BILLING_VIEW]}>
                <BillingAccountPage />
              </Guard>
            }
          />
          {/* ST9-T10 ลิงก์ดาวน์โหลดไฟล์ส่งออกจากแจ้งเตือน — API ตรวจผู้สั่ง (export:run) เอง */}
          <Route path="/exports/:id" element={<ExportPage />} />
          <Route
            path="/fleet/vehicles/:id"
            element={
              <Guard perm={permOf('/fleet/vehicles')} path="/fleet/vehicles">
                <VehicleProfilePage />
              </Guard>
            }
          />
          {pending.map((p) => (
            <Route
              key={p.path}
              path={p.path}
              element={
                <Guard perm={p.perm} path={p.path}>
                  {READY[p.path]?.() ?? <NotReady page={p.page} stage={p.stage} />}
                </Guard>
              }
            />
          ))}
          <Route path="*" element={<NotFound />} />
        </Routes>
      </PageBoundary>
    </AppShell>
  );
}

export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <I18nProvider>
        <Router>
          <Routes>
            {/* P1-ST2-T01 landing `/home` โหลดเป็น bundle แยกใน main.tsx (LandingRoot) — ไม่อยู่ใน router ของแอป */}
            <Route path="/login" element={<LoginPage />} />
            <Route path="/forgot" element={<ForgotPasswordPage />} />
            {/* ST9-T13 R2 (L-01): หน้าที่มี token ใน URL — noindex + no-referrer */}
            <Route element={<PrivateLinkLayout />}>
              <Route path="/reset-password" element={<ResetPasswordPage />} />
              <Route path="/invite" element={<InvitePage />} />
              <Route path="/impersonate" element={<ImpersonatePage />} />
              {/* ลิงก์รถร่วมส่งเอกสาร (ST2-T21) — magic link ไม่ต้อง login */}
              <Route path="/link/carrier-docs/:token" element={<CarrierDocsLinkPage />} />
              {/* ลิงก์ข้อเสนองานของรถร่วม (ST3-T23) — รับ/ปฏิเสธโดยไม่ต้อง login */}
              <Route path="/link/offer/:token" element={<OfferLinkPage />} />
              <Route path="/link/pod/:token" element={<PodLinkPage />} />
              {/* รถร่วมตรวจใบสำคัญจ่าย (ST6-T05) — ยอมรับ/โต้แย้งรายการโดยไม่ต้อง login */}
              <Route path="/link/settlement/:token" element={<SettlementLinkPage />} />
              {/* ค่าเที่ยวของฉัน (ST6-T11) — รถร่วมดูเที่ยวที่จบ ยอด สถานะจ่าย โดยไม่ต้อง login */}
              <Route path="/link/carrier-pay/:token" element={<CarrierPayLinkPage />} />
            </Route>
            {/* หน้าติดตามของผู้รับ (ST4-T14) — ลิงก์ต่อ DO / ของลูกค้า ไม่ต้อง login (ใส่ meta เองใน TrackingPage) */}
            <Route path="/t/:token" element={<TrackingPage />} />
            {/* Platform Console (ST1-T24) — layout/login/token แยกจากแอปลูกค้า ไม่ผ่าน RequireAuth */}
            <Route path="/console/*" element={<ConsoleApp />} />
            <Route
              path="*"
              element={
                <RequireAuth>
                  <Inside />
                </RequireAuth>
              }
            />
          </Routes>
        </Router>
      </I18nProvider>
    </QueryClientProvider>
  );
}
