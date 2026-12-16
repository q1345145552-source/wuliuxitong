// open: false = not available yet. The home grid shows it grey with "Coming soon" and it cannot be tapped.
// To open a service later, only flip its flag to true here.
export const mobileServices = [
  { path: "orders", key: "tracking", icon: "tracking", tone: "gold", open: true },
  { path: "china-warehouse", key: "chinaWarehouseEntry", icon: "warehouse", tone: "blue", open: true },
  // Round 75: clearance section (its own pages under /m/clearance; the product list is open to signed-out visitors too).
  { path: "clearance", key: "clearance", icon: "clearance", tone: "green", open: true },
  { path: "sourcing", key: "sourcing", icon: "factory", tone: "gold", open: true },
  { path: "bills", key: "bills", icon: "bills", tone: "blue", open: false },
  { path: "addresses", key: "addresses", icon: "addresses", tone: "green", open: true },
  { path: "prealert", key: "prealert", icon: "prealert", tone: "gold", open: true },
  { path: "recharge", key: "recharge", icon: "recharge", tone: "blue", open: false },
  { path: "consolidation", key: "consolidation", icon: "consolidation", tone: "gold", open: false },
  { path: "containers", key: "containers", icon: "road", tone: "blue", open: false },
] as const;
