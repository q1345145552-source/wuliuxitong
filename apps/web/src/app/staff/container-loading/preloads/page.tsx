"use client";

import { useEffect, useState } from "react";
import { getOptionalSession } from "../../../../auth/auth-session";
import ContainerPreloads from "../../../../components/staff/ContainerPreloads";

/** 预装柜清单（2026-12-20）：员工、超管同一个页面（跟装柜管理一样）；超管多看到「谁建的 / 谁确认的」 */
export default function ContainerPreloadsPage() {
  const [isAdmin, setIsAdmin] = useState(false);
  useEffect(() => { setIsAdmin(getOptionalSession()?.role === "admin"); }, []);
  return <ContainerPreloads isAdmin={isAdmin} />;
}
