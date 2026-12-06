/**
 * transport ปลอมแบบมี type สำหรับ test ชั้น API / outbox (ยังไม่มี server ฝั่งคนขับบน main — ใช้แทนจนกว่าจะ merge)
 * ไฟล์นี้ไม่ถูก import จากโค้ดแอป
 */
export interface Seen {
  method: string;
  url: string;
  path: string;
  headers: Headers;
  body: unknown;
}

export type Route = (
  req: Seen,
) =>
  | Response
  | Promise<Response>
  | { status: number; body?: unknown; headers?: Record<string, string> };

export function json(
  status: number,
  body?: unknown,
  headers: Record<string, string> = {},
): Response {
  const isProblem = status >= 400;
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': isProblem ? 'application/problem+json' : 'application/json',
      ...headers,
    },
  });
}

export function problem(
  status: number,
  code: string,
  extra: Record<string, unknown> = {},
): Response {
  return json(status, {
    type: `https://docs.example/problems/${code}`,
    title: code,
    status,
    code,
    requestId: 'r1',
    ...extra,
  });
}

/** fetch ปลอม — `handler` คืน Response หรือ throw (จำลองเน็ตหลุด) · เก็บทุกคำขอไว้ใน `seen` */
export function fakeFetch(handler: Route) {
  const seen: Seen[] = [];
  const fn = async (req: Request): Promise<Response> => {
    // JSON = แปลงเป็น object · อื่น ๆ (เนื้อไฟล์ PUT ของ P2D-ST4-T01) = { bytes: ขนาด }
    const isJson = (req.headers.get('Content-Type') ?? 'application/json').includes('json');
    const raw = req.body ? new Uint8Array(await req.arrayBuffer()) : null;
    const text = raw && isJson ? new TextDecoder().decode(raw) : '';
    const u = new URL(req.url);
    const s: Seen = {
      method: req.method,
      url: req.url,
      path: u.pathname,
      headers: req.headers,
      body: raw && !isJson ? { bytes: raw.length } : text ? JSON.parse(text) : undefined,
    };
    seen.push(s);
    const r = await handler(s);
    if (r instanceof Response) return r;
    return json(r.status, r.body, r.headers);
  };
  return { fetch: fn, seen };
}

let n = 0;
/** UUIDv4 ที่ทำนายได้ (test) */
export function seqUuid(): string {
  n += 1;
  const h = n.toString(16).padStart(12, '0');
  return `00000000-0000-4000-8000-${h}`;
}
