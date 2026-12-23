import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { getActiveTrip } from "@/lib/active-trip";
import { z } from "zod";
import { TaskCategory, Priority, TaskStatus } from "@/lib/types";
import { withApiErrors } from "@/lib/api-errors";

const Create = z.object({
  category: z.enum(TaskCategory),
  title: z.string().min(1),
  notes: z.string().nullable().optional(),
  priority: z.enum(Priority).optional(),
  status: z.enum(TaskStatus).optional(),
  dueDate: z.string().nullable().optional(),
  locationId: z.string().nullable().optional(),
});

export async function GET() {
  const trip = await getActiveTrip();
  const tasks = await prisma.task.findMany({
    where: { tripId: trip.id },
    orderBy: [{ status: "asc" }, { priority: "asc" }, { createdAt: "desc" }],
    include: { assignments: { orderBy: { createdAt: "asc" } } },
  });
  return NextResponse.json(tasks);
}

export const POST = withApiErrors(async (req: Request) => {
  const parsed = Create.parse(await req.json());
  const trip = await getActiveTrip();
  const created = await prisma.task.create({
    data: {
      tripId: trip.id,
      category: parsed.category,
      title: parsed.title,
      notes: parsed.notes ?? null,
      priority: parsed.priority ?? "P1",
      status: parsed.status ?? "TODO",
      dueDate: parsed.dueDate ? new Date(parsed.dueDate) : null,
      locationId: parsed.locationId ?? null,
    },
  });
  return NextResponse.json(created, { status: 201 });
});
