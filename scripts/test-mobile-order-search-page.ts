/** Real home/list components + real orders-data, deterministic React/timer/network doubles; no server. */
import assert from "node:assert/strict";
import fs from "node:fs";
import ts from "typescript";
import { dictionary } from "../apps/web/src/app/m/i18n";
import { MobileApiError } from "../apps/web/src/app/m/mobile-api";
import { classifyStatusGroup } from "../packages/shared-types/shipment-status";
type Row=Record<string,any>;
type Node={type:any;props:Row;key?:string};
let hooks:any[]=[],index=0,effects:Array<()=>void>=[],tree:Node,language:"th"|"en"="en";
const react={
  useState(initial:any){const i=index++; if(!(i in hooks)) hooks[i]={value:typeof initial === "function"?initial():initial};return [hooks[i].value,(v:any)=>{hooks[i].value=typeof v === "function"?v(hooks[i].value):v;}];},
  useRef(initial:any){const i=index++;return hooks[i]??={current:initial};},
  useEffect(fn:()=>any,deps:any[]){const i=index++,old=hooks[i];if(!old || deps.some((v,j)=>!Object.is(v,old.deps[j]))){hooks[i]={deps};effects.push(()=>{old?.cleanup?.();hooks[i].cleanup=fn();});}},
  useLayoutEffect(fn:()=>any,deps:any[]){react.useEffect(fn,deps);},Suspense:"Suspense",
};
const jsx=(type:any,props:Row,key?:string)=>{if(props?.ref) props.ref.current={};return {type,props,key};};
function load(file:string, imports:Row, extra=""){
  const source=fs.readFileSync(file,"utf8");
  const compiled=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true}}).outputText;
  const mod={exports:{} as any};
  new Function("exports","require","module",compiled+extra)(mod.exports,(name:string)=>{
    if(name in imports)return imports[name];if(name.endsWith(".css"))return new Proxy({},{get:(_,k)=>k});throw Error(`Unexpected import ${name}`);
  },mod);return mod.exports;
}
let list:Row={query:"",source:"",filter:"all",warehouse:"",scroll:0},cache:Row,homeQuery="",incoming="",path="";
const emptyOrdersCache=(key:string)=>({key,items:[],page:0,total:0,error:false});
cache=emptyOrdersCache("");
const setList=(v:any)=>{list=typeof v === "function"?v(list):v;};
const setCache=(v:any)=>{cache=typeof v === "function"?v(cache):v;};
let timers=new Map<number,()=>void>(),clock=0,observer:(()=>void)|undefined;
globalThis.window={setTimeout:(fn:()=>void)=>{timers.set(++clock,fn);return clock;},clearTimeout:(id:number)=>timers.delete(id),scrollTo:()=>{},scrollY:31} as any;
globalThis.requestAnimationFrame=(fn:any)=>{fn();return 1;};globalThis.cancelAnimationFrame=()=>{};
globalThis.IntersectionObserver=class{constructor(cb:any){observer=()=>cb([{isIntersecting:true}]);}observe(){}disconnect(){observer=undefined;}} as any;
const calls:Row[]=[];
let hold="",pending:Row={},capability=true,sortCapability=true;
const data=Array.from({length:61},(_,i)=>({id:String(i),trackingNo:`DHQAC${10001+i}`,itemName:"Cargo",packageCount:1,packageUnit:"box",transportMode:"land",currentStatus:i===0?"delivered":"departed",statusGroup:i===0?"delivered":"transit",updatedAt:"2026-01-01T00:00:00Z",warehouseId:"wh_yiwu_01",shipDate:i===2?"2026-02-31":"2026-12-05"}));
const api=async(path:string,init:RequestInit)=>{
 const params=new URL(path,"http://local").searchParams;const q=params.get("search")??"";const page=Number(params.get("page"));
 calls.push({q,page,params,signal:init.signal});
 if(hold && q===hold)await new Promise<void>(resolve=>{pending[q]=resolve;});
 const all=q?data.filter(r=>r.trackingNo.toLowerCase().includes(q.toLowerCase()) || ("SFQAC"+r.trackingNo.slice(-5)).includes(q)):data;
 const size=Number(params.get("pageSize"));let rows=all.slice((page-1)*size,page*size);
 if(params.has("statusGroup"))rows=rows.filter(r=>r.statusGroup===params.get("statusGroup"));
 if(params.has("warehouseId"))rows=rows.filter(r=>r.warehouseId===params.get("warehouseId"));
 // Like the real API (2026-12-10): a request with sort=arrival is answered with appliedSort, which the list requires.
 return {items:rows,total:all.length,page,pageSize:size,supportsFuzzySearch:capability,...(params.get("sort")==="arrival"&&sortCapability?{appliedSort:"arrival"}:{})};
};
const ordersData=load("apps/web/src/app/m/orders-data.ts",{"./mobile-api":{requestMobileApi:api,MobileApiError},"../../../../../packages/shared-types/shipment-status":{classifyStatusGroup}});
const common={react,"react/jsx-runtime":{jsx,jsxs:jsx,Fragment:"Fragment"},"next/link":{__esModule:true,default:"Link"}};
const lang={useLanguage:()=>({language,t:(k:keyof typeof dictionary.en)=>dictionary[language][k]})};
// Round 82 follow-up: the list restores its place through the shell (restorePageScroll), which scrolls when no slide runs.
const listModule=load("apps/web/src/app/m/orders/page.tsx",{...common,"next/navigation":{useSearchParams:()=>new URLSearchParams(incoming?{q:incoming}:{})},"../demo-state":{useDemoState:()=>({list,setList})},"../language-provider":lang,"../orders-data":ordersData,"../orders-state":{emptyOrdersCache,useOrdersState:()=>({cache,setCache})},"../mobile-shell":{restorePageScroll:(y:number)=>(globalThis as any).window.scrollTo(0,y)},"../prealert-data":{warehouses:["wh_yiwu_01","wh_shenzhen_01"],warehouseKeys:{wh_yiwu_01:"warehouseYiwu",wh_shenzhen_01:"warehouseShenzhen"}}},"\nexports.Orders=Orders;");
// Round 82 follow-up: home's search goes through the shell's forward slide, which still just calls router.push (stubbed to run it at once).
const homeModule=load("apps/web/src/app/m/page.tsx",{...common,"./mobile-shell":{navigateWithTransition:(_kind:string,go:()=>void)=>go()},"next/navigation":{useRouter:()=>({push:(p:string)=>{path=p;}})},"./language-provider":lang,"./home-query-provider":{useHomeQuery:()=>({query:homeQuery,setQuery:(q:string)=>{homeQuery=q;}})},"./demo-state":{useDemoState:()=>({setList})},"./recent-orders":{RecentOrders:"RecentOrders"},"./push-ui":{PushPromptCard:"PushPromptCard"},"./home-banner":{HomeBanner:"HomeBanner"},"./customer-session":{readCustomerSession:()=>({userId:"one"})},"./services":{mobileServices:[]},"./home-art":{FreightArt:"Art",ServiceIcon:"Icon"}});
let component=listModule.Orders;
function render(){index=0;tree=component();const todo=effects;effects=[];todo.forEach(fn=>fn());}
async function settle(){for(let i=0;i<12;i++){await Promise.resolve();render();}}
async function tick(){const todo=[...timers.values()];timers.clear();todo.forEach(fn=>fn());await settle();}
function unmount(){hooks.forEach(h=>h?.cleanup?.());hooks=[];effects=[];observer=undefined;}
function find(type:string,root:any=tree):Node[]{if(root==null||typeof root!=="object")return [];if(Array.isArray(root))return root.flatMap(n=>find(type,n));return [...(root.type===type?[root]:[]),...find(type,root.props?.children??null)];}
function text(root:any=tree):string{if(root==null||typeof root ==="boolean")return "";if(typeof root!=="object")return String(root);if(Array.isArray(root))return root.map(text).join("");return text(root.props?.children??null);}
const cards=()=>find("Link").filter(n=>n.props.href.startsWith("/m/orders/"));
async function change(q:string){find("input")[0].props.onChange({target:{value:q}});render();await settle();}
async function main(){
 assert.equal(dictionary.th.searchMinimum,"กรอกอย่างน้อย 4 ตัวอักษร");assert.equal(dictionary.en.searchMinimum,"Enter at least 4 characters");
 for(const languageValue of ["en","th"] as const){
  language=languageValue;component=homeModule.default;render();
  await change("123");const before=calls.length;find("form")[0].props.onSubmit({preventDefault(){}});render();assert.equal(path,"");assert.equal(calls.length,before);assert.ok(text().includes(dictionary[language].searchMinimum));
  await change(" 10061 ");assert.ok(!text().includes(dictionary[language].searchMinimum));find("form")[0].props.onSubmit({preventDefault(){}});assert.equal(path,"/m/orders?q=10061");assert.equal(list.query,"10061");
  await change("    ");find("form")[0].props.onSubmit({preventDefault(){}});assert.equal(path,"/m/orders?q=");assert.equal(list.query,"");
  unmount();homeQuery="";path="";
 }
 language="en";component=listModule.Orders;incoming="10061";render();await settle();await tick();assert.deepEqual(cards().map(n=>text(n).match(/DHQAC\d+/)?.[0]),["DHQAC10061"]);
 assert.equal(calls.at(-1)!.params.get("trackingNo"),null);assert.equal(calls.at(-1)!.params.get("domesticTrackingNo"),null);
 await change("1006");await tick();assert.equal(cards().length,2);
 await change("10061");await tick();assert.equal(cards().length,1);
 await change("  dhqac1006 ");await tick();assert.equal(cards().length,2);
 const beforeLang=calls.length;language="th";render();await settle();await tick();assert.equal(calls.length,beforeLang);assert.equal(find("input")[0].props.value,"  dhqac1006 ");assert.equal(cards().length,2);
 cards()[0].props.onClick();unmount();render();await settle();await tick();assert.equal(calls.length,beforeLang);assert.equal(cards().length,2);assert.equal(list.scroll,31);
 await change("abc");const shortCalls=calls.length;await tick();observer?.();await settle();assert.equal(calls.length,shortCalls);assert.ok(text().includes(dictionary.th.searchMinimum));assert.equal(cards().length,0);assert.ok(!text().includes(dictionary.th.ordersLoading));
 await change("1006");await tick();assert.ok(!text().includes(dictionary.th.searchMinimum));assert.equal(cards().length,2);
 await change("    ");await tick();assert.equal(calls.at(-1)!.q,"");assert.equal(cards().length,20);
 // Preserve status/warehouse with search, and keep them when search alone is cleared.
 const status=find("button").find(n=>text(n)===dictionary[language].delivered)!;status.props.onClick();render();await tick();assert.equal(cards().length,1);
 await change("10001");await tick();assert.equal(cards().length,1);assert.equal(calls.at(-1)!.params.get("statusGroup"),"delivered");
 await change("");await tick();assert.equal(list.filter,"delivered");assert.equal(cards().length,1);
 find("select")[0].props.onChange({target:{value:"wh_shenzhen_01"}});render();await tick();await change("10001");await tick();assert.equal(calls.at(-1)!.params.get("warehouseId"),"wh_shenzhen_01");assert.equal(cards().length,0);
 list={...list,filter:"all",warehouse:""};render();await settle();
 for(const q of ["ZZZZ", "x".repeat(200), "%%%%", "____", "\\\\\\\\", "''''"]){await change(q);await tick();assert.equal(cards().length,0);assert.ok(text().includes(dictionary[language].noResults));}
 // Pagination uses total even when a status-filtered page is empty; ordinary matching pages load on demand.
 await change("DHQAC100");await tick();assert.equal(cards().length,20);assert.equal(cache.page,1);
 for(let i=0;i<3;i++){assert.ok(observer);observer!();await settle();}
 assert.equal(cards().length,61);assert.equal(new Set(cards().map(n=>n.key)).size,61);assert.equal(cache.page,4);
 // A status-filtered first page can be empty: keep loading until a match or the actual end.
 data[0].statusGroup="transit";data[0].currentStatus="departed";
 data[60].statusGroup="delivered";data[60].currentStatus="delivered";
 list={...list,filter:"delivered"};render();await tick();
 assert.equal(cards().length,1);assert.match(text(cards()[0]),/DHQAC10061/);assert.equal(cache.page,4);
 list={...list,filter:"all"};render();await settle();
 const debounceCalls=calls.length;
 await change("10051");await change("10052");await change("10053");
 assert.equal(calls.length,debounceCalls);await tick();assert.equal(calls.length,debounceCalls+1);assert.equal(calls.at(-1)!.q,"10053");
 const guardCalls=calls.length;
 assert.deepEqual(await ordersData.fetchMobileOrders(1,"all"," abc ",new AbortController().signal),{items:[],total:0});
 assert.equal(calls.length,guardCalls);
 // Deliberately resolve an old request after the new one, ignoring its abort signal in the network double.
 hold="10060";await change(hold);await tick();assert.ok(pending[hold]);await change("10061");await tick();assert.match(text(cards()[0]),/DHQAC10061/);
 pending[hold]();hold="";await settle();assert.equal(cards().length,1);assert.match(text(cards()[0]),/DHQAC10061/);assert.ok(calls.find(c=>c.q==="10060")!.signal.aborted);
 // Also invalidate an in-flight request by entering a too-short search.
 hold="10059";await change(hold);await tick();await change("abc");pending[hold]();hold="";await settle();assert.equal(cards().length,0);assert.ok(text().includes(dictionary[language].searchMinimum));
 // Old server capability missing: show localized failure, never unfiltered search results. Unsearched lists still work.
 capability=false;await change("10061");await tick();assert.equal(cards().length,0);assert.ok(text().includes(dictionary[language].ordersFailed));await change("");await tick();assert.equal(cards().length,20);
 // Cards show the China-warehouse arrival date: a real day as <time dateTime>, a non-existent one as typed text (2026-12-10).
 const cardOf=(no:string)=>cards().find(c=>text(c).includes(no))!;
 assert.deepEqual(find("time",cardOf("DHQAC10001")).map(n=>n.props.dateTime),["2026-12-05"]);
 assert.equal(find("time",cardOf("DHQAC10003")).length,0);assert.ok(text(cardOf("DHQAC10003")).includes("2026-02-31"));
 // Sort capability missing (an API that does not confirm appliedSort=arrival, e.g. mid-deploy): fail with Retry instead of mixing orders; recover once it does.
 capability=true;sortCapability=false;await change("10061");await tick();assert.equal(cards().length,0);assert.ok(text().includes(dictionary[language].ordersFailed));
 sortCapability=true;await change("");await tick();assert.equal(cards().length,20);
 assert.doesNotMatch(text(),/[\u4e00-\u9fff]/);unmount();
 console.log("PASS real home/list/data: Thai+English minimum/live hint, blank search, one fuzzy request, trim/case/domestic suffix, filter intersection/clear, language+detail return cache, 61-card load-more/dedupe, literal symbols/200 chars/empty, debounce+late response rejection, missing server capability (component/network doubles, not browser or DB)");
}
main().catch(e=>{console.error(e);process.exitCode=1;});
