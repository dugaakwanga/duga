"use client";

import { useCallback, useEffect, useState } from "react";
import { PageHeader, Card, Button, Select, Input, Alert, EmptyState, Badge } from "@duga/ui";
import { api } from "@/lib/client/api";

interface ClassOption {
  id: string;
  name: string;
  level: { name: string };
  _count: { students: number };
}

interface RosterRow {
  studentId: string;
  admissionNumber: string;
  name: string;
  status: string;
  remark: string | null;
  enrolledOnDate: boolean;
}

type Status = "PRESENT" | "ABSENT" | "LATE" | "EXCUSED";

const STATUSES: Status[] = ["PRESENT", "ABSENT", "LATE", "EXCUSED"];

export default function TeacherAttendancePage() {
  const [classes, setClasses] = useState<ClassOption[]>([]);
  const [classGroupId, setClassGroupId] = useState("");
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const [rows, setRows] = useState<RosterRow[]>([]);
  const [statuses, setStatuses] = useState<Record<string, Status>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // See attendance/page.tsx's MarkPanel for the same tracking — without
  // this, picking any date with no saved records (even one before the
  // school ever used this app) looks like it returned real attendance,
  // since every unmarked student defaults to PRESENT below.
  const [hasExistingRecords, setHasExistingRecords] = useState(true);
  // Hides the roster/marking table behind an explicit confirmation when
  // there's no real data for the picked date — a list of every student's
  // name defaulted to PRESENT read as real attendance even with a banner
  // above it. Reset on every fresh load.
  const [confirmedNoData, setConfirmedNoData] = useState(false);

  const loadClasses = useCallback(async () => {
    try {
      const res = await api<ClassOption[]>("teacher/formClasses", { method: "POST" });
      setClasses(res);
      setLoading(false);
    } catch (e) {
      setError((e as Error).message);
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadClasses();
  }, [loadClasses]);

  async function loadRoster() {
    if (!classGroupId) return alert("Select a class first");
    setLoading(true);
    setError(null);
    try {
      const res = await api<{ roster: RosterRow[] }>(`attendance/roster?classGroupId=${classGroupId}&date=${date}`, { method: "POST" });
      setRows(res.roster);
      setHasExistingRecords(res.roster.some((r) => r.status && r.status !== "UNMARKED"));
      setConfirmedNoData(false);
      // A not-yet-enrolled student is left out of the map entirely (not
      // defaulted to PRESENT) — save() only submits an entry for them if
      // explicitly clicked.
      const st: Record<string, Status> = {};
      res.roster.forEach((r) => {
        if (r.status && r.status !== "UNMARKED") st[r.studentId] = r.status as Status;
        else if (r.enrolledOnDate) st[r.studentId] = "PRESENT";
      });
      setStatuses(st);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }

  async function save() {
    if (!classGroupId) return alert("Select a class first");
    setSaving(true);
    setMessage(null);
    try {
      const entries = rows
        .filter((r) => statuses[r.studentId] !== undefined)
        .map((r) => ({ studentId: r.studentId, status: statuses[r.studentId] }));
      const res = await api<{ count: number }>("attendance", { method: "POST", body: { date, classGroupId, entries } });
      setMessage(`Saved attendance for ${res.count} student(s) on ${date}.`);
      loadRoster();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  async function clearDay() {
    if (!classGroupId || !hasExistingRecords) return;
    if (!confirm(`Clear all attendance for this class on ${date}? The roster will return to unmarked.`)) return;
    setClearing(true); setError(null); setMessage(null);
    try {
      const result = await api<{ count: number }>("attendance/clearDay", { method: "POST", body: { date, classGroupId } });
      setMessage(`Cleared ${result.count} attendance record(s) for ${date}.`);
      await loadRoster();
    } catch (e) { setError((e as Error).message); }
    finally { setClearing(false); }
  }

  function markAll(st: Status) {
    const next: Record<string, Status> = {};
    rows.forEach((r) => (next[r.studentId] = st));
    setStatuses(next);
  }

  // Leaves the card without saving — collapses the roster back to the
  // class/date picker rather than leaving a half-marked table on screen.
  function cancel() {
    setRows([]);
    setStatuses({});
    setMessage(null);
    setError(null);
  }

  const summary = (s: Status) => rows.filter((r) => statuses[r.studentId] === s).length;

  return (
    <div>
      <PageHeader title="Attendance" subtitle="Mark attendance for a class, per day. Applies to the selected class group." />

      <Card pad={false}>
        <div className="duga-card__pad">
          <div className="duga-attend-controls">
            <Select value={classGroupId} onChange={(e) => setClassGroupId(e.target.value)}>
              <option value="">Select a class…</option>
              {classes.map((c) => (
                <option key={c.id} value={c.id}>{c.level.name} {c.name} ({c._count.students} students)</option>
              ))}
            </Select>
            <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
            <Button onClick={loadRoster} loading={loading}>Load roster</Button>
          </div>

          {message && <Alert tone="success" >{message}</Alert>}
          {error && <Alert tone="danger">{error}</Alert>}

          {rows.length > 0 && !hasExistingRecords && !confirmedNoData && (
            <>
              <Alert tone="info">No attendance was taken on {date}.</Alert>
              <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 10 }}>
                <Button variant="outline" onClick={() => setConfirmedNoData(true)}>Mark attendance for this day</Button>
              </div>
            </>
          )}

          {rows.length > 0 && (hasExistingRecords || confirmedNoData) && (
            <>
              {!hasExistingRecords && (
                <Alert tone="info">
                  Everyone below is shown as PRESENT only as a starting point for marking it now — none of this reflects real recorded attendance yet.
                </Alert>
              )}
              <div style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap", margin: "16px 0 8px" }}>
                <span style={{ fontSize: 13, fontWeight: 600 }}>Quick set:</span>
                {STATUSES.map((s) => (
                  <Button key={s} size="sm" variant="outline" onClick={() => markAll(s)}>{s} ({summary(s)})</Button>
                ))}
                <div style={{ marginLeft: "auto", fontSize: 13, color: "var(--duga-muted)" }}>
                  {rows.length} student(s) on {date}
                </div>
              </div>

              <div className="duga-table-wrap">
                <table className="duga-table">
                  <thead>
                    <tr><th>Student</th><th>Adm No.</th><th colSpan={4}>Status</th></tr>
                  </thead>
                  <tbody>
                    {rows.map((r) => (
                      <tr key={r.studentId}>
                        <td style={{ fontWeight: 600 }}>
                          {r.name}
                          {!r.enrolledOnDate && (
                            <div style={{ marginTop: 2 }}>
                              <Badge tone="warning">Not yet enrolled on this date</Badge>
                            </div>
                          )}
                        </td>
                        <td>{r.admissionNumber}</td>
                        <td colSpan={4}>
                          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                            {STATUSES.map((s) => {
                              const active = statuses[r.studentId] === s;
                              return (
                                <Button
                                  key={s}
                                  size="sm"
                                  variant={active ? (s === "ABSENT" ? "danger" : s === "LATE" ? "outline" : "accent") : "ghost"}
                                  onClick={() => setStatuses((prev) => ({ ...prev, [r.studentId]: s }))}
                                >
                                  {s}
                                </Button>
                              );
                            })}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div style={{ display: "flex", justifyContent: "flex-end", gap: 10, marginTop: 14 }}>
                {hasExistingRecords && <Button variant="danger" onClick={clearDay} loading={clearing}>Clear attendance</Button>}
                <Button variant="ghost" onClick={cancel}>Cancel</Button>
                <Button onClick={save} loading={saving}>Save attendance</Button>
              </div>
            </>
          )}

          {!loading && !error && classGroupId && rows.length === 0 && (
            <div style={{ marginTop: 16 }}>
              <EmptyState title="No roster" hint="Load the roster to start marking." />
            </div>
          )}
        </div>
      </Card>
    </div>
  );
}
