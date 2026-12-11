// All warehouse details and formatting rules live here. No server data is needed.
export type WarehouseTransport = "sea" | "land";
const transportChinese = { sea: "海运", land: "陆运" } as const;

export const chinaWarehouses = [
  {
    id: "yiwu", warehouseId: "wh_yiwu_01", label: { th: "โกดังอี้อู", en: "Yiwu warehouse" },
    phone: "15727911179",
    address: "浙江省东阳市白云街道甘井西一路1栋2号6-8门",
    amap: "全球邮政特快专递甘井路1幢",
    recipientFormat: "{code} {transport}",
    addressFormat: "{address}（{code} {transport}）",
  },
  {
    id: "guangzhou", warehouseId: "wh_guangzhou_01", label: { th: "โกดังกว่างโจว", en: "Guangzhou warehouse" },
    phone: "13430227587",
    address: "广州市白云区江高镇长岗村长兴南路9号",
    amap: null,
    recipientFormat: "{code}（{transport}）",
    addressFormat: "{address} {code}",
  },
] as const;

export function warehouseAddress(warehouse: typeof chinaWarehouses[number], code: string, transport: WarehouseTransport) {
  const values = { code, transport: transportChinese[transport], address: warehouse.address };
  // Replace once over the template: special characters and template-like customer codes stay literal.
  const format = (template: string) => template.replace(/\{(code|transport|address)\}/g, (_, key: keyof typeof values) => values[key]);
  const recipient = format(warehouse.recipientFormat);
  const address = format(warehouse.addressFormat);
  return { recipient, phone: warehouse.phone, address, amap: warehouse.amap, all: [recipient, warehouse.phone, address].join(" ") };
}
