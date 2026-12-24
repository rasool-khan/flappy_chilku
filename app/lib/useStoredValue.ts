import { useCallback, useSyncExternalStore } from "react";

const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

/**
 * A localStorage value that is safe to render on the server. The first render
 * uses "" on both sides, then React switches to the stored value.
 */
export function useStoredValue(key: string) {
  const value = useSyncExternalStore(
    subscribe,
    () => localStorage.getItem(key) ?? "",
    () => "",
  );
  const setValue = useCallback(
    (next: string) => {
      localStorage.setItem(key, next);
      listeners.forEach((listener) => listener());
    },
    [key],
  );
  return [value, setValue] as const;
}

const never = () => () => {};

/** False while server rendering and on the first render, then true. */
export function useHydrated() {
  return useSyncExternalStore(never, () => true, () => false);
}
