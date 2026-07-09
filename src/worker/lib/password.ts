/**
 * Băm mật khẩu bằng PBKDF2-SHA256 qua Web Crypto (có sẵn trong Workers).
 * Định dạng lưu: `pbkdf2$<iter>$<saltB64>$<hashB64>`.
 */
// Số vòng PBKDF2-SHA256 cho hash MỚI. Runtime Workers PRODUCTION giới hạn CỨNG 100.000 vòng
// (NotSupportedError khi cao hơn — wrangler dev local KHÔNG chặn nên chỉ lộ khi lên staging/prod).
// Bù độ mạnh bằng pepper PASSWORD_SALT (Worker Secret). Hash cũ vẫn verify được vì
// verifyPassword đọc số vòng từ chuỗi đã lưu (`pbkdf2$<iter>$...`).
const ITER = 100_000;
const KEYLEN = 32;

function b64(buf: Uint8Array): string {
  let s = "";
  for (const byte of buf) s += String.fromCharCode(byte);
  return btoa(s);
}
function fromB64(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function pbkdf2(pw: string, salt: Uint8Array, iter = ITER): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(pw), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt: salt as BufferSource, iterations: iter, hash: "SHA-256" },
    key,
    KEYLEN * 8,
  );
  return new Uint8Array(bits);
}

export async function hashPassword(pw: string, pepper = ""): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await pbkdf2(pw + pepper, salt);
  return `pbkdf2$${ITER}$${b64(salt)}$${b64(hash)}`;
}

/** So sánh hằng thời gian, chống timing attack. */
function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

export async function verifyPassword(pw: string, stored: string | null | undefined, pepper = ""): Promise<boolean> {
  if (!stored) return false;
  const parts = stored.split("$");
  if (parts.length !== 4 || parts[0] !== "pbkdf2") return false;
  const iter = Number(parts[1]);
  if (!Number.isFinite(iter) || iter <= 0) return false;
  const salt = fromB64(parts[2]);
  const expected = fromB64(parts[3]);
  const actual = await pbkdf2(pw + pepper, salt, iter);
  return timingSafeEqual(actual, expected);
}
