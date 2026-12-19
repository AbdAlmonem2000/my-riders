import { useCallback, useEffect, useRef, useState, type SetStateAction } from "react";

// A useState that remembers its value for this visit (sessionStorage), so a
// filter, search or date range stays as it was left while moving to another
// page and back, or reloading. Signing out (clearPersistentState) or closing
// the browser starts everything fresh again. Sets (area pickers,
// multi-selects) are saved too, nested anywhere in the value.
//
// Pages under /admin only render in the browser (the admin check runs there
// first), so the saved value is read straight away in the initializer — no
// first render with the default that would then jump.

const PREFIX = "filters:";

function dropKeys(store: Storage) {
  const keys: string[] = [];
  for (let i = 0; i < store.length; i++) {
    const k = store.key(i);
    if (k && k.startsWith(PREFIX)) keys.push(k);
  }
  for (const k of keys) store.removeItem(k);
}

// Values saved by older versions lived in localStorage and survived a sign
// out — drop them once so nothing old comes back.
if (typeof window !== "undefined") {
  try {
    dropKeys(localStorage);
  } catch {
    // storage unavailable
  }
}

// Called on sign out: every remembered filter, search and date goes back to
// its default for the next sign in.
export function clearPersistentState() {
  if (typeof window === "undefined") return;
  try {
    dropKeys(sessionStorage);
    dropKeys(localStorage);
  } catch {
    // storage unavailable
  }
}

function replacer(_key: string, value: unknown) {
  return value instanceof Set ? { __set: [...value] } : value;
}

function reviver(_key: string, value: unknown) {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const v = value as { __set?: unknown };
    if (Array.isArray(v.__set) && Object.keys(value).length === 1) return new Set(v.__set);
  }
  return value;
}

function read<T>(key: string, initial: T): T {
  if (typeof window === "undefined") return initial;
  try {
    const raw = sessionStorage.getItem(PREFIX + key);
    if (raw == null) return initial;
    const parsed = JSON.parse(raw, reviver) as T;
    // A saved value of another shape (an older version of the page) is
    // dropped instead of breaking the page.
    if (initial == null || parsed == null) return parsed;
    if (initial instanceof Set) return parsed instanceof Set ? parsed : initial;
    if (typeof initial !== typeof parsed) return initial;
    if (initial && typeof initial === "object" && !Array.isArray(initial)) {
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return initial;
      return { ...initial, ...parsed };
    }
    return parsed;
  } catch {
    return initial;
  }
}

export function usePersistentState<T>(key: string, initial: T) {
  const [value, setValue] = useState<T>(() => read(key, initial));
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    try {
      sessionStorage.setItem(PREFIX + key, JSON.stringify(value, replacer));
    } catch {
      // not remembered, still works for this visit
    }
  }, [key, value]);
  const set = useCallback((next: SetStateAction<T>) => setValue(next), []);
  return [value, set] as const;
}
