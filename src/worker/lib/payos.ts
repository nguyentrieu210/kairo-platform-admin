import { ApiError } from "./errors";

/**
 * Client payOS (cổng thanh toán chính — BRD §9.2).
 * - Webhook: signature = HMAC-SHA256 hex của chuỗi "key=value&..." từ object `data`,
 *   key sort alphabet; null/undefined → chuỗi rỗng; array → JSON (object trong array
 *   cũng sort key). Nguồn: payos.vn/docs/tich-hop-webhook/kiem-tra-du-lieu-voi-signature.
 * - Tạo payment link: POST api-merchant.payos.vn/v2/payment-requests, header
 *   x-client-id + x-api-key; signature ký trên 5 trường amount, cancelUrl, description,
 *   orderCode, returnUrl (sort alphabet, cùng công thức HMAC).
 * BẤT BIẾN #5: KHÔNG log secret/signature/checksum key.
 */

const PAYOS_API_BASE = "https://api-merchant.payos.vn";

const enc = new TextEncoder();

function toHex(buf: ArrayBuffer): string {
  let s = "";
  for (const b of new Uint8Array(buf)) s += b.toString(16).padStart(2, "0");
  return s;
}

async function hmacSha256Hex(key: string, data: string): Promise<string> {
  const k = await crypto.subtle.importKey("raw", enc.encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return toHex(await crypto.subtle.sign("HMAC", k, enc.encode(data)));
}

/** So sánh 2 chuỗi hex không rò rỉ thời gian (constant-time). */
function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function sortObjByKey(obj: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(obj).sort()) out[k] = obj[k];
  return out;
}

/**
 * Chuyển object data → chuỗi "key=value&..." theo chuẩn payOS:
 * key sort alphabet · null/undefined → "" · array → JSON.stringify (phần tử object sort key).
 * TODO-verify: docs payOS ghi payouts API cần encodeURI value — webhook payment-requests
 * KHÔNG encode (khớp thư viện chính thức @payos/node isValidData).
 */
function toQueryString(data: Record<string, unknown>): string {
  const sorted = sortObjByKey(data);
  return Object.keys(sorted)
    .filter((k) => sorted[k] !== undefined)
    .map((k) => {
      let v = sorted[k];
      if (Array.isArray(v)) {
        v = JSON.stringify(v.map((it) => (it && typeof it === "object" ? sortObjByKey(it as Record<string, unknown>) : it)));
      }
      if (v === null || v === undefined || v === "null" || v === "undefined") v = "";
      return `${k}=${v}`;
    })
    .join("&");
}

export type PayosWebhookBody = {
  code?: string;
  desc?: string;
  success?: boolean;
  data?: Record<string, unknown> & {
    orderCode?: number | string;
    amount?: number;
    description?: string;
    reference?: string;
    transactionDateTime?: string;
    paymentLinkId?: string;
  };
  signature?: string;
};

/**
 * Verify chữ ký webhook payOS: HMAC-SHA256(checksumKey, queryString(body.data)) === body.signature.
 * Thiếu checksum key / thiếu data / thiếu signature → false (fail-closed).
 */
export async function verifyWebhookSignature(checksumKey: string | undefined, body: unknown): Promise<boolean> {
  if (!checksumKey) return false;
  const b = body as PayosWebhookBody | null;
  if (!b || typeof b !== "object" || !b.data || typeof b.data !== "object" || typeof b.signature !== "string") {
    return false;
  }
  const computed = await hmacSha256Hex(checksumKey, toQueryString(b.data));
  return safeEqual(computed, b.signature.toLowerCase());
}

export type CreatePaymentLinkArgs = {
  /** Số nguyên duy nhất — nội dung CK khách gõ là 'AW'+orderCode (map payment_ref_code). */
  orderCode: number;
  /** INTEGER đồng VND. */
  amount: number;
  /** ≤25 ký tự với VietQR — payOS cắt bớt nếu dài. */
  description: string;
  returnUrl: string;
  cancelUrl: string;
};

export type PaymentLinkData = {
  bin?: string;
  accountNumber?: string;
  accountName?: string;
  amount?: number;
  description?: string;
  orderCode?: number;
  currency?: string;
  paymentLinkId?: string;
  status?: string;
  checkoutUrl?: string;
  qrCode?: string;
};

type PayosCreds = { PAYOS_CLIENT_ID?: string; PAYOS_API_KEY?: string; PAYOS_CHECKSUM_KEY?: string };

/**
 * Tạo payment link/VietQR động qua payOS v2.
 * signature = HMAC-SHA256(checksumKey, "amount=..&cancelUrl=..&description=..&orderCode=..&returnUrl=..")
 * (5 trường, sort alphabet — theo payos.vn/docs API tạo link).
 */
export async function createPaymentLink(env: PayosCreds, args: CreatePaymentLinkArgs): Promise<PaymentLinkData> {
  if (!env.PAYOS_CLIENT_ID || !env.PAYOS_API_KEY || !env.PAYOS_CHECKSUM_KEY) {
    throw new ApiError("PAYOS_ERROR", 500, "Chưa cấu hình PAYOS_CLIENT_ID/API_KEY/CHECKSUM_KEY.");
  }
  const signature = await hmacSha256Hex(
    env.PAYOS_CHECKSUM_KEY,
    `amount=${args.amount}&cancelUrl=${args.cancelUrl}&description=${args.description}&orderCode=${args.orderCode}&returnUrl=${args.returnUrl}`,
  );
  let res: Response;
  try {
    res = await fetch(`${PAYOS_API_BASE}/v2/payment-requests`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-client-id": env.PAYOS_CLIENT_ID,
        "x-api-key": env.PAYOS_API_KEY,
      },
      body: JSON.stringify({ ...args, signature }),
    });
  } catch {
    throw new ApiError("PAYOS_ERROR", 502);
  }
  type PayosResponse = { code?: string; desc?: string; data?: PaymentLinkData };
  let json: PayosResponse | null = null;
  try {
    json = (await res.json()) as PayosResponse;
  } catch {
    /* body không phải JSON */
  }
  // payOS trả code='00' khi thành công — khác '00' là lỗi nghiệp vụ phía cổng.
  if (!res.ok || !json || json.code !== "00" || !json.data) {
    throw new ApiError("PAYOS_ERROR", 502, json?.desc ? `payOS: ${json.desc}` : undefined);
  }
  return json.data;
}
