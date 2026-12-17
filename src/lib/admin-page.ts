import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { adminAccess } from "@/lib/admin-auth";

export async function requireAdmin() {
  if (!await adminAccess((await headers()).get("authorization"))) notFound();
}
