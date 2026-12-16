import type { Viewport } from "next";
import InquiryChat from "./thread";

export const viewport: Viewport = { interactiveWidget: "resizes-content" };

export default function InquiryPage() {
  return <InquiryChat />;
}
