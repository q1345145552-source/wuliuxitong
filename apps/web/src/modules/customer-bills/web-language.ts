import { createContext } from "react";
import type { BillLanguage } from "./navigation";

// 只在当前湘泰工作台共享语言。没有客户信息，不写浏览器存储；Double H 仍使用自己的语言。
export const WebBillLanguage = createContext<{
  language: BillLanguage;
  setLanguage: (next: BillLanguage) => void;
} | null>(null);
