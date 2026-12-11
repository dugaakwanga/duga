"use client";

import { useEffect, useRef, useState } from "react";
import { useParams } from "next/navigation";
import Link from "next/link";
import { PageHeader, Card, Alert, Spinner, Button, Field, Select, Badge } from "@duga/ui";
import { computeScoreTotals } from "@duga/core";
import { api } from "@/lib/client/api";
import { useSection } from "@/components/SectionContext";

type Component = { name: string; category: "CA" | "EXAM"; max: number; order: number };
type Row = { studentId: string; name: string; admissionNumber: string | null; scores: Record<string, number | null>; blocked?: boolean; blockedReason?: string | null };
type Sheet = {
  termId: string; windowOpen: boolean; canEdit: boolean; submitted: boolean;
  lockedComponents: string[]; classSubject: { subject: string; class: string };
  config: { components: Component[]; caCap: number; examCap: number };
  rows: Row[];
};
type Term = { id: string; name: string; status: string; session: { name: string } };

function parseCsv(text: string): string[][] {
  text = text.replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  let row: string[] = [], cell = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n") { row.push(cell.replace(/\r$/, "")); rows.push(row); row = []; cell = ""; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell.replace(/\r$/, "")); rows.push(row); }
  return rows.filter((r) => r.some((v) => v.trim()));
}

function csvCell(value: string) { return `"${value.replace(/"/g, '""')}"`; }

