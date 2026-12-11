"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { PageHeader, Card, Stat, Badge, Select, Alert, Spinner, EmptyState, Icon, Table, Button, Modal } from "@duga/ui";
import { api } from "@/lib/client/api";
import { BarChart } from "@/components/charts";
import { useSection } from "@/components/SectionContext";
import type { ReportCardPdfGradeBand } from "@/lib/client/reportCardPdf";

// A 6-step green -> red gradient keyed to a band's rank among the school's
// configured grade bands — mirrors reportCardPdf.ts's own gradientColorForRank
// so the on-screen grade badges match the printed card.
function gradeBandColor(score: number | null | undefined, scale: ReportCardPdfGradeBand[]): string | undefined {
  if (score === null || score === undefined || score <= 0 || scale.length === 0) return undefined;
  const rank = scale.findIndex((b) => score >= b.min && score <= b.max);
  if (rank === -1) return undefined;
  const t = scale.length <= 1 ? 0 : rank / (scale.length - 1);
  return `hsl(${120 - 120 * t}, 62%, 88%)`;
}

interface RosterStudent {
  id: string;
  name: string;
  admissionNumber: string | null;
  attendanceRate: number | null;
}

interface ReportCardItem {
  id: string;
  ca: number | null;
  exam: number | null;
  total: number | null;
  grade: string | null;
  remark: string | null;
  position: number | null;
  classAverage: number | null;
  componentScores: Record<string, number> | null;
  subject: { name: string };
}

interface StudentCard {
  student: { id: string; name: string; admissionNumber: string | null; photoUrl: string | null };
  activeTerm: { id: string; name: string; startDate: string | null; endDate: string | null; sessionName: string | null } | null;
  currentPerformance: { average: number | null; items: ReportCardItem[] };
  attendance: { total: number; present: number; rate: number };
  gradingScale: ReportCardPdfGradeBand[];
}

interface SubjectPerf {
  name: string;
  teacherName: string;
  value: number;
  passRate: number;
  count: number;
}

interface ClassDashboard {
  classes: Array<{ id: string; name: string; studentCount: number }>;
  selectedClassId: string;
  studentCount: number;
  activeTerm?: { id: string; name: string } | null;
  attendance: Array<{ label: string; value: number }>;
  subjects: SubjectPerf[];
  students: RosterStudent[];
  todayAttendanceRate: number | null;
}

