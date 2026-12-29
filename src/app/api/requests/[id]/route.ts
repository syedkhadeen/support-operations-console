import { currentReviewer, signInFirst } from "@/lib/auth";
import { getRequest } from "@/lib/queries";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await currentReviewer())) return signInFirst();
  const id = Number((await params).id);
  const detail = Number.isInteger(id) && id > 0 && id <= 2_147_483_647 ? await getRequest(id) : null;
  return detail ? Response.json(detail) : Response.json({ message: "No such request." }, { status: 404 });
}
