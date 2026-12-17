"use client";

import CustomerBills from "../../../modules/customer-bills/CustomerBills";
import { BILLS_PATH } from "../../../modules/customer-bills/model";
import { authHeaders, fetchWithSession as fetch, parseApiResponse } from "../../../services/core-api";
import type { CustomerBillsResponse } from "../../../../../../packages/shared-types/customer-bills";

async function loadStatement(signal: AbortSignal) {
  const response = await fetch(BILLS_PATH, { signal, headers: authHeaders(), cache: "no-store", redirect: "error" });
  return parseApiResponse<CustomerBillsResponse>(response);
}

export default function Page() {
  return <CustomerBills load={loadStatement} />;
}
