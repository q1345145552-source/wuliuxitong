/** 尾端候选/改派：真路由与真前端服务，内存事务和锁轨迹；不连接数据库。 */
process.env.NODE_ENV = "test";
process.env.DATABASE_URL = "postgresql://blocked:blocked@127.0.0.1:1/never";
// 扣货名单开关明说关着（第 20 轮 Codex 建议 4：别让跑测试那台机器上的配置把它打开，9r 按「关着」核）
process.env.FINANCE2_HOLDS_MODE = "off";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import ts from "typescript";
type Row = Record<string, any>;
let ships: Row[] = [], deliveries: Row[] = [], logs: Row[] = [];
const reads: Array<{ model: string; args: any }> = [];
const locks: string[] = [];
const writes: string[] = [];
/** 想写运单状态、轨迹的每一次（不随事务回滚清掉，回滚以后也看得出「抛错以前先动过」；第 23 轮 Codex 建议 6） */
const attempts: string[] = [];
// number_sequences 表（2026-09-29 单号不回收）：号段 → 已经发到第几号
const numberSeqs = new Map<string, number>();
let afterLock: (key: string) => void = () => {};
/** 查完一次以后（造「两次查询之间别人提交了改动」，第 19 轮 Codex 第 1 条）：model、这次的查询条件 */
let afterRead: (model: string, args: any) => void = () => {};
/** 显示号的家底那一句照现在的运单真算（第 24 轮 Codex 建议 3 / dsh 建议 1：原来一律回空，提示里写的是不是显示号测不出来）。
    默认关着（回空 = 一律写自己的号），只有专门测显示号的用例打开 */
let realFamilies = false;
/** 正在跑事务（第 24 轮 Codex 建议 5：原来事务里给的 tx 就是全局这个对象，事务里误用全局 prisma 写也会被一起「撤回」，测不出来）；
    viaTx：这一次调用是从事务给的客户端进来的 */
let inTx = false, viaTx = false;
/** 事务期间从全局 prisma 写派送单、运单、轨迹、发号、加锁：记下来、当场报错（真库里那是另一个连接，不跟着事务撤回，锁也不是这个事务的）。
    路由会把这一下的报错吞成 500 / 409，所以每次调完接口还要再核一遍 outsideUse 是空的（见 main 里的 call），不靠用例碰巧期望 200 */
const outsideUse: string[] = [];
const notOutside = (what: string) => { if (inTx && !viaTx) { outsideUse.push(what); assert.fail(`事务里用了事务外的 prisma：${what}`); } };
const copy = <T>(v: T): T => structuredClone(v);
// 签收要带一张真图（2026-10-23 安全审查 S3 起后端认文件头），1×1 的 PNG
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const relations = new Set(["order", "client", "products", "shipments", "containerItems", "container", "statusLogs", "addresses"]);
function match(row: Row, where: any = {}): boolean {
  return Object.entries(where).every(([k, v]: [string, any]) => {
    if (k === "OR") return v.some((w: any) => match(row, w));
    if (k === "AND") return (Array.isArray(v) ? v : [v]).every((w: any) => match(row, w));
    if (k === "NOT") return !match(row, v);
    if (v === undefined) return true;
    if (v === null) return row[k] == null;
    if (typeof v !== "object" || v instanceof Date) return row[k] === v;
    if ("in" in v) return v.in.includes(row[k]);
    if ("notIn" in v) return !v.notIn.includes(row[k]);
    if ("not" in v) return row[k] !== v.not;
    if ("startsWith" in v) return String(row[k]).startsWith(v.startsWith);
    if ("equals" in v) return v.mode === "insensitive" ? String(row[k]).toLowerCase() === String(v.equals).toLowerCase() : row[k] === v.equals;
    /* 关系上的 some / none / every（2026-09-23 加）。
       起因：整柜的单不进普通运单列表，/staff/shipments 的 where 里多了
       `containerItems: { none: { container: { isFcl: true } } }`，
       这个假 Prisma 原来不认识关系条件，直接抛 Unimplemented。
       这里按「这一行上挂着的那个数组」来判，数组不存在就当空。 */
    /* ⚠️ 只对**认识的关系键**生效（2026-09-23 第 2 轮复核提的）：
       不加这道的话，where 里把 `containerItems` 写错一个字母，
       旧代码会抛 Unimplemented（吵，但会红），这里却会静默当成空数组返回 true。 */
    if (("some" in v || "none" in v || "every" in v) && relations.has(k)) {
      const list: Row[] = Array.isArray(row[k]) ? row[k] : [];
      if ("some" in v) return list.some((child) => match(child, v.some));
      if ("none" in v) return !list.some((child) => match(child, v.none));
      return list.every((child) => match(child, v.every));
    }
    // 关系上直接写条件（`container: { isFcl: true }`）：往下钻一层
    if (relations.has(k)) return row[k] == null ? false : match(row[k], v);
    throw new Error(`Unimplemented where ${k}: ${JSON.stringify(v)}`);
  });
}
function shape(row: any, args: any = {}): any {
  if (row == null) return row;
  if (Array.isArray(row)) {
    let arr = row.filter(r => match(r, args.where));
    const orders = Array.isArray(args.orderBy) ? args.orderBy : args.orderBy ? [args.orderBy] : [];
    arr = [...arr].sort((a,b) => {
      for (const ord of orders) for (const [key, dir] of Object.entries(ord)) {
        // 时间按毫秒比（第 22 轮 Codex 建议 5：两个时间一样、对象不同的 Date 原来既不相等也不大于，次排序进不去）
        const av = a[key] instanceof Date ? a[key].getTime() : a[key], bv = b[key] instanceof Date ? b[key].getTime() : b[key];
        const d = av === bv ? 0 : av > bv ? 1 : -1;
        if (d) return dir === "desc" ? -d : d;
      }
      return 0;
    });
    return arr.slice(args.skip ?? 0, args.take == null ? undefined : (args.skip ?? 0) + args.take).map(r => shape(r, args));
  }
  const out: Row = {};
  if (!args.select) for (const [key, value] of Object.entries(row)) if (value == null || typeof value !== "object" || value instanceof Date) out[key] = copy(value);
  for (const [key, spec] of Object.entries(args.select ?? args.include ?? {}) as [string, any][]) {
    if (!spec) continue;
    assert.ok(Object.hasOwn(row, key), `Missing fixture field ${key}`);
    out[key] = relations.has(key) ? shape(row[key], spec === true ? {} : spec) : copy(row[key]);
  }
  return out;
}
function strict(name: string, methods: Row): any {
  return new Proxy(methods, { get(t,k) { if (typeof k === "symbol" || k === "then") return undefined; if (!Object.hasOwn(t,k)) throw Error(`UNSTUBBED ${name}.${String(k)}`); return t[k]; } });
}
function ship(id: string, count = 2, parent: string | null = null): Row {
  return { id, companyId:"c", orderId:`o${parent ?? id}`, trackingNo:id, parentTrackingNo:parent, packageCount:count,
    currentStatus:"inWarehouseTH", transportMode:"sea", weightKg:8, volumeM3:0.2, updatedAt:new Date(0), createdAt:new Date(0),
    batchNo:null,containerNo:null,domesticTrackingNo:null,currentLocation:null,warehouseId:"wh",remark:null,
    /* 柜内记录：这些假运单都是没装过柜的普通单（2026-09-23 加）。
       整柜那条路会给这里塞 [{container:{isFcl:true}}]，建派送单那边据此拦下来。 */
    containerItems: [] as Row[],
    order:{id:`o${parent ?? id}`,orderNo:null,itemName:"鞋",clientId:"mark",client:{name:"客户"},packageCount:9,
      productQuantity:null,weightKg:36,volumeM3:0.9,transportMode:"sea",shipDate:"2026-09-01",receiverNameTh:"收货人",receiverPhoneTh:"123",receiverAddressTh:"地址",receivableAmountCny:null,receivableCurrency:"CNY",paymentStatus:"unpaid",packageUnit:"box",cargoType:"normal"},
  };
}
function delivery(id:string,sid:string,wd:string,status="DELIVERING"): Row {
 return {id,companyId:"c",shipmentId:sid,deliveryNo:wd,status,driverName:"司机",phoneNumber:"123",licensePlate:"车",deliveryDate:"2026-09-10",signImageBase64:null,updatedAt:new Date(0)};
}
function reset(list: Row[]) { ships=copy(list);deliveries=[];logs=[];reads.length=0;locks.length=0;writes.length=0;attempts.length=0;numberSeqs.clear();afterLock=()=>{};afterRead=()=>{};realFamilies=false;outsideUse.length=0; }
/** 照 loadDisplayFamilies 那一句 SQL 在内存里算：这批号里的原单（自己不是子单、同一公司）LEFT JOIN 同一公司的子单；
    原单在柜里 = 柜号那一格填了或者有装柜记录；子单下面还有没有子单 */
