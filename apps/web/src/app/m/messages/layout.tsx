import type { Viewport } from "next";
import type { ReactNode } from "react";

// Only the chat page lets the keyboard resize the page, so the input bar moves with the keyboard in the
// browser's own frames (chat-viewport.ts explains the iPhone fallback). Other /m pages keep the default.
export const viewport: Viewport = { interactiveWidget: "resizes-content" };

export default function MessagesLayout({ children }: { children: ReactNode }) {
  return children;
}
