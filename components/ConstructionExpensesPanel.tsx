"use client";
import {
  entryTypeOf,
  importedLinesOf,
  isBuilderPayment,
  normalizeCategory,
  paidByOf,
} from "@/lib/construction";

import { useMemo, useState } from "react";
import { format } from "date-fns";
import { Search, Plus, Pencil, FileText, ChevronRight } from "lucide-react";
import { toast } from "sonner";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { parseDbDate } from "@/lib/dates";
import ConstructionExpenseForm from "@/components/forms/ConstructionExpenseForm";
import ConfirmDialog from "@/components/ui/ConfirmDialog";
import { Trash2 } from "lucide-react";

type Expense = {
  id: string;
  expense_date: string;
  amount: number | string;
  category: string;
  description: string;
  vendor: string | null;
  notes: string | null;
  paid_by?: string | null;
};

/**
 * A row the importer rolled up holds its individual charges in the notes. Show
 * them on demand: "19 transactions" is a count, not an answer, and the only
 * way to see what those nineteen were was to open the edit drawer and read
 * the notes field.
 */
function ExpenseLines({ expense }: { expense: Expense }) {
  const lines = useMemo(() => importedLinesOf(expense), [expense]);
  const [open, setOpen] = useState(false);
  if (lines.length === 0) return null;
  return (
    <div className="mt-1.5">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="inline-flex items-center gap-1 text-xs text-teal-700 hover:text-teal-900"
      >
        <ChevronRight
          className={`w-3.5 h-3.5 shrink-0 transition-transform ${open ? "rotate-90" : ""}`}
        />
        {open ? "Hide" : "Show"} {lines.length} transaction
        {lines.length === 1 ? "" : "s"}
      </button>
      {open && (
        <ul className="mt-1.5 border border-stone-200 rounded-lg divide-y divide-stone-100 overflow-hidden">
          {lines.map((l, i) => (
            <li
              key={`${i}-${l.description}`}
              className="px-2.5 py-1.5 bg-stone-50 flex justify-between gap-3 text-xs"
            >
              <span className="text-stone-600 break-words min-w-0">
                {l.date && (
                  <span className="text-stone-400 mr-1.5 whitespace-nowrap">
                    {format(parseDbDate(l.date), "MMM d")}
                  </span>
                )}
                {l.description}
              </span>
              {l.amount !== null && (
                <span className="font-medium tabular-nums whitespace-nowrap text-stone-700">
                  $
                  {l.amount.toLocaleString("en-US", {
                    minimumFractionDigits: 2,
                    maximumFractionDigits: 2,
                  })}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Who settled the bill, said in two words next to the row. */
function PaidByTag({ expense }: { expense: Expense }) {
  const builder = paidByOf(expense) === "builder";
  return (
    <span
      className={`text-[11px] px-1.5 py-0.5 rounded shrink-0 ${
        builder ? "bg-amber-50 text-amber-800" : "bg-teal-50 text-teal-800"
      }`}
    >
      {builder ? "Builder paid" : "You paid"}
    </span>
  );
}

type Props = {
  projectId: string;
  expenses: Expense[];
  receiptCounts: Record<string, number>;
  /** Heading, so the same panel can list costs or payments to the builder. */
  title?: string;
  addLabel?: string;
  /** What a row added from this panel counts as. */
  entryType?: "cost" | "builder_payment";
  /** Search, category chips and phase grouping only make sense for costs. */
  showFilters?: boolean;
};

// Phases group categories so spend can be tracked across stages of a build.
// Keys are normalised labels (see normalizeCategory), so a row spelled
// "materials" by hand and one imported as "Building Materials" land together.
const PHASES: { key: string; label: string; categories: string[] }[] = [
  {
    key: "pre",
    label: "Pre-construction",
    categories: [
      "Land",
      "Permits",
      "Design",
      "Planner",
      "Inspection",
      "Architect",
    ],
  },
  {
    key: "structure",
    label: "Structure",
    categories: [
      "Foundation",
      "Framing",
      "Framing Labor",
      "Roof",
      "Roofing",
      "Brickwork",
      "Windows",
      "Windows And Doors",
      "Insulation",
      "Sheetrock",
      "Dirtwork",
      "Flatwork",
    ],
  },
  {
    key: "mechanical",
    label: "Mechanical",
    categories: ["Electrical", "Plumbing", "Plumbing Fixtures", "HVAC"],
  },
  {
    key: "finish",
    label: "Finish",
    categories: [
      "Doors And Trim",
      "Trim Labor",
      "Cabinets",
      "Counter Tops",
      "Tile",
      "Flooring",
      "Vinyl Flooring",
      "Paint",
      "Appliances",
      "Light Fixtures",
      "Shower Glass",
      "Garage Doors",
      "Gutters",
      "Fence",
      "Landscaping",
    ],
  },
  {
    key: "general",
    label: "General",
    categories: [
      "Building Materials",
      "Labor",
      "GC Fee",
      "Misc.",
      "Trash",
      "Insurance (Business)",
      "Bank Interest",
      "Lawn Cleaning And Debris",
      "Scammed",
      "City Of Whiteright",
    ],
  },
];

const categoryLabel = normalizeCategory;

export default function ConstructionExpensesPanel({
  projectId,
  expenses,
  receiptCounts,
  title = "Build expenses",
  addLabel = "Log expense",
  entryType = "cost",
  showFilters = true,
}: Props) {
  const router = useRouter();
  const supabase = createClient();
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState<string>("all");
  const [groupByPhase, setGroupByPhase] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editing, setEditing] = useState<Expense | null>(null);
  const [deleteId, setDeleteId] = useState<string | null>(null);

  // Categories actually present, biggest spend first: filtering to a trade
  // with no rows is a dead end, and the chips should match what is on screen.
  const presentCats = useMemo(() => {
    const totals = new Map<string, number>();
    expenses.forEach((e) => {
      const k = categoryLabel(e.category);
      totals.set(k, (totals.get(k) || 0) + Number(e.amount));
    });
    return Array.from(totals.entries())
      .sort((a, b) => b[1] - a[1])
      .map(([k]) => k);
  }, [expenses]);
  const quickCats = presentCats.slice(0, 6);

  const vendorSuggestions = useMemo(() => {
    const set = new Set<string>();
    expenses.forEach((e) => {
      if (e.vendor) set.add(e.vendor);
    });
    return Array.from(set).sort();
  }, [expenses]);

  const filtered = useMemo(() => {
    let list = expenses.slice();
    if (search) {
      const q = search.toLowerCase();
      list = list.filter(
        (e) =>
          e.description.toLowerCase().includes(q) ||
          (e.vendor || "").toLowerCase().includes(q) ||
          e.category.toLowerCase().includes(q),
      );
    }
    if (category !== "all") {
      list = list.filter((e) => categoryLabel(e.category) === category);
    }
    list.sort(
      (a, b) =>
        parseDbDate(b.expense_date).getTime() -
        parseDbDate(a.expense_date).getTime(),
    );
    return list;
  }, [expenses, search, category]);

  const filteredTotal = filtered.reduce((s, e) => s + Number(e.amount), 0);

  function openAdd() {
    setEditing(null);
    setDrawerOpen(true);
  }

  function openEdit(e: Expense) {
    setEditing(e);
    setDrawerOpen(true);
  }

  async function performDelete() {
    if (!deleteId) return;
    const { error } = await supabase
      .from("construction_expenses")
      .delete()
      .eq("id", deleteId);
    if (error) {
      toast.error(error.message);
      return;
    }
    toast.success("Expense deleted");
    setDeleteId(null);
    router.refresh();
  }

  return (
    <>
      <div className="bg-white border border-stone-200 rounded-xl">
        <div className="flex flex-wrap items-center justify-between gap-3 p-4 border-b border-stone-100">
          <div>
            <h2 className="font-medium">{title}</h2>
            <p className="text-xs text-stone-500 mt-0.5">
              {expenses.length} {expenses.length === 1 ? "entry" : "entries"} ·
              ${filteredTotal.toLocaleString()}
            </p>
          </div>
          <button
            type="button"
            onClick={openAdd}
            className="inline-flex items-center gap-1 px-3 py-1.5 text-sm bg-teal-700 text-white rounded-md hover:bg-teal-800"
          >
            <Plus className="w-4 h-4" />
            {addLabel}
          </button>
        </div>

        {showFilters && expenses.length > 0 && (
          <div className="p-4 border-b border-stone-100 space-y-3">
            <div className="relative">
              <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-stone-400" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search description, vendor, or category..."
                className="w-full pl-9 pr-3 py-2 text-sm border border-stone-200 rounded-md bg-white focus:outline-none focus:ring-2 focus:ring-teal-600"
              />
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <FilterChip
                label="All"
                active={category === "all"}
                onClick={() => setCategory("all")}
              />
              {quickCats.map((c) => (
                <FilterChip
                  key={c}
                  label={c}
                  active={category === c}
                  onClick={() => setCategory(c)}
                />
              ))}
              {presentCats.length > quickCats.length && (
                <select
                  value={
                    quickCats.includes(category) || category === "all"
                      ? ""
                      : category
                  }
                  onChange={(e) =>
                    e.target.value && setCategory(e.target.value)
                  }
                  className="text-xs border border-stone-200 rounded-full px-2.5 py-1 bg-white text-stone-700 focus:outline-none focus:ring-2 focus:ring-teal-600"
                >
                  <option value="">More categories...</option>
                  {presentCats
                    .filter((c) => !quickCats.includes(c))
                    .map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                </select>
              )}
              <label className="ml-auto inline-flex items-center gap-1.5 text-xs text-stone-600 select-none">
                <input
                  type="checkbox"
                  checked={groupByPhase}
                  onChange={(e) => setGroupByPhase(e.target.checked)}
                  className="rounded border-stone-300"
                />
                Group by phase
              </label>
            </div>
          </div>
        )}

        {expenses.length === 0 ? (
          <div className="p-8 text-center">
            <p className="text-sm text-stone-600 mb-3">
              No expenses logged yet. Track lumber, labor, permits,
              subcontractors — anything that costs money on this build.
            </p>
            <button
              type="button"
              onClick={openAdd}
              className="inline-flex items-center gap-1 px-4 py-2 text-sm bg-teal-700 text-white rounded-md hover:bg-teal-800"
            >
              <Plus className="w-4 h-4" />
              Log your first expense
            </button>
          </div>
        ) : filtered.length === 0 ? (
          <div className="p-8 text-center text-sm text-stone-500">
            No expenses match the current filter.
          </div>
        ) : groupByPhase ? (
          <PhaseGroupedView
            expenses={filtered}
            receiptCounts={receiptCounts}
            onEdit={openEdit}
            onDelete={(id) => setDeleteId(id)}
          />
        ) : (
          <ExpensesTable
            expenses={filtered}
            receiptCounts={receiptCounts}
            total={filteredTotal}
            onEdit={openEdit}
            onDelete={(id) => setDeleteId(id)}
          />
        )}
      </div>

      <ConstructionExpenseForm
        projectId={projectId}
        open={drawerOpen}
        onClose={() => {
          setDrawerOpen(false);
          setEditing(null);
        }}
        mode={editing ? "edit" : "create"}
        initial={
          editing
            ? {
                id: editing.id,
                expense_date: editing.expense_date,
                amount: Number(editing.amount),
                category: editing.category,
                paid_by: paidByOf(editing) as "owner" | "builder",
                description: editing.description,
                vendor: editing.vendor || "",
                notes: editing.notes || "",
              }
            : undefined
        }
        defaultEntryType={entryType}
        vendorSuggestions={vendorSuggestions}
      />

      <ConfirmDialog
        open={!!deleteId}
        onClose={() => setDeleteId(null)}
        onConfirm={performDelete}
        title="Delete this expense?"
        message="This will permanently remove the expense from the project."
        confirmLabel="Delete"
        variant="danger"
      />
    </>
  );
}

function FilterChip({
  label,
  active,
  onClick,
}: {
  label: string;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`px-2.5 py-1 text-xs rounded-full border transition-colors ${
        active
          ? "bg-teal-700 text-white border-teal-700"
          : "bg-white border-stone-200 text-stone-700 hover:border-teal-400 hover:bg-stone-50"
      }`}
    >
      {label}
    </button>
  );
}

function ExpensesTable({
  expenses,
  receiptCounts,
  total,
  onEdit,
  onDelete,
}: {
  expenses: Expense[];
  receiptCounts: Record<string, number>;
  total: number;
  onEdit: (e: Expense) => void;
  onDelete: (id: string) => void;
}) {
  return (
    <>
      <div className="hidden md:block overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-stone-50 text-stone-600">
            <tr>
              <th className="text-left px-4 py-2 font-medium">Date</th>
              <th className="text-left px-4 py-2 font-medium">Category</th>
              <th className="text-left px-4 py-2 font-medium">Description</th>
              <th className="text-left px-4 py-2 font-medium">Vendor</th>
              <th className="text-right px-4 py-2 font-medium">Amount</th>
              <th className="text-right px-4 py-2 font-medium w-24"></th>
            </tr>
          </thead>
          <tbody>
            {expenses.map((e) => (
              <tr
                key={e.id}
                className="border-t border-stone-100 hover:bg-stone-50"
              >
                <td className="px-4 py-2.5 text-stone-600 whitespace-nowrap">
                  {format(parseDbDate(e.expense_date), "MMM d, yyyy")}
                </td>
                <td className="px-4 py-2.5">
                  <div className="flex items-center gap-1.5">
                    <span className="text-xs px-2 py-0.5 rounded-full bg-stone-100 text-stone-700">
                      {categoryLabel(e.category)}
                    </span>
                    {!isBuilderPayment(e) && <PaidByTag expense={e} />}
                  </div>
                </td>
                <td className="px-4 py-2.5 min-w-[16rem]">
                  <div className="flex items-start gap-1.5 flex-wrap">
                    <span className="break-words">{e.description}</span>
                    {isBuilderPayment(e) && (
                      <span className="text-xs px-1.5 py-0.5 rounded bg-sky-50 text-sky-800 whitespace-nowrap">
                        Paid to builder
                      </span>
                    )}
                    {receiptCounts[e.id] > 0 && (
                      <FileText
                        className="w-3.5 h-3.5 text-stone-400"
                        aria-label={`${receiptCounts[e.id]} receipt${receiptCounts[e.id] === 1 ? "" : "s"}`}
                      />
                    )}
                  </div>
                  <ExpenseLines expense={e} />
                </td>
                <td className="px-4 py-2.5 text-stone-600">
                  {e.vendor || "—"}
                </td>
                <td className="px-4 py-2.5 text-right font-medium">
                  ${Number(e.amount).toLocaleString()}
                </td>
                <td className="px-4 py-2.5">
                  <div className="flex items-center justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => onEdit(e)}
                      className="text-stone-400 hover:text-teal-700"
                      title="Edit"
                    >
                      <Pencil className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onDelete(e.id)}
                      className="text-stone-400 hover:text-red-600"
                      title="Delete"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </td>
              </tr>
            ))}
            <tr className="border-t border-stone-200 bg-stone-50 font-medium">
              <td className="px-4 py-2 text-stone-600" colSpan={4}>
                Total
                <span className="ml-2 text-xs font-normal text-stone-500">
                  {expenses.length}{" "}
                  {expenses.length === 1 ? "entry" : "entries"}
                </span>
              </td>
              <td className="px-4 py-2 text-right">
                ${total.toLocaleString()}
              </td>
              <td />
            </tr>
          </tbody>
        </table>
      </div>

      <div className="md:hidden p-3 space-y-2">
        {expenses.map((e) => (
          <div key={e.id} className="border border-stone-200 rounded-lg p-3">
            <div className="flex justify-between items-start gap-2">
              <div className="min-w-0 flex-1">
                <div className="font-medium break-words">{e.description}</div>
                <div className="text-xs text-stone-500 mt-0.5 flex items-center gap-1.5 flex-wrap">
                  <span>
                    {format(parseDbDate(e.expense_date), "MMM d, yyyy")} ·{" "}
                    {categoryLabel(e.category)}
                    {e.vendor ? ` · ${e.vendor}` : ""}
                  </span>
                  {!isBuilderPayment(e) && <PaidByTag expense={e} />}
                </div>
              </div>
              <div className="text-right whitespace-nowrap">
                <div className="font-medium">
                  ${Number(e.amount).toLocaleString()}
                </div>
                <div className="flex gap-3 mt-2 justify-end">
                  <button
                    type="button"
                    onClick={() => onEdit(e)}
                    className="text-xs text-teal-700"
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    onClick={() => onDelete(e.id)}
                    className="text-xs text-red-600"
                  >
                    Delete
                  </button>
                </div>
              </div>
            </div>
            <ExpenseLines expense={e} />
          </div>
        ))}
        <div className="bg-stone-50 rounded-lg px-3 py-2 text-sm flex justify-between font-medium">
          <span>Total</span>
          <span>
            <span className="text-xs font-normal text-stone-500 mr-2">
              {expenses.length} {expenses.length === 1 ? "entry" : "entries"}
            </span>
            ${total.toLocaleString()}
          </span>
        </div>
      </div>
    </>
  );
}

function PhaseGroupedView({
  expenses,
  receiptCounts,
  onEdit,
  onDelete,
}: {
  expenses: Expense[];
  receiptCounts: Record<string, number>;
  onEdit: (e: Expense) => void;
  onDelete: (id: string) => void;
}) {
  // Every row must land in exactly one bucket. A category nobody mapped goes
  // to "Other" rather than vanishing from the list.
  const grouped = useMemo(() => {
    const buckets = new Map<string, Expense[]>();
    const other: Expense[] = [];
    expenses.forEach((e) => {
      const cat = categoryLabel(e.category);
      const phase = PHASES.find((p) => p.categories.includes(cat));
      if (!phase) {
        other.push(e);
        return;
      }
      const list = buckets.get(phase.key) || [];
      list.push(e);
      buckets.set(phase.key, list);
    });
    const out = PHASES.map((phase) => ({
      phase,
      items: buckets.get(phase.key) || [],
    }));
    out.push({
      phase: { key: "other", label: "Other", categories: [] },
      items: other,
    });
    return out
      .filter((g) => g.items.length > 0)
      .map((g) => ({
        ...g,
        subtotal: g.items.reduce((s, e) => s + Number(e.amount), 0),
      }));
  }, [expenses]);

  const grandTotal = grouped.reduce((s, g) => s + g.subtotal, 0);
  const entryCount = grouped.reduce((s, g) => s + g.items.length, 0);

  // Closed to begin with: the point of grouping is to read five subtotals at a
  // glance, which forty rows of detail defeat. Opening one is a tap.
  const [openKeys, setOpenKeys] = useState<Set<string>>(new Set());
  const allOpen =
    grouped.length > 0 && grouped.every((g) => openKeys.has(g.phase.key));

  function toggle(key: string) {
    setOpenKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  return (
    <div className="divide-y divide-stone-100">
      <div className="px-3 sm:px-4 py-2 flex justify-end">
        <button
          type="button"
          onClick={() =>
            setOpenKeys(
              allOpen ? new Set() : new Set(grouped.map((g) => g.phase.key)),
            )
          }
          className="text-xs text-teal-700 hover:text-teal-900"
        >
          {allOpen ? "Collapse all" : "Expand all"}
        </button>
      </div>

      {grouped.map(({ phase, items, subtotal }) => {
        const isOpen = openKeys.has(phase.key);
        return (
          <div key={phase.key} className="p-3 sm:p-4">
            <button
              type="button"
              onClick={() => toggle(phase.key)}
              aria-expanded={isOpen}
              className={`w-full flex items-center justify-between gap-2 text-left group ${
                isOpen ? "mb-2" : ""
              }`}
            >
              <h3 className="text-sm font-medium text-stone-800 flex items-center gap-1.5 min-w-0">
                <ChevronRight
                  className={`w-4 h-4 text-stone-400 shrink-0 transition-transform ${
                    isOpen ? "rotate-90" : ""
                  }`}
                />
                <span className="truncate group-hover:text-teal-800">
                  {phase.label}
                </span>
              </h3>
              <div className="text-xs text-stone-500 whitespace-nowrap">
                {items.length} {items.length === 1 ? "entry" : "entries"} ·{" "}
                <span className="font-medium text-stone-700">
                  ${subtotal.toLocaleString()}
                </span>
              </div>
            </button>
            <ul
              className={`text-sm divide-y divide-stone-100 border border-stone-100 rounded-lg overflow-hidden ${
                isOpen ? "" : "hidden"
              }`}
            >
              {items.map((e) => (
                <li key={e.id} className="px-3 py-2 bg-white hover:bg-stone-50">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="font-medium break-words">
                          {e.description}
                        </span>
                        {receiptCounts[e.id] > 0 && (
                          <FileText className="w-3.5 h-3.5 text-stone-400 shrink-0" />
                        )}
                      </div>
                      <div className="text-xs text-stone-500 flex items-center gap-1.5 flex-wrap">
                        <span>
                          {format(parseDbDate(e.expense_date), "MMM d, yyyy")} ·{" "}
                          {categoryLabel(e.category)}
                          {e.vendor ? ` · ${e.vendor}` : ""}
                        </span>
                        <PaidByTag expense={e} />
                      </div>
                    </div>
                    <div className="text-right whitespace-nowrap flex items-center gap-2">
                      <span className="font-medium">
                        ${Number(e.amount).toLocaleString()}
                      </span>
                      <button
                        type="button"
                        onClick={() => onEdit(e)}
                        className="text-stone-400 hover:text-teal-700"
                        title="Edit"
                      >
                        <Pencil className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => onDelete(e.id)}
                        className="text-stone-400 hover:text-red-600"
                        title="Delete"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                  <ExpenseLines expense={e} />
                </li>
              ))}
            </ul>
          </div>
        );
      })}

      <div className="px-3 sm:px-4 py-3 bg-stone-50 flex items-center justify-between text-sm font-medium">
        <span>Total</span>
        <span>
          <span className="text-xs font-normal text-stone-500 mr-2">
            {entryCount} {entryCount === 1 ? "entry" : "entries"}
          </span>
          ${grandTotal.toLocaleString()}
        </span>
      </div>
    </div>
  );
}
