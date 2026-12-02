import { Suspense } from "react";
import { createClient } from "@/lib/supabase/server";
import Link from "next/link";
import { startOfMonth, format } from "date-fns";
import PaymentsList from "@/components/lists/PaymentsList";
import StatusBadge from "@/components/ui/StatusBadge";
import {
  PAYMENT_TYPE_MIGRATION,
  expectedRentForMonth,
  isProratedPayment,
  rentOnly,
  selectPaymentsWithFallback,
  selectPaymentsWithStatus,
} from "@/lib/payments";

export default async function PaymentsPage() {
  const supabase = await createClient();
  const monthStart = format(startOfMonth(new Date()), "yyyy-MM-dd");

  const [leasesRes, monthPayments, recentPaymentsRes, propsRes] = await Promise.all([
    supabase
      .from("leases")
      .select("*, tenants(full_name), units(unit_label, properties(id, name))")
      .eq("status", "active"),
    // prorated_rent carries what a short month actually owes; the older
    // shapes are tried in turn so a pending migration can't blank the page.
    selectPaymentsWithFallback(
      [
        () =>
          supabase
            .from("payments")
            .select("lease_id, amount, payment_type, prorated_rent")
            .eq("for_month", monthStart),
        () =>
          supabase
            .from("payments")
            .select("lease_id, amount, payment_type")
            .eq("for_month", monthStart),
        () =>
          supabase.from("payments").select("lease_id, amount").eq("for_month", monthStart),
      ],
      ["payment_type", "prorated_rent"]
    ),
    selectPaymentsWithStatus((withType) =>
      supabase
        .from("payments")
        .select(
          withType
            ? "id, amount, payment_date, for_month, payment_type, payment_method, reference_number, processor_status, leases(tenants(full_name), units(unit_label, properties(id, name)))"
            : "id, amount, payment_date, for_month, payment_method, reference_number, processor_status, leases(tenants(full_name), units(unit_label, properties(id, name)))"
        )
        .order("payment_date", { ascending: false })
    ),
    supabase.from("properties").select("id, name").order("name"),
  ]);

  const leases = leasesRes.data || [];
  const recentPayments = recentPaymentsRes.rows as any[];
  const properties = (propsRes.data || []) as any[];
  // usedAttempt > 0 means the database lacked a column and an older query
  // shape answered instead — the data is complete, a migration is just behind.
  const needsMigration = monthPayments.usedAttempt > 0 || recentPaymentsRes.missingColumn;
  // Rent collection status counts rent only — security deposits are held for
  // the tenant, not income, so they never close out a rent month.
  const paymentsByLease = rentOnly(monthPayments.rows).reduce((acc: any, p: any) => {
    acc[p.lease_id] = (acc[p.lease_id] || 0) + Number(p.amount);
    return acc;
  }, {});

  const monthRowsByLease = (monthPayments.rows as any[]).reduce(
    (acc: Record<string, any[]>, p: any) => {
      (acc[p.lease_id] ||= []).push(p);
      return acc;
    },
    {}
  );

  // A prorated month is a part month by agreement, not an underpayment, so it
  // is labelled rather than flagged amber.
  const proratedLeases = new Set(
    (monthPayments.rows as any[]).filter(isProratedPayment).map((p: any) => p.lease_id)
  );

  // Rent due this month: the prorated figure where one was agreed, otherwise
  // the lease's full monthly rent.
  const rentDueFor = (lease: any) =>
    expectedRentForMonth(Number(lease.monthly_rent), monthRowsByLease[lease.id] || []);

  const expected = leases.reduce((s, l) => s + rentDueFor(l), 0);
  const collected = (Object.values(paymentsByLease) as number[]).reduce(
    (s: number, v: number) => s + v,
    0
  );

  return (
    <div className="p-4 sm:p-6 max-w-6xl mx-auto">
      <div className="flex flex-wrap items-center justify-between gap-3 mb-6">
        <div>
          <h1 className="text-2xl font-medium">Rent collection</h1>
          <p className="text-sm text-stone-500">
            {format(new Date(), "MMMM yyyy")}
            {needsMigration ? "" : " · rent only (deposits excluded)"}
          </p>
        </div>
        <Link
          href="/payments/new"
          className="px-3 py-1.5 text-sm bg-teal-700 text-white rounded-md hover:bg-teal-800"
        >
          + Record payment
        </Link>
      </div>

      {needsMigration && (
        <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 mb-6 text-sm">
          <div className="font-medium text-amber-900 mb-1">
            Deposit tracking isn&apos;t switched on yet
          </div>
          <p className="text-amber-900/80">
            Run <code className="font-mono">{PAYMENT_TYPE_MIGRATION}</code> in the Supabase SQL
            Editor to separate deposits from rent. Until then every payment below is treated as
            rent — your full history is here and nothing has been lost.
          </p>
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mb-6">
        <KpiCard label="Expected" value={`$${expected.toLocaleString()}`} />
        <KpiCard label="Collected" value={`$${collected.toLocaleString()}`} tone="success" />
        <KpiCard
          label="Outstanding"
          value={`$${Math.max(0, expected - collected).toLocaleString()}`}
          tone="warning"
        />
      </div>

      {leases.length > 0 && (
        <div className="bg-white border border-stone-200 rounded-xl overflow-hidden mb-6">
          <div className="px-4 py-2.5 border-b border-stone-100 bg-stone-50 text-sm font-medium">
            This month status
          </div>
          <div className="hidden md:block">
            <table className="w-full text-sm">
              <thead className="bg-stone-50">
                <tr>
                  <th className="text-left px-4 py-2 font-medium">Property</th>
                  <th className="text-left px-4 py-2 font-medium">Tenant</th>
                  <th className="text-right px-4 py-2 font-medium">Rent</th>
                  <th className="text-right px-4 py-2 font-medium">Paid</th>
                  <th className="text-center px-4 py-2 font-medium">Status</th>
                  <th className="text-center px-4 py-2 font-medium">Action</th>
                </tr>
              </thead>
              <tbody>
                {leases.map((l: any) => {
                  const paid = paymentsByLease[l.id] || 0;
                  const rent = rentDueFor(l);
                  const isPaid = paid >= rent;
                  const isProratedMonth = proratedLeases.has(l.id);
                  const isPartial = !isProratedMonth && paid > 0 && paid < rent;
                  return (
                    <tr key={l.id} className="border-t border-stone-100">
                      <td className="px-4 py-3">
                        {l.units?.properties?.name}
                        {l.units?.unit_label !== "Main" ? ` · ${l.units?.unit_label}` : ""}
                      </td>
                      <td className="px-4 py-3">{l.tenants?.full_name}</td>
                      <td className="px-4 py-3 text-right">
                        <Link
                          href={`/leases/${l.id}/edit`}
                          title="Edit this lease's rent"
                          className="hover:underline decoration-dotted underline-offset-2"
                        >
                          ${rent.toLocaleString()}
                        </Link>
                      </td>
                      <td className="px-4 py-3 text-right">${paid.toLocaleString()}</td>
                      <td className="px-4 py-3 text-center">
                        {isPaid ? (
                          <StatusBadge tone="green">Paid</StatusBadge>
                        ) : isProratedMonth ? (
                          <StatusBadge tone="blue">Prorated</StatusBadge>
                        ) : isPartial ? (
                          <StatusBadge tone="amber">Partial</StatusBadge>
                        ) : (
                          <StatusBadge tone="red">Pending</StatusBadge>
                        )}
                      </td>
                      <td className="px-4 py-3 text-center">
                        <Link
                          href={`/payments/new?lease_id=${l.id}`}
                          className="text-xs text-teal-700 hover:underline"
                        >
                          {isPaid ? "Add another" : "Mark paid"}
                        </Link>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="md:hidden divide-y divide-stone-100">
            {leases.map((l: any) => {
              const paid = paymentsByLease[l.id] || 0;
              const rent = rentDueFor(l);
              const isPaid = paid >= rent;
              const isProratedMonth = proratedLeases.has(l.id);
              const isPartial = !isProratedMonth && paid > 0 && paid < rent;
              return (
                <div key={l.id} className="p-3">
                  <div className="flex justify-between items-start">
                    <div className="min-w-0">
                      <div className="font-medium truncate">{l.tenants?.full_name}</div>
                      <div className="text-xs text-stone-500 truncate">
                        {l.units?.properties?.name}
                      </div>
                    </div>
                    {isPaid ? (
                      <StatusBadge tone="green">Paid</StatusBadge>
                    ) : isProratedMonth ? (
                      <StatusBadge tone="blue">Prorated</StatusBadge>
                    ) : isPartial ? (
                      <StatusBadge tone="amber">Partial</StatusBadge>
                    ) : (
                      <StatusBadge tone="red">Pending</StatusBadge>
                    )}
                  </div>
                  <div className="flex justify-between text-sm mt-2">
                    <span className="text-stone-500">
                      ${paid.toLocaleString()} /{" "}
                      <Link
                        href={`/leases/${l.id}/edit`}
                        className="underline decoration-dotted underline-offset-2"
                      >
                        ${rent.toLocaleString()}
                      </Link>
                    </span>
                    <Link
                      href={`/payments/new?lease_id=${l.id}`}
                      className="text-xs text-teal-700"
                    >
                      {isPaid ? "Add another" : "Mark paid"}
                    </Link>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      <h2 className="text-lg font-medium mb-3">Payment history</h2>
      <Suspense fallback={null}>
        <PaymentsList payments={recentPayments} properties={properties} />
      </Suspense>
    </div>
  );
}

function KpiCard({
  label,
  value,
  tone,
}: {
  label: string;
  value: string;
  tone?: "success" | "warning";
}) {
  const c = tone === "success" ? "text-green-700" : tone === "warning" ? "text-amber-700" : "";
  return (
    <div className="bg-white border border-stone-200 rounded-xl p-4">
      <div className="text-sm text-stone-500 mb-1">{label}</div>
      <div className={`text-2xl font-medium ${c}`}>{value}</div>
    </div>
  );
}
