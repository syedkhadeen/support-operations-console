import { after } from "next/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { rescueStuckRequests } from "@/lib/actions";
import { handleRequest } from "@/lib/agent";
import { currentReviewer, signInFirst } from "@/lib/auth";
import { db } from "@/lib/db";
import { listRequests } from "@/lib/queries";
import { newRequestLimit, overLimit } from "@/lib/rate-limit";
import { customers, requests } from "@/lib/schema";
import { text } from "@/lib/text";

export const maxDuration = 120; // three model attempts of 35 seconds each

const Body = z.object({ customerId: z.number().int().positive().max(2_147_483_647), message: text(2000).min(1) });

export async function GET() {
  if (!(await currentReviewer())) return signInFirst();
  await rescueStuckRequests();
  return Response.json(await listRequests());
}

export async function POST(req: Request) {
  const reviewer = await currentReviewer();
  if (!reviewer) return signInFirst();
  const refused = await overLimit(newRequestLimit, reviewer);
  if (refused) return refused;
  const body = Body.safeParse(await req.json().catch(() => null));
  if (!body.success) return Response.json({ message: "Choose a customer and write a message of up to 2,000 characters." }, { status: 400 });
  const [customer] = await db.select().from(customers).where(eq(customers.id, body.data.customerId));
  if (!customer) return Response.json({ message: "No such customer." }, { status: 404 });

  const [request] = await db.insert(requests).values(body.data).returning();
  after(() => handleRequest(request.id));
  return Response.json({ id: request.id }, { status: 202 });
}
