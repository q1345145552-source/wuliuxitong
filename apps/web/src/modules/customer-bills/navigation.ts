// 外壳只需要入口名，不把账单明细的整套文案引入所有页面。
export const billTitles = { zh: "我的账单", th: "บิลค่าขนส่งของฉัน", en: "My freight bills" };
export type BillLanguage = keyof typeof billTitles;
export const billMenu = { id: "client-func-bills", label: billTitles.zh, href: "/client/bills" };
