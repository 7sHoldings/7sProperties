import Link from "next/link";
import { isDepositPayment, rentOnly, selectPayments } from "@/lib/payments";
import { notFound } from "next/navigation";
import { format, subMonths, startOfMonth, startOfYear, differenceInCalendarDays, max as dMax, min as dMin } from "date-fns";
import { createClient } from "@/lib/supabase/server";
import DeleteButton from "@/components/DeleteButton";
import DocumentUpload from "@/components/DocumentUpload";
import PropertyCashflow from "@/components/PropertyCashflow";
import MortgageSection from "@/components/MortgageSection";
import PropertyPhotoGallery from "@/components/PropertyPhotoGallery";
import { parseDbDate } from "@/lib/dates";

export default async function PropertyDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const supabase = await createClient();

  const { data: property } = await supabase
    .from("properties")
    .select("*, units(id, unit_label, status, bedrooms, bathrooms, square_feet)")
    .eq("id", id)
    .maybeSingle();

  if (!property) notFound();

  const cashflowSince = format(startOfMonth(subMonths(new Date(), 11)), "yyyy-MM-dd");

  const [leasesRes, paymentsRes, expensesRes, maintRes, cashflowPaymentsRes, cashflowExpensesRes, distRes] = await Promise.all([
    supabase
      .from("leases")
      .select("*, tenants(id, full_name), units!inner(id, unit_label, property_id)")
      .eq("units.property_id", id)
      .order("start_date", { ascending: false }),
    selectPayments((withType) =>
      supabase
        .from("payments")
        .select(
          withType
            ? "id, amount, payment_date, for_month, payment_type, leases!inner(units!inner(property_id), tenants(full_name))"
            : "id, amount, payment_date, for_month, leases!inner(units!inner(property_id), tenants(full_name))"
        )
        .eq("leases.units.property_id", id)
        .order("payment_date", { ascending: false })
        .limit(10)
    ),
    supabase
      .from("expenses")
      .select("id, amount, description, category, expense_date")
      .eq("property_id", id)
      .order("expense_date", { ascending: false })
      .limit(10),
    supabase
      .from("maintenance_requests")
      .select("id, title, status, priority, reported_date, cost")
      .eq("property_id", id)
      .order("reported_date", { ascending: false })
      .limit(10),
    // Cashflow counts rent only — deposits are held for the tenant, not income.
    selectPayments((withType) =>
      supabase
        .from("payments")
        .select(
          withType
            ? "amount, for_month, payment_type, leases!inner(units!inner(property_id))"
            : "amount, for_month, leases!inner(units!inner(property_id))"
        )
        .eq("leases.units.property_id", id)
        .gte("for_month", cashflowSince)
    ),
    supabase
      .from("expenses")
      .select("amount, expense_date")
      .eq("property_id", id)
      .gte("expense_date", cashflowSince),
    supabase
      .from("distributions")
      .select("amount, distribution_date")
      .eq("property_id", id)
      .gte("distribution_date", cashflowSince),
  ]);

  const leases = (leasesRes.data || []) as any[];
  const payments = paymentsRes as any[];
  const expenses = (expensesRes.data || []) as any[];
  const maintenance = (maintRes.data || []) as any[];
  const cashflowPayments = rentOnly(cashflowPaymentsRes) as any[];
  const cashflowExpenses = (cashflowExpensesRes.data || []) as any[];
  const cashflowDistributions = (distRes.data || []) as any[];

  // Cover photo (most recent property photo) for the hero strip
  const { data: coverDoc } = await supabase
    .from("documents")
    .select("file_path")
    .eq("property_id", id)
    .eq("document_type", "photo")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  let coverUrl: string | null = null;
  if (coverDoc?.file_path) {
    const { data: signed } = await supabase.storage
      .from("documents")
      .createSignedUrl(coverDoc.file_path, 3600);
    coverUrl = signed?.signedUrl || null;
  }

  const totalRent = leases
    .filter((l: any) => l.status === "active")
    .reduce((s: number, l: any) => s + Number(l.monthly_rent), 0);

  return (
    <div className="p-4 sm:p-6 max-w-6xl mx-auto">
      <div className="flex items-center gap-2 text-sm text-stone-500 mb-4">
        <Link href="/properties" className="hover:underline">Rental Homes</Link>
        <span>›</span>
        <span className="text-stone-900 truncate">{property.name}</span>
      </div>

      {coverUrl && (
        <div className="relative h-48 sm:h-64 rounded-xl overflow-hidden mb-6 bg-stone-100">
          <img
            src={coverUrl}
            alt={property.name}
            className="absolute inset-0 w-full h-full object-cover"
          />
          <div className="absolute inset-0 bg-gradient-to-t from-black/30 to-transparent" />
        </div>
      )}

      <div className="flex flex-wrap items-start justify-between gap-3 mb-6">
        <div className="min-w-0">
          <h1 className="text-2xl font-medium">{property.name}</h1>
          <p className="text-sm text-stone-500 mt-1">
            {property.address}
            {property.city ? `, ${property.city}` : ""}
            {property.state ? `, ${property.state}` : ""}
            {property.zip ? ` ${property.zip}` : ""}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Link
            href={`/properties/${property.id}/edit`}
            className="px-3 py-1.5 text-sm bg-white border border-stone-200 rounded-md hover:bg-stone-50"
          >
            Edit
          </Link>
          <DeleteButton
            table="properties"
            id={property.id}
            redirectTo="/properties"
            confirmMessage={`Deleting will permanently remove this property along with ${property.units?.length || 0} unit(s), ${leases.length} lease(s), ${payments.length}+ payment(s), ${expenses.length}+ expense(s), and ${maintenance.length}+ maintenance request(s).${leases.some((l: any) => l.status === "active") ? " ⚠️ This property has ACTIVE leases." : ""}`}
          />
        </div>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-3">
        <Stat label="Type" value={(property.property_type || "—").replace("_", " ")} />
        <Stat label="Bedrooms" value={property.bedrooms ?? "—"} />
        <Stat label="Bathrooms" value={property.bathrooms ?? "—"} />
        <Stat label="Active rent" value={totalRent ? `$${totalRent.toLocaleString()}/mo` : "—"} />
      </div>

      {(() => {
        const yearStart = startOfYear(new Date());
        const today = new Date();
        const ytdDays = differenceInCalendarDays(today, yearStart) + 1;
        const occupiedDays = Math.min(
          ytdDays,
          leases
            .filter((l: any) => parseDbDate(l.start_date) <= today && parseDbDate(l.end_date) >= yearStart)
            .reduce((sum: number, l: any) => {
              const ls = dMax([parseDbDate(l.start_date), yearStart]);
              const le = dMin([parseDbDate(l.end_date), today]);
              return sum + Math.max(0, differenceInCalendarDays(le, ls) + 1);
            }, 0)
        );
        const vacantDays = Math.max(0, ytdDays - occupiedDays);
        if (totalRent === 0 && vacantDays === 0) return null;
        const dailyRate = totalRent ? totalRent / 30 : 0;
        const lostRent = vacantDays * dailyRate;
        return (
          <div className="bg-white border border-stone-200 rounded-xl p-4 mb-3 flex flex-wrap items-center justify-between gap-3 text-sm">
            <div>
              <span className="text-stone-500">Vacancy YTD: </span>
              <span className="font-medium">{vacantDays} days</span>
              <span className="text-stone-500"> of {ytdDays} ({Math.round((vacantDays / ytdDays) * 100)}%)</span>
            </div>
            {dailyRate > 0 && (
              <div>
                <span className="text-stone-500">Estimated lost rent: </span>
                <span className="font-medium text-amber-700">
                  ${Math.round(lostRent).toLocaleString()}
                </span>
              </div>
            )}
          </div>
        );
      })()}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3 mb-3">
        <div className="bg-white border border-stone-200 rounded-xl p-4">
          <h2 className="font-medium mb-3">Units</h2>
          {property.units?.length === 0 ? (
            <p className="text-sm text-stone-500">No units.</p>
          ) : (
            <ul className="text-sm divide-y divide-stone-100">
              {property.units?.map((u: any) => (
                <li key={u.id} className="flex justify-between py-2">
                  <span>{u.unit_label}</span>
                  <span className="capitalize text-stone-600">{u.status}</span>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="bg-white border border-stone-200 rounded-xl p-4">
          <h2 className="font-medium mb-3">Leases</h2>
          {leases.length === 0 ? (
            <p className="text-sm text-stone-500">No leases yet.</p>
          ) : (
            <ul className="text-sm divide-y divide-stone-100">
              {leases.map((l: any) => (
                <li key={l.id} className="flex justify-between py-2">
                  <div>
                    <Link href={`/tenants/${l.tenants?.id}`} className="hover:underline">
                      {l.tenants?.full_name}
                    </Link>
                    <div className="text-xs text-stone-500">
                      {format(parseDbDate(l.start_date), "MMM yyyy")} – {format(parseDbDate(l.end_date), "MMM yyyy")} · {l.status}
                    </div>
                  </div>
                  <div className="text-right">
                    <div>${Number(l.monthly_rent).toLocaleString()}</div>
                    <Link
                      href={`/leases/${l.id}/edit`}
                      className="text-xs text-teal-700 hover:underline"
                    >
                      Edit
                    </Link>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      <div className="mb-3">
        <PropertyPhotoGallery propertyId={property.id} />
      </div>

      <div className="mb-3">
        <PropertyCashflow
          monthsBack={12}
          payments={cashflowPayments.map((p: any) => ({ amount: p.amount, for_month: p.for_month }))}
          expenses={cashflowExpenses.map((e: any) => ({ amount: e.amount, expense_date: e.expense_date }))}
          distributions={cashflowDistributions.map((d: any) => ({
            amount: d.amount,
            distribution_date: d.distribution_date,
          }))}
        />
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3 mb-3">
        <div className="bg-white border border-stone-200 rounded-xl p-4">
          <h2 className="font-medium mb-3">Recent payments</h2>
          {payments.length === 0 ? (
            <p className="text-sm text-stone-500">No payments yet.</p>
          ) : (
            <ul className="text-sm divide-y divide-stone-100">
              {payments.map((p: any) => (
                <li key={p.id} className="flex justify-between py-2">
                  <span>
                    {p.leases?.tenants?.full_name || "—"}
                    {isDepositPayment(p) && (
                      <span className="ml-1.5 text-xs px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-800">
                        Deposit
                      </span>
                    )}
                  </span>
                  <span className="text-green-700">${Number(p.amount).toLocaleString()}</span>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="bg-white border border-stone-200 rounded-xl p-4">
          <h2 className="font-medium mb-3">Recent expenses</h2>
          {expenses.length === 0 ? (
            <p className="text-sm text-stone-500">No expenses yet.</p>
          ) : (
            <ul className="text-sm divide-y divide-stone-100">
              {expenses.map((e: any) => (
                <li key={e.id} className="flex justify-between py-2">
                  <div>
                    <div>{e.description}</div>
                    <div className="text-xs text-stone-500 capitalize">{e.category.replace("_", " ")}</div>
                  </div>
                  <span className="text-red-700">−${Number(e.amount).toLocaleString()}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <div className="bg-white border border-stone-200 rounded-xl p-4">
          <h2 className="font-medium mb-3">Maintenance</h2>
          {maintenance.length === 0 ? (
            <p className="text-sm text-stone-500">No maintenance requests.</p>
          ) : (
            <ul className="text-sm divide-y divide-stone-100">
              {maintenance.map((m: any) => (
                <li key={m.id} className="flex justify-between py-2">
                  <div>
                    <div>{m.title}</div>
                    <div className="text-xs text-stone-500 capitalize">
                      {m.priority} · {m.status.replace("_", " ")}
                    </div>
                  </div>
                  <span className="text-stone-600">
                    {m.cost ? `$${Number(m.cost).toLocaleString()}` : "—"}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>

        <MortgageSection propertyId={property.id} />
      </div>

      <div className="mt-3">
        <DocumentUpload propertyId={property.id} />
      </div>

      {property.notes && (
        <div className="bg-white border border-stone-200 rounded-xl p-4 mt-3">
          <h2 className="font-medium mb-2">Notes</h2>
          <p className="text-sm text-stone-700 whitespace-pre-wrap">{property.notes}</p>
        </div>
      )}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="bg-white border border-stone-200 rounded-xl p-4">
      <div className="text-xs text-stone-500 mb-1">{label}</div>
      <div className="text-base font-medium capitalize">{value}</div>
    </div>
  );
}
