"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { PageHeader, Card, Alert, Spinner, EmptyState } from "@duga/ui";
import { api } from "@/lib/client/api";
import { useSection } from "@/components/SectionContext";

interface SubjectRow {
  id: string;
  subject: { name: string; code?: string | null };
  classGroup: { id: string; level: { name: string }; name: string; _count: { students: number } };
  _count: { lessonNotes: number; assignments: number; tests: number };
}

export default function MySubjectsPage() {
  const [subjects, setSubjects] = useState<SubjectRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const { section } = useSection();

  useEffect(() => {
    api<SubjectRow[]>("teacher")
      .then(setSubjects)
      .catch((e) => setError((e as Error).message))
      .finally(() => setLoading(false));
  }, [section]);

  const assigned = [...subjects].sort((a, b) =>
    a.subject.name.localeCompare(b.subject.name) ||
    `${a.classGroup.level.name} ${a.classGroup.name}`.localeCompare(`${b.classGroup.level.name} ${b.classGroup.name}`),
  );

  return (
    <div>
      <PageHeader title="My Subjects" subtitle="Your assigned subject and class score sheets. Open a class to enter or upload scores." />

      {error && <Alert tone="danger">{error}</Alert>}
      {loading ? (
        <Spinner size={28} />
      ) : assigned.length === 0 ? (
        <EmptyState title="No subjects assigned" hint="Ask the school admin to assign you to classes and subjects." />
      ) : (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill,minmax(min(100%, 280px),1fr))", gap: 16 }}>
          {assigned.map((s) => (
            <Card key={s.id} title={s.subject.name}>
              <div style={{ fontSize: 14, fontWeight: 600, marginBottom: 8, color: "var(--duga-primary-ink)" }}>
                {s.classGroup.level.name} {s.classGroup.name}
              </div>
              <div style={{ fontSize: 13, color: "var(--duga-muted)", marginBottom: 12 }}>
                {s.classGroup._count.students} students · {s.subject.code ? `Code: ${s.subject.code}` : "Assigned class"}
              </div>
              <Link href={`/portal/teacher/subjects/${s.id}`} className="duga-btn duga-btn--accent duga-btn--sm">
                Enter or upload scores
              </Link>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
