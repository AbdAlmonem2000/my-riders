import * as React from "react";
import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react";

import { cn } from "@/lib/utils";

// ---------------------------------------------------------------------------
// Click-to-sort for every table in the app. Clicking a column heading sorts
// the rows by that column (ascending → descending → back to the original
// order). It works from what each cell actually shows on screen, so no page
// has to wire anything up: dates (15/12/2026 or 2026-12-15) sort as dates,
// numbers ("1,250.50 ر.س", "١٢") as numbers, everything else as text in
// Arabic + English order. Empty cells always go last.
//
// - A cell can give its own sort value with `data-sort="…"`.
// - A row marked `data-sort-fixed` (a totals row inside the body) stays put.
// - A heading with its own controls (a checkbox, a sort button) or without
//   any text isn't clickable; `<Table sortable={false}>` turns it off for a
//   whole table.
// ---------------------------------------------------------------------------

type TableSort = { col: number; dir: "asc" | "desc" } | null;
type TableSortCtx = { sort: TableSort; setSort: (s: TableSort) => void };
const SortContext = React.createContext<TableSortCtx | null>(null);

const collator = new Intl.Collator(["ar", "en"], { numeric: true, sensitivity: "base" });

function toLatinDigits(s: string): string {
  return s
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06f0-\u06f9]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/\u066b/g, ".")
    .replace(/\u066c/g, ",");
}

type SortVal = { kind: 0 | 1 | 2; num: number; text: string };
type SortKey = SortVal | null;

function sortKeyOf(raw: string): SortKey {
  const text = toLatinDigits(raw).replace(/\s+/g, " ").trim();
  if (!text || text === "—" || text === "-") return null;
  // A date anywhere in the cell (dd/mm/yyyy or yyyy-mm-dd).
  let m = /(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})/.exec(text);
  if (m) return { kind: 0, num: Date.UTC(+m[3], +m[2] - 1, +m[1]), text };
  m = /(\d{4})-(\d{1,2})-(\d{1,2})/.exec(text);
  if (m) return { kind: 0, num: Date.UTC(+m[1], +m[2] - 1, +m[3]), text };
  // A single number, possibly with a unit or currency around it.
  const nums = text.match(/-?\d[\d,]*(?:\.\d+)?/g);
  if (nums && nums.length === 1) {
    const rest = text.replace(nums[0], "").replace(/[\d]/g, "");
    if (rest.length <= 12) {
      const n = Number(nums[0].replace(/,/g, ""));
      if (Number.isFinite(n)) return { kind: 1, num: n, text };
    }
  }
  return { kind: 2, num: 0, text };
}

function compareKeys(a: SortVal, b: SortVal): number {
  if (a.kind !== b.kind) return a.kind - b.kind;
  if (a.kind === 2) return collator.compare(a.text, b.text);
  return a.num - b.num || collator.compare(a.text, b.text);
}

