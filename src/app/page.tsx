import { Console } from "@/components/console";
import { Login } from "@/components/login";
import { currentReviewer } from "@/lib/auth";
import { listCustomers } from "@/lib/queries";

export const dynamic = "force-dynamic";

export default async function Page() {
  const reviewer = await currentReviewer();
  return reviewer ? <Console reviewer={reviewer} customers={await listCustomers()} /> : <Login />;
}
