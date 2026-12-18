"use client";

import CustomerBills from "../../../modules/customer-bills/CustomerBills";
import { BILLS_PATH } from "../../../modules/customer-bills/model";
import { MOBILE_CUSTOMER_CHANGED } from "../customer-session";
import { useLanguage } from "../language-provider";
import { requestMobileApi } from "../mobile-api";
import type { CustomerBillsResponse } from "../../../../../../packages/shared-types/customer-bills";

function loadStatement(signal: AbortSignal) {
  return requestMobileApi<CustomerBillsResponse>(BILLS_PATH, { signal });
}

export default function Page() {
  const { language } = useLanguage();
  return <CustomerBills load={loadStatement} mobileLanguage={language} sessionEvent={MOBILE_CUSTOMER_CHANGED} />;
}
