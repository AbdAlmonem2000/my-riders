// PostgREST applies a default max-rows cap to any request with no explicit
// `.range()` — even one with no `.limit()` in the code at all — so a plain
// `.select()` against a table that can realistically grow past that cap
// (many riders × many days of reports, a big roster, lots of documents)
// silently returns only the first page. The rest just vanishes: no error,
// no warning, nothing to notice it by. This fetches every row instead,
// paging through with a stable `.order("id")` cursor so pages never
// overlap or skip a row.
export async function fetchAllRows<T>(
  queryPage: (range: {
    from: number;
    to: number;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  }) => PromiseLike<{ data: T[] | null; error: any }>,
  pageSize = 1000,
): Promise<T[]> {
  const page = async (n: number) => {
    const { data, error } = await queryPage({ from: n * pageSize, to: (n + 1) * pageSize - 1 });
    if (error) throw new Error(error.message);
    return data ?? [];
  };
  // First page alone (most reads fit in it); past that, the next few pages
  // are requested together instead of strictly one after another — a page
  // past the end just comes back empty.
  const first = await page(0);
  const rows: T[] = [...first];
  if (first.length < pageSize) return rows;
  const PARALLEL = 4;
  for (let next = 1; ; next += PARALLEL) {
    const pages = await Promise.all(Array.from({ length: PARALLEL }, (_, i) => page(next + i)));
    for (const p of pages) {
      rows.push(...p);
      if (p.length < pageSize) return rows;
    }
  }
}