function nodeText(node: React.ReactNode): string {
  if (node == null || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(nodeText).join("");
  if (React.isValidElement(node)) {
    return nodeText((node.props as { children?: React.ReactNode }).children);
  }
  return "";
}

function hasOwnControls(node: React.ReactNode): boolean {
  if (Array.isArray(node)) return node.some(hasOwnControls);
  if (!React.isValidElement(node)) return false;
  const props = node.props as Record<string, unknown>;
  if (
    typeof node.type === "string" &&
    (node.type === "button" || node.type === "input" || node.type === "select")
  )
    return true;
  if ("onClick" in props || "onSort" in props || "onCheckedChange" in props || "onChange" in props)
    return true;
  return hasOwnControls(props.children as React.ReactNode);
}

function mergeRefs<T>(...refs: (React.Ref<T> | undefined)[]) {
  return (el: T | null) => {
    for (const r of refs) {
      if (typeof r === "function") r(el);
      else if (r) (r as React.MutableRefObject<T | null>).current = el;
    }
  };
}

// `wrapperClassName="overflow-visible"` is for a table that already sits
// inside its own height-capped scroll box: the default wrapper would
// otherwise become a SECOND (horizontal-only, full-height) scroller nested
// inside it — so a sticky header has nothing to stick to, and the
// horizontal scrollbar sits at the very bottom of the whole table instead
// of at the bottom of the visible box.
const Table = React.forwardRef<
  HTMLTableElement,
  React.HTMLAttributes<HTMLTableElement> & { wrapperClassName?: string; sortable?: boolean }
>(({ className, wrapperClassName, sortable = true, ...props }, ref) => {
  const [sort, setSort] = React.useState<TableSort>(null);
  const ctx = React.useMemo(() => (sortable ? { sort, setSort } : null), [sortable, sort]);
  return (
    <SortContext.Provider value={ctx}>
      <div className={cn("relative w-full overflow-auto", wrapperClassName)}>
        <table ref={ref} className={cn("w-full caption-bottom text-sm", className)} {...props} />
      </div>
    </SortContext.Provider>
  );
});
Table.displayName = "Table";

const TableHeader = React.forwardRef<
  HTMLTableSectionElement,
  React.HTMLAttributes<HTMLTableSectionElement>
>(({ className, ...props }, ref) => (
  <thead ref={ref} className={cn("[&_tr]:border-b", className)} {...props} />
));
TableHeader.displayName = "TableHeader";

// Tags each top-level row (or the first row of a fragment that renders a
// row plus its detail row) with its key, so the rendered cells can be read
// back and the units moved as a whole.
function tagUnit(unit: React.ReactNode, key: string): React.ReactNode {
  if (!React.isValidElement(unit)) return unit;
  if (unit.type === React.Fragment) {
    let tagged = false;
    const kids = React.Children.map(
      (unit.props as { children?: React.ReactNode }).children,
      (child) => {
        if (!tagged && React.isValidElement(child)) {
          tagged = true;
          return React.cloneElement(child as React.ReactElement<Record<string, unknown>>, {
            "data-sk": key,
          });
        }
        return child;
      },
    );
    return React.cloneElement(unit, {}, kids);
  }
  return React.cloneElement(unit as React.ReactElement<Record<string, unknown>>, {
    "data-sk": key,
  });
}

const TableBody = React.forwardRef<
  HTMLTableSectionElement,
  React.HTMLAttributes<HTMLTableSectionElement>
>(({ className, children, ...props }, ref) => {
  const ctx = React.useContext(SortContext);
  const sort = ctx?.sort ?? null;
  const bodyRef = React.useRef<HTMLTableSectionElement | null>(null);
  const [order, setOrder] = React.useState<string[] | null>(null);

  const units = React.Children.toArray(children).map((u, i) => {
    const k = React.isValidElement(u) && u.key != null ? String(u.key) : `#${i}`;
    return { k, el: sort ? tagUnit(u, k) : u };
  });
  let rendered = units;
  if (sort && order) {
    const pos = new Map(order.map((k, i) => [k, i]));
    rendered = units
      .map((u, i) => ({ u, p: pos.get(u.k) ?? order.length + i }))
      .sort((a, b) => a.p - b.p)
      .map((x) => x.u);
  }

  // Reads what each row shows in the sorted column and, when the order on
  // screen isn't the sorted one yet, renders once more in that order. Runs
  // before paint, so the unsorted order is never seen. Runs after every
  // render on purpose (the cells' text can change with any re-render); it
  // only sets state when the order actually differs, so it settles at once.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  React.useLayoutEffect(() => {
    if (!sort) {
      if (order) setOrder(null);
      return;
    }
    const body = bodyRef.current;
    if (!body) return;
    const trs = Array.from(body.children).filter(
      (el): el is HTMLTableRowElement => el instanceof HTMLTableRowElement,
    );
    const byKey = new Map<string, HTMLTableRowElement>();
    for (const tr of trs) {
      const k = tr.getAttribute("data-sk");
      if (k != null) byKey.set(k, tr);
    }
    // Rows drawn by a custom row component that doesn't pass the tag on:
    // fall back to matching them up by position, one row per unit.
    if (byKey.size < units.length) {
      if (trs.length !== rendered.length) return;
      byKey.clear();
      rendered.forEach((u, i) => byKey.set(u.k, trs[i]));
    }
    const keyed = units.map((u, i) => {
      const tr = byKey.get(u.k);
      const cell = tr?.cells[sort.col];
      const raw = cell ? (cell.getAttribute("data-sort") ?? cell.textContent ?? "") : "";
      return { k: u.k, i, key: sortKeyOf(raw), fixed: !!tr?.hasAttribute("data-sort-fixed") };
    });
    const movable = keyed
      .filter((x) => !x.fixed)
      .sort((a, b) => {
        if (!a.key && !b.key) return a.i - b.i;
        if (!a.key) return 1;
        if (!b.key) return -1;
        const c = compareKeys(a.key, b.key);
        return (sort.dir === "asc" ? c : -c) || a.i - b.i;
      });
    const next: string[] = [];
    let mi = 0;
    for (const x of keyed) next.push(x.fixed ? x.k : movable[mi++].k);
    const current = rendered.map((u) => u.k);
    if (next.join("\u0000") !== current.join("\u0000")) setOrder(next);
  });

  return (
    <tbody
      ref={mergeRefs(ref, bodyRef)}
      className={cn("[&_tr:last-child]:border-0", className)}
      {...props}
    >
      {rendered.map((u) => u.el)}
    </tbody>
  );
});
TableBody.displayName = "TableBody";

