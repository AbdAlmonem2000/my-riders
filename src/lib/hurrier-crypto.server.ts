// Encrypts what the server keeps for a company's Partner Center link (the
// login, the session) before it is written to the database. The key is the
// worker secret HURRIER_ENC_KEY (32 random bytes, base64) and never leaves
// the worker, so a database dump alone reveals nothing.

function keyBytes(): Uint8Array<ArrayBuffer> {
  const raw = process.env.HURRIER_ENC_KEY;
  if (!raw) throw new Error("الربط المباشر غير مفعّل على السيرفر (HURRIER_ENC_KEY ناقص)");
  const bytes = Uint8Array.from(atob(raw), (c) => c.charCodeAt(0));
  if (bytes.length !== 32)
    throw new Error("يجب أن يكون HURRIER_ENC_KEY بطول 32 بايت بترميز base64");
  return bytes;
}

async function importKey(): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", keyBytes(), "AES-GCM", false, ["encrypt", "decrypt"]);
}

const toB64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
const fromB64 = (s: string): Uint8Array<ArrayBuffer> =>
  Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export async function encryptJson(value: unknown): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plain = new TextEncoder().encode(JSON.stringify(value));
  const cipher = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await importKey(), plain),
  );
  return `${toB64(iv)}.${toB64(cipher)}`;
}

export async function decryptJson<T>(payload: string): Promise<T> {
  const [iv, cipher] = payload.split(".");
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: fromB64(iv) },
    await importKey(),
    fromB64(cipher),
  );
  return JSON.parse(new TextDecoder().decode(plain)) as T;
}
