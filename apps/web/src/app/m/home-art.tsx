// Original inline vector drawings; no remote assets or icon library.
export function ServiceIcon({ name }: { name: string }) {
  const paths: Record<string, React.ReactNode> = {
    tracking: <><path d="m4 8 8-4 8 4v11l-8 4-8-4Z M4 8l8 4 8-4 M12 12v11 M8 6l8 4" /></>,
    warehouse: <path d="M3 22V9l9-6 9 6v13H3Z M8 22V12h8v10 M8 16h8 M8 19h8" />,
    // A box with a price tag hanging off its corner.
    clearance: <><path d="M2 13.5 8.5 10l6.5 3.5v7L8.5 24 2 20.5Z M2 13.5 8.5 17l6.5-3.5 M8.5 17v7" /><path d="M13 2h5l4.5 4.5-5 5L13 7Z" /><circle cx="15.5" cy="4.5" r=".9" /></>,
    factory: <path d="M2 22V11l6-4v5l6-4v5l3-2 .5-8h3L22 22H2Z M6 16h2 M12 16h2 M18 16h.5 M9 22v-3h5v3" />,
    bills: <><path d="M6 3h9l4 4v15H6Z M14 3v6h5 M9 13h7 M9 17h5" /></>,
    addresses: <><path d="M19 10c0 5-7 12-7 12S5 15 5 10a7 7 0 0 1 14 0Z" /><circle cx="12" cy="10" r="2.5" /></>,
    prealert: <path d="M12 4v17 M4 12h16" />,
    recharge: <><path d="M4 7V5l13-2v4 M4 7h16v14H4Z M16 12h4v5h-4Z" /><path d="M18 14.5h.1" /></>,
    consolidation: <><rect x="3" y="3" width="7" height="7" rx="1" /><rect x="14" y="3" width="7" height="7" rx="1" /><rect x="3" y="14" width="7" height="7" rx="1" /><rect x="14" y="14" width="7" height="7" rx="1" /></>,
    road: <><path d="M2 5h12v13H2Z M14 10h5l3 5v3h-8" /><circle cx="6" cy="19" r="2" /><circle cx="18" cy="19" r="2" /></>,
    sea: <><path d="M4 14h16l-3 6H8Z M6 14V7h12v7 M10 7V3h4v4 M2 22q3-3 6 0 3-3 6 0 3-3 8 0" /></>,
  };
  return <svg viewBox="0 0 24 26" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name]}</svg>;
}

export function FreightArt() {
  return <svg viewBox="0 0 160 125" aria-hidden="true">
    <circle cx="111" cy="42" r="35" fill="#e2c79e" />
    <path d="M0 116q43-30 86-11t74-9v29H0Z" fill="#cad9df" />
    <path d="M45 48 63 36h76l-18 12Z" fill="#7896a6" />
    <path d="M45 48h76v49H45Z" fill="#45657b" /><path d="m121 48 18-12v48l-18 13Z" fill="#2d4b60" />
    <path d="M55 57v31m11-31v31m11-31v31m11-31v31m11-31v31m11-31v31" stroke="#d3e2e7" strokeWidth="2" />
    <rect x="15" y="79" width="68" height="27" rx="3" fill="#bf874b" />
    <path d="M83 85h17l12 14v7H83Z" fill="#f4e6cd" /><path d="M89 88h9l7 9H89Z" fill="#45657b" />
    <path d="M25 85v14m10-14v14m10-14v14m10-14v14m10-14v14" stroke="#f4e6cd" strokeWidth="2" />
    <circle cx="31" cy="108" r="7" fill="#24394e" /><circle cx="96" cy="108" r="7" fill="#24394e" />
    <circle cx="31" cy="108" r="3" fill="#cbd8e4" /><circle cx="96" cy="108" r="3" fill="#cbd8e4" />
  </svg>;
}