const TableFooter = React.forwardRef<
  HTMLTableSectionElement,
  React.HTMLAttributes<HTMLTableSectionElement>
>(({ className, ...props }, ref) => (
  <tfoot
    ref={ref}
    className={cn("border-t bg-muted/50 font-medium [&>tr]:last:border-b-0", className)}
    {...props}
  />
));
TableFooter.displayName = "TableFooter";

const TableRow = React.forwardRef<HTMLTableRowElement, React.HTMLAttributes<HTMLTableRowElement>>(
  ({ className, ...props }, ref) => (
    <tr
      ref={ref}
      className={cn(
        "border-b transition-colors hover:bg-muted/50 data-[state=selected]:bg-muted",
        className,
      )}
      {...props}
    />
  ),
);
TableRow.displayName = "TableRow";

const TableHead = React.forwardRef<
  HTMLTableCellElement,
  React.ThHTMLAttributes<HTMLTableCellElement> & { sortable?: boolean }
>(({ className, children, sortable = true, onClick, ...props }, ref) => {
  const ctx = React.useContext(SortContext);
  const thRef = React.useRef<HTMLTableCellElement | null>(null);
  const [index, setIndex] = React.useState(-1);
  const canSort =
    !!ctx &&
    sortable &&
    !onClick &&
    (props.colSpan ?? 1) === 1 &&
    nodeText(children).trim() !== "" &&
    !hasOwnControls(children);
  // The column can move (a column shown/hidden before it), so re-read after
  // every render; an unchanged index doesn't re-render.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  React.useLayoutEffect(() => {
    if (canSort && thRef.current) setIndex(thRef.current.cellIndex);
  });
  const active = canSort && ctx?.sort && ctx.sort.col === index ? ctx.sort.dir : null;
  const Icon = active === "asc" ? ArrowUp : active === "desc" ? ArrowDown : ArrowUpDown;
  return (
    <th
      ref={mergeRefs(ref, thRef)}
      className={cn(
        "h-10 px-2 text-left align-middle font-medium text-muted-foreground [&:has([role=checkbox])]:pr-0 [&>[role=checkbox]]:translate-y-[2px]",
        canSort && "cursor-pointer select-none hover:text-foreground",
        active && "text-foreground",
        className,
      )}
      aria-sort={active === "asc" ? "ascending" : active === "desc" ? "descending" : undefined}
      onClick={
        canSort
          ? (e) => {
              const col = e.currentTarget.cellIndex;
              const cur = ctx!.sort;
              ctx!.setSort(
                !cur || cur.col !== col
                  ? { col, dir: "asc" }
                  : cur.dir === "asc"
                    ? { col, dir: "desc" }
                    : null,
              );
            }
          : onClick
      }
      {...props}
    >
      {children}
      {canSort && (
        <Icon
          className={cn(
            "ms-1 inline-block h-3 w-3 align-middle",
            active ? "opacity-100" : "opacity-40",
          )}
        />
      )}
    </th>
  );
});
TableHead.displayName = "TableHead";

const TableCell = React.forwardRef<
  HTMLTableCellElement,
  React.TdHTMLAttributes<HTMLTableCellElement>
>(({ className, ...props }, ref) => (
  <td
    ref={ref}
    className={cn(
      "p-2 align-middle [&:has([role=checkbox])]:pr-0 [&>[role=checkbox]]:translate-y-[2px]",
      className,
    )}
    {...props}
  />
));
TableCell.displayName = "TableCell";

const TableCaption = React.forwardRef<
  HTMLTableCaptionElement,
  React.HTMLAttributes<HTMLTableCaptionElement>
>(({ className, ...props }, ref) => (
  <caption ref={ref} className={cn("mt-4 text-sm text-muted-foreground", className)} {...props} />
));
TableCaption.displayName = "TableCaption";

export { Table, TableHeader, TableBody, TableFooter, TableHead, TableRow, TableCell, TableCaption };
