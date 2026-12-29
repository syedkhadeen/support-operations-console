import { z } from "zod";
import { review } from "@/lib/actions";
import { currentReviewer, signInFirst } from "@/lib/auth";
import { text } from "@/lib/text";

const Body = z.object({
  verdict: z.enum(["approve", "reject"]),
  note: text(500).optional(),
  // The name on the reviewer's screen. Never used as the identity, only to catch a tab left open by someone else.
  shownAs: z.string().optional(),
});
const STATUS = { approved: 200, rejected: 200, blocked: 422, conflict: 409, missing: 404 } as const;

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const reviewer = await currentReviewer();
  if (!reviewer) return signInFirst();
  const id = z.coerce.number().int().positive().max(2_147_483_647).safeParse((await params).id);
  const body = Body.safeParse(await req.json().catch(() => null));
  if (!id.success || !body.success) return Response.json({ message: "Send a verdict: approve or reject." }, { status: 400 });
  if (body.data.shownAs && body.data.shownAs !== reviewer)
    return Response.json({ message: `This browser is now signed in as ${reviewer}. Reload the page, then decide.` }, { status: 403 });
  const result = await review(id.data, body.data.verdict, reviewer, body.data.note || null);
  return Response.json(result, { status: STATUS[result.outcome] });
}
