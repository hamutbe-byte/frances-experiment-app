import Link from "next/link";

import { requireAdmin } from "@/lib/admin-page";
import { listSessionBundles } from "@/lib/store";
import { AdminSessionsTable } from "@/components/admin-sessions-table";

export const dynamic = "force-dynamic";

export default async function AdminSessionsPage() {
  await requireAdmin();
  const bundles = await listSessionBundles();

  return (
    <main className="page-shell admin-shell">
      <div className="page-inner stack">
        <section className="hero">
          <span className="eyebrow">Admin</span>
          <h1>Sessions</h1>
          <p>Inspect participant progress and response counts from the persisted session store.</p>
        </section>

        <section className="panel admin-panel">
          <div className="admin-actions">
            <Link className="button button-secondary" href="/admin/studies">
              Back to overview
            </Link>
            <Link className="button button-secondary" href="/admin/export?format=csv&type=wide">
              Wide CSV (one row per session)
            </Link>
          </div>

          <AdminSessionsTable rows={bundles.map(bundle => ({
            id: bundle.session.id,
            status: bundle.session.status,
            version: bundle.session.versionNumber,
            learning: bundle.comprehension.length,
            distractor: bundle.distractor.length,
            recall: bundle.recall.length,
            recognition: bundle.recognition.length,
            matching: bundle.matching.length,
            created: bundle.session.createdAt
          }))} />
        </section>
      </div>
    </main>
  );
}
