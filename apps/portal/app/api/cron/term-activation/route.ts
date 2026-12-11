import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@duga/core/server";
import { activateDueTermForSchool } from "@/lib/server/modules/calendar";

// Daily at midnight Lagos time (23:00 UTC). Calendar reads also perform this
// check, so term activation does not depend on the scheduled request arriving.
export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }

  const schools = await prisma.school.findMany({ where: { platformStatus: "ACTIVE" }, select: { id: true } });
  const activated: Record<string, string | null> = {};
  for (const school of schools) {
    try {
      const term = await activateDueTermForSchool(school.id);
      activated[school.id] = term?.id ?? null;
    } catch (error) {
      console.error(`term activation failed for school ${school.id}:`, error);
      activated[school.id] = "ERROR";
    }
  }
  return NextResponse.json({ ok: true, schools: schools.length, activated });
}
