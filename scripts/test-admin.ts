import assert from "node:assert/strict";
import { adminAccess, challenge, localEditor } from "@/lib/admin-auth";

async function check() {
  process.env.VERCEL = "1";
  process.env.NEXT_PUBLIC_CONTENT_EDITOR_ENABLED = "true";
  delete process.env.ADMIN_PASSWORD;
  assert.equal(localEditor(), false);
  assert.equal(await adminAccess(null), false);
  assert.equal(await adminAccess("Basic " + btoa("admin:undefined")), false);
  assert.equal(challenge().status, 401);
  const password = crypto.randomUUID();
  process.env.ADMIN_PASSWORD = password;
  assert.equal(await adminAccess("Basic " + btoa("admin:" + crypto.randomUUID())), false);
  assert.equal(await adminAccess("Basic " + btoa("admin:" + password)), true);
  delete process.env.VERCEL;
  assert.equal(localEditor(), true);
  assert.equal(await adminAccess(null), true);
  console.log("Admin authentication checks passed");
}

void check();
