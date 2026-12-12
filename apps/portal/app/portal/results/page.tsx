"use client";

import { useEffect, useRef, useState } from "react";
import { PageHeader, Card, Badge, Table, Alert, Spinner, EmptyState, Button, Field, Select, Input, Textarea, Modal, ProgressBar } from "@duga/ui";
import { computeScoreTotals, scoreMaximums } from "@duga/core";
import { api } from "@/lib/client/api";
import { downloadScoreWorkbook, readScoreWorkbook } from "@/lib/client/scoreWorkbook";
import { useSection } from "@/components/SectionContext";
import {
  downloadReportCardPdf,
  downloadReportCardsPdf,
  renderReportCardPreviewUrl,
  type ReportCardPdfConfig,
  type ReportCardPdfSchool,
  type ReportCardPdfGradeBand,
} from "@/lib/client/reportCardPdf";

// The seven traits on the school's printed behavioral-assessment grid,
// graded A-E — mirrors packages/core/src/server/reportCard.ts's
// DEFAULT_BEHAVIORAL_TRAITS (kept as a local copy since that module also
// pulls in Prisma, which client code can't import).
const DEFAULT_BEHAVIORAL_TRAITS = ["Neatness", "Punctuality", "Honesty", "Self Control", "Obedience", "Politeness", "Relationship with Others"];

// The five traits on the printed sheet's separate "Psychomotor & Affective
// Domain" grid — mirrors DEFAULT_PSYCHOMOTOR_TRAITS in
// packages/core/src/server/reportCard.ts, stored on the ReportCard's
// `coCurricular` field (not `psychomotor`, which holds the behavioral grid
// above).
const DEFAULT_PSYCHOMOTOR_TRAITS = ["Handwriting", "Sports/Games", "Verbal Fluency", "Leadership", "Musical Skill"];

interface ResultComponent {
  name: string;
  category: "CA" | "EXAM";
  max: number;
  order: number;
}

interface ResultConfig {
  id?: string;
  caCap: number;
  examCap: number;
  components: ResultComponent[];
}

interface ReportCard {
  id: string;
  termId?: string;
  classGroupId?: string | null;
  status: string;
  isPublished: boolean;
  isFormTeacher?: boolean;
  teacherSubmittedAt?: string | null;
  average: number | null;
  position: number | null;
  gpa?: number | null;
  classSize?: number | null;
  subjectCount?: number | null;
  term: { name: string; startDate?: string | null; endDate?: string | null; session?: { name: string } | null } | null;
  student: { id: string; photoUrl?: string | null; admissionNumber?: string; gender?: "MALE" | "FEMALE" | null; user: { firstName: string; lastName: string } };
  classGroup: { level: { name: string; section: string }; name: string } | null;
  access?: "granted" | "locked";
  gatedReason?: string | null;
  items?: Array<{
    id: string;
    subject: { name: string };
    ca: number | null;
    exam: number | null;
    total: number | null;
    grade: string | null;
    remark?: string | null;
    position?: number | null;
    classAverage?: number | null;
    componentScores?: Record<string, number> | null;
  }> | null;
  // Behavioral assessment: fixed trait name -> single-letter grade (A-E).
  psychomotor?: Record<string, string> | null;
  // Psychomotor & Affective Domain: same shape, separate grid.
  coCurricular?: Record<string, string> | null;
  attendanceRemark?: string | null;
  remark?: string | null;
  studentAge?: number | null;
  schoolDaysOpened?: number | null;
  daysPresent?: number | null;
  daysPresentOverride?: number | null;
  daysRecorded?: number | null;
  feesOwed?: number | string | null;
  nextTermFees?: number | string | null;
  feesPayableBy?: string | null;
  formMasterName?: string | null;
  formMasterSignatureUrl?: string | null;
  principalComment?: string | null;
  principalName?: string | null;
  principalDesignation?: string | null;
  principalSignatureUrl?: string | null;
}

interface TeacherClassSubject {
  id: string;
  subject: { name: string };
  classGroup: { id: string; level: { name: string }; name: string; students: Array<{ id: string; user: { firstName: string; lastName: string } }> };
}

interface TermOption { id: string; name: string; termNumber: number; status: string; session: { name: string } }

interface SubStatus {
  entered: number;
  submitted: number;
  total: number;
  allSubmitted: boolean;
}

interface SubmissionRow {
  classSubjectId: string;
  subjectName: string;
  className: string;
  status: SubStatus;
}

interface EntryRow {
  studentId: string;
  name: string;
  admissionNumber: string | null;
  scores: Record<string, number | null>;
  caTotal?: number | null;
  examTotal?: number | null;
  total?: number | null;
  submitted?: boolean;
  blocked?: boolean;
  blockedReason?: string | null;
}

interface EntrySheet {
  termId: string;
  windowOpen: boolean;
  canEdit: boolean;
  classSubject: { id: string; subject: string; class: string };
  config: ResultConfig;
  submitted: boolean;
  lockedComponents: string[];
  rows: EntryRow[];
}

// Orders class names like "Primary 1 A", "Primary 10 A" the way a human
// would (numerically), rather than the lexicographic sort that would put
// "Primary 10" before "Primary 2".
function classNameCompare(a: string, b: string): number {
  const parts = (s: string) => s.match(/\d+|\D+/g) ?? [s];
  const pa = parts(a);
  const pb = parts(b);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? "";
    const y = pb[i] ?? "";
    const nx = Number(x);
    const ny = Number(y);
    if (!Number.isNaN(nx) && !Number.isNaN(ny) && x !== "" && y !== "") {
      if (nx !== ny) return nx - ny;
    } else if (x !== y) {
      return x.localeCompare(y);
    }
  }
  return 0;
}

// Looks up a score's letter grade from the school's own configured scale
// (already loaded as `gradingScale`) rather than a hardcoded guess — stays
// correct whatever bands/labels this school actually uses.
function gradeFromScale(score: number, scale: ReportCardPdfGradeBand[]): string {
  const band = scale.find((b) => score >= b.min && score <= b.max);
  return band?.grade ?? "";
}

// A 6-step green -> red gradient keyed to a band's rank among the school's
// configured grade bands (best band first) — mirrors reportCardPdf.ts's own
// gradientColorForRank so the on-screen grade badges match the printed card.
function gradeBandColor(score: number | null | undefined, scale: ReportCardPdfGradeBand[]): string | undefined {
  if (score === null || score === undefined || score <= 0 || scale.length === 0) return undefined;
  const rank = scale.findIndex((b) => score >= b.min && score <= b.max);
  if (rank === -1) return undefined;
  const t = scale.length <= 1 ? 0 : rank / (scale.length - 1);
  return `hsl(${120 - 120 * t}, 62%, 88%)`;
}

