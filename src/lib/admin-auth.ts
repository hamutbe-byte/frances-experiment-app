export function localEditor() {
  return !process.env.VERCEL && (process.env.NODE_ENV !== "production" ||
    process.env.NEXT_PUBLIC_CONTENT_EDITOR_ENABLED?.trim() === "true");
}

export async function adminAccess(authorization: string | null) {
  if (localEditor()) return true;
  const password = process.env.ADMIN_PASSWORD;
  if (!password || !/^[\x20-\x7e]{20,}$/.test(password) || !authorization) return false;
  const expected = "Basic " + btoa("admin:" + password);
  if (authorization.length !== expected.length) return false;
  let mismatch = 0;
  for (let i = 0; i < expected.length; i++) {
    mismatch |= expected.charCodeAt(i) ^ authorization.charCodeAt(i);
  }
  return mismatch === 0;
}

export function challenge() {
  return new Response("Admin sign-in required", { status: 401, headers: {
    "WWW-Authenticate": 'Basic realm="Frances admin"',
    "Cache-Control": "private, no-store"
  } });
}
