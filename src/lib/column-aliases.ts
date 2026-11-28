// Header aliases for the columns that identify a rider (Iqama / ID / name).
// Kept apart from excel.ts (which pulls in the ~480KB xlsx parser) so code
// that only needs to RECOGNIZE such a header — e.g. hiding identity columns
// from a payroll invoice table — doesn't pay for the parser.
// Kept separate from ID_ALIASES (rather than one merged list) so a sheet
// that has *both* an Iqama column and a distinct ID column — same rider,
// two different lookup numbers — gets both detected instead of one column
// winning and the other's values becoming unsearchable.
export const IQAMA_ALIASES = [
  "رقم الاقامة",
  "رقم الإقامة",
  "الاقامة",
  "الإقامة",
  "اقامة",
  "إقامة",
  "iqama",
  "iqama number",
  "iqama no",
  "iqama no.",
  "residence id",
  "residence number",
  // In this business the national-ID / "هوية" number IS the Iqama number
  // (same 10-digit document number) — never the platform's rider ID.
  "رقم الهوية",
  "الهوية",
  "هوية",
  "national id",
];

export const ID_ALIASES = [
  "رقم الـ id",
  "رقم ال id",
  "رقم id",
  "id",
  "rider id",
  "courier id",
  "driver id",
  "user id",
  "رقم المندوب",
  "كود المندوب",
  "id number",
  "employee id",
  "emp id",
];

export const NAME_ALIASES = [
  "اسم المندوب",
  "اسم الموظف",
  "الاسم",
  "اسم",
  "name",
  "full name",
  "rider name",
  "employee name",
  "driver name",
  "courier name",
];

const normHeader = (s: string) =>
  String(s ?? "")
    .toLowerCase()
    .replace(/[\s._-]+/g, " ")
    .trim();

// Exact (normalized) match only — the parser's fuzzy "contains" fallback
// would misfire on a single arbitrary header here ("paid" contains "id").
const IDENTITY_HEADERS = new Set(
  [...IQAMA_ALIASES, ...ID_ALIASES, ...NAME_ALIASES].map(normHeader),
);

export function isIdentityHeader(header: string): boolean {
  return IDENTITY_HEADERS.has(normHeader(header));
}
