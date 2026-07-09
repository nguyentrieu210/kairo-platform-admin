import { one } from "./db";
import { ApiError } from "./errors";

/**
 * HMAC transport — control plane KÝ request outbound sang tenant app (RULE C, §6).
 * canonical = METHOD \n PATH \n tenant \n timestamp \n nonce \n hex(SHA256(rawBody))
 * Header: X-Platform-Tenant / -Timestamp / -Nonce / -Signature / -Key-Id.
 * Secret per-tenant per-instance ở tenant_hmac_keys (status=current khi ký; tenant verify chấp
 * nhận current+previous trong cửa sổ rotate). BẤT BIẾN: không log secret/signature/nonce.
 */
const enc = new TextEncoder();

function toHex(buf: ArrayBuffer | Uint8Array): string {
  const v = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = "";
  for (const b of v) s += b.toString(16).padStart(2, "0");
  return s;
}

async function sha256Hex(data: string): Promise<string> {
  return toHex(await crypto.subtle.digest("SHA-256", enc.encode(data)));
}

export function newNonce(): string {
  return toHex(crypto.getRandomValues(new Uint8Array(16)));
}

export async function hmacSign(secret: string, canonical: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return toHex(await crypto.subtle.sign("HMAC", key, enc.encode(canonical)));
}

export type SignedHeaders = {
  "X-Platform-Tenant": string;
  "X-Platform-Timestamp": string;
  "X-Platform-Nonce": string;
  "X-Platform-Signature": string;
  "X-Platform-Key-Id": string;
  "Content-Type": string;
};

/** Ký 1 request outbound. rawBody = "" cho GET. */
export async function signPlatformRequest(args: {
  secret: string;
  keyId: string;
  tenantCode: string;
  method: string;
  path: string;
  rawBody?: string;
}): Promise<SignedHeaders> {
  const timestamp = String(Math.floor(Date.now() / 1000));
  const nonce = newNonce();
  const bodyHash = await sha256Hex(args.rawBody ?? "");
  const canonical = [args.method.toUpperCase(), args.path, args.tenantCode, timestamp, nonce, bodyHash].join("\n");
  const signature = await hmacSign(args.secret, canonical);
  return {
    "X-Platform-Tenant": args.tenantCode,
    "X-Platform-Timestamp": timestamp,
    "X-Platform-Nonce": nonce,
    "X-Platform-Signature": signature,
    "X-Platform-Key-Id": args.keyId,
    "Content-Type": "application/json",
  };
}

/**
 * Gọi endpoint /api/platform/* của 1 tenant instance (base_url + path), ký HMAC.
 * KHÔNG log secret; lỗi mạng/HTTP → ApiError TENANT_CALL_FAILED (kèm status, không kèm body nhạy cảm).
 */
export async function callTenant(
  db: D1Database,
  instance: { id: string; base_url: string | null },
  tenantCode: string,
  method: "GET" | "POST",
  path: string,
  body?: unknown,
): Promise<{ status: number; json: unknown }> {
  if (!instance.base_url) throw new ApiError("TENANT_CALL_FAILED", 502, "Instance chưa có base_url.");
  const key = await one<{ key_id: string; secret: string }>(
    db,
    "SELECT key_id, secret FROM tenant_hmac_keys WHERE app_instance_id = ? AND status = 'current' LIMIT 1",
    instance.id,
  );
  if (!key) throw new ApiError("HMAC_KEY_MISSING", 500);
  const rawBody = body === undefined ? "" : JSON.stringify(body);
  const headers = await signPlatformRequest({
    secret: key.secret, keyId: key.key_id, tenantCode, method, path, rawBody,
  });
  let res: Response;
  try {
    res = await fetch(new URL(path, instance.base_url).toString(), {
      method,
      headers,
      body: method === "GET" ? undefined : rawBody,
    });
  } catch {
    throw new ApiError("TENANT_CALL_FAILED", 502);
  }
  let json: unknown = null;
  try {
    json = await res.json();
  } catch {
    /* body không phải JSON — giữ null */
  }
  return { status: res.status, json };
}
