import { ApiError } from "./errors";

/**
 * License ký Ed25519 (BẤT BIẾN #3): control plane giữ PRIVATE key (Worker Secret
 * LICENSE_PRIVATE_KEY, PKCS8 base64); tenant app chỉ nhúng PUBLIC key để verify.
 * Token license = base64url(payloadJson) + "." + base64url(signature).
 * Tenant KHÔNG BAO GIỜ tự phát hành được license — lộ HMAC transport secret
 * của 1 tenant cũng không forge được license.
 */
export type LicensePayload = {
  v: 1;
  tenantCode: string;
  appKey: string;
  planKey: string;
  features: {
    maxUsers?: number;
    maxStorageMb?: number;
    enabledModules?: string[];
    enabledFeatures?: string[];
  };
  readOnly: boolean;
  suspended: boolean;
  maintenanceMode: boolean;
  issuedAt: string; // ISO UTC
  expiresAt: string; // ISO UTC
};

function b64urlFromBytes(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function bytesFromB64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function importPrivateKey(pkcs8B64: string): Promise<CryptoKey> {
  return crypto.subtle.importKey("pkcs8", bytesFromB64(pkcs8B64) as BufferSource, { name: "Ed25519" }, false, ["sign"]);
}

/** Ký payload → token license. Ném LICENSE_KEY_MISSING nếu chưa cấu hình secret. */
export async function signLicense(privateKeyB64: string | undefined, payload: LicensePayload): Promise<string> {
  if (!privateKeyB64) throw new ApiError("LICENSE_KEY_MISSING", 500);
  const key = await importPrivateKey(privateKeyB64);
  const payloadBytes = new TextEncoder().encode(JSON.stringify(payload));
  const sig = new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, key, payloadBytes as BufferSource));
  return `${b64urlFromBytes(payloadBytes)}.${b64urlFromBytes(sig)}`;
}

/**
 * Sinh cặp khóa Ed25519 (chạy 1 lần lúc setup vận hành — private đưa vào wrangler secret,
 * public nhúng vào platform-kit). Trả về base64 (private PKCS8 / public raw SPKI).
 */
export async function generateLicenseKeyPair(): Promise<{ privateKeyB64: string; publicKeyB64: string }> {
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const priv = new Uint8Array((await crypto.subtle.exportKey("pkcs8", pair.privateKey)) as ArrayBuffer);
  const pub = new Uint8Array((await crypto.subtle.exportKey("spki", pair.publicKey)) as ArrayBuffer);
  const b64 = (v: Uint8Array) => {
    let s = "";
    for (const b of v) s += String.fromCharCode(b);
    return btoa(s);
  };
  return { privateKeyB64: b64(priv), publicKeyB64: b64(pub) };
}
