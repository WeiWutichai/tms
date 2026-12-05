import { lazy, type ComponentType } from 'react';

/**
 * PLAN §11 ข้อ 4: แยก chunk ต่อหน้า — เปิด URL ตรงโหลดเฉพาะหน้านั้น (เดิมทุกหน้าอยู่ใน chunk AppRoot ก้อนเดียว ~4.6 MB)
 * ชื่อ export เหมือนโมดูลเดิม App.tsx จึงใช้ JSX เดิมได้ · ผู้เรียกต้องห่อด้วย PageBoundary (fallback = shell/Skeleton)
 * — โหลด chunk ไม่สำเร็จ (เช่น deploy ใหม่แล้วไฟล์เก่าหาย) → reload 1 ครั้ง แล้ว ErrorPage ปุ่มโหลดใหม่
 */
/** `React.lazy` ของ named export (React.lazy รับเฉพาะ default export) */
function named<K extends string, C extends ComponentType<any>>(
  load: () => Promise<Record<K, C>>,
  key: K,
) {
  return lazy(() => load().then((m) => ({ default: m[key] })));
}

// หน้าในแอป (ภายใน AppShell)
export const DevImportPage = named(
  () => import('./features/imports/DevImportPage'),
  'DevImportPage',
);
export const SettingsPage = named(() => import('./features/settings/Settings'), 'SettingsPage');
export const ProfilePage = named(() => import('./features/profile/ProfilePage'), 'ProfilePage');
export const ApiKeysPage = named(() => import('./features/api-keys/ApiKeysPage'), 'ApiKeysPage');
export const CustomersPage = named(
  () => import('./features/customers/CustomersPage'),
  'CustomersPage',
);
export const ExceptionsPage = named(
  () => import('./features/exceptions/ExceptionsPage'),
  'ExceptionsPage',
);
export const HoldPage = named(() => import('./features/orders/HoldPage'), 'HoldPage');
export const OrdersPage = named(() => import('./features/orders/OrdersPage'), 'OrdersPage');
export const PlanningPage = named(() => import('./features/planning/PlanningPage'), 'PlanningPage');
export const TripsPage = named(() => import('./features/trips/TripsPage'), 'TripsPage');
// P2D-ST6-T05 ติดตามรถ (MapLibre โหลดแยกอีกชั้นเมื่อแผนที่ mount)
export const TrackPage = named(() => import('./features/track/TrackPage'), 'TrackPage');
export const DoPage = named(() => import('./features/delivery-orders/DoPage'), 'DoPage');
export const SitesPage = named(() => import('./features/sites/SitesPage'), 'SitesPage');
export const ProductsPage = named(() => import('./features/products/ProductsPage'), 'ProductsPage');
export const RoutesPage = named(() => import('./features/routes/RoutesPage'), 'RoutesPage');
export const BillPage = named(() => import('./features/billing/BillPage'), 'BillPage');
export const PayPage = named(() => import('./features/billing/PayPage'), 'PayPage');
export const BillingAccountPage = named(
  () => import('./features/billing-account/BillingAccountPage'),
  'BillingAccountPage',
);
export const ExportPage = named(() => import('./features/exports/ExportPage'), 'ExportPage');
export const RateCardsPage = named(
  () => import('./features/rate-cards/RateCardsPage'),
  'RateCardsPage',
);
export const ServiceItemsPage = named(
  () => import('./features/service-items/ServiceItemsPage'),
  'ServiceItemsPage',
);
export const VehicleTypesPage = named(
  () => import('./features/vehicle-types/VehicleTypesPage'),
  'VehicleTypesPage',
);
export const CarriersPage = named(() => import('./features/carriers/CarriersPage'), 'CarriersPage');
export const VehiclesPage = named(() => import('./features/vehicles/VehiclesPage'), 'VehiclesPage');
export const FleetDocsPage = named(
  () => import('./features/vehicles/FleetDocsPage'),
  'FleetDocsPage',
);
export const WorkOrdersPage = named(
  () => import('./features/work-orders/WorkOrdersPage'),
  'WorkOrdersPage',
);
export const VendorsPage = named(() => import('./features/vendors/VendorsPage'), 'VendorsPage');
export const MaintenanceCalendarPage = named(
  () => import('./features/maintenance/MaintenanceCalendarPage'),
  'MaintenanceCalendarPage',
);
export const IncidentsPage = named(
  () => import('./features/incidents/IncidentsPage'),
  'IncidentsPage',
);
export const DvirPage = named(() => import('./features/dvir/DvirPage'), 'DvirPage');
export const TankPage = named(() => import('./features/fuel-tank/TankPage'), 'TankPage');
// P2-FLEET-DSCORE คะแนนการขับขี่
export const DrivingScorePage = named(
  () => import('./features/driving-score/DrivingScorePage'),
  'DrivingScorePage',
);
export const VehicleProfilePage = named(
  () => import('./features/vehicles/VehicleProfilePage'),
  'VehicleProfilePage',
);
export const Dashboard = named(() => import('./pages/Dashboard'), 'Dashboard');
export const DesignSystem = named(() => import('./pages/DesignSystem'), 'DesignSystem');
export const SettlePage = named(() => import('./features/settlements/SettlePage'), 'SettlePage');
export const CashAdvancesPage = named(
  () => import('./features/cash-advances/CashAdvancesPage'),
  'CashAdvancesPage',
);
export const FuelPage = named(() => import('./features/fuel/FuelPage'), 'FuelPage');
export const SubPage = named(() => import('./features/sub/SubPage'), 'SubPage');
export const ErpPage = named(() => import('./features/erp/ErpPage'), 'ErpPage');
export const ReportPage = named(() => import('./features/reports/ReportPage'), 'ReportPage');

// หน้านอกแอป (ไม่ต้อง login / Console)
export const LoginPage = named(() => import('./public/Login'), 'LoginPage');
export const ForgotPasswordPage = named(() => import('./public/Password'), 'ForgotPasswordPage');
export const ResetPasswordPage = named(() => import('./public/Password'), 'ResetPasswordPage');
export const InvitePage = named(() => import('./public/Invite'), 'InvitePage');
export const ImpersonatePage = named(() => import('./public/Impersonate'), 'ImpersonatePage');
export const CarrierDocsLinkPage = named(
  () => import('./public/CarrierDocsLink'),
  'CarrierDocsLinkPage',
);
export const OfferLinkPage = named(() => import('./public/OfferLink'), 'OfferLinkPage');
export const PodLinkPage = named(() => import('./public/PodLink'), 'PodLinkPage');
export const SettlementLinkPage = named(
  () => import('./public/SettlementLink'),
  'SettlementLinkPage',
);
export const CarrierPayLinkPage = named(
  () => import('./public/CarrierPayLink'),
  'CarrierPayLinkPage',
);
export const TrackingPage = named(() => import('./public/Tracking'), 'TrackingPage');
export const ConsoleApp = named(() => import('./console/ConsoleApp'), 'ConsoleApp');
