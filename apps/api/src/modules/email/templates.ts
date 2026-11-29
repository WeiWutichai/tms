/**
 * template อีเมล transactional (ST1-T03) — ไทย/อังกฤษ (D-11: จีนไม่บังคับ → ใช้อังกฤษ)
 * ทุกค่าที่แทนลงใน HTML ผ่าน escape เสมอ · ข้อความยึด design/prototype/TMS Signup (au.forgot)
 */
export type EmailLocale = 'th' | 'en';
export interface RenderedEmail {
  subject: string;
  text: string;
  html: string;
}

const esc = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );

/** โครง HTML เรียบ ๆ ที่ client อีเมลส่วนใหญ่แสดงได้ (inline style, ไม่มีรูป/สคริปต์) */
function layout(
  lang: EmailLocale,
  title: string,
  paras: string[],
  cta?: { href: string; label: string },
) {
  const body = paras.map((p) => `<p style="margin:0 0 12px">${esc(p)}</p>`).join('');
  const button = cta
    ? `<p style="margin:20px 0"><a href="${esc(cta.href)}" style="display:inline-block;padding:12px 22px;border-radius:999px;background:#2257C4;color:#FFFFFF;font-weight:600;text-decoration:none">${esc(cta.label)}</a></p><p style="margin:0 0 12px;font-size:12.5px;color:#59606B;word-break:break-all">${esc(cta.href)}</p>`
    : '';
  return `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><title>${esc(title)}</title></head><body style="margin:0;padding:24px;background:#F4F5F2;font-family:Sarabun,'Noto Sans Thai',Arial,sans-serif;color:#101418;font-size:15px;line-height:1.6"><div style="max-width:520px;margin:0 auto;background:#FFFFFF;border:1px solid #CDD1C8;border-radius:16px;padding:28px"><h1 style="margin:0 0 12px;font-size:20px;font-weight:600;color:#13213F">${esc(title)}</h1>${body}${button}</div></body></html>`;
}

/** ข้อความหลายบรรทัด → ย่อหน้าละบรรทัด (สรุปเตือนวันหมดอายุ ST2-T18) */
const paras = (body: string) => body.split('\n').filter((l) => l.trim() !== '');

/** P1-ST1-T03 ป้าย + คำอธิบายผลของแต่ละสถานะ (ป้ายไทยตรงกับ design/prototype/plans.js statuses) */
const STATUS_TH: Record<string, [string, string]> = {
  pending_verification: ['รอยืนยัน', 'ใช้งานแบบทดลองได้ระหว่างรอทีมงานตรวจข้อมูลบริษัท'],
  trialing: ['ทดลองใช้', 'ใช้งานได้ตามปกติจนถึงวันหมดทดลองใช้'],
  active: ['ใช้งาน', 'บัญชีกลับมาใช้งานได้ตามปกติแล้ว'],
  past_due: ['ค้างชำระ', 'กรุณาชำระค่าบริการเพื่อไม่ให้บัญชีเปลี่ยนเป็นอ่านอย่างเดียว'],
  read_only: [
    'อ่านอย่างเดียว',
    'สร้างงานใหม่หรือแก้ไขข้อมูลไม่ได้ ดูและส่งออกข้อมูลได้ตามปกติ ชำระค่าบริการเพื่อใช้งานต่อ',
  ],
  suspended: [
    'ระงับ',
    'ผู้ใช้ทุกคนเข้าระบบไม่ได้ชั่วคราว ข้อมูลยังอยู่ครบ ติดต่อทีมงาน TMS เพื่อใช้งานต่อ',
  ],
  cancelled: [
    'ยกเลิก',
    'บัญชีถูกยกเลิก ข้อมูลยังเก็บไว้ถึงวันที่กำหนดด้านล่าง ติดต่อทีมงาน TMS เพื่อขอข้อมูลคืนหรือกลับมาใช้งาน',
  ],
};
const STATUS_EN: Record<string, [string, string]> = {
  pending_verification: [
    'Pending verification',
    'You can use a limited trial while our team verifies your company.',
  ],
  trialing: ['Trial', 'You can use TMS as usual until your trial ends.'],
  active: ['Active', 'Your account is fully active again.'],
  past_due: [
    'Past due',
    'Please pay your subscription to keep your account from becoming read-only.',
  ],
  read_only: [
    'Read-only',
    'You cannot create or edit data. Viewing and exporting still work. Pay your subscription to continue.',
  ],
  suspended: [
    'Suspended',
    'Nobody in your company can sign in for now. Your data is kept. Contact the TMS team to continue.',
  ],
  cancelled: [
    'Cancelled',
    'Your account was cancelled. Your data is kept until the date below. Contact the TMS team to get your data back or to reactivate.',
  ],
};

