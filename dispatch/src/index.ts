/**
 * appweb-dispatch — Worker cửa ngõ Workers for Platforms (TECHNICAL_DESIGN §A1, BRD 5.5).
 *
 * Luồng: hostname → KV DISPATCH_MAP (`host:<hostname>`, cache in-memory 60s) → chặn thô
 * theo status → env.TENANTS.get(script).fetch(request).
 *
 * Phân lớp enforce: dispatch chỉ chặn THÔ (suspended/terminated) tại cửa — KV eventual-
 * consistent nên KHÔNG dùng làm nguồn sự thật; chặn chính xác (limited/readOnly/quota)
 * do license Ed25519 trong app đảm nhiệm (platform-kit).
 *
 * BẤT BIẾN #6 — owner không bao giờ lockout: khi suspended, path /api/platform và /gia-han
 * VẪN được dispatch (control plane gọi apply-license mở khóa + owner vào màn gia hạn).
 *
 * KHÔNG secret nào trong Worker này (A5).
 */

// Kiểu tối giản cho dispatch namespace binding (đủ dùng, không phụ thuộc version workers-types).
type TenantNamespace = {
  get(scriptName: string): Fetcher;
};

export interface Env {
  DISPATCH_MAP: KVNamespace;
  TENANTS: TenantNamespace;
}

/** Giá trị control plane ghi vào KV: key `host:<hostname>` (A2). */
type TenantMapping = {
  script: string; // tên user Worker trong namespace, vd t-acme-ketoan
  tenantId: string;
  appKey: string;
  status: string; // trial|active|past_due|grace|limited|suspended|cancelled|terminated|manual_hold
};

// ---- Cache in-memory theo isolate, TTL 60s (đỡ 1 lượt KV mỗi request) ----
const CACHE_TTL_MS = 60_000;
const mappingCache = new Map<string, { value: TenantMapping | null; until: number }>();

async function getMapping(env: Env, hostname: string): Promise<TenantMapping | null> {
  const now = Date.now();
  const hit = mappingCache.get(hostname);
  if (hit && hit.until > now) return hit.value;
  const value = await env.DISPATCH_MAP.get<TenantMapping>(`host:${hostname}`, "json");
  mappingCache.set(hostname, { value, until: now + CACHE_TTL_MS });
  return value;
}

/** Path owner-bypass khi suspended (khớp ownerBypassPaths của platform-kit, trừ /api/auth —
 *  login thường không cần khi đã khóa; giữ đúng spec dispatch: /api/platform + /gia-han). */
function isOwnerBypassPath(pathname: string): boolean {
  return pathname.startsWith("/api/platform") || pathname.startsWith("/gia-han");
}

// ---- Trang HTML tiếng Việt tối giản (không asset ngoài, tự chứa) ----
function htmlPage(args: { title: string; heading: string; body: string; cta?: { href: string; label: string } }): string {
  const cta = args.cta
    ? `<a class="btn" href="${args.cta.href}">${args.cta.label}</a>`
    : "";
  return `<!doctype html>
<html lang="vi">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${args.title}</title>
<style>
  :root { color-scheme: light dark; }
  body { margin:0; min-height:100vh; display:flex; align-items:center; justify-content:center;
         font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;
         background:#f8fafc; color:#0f172a; }
  @media (prefers-color-scheme: dark) { body { background:#0f172a; color:#e2e8f0; } }
  .card { max-width:26rem; margin:1rem; padding:2.5rem 2rem; text-align:center;
          border-radius:1rem; background:rgba(148,163,184,.08); border:1px solid rgba(148,163,184,.25); }
  h1 { font-size:1.25rem; margin:0 0 .75rem; }
  p  { font-size:.95rem; line-height:1.6; margin:0 0 1.5rem; opacity:.85; }
  .btn { display:inline-block; padding:.65rem 1.4rem; border-radius:.6rem; text-decoration:none;
         background:#2563eb; color:#fff; font-size:.95rem; }
  .brand { margin-top:1.5rem; font-size:.75rem; opacity:.5; }
</style>
</head>
<body>
  <div class="card">
    <h1>${args.heading}</h1>
    <p>${args.body}</p>
    ${cta}
    <div class="brand">AppWeb Platform</div>
  </div>
</body>
</html>`;
}

