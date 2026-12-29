import { z } from "zod";
import { checkLogin, getSession } from "@/lib/auth";
import { overLimit, signInLimit } from "@/lib/rate-limit";
import { text } from "@/lib/text";

const Body = z.object({ username: text(60).min(1), password: z.string().min(1).max(200) });

export async function POST(req: Request) {
  // Vercel sets this header itself, so a client cannot forge it there. Behind another proxy, check that it does the same.
  const address = (req.headers.get("x-real-ip") ?? "local").slice(0, 60);
  const refused = await overLimit(signInLimit, address);
  if (refused) return refused;

  const body = Body.safeParse(await req.json().catch(() => null));
  const reviewer = body.success ? await checkLogin(body.data.username, body.data.password) : null;
  if (!reviewer) return Response.json({ message: "Wrong username or password." }, { status: 401 });
  await signInLimit.delete(address);
  const session = await getSession();
  session.reviewer = reviewer;
  await session.save();
  return Response.json({ reviewer });
}

export async function DELETE() {
  (await getSession()).destroy();
  return Response.json({});
}
