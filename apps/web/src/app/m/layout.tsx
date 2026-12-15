import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { EARLY_WEBVIEW_GUARD } from "./early-webview-guard";
import { MobileShell } from "./mobile-shell";
import { CustomerMemoryBoundary } from "./customer-memory-boundary";
import { LanguageProvider } from "./language-provider";
import "./transitions.css";

export const metadata: Metadata = { title: "Double H Cargo" };

export const viewport: Viewport = { width: "device-width", initialScale: 1, viewportFit: "cover", themeColor: "#24394e" };

export default function MobileLayout({ children }: { children: ReactNode }) {
  // A native inline script runs while HTML is parsed, without Next's script loader.
  // The loader itself cannot run in the WebViews this guard is meant to help.
  return <><script dangerouslySetInnerHTML={{ __html: EARLY_WEBVIEW_GUARD }} /><LanguageProvider><MobileShell><CustomerMemoryBoundary>{children}</CustomerMemoryBoundary></MobileShell></LanguageProvider></>;
}