export default function MyClassPage() {
  const [data, setData] = useState<ClassDashboard | null>(null);
  const [classGroupId, setClassGroupId] = useState<string>("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const { section } = useSection();

  const [studentTarget, setStudentTarget] = useState<RosterStudent | null>(null);
  const [studentCard, setStudentCard] = useState<StudentCard | null>(null);
  const [studentLoading, setStudentLoading] = useState(false);
  const [studentError, setStudentError] = useState<string | null>(null);
  async function openStudent(s: RosterStudent) {
    setStudentTarget(s);
    setStudentCard(null);
    setStudentError(null);
    setStudentLoading(true);
    try {
      const d = await api<StudentCard>("teacher/studentCard", { query: { studentId: s.id } });
      setStudentCard(d);
    } catch (e) {
      setStudentError((e as Error).message);
    } finally {
      setStudentLoading(false);
    }
  }

  const load = useCallback(async (targetClassId?: string) => {
    setLoading(true);
    setError(null);
    try {
      const d = await api<ClassDashboard>("teacher/classDashboard", { query: { classGroupId: targetClassId } });
      setData(d);
      setClassGroupId(d.selectedClassId);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [section]);

  // Keep this read-only performance dashboard current while it remains open;
  // the authoritative marks are the saved subject-entry rows, not a collated
  // report-card snapshot.
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState !== "visible") return;
      api<ClassDashboard>("teacher/classDashboard", { query: { classGroupId: classGroupId || undefined } })
        .then(setData)
        .catch(() => undefined);
    };
    const timer = window.setInterval(refresh, 15000);
    window.addEventListener("focus", refresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
    };
  }, [classGroupId, section]);

  const scoredSubjects = data?.subjects.filter((s) => s.count > 0) ?? [];
  const scoredCount = scoredSubjects.reduce((sum, subject) => sum + subject.count, 0);
  const overallAverage = scoredCount
    ? Math.round(scoredSubjects.reduce((sum, subject) => sum + subject.value * subject.count, 0) / scoredCount)
    : null;

  return (
    <div>
      <PageHeader title="My Class" subtitle={`Class performance and attendance${data?.activeTerm ? ` · ${data.activeTerm.name}` : ""}. Scores update from subject teachers' saved entries.`} />

      {error === "You are not a class teacher for any class" ? (
        <EmptyState title="You're not a class teacher" hint="This page is only for the teacher assigned as a class's form teacher. Ask an admin if you believe this is wrong." />
      ) : error ? (
        <Alert tone="danger">{error}</Alert>
      ) : loading || !data ? (
        <Spinner size={28} />
      ) : (
        <>
          {data.classes.length > 1 && (
            <div style={{ marginBottom: 18, maxWidth: 320 }}>
              <Select value={classGroupId} onChange={(e) => { setClassGroupId(e.target.value); load(e.target.value); }}>
                {data.classes.map((c) => (
                  <option key={c.id} value={c.id}>{c.name} ({c.studentCount} students)</option>
                ))}
              </Select>
            </div>
          )}

          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(160px,1fr))", gap: 14, marginBottom: 20 }}>
            <Stat label="Students" value={data.studentCount} />
            <Stat label="Attendance today" value={data.todayAttendanceRate !== null ? `${data.todayAttendanceRate}%` : "—"} tone="info" />
            <Stat label="Class average" value={overallAverage !== null ? `${overallAverage}%` : "—"} tone="accent" />
            <Stat label="Subjects tracked" value={data.subjects.length} />
          </div>

          <div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginBottom: 24 }}>
            <Link href="/portal/teacher/attendance" className="duga-btn duga-btn--accent duga-btn--md">
              <Icon name="attendance" size={16} /> Take attendance
            </Link>
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(min(100%, 340px), 1fr))", gap: 18 }}>
            <Card title="Attendance rate (last 7 days)">
              <BarChart points={data.attendance} color="var(--duga-info, #0d6efd)" format={(v) => `${v}%`} />
            </Card>

            <Card title="Performance by subject">
              {scoredSubjects.length === 0 ? (
                <EmptyState title="No scores entered for this term yet" hint="Subject performance appears as teachers save scores in My Subjects." />
              ) : (
                <BarChart points={scoredSubjects.map((s) => ({ label: s.name, value: s.value }))} color="var(--duga-primary)" format={(v) => `${v}%`} />
              )}
            </Card>
          </div>

          {data.subjects.length > 0 && (
            <Card title="Subject breakdown" style={{ marginTop: 18 }}>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill,minmax(min(100%, 240px),1fr))", gap: 12 }}>
                {data.subjects.map((s) => (
                  <div key={s.name} style={{ border: "1px solid var(--duga-border)", borderRadius: 10, padding: "10px 12px" }}>
                    <div style={{ fontWeight: 700, fontSize: 13.5 }}>{s.name}</div>
                    <div style={{ fontSize: 12, color: "var(--duga-muted)", marginTop: 2 }}>{s.teacherName}</div>
                    {s.count > 0 ? (
                      <div style={{ display: "flex", alignItems: "baseline", gap: 8, marginTop: 8 }}>
                        <span style={{ fontSize: 20, fontWeight: 800 }}>{s.value}%</span>
                        <Badge tone={s.passRate >= 75 ? "success" : s.passRate >= 50 ? "warning" : "danger"}>{s.passRate}% pass rate</Badge>
                      </div>
                    ) : <div style={{ marginTop: 8, fontSize: 12.5, color: "var(--duga-muted)" }}>No scores entered</div>}
                  </div>
                ))}
              </div>
            </Card>
          )}

          <Card title="Students" style={{ marginTop: 18 }}>
            {data.students.length === 0 ? (
              <EmptyState title="No active students in this class" />
            ) : (
              <Table headers={["Student", "Adm. No.", "Attendance", ""]}>
                {data.students.map((s) => (
                  <tr key={s.id}>
                    <td style={{ fontWeight: 600 }}>{s.name}</td>
                    <td>{s.admissionNumber ?? "—"}</td>
                    <td>{s.attendanceRate !== null ? `${s.attendanceRate}%` : "—"}</td>
                    <td>
                      <Button size="sm" variant="outline" onClick={() => openStudent(s)}>View performance</Button>
                    </td>
                  </tr>
                ))}
              </Table>
            )}
          </Card>
        </>
      )}

      <Modal open={!!studentTarget} onClose={() => setStudentTarget(null)} title={studentTarget?.name ?? ""} wide>
        {studentLoading ? (
          <Spinner size={24} />
        ) : studentError ? (
          <Alert tone="danger">{studentError}</Alert>
        ) : studentCard ? (
          <div style={{ display: "grid", gap: 16 }}>
            <div style={{ display: "flex", gap: 20, flexWrap: "wrap" }}>
              <Stat label="Attendance (all-time)" value={`${studentCard.attendance.rate}%`} hint={`${studentCard.attendance.present}/${studentCard.attendance.total} days present`} />
              <Stat label="Term average" value={studentCard.currentPerformance.average !== null ? `${studentCard.currentPerformance.average.toFixed(1)}%` : "—"} />
            </div>

            {!studentCard.activeTerm ? (
              <Alert tone="info">No active term is set — ask an admin to activate one in Settings.</Alert>
            ) : (
              <>
                {studentCard.currentPerformance.items.length > 0 ? (
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontWeight: 700, fontSize: 13.5, marginBottom: 8 }}>Subject scores — {studentCard.activeTerm.name}</div>
                      <Table headers={["Subject", "CA", "Exam", "Total", "Grade"]}>
                        {studentCard.currentPerformance.items.map((i) => (
                          <tr key={i.id}>
                            <td>{i.subject.name}</td>
                            <td>{i.ca ?? "—"}</td>
                            <td>{i.exam ?? "—"}</td>
                            <td>{i.total ?? "—"}</td>
                            <td>
                              <span style={{ display: "inline-block", padding: "2px 10px", borderRadius: 999, fontWeight: 700, fontSize: 12.5, background: gradeBandColor(i.total, studentCard.gradingScale) ?? "var(--duga-chip-bg, #eee)" }}>
                                {i.grade ?? "—"}
                              </span>
                            </td>
                          </tr>
                        ))}
                      </Table>
                    </div>
                  ) : <EmptyState title="No subject scores yet" hint="Scores appear here as subject teachers save them in My Subjects. Report card comments are managed in Results." />}
                <div style={{ display: "flex", justifyContent: "flex-end" }}><Button variant="ghost" onClick={() => setStudentTarget(null)}>Close</Button></div>
              </>
            )}
          </div>
        ) : null}
      </Modal>
    </div>
  );
}