export interface TemplateVars {
  /**
   * P1-ST1-T03 แจ้งเจ้าของบริษัทเมื่อสถานะบัญชีเปลี่ยน (spec/01 §1 ข้อ 6 "อีเมล", PLT-103) — `to` = รหัสสถานะ (lowercase)
   * reason ผ่าน safeName แล้ว · ไม่มียอดเงินในข้อความ
   */
  tenant_status_changed: {
    tenantName: string;
    to: string;
    reason: string;
    at: string;
    /** วันที่ลบข้อมูลตามกำหนด (cancelled) — วันที่จัดรูปแบบแล้ว */
    purgeDate?: string;
  };
  /** ST1-T24 แจ้ง owner ทุกครั้งที่ทีม Innovera เข้าใช้งานแทน (docs/04 A6) */
  impersonation_started: {
    tenantName: string;
    staffName: string;
    asUserName: string;
    reason: string;
    minutes: number;
    at: string;
  };
  /**
   * P1-ST4-T03 (PLT-060/109) แจ้ง owner ว่าจะย้ายไปราคาเวอร์ชันใหม่ — ราคาก่อน VAT จัดรูปแบบแล้ว (null = ตกลงราคา)
   * message = ข้อความจากทีม Innovera (ผ่าน safeName แล้ว)
   */
  plan_migration_scheduled: {
    tenantName: string;
    planName: string;
    fromVersion: number;
    toVersion: number;
    effectiveDate: string;
    /** จำนวนรถที่ใช้คำนวณยอดตัวอย่าง */
    vehicles: number;
    /** ยอดต่อเดือนก่อน VAT (จัดรูปแบบแล้ว) — null = ตกลงราคา */
    monthlyBefore: string | null;
    monthlyAfter: string | null;
    priceIncrease: boolean;
    /** สิทธิ์บางฟีเจอร์ลดลง — ห้ามบอกว่า "ไม่ต้องดำเนินการ" */
    entitlementsReduced: boolean;
    message?: string;
  };
  /** P1-ST4-T03 แจ้งยกเลิกการย้ายเวอร์ชันราคาที่เคยแจ้งไว้ */
  plan_migration_cancelled: {
    tenantName: string;
    planName: string;
    fromVersion: number;
    toVersion: number;
    effectiveDate: string;
  };
  /** P1-ST4-T05 (PLT-115 / PLT-103) แจ้ง owner เมื่อทีมผู้ให้บริการปิด/เปิด Open API ของบริษัท */
  api_access_changed: {
    tenantName: string;
    disabled: boolean;
    reason: string;
    at: string;
  };
  /**
   * P1-ST4-T02 (PLT-103) แจ้ง owner เมื่อทีมผู้ให้บริการเปลี่ยนแพ็กเกจ — `effective` = วันที่มีผล (แสดงผลแล้ว) ·
   * `nextPeriod` = มีผลรอบบิลถัดไป
   */
  plan_changed_by_platform: {
    tenantName: string;
    fromPlan: string;
    toPlan: string;
    nextPeriod: boolean;
    effective: string;
    reason: string;
  };
  /** P1-ST4-T02 (PLT-103) แจ้ง owner เมื่อทีมผู้ให้บริการขยายช่วงทดลองใช้ — trialEnds = วันหมดทดลองใหม่ (แสดงผลแล้ว) */
  trial_extended: {
    tenantName: string;
    days: number;
    trialEnds: string;
    reason: string;
  };
  /** ST1-T23 ช่องอีเมลของแจ้งเตือน — title/body render ตามภาษาผู้รับแล้ว; link = URL เต็มของเว็บ */
  notification: { title: string; body: string; link?: string };
  /** ST9-T19 alert ถึงทีม Innovera (เปิด/ปิด) — ค่าเป็นตัวเลข/รหัส sink/connector เท่านั้น ไม่มีข้อมูลลูกค้า */
  monitor_alert: {
    resolved: boolean;
    severity: 'critical' | 'warning';
    rule: string;
    label: string;
    subject: string | null;
    value: string;
    threshold: string;
    openedAt: string;
    resolvedAt?: string;
  };
  password_reset: { link: string; minutes: number };
  /** P1-ST2-T03 รหัสยืนยันการสมัคร (OtpChannel ทางอีเมล — จนกว่า X-04 SMS) · เนื้ออีเมลถูกลบหลังส่ง (outbox) */
  signup_otp: { code: string; minutes: number };
  /**
   * P1-ST2-T05 สมัครเสร็จ (ถึงเจ้าของบัญชี) — `pending` = รอทีมงานตรวจข้อมูลบริษัท (tenant pending_verification)
   * trialEnds = วันที่แสดงผลแล้ว (เวลาไทย) · link = หน้าเข้าสู่ระบบ
   */
  /** P1-ST2-T05 คำขอนัด demo จากหน้าสมัคร → ทีมขาย/support (อีเมลระบบ ไม่มี tenant) */
  signup_demo_request: {
    companyName: string;
    taxId: string;
    planName: string;
    applicantName: string;
    email: string;
    mobile: string;
    vehicles: number;
  };
  signup_completed: {
    companyName: string;
    planName: string;
    trialEnds: string;
    pending: boolean;
    link: string;
  };
  /**
   * คำถามค้าง #81 (PO 24 พ.ย. 2569) แจ้งเจ้าของบัญชีเมื่อถูกรีเซ็ต 2FA — โดยผู้ดูแลของบริษัท (`byStaff` false)
   * หรือทีม Innovera ผ่าน Console (`byStaff` true) · actorName ผ่าน safeName แล้ว
   */
  two_factor_reset: {
    tenantName: string;
    actorName: string;
    byStaff: boolean;
    reason: string;
    at: string;
    /** role/องค์กรบังคับ 2FA (D-78 / ST1-T17) → login ครั้งถัดไปต้องตั้งใหม่ · false = 2FA ปิดอยู่ เข้าด้วยรหัสผ่านได้ */
    mustEnroll: boolean;
  };
  /**
   * ST5-T21 เอกสารถึงลูกค้า (แนบ PDF) — ไม่ใส่ยอดเงินในเนื้ออีเมล (ยอดอยู่ใน PDF) · วันที่จัดรูปแบบตามที่ tenant ตั้งแล้ว
   * BILLING_NOTE = ไฟล์รวม "ใบวางบิล + ใบแจ้งหนี้" · INVOICE = ใบแจ้งหนี้ · PAYMENT_REMINDER = ใบแจ้งเตือนชำระ (แนบใบแจ้งหนี้)
   */
  customer_document: {
    kind: 'BILLING_NOTE' | 'INVOICE' | 'PAYMENT_REMINDER';
    issuerName: string;
    customerName: string;
    documentNo: string;
    invoiceNos: string[];
    dueDate: string | null;
    collectionDate: string | null;
    filename: string;
  };
  /** P1-ST4-T06 เชิญทีมงาน Innovera เข้า Platform Console (ตั้งรหัสผ่าน + 2FA ในหน้ารับคำเชิญ) · ชื่อผ่าน safeName แล้ว */
  platform_staff_invitation: { link: string; days: number; inviterName: string; role: string };
  user_invitation: {
    link: string;
    days: number;
    tenantName: string;
    inviterName: string;
    roles: string;
  };
  /**
   * P1-ST2-T06 คิวอนุมัติ: ทีมงานขอข้อมูลเพิ่มจากผู้สมัคร (PLT-105 — เหตุผล ≥ 10 ตัว) · ส่งถึง owner ของบริษัทที่รอยืนยัน
   * ผู้สมัครตอบโดยตอบกลับอีเมลนี้ (ยังไม่มีหน้าตอบในแอป — DECISION spec/12 §3)
   */
  signup_info_requested: { companyName: string; reason: string };
  /** P1-ST2-T06 PLT-107 แจ้ง owner ของบริษัทเดิมว่ามีคำขอเข้าร่วม (ตัดสินใน 3 วันทำการ ไม่ตอบ = ทีมงานตรวจแทน) · ชื่อผ่าน safeName แล้ว */
  join_request_owner: {
    companyName: string;
    applicantName: string;
    applicantEmail: string;
    dueDate: string;
    link: string;
  };
  /** P1-ST2-T06 ผลคำขอเข้าร่วมบริษัทเดิม ถึงผู้สมัคร (ปฏิเสธ / ขอข้อมูลเพิ่ม — อนุมัติ = อีเมลคำเชิญ `user_invitation`) */
  join_request_decision: {
    companyName: string;
    /** closed = ทีมงานปิดเรื่อง "ติดต่อเรา" (reason = ข้อความถึงผู้สมัคร ว่างได้) */
    outcome: 'rejected' | 'info_requested' | 'closed';
    reason: string;
  };
  /** P1-ST2-T06 อนุมัติการสมัคร — ถึงผู้สมัคร: วันหมดทดลอง + ข้อความจากทีมงาน (ไม่บังคับ — เหตุผลภายในไม่อยู่ในอีเมล) */
  signup_approved: { companyName: string; trialEnds: string; message: string | null; link: string };
  /** P1-ST2-T06 PLT-107 ทีมงานเพิ่มผู้ขอเข้าบริษัทเพราะ owner ไม่ตอบใน 3 วันทำการ — แจ้ง owner ทุกคน + วิธีปิดผู้ใช้ */
  join_request_added: {
    companyName: string;
    applicantName: string;
    applicantEmail: string;
    link: string;
  };
}
export type TemplateName = keyof TemplateVars;