export default function SubjectScoreEntryPage() {
  const params = useParams<{ classSubjectId: string }>();
  const classSubjectId = params.classSubjectId;
  const { section } = useSection();
  const [terms, setTerms] = useState<Term[]>([]);
  const [termId, setTermId] = useState("");
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [dirty, setDirty] = useState<Record<string, Record<string, number | null>>>({});
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    api<{ terms?: Term[]; activeTermId?: string }>("results").then((result) => {
      if (cancelled) return;
      const list = result.terms ?? [];
      setTerms(list);
      if (!list.length) setError("Ask an admin to set up a term before entering scores.");
      setTermId((current) => current || result.activeTermId || list[0]?.id || "");
    }).catch((e) => !cancelled && setError((e as Error).message)).finally(() => !cancelled && setLoading(false));
    return () => { cancelled = true; };
  }, [classSubjectId, section]);

  async function loadSheet(nextTerm = termId) {
    if (!nextTerm) { setError("Ask an admin to set up a term before entering scores."); return; }
    setBusy(true); setError(null); setDirty({});
    try {
      const next = await api<Sheet>("results/entrySheet", { method: "POST", body: { classSubjectId, termId: nextTerm } });
      setSheet(next);
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }

  useEffect(() => { if (termId) void loadSheet(termId); }, [termId, classSubjectId]);

  function setScore(studentId: string, component: Component, raw: string) {
    if (!sheet) return;
    const value = raw === "" ? null : Number(raw);
    if (value !== null && (!Number.isFinite(value) || value < 0 || value > component.max)) return;
    setDirty((d) => ({ ...d, [studentId]: { ...d[studentId], [component.name]: value } }));
    setMessage(null);
    setSheet((s) => s && ({ ...s, rows: s.rows.map((r) => r.studentId === studentId ? { ...r, scores: { ...r.scores, [component.name]: value } } : r) }));
  }

  async function saveScores(): Promise<boolean> {
    if (!sheet || !Object.keys(dirty).length) return true;
    setBusy(true); setError(null);
    try {
      const result = await api<{ count: number; skipped?: string[] }>("results/saveScores", {
        method: "POST", body: {
          classSubjectId, termId: sheet.termId, patch: true,
          rows: Object.entries(dirty).map(([studentId, scores]) => ({ studentId, scores })),
        },
      });
      if (result.skipped?.length) throw new Error("Some students could not be saved. Refresh the sheet and review the roster.");
      setDirty({});
      setMessage(`Saved scores for ${result.count} students.`);
      return true;
    } catch (e) { setError((e as Error).message); return false; }
    finally { setBusy(false); }
  }

  function downloadTemplate() {
    if (!sheet) return;
    const components = sheet.config.components.filter((c) => !sheet.lockedComponents.includes(c.name));
    const headers = ["Student", "Admission number", ...components.map((c) => `${c.name} (out of ${c.max})`)];
    const csv = [headers, ...sheet.rows.filter((r) => !r.blocked && r.admissionNumber).map((r) => [r.name, r.admissionNumber!, ...components.map(() => "")])]
      .map((r) => r.map(csvCell).join(",")).join("\r\n");
    const url = URL.createObjectURL(new Blob([`\uFEFF${csv}`], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a"); a.href = url; a.download = `${sheet.classSubject.subject} score template.csv`; a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function uploadTemplate(file?: File) {
    if (!file || !sheet) return;
    setBusy(true); setError(null);
    try {
      const rows = parseCsv(await file.text());
      const components = sheet.config.components.filter((c) => !sheet.lockedComponents.includes(c.name));
      const expected = ["Student", "Admission number", ...components.map((c) => `${c.name} (out of ${c.max})`)];
      if (rows[0]?.length !== expected.length || expected.some((h, i) => rows[0]?.[i]?.trim() !== h)) throw new Error("Use the CSV template downloaded for this subject and term, and keep its columns unchanged.");
      const roster = new Map(sheet.rows.filter((r) => !r.blocked && r.admissionNumber).map((r) => [r.admissionNumber!, r]));
      const changes: Record<string, Record<string, number | null>> = {};
      const seen = new Set<string>();
      for (const [index, row] of rows.slice(1).entries()) {
        if (row.length !== expected.length) throw new Error(`Row ${index + 2} has the wrong number of columns.`);
        const student = roster.get(row[1]?.trim() ?? "");
        if (!student || student.name !== row[0]?.trim() || seen.has(student.studentId)) throw new Error(`Row ${index + 2} has a duplicate or unmatched student.`);
        seen.add(student.studentId);
        const scores: Record<string, number> = {};
        components.forEach((c, i) => {
          const raw = row[i + 2]?.trim();
          if (!raw) return;
          const n = Number(raw);
          if (!Number.isFinite(n) || n < 0 || n > c.max) throw new Error(`Row ${index + 2}: ${c.name} must be from 0 to ${c.max}.`);
          scores[c.name] = n;
        });
        if (Object.keys(scores).length) changes[student.studentId] = scores;
      }
      if (!Object.keys(changes).length) throw new Error("The CSV contains no marks to upload.");
      setDirty((d) => ({ ...d, ...changes }));
      setMessage(null);
      setSheet((s) => s && ({ ...s, rows: s.rows.map((r) => changes[r.studentId] ? { ...r, scores: { ...r.scores, ...changes[r.studentId] } } : r) }));
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); if (fileRef.current) fileRef.current.value = ""; }
  }

  return <div>
    <PageHeader title={sheet?.classSubject.subject ?? "Subject scores"} subtitle={sheet?.classSubject.class ?? "Enter scores for the class assigned to you."} actions={<Link href="/portal/teacher/subjects" className="duga-btn duga-btn--ghost duga-btn--sm">Back to My Subjects</Link>} />
    {error && <Alert tone="danger">{error}</Alert>}
    {message && <Alert tone="success">{message}</Alert>}
    {loading ? <Spinner size={28} /> : <>
      <Field label="Term">
        <Select value={termId} disabled={busy} onChange={async (e) => { if (Object.keys(dirty).length && !(await saveScores())) return; setTermId(e.target.value); }}>
          {terms.map((t) => <option key={t.id} value={t.id}>{t.name} · {t.session.name}{t.status === "ACTIVE" ? " (active)" : ""}</option>)}
        </Select>
      </Field>
      {sheet && <Card title={`Score entry · ${sheet.classSubject.class}`} actions={<div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <Button variant="outline" size="sm" onClick={downloadTemplate} disabled={busy || !sheet.canEdit}>Download CSV template</Button>
        <input ref={fileRef} type="file" accept=".csv,text/csv" hidden onChange={(e) => void uploadTemplate(e.target.files?.[0])} />
        <Button variant="outline" size="sm" onClick={() => fileRef.current?.click()} disabled={busy || !sheet.canEdit}>Upload completed CSV</Button>
        <Button size="sm" onClick={saveScores} loading={busy} disabled={!Object.keys(dirty).length || !sheet.canEdit}>Save scores{Object.keys(dirty).length ? ` (${Object.keys(dirty).length})` : ""}</Button>
      </div>}>
        {!sheet.windowOpen && <Alert tone="warning">The results entry window is closed for this term.</Alert>}
        {sheet.submitted && <Alert tone="info">All score components are locked by the school.</Alert>}
        {!sheet.config.components.length && <Alert tone="warning">Ask an admin to configure assessment columns for this section.</Alert>}
        <div style={{ overflowX: "auto" }}><table className="duga-table" style={{ width: "100%", minWidth: 680 }}>
          <thead><tr><th>Student</th>{sheet.config.components.map((c) => <th key={c.name}>{c.name}<div style={{ fontSize: 11, fontWeight: 400 }}>out of {c.max}{sheet.lockedComponents.includes(c.name) ? " · locked" : ""}</div></th>)}<th>CA</th><th>Exam</th><th>Total</th></tr></thead>
          <tbody>{sheet.rows.map((r) => { const totals = computeScoreTotals(sheet.config, r.scores); return <tr key={r.studentId}><td><strong>{r.name}</strong><div style={{ fontSize: 12, color: "var(--duga-muted)" }}>{r.admissionNumber ?? ""}</div>{r.blocked && <Badge tone="danger">Entry blocked</Badge>}</td>{sheet.config.components.map((c) => <td key={c.name}><input aria-label={`${c.name} for ${r.name}`} className="results-score-input" type="number" min={0} max={c.max} step="any" value={r.scores[c.name] ?? ""} disabled={busy || !sheet.canEdit || !sheet.windowOpen || sheet.lockedComponents.includes(c.name) || r.blocked} onChange={(e) => setScore(r.studentId, c, e.target.value)} /></td>)}<td>{Object.values(r.scores).some((v) => v !== null) ? totals.ca : "—"}</td><td>{Object.values(r.scores).some((v) => v !== null) ? totals.exam : "—"}</td><td><strong>{Object.values(r.scores).some((v) => v !== null) ? totals.total : "—"}</strong></td></tr>; })}</tbody>
        </table></div>
      </Card>}
    </>}
  </div>;
}
