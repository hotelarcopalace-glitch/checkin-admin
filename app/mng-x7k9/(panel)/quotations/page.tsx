import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import QuotationsManager from "@/components/QuotationsManager";
import { SESSION_COOKIE, verifySessionToken } from "@/lib/auth";

export const dynamic = "force-dynamic";
export const metadata = { title: "Quotations" };

export default async function QuotationsPage() {
  const store = await cookies();
  const session = await verifySessionToken(store.get(SESSION_COOKIE)?.value);
  if (session?.tag) redirect("/mng-x7k9/sms"); // hotel logins do not see our customers

  return (
    <div className="mx-auto max-w-5xl">
      <h1 className="text-xl font-semibold tracking-tight text-slate-800">Quotations</h1>
      <p className="mt-1 text-sm text-slate-500">
        checkin.co.in/quote se bani har quotation yahan aati hai. Status badlein, follow-up ki date rakhein aur baat-cheet
        ka note likhein.
      </p>
      <div className="mt-5">
        <QuotationsManager />
      </div>
    </div>
  );
}
