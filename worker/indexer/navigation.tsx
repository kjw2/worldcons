import type { ComponentProps } from "react";

// Static HTML uses native links. There is no client router or prefetch step.
export default function Link({ prefetch, ...props }: ComponentProps<"a"> & { prefetch?: boolean }) {
  return <a {...props} />;
}
export function usePathname() { return "/articles/"; }
export function useSearchParams() { return new URLSearchParams(); }
export function useRouter() { return null; }
export function notFound(): never { throw new Error("unexpected indexer route lookup"); }
