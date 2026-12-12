import { prisma, getDefaultGradingScale, getResultConfig, computeScoreTotals } from "@duga/core/server";
import type { Module } from ".";
import { can, str, resolveSection, canonicalAdmissionNumber } from "../helpers";

async function taughtClassIds(teacherId: string, withTeacher: boolean): Promise<string[] | undefined> {
  if (!withTeacher) return undefined;
  const rows = await prisma.classSubject.findMany({ where: { teacherId }, select: { classGroupId: true } });
  return [...new Set(rows.map((r) => r.classGroupId))];
}

// Teacher workspace — the subjects/classes this teacher owns plus class service.
export const teacherModule: Module = {
  // List the teacher's class-subjects with class + student context.
  async list(ctx) {
    can(ctx, "classes:view");
    const teacher = ctx.session.user.teacher;
    const role = ctx.session.user.role;
    const schoolId = ctx.session.user.schoolId;
    const section = await resolveSection(ctx);

    const where = {
      ...(role === "OWNER" || role === "ADMIN" ? { schoolId } : { teacherId: teacher!.id }),
      ...(section ? { classGroup: { level: { section } } } : {}),
    };
    const classSubjects = await prisma.classSubject.findMany({
      where,
      include: {
        subject: true,
        classGroup: {
          include: {
            level: true,
            _count: { select: { students: { where: { status: "ACTIVE", user: { status: "ACTIVE" } } } } },
          },
        },
        teacher: { include: { user: { select: { firstName: true, lastName: true } } } },
        _count: { select: { lessonNotes: true, assignments: true, tests: true } },
      },
      orderBy: { createdAt: "asc" },
      take: 200,
    });
    return classSubjects;
  },

  actions: {
    // Distinct classes being taught.
    classes: async (ctx) => {
      can(ctx, "classes:view");
      const teacher = ctx.session.user.teacher;
      const role = ctx.session.user.role;
      const schoolId = ctx.session.user.schoolId;
      const section = await resolveSection(ctx);
      const groups = await prisma.classGroup.findMany({
        where:
          role === "OWNER" || role === "ADMIN"
            ? { schoolId, ...(section ? { level: { section } } : {}) }
            : { classSubjects: { some: { teacherId: teacher!.id, ...(section ? { classGroup: { level: { section } } } : {}) } } },
        include: { level: true, session: true, _count: { select: { students: { where: { status: "ACTIVE", user: { status: "ACTIVE" } } }, classSubjects: true } } },
        orderBy: { createdAt: "asc" },
        take: 100,
      });
      return groups;
    },

    // Classes where this teacher is the class teacher (form teacher) — used for
    // taking attendance per class. Admin/owner see every class in the school.
    formClasses: async (ctx) => {
      can(ctx, "classes:view");
      const teacher = ctx.session.user.teacher;
      const role = ctx.session.user.role;
      const schoolId = ctx.session.user.schoolId;
      const section = await resolveSection(ctx);
      const groups = await prisma.classGroup.findMany({
        where: role === "OWNER" || role === "ADMIN" ? { schoolId, ...(section ? { level: { section } } : {}) } : { formTeacherId: teacher!.id, ...(section ? { level: { section } } : {}) },
        include: { level: true, _count: { select: { students: { where: { status: "ACTIVE", user: { status: "ACTIVE" } } } } } },
        orderBy: { createdAt: "asc" },
        take: 100,
      });
      return groups;
    },

    // Roster of students in a class — used for taking attendance and
    // choosing individual students to target assignments/CBT.
    roster: async (ctx) => {
      can(ctx, "classes:view");
      const schoolId = ctx.session.user.schoolId;
      const role = ctx.session.user.role;
      const teacher = ctx.session.user.teacher;
      const section = await resolveSection(ctx);
      const classGroupId = str(ctx.body.classGroupId) ?? ctx.query.get("classGroupId") ?? "";
      if (!classGroupId) throw new Error("classGroupId required");
      const classGroup = await prisma.classGroup.findFirst({
        where: {
          id: classGroupId,
          schoolId,
          ...(section ? { level: { section } } : {}),
          ...(role === "TEACHER"
            ? {
                OR: [
                  { formTeacherId: teacher!.id },
                  { classSubjects: { some: { teacherId: teacher!.id } } },
                ],
              }
            : {}),
        },
      });
      if (!classGroup) throw new Error("Class not found");

      const students = await prisma.student.findMany({
        where: { schoolId, currentClassGroupId: classGroupId, status: "ACTIVE" },
        include: { user: { select: { firstName: true, lastName: true } } },
        orderBy: [{ user: { lastName: "asc" } }, { user: { firstName: "asc" } }],
      });

      const date = ctx.query.get("date");
      const attendance = date
        ? await prisma.studentAttendance.findMany({
            where: { classGroupId, date: new Date(`${date}T00:00:00Z`) },
          })
        : [];

      return {
        classGroup,
        date: date ?? null,
        roster: students.map((s) => ({
          id: s.id,
          admissionNumber: canonicalAdmissionNumber(s.admissionNumber),
          firstName: s.user.firstName,
          lastName: s.user.lastName,
          attendance: attendance.find((a) => a.studentId === s.id)?.status ?? null,
        })),
      };
    },

    // Digital-classroom overview stats for the teacher home page.
    overview: async (ctx) => {
      can(ctx, "classes:view");
      const teacher = ctx.session.user.teacher;
      const role = ctx.session.user.role;
      const schoolId = ctx.session.user.schoolId;
      const section = await resolveSection(ctx);
      const asTeacher = role === "OWNER" || role === "ADMIN" ? false : true;
      const tId = asTeacher ? teacher!.id : undefined;

      const [distinctSubjects, classCount, students, notesCount, assignmentsCount, testsCount, pendingGrading, contentCount, gameCount, upcomingLive, today] =
        await Promise.all([
          // A "class subject" row exists once per class a subject is taught
          // in, so counting rows directly makes one subject taught across
          // many classes look like many subjects. Count distinct subjects.
          prisma.classSubject.findMany({
            where: { schoolId, ...(tId ? { teacherId: tId } : {}), ...(section ? { classGroup: { level: { section } } } : {}) },
            select: { subjectId: true },
            distinct: ["subjectId"],
          }),
          prisma.classGroup.count({ where: tId ? { classSubjects: { some: { teacherId: tId, ...(section ? { classGroup: { level: { section } } } : {}) } } } : { schoolId, ...(section ? { level: { section } } : {}) } }),
          (async () => {
            if (tId) {
              const ids = await taughtClassIds(tId, true);
              return prisma.student.count({ where: { schoolId, currentClassGroupId: { in: ids }, status: "ACTIVE" } });
            }
            return prisma.student.count({ where: { schoolId, status: "ACTIVE" } });
          })(),
          prisma.lessonNote.count({ where: { schoolId, ...(tId ? { teacherId: tId } : {}) } }),
          prisma.assignment.count({ where: { schoolId, ...(tId ? { teacherId: tId } : {}) } }),
          prisma.test.count({ where: { schoolId, ...(tId ? { teacherId: tId } : {}) } }),
          prisma.assignmentSubmission.count({
            where: tId ? { schoolId, gradedAt: null, assignment: { teacherId: tId } } : { schoolId, gradedAt: null },
          }),
          prisma.enrollmentContent.count({ where: { schoolId, ...(tId ? { teacherId: tId } : {}) } }),
          prisma.educationalGame.count({ where: { schoolId, ...(tId ? { teacherId: tId } : {}) } }),
          prisma.liveClass.findMany({
            where: { schoolId, ...(tId ? { teacherId: tId } : {}), status: "SCHEDULED" },
            include: { classSubject: { include: { subject: true, classGroup: { include: { level: true } } } } },
            orderBy: { scheduledAt: "asc" },
            take: 5,
          }),
          prisma.studentAttendance.count({ where: { schoolId, date: new Date() } }),
        ]);

      return {
        role,
        counts: {
          classSubjects: distinctSubjects.length,
          classes: classCount,
          students,
          notes: notesCount,
          assignments: assignmentsCount,
          tests: testsCount,
          pendingGrading,
          content: contentCount,
          games: gameCount,
          todayAttendance: today,
        },
        upcomingLive,
      };
    },

    // Class-teacher dashboard: for a class this teacher is the FORM teacher
    // of, show how the class is performing across every subject (not just
    // the ones this teacher personally teaches) plus its attendance trend —
    // the oversight view a homeroom/class teacher needs, distinct from "My
    // Subjects" (their own subject-teaching workload). Only reachable by an
    // actual class teacher — there is nothing to show anyone else here.
    classDashboard: async (ctx) => {
      can(ctx, "classes:view");
      const teacher = ctx.session.user.teacher;
      if (!teacher) throw new Error("Only a class teacher can view this");
      const schoolId = ctx.session.user.schoolId;

      const formClasses = await prisma.classGroup.findMany({
        where: { schoolId, formTeacherId: teacher.id },
        include: { level: true, _count: { select: { students: { where: { status: "ACTIVE", user: { status: "ACTIVE" } } } } } },
        orderBy: { createdAt: "asc" },
      });
      if (formClasses.length === 0) throw new Error("You are not a class teacher for any class");

      const requested = str(ctx.query.get("classGroupId"));
      const selected = formClasses.find((c) => c.id === requested) ?? formClasses[0]!;

      const activeTerm = await prisma.term.findFirst({ where: { schoolId, status: "ACTIVE" }, orderBy: { createdAt: "desc" } });
      const [roster, classSubjects] = await Promise.all([
        prisma.student.findMany({
          where: { schoolId, currentClassGroupId: selected.id, status: "ACTIVE", user: { status: "ACTIVE" } },
          include: { user: { select: { firstName: true, lastName: true } } },
          orderBy: [{ user: { lastName: "asc" } }, { user: { firstName: "asc" } }],
        }),
        prisma.classSubject.findMany({
          where: { schoolId, classGroupId: selected.id },
          select: { id: true, subject: { select: { name: true } }, teacher: { select: { user: { select: { firstName: true, lastName: true } } } } },
        }),
      ]);
      const studentIds = roster.map((s) => s.id);

      // Attendance trend for this class over the last 7 days.
      const since = new Date();
      since.setDate(since.getDate() - 6);
      const attendanceRows = await prisma.studentAttendance.findMany({
        where: { schoolId, classGroupId: selected.id, date: { gte: since }, studentId: { in: studentIds } },
        select: { date: true, status: true },
      });
      const buckets = new Map<string, { present: number; total: number }>();
      for (let i = 6; i >= 0; i--) {
        const d = new Date();
        d.setDate(d.getDate() - i);
        buckets.set(d.toISOString().slice(0, 10), { present: 0, total: 0 });
      }
      for (const r of attendanceRows) {
        const key = r.date.toISOString().slice(0, 10);
        const b = buckets.get(key);
        if (!b) continue;
        b.total += 1;
        if (r.status === "PRESENT") b.present += 1;
      }
      const attendance = [...buckets.entries()].map(([label, b]) => ({
        label: new Date(label).toLocaleDateString("en-GB", { day: "numeric", month: "short" }),
        value: b.total === 0 ? 0 : Math.round((b.present / b.total) * 100),
      }));

      // Per-subject average across every subject taught to this class,
      // whoever teaches it — this is the whole point of the class-teacher
      // view: seeing how the class does outside the subject(s) this teacher
      // personally handles.
      const resultConfig = await getResultConfig(schoolId, selected.level.section);
      const maxScore = resultConfig.caCap + resultConfig.examCap;
      const items = classSubjects.length && activeTerm
        ? await prisma.subjectScore.findMany({
            where: { schoolId, termId: activeTerm.id, classSubjectId: { in: classSubjects.map((cs) => cs.id) } },
            select: { total: true, scores: true, classSubjectId: true },
          })
        : [];
      const bySubject = new Map<string, { total: number; count: number; pass: number; teacherName: string }>();
      for (const cs of classSubjects) {
        bySubject.set(cs.id, {
          total: 0,
          count: 0,
          pass: 0,
          teacherName: cs.teacher?.user ? `${cs.teacher.user.firstName} ${cs.teacher.user.lastName}` : "Unassigned",
        });
      }
      const nameById = new Map(classSubjects.map((cs) => [cs.id, cs.subject.name]));
      for (const item of items) {
        const e = bySubject.get(item.classSubjectId ?? "");
        const scoreValues = item.scores && typeof item.scores === "object" ? Object.values(item.scores as Record<string, unknown>) : [];
        const hasMarks = scoreValues.some((score) => typeof score === "number" && Number.isFinite(score));
        if (!e || item.total === null || !hasMarks || maxScore <= 0) continue;
        const percentage = (Number(item.total) / maxScore) * 100;
        e.total += percentage;
        e.count += 1;
        if (percentage >= 50) e.pass += 1;
      }
      const subjects = [...bySubject.entries()]
        .map(([csId, e]) => ({
          name: nameById.get(csId) ?? "",
          teacherName: e.teacherName,
          value: e.count === 0 ? 0 : Math.round((e.total / e.count) * 10) / 10,
          passRate: e.count === 0 ? 0 : Math.round((e.pass / e.count) * 100),
          count: e.count,
        }))
        .sort((a, b) => a.name.localeCompare(b.name));

      const lastAttendance = attendance[attendance.length - 1];

      // Per-student roster — "click a student, see their own performance"
      // starts here. Attendance is over every record on file (not just the
      // 7-day trend above, which is the class-wide chart), same window the
      // student's own attendance page uses.
      const rosterAttendance = studentIds.length
        ? await prisma.studentAttendance.findMany({ where: { schoolId, studentId: { in: studentIds } }, select: { studentId: true, status: true } })
        : [];
      const attendanceByStudent = new Map<string, { present: number; total: number }>();
      for (const r of rosterAttendance) {
        const e = attendanceByStudent.get(r.studentId) ?? { present: 0, total: 0 };
        e.total += 1;
        if (r.status === "PRESENT" || r.status === "LATE") e.present += 1;
        attendanceByStudent.set(r.studentId, e);
      }
      const students = roster.map((s) => {
        const a = attendanceByStudent.get(s.id);
        return {
          id: s.id,
          name: `${s.user.lastName} ${s.user.firstName}`,
          admissionNumber: s.admissionNumber,
          attendanceRate: a && a.total > 0 ? Math.round((a.present / a.total) * 100) : null,
        };
      });

      return {
        classes: formClasses.map((c) => ({ id: c.id, name: `${c.level.name} ${c.name}`, studentCount: c._count.students })),
        selectedClassId: selected.id,
        studentCount: studentIds.length,
        activeTerm: activeTerm ? { id: activeTerm.id, name: activeTerm.name } : null,
        attendance,
        subjects,
        students,
        todayAttendanceRate: lastAttendance?.value ?? null,
      };
    },

    // One student's own performance — the class teacher's active-term report
    // card (subject-by-subject scores, whatever comment/behavioral grades
    // are already on it) plus their all-time attendance rate. Scoped so a
    // teacher can only ever pull up a student who is actually in their own
    // form class.
    studentCard: async (ctx) => {
      can(ctx, "classes:view");
      const teacher = ctx.session.user.teacher;
      if (!teacher) throw new Error("Only a class teacher can view this");
      const schoolId = ctx.session.user.schoolId;
      const studentId = str(ctx.query.get("studentId"));
      if (!studentId) throw new Error("studentId required");

      const student = await prisma.student.findFirst({
        where: { id: studentId, schoolId, status: "ACTIVE", user: { status: "ACTIVE" } },
        include: { user: { select: { firstName: true, lastName: true } }, classGroup: { include: { level: true } } },
      });
      if (!student || !student.classGroup || student.classGroup.formTeacherId !== teacher.id) {
        const err = new Error("You can only view students in your own class") as Error & { status?: number };
        err.status = 403;
        throw err;
      }
      const section = student.classGroup.level.section;

      const activeTerm = await prisma.term.findFirst({ where: { schoolId, status: "ACTIVE" }, include: { session: true } });
      const [classSubjects, gradingScale] = await Promise.all([
        prisma.classSubject.findMany({ where: { schoolId, classGroupId: student.classGroup.id }, select: { id: true } }),
        getDefaultGradingScale(schoolId, student.classGroup.level.section),
      ]);
      const resultConfig = await getResultConfig(schoolId, section);
      const maxScore = resultConfig.caCap + resultConfig.examCap;
      const scoreRows = activeTerm && classSubjects.length
        ? await prisma.subjectScore.findMany({
            where: { schoolId, termId: activeTerm.id, studentId, classSubjectId: { in: classSubjects.map((s) => s.id) } },
            include: { classSubject: { include: { subject: true } } },
          })
        : [];
      const reportItems = scoreRows.map((row) => {
        const scores = row.scores as Record<string, number | null> | null;
        const hasConfiguredScores = scores && resultConfig.components.some((component) => Object.hasOwn(scores, component.name));
        const calculated = hasConfiguredScores ? computeScoreTotals(resultConfig, scores) : null;
        const ca = calculated?.ca ?? row.caTotal;
        const exam = calculated?.exam ?? row.examTotal;
        const total = calculated?.total ?? row.total;
        const band = gradingScale.find((b) => total >= b.min && total <= b.max);
        return { id: row.id, subject: row.classSubject.subject, ca, exam, total, grade: band?.grade ?? null, position: null, classAverage: null, componentScores: scores };
      });
      // A SubjectScore row can exist before any mark is entered. Exclude
      // those empty rows from the live performance average and list.
      const scoredItems = reportItems.filter((item) => item.componentScores && Object.values(item.componentScores).some((score) => typeof score === "number" && Number.isFinite(score)));
      const average = scoredItems.length && maxScore > 0 ? (scoredItems.reduce((sum, item) => sum + item.total, 0) / scoredItems.length / maxScore) * 100 : null;
      const sortedScores = [...scoredItems].sort((a, b) => a.subject.name.localeCompare(b.subject.name));

      const records = await prisma.studentAttendance.findMany({ where: { schoolId, studentId }, select: { status: true } });
      const present = records.filter((r) => r.status === "PRESENT" || r.status === "LATE").length;

      return {
        student: { id: student.id, name: `${student.user.lastName} ${student.user.firstName}`, admissionNumber: student.admissionNumber, photoUrl: student.photoUrl },
        activeTerm: activeTerm ? { id: activeTerm.id, name: activeTerm.name, startDate: activeTerm.startDate, endDate: activeTerm.endDate, sessionName: activeTerm.session?.name ?? null } : null,
        currentPerformance: { average, items: sortedScores },
        attendance: { total: records.length, present, rate: records.length ? Math.round((present / records.length) * 100) : 0 },
        gradingScale,
      };
    },
  },
};
