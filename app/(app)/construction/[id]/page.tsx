import Link from "next/link";
import { notFound } from "next/navigation";
import { format } from "date-fns";
import { createClient } from "@/lib/supabase/server";
import DeleteButton from "@/components/DeleteButton";
import ConstructionExpensesPanel from "@/components/ConstructionExpensesPanel";
import ConstructionInvoiceImport from "@/components/ConstructionInvoiceImport";
import ConvertToPropertyButton from "@/components/ConvertToPropertyButton";
import PropertyPhotoGallery from "@/components/PropertyPhotoGallery";
import { parseDbDate } from "@/lib/dates";
import {
  isBuilderPayment,
  isLandCost,
  normalizeCategory,
  splitTotals,
} from "@/lib/construction";

function money(n: number): string {
  return n.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

const STATUS_LABEL: Record<string, string> = {
  planning: "Planning",
  in_progress: "In progress",
  on_hold: "On hold",
  completed: "Completed",
};

const STATUS_COLOR: Record<string, string> = {
  planning: "bg-stone-100 text-stone-700",
  in_progress: "bg-amber-100 text-amber-800",
  on_hold: "bg-stone-200 text-stone-700",
  completed: "bg-emerald-100 text-emerald-800",
};

export default async function ConstructionDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const supabase = await createClient();

  const { data: project } = await supabase
    .from("construction_projects")
    .select("*")
    .eq("id", id)
    .maybeSingle();

  if (!project) notFound();

  const { data: expenses } = await supabase
    .from("construction_expenses")
    .select("*")
    .eq("project_id", id)
    .order("expense_date", { ascending: false });

  const list = (expenses || []) as any[];
  // Money handed to the builder funds the work; it is not what the house cost.
  // The two are kept apart so neither double-counts the other.
  const costRows = list.filter((e) => !isBuilderPayment(e));
  const builderRows = list.filter((e) => isBuilderPayment(e));
  const totals = splitTotals(list);
  const spent = totals.cost;
  const budget = Number(project.budget) || 0;
  const remaining = budget > 0 ? budget - spent : 0;
  const pct = budget > 0 ? Math.min(100, Math.round((spent / budget) * 100)) : 0;

  // Receipt counts per expense
  const expenseIds = list.map((e) => e.id);
  let receiptCounts: Record<string, number> = {};
  if (expenseIds.length > 0) {
    const { data: docs } = await supabase
      .from("documents")
      .select("construction_expense_id")
      .in("construction_expense_id", expenseIds);
    (docs || []).forEach((d: any) => {
      const key = d.construction_expense_id;
      if (key) receiptCounts[key] = (receiptCounts[key] || 0) + 1;
    });
  }

  // Cover photo (most recent project photo). Signed URL for the hero strip.
  const { data: coverDoc } = await supabase
    .from("documents")
    .select("file_path")
    .eq("construction_project_id", id)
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

  // Spend by trade. A payment to the builder is not a trade, and neither is
  // the lot: at $30,851 against a $650 foundation it would sit on top of the
  // list and squash every real trade's bar to nothing.
  const tradeRows = costRows.filter((e) => !isLandCost(e));
  const byCategory = tradeRows.reduce<Record<string, number>>((acc, e: any) => {
    // Group on the normalised label, so one trade is one line however its
    // name was spelled when the row was created.
    const k = normalizeCategory(e.category);
    acc[k] = (acc[k] || 0) + Number(e.amount);
    return acc;
  }, {});
  const allCategories = Object.entries(byCategory).sort((a, b) => b[1] - a[1]);
  const TOP_CATEGORIES = 8;
  const categories = allCategories.slice(0, TOP_CATEGORIES);
  const restCategories = allCategories.slice(TOP_CATEGORIES);
  const restTotal = restCategories.reduce((sum, [, amt]) => sum + amt, 0);

  return (
    <div className="p-4 sm:p-6 max-w-6xl mx-auto">
      <div className="flex items-center gap-2 text-sm text-stone-500 mb-4">
        <Link href="/construction" className="hover:underline">
          Construction
        </Link>
        <span>›</span>
        <span className="text-stone-900">{project.name}</span>
      </div>

      {coverUrl && (
        <div className="relative h-48 sm:h-64 rounded-xl overflow-hidden mb-6 bg-stone-100">
          <img
            src={coverUrl}
            alt={project.name}
            className="absolute inset-0 w-full h-full object-cover"
          />
          <div className="absolute inset-0 bg-gradient-to-t from-black/30 to-transparent" />
        </div>
      )}

      <div className="flex flex-wrap items-start justify-between gap-3 mb-6">
        <div className="min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <h1 className="text-2xl font-medium">{project.name}</h1>
            <span
              className={`text-xs px-2 py-0.5 rounded-full ${
                STATUS_COLOR[project.status] || "bg-stone-100"
              }`}
            >
              {STATUS_LABEL[project.status] || project.status}
            </span>
          </div>
          <p className="text-sm text-stone-500 mt-1">
            {project.address || "—"}
            {project.city ? ` · ${project.city}` : ""}
            {project.state ? `, ${project.state}` : ""}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <ConvertToPropertyButton
            projectId={project.id}
            alreadyLinkedPropertyId={project.property_id}
          />
          <Link
            href={`/construction/${project.id}/edit`}
            className="px-3 py-1.5 text-sm bg-white border border-stone-200 rounded-md hover:bg-stone-50"
          >
            Edit
          </Link>
          <DeleteButton
            table="construction_projects"
            id={project.id}
            redirectTo="/construction"
            confirmMessage="Delete this project and all its expenses?"
          />
        </div>
      </div>

      {/*
        Statements, not tiles. Each block lists its parts and rules off into
        the total they make, the way a bill does, so the arithmetic is visible
        rather than something the reader has to do in his head. Three tiles
        side by side showed three numbers and no relationship between them.
      */}
      <div className="bg-white border border-stone-200 rounded-xl divide-y divide-stone-200 mb-5">
        <MoneyTable
          heading="What this project cost"
          rows={[
            ...(totals.landCost > 0
              ? [
                  {
                    term: "The lot",
                    detail: "land, bought before building",
                    value: `$${money(totals.landCost)}`,
                  },
                ]
              : []),
            {
              term: "The house",
              detail: "materials, labour, permits",
              value: `$${money(totals.buildCost)}`,
            },
          ]}
          footLabel="Total project cost"
          footValue={`$${money(totals.cost)}`}
        />

        {totals.builderPaidCost > 0 && totals.ownerPaidCost > 0 && (
          <MoneyTable
            heading="Who paid for it"
            rows={[
              {
                term: "The builder",
                detail: "out of the advances you gave him",
                value: `$${money(totals.builderPaidCost)}`,
              },
              {
                term: "You, directly",
                detail: "your own money, no advance behind it",
                value: `$${money(totals.ownerPaidCost)}`,
              },
            ]}
            footLabel="Total project cost"
            footValue={`$${money(totals.cost)}`}
          />
        )}

        {builderRows.length > 0 && (
          <MoneyTable
            heading="Where you stand with the builder"
            rows={[
              {
                term: "You gave him",
                detail: `${builderRows.length} ${
                  builderRows.length === 1 ? "payment" : "payments"
                }`,
                value: `$${money(totals.paidToBuilder)}`,
              },
              {
                term: "He spent on this house",
                detail: "the part of the cost he paid for",
                value: `\u2212$${money(totals.builderPaidCost)}`,
              },
            ]}
            footLabel={totals.balance >= 0 ? "He is still holding" : "He is out of pocket"}
            footValue={`$${money(Math.abs(totals.balance))}`}
            footTone={totals.balance >= 0 ? undefined : "rose"}
            note={
              totals.balance >= 0
                ? "Money you have given him that has not been spent yet."
                : "He has spent more on this house than you have given him."
            }
          />
        )}

        {budget > 0 && (
          <MoneyTable
            heading="Against budget"
            rows={[
              { term: "Budget", value: `$${money(budget)}` },
              { term: "Spent so far", value: `\u2212$${money(totals.cost)}` },
            ]}
            footLabel={remaining >= 0 ? "Left to spend" : "Over budget by"}
            footValue={`$${money(Math.abs(remaining))}`}
            footTone={remaining < 0 ? "rose" : undefined}
          />
        )}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-3 mb-3">
        <div id="add-expense" className="lg:col-span-2 scroll-mt-20 space-y-3">
          <ConstructionInvoiceImport projectId={project.id} projectName={project.name} />
          <ConstructionExpensesPanel
            projectId={project.id}
            expenses={costRows}
            receiptCounts={receiptCounts}
            title="What the house cost"
            addLabel="Log expense"
            entryType="cost"
          />
          <ConstructionExpensesPanel
            projectId={project.id}
            expenses={builderRows}
            receiptCounts={receiptCounts}
            title="Paid to the builder"
            addLabel="Log payment"
            entryType="builder_payment"
            showFilters={false}
          />
        </div>

        <div className="bg-white border border-stone-200 rounded-xl p-4 h-fit">
          <h2 className="font-medium mb-3">By category</h2>
          {categories.length === 0 ? (
            <p className="text-sm text-stone-500">No spend yet.</p>
          ) : (
            <ul className="text-sm space-y-2">
              {categories.map(([cat, amt]) => {
                const catPct =
                  totals.buildCost > 0 ? Math.round((amt / totals.buildCost) * 100) : 0;
                return (
                  <li key={cat}>
                    <div className="flex justify-between mb-1">
                      <span>{cat}</span>
                      <span className="font-medium">${amt.toLocaleString()}</span>
                    </div>
                    <div className="w-full h-1 bg-stone-100 rounded-full overflow-hidden">
                      <div
                        className="h-full bg-teal-600"
                        style={{ width: `${catPct}%` }}
                      />
                    </div>
                  </li>
                );
              })}
              {restCategories.length > 0 && (
                <li className="pt-1 border-t border-stone-100 flex justify-between text-stone-500">
                  <span>
                    {restCategories.length} smaller categor
                    {restCategories.length === 1 ? "y" : "ies"}
                  </span>
                  <span className="font-medium">${restTotal.toLocaleString()}</span>
                </li>
              )}
            </ul>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <div className="bg-white border border-stone-200 rounded-xl p-4">
          <h2 className="font-medium mb-3">Project info</h2>
          <Field label="Type" value={(project.property_type || "—").replace(/_/g, " ")} />
          <Field
            label="Bedrooms / Bathrooms"
            value={`${project.bedrooms ?? "—"} bd · ${project.bathrooms ?? "—"} ba`}
          />
          <Field label="Square feet" value={project.square_feet?.toLocaleString() || "—"} />
          <Field
            label="Started"
            value={project.start_date ? format(parseDbDate(project.start_date), "MMM d, yyyy") : "—"}
          />
          <Field
            label="Expected completion"
            value={
              project.expected_completion_date
                ? format(parseDbDate(project.expected_completion_date), "MMM d, yyyy")
                : "—"
            }
          />
          <Field
            label="Actual completion"
            value={
              project.actual_completion_date
                ? format(parseDbDate(project.actual_completion_date), "MMM d, yyyy")
                : "—"
            }
          />
        </div>

        <div className="bg-white border border-stone-200 rounded-xl p-4">
          <h2 className="font-medium mb-3">Notes</h2>
          {project.notes ? (
            <p className="text-sm whitespace-pre-wrap text-stone-700">{project.notes}</p>
          ) : (
            <p className="text-sm text-stone-500">No notes.</p>
          )}
          {project.property_id && (
            <p className="text-xs text-stone-500 mt-4">
              This build has been converted to a rental property.
            </p>
          )}
        </div>
      </div>

      <div className="mt-3">
        <PropertyPhotoGallery constructionProjectId={project.id} />
      </div>
    </div>
  );
}

type MoneyRow = { term: string; detail?: string; value: string };

/**
 * A short statement: its parts, a rule, and the total they come to. The
 * amounts are a real column, so they line up on the decimal point -- which is
 * what makes two figures comparable at a glance.
 */
function MoneyTable({
  heading,
  rows,
  footLabel,
  footValue,
  footTone,
  note,
}: {
  heading: string;
  rows: MoneyRow[];
  footLabel: string;
  footValue: string;
  footTone?: "rose";
  note?: string;
}) {
  return (
    <div className="px-4 py-3">
      <h2 className="text-sm font-medium text-stone-700 mb-1">{heading}</h2>
      <table className="w-full text-sm">
        <tbody>
          {rows.map((r) => (
            <tr key={r.term} className="align-baseline">
              <td className="py-1 pr-3 text-stone-600">
                {r.term}
                {r.detail && (
                  <span className="block text-xs text-stone-500">{r.detail}</span>
                )}
              </td>
              <td className="py-1 text-right tabular-nums whitespace-nowrap text-stone-800">
                {r.value}
              </td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="border-t border-stone-300">
            <th
              scope="row"
              className={`py-1.5 pr-3 text-left font-medium ${
                footTone === "rose" ? "text-rose-800" : "text-stone-800"
              }`}
            >
              {footLabel}
            </th>
            <td
              className={`py-1.5 text-right font-semibold tabular-nums whitespace-nowrap ${
                footTone === "rose" ? "text-rose-700" : "text-stone-900"
              }`}
            >
              {footValue}
            </td>
          </tr>
        </tfoot>
      </table>
      {note && <p className="text-xs text-stone-500 mt-1.5">{note}</p>}
    </div>
  );
}

function Field({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="flex justify-between text-sm py-1.5 border-b border-stone-100 last:border-0">
      <span className="text-stone-500">{label}</span>
      <span className="capitalize">{value || "—"}</span>
    </div>
  );
}
