export type LastmileShipmentOption = {
  id: string;
  trackingNo: string;
  /** 给人看的号（2026-12-30 没分柜不显示 -1 第二批，后台 /staff/shipments?all=1 下发）：没分柜的子单是原单号。
   *  只给人看、粘贴时也认；勾选、建派送单照旧认 id。老后端不下发就照旧写 trackingNo（见 display-no.ts） */
  displayTrackingNo?: string;
  /** 后台核过的原单号（同上第二批，Codex 审查第 1 轮）：跟原单同一张订单的子单才有；粘原单号时认它分成了哪几张。
   *  认父子只看这个字段，不按「-数字」猜；挂错订单的脏子单没有（不让它冒充别人原单的子单）。老后端不下发 */
  familyParentTrackingNo?: string | null;
  /** 原单名下有子单（后台一直给）：子单还没到泰国仓、不在列表里，粘原单号也知道它分过（2026-12-30 第二批，Codex 第 2 轮） */
  hasChildren?: boolean;
  clientId: string;
  itemName: string;
  packageCount: number;
  containerNo?: string;
  receiverName?: string;
  receiverPhone?: string;
  receiverAddress?: string;
};

export type LastmileOrderItem = {
  id: string;
  deliveryNo: string;
  shipmentId: string;
  trackingNo?: string;
  /** 给人看的号（2026-12-30 第二批，后台 /admin/lastmile/orders 下发）：没分柜的子单是原单号。
   *  只给人看、搜索也认；签收、撤销、删除、看凭证照旧认派送单 id。老后端不下发就照旧写 trackingNo */
  displayTrackingNo?: string;
  clientId?: string | null;
  clientName?: string | null;
  receiverName?: string | null;
  receiverPhone?: string | null;
  receiverAddress?: string | null;
  itemName?: string | null;
  packageCount?: number | null;
  packageUnit?: string | null;
  driverName?: string | null;
  licensePlate?: string | null;
  phoneNumber?: string | null;
  deliveryDate?: string | null;
  hasSignImage?: boolean;
  /** 现在有效的签收图张数（2026-12-24 签收图多张；第一张 + 补传没作废的） */
  signPhotoCount?: number;
  status: string;
  updatedAt?: string;
};

export type LastmileCustomerGroup = {
  key: string;
  /** 唛头。卡片标题只显示唛头，不带客户名字（2026-09-19） */
  clientId: string;
  addressCount: number;
  orders: LastmileOrderItem[];
};

export type LastmileWdGroup = {
  deliveryNo: string;
  orders: LastmileOrderItem[];
  customers: LastmileCustomerGroup[];
  signed: number;
  total: number;
  done: boolean;
  addressCount: number;
};