function familyRows(company: string, parents: string[]): Row[] {
  return ships.filter((p)=>p.companyId===company&&p.parentTrackingNo==null&&parents.includes(p.trackingNo)).flatMap((p):Row[]=>{
    const base={parent_tracking_no:p.trackingNo,parent_package_count:p.packageCount,parent_order_id:p.orderId,parent_in_container:!!String(p.containerNo??"").trim()||p.containerItems.length>0};
    const kids=ships.filter((c)=>c.parentTrackingNo===p.trackingNo&&c.companyId===p.companyId);
    return kids.length===0?[{...base,child_tracking_no:null,child_order_id:null,child_has_children:null}]
      :kids.map((c)=>({...base,child_tracking_no:c.trackingNo,child_order_id:c.orderId,child_has_children:ships.some((g)=>g.parentTrackingNo===c.trackingNo&&g.companyId===c.companyId)}));
  });
}
function list(model: string, rows: Row[], args: any): any[] { reads.push({model,args:copy(args)}); const out=shape(rows,args); afterRead(model,args); return out; }
const db: any = strict("prisma", {
  shipment: strict("shipment", {
    async count(args: any) { reads.push({model:"shipment.count",args:copy(args)});return ships.filter(r=>match(r,args.where)).length; },
    async findMany(args: any) { return list("shipment",ships,args); },
    async findFirst(args: any) { return list("shipment",ships,{...args,take:1})[0] ?? null; },
    async findUnique(args: any) { return list("shipment",ships,{...args,take:1})[0] ?? null; },
    async update(args: any) { notOutside("shipment.update");const r=ships.find(r=>match(r,args.where));assert.ok(r);attempts.push(`shipment.update:${r.id}`);Object.assign(r,args.data);return shape(r,args); },
  }),
  orderProduct: strict("orderProduct", { async findMany(args: any) { return list("orderProduct",[],args); } }),
  orderProductImage: strict("orderProductImage", { async findMany(args: any) { return list("orderProductImage",[],args); } }),
  adminLastmileOrder: strict("adminLastmileOrder", {
    async count(args: any) { reads.push({model:"adminLastmileOrder.count",args:copy(args)});return deliveries.filter(r=>match(r,args.where)).length; },
    async findMany(args: any) { return list("adminLastmileOrder",deliveries,args); },
    async findFirst(args: any) { return list("adminLastmileOrder",deliveries,{...args,take:1})[0] ?? null; },
    async findUnique(args: any) { return list("adminLastmileOrder",deliveries,{...args,take:1})[0] ?? null; },
    async create(args: any) { notOutside("adminLastmileOrder.create");if(deliveries.some(r=>r.deliveryNo===args.data.deliveryNo&&r.shipmentId===args.data.shipmentId)) throw Object.assign(Error("duplicate"),{code:"P2002"});writes.push(`create:${args.data.shipmentId}`);deliveries.push(copy(args.data));return shape(args.data,args); },
    async update(args: any) { notOutside("adminLastmileOrder.update");const r=deliveries.find(x=>match(x,args.where));assert.ok(r,"update 的目标派送单不存在");writes.push(`update:${r.id}`);Object.assign(r,args.data);return shape(r,args); },
    async delete(args: any) { notOutside("adminLastmileOrder.delete");const index=deliveries.findIndex(r=>match(r,args.where));assert.ok(index>=0);writes.push(`delete:${deliveries[index].id}`);return deliveries.splice(index,1)[0]; },
  }),
  statusLog: strict("statusLog", { async create(args: any) { notOutside("statusLog.create");attempts.push(`statusLog:${args.data.shipmentId}`);logs.push(copy(args.data));return args.data; } }),
  async $queryRaw(strings: TemplateStringsArray,...values: any[]) {
    const sql=strings.join("?").replace(/\s+/g," ");
    // 发号（2026-09-29 单号不回收，core/number-sequence.ts）：不是锁，照真库的算法回一个号
    if(/INSERT INTO number_sequences /.test(sql)){notOutside("发号");const name=String(values[0]);const next=Math.max(numberSeqs.get(name)??0,Number(values[1])||0)+1;numberSeqs.set(name,next);return [{last_value:next}];}
    // 显示号的家底那一句（2026-12-30 没分柜不显示 -1 第二批，只读、不是锁）：默认回空 = 一律照旧写自己的号（显示号的规矩见 test-child-no-display-2）；
    // 专门测提示里写显示号的用例打开 realFamilies，照库里现在的运单真算（第 24 轮 Codex 建议 3）
    if(/AS parent_tracking_no/.test(sql)){reads.push({model:"displayFamilies",args:null});return realFamilies?familyRows(String(values[0]),values[1] as string[]):[];}
    assert.match(sql,/SELECT id FROM (admin_lastmile_orders|shipments).*FOR UPDATE/i);notOutside("加锁");
    let id=values[0];if(sql.includes("tracking_no"))id=ships.find(s=>s.trackingNo===id)?.id;
    const key=`${sql.includes("admin_lastmile_orders")?"lastmile":"shipment"}:${id}`;locks.push(key);afterLock(key);
    // 派送单行：等锁那一下被删掉的（或者不是这家公司的）跟真库一样拿不到行（第 22 轮：建单那边记下真锁住了的行，只认这几行）；运单那边照旧
    if(key.startsWith("lastmile:")){const company=sql.includes("company_id")?values[1]:undefined;return deliveries.some((r)=>r.id===id&&(company===undefined||r.companyId===company))?[{id}]:[];}
    return [{id}];
  },
  async $executeRawUnsafe(sql: string) { assert.equal(sql,"SELECT pg_advisory_xact_lock(2901)");notOutside("号码锁");locks.push("2901");return 1; },
  /* 事务（第 24 轮 Codex 建议 5）：给的 tx 是另一个客户端（不是全局 prisma 本身），事务期间全局 prisma 写东西当场报错；
     出错撤回运单、派送单、轨迹，发号也撤回（真库里 number_sequences 那一行跟着事务撤回；原来不撤，重试拿到的号跳一个）。
     writes、attempts 不撤（撤回以后也看得出「抛错以前先动过」） */
  async $transaction(fn: (tx:any)=>Promise<any>) {
    assert.ok(!inTx,"事务里又开了一个事务");
    const before=copy({ships,deliveries,logs,seqs:[...numberSeqs]});inTx=true;
    try{return await fn(txClient());}
    catch(e){({ships,deliveries,logs}=before);numberSeqs.clear();for(const [k,v] of before.seqs)numberSeqs.set(k,v);throw e;}
    finally{inTx=false;}
  },
});
/** 事务里给的客户端：每个方法照旧调上面那一套，调的那一下记成「从事务来的」（假库的方法体里没有 await，同步就查完了） */
function txClient(): any {
  const wrap=(fn:Function)=>(...args:any[])=>{viaTx=true;try{return fn(...args);}finally{viaTx=false;}};
  return new Proxy({},{get(_t,k){
    if(typeof k==="symbol"||k==="then")return undefined;
    if(k==="$transaction")throw Error("事务里又开了一个事务");
    const v=db[k];
    if(typeof v==="function")return wrap(v);
    return new Proxy({},{get(_m,method){if(typeof method==="symbol"||method==="then")return undefined;const f=v[method];return typeof f==="function"?wrap(f):f;}});
  }});
}
(globalThis as any).__prisma=db;
function loadWebModule(relative: string, fetchImpl: (input:any,init?:RequestInit)=>Promise<Response>) {
  const ctx=vm.createContext({console,process:{env:{}},URLSearchParams,Response,Request,Headers,AbortController,atob,setTimeout,clearTimeout,fetch:fetchImpl});
  const cache=new Map<string,any>();
  function load(file: string): any {
    file=path.resolve(file);if(cache.has(file))return cache.get(file);
    const code=ts.transpileModule(fs.readFileSync(file,"utf8"),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
    const mod={exports:{}};cache.set(file,mod.exports);
    vm.runInContext(`(function(require,module,exports){${code}\n})`,ctx,{filename:file})((name:string)=>{assert.ok(name.startsWith("."));return load(path.resolve(path.dirname(file),name+(path.extname(name)?"":".ts")));},mod,mod.exports);return mod.exports;
  }
  return load(relative);
}
// 真工作台 JSX/回调；只替换 hooks 与 I/O，不启动浏览器或 HTTP 服务。
function workspaceFixture(orderRows: Row[], replies: Array<{status:number;data?:Row;message?:string}>, answers: boolean[], canUnsign=false, globals: Row = {}) {
  let cursor=0;const states:any[]=[];const requests:Row[]=[];const confirms:string[]=[];const toasts:string[]=[];let reloads=0;
  const hook=(init:any)=>{const i=cursor++;if(!(i in states))states[i]=typeof init==="function"?init():init;return [states[i],(v:any)=>{states[i]=typeof v==="function"?v(states[i]):v}]};
  const jsx= (type:any,props:any,key?:any)=>({type,props:props??{},key});
  const ctx=vm.createContext({console,Error,Set,Map,Date,JSON,requestAnimationFrame:(fn:Function)=>fn(),confirm:(message:string)=>{confirms.push(message);assert.ok(answers.length>0,"Unexpected confirmation");return answers.shift();},...globals});
  function load(file:string):any {
    const mod={exports:{}};const code=ts.transpileModule(fs.readFileSync(file,"utf8"),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
    vm.runInContext(`(function(require,module,exports){${code}\n})`,ctx,{filename:file})((name:string)=>{
      if(name==="react")return {useState:hook,useMemo:(fn:Function)=>fn(),useEffect:()=>{},useRef:(v:any)=>hook({current:v})[0]};
      if(name==="react/jsx-runtime")return {jsx,jsxs:jsx,Fragment:"fragment"};
      if(name.endsWith("core-api"))return {apiBaseUrl:()=>"http://fixture",authHeaders:()=>({}),fetchWithSession:async(_url:string,init:Row)=>{requests.push(JSON.parse(init.body));const r=replies.shift();assert.ok(r,"Unexpected request");return r;},parseApiResponse:async(r:Row)=>{if(r.status!==200)throw new Error(r.message);return r.data;}};
      if(name==="./viewModel")return load(path.resolve(path.dirname(file),"viewModel.ts"));
      // 给人看的号、粘贴比对（2026-12-30 第二批）：纯函数，用真文件
      if(name==="./display-no")return load(path.resolve(path.dirname(file),"display-no.ts"));
      // 粘贴勾选的整套状态（2026-12-30 没分柜不显示 -1 第二批，Codex 审查第 3 轮）：用真文件
      if(name==="./paste-session")return load(path.resolve(path.dirname(file),"paste-session.ts"));
      if(name.endsWith("request-gate"))return {createRequestGate:()=>({})};
      if(name.endsWith("ShipmentTrackModal"))return {openShipmentTrack:()=>{throw Error("Unexpected track")}};
      if(name.endsWith("exportDispatchWorkbooks"))return {downloadLastmileCustomerWorkbook:()=>{throw Error("Unexpected export")}};
      // 扣货名单那一块自己去取状态（2026-11-19）；这里只测派送工作台，画成空
      if(name.endsWith("Finance2HoldPanel"))return {Finance2HoldPanel:()=>null};
      // 签收图多张（2026-12-24）：压图只在选照片时用（这里不选照片）；张数规则用真文件
      // 压不了的时候真函数退回「原样读出来」（FileReader）—— 这里照那条路走，读图用各用例摆的假 FileReader（第 29～32 项）
      if(name.endsWith("image-compress"))return {compressImageForUpload:(file:Row)=>new Promise((resolve,reject)=>{
        let reader:any;try{reader=new (ctx as any).FileReader();}catch(e){reject(e);return;}
        reader.onload=()=>resolve({fileName:file.name,mime:"image/jpeg",base64:String(reader.result??"").split(",")[1]||""});
        reader.onerror=()=>reject(Error("read error"));reader.onabort=()=>reject(Error("read aborted"));
        try{reader.readAsDataURL(file);}catch(e){reject(e);}
      })};
      if(name.endsWith("shared-types/sign-photos"))return load(path.resolve(path.dirname(file),name+".ts"));
      // 「查询中」（2026-12-25）：用真组件（没有别的依赖）
      if(name.endsWith("layout/SearchingState"))return load(path.resolve(path.dirname(file),name+".tsx"));
      throw Error(`Unstubbed workspace import ${name}`);
    },mod,mod.exports);return mod.exports;
  }
  const Component=load(path.resolve("apps/web/src/modules/lastmile/LastmileDispatchWorkspace.tsx")).default;
  const props={lmOrderList:orderRows,lmShipments:[{id:"S1",trackingNo:"S1",clientId:"客户",itemName:"鞋 / 包",packageCount:2}],onToast:(s:string)=>toasts.push(s),onReloadOrders:()=>{reloads++},onLoadShipments:()=>{},canUnsign};
  const render=()=>{cursor=0;return Component(props);};
  const nodes=(tree:any):any[]=>Array.isArray(tree)?tree.flatMap(nodes):tree&&typeof tree==="object"?(typeof tree.type==="function"?nodes(tree.type(tree.props)):[tree,...nodes(tree.props?.children)]):[];
  const text=(tree:any):string=>Array.isArray(tree)?tree.map(text).join(""):tree&&typeof tree==="object"?text(tree.props?.children):tree==null||typeof tree==="boolean"?"":String(tree);
  const button=(pattern:RegExp)=>{const node=nodes(render()).find(n=>n.type==="button"&&pattern.test(text(n)));assert.ok(node,`Button ${pattern}`);return node;};
  return {requests,confirms,toasts,render,text,get reloads(){return reloads;},
    async choose(append=false){await button(append?/追加运单/:/^创建 WD/).props.onClick();const box=nodes(render()).find(n=>n.type==="input"&&n.props.type==="checkbox");assert.ok(box);box.props.onChange();},
    async submit(){const node=nodes(render()).find(n=>n.type==="button"&&String(n.props.onClick).includes("submitDispatch"));assert.ok(node,"Submit button");await node.props.onClick();await new Promise<void>(resolve=>setImmediate(resolve));},
    /** ⚠️ text(render()) 不会展开函数组件（卡片是子组件），找卡片里的按钮必须走 nodes() */
    findButton(label:string){return nodes(render()).find(n=>n.type==="button"&&text(n).includes(label));},
    async clickUnsign(){const node=nodes(render()).find(n=>n.type==="button"&&text(n).includes("撤销签收"));assert.ok(node,"撤销签收 button");await node.props.onClick();await new Promise<void>(resolve=>setImmediate(resolve));},
    /** 点「上传签收」再在隐藏的选文件框里选一个文件（页面上就是这两步） */
    async pickSignFile(file:Row){this.clickSign(0);await this.chooseFile(file);},
    /** 点第 index 个「上传签收」 */
    clickSign(index:number){const btns=nodes(render()).filter(n=>n.type==="button"&&text(n).includes("上传签收"));assert.ok(btns[index],`上传签收 button #${index}`);btns[index].props.onClick();},
    /** 在隐藏的选文件框里选一个文件（用最新一次渲染的处理函数，跟页面一样） */
    async chooseFile(file:Row){const input=nodes(render()).find(n=>n.type==="input"&&n.props.type==="file");assert.ok(input,"file input");input.props.onChange({target:{files:[file],value:"x"}});
      for(let i=0;i<5;i++)await new Promise<void>(resolve=>setImmediate(resolve));},
    /** 一次选好几张（2026-12-24 签收图多张） */
    async chooseFiles(files:Row[]){const input=nodes(render()).find(n=>n.type==="input"&&n.props.type==="file");assert.ok(input,"file input");input.props.onChange({target:{files,value:"x"}});
      for(let i=0;i<10;i++)await new Promise<void>(resolve=>setImmediate(resolve));},
  };
}

const cases: Array<[string,()=>Promise<void>]> = [];
const check=(name:string,fn:()=>Promise<void>)=>cases.push([name,fn]);
async function main() {
 const routes=new Map<string,Function>();const app:any={};for(const m of ["get","post","put","patch","delete"])app[m]=(p:string,h:Function)=>routes.set(`${m.toUpperCase()} ${p}`,h);
 (await import("../apps/api/src/modules/shipments/routes")).registerShipmentRoutes(app);
 (await import("../apps/api/src/modules/admin-ops/routes")).registerAdminOpsRoutes(app);
 async function call(key:string,body:any={},query:Record<string,string>={},auth:any={userId:"staff",companyId:"c",role:"staff",name:"员工"}) {
  const handler=routes.get(key);assert.ok(handler);let status=200;let raw:any;const res:any={status(s:number){status=s;return res},json(p:any){raw=p}};
  await handler({body,query,headers:{},auth},res);
  assert.deepEqual(outsideUse,[],`事务里用了事务外的 prisma（路由回的是 ${status}）`);
  return {status,raw,data:raw?.data};
 }
 const ADMIN={userId:"boss",companyId:"c",role:"admin",name:"管理员"};
 /** 确认改派的那几行（2026-12-31 两家审查第 15 轮 Codex 第 2 条；第 16 轮第 2 条加了派送单行 id）：确认框里列的「哪一行、哪票货、在哪张派送单上」，确认了一起交给后台 */
 const mv=(...pairs:string[][])=>pairs.map(([id,shipmentId,deliveryNo])=>({id,shipmentId,deliveryNo}));
 /** 追加时车上司机资料对不上的三句话（第 23～25 轮）：OWN_MSG = 锁住的这几行自己对不上；
     HERE_MSG = 同时勾的票里有已经在这张单上的 —— 先说没加、这几张别再勾，再说为什么（第 24 轮 Codex 可不改 8：这句走 2.2 秒的提示，放在最后看不全）；
     CHANGED_MSG = 没锁住的行带来的 */
 const OWN_MSG=(what:string)=>`派送单 WD000001 里几票的${what}不一样，不知道新加的这票该跟哪一个，这一车都没有加。请新建一个派送单，把司机资料填上`;
 const HERE_MSG=(nos:string,what:string)=>`派送单 WD000001 这一车都没有加。勾的运单里 ${nos} 已经在这张派送单上了，另建派送单时别把它们再勾上。这张派送单里几票的${what}不一样，不知道新加的这票该跟哪一个，请新建一个派送单，把司机资料填上`;
 const CHANGED_MSG="派送单 WD000001 刚刚有变化（有人同时在往里加运单或签收），这一车都没有加。请刷新页面看一下再追加";
 const setCrew=(row:Row,name:string|null,plate:string|null,phone:string|null,date:string|null,at=0)=>Object.assign(row,{driverName:name,licensePlate:plate,phoneNumber:phone,deliveryDate:date,updatedAt:new Date(at)});
 check("1) all=1提供hasChildren，普通列表原字段/查询次数不变",async()=>{
  reset([ship("P0",0),ship("C1",2,"P0"),ship("P1",3),ship("C2",1,"P1"),ship("L",0)]);
  const all=await call("GET /staff/shipments",{}, {all:"1"});assert.equal(all.status,200);
  const map=new Map<string,any>(all.data.items.map((r:any)=>[r.id,r]));
  assert.equal(map.get("P0").hasChildren,true);assert.equal(map.get("P1").hasChildren,true);assert.equal(map.get("L").hasChildren,false);assert.equal(map.get("C1").hasChildren,false);
  const allCount=reads.filter(r=>r.model==="shipment").length;
  // 显示号的家底（2026-12-30 没分柜不显示 -1 第二批）：尾端候选一页只查一句，不许每张子单各查一次（Codex 审查第 1 轮：原来这里不数它，N+1 测不出来）
  assert.equal(reads.filter(r=>r.model==="displayFamilies").length,1);
  reads.length=0;
  const ordinary=await call("GET /staff/shipments");assert.equal(ordinary.status,200);assert.equal(ordinary.data.items.length,3);
  assert.ok(ordinary.data.items.every((r:any)=>!Object.hasOwn(r,"hasChildren")));
  // hasChildren 复用「补父单总件数」那次子单查询，all=1 不该比普通列表多查一次；搜 -1 用的子单号也复用那一句，普通列表不多查
  assert.equal(reads.filter(r=>r.model==="shipment").length,allCount);
  assert.equal(reads.filter(r=>r.model==="displayFamilies").length,0,"普通列表不查显示号的家底");
 });
 check("3a) 件数为空(null)的分柜父单同样拒绝——跟前端 (packageCount ?? 0) 一个口径",async()=>{
  const parent=ship("PN",0);parent.packageCount=null;reset([parent,ship("CN",2,"PN")]);
  const r=await call("POST /admin/lastmile/orders",{shipmentIds:["PN"]});
  assert.equal(r.status,409);assert.match(r.raw.message,/已分柜/);assert.equal(deliveries.length,0);
 });
 check("2) 真候选服务只过滤零件分柜父单，保留留货父单/子单/老单",async()=>{
  reset([ship("P0",0),ship("C1",0,"P0"),ship("P1",3),ship("C2",1,"P1"),ship("L",0)]);
  const api=loadWebModule("apps/web/src/services/business-api.ts",async(input:any)=>{
    const url=new URL(String(input));assert.equal(url.pathname,"/staff/shipments");assert.equal(url.searchParams.get("all"),"1");
    const r=await call("GET /staff/shipments",{},Object.fromEntries(url.searchParams));return new Response(JSON.stringify(r.raw),{status:r.status});
  });
  const result=await api.fetchLastmileShipments();
  // 2026-12-01 起按 id 翻页拿、拿回来在前端排回线上原来的顺序（修改时间倒序、一样再按 id 倒序）；假数据修改时间都一样，所以按 id 倒序
  assert.deepEqual(Array.from(result,(r:any)=>r.id),["P1","L","C2","C1"]);
  assert.deepEqual(Array.from(result,(r:any)=>r.packageCount),[3,0,1,0]);
 });
 check("3) 建单拒绝零件分柜父单，整车回滚且不写轨迹",async()=>{
  reset([ship("P0",0),ship("C1",2,"P0")]);
  const r=await call("POST /admin/lastmile/orders",{shipmentIds:["P0"]});
  assert.equal(r.status,409);assert.match(r.raw.message,/已分柜/);assert.equal(deliveries.length,0);assert.equal(logs.length,0);assert.equal(ships[0].currentStatus,"inWarehouseTH");
 });
 check("4) 未确认改派的409列全冲突单号与WD，整车不写",async()=>{
  reset([ship("S1"),ship("S2"),ship("S3")]);deliveries=[delivery("lm1","S1","WD000001"),delivery("lm2","S2","WD000002")];
  const r=await call("POST /admin/lastmile/orders",{shipmentIds:["S1","S2","S3"]});
  assert.equal(r.status,409);for(const text of ["S1","S2","WD000001","WD000002","派送中"])assert.ok(r.raw.message.includes(text),r.raw.message);
  assert.equal(deliveries.length,2);assert.equal(logs.length,0);
 });
 check("5) 改派删除旧行、新建新WD、一次状态轨迹与moved",async()=>{
  reset([ship("S1")]);deliveries=[delivery("lm1","S1","WD000001")];
  const r=await call("POST /admin/lastmile/orders",{shipmentIds:["S1"],moveFromDelivering:true,confirmedMoves:mv(["lm1","S1","WD000001"])});
  assert.equal(r.status,200);assert.equal(r.data.deliveryNo,"WD000002");assert.equal(r.data.count,1);assert.equal(r.data.moved,1);assert.deepEqual(r.data.skipped,[]);
  assert.equal(deliveries.length,1);assert.equal(deliveries[0].deliveryNo,"WD000002");assert.equal(ships[0].currentStatus,"outForDelivery");
  assert.equal(logs.length,1);assert.match(logs[0].remark,/改派：从 WD000001 转到 WD000002，/);
 });
 check("6) 同WD追加跳过且保留原状态/轨迹，重复ids不重复创建",async()=>{
  reset([ship("S1")]);deliveries=[delivery("lm1","S1","WD000001")];
  for(const flag of [true,false]) {
   const r=await call("POST /admin/lastmile/orders",{shipmentIds:["S1","S1"],deliveryNo:"WD000001",moveFromDelivering:flag});
   assert.equal(r.status,200);assert.equal(r.data.count,0);assert.equal(r.data.moved,0);assert.deepEqual(r.data.skipped,["S1"]);
  }
  assert.equal(deliveries.length,1);assert.equal(logs.length,0);assert.equal(ships[0].currentStatus,"inWarehouseTH");
 });
 check("6b) 追加只许加到还在派送的车上：已全部签收的 409 不写；锁住那一刻刚签收完的也 409（2026-10-18 全系统审查 B-P2-1）",async()=>{
  reset([ship("S1"),ship("S2")]);deliveries=[delivery("lm1","S1","WD000001","SIGNED")];
  let r=await call("POST /admin/lastmile/orders",{shipmentIds:["S2"],deliveryNo:"WD000001"});
  assert.equal(r.status,409);assert.match(r.raw.message,/WD000001 已经全部签收/);
  assert.equal(deliveries.length,1);assert.equal(logs.length,0);assert.equal(ships[1].currentStatus,"inWarehouseTH");
  reset([ship("S1"),ship("S2")]);deliveries=[delivery("lm1","S1","WD000001")];
  afterLock=(key)=>{if(key==="lastmile:lm1")deliveries[0].status="SIGNED";};
  r=await call("POST /admin/lastmile/orders",{shipmentIds:["S2"],deliveryNo:"WD000001"});
  assert.equal(r.status,409);assert.match(r.raw.message,/已经全部签收/);assert.equal(deliveries.length,1);assert.equal(logs.length,0);
  assert.ok(locks.includes("lastmile:lm1"),"要先锁住目标车次的行再数");
  // 还有一票在派送：照常追加
  reset([ship("S1"),ship("S2")]);deliveries=[delivery("lm1","S1","WD000001")];
  r=await call("POST /admin/lastmile/orders",{shipmentIds:["S2"],deliveryNo:"WD000001"});
  assert.equal(r.status,200);assert.equal(r.data.count,1);assert.equal(deliveries.length,2);
 });
 check("7) 旧行锁后已SIGNED：保留历史和凭证，正常再派且moved=0",async()=>{
  reset([ship("S1")]);deliveries=[delivery("lm1","S1","WD000001")];
  afterLock=(key)=>{if(key==="lastmile:lm1"){deliveries[0].status="SIGNED";deliveries[0].signImageBase64="proof";ships[0].currentStatus="delivered";}};
  const r=await call("POST /admin/lastmile/orders",{shipmentIds:["S1"],moveFromDelivering:true,confirmedMoves:mv(["lm1","S1","WD000001"])});
  assert.equal(r.status,200);assert.equal(r.data.moved,0);assert.equal(deliveries.length,2);assert.equal(deliveries[0].status,"SIGNED");assert.equal(deliveries[0].signImageBase64,"proof");
  assert.equal(logs.length,1);assert.doesNotMatch(logs[0].remark,/改派/);assert.equal(logs[0].fromStatus,"delivered");
 });
 check("8) 新建/追加锁序：2901(仅新建) → 有序旧行 → 子单 → 父单",async()=>{
  for(const append of [false,true]) {
   reset([ship("P",0),ship("C2",2,"P"),ship("C1",2,"P"),ship("T")]);
   deliveries=[delivery("b","C1","WD000001"),delivery("a","C2","WD000001"),delivery("t","T","WD000002")];
   const r=await call("POST /admin/lastmile/orders",{shipmentIds:["C2","C1"],moveFromDelivering:true,confirmedMoves:mv(["a","C2","WD000001"],["b","C1","WD000001"]),deliveryNo:append?"WD000002":undefined});
   assert.equal(r.status,200);assert.equal(r.data.moved,2);
   // 追加时目标车次（WD000002 的 t）的行跟要改派的旧行放在一起按 id 排序锁（2026-10-18 全系统审查 B-P2-1）
   assert.deepEqual(locks,[...(append?[]:["2901"]),"lastmile:a","lastmile:b",...(append?["lastmile:t"]:[]),"shipment:C1","shipment:C2","shipment:P","shipment:P","shipment:P"]);
   console.log(`LOCK ${append?"append":"new"}: ${locks.join(" -> ")}`);
  }
 });
 check("9) 锁运单期间新出现冲突：409整车回滚，不倒拿派送锁",async()=>{
  reset([ship("S1"),ship("S2")]);deliveries=[delivery("lm1","S1","WD000001")];writes.length=0;
  afterLock=(key)=>{if(key==="shipment:S2")deliveries.push(delivery("race","S2","WD000099"));};
  const r=await call("POST /admin/lastmile/orders",{shipmentIds:["S1","S2"],moveFromDelivering:true,confirmedMoves:mv(["lm1","S1","WD000001"])});
  assert.deepEqual(writes,[],"一行没删、一行没建（不是先删了再回滚：夹具回滚会把数据复原，只看最后的数据照不出来，第 17 轮 Codex 建议 7）");
  assert.equal(r.status,409);assert.match(r.raw.message,/派送中/);assert.equal(logs.length,0);assert.deepEqual(deliveries.map(r=>r.id),["lm1"]);
  // 锁完运单以后再看一遍（两家审查第 16 轮）：回话带现在的全部（确认过的 + 新冒出来的），页面拿它整份换掉再确认
  assert.equal(r.data.reason,"DELIVERING");assert.deepEqual(r.data.delivering,mv(["lm1","S1","WD000001"],["race","S2","WD000099"]));
  assert.match(r.raw.message,/^确认改派以后，派送信息又变了（可能有人同时在派这几票），请重新确认。\n下面运单还在别的派送单里派送中：\nS1（WD000001）\nS2（WD000099）\n/);
  assert.ok(!locks.includes("lastmile:race"));assert.ok(ships.every(r=>r.currentStatus==="inWarehouseTH"));
 });
 check("9b) 确认改派只挪确认过的（两家审查第 15 轮 Codex 第 2 条）：确认框只列了 S1，等的时候 S2 被别人派上了别的车 → 409 重新确认、列全部、一行不写（原来两张一起挪）；同一票换了车也不算；带全部照常挪；老页面只交「挪」→ 409 叫刷新、话里没有「派送中」；没碰上要改派的照常；格式不对 400",async()=>{
  reset([ship("S1"),ship("S2")]);deliveries=[delivery("lm1","S1","WD000001")];
  const ask=await call("POST /admin/lastmile/orders",{shipmentIds:["S1","S2"]});
  assert.equal(ask.status,409);assert.equal(ask.data.reason,"DELIVERING");assert.deepEqual(ask.data.delivering,mv(["lm1","S1","WD000001"]));
  deliveries.push(delivery("lm2","S2","WD000009"));
  const snapshot=copy({ships,deliveries,logs});
  let r=await call("POST /admin/lastmile/orders",{shipmentIds:["S1","S2"],moveFromDelivering:true,confirmedMoves:ask.data.delivering});
  assert.equal(r.status,409);assert.equal(r.data.reason,"DELIVERING");assert.deepEqual(r.data.delivering,mv(["lm1","S1","WD000001"],["lm2","S2","WD000009"]));
  assert.match(r.raw.message,/^确认改派以后，派送信息又变了（可能有人同时在派这几票），请重新确认。\n下面运单还在别的派送单里派送中：\nS1（WD000001）\nS2（WD000009）\n/);
  assert.deepEqual({ships,deliveries,logs},snapshot,"一行不写（原来两张一起挪过来，S2 从别人那车里没了）");
  r=await call("POST /admin/lastmile/orders",{shipmentIds:["S1","S2"],moveFromDelivering:true,confirmedMoves:mv(["lm1","S1","WD000001"],["lm2","S2","WD000008"])});
  assert.equal(r.status,409,"S2 确认的是另一辆车：不算确认过");assert.deepEqual({ships,deliveries,logs},snapshot);
  // 多交的（重复的、不在这一车里的、别处的一行）不要紧：只认现在查到的那几行
  r=await call("POST /admin/lastmile/orders",{shipmentIds:["S1","S2"],moveFromDelivering:true,confirmedMoves:[...r.data.delivering,...r.data.delivering,...mv(["x9","S9","WD000077"])]});
  assert.equal(r.status,200);assert.equal(r.data.moved,2);assert.deepEqual(deliveries.map(row=>row.deliveryNo),[r.data.deliveryNo,r.data.deliveryNo],"两张都挪到这一车（旧车那两行没了）");
  // 老页面：只交「挪」
  reset([ship("S1"),ship("S2")]);deliveries=[delivery("lm1","S1","WD000001")];
  const before=copy({ships,deliveries,logs});
  r=await call("POST /admin/lastmile/orders",{shipmentIds:["S1","S2"],moveFromDelivering:true});
  assert.equal(r.status,409);assert.equal(r.data.reason,"CONFLICT");assert.equal(r.data.delivering,undefined);
  assert.equal(r.raw.message,"这个页面是旧版的，要改派得先刷新页面（按 F5），刷新后重新勾选再建。这一车都没有建。");assert.doesNotMatch(r.raw.message,/派送中/);
  assert.deepEqual({ships,deliveries,logs},before);
  r=await call("POST /admin/lastmile/orders",{shipmentIds:["S2"],moveFromDelivering:true});assert.equal(r.status,200,"没碰上要改派的照常建");
  for(const bad of [{},"x",[{shipmentId:"S1"}],[{shipmentId:"S1",deliveryNo:1}],[{shipmentId:"S1",deliveryNo:"WD000001"}],[{id:1,shipmentId:"S1",deliveryNo:"WD000001"}]]){
   r=await call("POST /admin/lastmile/orders",{shipmentIds:["S1"],moveFromDelivering:true,confirmedMoves:bad});assert.equal(r.status,400,JSON.stringify(bad));assert.equal(r.raw.message,"改派确认的格式不对");
  }
 });
 check("9c) 追加时等派送单行锁那一下，要挪的那一行被原地改了车号（拆派仓回传会把同一行并到同车的另一个 WD 号，行 id 不变）：锁完以后核出车号对不上 → 409 重新确认、列现在的车号，一行不删、一行不加、不写轨迹（两家审查第 16 轮 Codex 第 1 条）",async()=>{
  reset([ship("S1"),ship("T")]);deliveries=[delivery("lm1","S1","WD000001"),delivery("t","T","WD000003")];writes.length=0;
  const before=copy({ships,deliveries,logs});
  // 夹具的事务报错回滚时会把这一行改的车号一起复原（真库里别人已经提交、不会回滚）—— 下面「数据跟原来一样」只说明没写别的，要紧的是 writes 是空的
  afterLock=(key)=>{if(key==="lastmile:lm1")deliveries.find((row)=>row.id==="lm1")!.deliveryNo="WD000002";};
  const r=await call("POST /admin/lastmile/orders",{shipmentIds:["S1"],deliveryNo:"WD000003",moveFromDelivering:true,confirmedMoves:mv(["lm1","S1","WD000001"])});
  assert.equal(r.status,409);assert.equal(r.data.reason,"DELIVERING");assert.deepEqual(r.data.delivering,mv(["lm1","S1","WD000002"]),"列现在的车号");
  assert.match(r.raw.message,/^确认改派以后，派送信息又变了/);assert.match(r.raw.message,/S1（WD000002）/);
  assert.ok(locks.includes("lastmile:lm1"),"确实是在锁那一行的时候变的");
  assert.deepEqual({ships,deliveries,logs},before,"原来挪走的是 WD000002 那一行、轨迹写「改派：从 WD000002 转到」");
  assert.deepEqual(writes,[],"一行没删、一行没建");
 });
 check("9d) 同一票在同一辆车里删了又新加了一行（行 id 变了）：第一次确认的那行已经不在了，不算确认过 → 409 重新确认、一行不写（两家审查第 16 轮 Codex 第 2 条：原来只认「票 + 车」）",async()=>{
  reset([ship("S1")]);deliveries=[delivery("lm3","S1","WD000001")];
  const before=copy({ships,deliveries,logs});
  const r=await call("POST /admin/lastmile/orders",{shipmentIds:["S1"],moveFromDelivering:true,confirmedMoves:mv(["lm1","S1","WD000001"])});
  assert.equal(r.status,409);assert.deepEqual(r.data.delivering,mv(["lm3","S1","WD000001"]));assert.deepEqual({ships,deliveries,logs},before);
 });
 check("9e) 老页面只交「挪」、锁前没碰上要改派的，锁运单那一下又冒出来一张：照旧叫刷新（409 CONFLICT、话里没有「派送中」），不弹改派、一行不写（两家审查第 16 轮 Codex 建议 6）",async()=>{
  reset([ship("S2")]);deliveries=[];writes.length=0;
  const before=copy({ships,deliveries,logs});
  afterLock=(key)=>{if(key==="shipment:S2")deliveries.push(delivery("race","S2","WD000099"));};
  const r=await call("POST /admin/lastmile/orders",{shipmentIds:["S2"],moveFromDelivering:true});
  assert.deepEqual(writes,[],"一行没删、一行没建");
  assert.equal(r.status,409);assert.equal(r.data.reason,"CONFLICT");assert.equal(r.data.delivering,undefined);
  assert.equal(r.raw.message,"这个页面是旧版的，要改派得先刷新页面（按 F5），刷新后重新勾选再建。这一车都没有建。");
  assert.deepEqual({ships,deliveries,logs},before);
 });
 check("9f) 确认过的那一行，锁前已经签收了（锁前查不到、没跟着锁），等运单锁那一下又被撤销签收、变回派送中（行 id、哪票货、哪张派送单都没变）：确认过但没锁住 → 409 重新确认、一行不写（第 17 轮 Codex 建议 6 / dsh 建议 3：「锁住了」那一道不是多余的）",async()=>{
  reset([ship("S1")]);deliveries=[delivery("L","S1","WD000002","SIGNED")];writes.length=0;
  afterLock=(key)=>{if(key==="shipment:S1")deliveries.find((row)=>row.id==="L")!.status="DELIVERING";};
  const r=await call("POST /admin/lastmile/orders",{shipmentIds:["S1"],moveFromDelivering:true,confirmedMoves:mv(["L","S1","WD000002"])});
  assert.equal(r.status,409);assert.equal(r.data.reason,"DELIVERING");assert.deepEqual(r.data.delivering,mv(["L","S1","WD000002"]));
  assert.ok(!locks.includes("lastmile:L"),"锁前它是已签收，没跟着锁");
  assert.deepEqual(writes,[],"没把没锁住的那一行删掉");
 });
 check("9g) 没点确认改派的普通建单：锁运单那一下这票冒出来一张在途派送单 → 照样 409 弹改派确认（不是老页面那句）、一行不写（第 17 轮 Codex 建议 7）",async()=>{
  reset([ship("S2")]);deliveries=[];writes.length=0;
  afterLock=(key)=>{if(key==="shipment:S2")deliveries.push(delivery("race","S2","WD000099"));};
  const r=await call("POST /admin/lastmile/orders",{shipmentIds:["S2"]});
  assert.equal(r.status,409);assert.equal(r.data.reason,"DELIVERING");assert.deepEqual(r.data.delivering,mv(["race","S2","WD000099"]));
  assert.match(r.raw.message,/^下面运单还在别的派送单里派送中：\nS2（WD000099）\n/);assert.deepEqual(writes,[]);
 });
 check("9h) 确认的那一行：行 id、派送单号对，运单不对 → 不算确认过，409（第 17 轮 Codex 建议 7）",async()=>{
  reset([ship("S1")]);deliveries=[delivery("lm1","S1","WD000001")];
  const before=copy({ships,deliveries,logs});
  const r=await call("POST /admin/lastmile/orders",{shipmentIds:["S1"],moveFromDelivering:true,confirmedMoves:mv(["lm1","S9","WD000001"])});
  assert.equal(r.status,409);assert.deepEqual(r.data.delivering,mv(["lm1","S1","WD000001"]));assert.deepEqual({ships,deliveries,logs},before);
 });
 check("9i) 改派确认框里那几行按派送单号排、同一张派送单里按运单排（库里先后反着放也一样，第 17 轮 Codex 建议 7）",async()=>{
  // 行 id 故意跟期望的先后打乱（按行 id 排就是 a、b、c，第 18 轮 Codex 建议 5）
  reset([ship("S1"),ship("S2"),ship("S3")]);deliveries=[delivery("a","S2","WD000005"),delivery("c","S1","WD000005"),delivery("b","S3","WD000004")];
  const r=await call("POST /admin/lastmile/orders",{shipmentIds:["S1","S2","S3"]});
  assert.equal(r.status,409);assert.deepEqual(r.data.delivering,mv(["b","S3","WD000004"],["c","S1","WD000005"],["a","S2","WD000005"]));
  assert.equal(r.raw.message,"下面运单还在别的派送单里派送中：\nS3（WD000004）\nS1（WD000005）\nS2（WD000005）\n请确认改派后重试，未送达的货不要点签收。");
  // 锁完以后那一遍才查到的（锁运单那一下冒出来的）：一样按派送单号、运单排（第 19 轮：锁前、锁后各一条查询，各有各的排序）
  reset([ship("S1"),ship("S2"),ship("S3")]);deliveries=[];
  afterLock=(key)=>{if(key==="shipment:S1")deliveries.push(delivery("a","S2","WD000005"),delivery("c","S1","WD000005"),delivery("b","S3","WD000004"));};
  const late=await call("POST /admin/lastmile/orders",{shipmentIds:["S1","S2","S3"]});
  assert.equal(late.status,409);assert.deepEqual(late.data.delivering,mv(["b","S3","WD000004"],["c","S1","WD000005"],["a","S2","WD000005"]),"锁后那一遍也排");
 });
 check("9j) 追加：这票本来就在目标车上（已签收），锁运单那一下它在别的车上又冒出来一张在途的 —— 照旧跳过它、追加别的，不叫员工确认一个不会做的改派（第 17 轮 Codex 建议 2）",async()=>{
  reset([ship("S"),ship("T"),ship("Z")]);deliveries=[delivery("s1","S","WD000001","SIGNED"),delivery("t1","T","WD000001")];
  afterLock=(key)=>{if(key==="shipment:S")deliveries.push(delivery("race","S","WD000002"));};
  const r=await call("POST /admin/lastmile/orders",{shipmentIds:["S","Z"],deliveryNo:"WD000001"});
  assert.equal(r.status,200,r.raw?.message);assert.deepEqual(r.data.skipped,["S"]);assert.equal(r.data.count,1);assert.equal(r.data.moved,0);
  assert.ok(deliveries.some((row)=>row.id==="race"),"别的车上那一张没动");
  // 两次真接口（第 18 轮 Codex 第 1 条 / dsh 建议 1）：等锁那一下 S、X 一起被派上 WD000002 → 第一次 409 只列 X（S 本来就在目标车上，照旧跳过）；
  // 员工确认了 X、原样交回后台列的那一份重发 → 锁前那一道也不把 S 算进来 → 跳过 S、改派 X（原来锁前又把 S 算进来、再 409，追加就失败了）
  reset([ship("S"),ship("T"),ship("X")]);deliveries=[delivery("s1","S","WD000001","SIGNED"),delivery("t1","T","WD000001")];writes.length=0;
  const racing=()=>{deliveries.push(delivery("rs","S","WD000002"),delivery("rx","X","WD000002"));};
  afterLock=(key)=>{if(key==="shipment:S")racing();};
  const first=await call("POST /admin/lastmile/orders",{shipmentIds:["S","X"],deliveryNo:"WD000001"});
  assert.equal(first.status,409);assert.deepEqual(first.data.delivering,mv(["rx","X","WD000002"]),"只列 X（S 本来就在目标车上，不问它）");assert.deepEqual(writes,[]);
  afterLock=()=>{};racing(); // 夹具的事务回滚把等锁那一下插的两行也撤了；真库里别人已经提交，补回去
  const second=await call("POST /admin/lastmile/orders",{shipmentIds:["S","X"],deliveryNo:"WD000001",moveFromDelivering:true,confirmedMoves:first.data.delivering});
  assert.equal(second.status,200,second.raw?.message);assert.deepEqual(second.data.skipped,["S"]);assert.deepEqual([second.data.count,second.data.moved],[1,1]);
  assert.ok(deliveries.some((row)=>row.id==="rs"),"S 在 WD000002 那一张没动");assert.ok(!deliveries.some((row)=>row.id==="rx"),"X 从 WD000002 挪过来了");
  assert.deepEqual(deliveries.filter((row)=>row.shipmentId==="X").map((row)=>[row.deliveryNo,row.status]),[["WD000001","DELIVERING"]],"X 挪进了目标车、只有这一行在派送（第 19 轮 Codex 建议 4）");
 });
 check("9l) 追加：这票本来在目标车上，等锁那一下被人挪到了别的车（还在派送）—— 锁后重新读「已经在这张派送单里的」，它不在了 → 409 要确认改派、一行不写（第 18 轮 Codex 建议 2：拿锁前那一份就会把它当成还在目标车上跳过）",async()=>{
  reset([ship("S"),ship("T"),ship("Z")]);deliveries=[delivery("s1","S","WD000001"),delivery("t1","T","WD000001")];writes.length=0;
  // 在等目标车那一行（s1）的锁时被挪走 —— 拿到锁以后别人就动不了它了（第 19 轮 Codex 建议 4：原来写在锁运单那一下，真库里那时候 s1 已经锁住）
  afterLock=(key)=>{if(key==="lastmile:s1"){deliveries.splice(deliveries.findIndex((row)=>row.id==="s1"),1);deliveries.push(delivery("moved","S","WD000002"));}};
  const r=await call("POST /admin/lastmile/orders",{shipmentIds:["S","Z"],deliveryNo:"WD000001"});
  assert.equal(r.status,409);assert.equal(r.data.reason,"DELIVERING");assert.deepEqual(r.data.delivering,mv(["moved","S","WD000002"]));assert.deepEqual(writes,[]);
 });
 check("9k) 改派送单状态：只有本来就是派送中的行能交「派送中」；历史上万一留下的怪状态不能直接改成派送中（这条路不锁运单，建派送单锁完以后那一遍挡不住它；第 17 轮 Codex 建议 5）",async()=>{
  reset([ship("S1")]);deliveries=[delivery("w1","S1","WD000003","WEIRD")];
  const before=copy({ships,deliveries,logs});
  const r=await call("POST /admin/lastmile/status",{id:"w1",status:"DELIVERING"});
  assert.equal(r.status,409);assert.match(r.raw.message,/现在的状态是「WEIRD」，不能直接改成派送中/);assert.deepEqual({ships,deliveries,logs},before);
  reset([ship("S1")]);deliveries=[delivery("d1","S1","WD000003")];
  const same=await call("POST /admin/lastmile/status",{id:"d1",status:"DELIVERING"});
  assert.equal(same.status,200,"本来就是派送中：照旧");
  // 锁那一下状态变了：按锁后读的判断；拒绝时一行没写（第 18 轮 Codex 建议 5）
  reset([ship("S1")]);deliveries=[delivery("d2","S1","WD000003")];writes.length=0;
  afterLock=(key)=>{if(key==="lastmile:d2")deliveries.find((row)=>row.id==="d2")!.status="WEIRD";};
  const late=await call("POST /admin/lastmile/status",{id:"d2",status:"DELIVERING"});
  assert.ok(locks.includes("lastmile:d2"),"先锁这一行再读");
  assert.equal(late.status,409);assert.match(late.raw.message,/现在的状态是「WEIRD」/);assert.deepEqual(writes,[],"没先改了再报错");
 });
 check("9n) 锁前只读一次（同一时刻）：刚读完，有人把 S 从目标车挪到 WD000002、又把 X 派上 WD000002 —— 第一次 409 列 S、X 两张；确认了重发 → 两张都挪过来（第 19 轮 Codex 第 1 条：原来锁前分两条查，第一次只列 X，确认了重发又 409，追加就失败了）",async()=>{
  reset([ship("S"),ship("T"),ship("X")]);deliveries=[delivery("s1","S","WD000001"),delivery("t1","T","WD000001")];
  const moveAway=()=>{const i=deliveries.findIndex((row)=>row.id==="s1");if(i>=0)deliveries.splice(i,1);if(!deliveries.some((row)=>row.id==="s2"))deliveries.push(delivery("s2","S","WD000002"),delivery("x2","X","WD000002"));};
  let fired=false;
  // 事务里第一次查派送单行（findMany，不是事务外核车次在不在的那句 findFirst）刚查完就动手
  afterRead=(model,args)=>{if(!fired&&model==="adminLastmileOrder"&&args?.take===undefined){fired=true;moveAway();}};
  const first=await call("POST /admin/lastmile/orders",{shipmentIds:["S","X"],deliveryNo:"WD000001"});
  assert.ok(fired);assert.equal(first.status,409);assert.deepEqual(first.data.delivering,mv(["s2","S","WD000002"],["x2","X","WD000002"]),"两张都列");
  afterRead=()=>{};moveAway(); // 夹具回滚把那一下的改动也撤了；真库里别人已经提交，补回去
  const second=await call("POST /admin/lastmile/orders",{shipmentIds:["S","X"],deliveryNo:"WD000001",moveFromDelivering:true,confirmedMoves:first.data.delivering});
  assert.equal(second.status,200,second.raw?.message);assert.deepEqual([second.data.count,second.data.moved],[2,2]);
  for(const sid of ["S","X"])assert.deepEqual(deliveries.filter((row)=>row.shipmentId===sid).map((row)=>[row.deliveryNo,row.status]),[["WD000001","DELIVERING"]],`${sid} 挪进了目标车、只有这一行（第 20 轮 Codex 可不改 6）`);
 });
 check("9o) 追加：锁住的目标车那几行都签收了 / 都没了，只剩别人刚加进来、这里没锁住的一行在派送 —— 不往里加，409 说刚刚有变化（第 19 轮 Codex 第 3 条：原来数整辆车，那一行随后被删掉，车其实已经结束了，这里照样往里加）",async()=>{
  for(const emptied of [false,true]){
   reset([ship("S"),ship("T"),ship("Y"),ship("Z")]);deliveries=emptied?[delivery("t1","T","WD000001")]:[delivery("s1","S","WD000001","SIGNED"),delivery("t1","T","WD000001")];
   afterLock=(key)=>{if(key==="lastmile:t1"){const t=deliveries.find((row)=>row.id==="t1")!;if(emptied)deliveries.splice(deliveries.indexOf(t),1);else t.status="SIGNED";deliveries.push(delivery("z1","Z","WD000001"));}};
   const r=await call("POST /admin/lastmile/orders",{shipmentIds:["Y"],deliveryNo:"WD000001"});
   assert.equal(r.status,409,String(emptied));assert.equal(r.raw.message,"派送单 WD000001 刚刚有变化（有人同时在往里加运单或签收），这一车都没有加。请刷新页面看一下再追加");
   assert.doesNotMatch(r.raw.message,/派送中/,"老页面见到 409 + 这三个字会当成改派");assert.deepEqual(writes,[],String(emptied));
   assert.equal(r.data.reason,"CONFLICT","新页面按原因码弹改派：这一句不能是 DELIVERING（第 20 轮 dsh 建议 1 / Codex 建议 3）");assert.equal(r.data.delivering,undefined);
  }
  // 目标车只有 T 在派送，等锁那一下 T 被拆派仓原地并到别的车（行 id 不变、还在派送）：锁住了，可已经不是这个车号 → 车次结束了，不往里加（第 20 轮 dsh 建议 2 / Codex 建议 3）
  reset([ship("T"),ship("Y")]);deliveries=[delivery("t1","T","WD000001")];
  afterLock=(key)=>{if(key==="lastmile:t1")deliveries.find((row)=>row.id==="t1")!.deliveryNo="WD000002";};
  const moved=await call("POST /admin/lastmile/orders",{shipmentIds:["Y"],deliveryNo:"WD000001"});
  assert.equal(moved.status,409);assert.equal(moved.raw.message,"派送单 WD000001 已经全部签收（或已经删空了），不能再往里加运单。请新建一个派送单");
  assert.equal(moved.data.reason,"CONFLICT");assert.deepEqual(writes,[]);
 });
 check("9s) 追加：确认要改派的那一行等锁时被拆派仓原地并进了目标车（行 id 不变、还在派送），目标车原来那一行又签收了 —— 车次没结束（并进来的那一行也锁住了），跳过它、照常追加别的（第 20 轮 Codex 第 1 条：原来只数目标车原来的行，把正常追加拦了）",async()=>{
  reset([ship("T"),ship("X"),ship("Y")]);ships.find((s)=>s.id==="X")!.currentStatus="outForDelivery";deliveries=[delivery("t1","T","WD000001"),delivery("x2","X","WD000002")];
  afterLock=(key)=>{if(key==="lastmile:t1"){deliveries.find((row)=>row.id==="x2")!.deliveryNo="WD000001";deliveries.find((row)=>row.id==="t1")!.status="SIGNED";}};
  const r=await call("POST /admin/lastmile/orders",{shipmentIds:["X","Y"],deliveryNo:"WD000001",moveFromDelivering:true,confirmedMoves:mv(["x2","X","WD000002"])});
  assert.ok(locks.includes("lastmile:x2"),"并进来的那一行锁住了");
  assert.equal(r.status,200,r.raw?.message);assert.deepEqual(r.data.skipped,["X"]);assert.deepEqual([r.data.count,r.data.moved],[1,0]);
  assert.deepEqual(writes,["create:Y"]);assert.equal(deliveries.find((row)=>row.id==="x2")!.deliveryNo,"WD000001","并进来的那一行原样");
  assert.deepEqual(deliveries.filter((row)=>row.shipmentId==="Y").map((row)=>[row.deliveryNo,row.status]),[["WD000001","DELIVERING"]],"Y 只有一行、在目标车上、派送中（第 21 轮 Codex 建议 2）");
  assert.equal(logs.find((l)=>l.shipmentId==="Y")?.remark,"司机【司机 - 123】正在为您派送，请注意查收");
 });
 check("9t) 追加：司机、车牌、电话、日期等锁住这车、逐票核过以后再抄，这张派送单上每一行（签收了的也算）都一样才抄 —— 等锁那一下拆派仓把这车的司机车牌换了 / 补齐了，新加的这票和它的客户轨迹也是新的；行跟行对不上就不猜、一行不写（第 21 轮 Codex 第 1 条；第 22、23 轮 Codex）",async()=>{
  const crew=(row:Row,name:string|null,plate:string|null,phone:string|null,date:string|null,at=0)=>Object.assign(row,{driverName:name,licensePlate:plate,phoneNumber:phone,deliveryDate:date,updatedAt:new Date(at)});
  const yRow=()=>{const rows=deliveries.filter((row)=>row.shipmentId==="Y");assert.equal(rows.length,1,"Y 只有一行");return rows[0];};
  const yCrew=()=>{const y=yRow();return [y.driverName,y.licensePlate,y.phoneNumber,y.deliveryDate];};
  const yRemark=()=>logs.find((l)=>l.shipmentId==="Y")?.remark;
  const OWN=(what:string)=>`派送单 WD000001 里几票的${what}不一样，不知道新加的这票该跟哪一个，这一车都没有加。请新建一个派送单，把司机资料填上`;
  const append=(more:Row={})=>call("POST /admin/lastmile/orders",{shipmentIds:["Y"],deliveryNo:"WD000001",...more});
  // ① X 被拆派仓原地并进目标车、资料换成乙；T 被删了 / 签收了（签收时资料也换成跟 X 一样）—— Y 抄乙，不是锁前看到的甲；四样一起抄
  for(const tGone of ["deleted","signed"]){
   reset([ship("T"),ship("X"),ship("Y")]);ships.find((s)=>s.id==="X")!.currentStatus="outForDelivery";
   deliveries=[crew(delivery("t1","T","WD000001"),"甲","P-甲","0811","2026-12-30"),crew(delivery("x2","X","WD000002"),"","","","")];
   afterLock=(key)=>{if(key==="lastmile:t1"){const x=deliveries.find((row)=>row.id==="x2")!;const t=deliveries.find((row)=>row.id==="t1")!;
    x.deliveryNo="WD000001";crew(x,"乙","P-乙","","",5000);
    if(tGone==="signed"){t.status="SIGNED";crew(t,"乙","P-乙","","",5000);}else deliveries.splice(deliveries.indexOf(t),1);}};
   const r=await call("POST /admin/lastmile/orders",{shipmentIds:["X","Y"],deliveryNo:"WD000001",moveFromDelivering:true,confirmedMoves:mv(["x2","X","WD000002"])});
   assert.equal(r.status,200,`${tGone}：${r.raw?.message}`);assert.deepEqual(r.data.skipped,["X"],tGone);
   const y=yRow();assert.deepEqual([y.deliveryNo,y.status,y.driverName,y.licensePlate,y.phoneNumber,y.deliveryDate],["WD000001","DELIVERING","乙","P-乙","",""],tGone);
   assert.equal(yRemark(),"司机【乙】正在为您派送，请注意查收",tGone);
  }
  // ② 原来没资料（拆派仓头一回没查到），等锁那一下补齐了 —— Y 抄补齐的，轨迹也带上
  reset([ship("T"),ship("Y")]);deliveries=[crew(delivery("t1","T","WD000001"),"","","","")];
  afterLock=(key)=>{if(key==="lastmile:t1")crew(deliveries[0],"丙","P-丙","0822","2027-01-01",5000);};
  let r=await append();
  assert.equal(r.status,200,r.raw?.message);
  assert.deepEqual(yCrew(),["丙","P-丙","0822","2027-01-01"]);
  assert.equal(yRemark(),"司机【丙 - 0822】正在为您派送，请注意查收");
  // ③ 车里两行都还在派送、资料不一样：不管哪一行最近改过，都不猜 —— 409 说清哪几样对不上、原因码 CONFLICT、一行不写、运单状态和轨迹都没想写（第 22 轮 Codex 第 1 条 / dsh 建议 1）
  for(const newer of ["t1","t2"]){
   reset([ship("T1"),ship("T2"),ship("Y")]);
   deliveries=[crew(delivery("t1","T1","WD000001"),"甲","P-甲","0811","2026-12-30",newer==="t1"?2000:1000),crew(delivery("t2","T2","WD000001"),"乙","P-乙","0811","2026-12-30",newer==="t2"?2000:1000)];
   r=await append();
   assert.equal(r.status,409,newer);assert.equal(r.raw.message,OWN("司机、车牌"),newer);
   assert.equal(r.data.reason,"CONFLICT",newer);assert.equal(r.data.delivering,undefined,newer);assert.doesNotMatch(r.raw.message,/派送中/);
   assert.deepEqual([writes,attempts],[[],[]],`${newer}：一行没写、运单和轨迹都没动`);
  }
  // 只差首尾空白不算不一样；抄进去的是去掉空白的（带空白的放在按 id 排的第一行 —— 抄的就是那一行，第 23 轮 Codex 建议 5）
  reset([ship("T1"),ship("T2"),ship("Y")]);
  deliveries=[crew(delivery("t1","T1","WD000001")," 甲 ","P-甲 "," 0811","2026-12-30 "),crew(delivery("t2","T2","WD000001"),"甲","P-甲","0811","2026-12-30")];
  r=await append();
  assert.equal(r.status,200,r.raw?.message);assert.deepEqual(yCrew(),["甲","P-甲","0811","2026-12-30"]);
  // ④ 直接调接口传了的那几样照用传的，没传的照抄；客户轨迹跟着写进去的（第 22 轮 Codex 建议 4 / dsh 建议 2）
  const cases:Array<[Row,string[],string]>=[
   [{driverName:"戊"},["戊","P-甲","0811","2026-12-30"],"司机【戊 - 0811】正在为您派送，请注意查收"],
   [{licensePlate:"P-戊"},["甲","P-戊","0811","2026-12-30"],"司机【甲 - 0811】正在为您派送，请注意查收"],
   [{phoneNumber:"0999"},["甲","P-甲","0999","2026-12-30"],"司机【甲 - 0999】正在为您派送，请注意查收"],
   [{deliveryDate:"2027-01-02"},["甲","P-甲","0811","2027-01-02"],"司机【甲 - 0811】正在为您派送，请注意查收"],
   [{driverName:"戊",licensePlate:"P-戊",phoneNumber:"0999",deliveryDate:"2027-01-02"},["戊","P-戊","0999","2027-01-02"],"司机【戊 - 0999】正在为您派送，请注意查收"],
  ];
  for(const [given,want,remark] of cases){
   reset([ship("T"),ship("Y")]);deliveries=[crew(delivery("t1","T","WD000001"),"甲","P-甲","0811","2026-12-30")];
   r=await append(given);
   assert.equal(r.status,200,`${JSON.stringify(given)}：${r.raw?.message}`);assert.deepEqual(yCrew(),want,JSON.stringify(given));assert.equal(yRemark(),remark,JSON.stringify(given));
  }
  // 车上两行司机对不上：传了司机的不拦（别的照抄）；只传了电话的照样拦、只说司机。车上两行车牌对不上：传了车牌的不拦（第 23 轮 Codex 建议 5：原来只测了司机这一样）
  const twoDrivers=()=>[crew(delivery("t1","T1","WD000001"),"甲","P-甲","0811","2026-12-30"),crew(delivery("t2","T2","WD000001"),"乙","P-甲","0811","2026-12-30")];
  const twoPlates=()=>[crew(delivery("t1","T1","WD000001"),"甲","P-甲","0811","2026-12-30"),crew(delivery("t2","T2","WD000001"),"甲","P-乙","0811","2026-12-30")];
  for(const [rows,given,ok,want] of [[twoDrivers,{driverName:"戊"},true,["戊","P-甲","0811","2026-12-30"]],[twoDrivers,{phoneNumber:"0999"},false,"司机"],[twoPlates,{licensePlate:"P-戊"},true,["甲","P-戊","0811","2026-12-30"]]] as Array<[()=>Row[],Row,boolean,any]>){
   reset([ship("T1"),ship("T2"),ship("Y")]);deliveries=rows();
   r=await append(given);
   if(ok){assert.equal(r.status,200,`${JSON.stringify(given)}：${r.raw?.message}`);assert.deepEqual(yCrew(),want,JSON.stringify(given));}
   else{assert.equal(r.status,409,JSON.stringify(given));assert.equal(r.raw.message,OWN(want),JSON.stringify(given));assert.deepEqual(writes,[]);}
  }
  // ⑤ 四样各自单独对不上（电话也算）；NULL、空串、纯空白、有值的几种搭配；只有第三行不一样（第 23 轮 Codex 建议 5）。锁住的自己对不上、又有没锁住的行那一种单独在 9t3
  for(const [key,label] of [["driverName","司机"],["licensePlate","车牌"],["phoneNumber","电话"],["deliveryDate","派送日期"]] as Array<[string,string]>){
   reset([ship("T1"),ship("T2"),ship("Y")]);
   deliveries=[crew(delivery("t1","T1","WD000001"),"甲","P-甲","0811","2026-12-30"),{...crew(delivery("t2","T2","WD000001"),"甲","P-甲","0811","2026-12-30"),[key]:"不一样"}];
   r=await append();
   assert.equal(r.status,409,label);assert.equal(r.raw.message,OWN(label),label);assert.deepEqual(writes,[],label);
  }
  for(const [a,b,ok] of [[null,"",true],[null,"   ",true],[null,"甲",false],["","甲",false]] as Array<[string|null,string,boolean]>){
   const label=`${JSON.stringify(a)} / ${JSON.stringify(b)}`;
   reset([ship("T1"),ship("T2"),ship("Y")]);
   deliveries=[crew(delivery("t1","T1","WD000001"),a,"P-甲","0811","2026-12-30"),crew(delivery("t2","T2","WD000001"),b,"P-甲","0811","2026-12-30")];
   r=await append();
   if(ok){assert.equal(r.status,200,`${label}：${r.raw?.message}`);assert.equal(yRow().driverName,"",label);assert.equal(yRemark(),"司机【0811】正在为您派送，请注意查收",label);}
   else{assert.equal(r.status,409,label);assert.equal(r.raw.message,OWN("司机"),label);}
  }
  reset([ship("T1"),ship("T2"),ship("T3"),ship("Y")]);
  deliveries=[crew(delivery("t1","T1","WD000001"),"甲","P-甲","0811","2026-12-30"),crew(delivery("t2","T2","WD000001"),"甲","P-甲","0811","2026-12-30"),crew(delivery("t3","T3","WD000001"),"乙","P-甲","0811","2026-12-30")];
  r=await append();
  assert.equal(r.status,409,"只有第三行不一样");assert.equal(r.raw.message,OWN("司机"));
  // ⑥ 真的改派进来：X 从 WD000002 挪进 WD000001 —— 车上资料一样：旧行删掉、新行抄这车的、轨迹「改派：从 … 转到 …，司机【…】…」；车上资料对不上：409，X 的旧行还在、一行没写、运单和轨迹都没动
  for(const ok of [true,false]){
   reset([ship("T1"),ship("T2"),ship("X")]);ships.find((s)=>s.id==="X")!.currentStatus="outForDelivery";
   deliveries=[crew(delivery("t1","T1","WD000001"),"甲","P-甲","0811","2026-12-30"),crew(delivery("t2","T2","WD000001"),ok?"甲":"乙","P-甲","0811","2026-12-30"),crew(delivery("x2","X","WD000002"),"旧","P-旧","0000","2026-12-29")];
   r=await call("POST /admin/lastmile/orders",{shipmentIds:["X"],deliveryNo:"WD000001",moveFromDelivering:true,confirmedMoves:mv(["x2","X","WD000002"])});
   if(ok){
    assert.equal(r.status,200,r.raw?.message);assert.deepEqual([r.data.count,r.data.moved],[1,1]);
    const xs=deliveries.filter((row)=>row.shipmentId==="X");assert.deepEqual(xs.map((row)=>[row.deliveryNo,row.driverName,row.licensePlate,row.phoneNumber,row.deliveryDate]),[["WD000001","甲","P-甲","0811","2026-12-30"]]);
    assert.equal(logs.find((l)=>l.shipmentId==="X")?.remark,"改派：从 WD000002 转到 WD000001，司机【甲 - 0811】正在为您派送，请注意查收");
   }else{
    assert.equal(r.status,409);assert.equal(r.raw.message,OWN("司机"));
    assert.ok(deliveries.some((row)=>row.id==="x2"&&row.deliveryNo==="WD000002"),"X 的旧行还在");assert.deepEqual([writes,attempts],[[],[]]);
   }
  }
 });
 check("9t2) 追加：四样各自 —— 车上只有这一样对不上，直接调接口传了这一样 → 照用传的、不拦，别的三样照抄；传的是别的一样 → 照样拦、说的还是这一样（第 24 轮 Codex 建议 4：原来只测了传司机、传车牌这两样；「传了司机就别的都不比」那种改坏会任意抄一个电话）",async()=>{
  const FIELDS:Array<[string,string,string]>=[["driverName","司机","戊"],["licensePlate","车牌","P-戊"],["phoneNumber","电话","0999"],["deliveryDate","派送日期","2027-01-02"]];
  const base:Row={driverName:"甲",licensePlate:"P-甲",phoneNumber:"0811",deliveryDate:"2026-12-30"};
  for(const [key,label,value] of FIELDS){
   const other=FIELDS.find(([k])=>k!==key)!;
   for(const [given,ok] of [[{[key]:value},true],[{[other[0]]:other[2]},false]] as Array<[Row,boolean]>){
    const tag=`${label}对不上、传了${Object.keys(given)[0]}`;
    reset([ship("T1"),ship("T2"),ship("Y")]);
    deliveries=[Object.assign(delivery("t1","T1","WD000001"),base),Object.assign(delivery("t2","T2","WD000001"),base,{[key]:"不一样"})];
    const r=await call("POST /admin/lastmile/orders",{shipmentIds:["Y"],deliveryNo:"WD000001",...given});
    if(ok){
     assert.equal(r.status,200,`${tag}：${r.raw?.message}`);
     const y=deliveries.find((row)=>row.shipmentId==="Y")!;
     assert.deepEqual([y.driverName,y.licensePlate,y.phoneNumber,y.deliveryDate],FIELDS.map(([k])=>k===key?value:base[k]),tag);
    }else{
     assert.equal(r.status,409,tag);assert.equal(r.raw.message,OWN_MSG(label),tag);assert.deepEqual([writes,attempts],[[],[]],tag);
    }
   }
  }
 });
 check("9t3) 追加：锁住的两行司机对不上、等锁时没锁住的一行又带来不一样的电话 → 算锁住的自己对不上、只说锁住的那几样（第 23 轮 Codex 建议 5；第 24 轮 Codex 可不改 6：从 9t 拆出来单独一项，变异直接指它）",async()=>{
  reset([ship("T1"),ship("T2"),ship("U"),ship("Y")]);
  deliveries=[setCrew(delivery("t1","T1","WD000001"),"甲","P-甲","0811","2026-12-30"),setCrew(delivery("t2","T2","WD000001"),"乙","P-甲","0811","2026-12-30")];
  afterLock=(key)=>{if(key==="lastmile:t1"&&!deliveries.some((row)=>row.id==="u3"))deliveries.push(setCrew(delivery("u3","U","WD000001"),"甲","P-甲","0999","2026-12-30",5000));};
  const r=await call("POST /admin/lastmile/orders",{shipmentIds:["Y"],deliveryNo:"WD000001"});
  assert.equal(r.status,409);assert.equal(r.raw.message,OWN_MSG("司机"),"锁住的自己对不上：只说锁住的那几样");assert.deepEqual([writes,attempts],[[],[]]);
 });
 check("9u) 追加：目标车原来那一行签收了，确认要改派的旧行等锁时没并进来还在派送 —— 还在原来的车上、被挪到第三辆车、并进来以后也签收了、被删了：车次结束了，409 一行不写；删了又换一个新 id 加进目标车（这里没锁住它）：409 刚刚有变化（第 21 轮 Codex 建议 2 / dsh 建议 3：原来只测了并进来还在派送的那一种）",async()=>{
  const ENDED="派送单 WD000001 已经全部签收（或已经删空了），不能再往里加运单。请新建一个派送单";
  const CHANGED="派送单 WD000001 刚刚有变化（有人同时在往里加运单或签收），这一车都没有加。请刷新页面看一下再追加";
  const variants:Array<[string,(x:Row)=>void,string]>=[
   ["还在 WD000002",()=>{},ENDED],
   ["原地挪到 WD000003",(x)=>{x.deliveryNo="WD000003";},ENDED],
   ["并进目标车以后也签收了",(x)=>{x.deliveryNo="WD000001";x.status="SIGNED";},ENDED],
   ["被删了",(x)=>{deliveries.splice(deliveries.indexOf(x),1);},ENDED],
   ["删了、换一个新 id 加进目标车",(x)=>{deliveries.splice(deliveries.indexOf(x),1);deliveries.push(delivery("x9","X","WD000001"));},CHANGED],
  ];
  for(const [label,change,message] of variants){
   reset([ship("T"),ship("X"),ship("Y")]);ships.find((s)=>s.id==="X")!.currentStatus="outForDelivery";deliveries=[delivery("t1","T","WD000001"),delivery("x2","X","WD000002")];
   afterLock=(key)=>{if(key==="lastmile:t1"){deliveries.find((row)=>row.id==="t1")!.status="SIGNED";change(deliveries.find((row)=>row.id==="x2")!);}};
   const r=await call("POST /admin/lastmile/orders",{shipmentIds:["X","Y"],deliveryNo:"WD000001",moveFromDelivering:true,confirmedMoves:mv(["x2","X","WD000002"])});
   assert.equal(r.status,409,label);assert.equal(r.raw.message,message,label);assert.equal(r.data.reason,"CONFLICT",label);assert.equal(r.data.delivering,undefined,label);
   assert.deepEqual(writes,[],`${label}：一行没写`);
  }
 });
 check("9v) 追加：第 22 轮 Codex 第 1～3 条那几种 —— 撤销误签收让旧资料成了「最近改过」、拆派仓并车只改司机不改派送日期、没勾的票等锁时带着新司机被并进来（这里没锁住它）：都不猜、409 一行不写；并进来的资料一样照常追加",async()=>{
  const crew=(row:Row,name:string,plate:string,phone:string,date:string,at=0)=>Object.assign(row,{driverName:name,licensePlate:plate,phoneNumber:phone,deliveryDate:date,updatedAt:new Date(at)});
  const OWN=(what:string)=>`派送单 WD000001 里几票的${what}不一样，不知道新加的这票该跟哪一个，这一车都没有加。请新建一个派送单，把司机资料填上`;
  const CHANGED="派送单 WD000001 刚刚有变化（有人同时在往里加运单或签收），这一车都没有加。请刷新页面看一下再追加";
  // ① 撤销误签收：T 被拆派仓换成乙；M 是员工追加时抄的甲（或者当时还是空的），误签收后被撤销 —— 只改了状态，更新时间却是最新的
  for(const [mName,mPlate] of [["甲","P-甲"],["",""]] as Array<[string,string]>){
   reset([ship("T"),ship("M"),ship("Y")]);
   deliveries=[crew(delivery("t1","T","WD000001"),"乙","P-乙","","2026-12-31",4000),crew(delivery("m1","M","WD000001"),mName,mPlate,"","2026-12-31",5000)];
   const r=await call("POST /admin/lastmile/orders",{shipmentIds:["Y"],deliveryNo:"WD000001"});
   assert.equal(r.status,409,mName||"空");assert.equal(r.raw.message,OWN("司机、车牌"),mName||"空");assert.equal(r.data.reason,"CONFLICT");assert.deepEqual(writes,[],mName||"空");
  }
  // ② 拆派仓并车只改司机车牌、不改派送日期：确认改派 X、往 WD000001 追加 X、Y；等锁时 X 原地并进来（乙，日期还是它自己的 12-30），T 是 12-31
  reset([ship("T"),ship("X"),ship("Y")]);ships.find((s)=>s.id==="X")!.currentStatus="outForDelivery";
  deliveries=[crew(delivery("t1","T","WD000001"),"乙","P-乙","","2026-12-31"),crew(delivery("x2","X","WD000002"),"","","","2026-12-30")];
  afterLock=(key)=>{if(key==="lastmile:t1"){const x=deliveries.find((row)=>row.id==="x2")!;x.deliveryNo="WD000001";crew(x,"乙","P-乙","","2026-12-30",5000);}};
  let r=await call("POST /admin/lastmile/orders",{shipmentIds:["X","Y"],deliveryNo:"WD000001",moveFromDelivering:true,confirmedMoves:mv(["x2","X","WD000002"])});
  assert.equal(r.status,409);assert.equal(r.raw.message,HERE_MSG("X","派送日期"));assert.equal(r.data.reason,"CONFLICT");assert.deepEqual(writes,[]);
  // ③ 只勾 Y：等锁时没勾的 X 被拆派仓带着新司机并进 WD000001（这里没锁住它，也不倒过来补拿锁）→ 刚刚有变化；T 原来空、X 带着补齐的一样；X 资料跟 T 一样 → 照常追加
  for(const [tName,xName,ok] of [["甲","乙",false],["","乙",false],["甲","甲",true]] as Array<[string,string,boolean]>){
   const label=`${tName||"空"}/${xName}`;
   reset([ship("T"),ship("X"),ship("Y")]);
   deliveries=[crew(delivery("t1","T","WD000001"),tName,tName?"P-甲":"","",""),crew(delivery("x2","X","WD000002"),"","","","")];
   afterLock=(key)=>{if(key==="lastmile:t1"){const x=deliveries.find((row)=>row.id==="x2")!;x.deliveryNo="WD000001";crew(x,xName,xName==="甲"?"P-甲":"P-乙","","",5000);}};
   r=await call("POST /admin/lastmile/orders",{shipmentIds:["Y"],deliveryNo:"WD000001"});
   assert.ok(!locks.includes("lastmile:x2"),`${label}：没勾的 X 不锁`);
   if(ok){assert.equal(r.status,200,`${label}：${r.raw?.message}`);const y=deliveries.find((row)=>row.shipmentId==="Y")!;assert.deepEqual([y.driverName,y.licensePlate],["甲","P-甲"],label);}
   else{assert.equal(r.status,409,label);assert.equal(r.raw.message,CHANGED,label);assert.equal(r.data.reason,"CONFLICT",label);assert.deepEqual(writes,[],label);}
  }
 });
 check("9w) 追加：派送单号不对 / 这个号只有别家公司有 → 404、不加锁不写；本公司这车都签收了、别家公司同号还在派送 → 已经全部签收；别的车、别家公司的行资料不一样也不算进来（第 22 轮 Codex 建议 6 / dsh 可不改 3）",async()=>{
  const foreign=(id:string,sid:string,wd:string)=>({...delivery(id,sid,wd),companyId:"other",driverName:"外",licensePlate:"P-外",phoneNumber:"0000",deliveryDate:"2020-01-01",updatedAt:new Date(9000)});
  for(const [label,rows] of [["没有这个号",[]],["只有别家公司有这个号",[foreign("f1","F","WD000001")]]] as Array<[string,Row[]]>){
   reset([ship("Y")]);deliveries=rows;
   const r=await call("POST /admin/lastmile/orders",{shipmentIds:["Y"],deliveryNo:"WD000001"});
   assert.equal(r.status,404,label);assert.equal(r.raw.code,"NOT_FOUND",label);assert.equal(r.raw.message,"deliveryNo not found",label);
   assert.deepEqual([locks,writes],[[],[]],`${label}：没加锁、没写`);
  }
  reset([ship("T"),ship("Y")]);deliveries=[delivery("t1","T","WD000001","SIGNED"),foreign("f1","F","WD000001")];
  let r=await call("POST /admin/lastmile/orders",{shipmentIds:["Y"],deliveryNo:"WD000001"});
  assert.equal(r.status,409);assert.equal(r.raw.message,"派送单 WD000001 已经全部签收（或已经删空了），不能再往里加运单。请新建一个派送单");assert.deepEqual(writes,[]);
  reset([ship("T"),ship("Y")]);
  deliveries=[{...delivery("t1","T","WD000001"),driverName:"甲",licensePlate:"P-甲",phoneNumber:"0811",deliveryDate:"2026-12-30"},foreign("f1","F","WD000001"),
   {...delivery("o1","O","WD000002"),driverName:"乙",licensePlate:"P-乙",phoneNumber:"0999",deliveryDate:"2026-12-31",updatedAt:new Date(9000)}];
  r=await call("POST /admin/lastmile/orders",{shipmentIds:["Y"],deliveryNo:"WD000001"});
  assert.equal(r.status,200,r.raw?.message);const y=deliveries.find((row)=>row.shipmentId==="Y")!;
  assert.deepEqual([y.driverName,y.licensePlate,y.phoneNumber,y.deliveryDate],["甲","P-甲","0811","2026-12-30"],"别的车、别家公司的不抄、也不拿来比");
 });
 check("9x) 追加：车上资料对不上的那一道放在真要写新行之前 —— 要加的都已经在这车上（一行不写）照旧跳过、不拦；运单自己派不了的（待入库、不在泰国仓、已分柜）先说运单那句（第 23 轮；改派复核、补拦那两种拆到 9x2、9x3）",async()=>{
  const named=(row:Row,name:string)=>Object.assign(row,{driverName:name});
  // 要加的 S 已经在 WD000001 上，车上 S、T 司机对不上 → 照旧跳过、一行不写
  reset([ship("S"),ship("T")]);ships.find((s)=>s.id==="S")!.currentStatus="outForDelivery";
  deliveries=[named(delivery("s1","S","WD000001"),"甲"),named(delivery("t1","T","WD000001"),"乙")];
  let r=await call("POST /admin/lastmile/orders",{shipmentIds:["S"],deliveryNo:"WD000001"});
  assert.equal(r.status,200,r.raw?.message);assert.deepEqual([r.data.count,r.data.skipped],[0,["S"]]);assert.deepEqual([writes,attempts],[[],[]],"一行不写、运单状态和轨迹都没动");
  assert.equal(ships.find((s)=>s.id==="S")!.currentStatus,"outForDelivery");
  // 运单自己派不了的先说运单那句（第 23 轮 Codex 建议 4 / dsh 可不改 3：原来司机资料那句排在前面，员工照「新建派送单」去新建照样派不了）
  for(const [label,prep,pattern] of [
   ["待入库",(y:Row)=>{y.currentStatus="pendingInbound";},/还是「待入库」/],
   ["不在泰国仓",(y:Row)=>{y.currentStatus="inWarehouseCN";},/现在不在泰国仓/],
  ] as Array<[string,(y:Row)=>void,RegExp]>){
   reset([ship("S"),ship("T"),ship("Y")]);prep(ships.find((s)=>s.id==="Y")!);
   deliveries=[named(delivery("s1","S","WD000001"),"甲"),named(delivery("t1","T","WD000001"),"乙")];
   r=await call("POST /admin/lastmile/orders",{shipmentIds:["Y"],deliveryNo:"WD000001"});
   assert.equal(r.status,409,label);assert.match(r.raw.message,pattern,label);assert.doesNotMatch(r.raw.message,/司机/,label);assert.deepEqual([writes,attempts],[[],[]],label);
  }
  reset([ship("P0",0),ship("C1",2,"P0"),ship("S"),ship("T")]);
  deliveries=[named(delivery("s1","S","WD000001"),"甲"),named(delivery("t1","T","WD000001"),"乙")];
  r=await call("POST /admin/lastmile/orders",{shipmentIds:["P0"],deliveryNo:"WD000001"});
  assert.equal(r.status,409);assert.match(r.raw.message,/已分柜、货都在子单上/);
 });
 check("9x2) 追加、车上司机对不上：确认改派的旧行等锁时被原地挪到别的车 → 先叫重新确认改派（DELIVERING、带现在的那一行），不说司机资料（第 23 轮 Codex 建议 6；第 24 轮可不改 6：从 9x 拆出来单独一项）",async()=>{
  const named=(row:Row,name:string)=>Object.assign(row,{driverName:name});
  reset([ship("S"),ship("T"),ship("X")]);ships.find((s)=>s.id==="X")!.currentStatus="outForDelivery";
  deliveries=[named(delivery("s1","S","WD000001"),"甲"),named(delivery("t1","T","WD000001"),"乙"),delivery("x2","X","WD000002")];
  afterLock=(key)=>{if(key==="lastmile:s1")deliveries.find((row)=>row.id==="x2")!.deliveryNo="WD000003";};
  const r=await call("POST /admin/lastmile/orders",{shipmentIds:["X"],deliveryNo:"WD000001",moveFromDelivering:true,confirmedMoves:mv(["x2","X","WD000002"])});
  assert.equal(r.status,409);assert.equal(r.data.reason,"DELIVERING");assert.deepEqual(r.data.delivering,mv(["x2","X","WD000003"]));assert.doesNotMatch(r.raw.message,/司机/);
  assert.deepEqual([writes,attempts],[[],[]]);
 });
 check("9x3) 追加、车上司机对不上：被补拦挡下的（原单 P0 是 0 件、原单上开过派送单 WD000009 已签收，子单 C1 自己没派过）先说补拦那句、带被挡的 C1（第 23 轮：连库 5g、5h 照出来原来放得太早；第 24 轮可不改 6：从 9x 拆出来单独一项）",async()=>{
  const named=(row:Row,name:string)=>Object.assign(row,{driverName:name});
  reset([ship("P0",0),ship("C1",2,"P0"),ship("S"),ship("T")]);
  deliveries=[delivery("p1","P0","WD000009","SIGNED"),named(delivery("s1","S","WD000001"),"甲"),named(delivery("t1","T","WD000001"),"乙")];
  const r=await call("POST /admin/lastmile/orders",{shipmentIds:["C1"],deliveryNo:"WD000001"});
  assert.equal(r.status,409);assert.match(r.raw.message,/原单上已经开过派送单/);assert.doesNotMatch(r.raw.message,/司机/);assert.deepEqual(r.data.blockedShipmentIds,["C1"]);assert.deepEqual([writes,attempts],[[],[]]);
 });
 check("9y) 追加：资料对的那一行签收了也照样拿来比（第 23 轮 Codex 第 1 条：只看还在派送的，对的那一行一签收，剩下几行的旧资料就「一致」了、照抄旧的）；提示里列出勾的票里已经在这张单上的（建议 3；锁运单那一下刚登记进来的那一种拆到 9y2）",async()=>{
  const crew=(row:Row,name:string,plate:string,phone:string,date:string,at=0)=>Object.assign(row,{driverName:name,licensePlate:plate,phoneNumber:phone,deliveryDate:date,updatedAt:new Date(at)});
  const OWN=(what:string)=>`派送单 WD000001 里几票的${what}不一样，不知道新加的这票该跟哪一个，这一车都没有加。请新建一个派送单，把司机资料填上`;
  // ① 跨日并车：T 12-30、X 12-31 都在派送 → 409；T 签收了再追加 → 照样 409（签收了的也比，不抄剩下 X 的 12-31）
  reset([ship("T"),ship("X"),ship("Y")]);
  deliveries=[crew(delivery("t1","T","WD000001"),"乙","P-乙","","2026-12-30"),crew(delivery("x1","X","WD000001"),"乙","P-乙","","2026-12-31")];
  let r=await call("POST /admin/lastmile/orders",{shipmentIds:["Y"],deliveryNo:"WD000001"});
  assert.equal(r.status,409);assert.equal(r.raw.message,OWN("派送日期"));
  deliveries.find((row)=>row.id==="t1")!.status="SIGNED";
  r=await call("POST /admin/lastmile/orders",{shipmentIds:["Y"],deliveryNo:"WD000001"});
  assert.equal(r.status,409,"T 签收了再追加");assert.equal(r.raw.message,OWN("派送日期"));assert.deepEqual([writes,attempts],[[],[]]);
  // ② 司机：T（拆派仓换成乙）签收了，M（员工追加时抄的甲 / 当时还是空的）还在派送；勾的 T 已经在这张单上 → 照旧跳过，提示里列出 T、叫员工另建时别再勾
  for(const [mName,mPlate] of [["甲","P-甲"],["",""]] as Array<[string,string]>){
   reset([ship("T"),ship("M"),ship("Y")]);ships.find((s)=>s.id==="T")!.currentStatus="delivered";
   deliveries=[crew(delivery("t1","T","WD000001","SIGNED"),"乙","P-乙","",""),crew(delivery("m1","M","WD000001"),mName,mPlate,"","")];
   r=await call("POST /admin/lastmile/orders",{shipmentIds:["T","Y"],deliveryNo:"WD000001"});
   assert.equal(r.status,409,mName||"空");assert.equal(r.raw.message,HERE_MSG("T","司机、车牌"),mName||"空");
   assert.equal(r.data.reason,"CONFLICT");assert.deepEqual([writes,attempts],[[],[]],mName||"空");
  }
 });
 check("9y2) 追加：锁运单那一下（取到 X 的运单锁以前），拆派仓把勾着的 X 登记进 WD000001、带着乙 → 后台已经读到它（照旧跳过 X），司机资料也拿它比 → 刚刚有变化；资料一样 → 照常加 Y（第 23 轮 Codex 第 2 条；第 24 轮可不改 6：从 9y 拆出来单独一项）",async()=>{
  for(const [xName,ok] of [["乙",false],["甲",true]] as Array<[string,boolean]>){
   reset([ship("T"),ship("X"),ship("Y")]);
   deliveries=[setCrew(delivery("t1","T","WD000001"),"甲","P-甲","","")];
   afterLock=(key)=>{if(key==="shipment:X"&&!deliveries.some((row)=>row.id==="xNew"))deliveries.push(setCrew(delivery("xNew","X","WD000001"),xName,xName==="甲"?"P-甲":"P-乙","","",5000));};
   const r=await call("POST /admin/lastmile/orders",{shipmentIds:["X","Y"],deliveryNo:"WD000001"});
   if(ok){assert.equal(r.status,200,r.raw?.message);assert.deepEqual(r.data.skipped,["X"]);const y=deliveries.find((row)=>row.shipmentId==="Y")!;assert.deepEqual([y.driverName,y.licensePlate],["甲","P-甲"]);}
   else{assert.equal(r.status,409,xName);assert.equal(r.raw.message,CHANGED_MSG);assert.equal(r.data.reason,"CONFLICT");assert.deepEqual([writes,attempts],[[],[]]);}
  }
 });
 check("9y3) 追加：两次读之间没锁住的那一行资料又变了 —— 抄锁住的那一行，不抄第一次读到的别的行（第 24 轮 Codex 建议 1：没勾的 U 等锁时带着乙并进来、行 id 排在 T 前面，第一次读到 U 乙、T 甲；锁运单那一下拆派仓把 U 改回跟 T 一样 —— 第二次读两行都是甲，Y 该抄甲，照「第一次读到的第一行」抄就成了乙）",async()=>{
  reset([ship("T"),ship("U"),ship("Y")]);
  deliveries=[setCrew(delivery("t1","T","WD000001"),"甲","P-甲","0811","2026-12-30"),setCrew(delivery("a-u","U","WD000002"),"乙","P-乙","0999","2026-12-31")];
  afterLock=(key)=>{
   if(key==="lastmile:t1")deliveries.find((row)=>row.id==="a-u")!.deliveryNo="WD000001"; // 等目标车锁那一下并进来（没勾，这里不锁它）
   if(key==="shipment:Y")setCrew(deliveries.find((row)=>row.id==="a-u")!,"甲","P-甲","0811","2026-12-30",5000); // 「还能不能加」那一份读完以后改回跟 T 一样
  };
  const r=await call("POST /admin/lastmile/orders",{shipmentIds:["Y"],deliveryNo:"WD000001"});
  assert.equal(r.status,200,r.raw?.message);assert.ok(!locks.includes("lastmile:a-u"),"没勾的 U 不锁");
  const y=deliveries.find((row)=>row.shipmentId==="Y")!;
  assert.deepEqual([y.driverName,y.licensePlate,y.phoneNumber,y.deliveryDate],["甲","P-甲","0811","2026-12-30"]);
  assert.equal(logs.find((l)=>l.shipmentId==="Y")?.remark,"司机【甲 - 0811】正在为您派送，请注意查收");
 });
 check("9y4) 追加：逐票核到最后一张的时候，没勾的 U 带着不一样的司机并进了目标车 → 刚刚有变化、一行不写（第 24 轮 Codex 建议 1：司机资料要在逐票核完、真要写之前再读，提前到逐票核以前读就漏掉这一下）",async()=>{
  reset([ship("T"),ship("U"),ship("X"),ship("Y")]);
  deliveries=[setCrew(delivery("t1","T","WD000001"),"甲","P-甲","0811","2026-12-30"),setCrew(delivery("u2","U","WD000002"),"乙","P-乙","0999","2026-12-31")];
  // 第一遍逐票核读运单（带柜子的那一句）读到最后一张 Y 的那一下
  afterRead=(model,args)=>{if(model==="shipment"&&args?.where?.id==="Y"&&args?.select?.containerItems)deliveries.find((row)=>row.id==="u2")!.deliveryNo="WD000001";};
  const r=await call("POST /admin/lastmile/orders",{shipmentIds:["X","Y"],deliveryNo:"WD000001"});
  assert.equal(r.status,409,r.raw?.message);assert.equal(r.raw.message,CHANGED_MSG);assert.equal(r.data.reason,"CONFLICT");
  assert.deepEqual([writes,attempts],[[],[]]);assert.ok(!locks.includes("lastmile:u2"),"没勾的 U 不锁");
 });
 /** 9z / 9z2 那一车：目标 WD000001 有已签收的 S、还在派送的 T；X 是原单 P 的子单、在 WD000002 上派送；Y 是原单 Q 的子单、在泰国仓。S 那一行的司机由参数给 */
 const mixedTruck=(sDriver:string)=>{
  reset([ship("P",0),ship("Q",0),ship("S"),ship("T"),ship("X",2,"P"),ship("Y",2,"Q")]);
  for(const [id,status] of [["P","outForDelivery"],["S","delivered"],["T","outForDelivery"],["X","outForDelivery"]])ships.find((row)=>row.id===id)!.currentStatus=status;
  deliveries=[setCrew(delivery("s1","S","WD000001","SIGNED"),sDriver,"P-甲","0811","2026-12-30"),setCrew(delivery("t1","T","WD000001"),"甲","P-甲","0811","2026-12-30"),
   setCrew(delivery("x2","X","WD000002"),"旧","P-旧","0000","2026-12-29")];
  return call("POST /admin/lastmile/orders",{shipmentIds:["S","X","Y"],deliveryNo:"WD000001",moveFromDelivering:true,confirmedMoves:mv(["x2","X","WD000002"])});
 };
 check("9z) 一次追加多票，跳过、改派、新出车混在一起（第 24 轮 Codex 建议 2）：勾 S（已签收、已在车上 → 跳过）、X（从 WD000002 确认改派过来）、Y（泰国仓新出车）—— 回话 2 票、改派 1、跳过 S；X、Y 都抄这车的四样；X 写改派轨迹、Y 写出车轨迹，原状态各是各的；Q 跟着变派送中；S 一下都没碰",async()=>{
  const r=await mixedTruck("甲");
  assert.equal(r.status,200,r.raw?.message);assert.deepEqual([r.data.count,r.data.moved,r.data.skipped],[2,1,["S"]]);
  const rowsOf=(sid:string)=>deliveries.filter((row)=>row.shipmentId===sid).map((row)=>[row.deliveryNo,row.status,row.driverName,row.licensePlate,row.phoneNumber,row.deliveryDate]);
  assert.deepEqual(rowsOf("X"),[["WD000001","DELIVERING","甲","P-甲","0811","2026-12-30"]],"X 的旧行删了、新行抄这车的");
  assert.deepEqual(rowsOf("Y"),[["WD000001","DELIVERING","甲","P-甲","0811","2026-12-30"]]);
  assert.deepEqual(rowsOf("S"),[["WD000001","SIGNED","甲","P-甲","0811","2026-12-30"]],"S 那一行没动");
  assert.deepEqual(logs.map((l)=>[l.shipmentId,l.fromStatus,l.toStatus,l.remark]),[
   ["X","outForDelivery","outForDelivery","改派：从 WD000002 转到 WD000001，司机【甲 - 0811】正在为您派送，请注意查收"],
   ["Y","inWarehouseTH","outForDelivery","司机【甲 - 0811】正在为您派送，请注意查收"],
  ]);
  assert.deepEqual(["P","Q","S","X","Y"].map((id)=>ships.find((row)=>row.id===id)!.currentStatus),["outForDelivery","outForDelivery","delivered","outForDelivery","outForDelivery"]);
  assert.deepEqual(attempts,["shipment.update:X","statusLog:X","shipment.update:Y","statusLog:Y","shipment.update:Q"],"跳过的 S 一下都没碰；P 本来就是派送中不用改");
 });
 check("9z2) 同 9z 那一车，但签收了的 S 那一行司机是乙（跟 T 对不上）→ 整车不加：提示先说没加、S 已经在这张单上别再勾，再说司机对不上；X 的旧行还在、一行没写、运单和轨迹都没动（第 24 轮 Codex 建议 2）",async()=>{
  const r=await mixedTruck("乙");
  assert.equal(r.status,409);assert.equal(r.raw.message,HERE_MSG("S","司机"));assert.equal(r.data.reason,"CONFLICT");assert.equal(r.data.delivering,undefined);
  assert.deepEqual([writes,attempts],[[],[]]);
  assert.deepEqual(deliveries.map((row)=>[row.id,row.deliveryNo,row.status]),[["s1","WD000001","SIGNED"],["t1","WD000001","DELIVERING"],["x2","WD000002","DELIVERING"]],"X 的旧行还在");
  assert.deepEqual(["P","Q","S","X","Y"].map((id)=>ships.find((row)=>row.id===id)!.currentStatus),["outForDelivery","inWarehouseTH","delivered","outForDelivery","inWarehouseTH"]);
  assert.equal(logs.length,0);
 });
 check("9z3) 提示里的号（第 24 轮 Codex 建议 3 / dsh 建议 1）：内部 id、真实单号、对外显示号各不相同 —— 勾两张已在车上的（没分柜的 JL-A-1 显示原单号 JL-A、真分柜的 JL-B-1 照旧）和一张新的 JL-Y：提示写对外显示号、按真实单号排、只列已在车上的两张；没锁住的行带来的那句「刚刚有变化」不带这些号",async()=>{
  // 运单的先后、id 的先后都故意跟真实单号反着（不按单号排就露馅）；勾的顺序也是乱的
  const scene=(bDriver:string)=>{
   reset([
    {...ship("pB",0),trackingNo:"JL-B",orderId:"oJL-B"},{...ship("mB1",2,"JL-B"),trackingNo:"JL-B-1",currentStatus:"outForDelivery"},{...ship("nB2",2,"JL-B"),trackingNo:"JL-B-2"},
    {...ship("pA",0),trackingNo:"JL-A",orderId:"oJL-A"},{...ship("zA1",2,"JL-A"),trackingNo:"JL-A-1",currentStatus:"delivered"},
    {...ship("aY"),trackingNo:"JL-Y"},{...ship("u9"),trackingNo:"JL-U",currentStatus:"outForDelivery"},
   ]);
   realFamilies=true;
   deliveries=[setCrew(delivery("a1","zA1","WD000001","SIGNED"),"甲","P-甲","0811","2026-12-30"),setCrew(delivery("b1","mB1","WD000001"),bDriver,"P-甲","0811","2026-12-30"),
    setCrew(delivery("u2","u9","WD000002"),"乙","P-乙","0999","2026-12-31")];
   return ()=>call("POST /admin/lastmile/orders",{shipmentIds:["mB1","aY","zA1"],deliveryNo:"WD000001"});
  };
  // 锁住的两行司机对不上 → 列已在车上的两张，写显示号
  let r=await scene("乙")();
  assert.equal(r.status,409,r.raw?.message);assert.equal(r.raw.message,HERE_MSG("JL-A、JL-B-1","司机"));assert.equal(r.data.reason,"CONFLICT");
  assert.deepEqual([writes,attempts],[[],[]]);
  // 锁住的两行一样，等锁那一下没勾的 U 带着乙并进来 → 刚刚有变化，不带号
  const send=scene("甲");
  afterLock=(key)=>{if(key==="lastmile:a1")deliveries.find((row)=>row.id==="u2")!.deliveryNo="WD000001";};
  r=await send();
  assert.equal(r.status,409,r.raw?.message);assert.equal(r.raw.message,CHANGED_MSG);assert.doesNotMatch(r.raw.message,/JL-/);assert.deepEqual([writes,attempts],[[],[]]);
 });
 check("9p) 追加：这票本来在目标车上，等锁那一下那一行被删了（没派到别的车）、车里还有别的在派送 —— 按锁后重新读的算，它不在了，照常追加进来（第 19 轮 Codex 建议 4：逐票跳过要用锁后那一份）",async()=>{
  reset([ship("S"),ship("T"),ship("Z")]);ships.find((s)=>s.id==="S")!.currentStatus="outForDelivery";deliveries=[delivery("s1","S","WD000001"),delivery("t1","T","WD000001")];
  afterLock=(key)=>{if(key==="lastmile:s1"){deliveries.splice(deliveries.findIndex((row)=>row.id==="s1"),1);ships.find((s)=>s.id==="S")!.currentStatus="inWarehouseTH";}};
  const r=await call("POST /admin/lastmile/orders",{shipmentIds:["S","Z"],deliveryNo:"WD000001"});
  assert.equal(r.status,200,r.raw?.message);assert.deepEqual(r.data.skipped,[]);assert.equal(r.data.count,2);
  assert.equal(deliveries.filter((row)=>row.shipmentId==="S"&&row.deliveryNo==="WD000001").length,1);
 });
 check("9q) 追加：这票本来不在目标车上，等锁那一下别人先把它加进了目标车 —— 按锁后重新读的算，跳过它、只加别的，不重复建（第 19 轮 Codex 建议 4）",async()=>{
  reset([ship("S"),ship("T"),ship("Z")]);deliveries=[delivery("t1","T","WD000001")];
  afterLock=(key)=>{if(key==="lastmile:t1"){deliveries.push(delivery("sNew","S","WD000001"));ships.find((s)=>s.id==="S")!.currentStatus="outForDelivery";}};
  const r=await call("POST /admin/lastmile/orders",{shipmentIds:["S","Z"],deliveryNo:"WD000001"});
  assert.equal(r.status,200,r.raw?.message);assert.deepEqual(r.data.skipped,["S"]);assert.equal(r.data.count,1);
  assert.equal(deliveries.filter((row)=>row.shipmentId==="S"&&row.deliveryNo==="WD000001").length,1,"没重复建");
 });
 check("9r) 扣货名单开关关着：建单、追加、改派都不查扣货要用的那几句（带客户号的运单那一句；第 19 轮 Codex 建议 6：原来只靠源码里那一行注释）",async()=>{
  // 带客户号的运单那一句：select / include 里拿了 order 就算（第 21 轮 Codex 可不改 5：原来只认 order.select.clientId 这一种写法）
  const finance2Read=()=>reads.some((r)=>r.model==="shipment"&&[r.args?.select?.order,r.args?.include?.order].some((v)=>v!==undefined&&v!==false));
  reset([ship("S1"),ship("S2")]);deliveries=[delivery("lm1","S1","WD000001")];
  let r=await call("POST /admin/lastmile/orders",{shipmentIds:["S2"]});assert.equal(r.status,200,r.raw?.message);assert.ok(!finance2Read(),"新建");
  r=await call("POST /admin/lastmile/orders",{shipmentIds:["S1"],moveFromDelivering:true,confirmedMoves:mv(["lm1","S1","WD000001"])});assert.equal(r.status,200,r.raw?.message);assert.ok(!finance2Read(),"改派");
  // 真的追加一次（第 20 轮 dsh 建议 4 / Codex 建议 4：原来两次都没带派送单号，没走追加）
  reset([ship("S1"),ship("S3")]);deliveries=[delivery("lm1","S1","WD000001")];
  r=await call("POST /admin/lastmile/orders",{shipmentIds:["S3"],deliveryNo:"WD000001"});assert.equal(r.status,200,r.raw?.message);assert.equal(r.data.count,1);assert.ok(!finance2Read(),"追加");
 });
 check("10) 真工作台本地冲突取消不发请求",async()=>{
  const ui=workspaceFixture([{...delivery("lm1","S1","WD000001"),trackingNo:"S1"}],[],[false]);
  await ui.choose();await ui.submit();assert.equal(ui.requests.length,0);assert.equal(ui.confirms.length,1);assert.match(ui.confirms[0],/S1（WD000001）/);
 });
 check("11) 真工作台确认改派、显示其他WD、成功提示改派/跳过计数",async()=>{
  const ui=workspaceFixture([{...delivery("lm1","S1","WD000001"),trackingNo:"S1"}], [{status:200,data:{deliveryNo:"WD000002",count:1,moved:1,skipped:["S2"]}}],[true]);
  await ui.choose();assert.match(ui.text(ui.render()),/在 WD000001 派送中/);await ui.submit();
  assert.equal(ui.requests.length,1);assert.equal(ui.requests[0].moveFromDelivering,true);assert.match(ui.toasts[0],/改派 1 票，跳过 1 票/);assert.equal(ui.reloads,1);
  assert.deepEqual(ui.requests[0].confirmedMoves,mv(["lm1","S1","WD000001"]),"交的是确认框里列的那几行（派送单行 id、哪票货、哪张派送单；两家审查第 15、16 轮）");
 });
 check("12) 真工作台并发409仅确认重试一次；取消保留选择；非冲突不重试",async()=>{
  for(const accept of [true,false]) {
   const ui=workspaceFixture([], [{status:409,message:"下面运单还在别的派送单里派送中：\nS1（WD000001）\n请确认改派后重试，未送达的货不要点签收。"},{status:200,data:{deliveryNo:"WD000002",count:1,moved:1,skipped:[]}}],[accept]);
   await ui.choose();await ui.submit();assert.equal(ui.requests.length,accept?2:1);assert.equal(ui.confirms.length,1);assert.equal(ui.requests[0].moveFromDelivering,false);
   if(accept){assert.equal(ui.requests[1].moveFromDelivering,true);assert.deepEqual(ui.requests[1].confirmedMoves,[],"老后台回话不带在途派送单：没得交（老后台本来就不认）");}else assert.match(ui.text(ui.render()),/本趟已选1/);
   assert.equal(ui.requests[0].confirmedMoves,undefined,"没点确认改派：不交");
  }
  // 老后台不带原因码：只认后台真的那两句改派原话（2026-12-30 没分柜不显示 -1 第二批 Codex 审查第 5、6 轮建议：原来话里有「派送中」就弹）
  const second="运单 S1 正在 WD000002 派送中，派送信息已变化，请重新确认改派。";
  const repeat=workspaceFixture([], [{status:409,message:"运单 S1 正在 WD000001 派送中，派送信息已变化，请重新确认改派。"},{status:409,message:second}],[true]);
  await repeat.choose();await repeat.submit();assert.equal(repeat.requests.length,2);assert.equal(repeat.confirms.length,1);assert.equal(repeat.toasts.at(-1),second);
  for(const error of [{status:409,message:"已分柜"},{status:500,message:"派送中服务失败"},{status:409,message:"运单 派送中转-A 现在不在泰国仓，不能派送"}]){
   const ui=workspaceFixture([], [error],[]);await ui.choose();await ui.submit();assert.equal(ui.requests.length,1);assert.equal(ui.confirms.length,0);
  }
 });
 check("13) 真工作台同WD追加无冲突标签/确认，SIGNED历史不提示改派",async()=>{
  const ui=workspaceFixture([{...delivery("lm1","S1","WD000001"),trackingNo:"S1"}], [{status:200,data:{deliveryNo:"WD000001",count:0,moved:0,skipped:["S1"]}}],[]);
  await ui.choose(true);assert.doesNotMatch(ui.text(ui.render()),/在 WD000001 派送中/);await ui.submit();assert.equal(ui.confirms.length,0);assert.equal(ui.requests[0].deliveryNo,"WD000001");assert.equal(ui.requests[0].moveFromDelivering,false);
  const signed=workspaceFixture([delivery("lm1","S1","WD000001","SIGNED")], [{status:200,data:{deliveryNo:"WD000002",count:1,moved:0,skipped:[]}}],[]);
  await signed.choose();await signed.submit();assert.equal(signed.confirms.length,0);assert.equal(signed.requests[0].moveFromDelivering,false);
 });
 check("14) 无效/跨公司运单整车回滚，非法改派标志400",async()=>{
  const foreign=ship("F");foreign.companyId="other";
  reset([ship("S1"),foreign]);deliveries=[delivery("lm1","S1","WD000001")];
  for(const invalid of ["MISSING","F"]) {
   const r=await call("POST /admin/lastmile/orders",{shipmentIds:["S1",invalid],moveFromDelivering:true,confirmedMoves:mv(["lm1","S1","WD000001"])});assert.equal(r.status,404);assert.deepEqual(deliveries.map(r=>r.id),["lm1"]);assert.equal(logs.length,0);
  }
  const r=await call("POST /admin/lastmile/orders",{shipmentIds:["S1"],moveFromDelivering:"true"});assert.equal(r.status,400);
 });
 check("15) 混选留货父单与另一家子单：所有祖先同层id排序，不误派祖先",async()=>{
  reset([ship("zP",3),ship("aQ",0),ship("C",2,"aQ"),ship("D",2,"zP")]);
  const r=await call("POST /admin/lastmile/orders",{shipmentIds:["zP","C"]});assert.equal(r.status,200);
  const firstLocks=[...new Set(locks.filter(key=>key.startsWith("shipment:")))];
  assert.deepEqual(firstLocks,["shipment:C","shipment:aQ","shipment:zP"]);
  assert.deepEqual(deliveries.map(r=>r.shipmentId).sort(),["C","zP"]);assert.equal(logs.length,2);
 });
 check("16) 真路由+service跨页过滤：第一页500空父单仍读取第二页",async()=>{
  const rows:Row[]=[];
  for(let i=0;i<500;i++){const id=`P${String(i).padStart(3,"0")}`;rows.push(ship(id,0));const c=ship(`C${i}`,1,id);c.currentStatus="created";rows.push(c);}
  rows.push(ship("stock",3),ship("legacy",0),ship("child-zero",0,"P000"));reset(rows);
  const pages:string[]=[];
  const api=loadWebModule("apps/web/src/services/business-api.ts",async(input:any)=>{
   const url=new URL(String(input));assert.equal(url.pathname,"/staff/shipments");pages.push(url.searchParams.get("page")!);
   const r=await call("GET /staff/shipments",{},Object.fromEntries(url.searchParams));return new Response(JSON.stringify(r.raw),{status:r.status});
  });
  const result=await api.fetchLastmileShipments();assert.deepEqual(pages,["1","2"]);assert.deepEqual(Array.from(result,(r:any)=>r.id),["stock","legacy","child-zero"]);assert.deepEqual(Array.from(result,(r:any)=>r.packageCount),[3,0,0]);
 });
 check("17) 改派后旧行的签收/删除均404，不碰新WD及子父状态",async()=>{
  reset([ship("P",0),ship("C",2,"P")]);deliveries=[delivery("old","C","WD000001")];
  const moved=await call("POST /admin/lastmile/orders",{shipmentIds:["C"],moveFromDelivering:true,confirmedMoves:mv(["old","C","WD000001"])});assert.equal(moved.status,200);
  const snapshot=copy({ships,deliveries,logs});
  const signed=await call("POST /admin/lastmile/status",{id:"old",status:"SIGNED",signImageBase64:PNG});assert.equal(signed.status,404);
  const deleted=await call("DELETE /admin/lastmile/orders",{}, {id:"old"});assert.equal(deleted.status,404);
  assert.deepEqual({ships,deliveries,logs},snapshot);
 });
 check("18) 删除改派后的新行：子单父单均回到仓库，轨迹只再增删除一条",async()=>{
  reset([ship("P",0),ship("C",2,"P")]);deliveries=[delivery("old","C","WD000001")];
  const moved=await call("POST /admin/lastmile/orders",{shipmentIds:["C"],moveFromDelivering:true,confirmedMoves:mv(["old","C","WD000001"])});assert.equal(moved.status,200);
  assert.ok(ships.every(s=>s.currentStatus==="outForDelivery"));
  const deleted=await call("DELETE /admin/lastmile/orders",{}, {id:deliveries[0].id});assert.equal(deleted.status,200);assert.equal(deleted.data.reverted,true);
  assert.equal(deliveries.length,0);assert.equal(logs.length,2);assert.ok(ships.every(s=>s.currentStatus==="inWarehouseTH"));assert.match(logs[1].remark,/删除派送单/);
 });
 check("19) 删除已签收旧历史，新WD仍DELIVERING则不退回货物",async()=>{
  reset([ship("S1")]);deliveries=[delivery("signed","S1","WD000000","SIGNED"),delivery("old","S1","WD000001")];
  const moved=await call("POST /admin/lastmile/orders",{shipmentIds:["S1"],moveFromDelivering:true,confirmedMoves:mv(["old","S1","WD000001"])});assert.equal(moved.status,200);
  const deleted=await call("DELETE /admin/lastmile/orders",{}, {id:"signed"});assert.equal(deleted.status,200);assert.equal(deleted.data.reverted,false);
  assert.equal(deliveries.length,1);assert.equal(deliveries[0].deliveryNo,"WD000002");assert.equal(ships[0].currentStatus,"outForDelivery");assert.equal(logs.length,1);
 });
 check("20) 第二票不合法：逐票先核、核过才写，一行没动（2027-01-01 第 24 轮：原来先删了 A 的旧行、建了新行再报错回滚）；写到一半出错（第二票建行撞上同一张单里已经有的一行）整车回滚旧行 / 状态 / 轨迹",async()=>{
  reset([ship("A"),ship("Z",0),ship("Z-1",2,"Z")]);deliveries=[delivery("old","A","WD000001")];writes.length=0;
  let snapshot=copy({ships,deliveries,logs});
  let result=await call("POST /admin/lastmile/orders",{shipmentIds:["A","Z"],moveFromDelivering:true,confirmedMoves:mv(["old","A","WD000001"])});assert.equal(result.status,409);assert.match(result.raw.message,/已分柜/);
  assert.deepEqual([writes,attempts],[[],[]]);assert.deepEqual({ships,deliveries,logs},snapshot);
  // 写到一半出错：读完「已经在这张单里的」那一下，别人把 B 加进了新单 —— 第二遍写 A（删旧建新、改状态、写轨迹）以后建 B 撞上唯一约束，整车撤回
  reset([ship("A"),ship("B")]);deliveries=[delivery("old","A","WD000001")];
  snapshot=copy({ships,deliveries,logs});
  afterRead=(model,args)=>{if(model==="adminLastmileOrder"&&args?.where?.deliveryNo==="WD000002"&&args?.where?.shipmentId?.in&&!deliveries.some((row)=>row.id==="dup"))deliveries.push(delivery("dup","B","WD000002"));};
  result=await call("POST /admin/lastmile/orders",{shipmentIds:["A","B"],moveFromDelivering:true,confirmedMoves:mv(["old","A","WD000001"])});
  assert.equal(result.status,409,result.raw?.message);assert.equal(result.data.reason,"CONFLICT");
  assert.deepEqual(writes,["delete:old","create:A"],"写到一半");assert.deepEqual(attempts,["shipment.update:A","statusLog:A"]);
  assert.deepEqual({ships,deliveries,logs},snapshot,"整车撤回");
  // 发的号也跟着撤回（第 24 轮 Codex 建议 5：夹具原来不撤回发号，马上再点一次拿到的是 WD000003；真库里 number_sequences 那一行跟着事务撤回）。
  // 中途塞进去的那一行在夹具里也跟着撤了，再点一次照常建成，还是 WD000002
  afterRead=()=>{};
  result=await call("POST /admin/lastmile/orders",{shipmentIds:["A","B"],moveFromDelivering:true,confirmedMoves:mv(["old","A","WD000001"])});
  assert.equal(result.status,200,result.raw?.message);assert.equal(result.data.deliveryNo,"WD000002");
  assert.deepEqual(deliveries.map((row)=>[row.shipmentId,row.deliveryNo]),[["A","WD000002"],["B","WD000002"]]);
 });
 check("21) 混入其他公司运单：404整车不写，不移动其他公司旧WD",async()=>{
  reset([ship("A"),{...ship("FOREIGN"),companyId:"other"}]);deliveries=[delivery("old","A","WD000001"),{...delivery("secret","FOREIGN","WDSECRET"),companyId:"other"}];writes.length=0;
  const snapshot=copy({ships,deliveries,logs});
  const result=await call("POST /admin/lastmile/orders",{shipmentIds:["A","FOREIGN"],moveFromDelivering:true,confirmedMoves:mv(["old","A","WD000001"])});assert.equal(result.status,404);
  assert.deepEqual(writes,[]);assert.deepEqual({ships,deliveries,logs},snapshot);assert.doesNotMatch(result.raw.message,/WDSECRET/);
 });
 check("22) 同WD已SIGNED历史保留跳过；非boolean改派标志400",async()=>{
  reset([ship("S1")]);ships[0].currentStatus="delivered";deliveries=[{...delivery("signed","S1","WD000001","SIGNED"),signImageBase64:"proof"}];
  const snapshot=copy({ships,deliveries,logs});
  // 2026-10-18（全系统审查 B-P2-1）：这车已经全部签收，追加一律 409（原来同一票回「跳过」）；两种都不写，签收历史和凭证原样
  const skipped=await call("POST /admin/lastmile/orders",{shipmentIds:["S1"],deliveryNo:"WD000001",moveFromDelivering:true});assert.equal(skipped.status,409);assert.match(skipped.raw.message,/已经全部签收/);assert.deepEqual({ships,deliveries,logs},snapshot);
  const invalid=await call("POST /admin/lastmile/orders",{shipmentIds:["S1"],moveFromDelivering:"true"});assert.equal(invalid.status,400);assert.deepEqual({ships,deliveries,logs},snapshot);
 });

 check("23) 删除派送单时这票货另有已签收单：保持已签收，不退回已到仓",async()=>{
  /* 生产实测 3 票（GZ260702122-1/WD000363、YW0001379-1/WD000359、GZ260800490-1/WD000476）
     卡在「运单说在泰国仓、却挂着一张已签收派送单」。删单那条路原来只看有没有别的「派送中」单，
     没看「已签收」，于是把有签收记录的货退回了仓库。 */
  reset([ship("P",0),ship("C",2,"P")]);
  for(const row of ships) row.currentStatus="outForDelivery";
  deliveries=[{...delivery("signed","C","WD000363","SIGNED"),signImageBase64:"proof"},delivery("cur","C","WD000647")];
  const deleted=await call("DELETE /admin/lastmile/orders",{}, {id:"cur"});
  assert.equal(deleted.status,200);assert.equal(deleted.data.reverted,true);
  assert.match(deleted.data.message,/WD000363/);assert.match(deleted.data.message,/已经签收/);
  // 签收单和凭证一个字都不许动
  assert.deepEqual(deliveries.map(r=>r.id),["signed"]);assert.equal(deliveries[0].signImageBase64,"proof");
  assert.equal(ships.find(r=>r.id==="C")!.currentStatus,"delivered");
  assert.equal(logs.length,1);assert.equal(logs[0].fromStatus,"outForDelivery");assert.equal(logs[0].toStatus,"delivered");
  assert.match(logs[0].remark,/WD000647/);assert.match(logs[0].remark,/WD000363/);
  // 父单按全部子单推算：唯一子单已签收，父单不能留在「派送中」
  assert.equal(ships.find(r=>r.id==="P")!.currentStatus,"delivered");
 });
 check("23b) 没有已签收单时照旧退回已到仓（别把上面那条改成一刀切）",async()=>{
  reset([ship("S1")]);ships[0].currentStatus="outForDelivery";
  deliveries=[delivery("cur","S1","WD000647")];
  const deleted=await call("DELETE /admin/lastmile/orders",{}, {id:"cur"});
  assert.equal(deleted.status,200);assert.equal(deleted.data.reverted,true);assert.equal(deleted.data.message,undefined);
  assert.equal(ships[0].currentStatus,"inWarehouseTH");assert.equal(logs.length,1);assert.equal(logs[0].toStatus,"inWarehouseTH");
 });

 check("24) 撤销误签收：单子回派送中、运单回派送中、签收图保留、轨迹写撤销、父单跟着推算",async()=>{
  reset([ship("P",0),ship("C",2,"P")]);
  for(const row of ships) row.currentStatus="delivered";
  deliveries=[{...delivery("lm1","C","WD000001","SIGNED"),signImageBase64:"proof"}];
  locks.length=0;
  const r=await call("POST /admin/lastmile/unsign",{id:"lm1"},{},ADMIN);
  assert.equal(r.status,200);assert.equal(r.data.deliveryNo,"WD000001");assert.equal(r.data.trackingNo,"C");
  assert.match(r.data.message,/撤销/);
  assert.equal(deliveries[0].status,"DELIVERING","派送单没退回派送中");
  assert.equal(deliveries[0].signImageBase64,"proof","签收图被删了——点错签收不等于要销毁证据");
  assert.equal(ships.find(x=>x.id==="C")!.currentStatus,"outForDelivery");
  assert.equal(logs.length,1);assert.equal(logs[0].fromStatus,"delivered");assert.equal(logs[0].toStatus,"outForDelivery");
  assert.match(logs[0].remark,/撤销误签收（WD000001）/);
  assert.equal(logs[0].operatorRole,"admin","轨迹上要留是谁撤的");
  // 唯一子单回到派送中，父单必须跟着回派送中，不能留在已签收
  assert.equal(ships.find(x=>x.id==="P")!.currentStatus,"outForDelivery");
  // 锁序跟签收/删除一致：派送单 → 运单 → 父单
  assert.deepEqual(locks.filter(k=>k.startsWith("lastmile:")||k.startsWith("shipment:")),["lastmile:lm1","shipment:C","shipment:P"],locks.join(" -> "));
 });
 check("25) 撤销的三道闸：不是已签收 / 运单已退回仓库 / 货还在别的派送中单里 —— 都 409 且一个字不写",async()=>{
  // ① 单子本来就是派送中
  reset([ship("S1")]);ships[0].currentStatus="outForDelivery";deliveries=[delivery("lm1","S1","WD000001")];
  let snapshot=copy({ships,deliveries,logs});
  let r=await call("POST /admin/lastmile/unsign",{id:"lm1"},{},ADMIN);
  assert.equal(r.status,409);assert.match(r.raw.message,/不是「已签收」/);assert.deepEqual({ships,deliveries,logs},snapshot);

  // ② 单子说已签收，可运单已经退回仓库了（生产里卡住的那 3 票就是这样）—— 不许凭空改成派送中
  reset([ship("S1")]);ships[0].currentStatus="inWarehouseTH";
  deliveries=[{...delivery("lm1","S1","WD000001","SIGNED"),signImageBase64:"proof"}];
  snapshot=copy({ships,deliveries,logs});
  r=await call("POST /admin/lastmile/unsign",{id:"lm1"},{},ADMIN);
  assert.equal(r.status,409);assert.match(r.raw.message,/inWarehouseTH/);assert.deepEqual({ships,deliveries,logs},snapshot);

  // ③ 这票货还挂在另一张「派送中」的单里 —— 撤了就会有两张派送中
  reset([ship("S1")]);ships[0].currentStatus="delivered";
  deliveries=[{...delivery("lm1","S1","WD000001","SIGNED"),signImageBase64:"proof"},delivery("lm2","S1","WD000002")];
  snapshot=copy({ships,deliveries,logs});
  r=await call("POST /admin/lastmile/unsign",{id:"lm2X"},{},ADMIN);
  assert.equal(r.status,404,"不存在的 id 应该 404");
  r=await call("POST /admin/lastmile/unsign",{id:"lm1"},{},ADMIN);
  assert.equal(r.status,409);assert.match(r.raw.message,/WD000002/);assert.deepEqual({ships,deliveries,logs},snapshot);
 });
 check("26) 撤销只给管理员：员工 403；别家公司的单 404；都不许动数据",async()=>{
  reset([ship("S1")]);ships[0].currentStatus="delivered";
  deliveries=[{...delivery("lm1","S1","WD000001","SIGNED"),signImageBase64:"proof"}];
  const snapshot=copy({ships,deliveries,logs});
  const staff=await call("POST /admin/lastmile/unsign",{id:"lm1"});
  assert.equal(staff.status,403,`员工不该能撤销（拿到 ${staff.status}）`);
  assert.deepEqual({ships,deliveries,logs},snapshot);
  const foreign=await call("POST /admin/lastmile/unsign",{id:"lm1"},{},{...ADMIN,companyId:"other"});
  assert.equal(foreign.status,404,"别家公司的单应该当不存在");
  assert.deepEqual({ships,deliveries,logs},snapshot);
  const noId=await call("POST /admin/lastmile/unsign",{},{},ADMIN);
  assert.equal(noId.status,400);
 });
 check("27) 真工作台：管理端才有「撤销签收」按钮，点了弹确认，取消不发请求",async()=>{
  const signed=[{...delivery("lm1","S1","WD000001","SIGNED"),trackingNo:"S1"}];
  // 员工端（canUnsign 不传）：按钮不该出现
  const staffUi=workspaceFixture(signed,[],[]);
  assert.equal(staffUi.findButton("撤销签收"),undefined,"员工端不该看到撤销签收");
  assert.ok(staffUi.findButton("删除"),"卡片根本没渲染出来，这条用例等于没测");
  // 管理端：按钮在；点了先弹确认，选取消就不发请求
  const cancel=workspaceFixture(signed,[],[false],true);
  assert.ok(cancel.findButton("撤销签收"),"管理端看不到撤销签收按钮");
  // 已签收的单不该再出现「上传签收」
  assert.equal(cancel.findButton("上传签收"),undefined,"已签收的单还显示上传签收");
  await cancel.clickUnsign();
  assert.equal(cancel.requests.length,0,"取消了还是发了请求");
  assert.equal(cancel.confirms.length,1);assert.match(cancel.confirms[0],/撤销/);
  // 确认之后才发请求，并把后端那句话原样提给员工看
  const accept=workspaceFixture(signed,[{status:200,data:{message:"已撤销 WD000001 里 S1 的签收"}}],[true],true);
  await accept.clickUnsign();
  assert.equal(accept.requests.length,1);assert.equal(accept.requests[0].id,"lm1");
  assert.equal(accept.toasts.at(-1),"已撤销 WD000001 里 S1 的签收");assert.equal(accept.reloads,1);
 });

 /* 2026-10-23 安全审查 S3 复核：上传签收时照片读不出来（空文件 / 读图出错 / 读图中途被中止 / 读出来是空的 / 浏览器当场拒绝读）当场提示、不发请求；
    原来读图出错一声不吭，空文件发过去被后端挡成「签收要上传签收照片」（员工明明选了图）。读到照片照常发、照常提示已签收。 */
 check("29) 上传签收：照片读不出来当场提示、不发请求；读到了照常签收",async()=>{
  const rows=[{...delivery("lm1","S1","WD000001","DELIVERING"),trackingNo:"S1"}];
  const fakeReader=(mode:string)=>class{result:string|null=null;onload:any;onerror:any;onabort:any;constructor(){if(mode==="ctor")throw new Error("no FileReader");}
    readAsDataURL(){if(mode==="throw")throw new Error("InvalidStateError");setImmediate(()=>{if(mode==="error")this.onerror?.();else if(mode==="abort")this.onabort?.();else{this.result=mode==="blank"?"data:image/jpeg;base64,":"data:image/jpeg;base64,/9j/AAAA";this.onload?.();}});}};
  for(const mode of ["empty","error","abort","blank","throw","ctor","ok"]){
   // 读不出照片的那几种不给后端回话：真发了请求，夹具会当场报「Unexpected request」
   const ui=workspaceFixture(rows,mode==="ok"?[{status:200,data:{}}]:[],[],false,{FileReader:fakeReader(mode)});
   await ui.pickSignFile({size:mode==="empty"?0:10,name:"a.jpg"});
   const sent=ui.requests;
   if(mode==="ok"){
    assert.deepEqual(sent,[{id:"lm1",status:"SIGNED",signImageBase64:"/9j/AAAA"}],`提示：${JSON.stringify(ui.toasts)}`);
    assert.equal(ui.toasts.at(-1),"该票运单已签收");assert.equal(ui.reloads,1);
   }else{
    assert.equal(sent.length,0,`${mode}：读不出照片还发了请求`);
    assert.match(ui.toasts.at(-1)??"",/照片读不出来/,`${mode}：没有提示`);assert.equal(ui.reloads,0);
    // 读不出来也得把按钮放开，不然员工卡在「处理中」再也点不了（第 32 项起读图一开始就锁按钮）
    assert.equal(ui.findButton("上传签收")?.props.disabled,false,`${mode}：读不出照片后上传签收按钮没放开`);
   }
  }
 });

 /* dsh 第 3 轮：A 票的照片读图失败回来得晚，员工这时已经点了 B 票的「上传签收」——
    失败只许清 A 自己，不许把 B 的签收目标清掉（清掉了 B 选完照片什么都不发）。 */
 check("30) A 票读图失败回来得晚、员工已点了 B 票：B 照常签收",async()=>{
  const rows=[{...delivery("lm1","S1","WD000001","DELIVERING"),trackingNo:"S1"},{...delivery("lm2","S2","WD000002","DELIVERING"),trackingNo:"S2"}];
  const pendingA:{fail?:()=>void}={};
  const Reader=class{result:string|null=null;onload:any;onerror:any;onabort:any;
    readAsDataURL(file:Row){if(file.name==="a.jpg"){pendingA.fail=()=>this.onerror?.();return;}setImmediate(()=>{this.result="data:image/jpeg;base64,/9j/AAAA";this.onload?.();});}};
  const ui=workspaceFixture(rows,[{status:200,data:{}}],[],false,{FileReader:Reader});
  ui.clickSign(0);await ui.chooseFile({size:10,name:"a.jpg"});
  assert.ok(pendingA.fail,"A 票没开始读图");
  ui.clickSign(1);
  pendingA.fail!();
  // 2026-12-24 起读图先过压图那一步（Promise），失败提示晚一拍才出来
  for(let i=0;i<5;i++)await new Promise<void>(resolve=>setImmediate(resolve));
  assert.match(ui.toasts.at(-1)??"",/照片读不出来/);
  await ui.chooseFile({size:10,name:"b.jpg"});
  assert.deepEqual(ui.requests,[{id:"lm2",status:"SIGNED",signImageBase64:"/9j/AAAA"}],`B 没签上：${JSON.stringify(ui.toasts)}`);
 });

 /* dsh 第 4 轮：A 票照片读完、签收请求回来（成功 / 失败）时，员工已经点了 B 票 ——
    A 收尾只许清 A 自己；A 的请求发的必须是 A 的单号，不能被换成 B。 */
 check("31) A 票签收回来得晚（成功 / 后端报错）、员工已点了 B 票：A 发的是 A、B 照常签收",async()=>{
  const rows=[{...delivery("lm1","S1","WD000001","DELIVERING"),trackingNo:"S1"},{...delivery("lm2","S2","WD000002","DELIVERING"),trackingNo:"S2"}];
  for(const aReply of [{status:200,data:{}},{status:400,message:"签收照片不对"}]){
   const pendingA:{load?:()=>void}={};
   const Reader=class{result:string|null=null;onload:any;onerror:any;onabort:any;
     readAsDataURL(file:Row){this.result="data:image/jpeg;base64,/9j/AAAA";if(file.name==="a.jpg"){pendingA.load=()=>this.onload?.();return;}setImmediate(()=>this.onload?.());}};
   const ui=workspaceFixture(rows,[aReply,{status:200,data:{}}],[],false,{FileReader:Reader});
   ui.clickSign(0);await ui.chooseFile({size:10,name:"a.jpg"});
   assert.ok(pendingA.load,"A 票没开始读图");
   ui.clickSign(1);
   pendingA.load!();
   for(let i=0;i<5;i++)await new Promise<void>(resolve=>setImmediate(resolve));
   await ui.chooseFile({size:10,name:"b.jpg"});
   assert.deepEqual(ui.requests.map((r:Row)=>r.id),["lm1","lm2"],`A 回 ${aReply.status}：发出去的单号不对 ${JSON.stringify(ui.requests.map((r:Row)=>r.id))}，提示 ${JSON.stringify(ui.toasts)}`);
  }
 });

 /* dsh 第 5 轮：照片还在读的那一会儿，上传签收 / 撤销签收按钮就得锁住（原来读完图才锁，
    读图期间还能再点一次同一票，第二次选的照片会被第一次的收尾悄悄清掉）；签完放开。 */
 check("32) 照片一开始读就锁住上传签收 / 撤销签收按钮，签完（成功或后端报错）才放开",async()=>{
  // 两张派送中的（两个「上传签收」）+ 一张已签收的（管理端看得到「撤销签收」）
  const rows=[{...delivery("lm1","S1","WD000001","DELIVERING"),trackingNo:"S1"},{...delivery("lm2","S2","WD000002","DELIVERING"),trackingNo:"S2"},{...delivery("lm3","S1","WD000003","SIGNED"),trackingNo:"S1"}];
  for(const reply of [{status:200,data:{}},{status:400,message:"签收照片不对"}]){
   const pendingA:{load?:()=>void}={};
   const Reader=class{result:string|null=null;onload:any;onerror:any;onabort:any;
     readAsDataURL(){this.result="data:image/jpeg;base64,/9j/AAAA";pendingA.load=()=>this.onload?.();}};
   const ui=workspaceFixture(rows,[reply],[],true,{FileReader:Reader});
   const buttons=(label:string)=>{const all:any[]=[];const walk=(t:any):void=>{if(Array.isArray(t))return t.forEach(walk);if(!t||typeof t!=="object")return;if(typeof t.type==="function")return walk(t.type(t.props));if(t.type==="button"&&ui.text(t).includes(label))all.push(t);walk(t.props?.children);};walk(ui.render());return all;};
   assert.equal(buttons("上传签收").length,2);
   assert.equal(buttons("撤销签收").length,1,"已签收那张没渲染出「撤销签收」，这一项等于没测");
   const all=()=>[...buttons("上传签收"),...buttons("撤销签收")];
   assert.ok(all().every(b=>!b.props.disabled),"还没选照片按钮就锁了");
   ui.clickSign(0);await ui.chooseFile({size:10,name:"a.jpg"});
   assert.ok(pendingA.load,"没开始读图");
   assert.ok(all().every(b=>b.props.disabled),"照片还在读，上传签收 / 撤销签收按钮没锁");
   pendingA.load!();
   for(let i=0;i<5;i++)await new Promise<void>(resolve=>setImmediate(resolve));
   assert.deepEqual(ui.requests.map((r:Row)=>r.id),["lm1"]);
   assert.ok(all().every(b=>!b.props.disabled),`后端回 ${reply.status} 之后按钮没放开`);
  }
 });

 /* 整柜不进尾端派送候选（老板 2026-09-23：「排除，整柜的尾端单独在页面里弄」）。
    ⚠️ 上面那些假运单的 containerItems 都是空的，所以整柜排除那条在它们身上**等于没测**
    （2026-09-23 第 2 轮复核点名要补的）。这里专门造一张「装在整柜里」的单，
    证明 /staff/shipments 的候选真的把它筛掉了 —— 尾端派送的候选走的就是这个接口。 */
 /* 2026-12-24 签收图多张（Codex 审查第 1 轮）：撤销签收后重新签收，原来留着的图都还在 —— 第一张是换掉原来的第一张，
    这次最多能选「5 − 现有 + 1」张；选多了整批不传、说清楚；补传回来「一模一样」的照实说没重复存。 */
 check("36) 撤销签收后重新签收：最多能选几张按留着的图算，选多了整批不传；补传重复的照实说",async()=>{
  const row={...delivery("lm1","S1","WD000001","DELIVERING"),trackingNo:"S1",hasSignImage:true,signPhotoCount:4};
  const Reader=class{result:string|null=null;onload:any;onerror:any;onabort:any;readAsDataURL(file:Row){this.result=`data:image/jpeg;base64,${file.b64}`;setImmediate(()=>this.onload?.());}};
  const ui=workspaceFixture([row],[{status:200,data:{}},{status:200,data:{count:5,duplicate:true}}],[],false,{FileReader:Reader});
  ui.clickSign(0);await ui.chooseFiles([{size:10,name:"a.jpg",b64:"QUFB"},{size:10,name:"b.jpg",b64:"QkJC"},{size:10,name:"c.jpg",b64:"Q0ND"}]);
  assert.equal(ui.requests.length,0,`选多了还发了请求：${JSON.stringify(ui.requests)}`);
  assert.match(ui.toasts.at(-1)??"",/撤销签收前的 4 张签收图都还在，这次最多选 2 张/,`提示不对：${ui.toasts.at(-1)}`);
  ui.clickSign(0);await ui.chooseFiles([{size:10,name:"a.jpg",b64:"QUFB"},{size:10,name:"b.jpg",b64:"QkJC"}]);
  assert.deepEqual(ui.requests,[{id:"lm1",status:"SIGNED",signImageBase64:"QUFB"},{id:"lm1",imageBase64:"QkJC"}],`发出去的不对：${JSON.stringify(ui.toasts)}`);
  assert.match(ui.toasts.at(-1)??"",/该票运单已签收，传了 1 张签收图（有 1 张跟已经传的一模一样，没重复存）/,`提示不对：${ui.toasts.at(-1)}`);
 });

 check("28) 装在整柜里的运单，不出现在尾端派送候选里", async () => {
  const normal=ship("NORMAL1");const inFcl=ship("INFCL1");
  (inFcl as any).containerItems=[{container:{isFcl:true}}];
  reset([normal,inFcl]);
  const r=await call("GET /staff/shipments",{},{all:"1",status:"inWarehouseTH",pageSize:"500"});
  assert.equal(r.status,200);
  const nos=(r.data?.items??[]).map((x:any)=>x.trackingNo);
  assert.ok(nos.includes("NORMAL1"),`普通单该在候选里，实际拿到 ${JSON.stringify(nos)}`);
  assert.ok(!nos.includes("INFCL1"),`整柜的单不该出现在尾端派送候选里，实际拿到 ${JSON.stringify(nos)}`);
 });

 let failures=0;for(const [name,fn] of cases){try{await fn();console.log("PASS "+name);}catch(e){failures++;console.log("FAIL "+name+"\n"+(e instanceof Error?e.stack:e));}}
console.log(`CHECKS ${cases.length}; FAILURES ${failures}`);if(failures)process.exitCode=1;
}
main().catch(e=>{console.error(e);process.exitCode=1;});