export default function ResultsPage() {
  const [role, setRole] = useState<string>("");
  const [isHeadTeacher, setIsHeadTeacher] = useState(false);
  const [cards, setCards] = useState<ReportCard[]>([]);
  const [classSubjects, setClassSubjects] = useState<TeacherClassSubject[]>([]);
  const [terms, setTerms] = useState<TermOption[]>([]);
  const [activeTermId, setActiveTermId] = useState<string>("");
  const [prepareClassId, setPrepareClassId] = useState("");
  const [preparing, setPreparing] = useState(false);
  const [submissions, setSubmissions] = useState<Record<string, SubStatus>>({});
  const [config, setConfig] = useState<ResultConfig | null>(null);
  const [gradingScale, setGradingScale] = useState<ReportCardPdfGradeBand[]>([]);
  const [sheet, setSheet] = useState<EntrySheet | null>(null);
  const [sheetLoading, setSheetLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [rankMsg, setRankMsg] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [printClassId, setPrintClassId] = useState("");
  const [printTermId, setPrintTermId] = useState("");
  const { section } = useSection();

  // Report card details editor: behavioral grades, Form Master's/Principal's
  // comments and names, and the auto-computed (but overridable) fees fields.
  const [detailsTarget, setDetailsTarget] = useState<ReportCard | null>(null);
  const [detailsForm, setDetailsForm] = useState<{
    psychomotor: Record<string, string>;
    coCurricular: Record<string, string>;
    remark: string;
    principalComment: string;
    feesOwed: string;
    nextTermFees: string;
    feesPayableBy: string;
    daysPresent: string;
  }>({ psychomotor: {}, coCurricular: {}, remark: "", principalComment: "", feesOwed: "", nextTermFees: "", feesPayableBy: "", daysPresent: "" });
  const [detailsSaving, setDetailsSaving] = useState(false);

  // Admin: mark all draft report cards ready (flag to show publish buttons)
  const [configOpen, setConfigOpen] = useState(false);
  const [draft, setDraft] = useState<{ components: ResultComponent[] }>({ components: [] });

  // Report card builder: which sections render on the downloaded PDF, plus
  // the school letterhead needed to render it.
  const [school, setSchool] = useState<ReportCardPdfSchool | null>(null);
  const [reportCardConfig, setReportCardConfig] = useState<ReportCardPdfConfig | null>(null);
  const [builderOpen, setBuilderOpen] = useState(false);
  const [builderDraft, setBuilderDraft] = useState<ReportCardPdfConfig | null>(null);
  const [builderSaving, setBuilderSaving] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  useEffect(() => () => { if (previewUrl) URL.revokeObjectURL(previewUrl); }, [previewUrl]);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [downloadingClassPdf, setDownloadingClassPdf] = useState<string | null>(null);
  const [viewTarget, setViewTarget] = useState<ReportCard | null>(null);
  const [reportPreviewUrl, setReportPreviewUrl] = useState<string | null>(null);
  const [reportPreviewing, setReportPreviewing] = useState(false);
  useEffect(() => () => { if (reportPreviewUrl) URL.revokeObjectURL(reportPreviewUrl); }, [reportPreviewUrl]);

  const [autoSaveStatus, setAutoSaveStatus] = useState<"idle" | "pending" | "saving" | "saved" | "error">("idle");
  const [scoreError, setScoreError] = useState<string | null>(null);
  const dirtyScores = useRef(new Map<string, Record<string, number | null>>());
  const saveInFlight = useRef<Promise<boolean> | null>(null);
  const [workbookBusy, setWorkbookBusy] = useState(false);

  async function handleWorkbook(file?: File) {
    if (!sheet || !sheet.canEdit || !sheet.windowOpen || workbookBusy || saving || sheetLoading) return;
    setWorkbookBusy(true);
    setScoreError(null);
    try {
      if (!file) {
        await downloadScoreWorkbook(sheet);
        return;
      }
      const changes = await readScoreWorkbook(file, sheet);
      if (!(await persistScores())) return;
      const result = await api<{ count: number }>("results/saveScores", {
        method: "POST",
        loading: false,
        body: {
          classSubjectId: sheet.classSubject.id,
          termId: sheet.termId,
          patch: true,
          requireAll: true,
          components: sheet.config.components,
          rows: Array.from(changes, ([studentId, scores]) => ({ studentId, scores })),
        },
      });
      setSheet({ ...sheet, rows: sheet.rows.map((row) => ({
        ...row, scores: { ...row.scores, ...changes.get(row.studentId) },
      })) });
      setRankMsg(`Saved Excel marks for ${result.count} students.`);
    } catch (error) {
      setScoreError(error instanceof Error ? error.message : "Could not process the Excel workbook.");
    } finally {
      setWorkbookBusy(false);
    }
  }

  async function downloadPdf(rc: ReportCard) {
    if (!school || !reportCardConfig) return alert("Report card settings are still loading — try again in a moment.");
    setDownloadingId(rc.id);
    try {
      // reportCardConfig.sectionLabel reflects the admin's currently
      // selected section filter, which is blank whenever "All sections" is
      // selected — that's the wrong section for a specific student's card
      // regardless, so fall back to the section this student's own class
      // actually belongs to rather than leaving it off the sheet.
      const effectiveConfig = reportCardConfig.sectionLabel
        ? reportCardConfig
        : { ...reportCardConfig, sectionLabel: rc.classGroup ? `${rc.classGroup.level.section} Section`.toUpperCase() : null };
      await downloadReportCardPdf(
        school,
        effectiveConfig,
        {
          student: { ...rc.student.user, admissionNumber: rc.student.admissionNumber, photoUrl: rc.student.photoUrl, gender: rc.student.gender },
          className: rc.classGroup ? `${rc.classGroup.level.name} ${rc.classGroup.name}` : null,
          term: rc.term,
          sessionName: rc.term?.session?.name ?? null,
          average: rc.average,
          position: rc.position,
          classSize: rc.classSize ?? null,
          gpa: rc.gpa ?? null,
          items: rc.items ? rc.items.map((i) => ({ ...i, remark: i.remark ?? null, position: i.position ?? null })) : null,
          psychomotor: rc.psychomotor ?? null,
          coCurricular: rc.coCurricular ?? null,
          attendanceRemark: rc.attendanceRemark ?? null,
          studentAge: rc.studentAge ?? null,
          schoolDaysOpened: rc.schoolDaysOpened ?? null,
          daysPresent: rc.daysPresent ?? null,
          daysRecorded: rc.daysRecorded ?? null,
          feesOwed: rc.feesOwed !== undefined && rc.feesOwed !== null ? Number(rc.feesOwed) : null,
          nextTermFees: rc.nextTermFees !== undefined && rc.nextTermFees !== null ? Number(rc.nextTermFees) : null,
          feesPayableBy: rc.feesPayableBy ?? null,
          remark: rc.remark ?? null,
          formMasterName: rc.formMasterName ?? null,
          formMasterSignatureUrl: rc.formMasterSignatureUrl ?? null,
          principalComment: rc.principalComment ?? null,
          principalName: rc.principalName ?? null,
          principalDesignation: rc.principalDesignation ?? null,
          principalSignatureUrl: rc.principalSignatureUrl ?? null,
        },
        config?.components,
        gradingScale.length ? gradingScale : undefined,
      );
    } catch (e) {
      alert((e as Error).message);
    } finally {
      setDownloadingId(null);
    }
  }

  async function viewParentResult(rc: ReportCard) {
    if (!school || !reportCardConfig) return alert("Report card settings are still loading — try again in a moment.");
    setViewTarget(rc);
    setReportPreviewing(true);
    try {
      const effectiveConfig = reportCardConfig.sectionLabel
        ? reportCardConfig
        : { ...reportCardConfig, sectionLabel: rc.classGroup ? `${rc.classGroup.level.section} Section`.toUpperCase() : null };
      const editingThisCard = detailsTarget?.id === rc.id;
      const url = await renderReportCardPreviewUrl(school, effectiveConfig, {
        student: { ...rc.student.user, admissionNumber: rc.student.admissionNumber, photoUrl: rc.student.photoUrl, gender: rc.student.gender },
        className: rc.classGroup ? `${rc.classGroup.level.name} ${rc.classGroup.name}` : null,
        term: rc.term, sessionName: rc.term?.session?.name ?? null, average: rc.average,
        position: rc.position, classSize: rc.classSize ?? null, gpa: rc.gpa ?? null,
        items: rc.items ? rc.items.map((i) => ({ ...i, remark: i.remark ?? null, position: i.position ?? null })) : null,
        psychomotor: editingThisCard ? detailsForm.psychomotor : rc.psychomotor ?? null,
        coCurricular: editingThisCard ? detailsForm.coCurricular : rc.coCurricular ?? null,
        attendanceRemark: rc.attendanceRemark ?? null, studentAge: rc.studentAge ?? null,
        schoolDaysOpened: rc.schoolDaysOpened ?? null,
        daysPresent: editingThisCard && detailsForm.daysPresent !== "" ? Number(detailsForm.daysPresent) : rc.daysPresent ?? null,
        daysRecorded: rc.daysRecorded ?? null,
        feesOwed: rc.feesOwed != null ? Number(rc.feesOwed) : null,
        nextTermFees: rc.nextTermFees != null ? Number(rc.nextTermFees) : null,
        feesPayableBy: rc.feesPayableBy ?? null,
        remark: editingThisCard ? detailsForm.remark : rc.remark ?? null,
        formMasterName: rc.formMasterName ?? null, formMasterSignatureUrl: rc.formMasterSignatureUrl ?? null,
        principalComment: editingThisCard ? detailsForm.principalComment : rc.principalComment ?? null, principalName: rc.principalName ?? null,
        principalDesignation: rc.principalDesignation ?? null, principalSignatureUrl: rc.principalSignatureUrl ?? null,
      }, config?.components, gradingScale.length ? gradingScale : undefined);
      if (reportPreviewUrl) URL.revokeObjectURL(reportPreviewUrl);
      setReportPreviewUrl(url);
    } catch (e) {
      setViewTarget(null);
      alert((e as Error).message);
    } finally { setReportPreviewing(false); }
  }

  function closePreview() {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setPreviewUrl(null);
  }

  function openBuilder() {
    setBuilderDraft(
      reportCardConfig ?? {
        showCognitive: true,
        showPsychomotor: true,
        showAttendance: true,
        showFees: true,
        showLogo: true,
        showWatermark: false,
        motto: null,
        town: null,
        state: null,
        sectionLabel: null,
      },
    );
    closePreview();
    setBuilderOpen(true);
  }

  async function saveBuilder() {
    if (!builderDraft) return;
    setBuilderSaving(true);
    try {
      await api("results/saveReportCardConfig", { method: "POST", body: builderDraft });
      setReportCardConfig(builderDraft);
      setBuilderOpen(false);
      closePreview();
    } catch (e) {
      alert((e as Error).message);
    } finally {
      setBuilderSaving(false);
    }
  }

  // Preview the current (possibly unsaved) toggle state on a sample report
  // card, rendered inline in the panel rather than a new tab/window — a
  // popup opened after the async PDF build loses the browser's "user
  // gesture" and gets silently blocked by most browsers regardless of how
  // it's opened, so an embedded <iframe> is the reliable option here.
  async function previewBuilder() {
    if (!builderDraft || !school) return;
    setPreviewing(true);
    try {
      const url = await renderReportCardPreviewUrl(school, builderDraft);
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      setPreviewUrl(url);
    } catch (e) {
      alert((e as Error).message);
    } finally {
      setPreviewing(false);
    }
  }

  const BEHAVIORAL_GRADES = ["A", "B", "C", "D", "E"];

  function detailsFormFrom(rc: ReportCard, remarkOverride?: string) {
    const storedTraits = rc.psychomotor && Object.keys(rc.psychomotor).length ? rc.psychomotor : {};
    const traitNames = Object.keys(storedTraits).length ? Object.keys(storedTraits) : DEFAULT_BEHAVIORAL_TRAITS;
    const psychomotor = Object.fromEntries(
      traitNames.map((t) => [t, BEHAVIORAL_GRADES.includes(storedTraits[t] ?? "") ? storedTraits[t]! : ""]),
    );
    const storedCoCurricular = rc.coCurricular && Object.keys(rc.coCurricular).length ? rc.coCurricular : {};
    const coCurricularNames = Object.keys(storedCoCurricular).length ? Object.keys(storedCoCurricular) : DEFAULT_PSYCHOMOTOR_TRAITS;
    const coCurricular = Object.fromEntries(
      coCurricularNames.map((t) => [t, BEHAVIORAL_GRADES.includes(storedCoCurricular[t] ?? "") ? storedCoCurricular[t]! : ""]),
    );
    return {
      psychomotor,
      coCurricular,
      remark: remarkOverride ?? rc.remark ?? "",
      principalComment: rc.principalComment ?? "",
      feesOwed: rc.feesOwed !== undefined && rc.feesOwed !== null ? String(rc.feesOwed) : "",
      nextTermFees: rc.nextTermFees !== undefined && rc.nextTermFees !== null ? String(rc.nextTermFees) : "",
      feesPayableBy: rc.feesPayableBy ? rc.feesPayableBy.slice(0, 10) : "",
      daysPresent: rc.daysPresentOverride !== undefined && rc.daysPresentOverride !== null ? String(rc.daysPresentOverride) : "",
    };
  }

  function openDetails(rc: ReportCard) {
    setDetailsForm(detailsFormFrom(rc));
    setDetailsTarget(rc);
  }

  async function saveDetails(): Promise<boolean> {
    if (!detailsTarget) return false;
    setDetailsSaving(true);
    try {
      const body = {
        ...(role !== "TEACHER" || detailsTarget.isFormTeacher ? {
          psychomotor: detailsForm.psychomotor,
          coCurricular: detailsForm.coCurricular,
          remark: detailsForm.remark,
          daysPresent: detailsForm.daysPresent === "" ? (detailsTarget.daysPresentOverride != null ? null : undefined) : Number(detailsForm.daysPresent),
        } : {}),
        ...(role === "TEACHER" && isHeadTeacher ? { principalComment: detailsForm.principalComment } : {}),
        ...(role === "TEACHER" ? {} : {
          principalComment: detailsForm.principalComment,
          feesOwed: detailsForm.feesOwed === "" ? undefined : Number(detailsForm.feesOwed),
          nextTermFees: detailsForm.nextTermFees === "" ? undefined : Number(detailsForm.nextTermFees),
          feesPayableBy: detailsForm.feesPayableBy || undefined,
        }),
      };
      await api(`results/${detailsTarget.id}/updateDetails`, { method: "POST", body });
      setCards((old) => old.map((card) => (card.id === detailsTarget.id ? { ...card, ...body, ...(body.daysPresent !== undefined ? { daysPresentOverride: body.daysPresent } : {}) } : card)));
      setDetailsTarget(null);
      return true;
    } catch (e) {
      alert((e as Error).message);
      return false;
    } finally {
      setDetailsSaving(false);
    }
  }

  async function saveAndSubmitDetails() {
    const target = detailsTarget;
    if (!target || !(await saveDetails())) return;
    try {
      await api(`results/${target.id}/submitToAdmin`, { method: "POST" });
      setCards((old) => old.map((card) => card.id === target.id ? { ...card, teacherSubmittedAt: new Date().toISOString() } : card));
    } catch (e) { alert((e as Error).message); }
  }

  async function draftRemark(rc: ReportCard) {
    try {
      const d = await api<{ reply: string }>("ai/remark", {
        method: "POST",
        body: {
          reportCardId: rc.id,
          studentName: `${rc.student.user.firstName} ${rc.student.user.lastName}`,
          className: rc.classGroup ? `${rc.classGroup.level.name} ${rc.classGroup.name}` : undefined,
          average: rc.average != null ? String(Number(rc.average).toFixed(1)) : undefined,
          grade: rc.average != null ? gradeFromScale(Number(rc.average), gradingScale) : undefined,
        },
      });
      // Open the same details editor pre-filled with the AI draft so the
      // reviewer can read/edit it (and everything else) before saving,
      // instead of a blind window.prompt.
      setDetailsForm(detailsFormFrom(rc, d.reply));
      setDetailsTarget(rc);
    } catch (e) {
      alert((e as Error).message);
    }
  }

  // Same idea as draftRemark, but fills the field in place while the
  // details modal is already open, rather than reopening it.
  async function draftClassTeacherComment() {
    if (!detailsTarget) return;
    try {
      const d = await api<{ reply: string }>("ai/remark", {
        method: "POST",
        body: {
          reportCardId: detailsTarget.id,
          studentName: `${detailsTarget.student.user.firstName} ${detailsTarget.student.user.lastName}`,
          className: detailsTarget.classGroup ? `${detailsTarget.classGroup.level.name} ${detailsTarget.classGroup.name}` : undefined,
          average: detailsTarget.average != null ? String(Number(detailsTarget.average).toFixed(1)) : undefined,
          grade: detailsTarget.average != null ? gradeFromScale(Number(detailsTarget.average), gradingScale) : undefined,
        },
      });
      setDetailsForm((f) => ({ ...f, remark: d.reply }));
    } catch (e) {
      alert((e as Error).message);
    }
  }

  async function draftPrincipalComment() {
    if (!detailsTarget) return;
    try {
      const d = await api<{ reply: string }>("ai/remark", {
        method: "POST",
        body: {
          reportCardId: detailsTarget.id,
          studentName: `${detailsTarget.student.user.firstName} ${detailsTarget.student.user.lastName}`,
          className: detailsTarget.classGroup ? `${detailsTarget.classGroup.level.name} ${detailsTarget.classGroup.name}` : undefined,
          average: detailsTarget.average != null ? String(Number(detailsTarget.average).toFixed(1)) : undefined,
          grade: detailsTarget.average != null ? gradeFromScale(Number(detailsTarget.average), gradingScale) : undefined,
          voice: "principal",
        },
      });
      setDetailsForm((f) => ({ ...f, principalComment: d.reply }));
    } catch (e) {
      alert((e as Error).message);
    }
  }

  useEffect(() => {
    void section;
    api<{
      role: string;
      isHeadTeacher?: boolean;
      reportCards?: ReportCard[];
      classSubjects?: TeacherClassSubject[];
      terms?: TermOption[];
      activeTermId?: string;
      config?: ResultConfig;
      submissions?: Record<string, SubStatus>;
      school?: ReportCardPdfSchool;
      reportCardConfig?: ReportCardPdfConfig;
      gradingScale?: ReportCardPdfGradeBand[];
    }>("results")
      .then((d) => {
        setRole(d.role);
        setIsHeadTeacher(d.isHeadTeacher ?? false);
        setCards(d.reportCards ?? []);
        setClassSubjects(d.classSubjects ?? []);
        setTerms(d.terms ?? []);
        setActiveTermId(d.activeTermId ?? "");
        setConfig(d.config ?? null);
        setSubmissions(d.submissions ?? {});
        setSchool(d.school ?? null);
        setReportCardConfig(d.reportCardConfig ?? null);
        setGradingScale(d.gradingScale ?? []);
      })
      .catch((e) => setError(e.message))
      .finally(() => setLoading(false));
  }, [section]);

  async function openSheet(csId: string, termIdOverride?: string) {
    const termId = termIdOverride ?? activeTermId;
    if (!termId) {
      setRankMsg("No active term selected. Ask an admin to set the term in Settings.");
      return;
    }
    setSheetLoading(true);
    setError(null);
    if (!(await persistScores())) {
      setSheetLoading(false);
      return;
    }
    setRankMsg("");
    try {
      const data = await api<EntrySheet>("results/entrySheet", {
        method: "POST",
        body: { classSubjectId: csId, termId },
      });
      setScoreError(null);
      setAutoSaveStatus("idle");
      setSheet(data);

    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSheetLoading(false);
    }
  }

  async function persistScores(): Promise<boolean> {
    while (saveInFlight.current) await saveInFlight.current;
    if (!sheet || dirtyScores.current.size === 0) return true;

    const changes = [...dirtyScores.current];
    setAutoSaveStatus("saving");
    setScoreError(null);
    const request = (async () => {
      try {
        const result = await api<{ skipped: string[]; ignoredComponents?: string[] }>("results/saveScores", {
          method: "POST",
          loading: false,
          body: {
            classSubjectId: sheet.classSubject.id,
            termId: sheet.termId,
            patch: true,
            rows: changes.map(([studentId, scores]) => ({ studentId, scores })),
          },
        });
        const skipped = new Set(result.skipped);
        const ignored = new Set(result.ignoredComponents);
        for (const [studentId, scores] of changes) {
          const pending = dirtyScores.current.get(studentId);
          if (!pending || skipped.has(studentId)) continue;
          const remaining = Object.fromEntries(Object.entries(pending).filter(([component, value]) =>
            ignored.has(component) || !Object.hasOwn(scores, component) || scores[component] !== value,
          ));
          if (Object.keys(remaining).length) dirtyScores.current.set(studentId, remaining);
          else dirtyScores.current.delete(studentId);
        }
        if (skipped.size || ignored.size) {
          throw new Error("Some marks were skipped because the roster or assessment locks changed. Reopen the sheet to see the current setup. Marks already saved will be kept.");
        }
        setAutoSaveStatus(dirtyScores.current.size ? "pending" : "saved");
        return true;
      } catch (e) {
        setAutoSaveStatus("error");
        setScoreError((e as Error).message);
        return false;
      }
    })();
    saveInFlight.current = request;
    try {
      return await request;
    } finally {
      saveInFlight.current = null;
    }
  }

  useEffect(() => {
    if (!sheet || autoSaveStatus !== "pending" || saving || sheetLoading) return;
    const timer = setTimeout(() => void persistScores(), 1500);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sheet, autoSaveStatus, saving, sheetLoading]);

  useEffect(() => {
    if (autoSaveStatus === "idle" || autoSaveStatus === "saved") return;
    const warnUnsaved = (event: BeforeUnloadEvent) => {
      if (!dirtyScores.current.size) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warnUnsaved);
    return () => window.removeEventListener("beforeunload", warnUnsaved);
  }, [autoSaveStatus]);

  function setRow(r: EntryRow, comp: string, val: string) {
    if (!sheet || sheet.lockedComponents.includes(comp)) return;
    const max = sheet.config.components.find((c) => c.name === comp)!.max;
    const value = val === "" ? null : Math.max(0, Math.min(Number(val), max));
    if (value !== null && !Number.isFinite(value)) return;
    dirtyScores.current.set(r.studentId, { ...dirtyScores.current.get(r.studentId), [comp]: value });
    setAutoSaveStatus("pending");
    setSheet({
      ...sheet,
      rows: sheet.rows.map((row) => row.studentId === r.studentId ? { ...row, scores: { ...row.scores, [comp]: value } } : row),
    });
  }

  async function closeSheet(termId?: string) {
    setSheetLoading(true);
    try {
      if (!(await persistScores())) return;
      setSheet(null);
      if (termId !== undefined) setActiveTermId(termId);
    } finally {
      setSheetLoading(false);
    }
  }

  async function submitSheet() {
    if (!sheet) return;
    setSaving(true);
    setError(null);
    setRankMsg("");
    try {
      if (!(await persistScores())) return;
      const res = await api<{ locked: string[]; fullyLocked: boolean }>("results/submitScores", { method: "POST", body: { classSubjectId: sheet.classSubject.id, termId: sheet.termId } });
      setSheet((s) => (s ? { ...s, submitted: res.fullyLocked, lockedComponents: [...new Set([...s.lockedComponents, ...res.locked])], rows: s.rows.map((r) => ({ ...r, submitted: res.fullyLocked })) } : s));
      setRankMsg("Locked.");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  // Lock (or, for an admin, reopen) just one assessment component instead of
  // the whole subject — "assignments can be locked independently while tests
  // and exams remain open for progressive entry".
  async function lockComponent(name: string) {
    if (!sheet) return;
    setSaving(true);
    setError(null);
    try {
      if (!(await persistScores())) return;
      const res = await api<{ locked: string[]; fullyLocked: boolean }>("results/submitScores", { method: "POST", body: { classSubjectId: sheet.classSubject.id, termId: sheet.termId, component: name } });
      setSheet((s) => (s ? { ...s, submitted: res.fullyLocked, lockedComponents: [...new Set([...s.lockedComponents, ...res.locked])] } : s));
      setRankMsg(`"${name}" locked.`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  async function reopenComponent(name: string) {
    if (!sheet) return;
    setError(null);
    try {
      await api("results/reopenScores", { method: "POST", body: { classSubjectId: sheet.classSubject.id, termId: sheet.termId, component: name } });
      setSheet((s) => (s ? { ...s, submitted: false, lockedComponents: s.lockedComponents.filter((c) => c !== name) } : s));
      setRankMsg(`"${name}" reopened for editing.`);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  // ---- Admin: config editor ----
  function openConfig() {
    if (!config) return;
    setDraft({ components: config.components.map((c) => ({ ...c })) });
    setConfigOpen(true);
  }

  async function saveConfig() {
    setSaving(true);
    setError(null);
    try {
      const saved = await api<ResultConfig>("results/saveConfig", {
        method: "POST",
        body: { section: section ?? "", components: draft.components.map((c, i) => ({ ...c, order: i })) },
      });
      setConfigOpen(false);
      setConfig(saved);
      setRankMsg("Result contents updated.");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  async function reopenSubject(csId: string) {
    if (!activeTermId && terms.length) setActiveTermId(terms.find((t) => t.status === "ACTIVE")?.id ?? terms[0]?.id ?? "");
    const termId = activeTermId || terms[0]?.id || "";
    if (!termId) return alert("No term selected.");
    try {
      await api("results/reopenScores", { method: "POST", body: { classSubjectId: csId, termId } });
      setSubmissions((prev) => ({ ...prev, [csId]: { entered: prev[csId]?.entered ?? 0, total: prev[csId]?.total ?? 0, submitted: 0, allSubmitted: false } }));
      setRankMsg("Subject reopened — teachers can edit scores again.");
    } catch (e) {
      alert((e as Error).message);
    }
  }

  async function deleteSubjectScores(csId: string, subjectLabel: string) {
    if (!activeTermId && terms.length) setActiveTermId(terms.find((t) => t.status === "ACTIVE")?.id ?? terms[0]?.id ?? "");
    const termId = activeTermId || terms[0]?.id || "";
    if (!termId) return alert("No term selected.");
    if (!confirm(`Permanently delete all entered scores for ${subjectLabel} this term? This cannot be undone.`)) return;
    try {
      await api("results/deleteScores", { method: "POST", body: { classSubjectId: csId, termId } });
      setSubmissions((prev) => ({ ...prev, [csId]: { entered: 0, total: prev[csId]?.total ?? 0, submitted: 0, allSubmitted: false } }));
      setRankMsg("Subject scores deleted.");
    } catch (e) {
      alert((e as Error).message);
    }
  }

  async function publishStudent(rc: ReportCard) {
    if (!rc.termId) return;
    if (!confirm(`Publish the report card for ${rc.student.user.firstName} ${rc.student.user.lastName}?`)) return;
    try {
      await api("results/publishStudent", { method: "POST", body: { studentId: rc.student.id, termId: rc.termId } });
      loadData();
    } catch (e) {
      alert((e as Error).message);
    }
  }

  async function prepareClassResults() {
    if (!prepareClassId || !activeTermId) {
      setRankMsg("Choose a class and active term first.");
      return;
    }
    if (!(await persistScores())) return;
    setPreparing(true);
    setRankMsg("");
    try {
      const result = await api<{ count: number }>("results/collate", {
        method: "POST",
        body: { classGroupId: prepareClassId, termId: activeTermId },
      });
      setRankMsg(`${result.count} report cards prepared from saved subject scores.`);
      await loadData();
    } catch (e) {
      setRankMsg((e as Error).message);
    } finally {
      setPreparing(false);
    }
  }

  function downloadClassCsv(rows: ReportCard[], className: string) {
    const subjects = [...new Set(rows.flatMap((rc) => (rc.items ?? []).map((item) => item.subject.name)))].sort();
    const components = config?.components.map((component) => component.name) ?? [];
    const headers = ["Class", "Term", "Student", "Admission number", "Average", "Position", ...subjects.flatMap((subject) => [...components.map((component) => `${subject} ${component}`), `${subject} CA`, `${subject} Exam`, `${subject} Total`, `${subject} Grade`]), "Teacher comment", "Principal comment"];
    const quote = (value: unknown) => `"${String(value ?? "").replaceAll('"', '""')}"`;
    const lines = [headers, ...rows.map((rc) => {
      const bySubject = new Map((rc.items ?? []).map((item) => [item.subject.name, item]));
      return [className, rc.term?.name, `${rc.student.user.lastName} ${rc.student.user.firstName}`, rc.student.admissionNumber, rc.average, rc.position,
        ...subjects.flatMap((subject) => {
          const item = bySubject.get(subject);
          return [...components.map((component) => item?.componentScores?.[component]), item?.ca, item?.exam, item?.total, item?.grade];
        }), rc.remark, rc.principalComment];
    })];
    const blob = new Blob(["\uFEFF", lines.map((line) => line.map(quote).join(",")).join("\r\n")], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${className} results.csv`.replace(/[\\/:*?"<>|]/g, "-");
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function downloadClassPdf(rows: ReportCard[], className: string) {
    if (!school || !reportCardConfig) return alert("Report card settings are still loading — try again in a moment.");
    setDownloadingClassPdf(className);
    try {
      const reportCards = rows.map((rc) => ({
        student: { ...rc.student.user, admissionNumber: rc.student.admissionNumber, photoUrl: rc.student.photoUrl, gender: rc.student.gender },
        className: rc.classGroup ? `${rc.classGroup.level.name} ${rc.classGroup.name}` : null,
        term: rc.term,
        sessionName: rc.term?.session?.name ?? null,
        average: rc.average,
        position: rc.position,
        classSize: rc.classSize ?? null,
        gpa: rc.gpa ?? null,
        items: rc.items ? rc.items.map((item) => ({ ...item, remark: item.remark ?? null, position: item.position ?? null })) : null,
        psychomotor: rc.psychomotor ?? null,
        coCurricular: rc.coCurricular ?? null,
        attendanceRemark: rc.attendanceRemark ?? null,
        studentAge: rc.studentAge ?? null,
        schoolDaysOpened: rc.schoolDaysOpened ?? null,
        daysPresent: rc.daysPresent ?? null,
        daysRecorded: rc.daysRecorded ?? null,
        feesOwed: rc.feesOwed != null ? Number(rc.feesOwed) : null,
        nextTermFees: rc.nextTermFees != null ? Number(rc.nextTermFees) : null,
        feesPayableBy: rc.feesPayableBy ?? null,
        remark: rc.remark ?? null,
        formMasterName: rc.formMasterName ?? null,
        formMasterSignatureUrl: rc.formMasterSignatureUrl ?? null,
        principalComment: rc.principalComment ?? null,
        principalName: rc.principalName ?? null,
        principalDesignation: rc.principalDesignation ?? null,
        principalSignatureUrl: rc.principalSignatureUrl ?? null,
      }));
      const sections = new Set(rows.map((rc) => rc.classGroup?.level.section).filter(Boolean));
      const sectionLabel = sections.size === 1 ? `${[...sections][0]} Section`.toUpperCase() : reportCardConfig.sectionLabel;
      await downloadReportCardsPdf(
        school,
        { ...reportCardConfig, sectionLabel },
        reportCards,
        config?.components,
        gradingScale.length ? gradingScale : undefined,
        `${className} results${printTermId ? ` - ${rows[0]?.term?.name ?? "term"}` : ""}.pdf`.replace(/[\\/:*?"<>|]/g, "-"),
      );
    } catch (e) {
      alert((e as Error).message);
    } finally {
      setDownloadingClassPdf(null);
    }
  }

  async function loadData() {
    try {
      const d = await api<{ reportCards?: ReportCard[]; config?: ResultConfig; submissions?: Record<string, SubStatus> }>("results");
      setCards(d.reportCards ?? []);
      setConfig(d.config ?? null);
      setSubmissions(d.submissions ?? {});
    } catch (e) {
      setError((e as Error).message);
    }
  }

  if (error && !role) return <Alert tone="danger">{error}</Alert>;
  if (loading) return <Spinner size={28} />;

  const displayedCards = cards.filter((rc) => (!printClassId || rc.classGroupId === printClassId) && (!printTermId || rc.termId === printTermId));
  const printClasses = Array.from(new Map(cards.filter((rc) => rc.classGroupId && rc.classGroup).map((rc) => [rc.classGroupId!, rc.classGroup!])).entries());
  const printTerms = Array.from(new Map(cards.filter((rc) => rc.termId && rc.term).map((rc) => [rc.termId!, rc.term!])).entries());
  const cardsByClass = Array.from(
    displayedCards.reduce((map, rc) => {
      const className = rc.classGroup ? `${rc.classGroup.level.name} ${rc.classGroup.name}` : "Unassigned";
      const list = map.get(className) ?? [];
      list.push(rc);
      map.set(className, list);
      return map;
    }, new Map<string, ReportCard[]>()),
  ).sort(([a], [b]) => classNameCompare(a, b));

  const submissionRows: SubmissionRow[] = [];
  for (const cs of classSubjects) {
    const status = submissions[cs.id] ?? { entered: 0, submitted: 0, total: cs.classGroup.students.length, allSubmitted: false };
    submissionRows.push({ classSubjectId: cs.id, subjectName: cs.subject.name, className: `${cs.classGroup.level.name} ${cs.classGroup.name}`, status });
  }
  const submissionsByClass = Array.from(
    submissionRows.reduce((map, row) => {
      const list = map.get(row.className) ?? [];
      list.push(row);
      map.set(row.className, list);
      return map;
    }, new Map<string, SubmissionRow[]>()),
  ).sort(([a], [b]) => classNameCompare(a, b));
  const resultClasses = [...new Map(classSubjects.map((cs) => [cs.classGroup.id, cs.classGroup])).values()]
    .sort((a, b) => classNameCompare(`${a.level.name} ${a.name}`, `${b.level.name} ${b.name}`));

  const draftMaximums = scoreMaximums(draft.components);
  const savedStudents = sheet?.rows.filter((row) =>
    sheet.config.components.length > 0 && !dirtyScores.current.has(row.studentId) &&
    sheet.config.components.every((component) => typeof row.scores[component.name] === "number"),
  ).length ?? 0;
  const studentCount = sheet?.rows.length ?? 0;
  const savedPercent = studentCount ? Math.round(100 * savedStudents / studentCount) : 0;

  return (
    <div className="results-page" aria-busy={workbookBusy}>
      <PageHeader
        title={role === "PARENT" ? "Results & Report Cards" : role === "STUDENT" ? "My Results" : "Results"}
        subtitle={
          role === "PARENT"
            ? "Your children's published term report cards."
            : role === "STUDENT"
              ? "Your published term report cards."
              : role === "TEACHER"
                ? "Review each child’s parent-facing result, add class-teacher comments and assessments, then save or submit it to the school."
                : "Administrators review and publish report cards. Subject teachers enter scores from My Subjects."
        }
        actions={
          role === "ADMIN" || role === "OWNER" ? (
            <div style={{ display: "flex", gap: 8 }}>
              <Button variant="outline" onClick={openBuilder}>
                Report card builder
              </Button>
              <Button variant="outline" onClick={openConfig}>
                Configure result contents
              </Button>
            </div>
          ) : undefined
        }
      />

      {error && <Alert tone="danger">{error}</Alert>}

      {(role === "ADMIN" || role === "OWNER") && (
        <Card title="Prepare class report cards" style={{ marginBottom: 24 }}>
          <p style={{ marginTop: 0, color: "var(--duga-muted)" }}>Select a class and term to prepare report cards from saved subject scores. Class teachers can then review each child, add comments and assessments, and submit the results for admin review.</p>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(min(100%,220px),1fr))", gap: 12, alignItems: "end" }}>
            <Field label="Class"><Select value={prepareClassId} onChange={(event) => setPrepareClassId(event.target.value)}><option value="">Select a class</option>{resultClasses.map((group) => <option key={group.id} value={group.id}>{group.level.name} {group.name}</option>)}</Select></Field>
            <Field label="Term"><Select value={activeTermId} disabled={!terms.length} onChange={(event) => setActiveTermId(event.target.value)}>{terms.map((term) => <option key={term.id} value={term.id}>{term.name} · {term.session.name}</option>)}</Select></Field>
            <Button variant="accent" loading={preparing} disabled={!prepareClassId || !activeTermId} onClick={() => void prepareClassResults()}>Prepare report cards</Button>
          </div>
          {rankMsg && <Alert tone={rankMsg.includes("prepared") || rankMsg.includes("Saved") ? "success" : "info"}>{rankMsg}</Alert>}
        </Card>
      )}

      {/* Staff can open score sheets from their teaching assignments or the submissions overview. */}
      {(role === "ADMIN" || role === "OWNER") && sheet && (
        <Card
          className="results-entry-card"
          title={`${sheet.classSubject.subject} — ${sheet.classSubject.class} · ${terms.find((term) => term.id === sheet.termId)?.name ?? "Selected term"}`}
          actions={
            <div className="results-entry-actions">
              {(role === "ADMIN" || role === "OWNER") && (
                sheet.submitted ? (
                  <Badge tone="success">Fully locked</Badge>
                ) : (
                  <Button variant="accent" size="sm" onClick={submitSheet} disabled={workbookBusy || saving || sheetLoading}>
                    {saving ? "Locking…" : "Lock all"}
                  </Button>
                )
              )}
              {sheet.canEdit && (
                <>
                  {autoSaveStatus === "saved" && <span role="status">Saved</span>}
                  {autoSaveStatus !== "idle" && autoSaveStatus !== "saved" && (
                    <Button size="sm" loading={autoSaveStatus === "saving"} disabled={workbookBusy || saving || sheetLoading} onClick={() => void persistScores()}>Save scores</Button>
                  )}
                </>
              )}
              <Button variant="outline" size="sm" disabled={workbookBusy || saving || sheetLoading} onClick={() => void closeSheet()}>Close</Button>
            </div>
          }
          style={{ marginBottom: 24 }}
        >
          {rankMsg && <Alert tone={rankMsg.includes("Saved") || rankMsg.includes("Submitted") || rankMsg.includes("updated") ? "success" : "info"}>{rankMsg}</Alert>}
          {!sheet.windowOpen && <Alert tone="warning">The results entry window is closed for this term.</Alert>}
          {scoreError && <Alert tone="danger">{scoreError}</Alert>}
          {!sheet.config.components.length && (
            <Alert tone="warning">Ask an admin to configure assessment columns for this section.</Alert>
          )}
          <div className="results-sheet-tools">
            <div role="status">
              <progress max={100} value={savedPercent} aria-label="Students with all marks saved" />
              <div>{savedStudents} of {studentCount} students fully saved ({savedPercent}%). {studentCount - savedStudents} remaining.</div>
            </div>
            {sheet.config.components.length > 0 && sheet.canEdit && sheet.windowOpen && !sheet.submitted && (
              <div className="results-workbook-actions">
                <Button size="sm" variant="outline" disabled={workbookBusy || saving} onClick={() => void handleWorkbook()}>Download Excel template</Button>
                <label>
                  Upload completed Excel sheet
                  <input type="file" accept=".xlsx" disabled={workbookBusy || saving} onChange={(event) => {
                    const file = event.target.files?.[0];
                    event.target.value = "";
                    if (file) void handleWorkbook(file);
                  }} />
                </label>
              </div>
            )}
          </div>
          {scoreError && autoSaveStatus === "error" && (
            <Button variant="outline" size="sm" onClick={() => {
              if (!window.confirm("Discard unsaved score edits and close this sheet?")) return;
              dirtyScores.current.clear();
              setSheet(null);
            }}>Discard unsaved edits</Button>
          )}
          {!sheet.rows.length && <EmptyState title="No active students" hint="Enroll students in this class to enter scores." />}
          {sheetLoading ? (
            <Spinner size={24} />
          ) : (
            <div className="results-sheet-scroll" tabIndex={0} aria-label="Score sheet, scroll horizontally for more columns">
              <table className="duga-table" style={{ width: "100%", borderCollapse: "collapse", minWidth: 760 }}>
                <thead>
                  <tr>
                    <th>#</th>
                    <th>Student</th>
                    {sheet.config.components.map((c) => {
                      const isLocked = sheet.lockedComponents.includes(c.name);
                      return (
                        <th key={c.name} style={{ width: 84 }} title={`Max ${c.max}`}>
                          <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 3 }}>
                            <span>{c.name} {c.category === "EXAM" ? `(${c.max})` : ""}</span>
                            {isLocked ? (
                              <span style={{ display: "flex", alignItems: "center", gap: 4 }}>
                                <span style={{ fontSize: 10, fontWeight: 700, color: "var(--duga-muted)" }}>🔒 Locked</span>
                                {(role === "ADMIN" || role === "OWNER") && (
                                  <button className="duga-btn duga-btn--sm duga-btn--ghost" style={{ fontSize: 10, padding: "0 4px" }} disabled={workbookBusy || saving || sheetLoading} onClick={() => reopenComponent(c.name)}>
                                    Reopen
                                  </button>
                                )}
                              </span>
                            ) : (
                              (role === "ADMIN" || role === "OWNER") && (
                                <button className="duga-btn duga-btn--sm duga-btn--ghost" style={{ fontSize: 10, padding: "0 4px" }} disabled={workbookBusy || saving || sheetLoading} onClick={() => lockComponent(c.name)}>
                                  Lock
                                </button>
                              )
                            )}
                          </div>
                        </th>
                      );
                    })}
                    <th>CA / {sheet.config.caCap}</th><th>Exam / {sheet.config.examCap}</th><th>Total / {sheet.config.caCap + sheet.config.examCap}</th>
                  </tr>
                </thead>
                <tbody>
                  {sheet.rows.map((r, i) => {
                    const totals = computeScoreTotals(sheet.config, r.scores);
                    return (
                      <tr key={r.studentId}>
                        <td>{i + 1}</td>
                        <td>
                          <div style={{ fontWeight: 600 }}>{r.name}</div>
                          <div style={{ fontSize: 12, color: "var(--duga-muted)" }}>{r.admissionNumber ?? ""}</div>
                          {r.blocked && (
                            <div title={r.blockedReason ?? "Blocked by admin"} style={{ marginTop: 3 }}>
                              <Badge tone="danger">🔒 Result entry blocked</Badge>
                            </div>
                          )}
                        </td>
                        {sheet.config.components.map((c) => (
                          <td key={c.name}>
                            <input
                              type="number"
                              step="any"
                              min={0}
                              max={c.max}
                              disabled={workbookBusy || saving || !sheet.windowOpen || sheet.lockedComponents.includes(c.name) || !sheet.canEdit || r.blocked}
                              aria-label={`${c.name} for ${r.name}, out of ${c.max}`}
                              className="results-score-input"
                              value={r.scores[c.name] ?? ""}
                              onChange={(e) => setRow(r, c.name, e.target.value)}
                            />
                          </td>
                        ))}
                        <td>{sheet.config.components.some((c) => c.category === "CA" && typeof r.scores[c.name] === "number") ? totals.ca : "—"}</td><td>{sheet.config.components.some((c) => c.category === "EXAM" && typeof r.scores[c.name] === "number") ? totals.exam : "—"}</td><td style={{ fontWeight: 700 }}>{Object.values(r.scores).some((score) => score !== null) ? totals.total : "—"}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              <div style={{ marginTop: 10, fontSize: 12.5, color: "var(--duga-muted)" }}>
                Marks are added directly. CA is out of {sheet.config.caCap} and exam is out of {sheet.config.examCap}. Lock a component independently, or reopen one you have already locked — the rest stay untouched either way.
              </div>
            </div>
          )}
        </Card>
      )}

      {/* Admin submissions overview — grouped by class rather than one long
          flat table of every class×subject combination in the school. */}
      {(role === "ADMIN" || role === "OWNER") && submissionRows.length > 0 && (
        <Card title={`Subject submissions (${submissionsByClass.length} classes)`} style={{ marginBottom: 24 }}>
          {submissionsByClass.map(([className, rows]) => {
            const fullySubmitted = rows.filter((r) => r.status.allSubmitted).length;
            return (
              <details key={className} open={submissionsByClass.length <= 3} style={{ marginBottom: 10 }}>
                <summary
                  style={{
                    cursor: "pointer",
                    padding: "10px 12px",
                    borderRadius: 8,
                    background: "var(--duga-surface-2, #f4f6f9)",
                    fontWeight: 700,
                    fontSize: 14,
                    display: "flex",
                    alignItems: "center",
                    gap: 10,
                  }}
                >
                  {className}
                  <span style={{ fontWeight: 400, fontSize: 12.5, color: "var(--duga-muted)" }}>
                    {rows.length} subject{rows.length === 1 ? "" : "s"}
                  </span>
                  <Badge tone={fullySubmitted === rows.length ? "success" : fullySubmitted > 0 ? "warning" : "neutral"}>
                    {fullySubmitted}/{rows.length} fully submitted
                  </Badge>
                </summary>
                <div style={{ marginTop: 8 }}>
                  <Table headers={["Subject", "Entered", "Submitted", ""]}>
                    {rows.map((row) => {
                      const pct = row.status.total > 0 ? Math.round((row.status.entered / row.status.total) * 100) : 0;
                      return (
                        <tr key={row.classSubjectId}>
                          <td>{row.subjectName}</td>
                          <td>
                            <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 110 }}>
                              <div style={{ flex: 1 }}><ProgressBar pct={pct} /></div>
                              <span style={{ fontSize: 12, color: "var(--duga-muted)", whiteSpace: "nowrap" }}>{row.status.entered}/{row.status.total}</span>
                            </div>
                          </td>
                          <td>
                            <Badge tone={row.status.allSubmitted ? "success" : row.status.submitted > 0 ? "warning" : "neutral"}>
                              {row.status.allSubmitted ? "All submitted" : `${row.status.submitted}/${row.status.total} submitted`}
                            </Badge>
                          </td>
                          <td>
                            <div style={{ display: "flex", gap: 6 }}>
                              {row.status.entered > 0 && (
                                <Button size="sm" variant="outline" disabled={workbookBusy || saving || sheetLoading} onClick={() => openSheet(row.classSubjectId, activeTermId)}>View</Button>
                              )}
                              {row.status.submitted > 0 && (
                                <Button size="sm" variant="ghost" onClick={() => reopenSubject(row.classSubjectId)}>Reopen</Button>
                              )}
                              {row.status.entered > 0 && (
                                <Button size="sm" variant="danger" onClick={() => deleteSubjectScores(row.classSubjectId, row.subjectName)}>Delete</Button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </Table>
                </div>
              </details>
            );
          })}
        </Card>
      )}

      {/* Students / parents */}
      {role === "STUDENT" || role === "PARENT" ? (
        cards.length === 0 ? (
          <EmptyState title="No report cards yet" hint="Published report cards will appear here." />
        ) : (
          cards.map((rc) => (
            <Card key={rc.id} title={`${rc.student.user.lastName} ${rc.student.user.firstName}`} style={{ marginBottom: 16 }}>
              <div style={{ display: "flex", gap: 16, marginBottom: 12 }}>
                {rc.student.photoUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={rc.student.photoUrl} alt={`${rc.student.user.firstName} ${rc.student.user.lastName}`} style={{ width: 64, height: 64, borderRadius: "50%", objectFit: "cover", border: "2px solid var(--duga-border)", flexShrink: 0 }} />
                ) : (
                  <div style={{ width: 64, height: 64, borderRadius: "50%", background: "linear-gradient(135deg, var(--duga-primary), var(--duga-gold))", color: "#fff", display: "grid", placeItems: "center", fontWeight: 700, flexShrink: 0 }}>
                    {`${(rc.student.user.firstName[0] ?? "")}${(rc.student.user.lastName[0] ?? "")}`.toUpperCase()}
                  </div>
                )}
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                  <Badge tone="info">{rc.term?.name}</Badge>
                  <Badge tone={rc.access === "granted" ? "success" : "warning"}>
                    {rc.access === "granted" ? "Unlocked" : "Locked"}
                  </Badge>
                  {rc.average !== null && <Badge tone="accent">Average: {Number(rc.average).toFixed(1)}</Badge>}
                  {rc.position !== null && <Badge tone="neutral">Position: {rc.position}</Badge>}
                </div>
              </div>
              {rc.access === "locked" ? (
                <Alert tone="warning">{rc.gatedReason ?? "Results are locked until fees are cleared."}</Alert>
              ) : (
                <Table headers={["Subject", "CA", "Exam", "Total", "Grade"]}>
                  {(rc.items ?? []).map((i) => (
                    <tr key={i.id}>
                      <td>{i.subject.name}</td>
                      <td>{i.ca ?? "—"}</td>
                      <td>{i.exam ?? "—"}</td>
                      <td>{i.total ?? "—"}</td>
                      <td>
                        <span style={{ display: "inline-block", padding: "2px 10px", borderRadius: 999, fontWeight: 700, fontSize: 12.5, background: gradeBandColor(i.total, gradingScale) ?? "var(--duga-chip-bg, #eee)" }}>
                          {i.grade ?? "—"}
                        </span>
                      </td>
                    </tr>
                  ))}
                </Table>
              )}
              {rc.access === "granted" && (
                <div style={{ marginTop: 12, display: "flex", gap: 8 }}>
                  <Button size="sm" variant="outline" loading={downloadingId === rc.id} onClick={() => downloadPdf(rc)}>Download PDF</Button>
                </div>
              )}
            </Card>
          ))
        )
      ) : cards.length === 0 ? (
        <EmptyState title={role === "TEACHER" ? "No class results to review yet" : "No report cards published yet"} hint={role === "TEACHER" ? "Ask the school admin to collate results for your class. Once available, review each child's parent-facing result, add comments, and submit it here." : "Enter and submit subject scores, then publish each student's report card when the class is ready."} />
      ) : (
        <Card>
          <div style={{ display: "grid", gridTemplateColumns: "minmax(180px,1fr) minmax(180px,1fr)", gap: 10, alignItems: "end", marginBottom: 12 }}>
            <Field label="Filter by class"><Select value={printClassId} onChange={(e) => setPrintClassId(e.target.value)}><option value="">All classes</option>{printClasses.map(([id, group]) => <option key={id} value={id}>{group.level.name} {group.name}</option>)}</Select></Field>
            <Field label="Filter by term"><Select value={printTermId} onChange={(e) => setPrintTermId(e.target.value)}><option value="">All terms</option>{printTerms.map(([id, term]) => <option key={id} value={id}>{term.name}</option>)}</Select></Field>
          </div>
          {cardsByClass.map(([className, rows]) => {
            const publishedCount = rows.filter((rc) => rc.isPublished).length;
            return (
              <details key={className} open={cardsByClass.length <= 3} style={{ marginBottom: 10 }}>
                <summary
                  style={{
                    cursor: "pointer",
                    padding: "10px 12px",
                    borderRadius: 8,
                    background: "var(--duga-surface-2, #f4f6f9)",
                    fontWeight: 700,
                    fontSize: 14,
                    display: "flex",
                    alignItems: "center",
                    gap: 10,
                  }}
                >
                  {className}
                  <span style={{ fontWeight: 400, fontSize: 12.5, color: "var(--duga-muted)" }}>
                    {rows.length} student{rows.length === 1 ? "" : "s"}
                  </span>
                  <Badge tone={publishedCount === rows.length ? "success" : publishedCount > 0 ? "warning" : "neutral"}>
                    {publishedCount}/{rows.length} published
                  </Badge>
                </summary>
                {(role === "ADMIN" || role === "OWNER") && (
                  <div style={{ display: "grid", justifyItems: "end", gap: 8, margin: "8px 0" }}>
                    <Button size="sm" variant="outline" onClick={() => downloadClassCsv(rows, className)}>Download class CSV</Button>
                    <Button size="sm" variant="outline" loading={downloadingClassPdf === className} onClick={() => void downloadClassPdf(rows, className)}>Download class PDF</Button>
                  </div>
                )}
                <div style={{ marginTop: 8 }}>
                  <Table headers={["Student", "Term", "Average", "Position", "Status", ""]}>
                    {rows.map((rc) => (
                      <tr key={rc.id}>
                        <td>{rc.student.user.lastName} {rc.student.user.firstName}</td>
                        <td>{rc.term?.name}</td>
                        <td>{rc.average !== null ? Number(rc.average).toFixed(1) : "—"}</td>
                        <td>{rc.position ?? "—"}</td>
                        <td>
                          <Badge tone={rc.isPublished ? "success" : rc.teacherSubmittedAt ? "info" : "neutral"}>
                            {rc.isPublished ? "Published" : rc.teacherSubmittedAt ? "Ready for review" : "Draft"}
                          </Badge>
                        </td>
                        <td>
                          <div style={{ display: "flex", gap: 6 }}>
                            <Button size="sm" variant="outline" loading={reportPreviewing && viewTarget?.id === rc.id} onClick={() => void viewParentResult(rc)}>View</Button>
                            {role !== "TEACHER" && <Button size="sm" variant="outline" loading={downloadingId === rc.id} onClick={() => downloadPdf(rc)}>PDF</Button>}
                            {!rc.isPublished && (role === "ADMIN" || role === "OWNER") && rc.termId && (
                              <Button size="sm" variant="accent" onClick={() => publishStudent(rc)}>Publish</Button>
                            )}
                            {(role === "TEACHER" || role === "ADMIN" || role === "OWNER") && <Button size="sm" variant="ghost" onClick={() => openDetails(rc)}>{role === "TEACHER" ? "Edit result details" : "Comments & fees"}</Button>}
                            {(role === "TEACHER" || role === "ADMIN" || role === "OWNER") && <Button size="sm" variant="outline" onClick={() => draftRemark(rc)}>Draft remark</Button>}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </Table>
                </div>
              </details>
            );
          })}
        </Card>
      )}

      {/* Admin: configure result contents */}
      {configOpen && config && (
        <Card
          title="Configure result contents"
          style={{ marginTop: 20 }}
          actions={
            <div style={{ display: "flex", gap: 8 }}>
              <Button variant="ghost" size="sm" onClick={() => setConfigOpen(false)}>Cancel</Button>
              <Button size="sm" onClick={saveConfig} loading={saving}>Save configuration</Button>
            </div>
          }
        >
          <Alert tone="info">
            {section
              ? `Editing the result configuration for ${section} only — other sections keep their own settings (or the school-wide default) unaffected.`
              : "Editing the school-wide default configuration, used by any section without its own override. Switch to a specific section above to configure it independently."}
          </Alert>
          <Alert tone="info">
            Set the maximum for each score column. The CA and exam maximums are the sums of their columns.
          </Alert>
          <p>CA maximum: {draftMaximums.caCap} · Exam maximum: {draftMaximums.examCap} · Total maximum: {draftMaximums.caCap + draftMaximums.examCap}</p>
          <div style={{ fontWeight: 700, fontSize: 13, textTransform: "uppercase", letterSpacing: "0.06em", color: "var(--duga-muted)", marginTop: 16, marginBottom: 8 }}>
            Components
          </div>
          {draft.components.map((c, idx) => (
            <div key={idx} className="results-config-component">
              <Input value={c.name} placeholder="Name (e.g. CA2)" onChange={(e) => setDraft({ ...draft, components: draft.components.map((x, i) => (i === idx ? { ...x, name: e.target.value } : x)) })} />
              <Select value={c.category} onChange={(e) => setDraft({ ...draft, components: draft.components.map((x, i) => (i === idx ? { ...x, category: e.target.value as "CA" | "EXAM" } : x)) })}>
                <option value="CA">CA</option>
                <option value="EXAM">Exam</option>
              </Select>
              <Input type="number" min={0} value={String(c.max)} onChange={(e) => setDraft({ ...draft, components: draft.components.map((x, i) => (i === idx ? { ...x, max: Number(e.target.valueAsNumber ?? 0) } : x)) })} />
              <Button variant="ghost" size="sm" onClick={() => setDraft({ ...draft, components: draft.components.filter((_, i) => i !== idx) })}>Remove</Button>
            </div>
          ))}
          <Button
            variant="outline"
            size="sm"
            onClick={() => setDraft({ ...draft, components: [...draft.components, { name: "", category: "CA", max: 10, order: draft.components.length }] })}
          >
            Add component
          </Button>
          {draft.components.some((c) => !c.name) && <Alert tone="warning">Name every component before saving.</Alert>}
        </Card>
      )}

      {/* Admin: report card visual builder — which sections render on the PDF */}
      {builderOpen && builderDraft && (
        <Card
          title="Report card builder"
          style={{ marginTop: 20 }}
          actions={
            <div style={{ display: "flex", gap: 8 }}>
              <Button variant="outline" size="sm" onClick={previewBuilder} loading={previewing}>Preview template</Button>
              <Button variant="ghost" size="sm" onClick={() => { setBuilderOpen(false); closePreview(); }}>Cancel</Button>
              <Button size="sm" onClick={saveBuilder} loading={builderSaving}>Save</Button>
            </div>
          }
        >
          <Alert tone="info">
            Preview renders a sample report card below, reflecting your current (unsaved) choices — use it to see the effect of each toggle before saving.
          </Alert>
          <Alert tone="info">
            {section
              ? `Editing the report card layout for ${section} only.`
              : "Editing the school-wide default layout, used by any section without its own override."}
          </Alert>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(220px,1fr))", gap: 10, marginTop: 14 }}>
            <Field label="Motto"><Input value={builderDraft.motto ?? ""} onChange={(e) => setBuilderDraft({ ...builderDraft, motto: e.target.value || null })} placeholder="Imparting the winning wisdom" /></Field>
            <Field label="Section header" hint='Printed under the motto, e.g. "SECONDARY SECTION".'><Input value={builderDraft.sectionLabel ?? ""} onChange={(e) => setBuilderDraft({ ...builderDraft, sectionLabel: e.target.value || null })} placeholder={section ? `${section} Section` : "e.g. Secondary Section"} /></Field>
            <Field label="Town"><Input value={builderDraft.town ?? ""} onChange={(e) => setBuilderDraft({ ...builderDraft, town: e.target.value || null })} /></Field>
            <Field label="State"><Input value={builderDraft.state ?? ""} onChange={(e) => setBuilderDraft({ ...builderDraft, state: e.target.value || null })} /></Field>
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(220px,1fr))", gap: 10, marginTop: 14 }}>
            {([
              ["showCognitive", "Subjects & scores table"],
              ["showPsychomotor", "Behavioral assessment grid"],
              ["showAttendance", "Attendance line"],
              ["showFees", "Fees owed / next term's fees"],
              ["showLogo", "School logo"],
              ["showWatermark", "Watermark"],
            ] as const).map(([key, label]) => (
              <label key={key} style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 14 }}>
                <input
                  type="checkbox"
                  checked={builderDraft[key]}
                  onChange={(e) => setBuilderDraft({ ...builderDraft, [key]: e.target.checked })}
                />
                {label}
              </label>
            ))}
          </div>
          <div style={{ marginTop: 14 }}>
            <Alert tone="info">
              Signatures are attached by class section: Nursery/Primary use the designated Head Teacher, while Secondary uses the designated Principal. Each signatory uploads a signature once on their Profile page.
            </Alert>
          </div>
          {previewUrl && (
            <div style={{ marginTop: 18 }}>
              <div style={{ fontWeight: 700, fontSize: 13, textTransform: "uppercase", letterSpacing: "0.06em", color: "var(--duga-muted)", marginBottom: 8 }}>
                Preview (sample data)
              </div>
              <iframe src={previewUrl} title="Report card preview" style={{ width: "100%", height: 700, border: "1px solid var(--duga-border)", borderRadius: 8 }} />
            </div>
          )}
        </Card>
      )}

      {detailsTarget && (
        <Modal
          open
          onClose={() => setDetailsTarget(null)}
          title={`${role === "TEACHER" ? "Complete result" : "Comments & fees"} — ${detailsTarget.student.user.firstName} ${detailsTarget.student.user.lastName}`}
          wide
          footer={
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
              <Button variant="ghost" onClick={() => setDetailsTarget(null)}>Cancel</Button>
              {role === "TEACHER" && <Button variant="outline" onClick={() => void viewParentResult(detailsTarget)} loading={reportPreviewing}>View parent result</Button>}
              <Button onClick={() => void saveDetails()} loading={detailsSaving}>Save</Button>
              {role === "TEACHER" && detailsTarget.isFormTeacher && <Button variant="accent" onClick={() => void saveAndSubmitDetails()} loading={detailsSaving}>Save &amp; submit</Button>}
            </div>
          }
        >
          {(role !== "TEACHER" || detailsTarget.isFormTeacher) && <Field label="Psychomotor & affective domain" hint="Graded A (best) to E.">
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(200px,1fr))", gap: 10 }}>
              {Object.keys(detailsForm.coCurricular).map((trait) => (
                <div key={trait} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                  <span style={{ fontSize: 13.5 }}>{trait}</span>
                  <Select
                    style={{ maxWidth: 90 }}
                    value={detailsForm.coCurricular[trait] ?? ""}
                    onChange={(e) => setDetailsForm({ ...detailsForm, coCurricular: { ...detailsForm.coCurricular, [trait]: e.target.value } })}
                  >
                    <option value="">—</option>
                    {BEHAVIORAL_GRADES.map((g) => <option key={g} value={g}>{g}</option>)}
                  </Select>
                </div>
              ))}
            </div>
          </Field>}
          {(role !== "TEACHER" || detailsTarget.isFormTeacher) && <Field label="Behavioral assessment" hint="Graded A (best) to E.">
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(200px,1fr))", gap: 10 }}>
              {Object.keys(detailsForm.psychomotor).map((trait) => (
                <div key={trait} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                  <span style={{ fontSize: 13.5 }}>{trait}</span>
                  <Select
                    style={{ maxWidth: 90 }}
                    value={detailsForm.psychomotor[trait] ?? ""}
                    onChange={(e) => setDetailsForm({ ...detailsForm, psychomotor: { ...detailsForm.psychomotor, [trait]: e.target.value } })}
                  >
                    <option value="">—</option>
                    {BEHAVIORAL_GRADES.map((g) => <option key={g} value={g}>{g}</option>)}
                  </Select>
                </div>
              ))}
            </div>
          </Field>}
          {role === "TEACHER" && detailsTarget.isFormTeacher && (
            <>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(180px,1fr))", gap: 10 }}>
                <Field label="Times school opened" hint="Calculated from term dates, school days and calendar closures.">
                  <Input type="number" value={detailsTarget.schoolDaysOpened ?? ""} disabled />
                </Field>
                <Field label="Times attended" hint={`Auto-counted as ${detailsTarget.daysPresent ?? 0}. Enter a correction only if needed; clear it to return to automatic attendance.`}>
                  <Input type="number" min={0} step={1} placeholder={String(detailsTarget.daysPresent ?? 0)} value={detailsForm.daysPresent} onChange={(e) => setDetailsForm({ ...detailsForm, daysPresent: e.target.value })} />
                </Field>
              </div>
              <Alert tone="info">Next term resumption: {detailsTarget.feesPayableBy ? new Date(detailsTarget.feesPayableBy).toLocaleDateString() : "Set the next term start date in Settings → Terms."}</Alert>
            </>
          )}
          {(role !== "TEACHER" || detailsTarget.isFormTeacher) && <Field
            label="Class Teacher's Comment"
            hint={detailsTarget.formMasterName ? `Signed by ${detailsTarget.formMasterName} (this class's form teacher).` : "Assign a form teacher to this class to have their name and signature attached."}
          >
            <div style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
              <Textarea rows={2} value={detailsForm.remark} onChange={(e) => setDetailsForm({ ...detailsForm, remark: e.target.value })} style={{ flexGrow: 1 }} />
              <Button variant="outline" size="sm" onClick={draftClassTeacherComment}>Draft</Button>
            </div>
          </Field>}
          {(role !== "TEACHER" || isHeadTeacher) && <Field
            label={`${detailsTarget.principalDesignation || "Principal"}'s Comment`}
            hint={detailsTarget.principalName ? `Signed by ${detailsTarget.principalName}.` : `Assign a ${detailsTarget.principalDesignation || "section signatory"} designation and upload a signature on the staff member's Profile page.`}
          >
            <div style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
              <Textarea rows={2} value={detailsForm.principalComment} onChange={(e) => setDetailsForm({ ...detailsForm, principalComment: e.target.value })} style={{ flexGrow: 1 }} />
              <Button variant="outline" size="sm" onClick={draftPrincipalComment}>Draft</Button>
            </div>
          </Field>}
          {role !== "TEACHER" && <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(180px,1fr))", gap: 10 }}>
            <Field label="Fees owed (₦)" hint="Auto-computed from this term's invoice; override if needed.">
              <Input type="number" min={0} value={detailsForm.feesOwed} onChange={(e) => setDetailsForm({ ...detailsForm, feesOwed: e.target.value })} />
            </Field>
            <Field label="Next term's fees (₦)" hint="Auto-computed from next term's fee structure.">
              <Input type="number" min={0} value={detailsForm.nextTermFees} onChange={(e) => setDetailsForm({ ...detailsForm, nextTermFees: e.target.value })} />
            </Field>
            <Field label="Payable on or before">
              <Input type="date" value={detailsForm.feesPayableBy} onChange={(e) => setDetailsForm({ ...detailsForm, feesPayableBy: e.target.value })} />
            </Field>
          </div>}
        </Modal>
      )}
      {viewTarget && (
        <Modal open onClose={() => { setViewTarget(null); if (reportPreviewUrl) URL.revokeObjectURL(reportPreviewUrl); setReportPreviewUrl(null); }} title={`Parent-facing result — ${viewTarget.student.user.firstName} ${viewTarget.student.user.lastName}`} wide maxWidth={1000}>
          {reportPreviewing ? <Spinner size={24} /> : reportPreviewUrl ? <iframe src={`${reportPreviewUrl}#toolbar=0&navpanes=0`} title="Parent-facing report card" style={{ width: "100%", height: "75vh", border: "1px solid var(--duga-border)", borderRadius: 8 }} /> : <Alert tone="warning">Result preview is not available.</Alert>}
        </Modal>
      )}
    </div>
  );
}
