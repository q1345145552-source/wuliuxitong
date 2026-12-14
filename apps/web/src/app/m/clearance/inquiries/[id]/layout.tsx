import type { Viewport } from "next";
import type { ReactNode } from "react";

// The inquiry chat moves its input bar with the keyboard exactly like the Messages page (messages/layout.tsx,
// messages/chat-viewport.ts): the keyboard resizes the page here; other /m pages keep the default.
export const viewport: Viewport = { interactiveWidget: "resizes-content" };

export default function ClearanceInquiryChatLayout({ children }: { children: ReactNode }) {
  return children;
}