function htmlResponse(status: number, page: string): Response {
  return new Response(page, { status, headers: { "Content-Type": "text/html; charset=utf-8" } });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    try {
      const url = new URL(request.url);
      const hostname = url.hostname.toLowerCase();

      const mapping = await getMapping(env, hostname);

      // Không có mapping → hostname chưa được cấp cho khách nào.
      if (!mapping || !mapping.script) {
        return htmlResponse(
          404,
          htmlPage({
            title: "Không tìm thấy ứng dụng",
            heading: "Không tìm thấy ứng dụng",
            body: "Địa chỉ này chưa được gắn với ứng dụng nào. Vui lòng kiểm tra lại đường dẫn hoặc liên hệ nhà cung cấp.",
          }),
        );
      }

      // Suspended: chặn tại cửa, NHƯNG owner-bypass vẫn dispatch (bất biến #6 —
      // control plane gọi /api/platform/apply-license mở khóa + owner vào /gia-han).
      if (mapping.status === "suspended") {
        if (!isOwnerBypassPath(url.pathname)) {
          return htmlResponse(
            402,
            htmlPage({
              title: "Dịch vụ tạm khóa",
              heading: "Dịch vụ tạm khóa do quá hạn thanh toán",
              body: "Ứng dụng của bạn đang tạm khóa vì hóa đơn quá hạn. Thanh toán xong hệ thống sẽ tự mở khóa trong ít phút.",
              cta: { href: "https://id.gpcds.site", label: "Thanh toán / Gia hạn ngay" },
            }),
          );
        }
        // rơi xuống dispatch bên dưới
      }

      // Terminated: đã ngừng hẳn (backup còn giữ ≥90 ngày phía control plane).
      if (mapping.status === "terminated") {
        return htmlResponse(
          410,
          htmlPage({
            title: "Dịch vụ đã ngừng",
            heading: "Dịch vụ đã ngừng",
            body: "Ứng dụng này đã ngừng hoạt động. Nếu bạn cần khôi phục dữ liệu, vui lòng liên hệ nhà cung cấp sớm — bản sao lưu chỉ được giữ trong thời gian giới hạn.",
            cta: { href: "https://id.gpcds.site", label: "Liên hệ hỗ trợ" },
          }),
        );
      }

      // Các trạng thái còn lại (active/trial/past_due/grace/limited/manual_hold...):
      // cho qua — license gate trong app xử lý chính xác (readOnly, quota...).
      try {
        return await env.TENANTS.get(mapping.script).fetch(request);
      } catch {
        // User Worker lỗi (script hỏng/chưa upload/exception) → 502 thân thiện,
        // không lộ chi tiết kỹ thuật.
        return htmlResponse(
          502,
          htmlPage({
            title: "Ứng dụng đang gặp sự cố",
            heading: "Ứng dụng đang gặp sự cố",
            body: "Hệ thống không phản hồi được yêu cầu của bạn lúc này. Đội vận hành đã được thông báo — vui lòng thử lại sau ít phút.",
          }),
        );
      }
    } catch {
      // Lỗi ngoài dự kiến ở chính dispatch (KV hỏng...) — vẫn trả trang tiếng Việt.
      return htmlResponse(
        502,
        htmlPage({
          title: "Hệ thống đang gặp sự cố",
          heading: "Hệ thống đang gặp sự cố",
          body: "Không thể định tuyến yêu cầu của bạn lúc này. Vui lòng thử lại sau ít phút.",
        }),
      );
    }
  },
};