type Renderer<K extends TemplateName> = (v: TemplateVars[K]) => RenderedEmail;

const TEMPLATES: { [K in TemplateName]: Record<EmailLocale, Renderer<K>> } = {
  tenant_status_changed: {
    th: (v) => {
      const [label, note] = STATUS_TH[v.to] ?? [v.to, ''];
      const title = `สถานะบัญชี ${v.tenantName}: ${label}`;
      const paras = [
        `สถานะบัญชีของ ${v.tenantName} เปลี่ยนเป็น "${label}" เมื่อ ${v.at}`,
        note,
        `เหตุผล: ${v.reason}`,
        ...(v.purgeDate ? [`ข้อมูลเก็บไว้ถึง ${v.purgeDate}`] : []),
      ].filter(Boolean);
      return {
        subject: `${title} — TMS`,
        text: `${title}\n\n${paras.join('\n\n')}\n`,
        html: layout('th', title, paras),
      };
    },
    en: (v) => {
      const [label, note] = STATUS_EN[v.to] ?? [v.to, ''];
      const title = `${v.tenantName} account status: ${label}`;
      const paras = [
        `The account status of ${v.tenantName} changed to "${label}" at ${v.at}.`,
        note,
        `Reason: ${v.reason}`,
        ...(v.purgeDate ? [`Your data is kept until ${v.purgeDate}.`] : []),
      ].filter(Boolean);
      return {
        subject: `${title} — TMS`,
        text: `${title}\n\n${paras.join('\n\n')}\n`,
        html: layout('en', title, paras),
      };
    },
  },
  customer_document: {
    th: (v) => {
      const title =
        v.kind === 'BILLING_NOTE'
          ? `ใบวางบิล ${v.documentNo}`
          : v.kind === 'INVOICE'
            ? `ใบแจ้งหนี้ ${v.documentNo}`
            : `แจ้งเตือนชำระ ใบแจ้งหนี้ ${v.documentNo}`;
      const paras = [
        `เรียน ${v.customerName}`,
        v.kind === 'BILLING_NOTE'
          ? `${v.issuerName} ขอส่งใบวางบิลเลขที่ ${v.documentNo} พร้อมใบแจ้งหนี้ ${v.invoiceNos.length} ฉบับ (${v.invoiceNos.join(', ')}) ตามไฟล์แนบ`
          : v.kind === 'INVOICE'
            ? `${v.issuerName} ขอส่งใบแจ้งหนี้เลขที่ ${v.documentNo} ตามไฟล์แนบ`
            : `${v.issuerName} ขอแจ้งเตือนการชำระเงินตามใบแจ้งหนี้เลขที่ ${v.documentNo} (แนบใบแจ้งหนี้)`,
        ...(v.collectionDate ? [`นัดรับเช็ค / โอนเงิน ภายในวันที่ ${v.collectionDate}`] : []),
        ...(v.dueDate ? [`ครบกำหนดชำระวันที่ ${v.dueDate}`] : []),
        v.kind === 'BILLING_NOTE'
          ? `ไฟล์แนบ ${v.filename} — หน้าแรกเป็นใบวางบิล ตามด้วยใบแจ้งหนี้ตามลำดับในใบวางบิล`
          : `ไฟล์แนบ ${v.filename}`,
        ...(v.kind === 'PAYMENT_REMINDER'
          ? ['หากท่านชำระเงินแล้ว ขออภัยและขอบคุณมา ณ ที่นี้']
          : []),
        `อีเมลนี้ส่งจากระบบอัตโนมัติ หากมีข้อสงสัยกรุณาติดต่อ ${v.issuerName}`,
      ];
      return {
        subject: `${title} — ${v.issuerName}`,
        text: `${title}\n\n${paras.join('\n\n')}\n`,
        html: layout('th', title, paras),
      };
    },
    en: (v) => {
      const title =
        v.kind === 'BILLING_NOTE'
          ? `Billing note ${v.documentNo}`
          : v.kind === 'INVOICE'
            ? `Invoice ${v.documentNo}`
            : `Payment reminder: invoice ${v.documentNo}`;
      const paras = [
        `Dear ${v.customerName}`,
        v.kind === 'BILLING_NOTE'
          ? `${v.issuerName} sends billing note ${v.documentNo} with ${v.invoiceNos.length} invoice(s) (${v.invoiceNos.join(', ')}) attached.`
          : v.kind === 'INVOICE'
            ? `${v.issuerName} sends invoice ${v.documentNo} attached.`
            : `${v.issuerName} reminds you of the payment for invoice ${v.documentNo} (attached).`,
        ...(v.collectionDate ? [`Cheque collection / transfer by ${v.collectionDate}`] : []),
        ...(v.dueDate ? [`Due date ${v.dueDate}`] : []),
        `Attachment: ${v.filename}`,
        ...(v.kind === 'PAYMENT_REMINDER'
          ? ['If you have already paid, thank you and please ignore this email.']
          : []),
        `This email was sent automatically. Please contact ${v.issuerName} with any questions.`,
      ];
      return {
        subject: `${title} — ${v.issuerName}`,
        text: `${title}\n\n${paras.join('\n\n')}\n`,
        html: layout('en', title, paras),
      };
    },
  },
  plan_migration_scheduled: {
    th: (v) => {
      const title = `แจ้งเปลี่ยนเวอร์ชันแพ็กเกจ ${v.planName}`;
      const amt = (p: string | null) => (p === null ? 'ตามที่ตกลงกับฝ่ายขาย' : `฿${p}`);
      const paras = [
        `บัญชี ${v.tenantName} จะย้ายจากแพ็กเกจ ${v.planName} เวอร์ชัน ${v.fromVersion} ไปเวอร์ชัน ${v.toVersion} ตั้งแต่ ${v.effectiveDate}`,
        `ยอดค่าบริการต่อเดือนก่อน VAT ที่ ${v.vehicles} คัน: เดิม ${amt(v.monthlyBefore)} · ใหม่ ${amt(v.monthlyAfter)}`,
        ...(v.priceIncrease ? ['ค่าบริการก่อนวันดังกล่าวยังเป็นราคาเดิม'] : []),
        ...(v.entitlementsReduced
          ? [
              'สิทธิ์การใช้งานบางรายการในแพ็กเกจจะลดลง ดูรายละเอียดได้ที่หน้าแพ็กเกจในแอป หรือติดต่อทีมงาน TMS',
            ]
          : []),
        ...(!v.priceIncrease && !v.entitlementsReduced
          ? ['ค่าบริการไม่สูงกว่าเดิมและสิทธิ์ไม่ลดลง ไม่ต้องดำเนินการใด ๆ']
          : []),
        ...(v.message ? [`ข้อความจากทีมงาน TMS: ${v.message}`] : []),
      ];
      return {
        subject: `${title} — TMS`,
        text: `${title}\n\n${paras.join('\n\n')}\n`,
        html: layout('th', title, paras),
      };
    },
    en: (v) => {
      const title = `${v.planName} plan version update`;
      const amt = (p: string | null) => (p === null ? 'as agreed with sales' : `THB ${p}`);
      const paras = [
        `${v.tenantName} will move from ${v.planName} version ${v.fromVersion} to version ${v.toVersion} on ${v.effectiveDate}.`,
        `Monthly fee excluding VAT for ${v.vehicles} vehicles: current ${amt(v.monthlyBefore)} · new ${amt(v.monthlyAfter)}.`,
        ...(v.priceIncrease ? ['Your current price applies until that date.'] : []),
        ...(v.entitlementsReduced
          ? [
              'Some plan entitlements will be reduced. See the plan page in the app or contact the TMS team.',
            ]
          : []),
        ...(!v.priceIncrease && !v.entitlementsReduced
          ? ['Your price is not higher and no entitlement is reduced — no action is needed.']
          : []),
        ...(v.message ? [`Message from the TMS team: ${v.message}`] : []),
      ];
      return {
        subject: `${title} — TMS`,
        text: `${title}\n\n${paras.join('\n\n')}\n`,
        html: layout('en', title, paras),
      };
    },
  },
  plan_migration_cancelled: {
    th: (v) => {
      const title = `ยกเลิกการเปลี่ยนเวอร์ชันแพ็กเกจ ${v.planName}`;
      const paras = [
        `การย้ายบัญชี ${v.tenantName} จากแพ็กเกจ ${v.planName} เวอร์ชัน ${v.fromVersion} ไปเวอร์ชัน ${v.toVersion} ที่แจ้งไว้ว่าจะมีผล ${v.effectiveDate} ถูกยกเลิกแล้ว`,
        'บัญชีของคุณยังใช้ราคาและสิทธิ์ของเวอร์ชันเดิมต่อไป ไม่ต้องดำเนินการใด ๆ',
      ];
      return {
        subject: `${title} — TMS`,
        text: `${title}\n\n${paras.join('\n\n')}\n`,
        html: layout('th', title, paras),
      };
    },
    en: (v) => {
      const title = `${v.planName} plan version update cancelled`;
      const paras = [
        `The move of ${v.tenantName} from ${v.planName} version ${v.fromVersion} to version ${v.toVersion}, announced for ${v.effectiveDate}, has been cancelled.`,
        'Your account keeps the current price and entitlements — no action is needed.',
      ];
      return {
        subject: `${title} — TMS`,
        text: `${title}\n\n${paras.join('\n\n')}\n`,
        html: layout('en', title, paras),
      };
    },
  },
  plan_changed_by_platform: {
    th: (v) => {
      const title = `เปลี่ยนแพ็กเกจของ ${v.tenantName} เป็น ${v.toPlan}`;
      const paras = [
        v.nextPeriod
          ? `ทีมผู้ให้บริการ TMS เปลี่ยนแพ็กเกจของบริษัทจาก ${v.fromPlan} เป็น ${v.toPlan} โดยมีผลตั้งแต่รอบบิลถัดไป (${v.effective}) — ระหว่างนี้ใช้งานตามแพ็กเกจเดิม`
          : `ทีมผู้ให้บริการ TMS เปลี่ยนแพ็กเกจของบริษัทจาก ${v.fromPlan} เป็น ${v.toPlan} มีผลทันทีเมื่อ ${v.effective}`,
        `เหตุผล: ${v.reason}`,
        'ดูรายละเอียดแพ็กเกจและค่าบริการได้ที่ ตั้งค่า → แพ็กเกจ · สอบถามได้ที่ทีมผู้ให้บริการ',
      ];
      return {
        subject: `${title} — TMS`,
        text: `${title}\n\n${paras.join('\n\n')}\n`,
        html: layout('th', title, paras),
      };
    },
    en: (v) => {
      const title = `${v.tenantName} plan changed to ${v.toPlan}`;
      const paras = [
        v.nextPeriod
          ? `The TMS team changed your company plan from ${v.fromPlan} to ${v.toPlan}, effective from the next billing period (${v.effective}). Your current plan applies until then.`
          : `The TMS team changed your company plan from ${v.fromPlan} to ${v.toPlan}, effective immediately at ${v.effective}.`,
        `Reason: ${v.reason}`,
        'See plan and billing details under Settings → Plan. Contact our team with any questions.',
      ];
      return {
        subject: `${title} — TMS`,
        text: `${title}\n\n${paras.join('\n\n')}\n`,
        html: layout('en', title, paras),
      };
    },
  },
  trial_extended: {
    th: (v) => {
      const title = `ขยายช่วงทดลองใช้ของ ${v.tenantName} อีก ${v.days} วัน`;
      const paras = [
        `ทีมผู้ให้บริการ TMS ขยายช่วงทดลองใช้ของบริษัทอีก ${v.days} วัน — ทดลองใช้ได้ถึง ${v.trialEnds}`,
        `เหตุผล: ${v.reason}`,
      ];
      return {
        subject: `${title} — TMS`,
        text: `${title}\n\n${paras.join('\n\n')}\n`,
        html: layout('th', title, paras),
      };
    },
    en: (v) => {
      const title = `${v.tenantName} trial extended by ${v.days} days`;
      const paras = [
        `The TMS team extended your company trial by ${v.days} days. Your trial now ends on ${v.trialEnds}.`,
        `Reason: ${v.reason}`,
      ];
      return {
        subject: `${title} — TMS`,
        text: `${title}\n\n${paras.join('\n\n')}\n`,
        html: layout('en', title, paras),
      };
    },
  },
  api_access_changed: {
    th: (v) => {
      const title = v.disabled
        ? `ปิดการใช้งาน API ของ ${v.tenantName} ชั่วคราว`
        : `เปิดการใช้งาน API ของ ${v.tenantName} อีกครั้ง`;
      const paras = v.disabled
        ? [
            `ทีมผู้ให้บริการ TMS ปิดการใช้งาน Open API ของบริษัทเมื่อ ${v.at} — ระบบที่เชื่อมด้วย API key จะได้รับข้อผิดพลาด 403 (api_disabled_by_platform) จนกว่าจะเปิดอีกครั้ง`,
            `เหตุผล: ${v.reason}`,
            'API key ทุกตัวยังอยู่ ไม่ต้องสร้างใหม่ · ผู้ใช้ยังเข้าใช้งาน TMS ผ่านหน้าเว็บได้ตามปกติ · สอบถามได้ที่ทีมผู้ให้บริการ',
          ]
        : [
            `ทีมผู้ให้บริการ TMS เปิดการใช้งาน Open API ของบริษัทอีกครั้งเมื่อ ${v.at} — API key เดิมใช้งานได้ทันที`,
            `เหตุผล: ${v.reason}`,
          ];
      return {
        subject: `${title} — TMS`,
        text: `${title}\n\n${paras.join('\n\n')}\n`,
        html: layout('th', title, paras),
      };
    },
    en: (v) => {
      const title = v.disabled
        ? `API access for ${v.tenantName} has been disabled`
        : `API access for ${v.tenantName} has been re-enabled`;
      const paras = v.disabled
        ? [
            `The TMS team disabled Open API access for your company at ${v.at}. Integrations using API keys will receive 403 (api_disabled_by_platform) until access is re-enabled.`,
            `Reason: ${v.reason}`,
            'Your API keys are kept and do not need to be re-created. Users can still sign in to TMS on the web. Contact our team with any questions.',
          ]
        : [
            `The TMS team re-enabled Open API access for your company at ${v.at}. Your existing API keys work again immediately.`,
            `Reason: ${v.reason}`,
          ];
      return {
        subject: `${title} — TMS`,
        text: `${title}\n\n${paras.join('\n\n')}\n`,
        html: layout('en', title, paras),
      };
    },
  },
  impersonation_started: {
    th: (v) => {
      const title = `ทีมงาน TMS เข้าใช้งานบัญชี ${v.tenantName}`;
      const paras = [
        `${v.staffName} จากทีมงาน TMS เริ่มเข้าใช้งานแทนในนาม ${v.asUserName} เมื่อ ${v.at} (อ่านอย่างเดียว ไม่เกิน ${v.minutes} นาที)`,
        `เหตุผล: ${v.reason}`,
        'ทุกการกระทำถูกบันทึกในประวัติการใช้งาน ถ้าคุณไม่ได้ติดต่อทีมงาน กรุณาแจ้งกลับทันที',
      ];
      return {
        subject: `${title} — TMS`,
        text: `${title}\n\n${paras.join('\n\n')}\n`,
        html: layout('th', title, paras),
      };
    },
    en: (v) => {
      const title = `TMS staff accessed ${v.tenantName}`;
      const paras = [
        `${v.staffName} from the TMS team started a read-only session as ${v.asUserName} at ${v.at} (up to ${v.minutes} minutes).`,
        `Reason: ${v.reason}`,
        'Every action is recorded in the audit log. If you did not contact our team, reply immediately.',
      ];
      return {
        subject: `${title} — TMS`,
        text: `${title}\n\n${paras.join('\n\n')}\n`,
        html: layout('en', title, paras),
      };
    },
  },
  notification: {
    th: ({ title, body, link }) => ({
      subject: `${title} — TMS`,
      text: `${title}\n\n${body}\n${link ? `\n${link}\n` : ''}`,
      html: layout(
        'th',
        title,
        paras(body),
        link ? { href: link, label: 'เปิดในระบบ' } : undefined,
      ),
    }),
    en: ({ title, body, link }) => ({
      subject: `${title} — TMS`,
      text: `${title}\n\n${body}\n${link ? `\n${link}\n` : ''}`,
      html: layout(
        'en',
        title,
        paras(body),
        link ? { href: link, label: 'Open in TMS' } : undefined,
      ),
    }),
  },
  monitor_alert: {
    th: (v) => {
      const sev = v.severity === 'critical' ? 'วิกฤต' : 'เตือน';
      const title = v.resolved
        ? `[ปิดแล้ว] ${v.label}${v.subject ? ` (${v.subject})` : ''}`
        : `[${sev}] ${v.label}${v.subject ? ` (${v.subject})` : ''}`;
      const paras = [
        `กฎ: ${v.rule}${v.subject ? ` · ${v.subject}` : ''}`,
        v.resolved
          ? `กลับเป็นปกติเมื่อ ${v.resolvedAt ?? '-'} (ค่าล่าสุด ${v.value} · เกณฑ์ ${v.threshold})`
          : `ค่าปัจจุบัน ${v.value} เกินเกณฑ์ ${v.threshold}`,
        `เริ่มเมื่อ ${v.openedAt}`,
        'ดูรายละเอียดได้ที่ GET /v1/platform/monitoring/alerts และ /v1/metrics',
      ];
      return {
        subject: `${title} — TMS monitoring`,
        text: `${title}\n\n${paras.join('\n\n')}\n`,
        html: layout('th', title, paras),
      };
    },
    en: (v) => {
      const title = `${v.resolved ? '[RESOLVED]' : `[${v.severity.toUpperCase()}]`} ${v.rule}${v.subject ? ` (${v.subject})` : ''}`;
      const paras = [
        v.resolved
          ? `Recovered at ${v.resolvedAt ?? '-'} (last value ${v.value} · threshold ${v.threshold})`
          : `Current value ${v.value} is above the threshold ${v.threshold}`,
        `Started at ${v.openedAt}`,
        'Details: GET /v1/platform/monitoring/alerts and /v1/metrics',
      ];
      return {
        subject: `${title} — TMS monitoring`,
        text: `${title}\n\n${paras.join('\n\n')}\n`,
        html: layout('en', title, paras),
      };
    },
  },
  platform_staff_invitation: {
    th: ({ link, days, inviterName, role }) => {
      const title = 'คำเชิญเข้าร่วมทีมงาน TMS Platform Console';
      const paras = [
        `${inviterName} เชิญคุณเข้าร่วมทีมงาน TMS Platform Console ในบทบาท ${role}`,
        `เปิดลิงก์ด้านล่างเพื่อตั้งรหัสผ่านและยืนยันตัวตน 2 ชั้น (2FA) ลิงก์ใช้ได้ ${days} วันและใช้ได้ครั้งเดียว`,
        'ถ้าคุณไม่รู้จักผู้เชิญ ไม่ต้องทำอะไร',
      ];
      return {
        subject: `${title} — TMS`,
        text: `${title}\n\n${paras.join('\n\n')}\n\n${link}\n`,
        html: layout('th', title, paras, { href: link, label: 'รับคำเชิญ' }),
      };
    },
    en: ({ link, days, inviterName, role }) => {
      const title = 'Invitation to the TMS Platform Console team';
      const paras = [
        `${inviterName} invited you to the TMS Platform Console team as ${role}.`,
        `Open the link below to set your password and two-factor authentication. The link works once and expires in ${days} days.`,
        'If you do not know the sender, ignore this email.',
      ];
      return {
        subject: `${title} — TMS`,
        text: `${title}\n\n${paras.join('\n\n')}\n\n${link}\n`,
        html: layout('en', title, paras, { href: link, label: 'Accept invitation' }),
      };
    },
  },
  user_invitation: {
    th: ({ link, days, tenantName, inviterName, roles }) => {
      const title = `คำเชิญเข้าร่วม ${tenantName}`;
      const paras = [
        `${inviterName} เชิญคุณเข้าใช้งานระบบบริหารงานขนส่งของ ${tenantName} ในบทบาท ${roles}`,
        `เปิดลิงก์ด้านล่างเพื่อรับคำเชิญ ลิงก์ใช้ได้ ${days} วันและใช้ได้ครั้งเดียว`,
        'ถ้าคุณไม่รู้จักผู้เชิญ ไม่ต้องทำอะไร',
      ];
      return {
        subject: `คำเชิญเข้าร่วม ${tenantName} — TMS`,
        text: `${title}\n\n${paras.join('\n\n')}\n\n${link}\n`,
        html: layout('th', title, paras, { href: link, label: 'รับคำเชิญ' }),
      };
    },
    en: ({ link, days, tenantName, inviterName, roles }) => {
      const title = `Invitation to join ${tenantName}`;
      const paras = [
        `${inviterName} invited you to the transport management system of ${tenantName} as ${roles}.`,
        `Open the link below to accept. The link works once and expires in ${days} days.`,
        'If you do not know the sender, ignore this email.',
      ];
      return {
        subject: `Invitation to join ${tenantName} — TMS`,
        text: `${title}\n\n${paras.join('\n\n')}\n\n${link}\n`,
        html: layout('en', title, paras, { href: link, label: 'Accept invitation' }),
      };
    },
  },
  two_factor_reset: {
    th: (v) => {
      const title = 'ยืนยันตัวตน 2 ชั้น (2FA) ของคุณถูกรีเซ็ต';
      const who = v.byStaff ? `${v.actorName} จากทีมงาน TMS` : v.actorName;
      const paras = [
        `${who} รีเซ็ตการยืนยันตัวตน 2 ชั้น (2FA) ของบัญชีคุณใน ${v.tenantName} เมื่อ ${v.at}`,
        `เหตุผล: ${v.reason}`,
        'แอปยืนยันตัวตนและรหัสสำรองเดิมใช้ไม่ได้แล้ว และทุกอุปกรณ์ถูกออกจากระบบ',
        v.mustEnroll
          ? 'เข้าสู่ระบบครั้งถัดไป ระบบจะให้ตั้ง 2FA ใหม่ก่อนใช้งาน'
          : 'ตอนนี้บัญชีของคุณไม่มี 2FA เข้าสู่ระบบด้วยรหัสผ่านได้ตามปกติ',
        'ถ้าคุณไม่ได้ขอ กรุณาแจ้งผู้ดูแลระบบของบริษัททันที',
      ];
      return {
        subject: `${title} — TMS`,
        text: `${title}\n\n${paras.join('\n\n')}\n`,
        html: layout('th', title, paras),
      };
    },
    en: (v) => {
      const title = 'Your two-factor authentication (2FA) was reset';
      const who = v.byStaff ? `${v.actorName} from the TMS team` : v.actorName;
      const paras = [
        `${who} reset two-factor authentication (2FA) for your account in ${v.tenantName} at ${v.at}.`,
        `Reason: ${v.reason}`,
        'Your old authenticator app and backup codes no longer work, and every device has been signed out.',
        v.mustEnroll
          ? 'The next time you sign in, you will be asked to set up 2FA again before continuing.'
          : 'Your account no longer has 2FA. You can sign in with your password as usual.',
        'If you did not ask for this, contact your company administrator immediately.',
      ];
      return {
        subject: `${title} — TMS`,
        text: `${title}\n\n${paras.join('\n\n')}\n`,
        html: layout('en', title, paras),
      };
    },
  },
  signup_otp: {
    th: ({ code, minutes }) => {
      const title = 'รหัสยืนยันการสมัคร';
      const paras = [
        `รหัสยืนยันการสมัคร TMS ของคุณคือ ${code}`,
        `รหัสใช้ได้ ${minutes} นาที อย่าบอกรหัสนี้กับผู้อื่น ทีมงานจะไม่ขอรหัสนี้จากคุณ`,
        'ถ้าคุณไม่ได้สมัคร ไม่ต้องทำอะไร',
      ];
      return {
        // ไม่ใส่รหัสในหัวเรื่อง — หัวเรื่องคงอยู่ใน email_outbox หลังส่ง และ LogTransport บันทึกหัวเรื่อง
        subject: 'รหัสยืนยันการสมัคร — TMS',
        text: `${title}\n\n${paras.join('\n\n')}\n`,
        html: layout('th', title, paras),
      };
    },
    en: ({ code, minutes }) => {
      const title = 'Your sign-up code';
      const paras = [
        `Your TMS sign-up code is ${code}`,
        `The code expires in ${minutes} minutes. Do not share it — our team will never ask for it.`,
        'If you did not sign up, ignore this email.',
      ];
      return {
        subject: 'Your sign-up code — TMS',
        text: `${title}\n\n${paras.join('\n\n')}\n`,
        html: layout('en', title, paras),
      };
    },
  },
  signup_demo_request: {
    th: (v) => {
      const title = `คำขอนัด demo — ${v.companyName}`;
      const paras = [
        `ผู้สมัครเลือกแพ็กเกจ${v.planName} (ตกลงราคา) และขอนัด demo — ติดต่อกลับภายใน 1 วันทำการ`,
        `บริษัท: ${v.companyName} · เลขผู้เสียภาษี ${v.taxId}`,
        `ผู้ติดต่อ: ${v.applicantName} · ${v.email} · ${v.mobile}`,
        `จำนวนรถโดยประมาณ: ${v.vehicles} คัน`,
      ];
      return {
        subject: `${title} — TMS`,
        text: `${title}\n\n${paras.join('\n\n')}\n`,
        html: layout('th', title, paras),
      };
    },
    en: (v) => {
      const title = `Demo request — ${v.companyName}`;
      const paras = [
        `A sign-up chose the ${v.planName} plan (contact sales) and asked for a demo — reply within 1 business day.`,
        `Company: ${v.companyName} · Tax ID ${v.taxId}`,
        `Contact: ${v.applicantName} · ${v.email} · ${v.mobile}`,
        `Approx. vehicles: ${v.vehicles}`,
      ];
      return {
        subject: `${title} — TMS`,
        text: `${title}\n\n${paras.join('\n\n')}\n`,
        html: layout('en', title, paras),
      };
    },
  },
  signup_completed: {
    th: (v) => {
      const title = v.pending ? 'เราได้รับข้อมูลการสมัครแล้ว' : 'พร้อมใช้งานแล้ว';
      const paras = v.pending
        ? [
            `ขอบคุณที่สมัครใช้งาน TMS สำหรับ ${v.companyName}`,
            'ทีมงานจะตรวจข้อมูลบริษัทและแจ้งผลทางอีเมลภายใน 1 วันทำการ ระหว่างนี้ยังไม่ต้องทำอะไรเพิ่ม',
            `ระหว่างรอ คุณเข้าสู่ระบบด้วยอีเมลและรหัสผ่านที่ตั้งไว้ได้ และใช้งานแบบทดลองได้บางส่วน ทดลองใช้แพ็กเกจ${v.planName}ถึง ${v.trialEnds}`,
          ]
        : [
            `${v.companyName} เริ่มทดลองใช้แพ็กเกจ${v.planName} ถึง ${v.trialEnds}`,
            'เข้าสู่ระบบด้วยอีเมลและรหัสผ่านที่ตั้งไว้ตอนสมัคร ไม่มีการตัดเงินระหว่างทดลองใช้',
          ];
      return {
        subject: `${title} — TMS`,
        text: `${title}\n\n${paras.join('\n\n')}\n\n${v.link}\n`,
        html: layout('th', title, paras, { href: v.link, label: 'เข้าใช้งาน TMS' }),
      };
    },
    en: (v) => {
      const title = v.pending ? 'We received your sign-up' : "You're all set";
      const paras = v.pending
        ? [
            `Thank you for signing up to TMS for ${v.companyName}.`,
            'Our team will review your company details and email you within 1 business day. Nothing else to do for now.',
            `Meanwhile you can sign in with the email and password you set and use a limited trial of the ${v.planName} plan until ${v.trialEnds}.`,
          ]
        : [
            `${v.companyName} is now on a ${v.planName} trial until ${v.trialEnds}.`,
            'Sign in with the email and password you set during sign-up. You will not be charged during the trial.',
          ];
      return {
        subject: `${title} — TMS`,
        text: `${title}\n\n${paras.join('\n\n')}\n\n${v.link}\n`,
        html: layout('en', title, paras, { href: v.link, label: 'Open TMS' }),
      };
    },
  },
  signup_info_requested: {
    th: (v) => {
      const title = 'ขอข้อมูลเพิ่มเติมเพื่อยืนยันบริษัท';
      const paras = [
        `ทีมงานกำลังตรวจข้อมูลการสมัครของ ${v.companyName} และต้องการข้อมูลเพิ่มเติม`,
        `รายละเอียด: ${v.reason}`,
        'กรุณาตอบกลับอีเมลนี้พร้อมข้อมูลหรือเอกสารที่ขอ ทีมงานจะตรวจต่อและแจ้งผลทางอีเมล',
      ];
      return {
        subject: `${title} — TMS`,
        text: `${title}\n\n${paras.join('\n\n')}\n`,
        html: layout('th', title, paras),
      };
    },
    en: (v) => {
      const title = 'More information needed to verify your company';
      const paras = [
        `Our team is reviewing the sign-up for ${v.companyName} and needs more information.`,
        `Details: ${v.reason}`,
        'Please reply to this email with the requested information or documents. We will continue the review and email you the result.',
      ];
      return {
        subject: `${title} — TMS`,
        text: `${title}\n\n${paras.join('\n\n')}\n`,
        html: layout('en', title, paras),
      };
    },
  },
  join_request_owner: {
    th: (v) => {
      const title = `คำขอเข้าร่วม ${v.companyName}`;
      const paras = [
        `${v.applicantName} (${v.applicantEmail}) ขอเข้าร่วม ${v.companyName} ใน TMS`,
        'ถ้ารู้จักผู้ขอ ให้เชิญเข้าบริษัทพร้อมเลือกบทบาทจากหน้าตั้งค่า → ผู้ใช้และสิทธิ์ ถ้าไม่รู้จักให้ปฏิเสธพร้อมเหตุผล',
        `ถ้าไม่ตัดสินภายใน ${v.dueDate} ทีมงาน TMS จะตรวจคำขอนี้แทน`,
      ];
      return {
        subject: `${title} — TMS`,
        text: `${title}\n\n${paras.join('\n\n')}\n\n${v.link}\n`,
        html: layout('th', title, paras, { href: v.link, label: 'ดูคำขอ' }),
      };
    },
    en: (v) => {
      const title = `Request to join ${v.companyName}`;
      const paras = [
        `${v.applicantName} (${v.applicantEmail}) asked to join ${v.companyName} on TMS.`,
        'If you know this person, invite them with a role from Settings → Users and permissions. Otherwise decline with a reason.',
        `If no decision is made by ${v.dueDate}, the TMS team will review the request.`,
      ];
      return {
        subject: `${title} — TMS`,
        text: `${title}\n\n${paras.join('\n\n')}\n\n${v.link}\n`,
        html: layout('en', title, paras, { href: v.link, label: 'View request' }),
      };
    },
  },
  join_request_decision: {
    th: (v) => {
      const title =
        v.outcome === 'closed'
          ? `ทีมงานตรวจเรื่องที่คุณติดต่อเกี่ยวกับ ${v.companyName} แล้ว`
          : v.outcome === 'rejected'
            ? `คำขอเข้าร่วม ${v.companyName} ไม่ได้รับอนุมัติ`
            : `ขอข้อมูลเพิ่มเติมสำหรับคำขอเข้าร่วม ${v.companyName}`;
      const paras =
        v.outcome === 'closed'
          ? [
              ...(v.reason ? [v.reason] : []),
              'ถ้ายังต้องการเข้าใช้งาน ให้ติดต่อผู้ดูแลระบบของบริษัท หรือตอบกลับอีเมลนี้',
            ]
          : v.outcome === 'rejected'
            ? [`เหตุผล: ${v.reason}`, 'ถ้าคิดว่าข้อมูลไม่ถูกต้อง ตอบกลับอีเมลนี้เพื่อติดต่อทีมงาน']
            : [
                `รายละเอียด: ${v.reason}`,
                'กรุณาตอบกลับอีเมลนี้พร้อมข้อมูลที่ขอ ทีมงานจะตรวจต่อและแจ้งผลทางอีเมล',
              ];
      return {
        subject: `${title} — TMS`,
        text: `${title}\n\n${paras.join('\n\n')}\n`,
        html: layout('th', title, paras),
      };
    },
    en: (v) => {
      const title =
        v.outcome === 'closed'
          ? `We have reviewed your enquiry about ${v.companyName}`
          : v.outcome === 'rejected'
            ? `Your request to join ${v.companyName} was declined`
            : `More information needed for your request to join ${v.companyName}`;
      const paras =
        v.outcome === 'closed'
          ? [
              ...(v.reason ? [v.reason] : []),
              "If you still need access, contact your company's administrator or reply to this email.",
            ]
          : v.outcome === 'rejected'
            ? [
                `Reason: ${v.reason}`,
                'If you think this is a mistake, reply to this email to contact our team.',
              ]
            : [
                `Details: ${v.reason}`,
                'Please reply to this email with the requested information. We will continue the review and email you the result.',
              ];
      return {
        subject: `${title} — TMS`,
        text: `${title}\n\n${paras.join('\n\n')}\n`,
        html: layout('en', title, paras),
      };
    },
  },
  signup_approved: {
    th: (v) => {
      const title = 'ยืนยันบริษัทแล้ว พร้อมใช้งาน';
      const paras = [
        `ทีมงานตรวจข้อมูลของ ${v.companyName} แล้ว ใช้งานแบบทดลองได้เต็มรูปแบบ ถึง ${v.trialEnds}`,
        ...(v.message ? [v.message] : []),
        'เข้าสู่ระบบด้วยอีเมลและรหัสผ่านที่ตั้งไว้ตอนสมัคร',
      ];
      return {
        subject: `${title} — TMS`,
        text: `${title}\n\n${paras.join('\n\n')}\n\n${v.link}\n`,
        html: layout('th', title, paras, { href: v.link, label: 'เข้าใช้งาน TMS' }),
      };
    },
    en: (v) => {
      const title = 'Your company is verified';
      const paras = [
        `We have verified ${v.companyName}. Your full trial runs until ${v.trialEnds}.`,
        ...(v.message ? [v.message] : []),
        'Sign in with the email and password you set during sign-up.',
      ];
      return {
        subject: `${title} — TMS`,
        text: `${title}\n\n${paras.join('\n\n')}\n\n${v.link}\n`,
        html: layout('en', title, paras, { href: v.link, label: 'Open TMS' }),
      };
    },
  },
  join_request_added: {
    th: (v) => {
      const title = `ทีมงาน TMS เพิ่มผู้ใช้เข้า ${v.companyName}`;
      const paras = [
        `${v.applicantName} (${v.applicantEmail}) ขอเข้าร่วม ${v.companyName} และไม่มีผู้ดูแลระบบตัดสินภายใน 3 วันทำการ ทีมงานตรวจแล้วจึงส่งคำเชิญในบทบาท "ดูอย่างเดียว"`,
        'ถ้าไม่รู้จักผู้ใช้นี้ ให้เพิกถอนคำเชิญหรือระงับผู้ใช้ได้ที่ ตั้งค่า → ผู้ใช้และสิทธิ์ (เมนู ⋮ ของแถวผู้ใช้)',
      ];
      return {
        subject: `${title} — TMS`,
        text: `${title}\n\n${paras.join('\n\n')}\n\n${v.link}\n`,
        html: layout('th', title, paras, { href: v.link, label: 'ดูผู้ใช้' }),
      };
    },
    en: (v) => {
      const title = `The TMS team added a user to ${v.companyName}`;
      const paras = [
        `${v.applicantName} (${v.applicantEmail}) asked to join ${v.companyName} and no administrator decided within 3 business days. Our team reviewed the request and sent an invitation with the Viewer role.`,
        'If you do not know this person, revoke the invitation or suspend the user in Settings → Users and permissions (⋮ menu on the user row).',
      ];
      return {
        subject: `${title} — TMS`,
        text: `${title}\n\n${paras.join('\n\n')}\n\n${v.link}\n`,
        html: layout('en', title, paras, { href: v.link, label: 'View users' }),
      };
    },
  },
  password_reset: {
    th: ({ link, minutes }) => {
      const title = 'ตั้งรหัสผ่านใหม่';
      const paras = [
        'มีคำขอตั้งรหัสผ่านใหม่สำหรับบัญชีที่ใช้อีเมลนี้',
        `เปิดลิงก์ด้านล่างเพื่อตั้งรหัสผ่านใหม่ ลิงก์ใช้ได้ ${minutes} นาทีและใช้ได้ครั้งเดียว`,
        'ถ้าคุณไม่ได้ขอ ไม่ต้องทำอะไร รหัสผ่านเดิมยังใช้ได้ตามปกติ',
      ];
      return {
        subject: 'ตั้งรหัสผ่านใหม่ — TMS',
        text: `${title}\n\n${paras.join('\n\n')}\n\n${link}\n`,
        html: layout('th', title, paras, { href: link, label: title }),
      };
    },
    en: ({ link, minutes }) => {
      const title = 'Reset your password';
      const paras = [
        'We received a request to reset the password for the account using this email.',
        `Open the link below to set a new password. The link works once and expires in ${minutes} minutes.`,
        'If you did not ask for this, ignore this email — your current password still works.',
      ];
      return {
        subject: 'Reset your password — TMS',
        text: `${title}\n\n${paras.join('\n\n')}\n\n${link}\n`,
        html: layout('en', title, paras, { href: link, label: title }),
      };
    },
  },
};

export function renderEmail<K extends TemplateName>(
  template: K,
  locale: string,
  vars: TemplateVars[K],
): RenderedEmail {
  const lang: EmailLocale = locale === 'th' ? 'th' : 'en';
  return (TEMPLATES[template][lang] as Renderer<K>)(vars);
}
