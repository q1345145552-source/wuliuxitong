import type { Viewport } from "next";
import type { ReactNode } from "react";

// The product page has a quantity box in a bar fixed to the bottom: let the keyboard shrink the page (like the chat
// page) so the bar rises with the keyboard instead of being covered by it. Other /m pages keep the default.
export const viewport: Viewport = { interactiveWidget: "resizes-content" };

export default function ClearanceProductsLayout({ children }: { children: ReactNode }) {
  return children;
}
