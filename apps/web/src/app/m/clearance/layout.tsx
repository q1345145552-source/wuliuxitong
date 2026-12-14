import type { ReactNode } from "react";
import { ClearanceStateProvider } from "./clearance-state";

// Round 75: the clearance section keeps its list in memory while the customer moves between the list and a product.
export default function ClearanceLayout({ children }: { children: ReactNode }) {
  return <ClearanceStateProvider>{children}</ClearanceStateProvider>;
}
