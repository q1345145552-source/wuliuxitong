"use client";

import { useEffect, useState, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { MOBILE_CUSTOMER_CHANGED, readCustomerSession } from "./customer-session";
import { HomeQueryProvider } from "./home-query-provider";
import { OrdersStateProvider } from "./orders-state";
import { RecentOrdersProvider } from "./recent-orders-state";
import { SourcingProvider } from "./sourcing/state";
import { DemoStateProvider } from "./demo-state";

// Reset the entire customer subtree, including page-local state and preserved routes.
// Language lives above this boundary. Login is outside the keyed subtree so clearing
// an old identity during submit cannot discard the form or its pending response.
export function CustomerMemoryBoundary({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const [generation, setGeneration] = useState(0);
  useEffect(() => {
    let token = readCustomerSession()?.token;
    const changed = () => {
      const next = readCustomerSession()?.token;
      if (next === token) return;
      token = next;
      setGeneration(value => value + 1);
    };
    window.addEventListener(MOBILE_CUSTOMER_CHANGED, changed);
    window.addEventListener("storage", changed);
    window.addEventListener("pageshow", changed);
    return () => {
      window.removeEventListener(MOBILE_CUSTOMER_CHANGED, changed);
      window.removeEventListener("storage", changed);
      window.removeEventListener("pageshow", changed);
    };
  }, []);
  if (pathname === "/m/login") return children;
  // Retain the product list only while browsing this section, inside the account reset boundary.
  const sourcing = pathname === "/m/sourcing" || pathname.startsWith("/m/sourcing/");
  return <HomeQueryProvider key={generation}><DemoStateProvider><OrdersStateProvider><RecentOrdersProvider>
    {sourcing ? <SourcingProvider>{children}</SourcingProvider> : children}
  </RecentOrdersProvider></OrdersStateProvider></DemoStateProvider></HomeQueryProvider>;
}
