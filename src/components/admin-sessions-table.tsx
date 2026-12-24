"use client";

import Link from "next/link";
import { useState } from "react";

export interface AdminSessionRow {
  id: string;
  email: string;
  status: string;
  version: number;
  learning: number;
  distractor: number;
  recall: number;
  recognition: number;
  matching: number;
  created: string;
}

export function AdminSessionsTable({ rows }: { rows: AdminSessionRow[] }) {
  const [search, setSearch] = useState("");
  const query = search.trim().toLowerCase();
  const filtered = rows.filter(row => row.email.toLowerCase().includes(query));

  return (
    <>
      <div className="admin-session-search">
        <label htmlFor="session-email-search">Search by email</label>
        <input id="session-email-search" className="text-input" type="search" dir="ltr"
          placeholder="Enter all or part of an email" value={search} onChange={event => setSearch(event.target.value)} />
        <span role="status">{filtered.length} of {rows.length} sessions</span>
      </div>
      <table className="admin-table">
        <thead>
          <tr>
            <th>Session</th><th>Email</th><th>Status</th><th>Version</th><th>Learning</th>
            <th>Distractor</th><th>Recall</th><th>Recognition</th><th>Matching</th><th>Created</th>
          </tr>
        </thead>
        <tbody>
          {filtered.map(row => (
            <tr key={row.id}>
              <td><Link href={`/admin/sessions/${row.id}`}>{row.id}</Link></td>
              <td dir="ltr">{row.email || "Not provided"}</td>
              <td>{row.status}</td><td>{row.version}</td><td>{row.learning}</td>
              <td>{row.distractor}</td><td>{row.recall}</td><td>{row.recognition}</td>
              <td>{row.matching}</td><td>{row.created}</td>
            </tr>
          ))}
          {!filtered.length && <tr><td colSpan={10}>No matching sessions.</td></tr>}
        </tbody>
      </table>
    </>
  );
}
