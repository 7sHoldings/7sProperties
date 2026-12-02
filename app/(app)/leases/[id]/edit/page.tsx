"use client";

import { Suspense, use, useEffect, useState } from "react";
import Link from "next/link";
import { createClient } from "@/lib/supabase/client";
import LeaseForm from "@/components/forms/LeaseForm";
import DocumentUpload from "@/components/DocumentUpload";
import { Skeleton } from "@/components/ui/Skeleton";

export default function EditLeasePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const supabase = createClient();
  const [lease, setLease] = useState<any | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    supabase
      .from("leases")
      .select(
        "*, tenants(id, full_name), units(unit_label, properties(id, name))"
      )
      .eq("id", id)
      .maybeSingle()
      .then(({ data, error }) => {
        // A failed read is reported, never shown as a missing lease.
        if (error) setLoadError(error.message);
        else if (!data) setNotFound(true);
        else setLease(data);
      });
  }, [id]);

  return (
    <div className="p-4 sm:p-6 max-w-xl mx-auto">
      <div className="flex items-center gap-2 text-sm text-stone-500 mb-4">
        <Link href="/tenants" className="hover:underline">
          Tenants
        </Link>
        <span>›</span>
        {lease?.tenants ? (
          <>
            <Link href={`/tenants/${lease.tenants.id}`} className="hover:underline">
              {lease.tenants.full_name}
            </Link>
            <span>›</span>
          </>
        ) : null}
        <span className="text-stone-900">Edit lease</span>
      </div>
      <h1 className="text-2xl font-medium mb-1">Edit lease</h1>
      <p className="text-sm text-stone-500 mb-6">
        Change the rent, dates, deposit, or due day on this lease.
      </p>

      {loadError ? (
        <div className="bg-red-50 border border-red-200 rounded-xl p-4 text-sm text-red-900">
          Could not load this lease: {loadError}
        </div>
      ) : notFound ? (
        <p className="text-stone-500">Lease not found.</p>
      ) : !lease ? (
        <div className="bg-white border border-stone-200 rounded-xl p-6 space-y-4">
          <Skeleton className="h-9 w-full" />
          <div className="grid grid-cols-2 gap-3">
            <Skeleton className="h-9" />
            <Skeleton className="h-9" />
          </div>
          <Skeleton className="h-9 w-full" />
        </div>
      ) : (
        <>
          <Suspense fallback={null}>
            <LeaseForm
              mode="edit"
              leaseId={id}
              context={{
                tenantName: lease.tenants?.full_name,
                unitLabel: lease.units?.unit_label,
                propertyName: lease.units?.properties?.name,
              }}
              initial={{
                tenant_id: lease.tenant_id,
                unit_id: lease.unit_id,
                // Already stored as yyyy-MM-dd; slicing avoids the UTC shift
                // that new Date("2025-01-01") causes west of Greenwich.
                start_date: String(lease.start_date).slice(0, 10),
                end_date: String(lease.end_date).slice(0, 10),
                monthly_rent: Number(lease.monthly_rent),
                security_deposit:
                  lease.security_deposit === null ? undefined : Number(lease.security_deposit),
                rent_due_day: lease.rent_due_day ?? 1,
                notes: lease.notes || "",
              }}
            />
          </Suspense>

          <div className="mt-3">
            <DocumentUpload leaseId={id} />
          </div>
        </>
      )}
    </div>
  );
}
