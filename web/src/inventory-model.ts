import type {Product} from './stock'
export type SourceLot={id:number;remaining:number;cost:number;received:string}
export type Item=Pick<Product,'id'|'name'|'category'|'category_name'|'photo_key'|'photo_revision'> & {version:number;last_cost:number|null;lots:SourceLot[]}
export type Sheet={today:string;categories:{id:string;name:string}[];products:Item[]}
export type Lot={key:string;id:number;before:number;old:number|null;date:string;qty:string;price:string;surplus?:boolean}
export type Row=Omit<Item,'lots'> & {lots:Lot[];seed?:string}
export type Change={name:string;lot:string;kind:'Пополнение'|'Списание'|'Переоценка остатка';before:number;after:number;cost:number;old:number;delta:number}
export const fmt=(n:number)=>new Intl.NumberFormat('ru-RU',{maximumFractionDigits:2}).format(n/100)
export const priceText=(n:number|null)=>n===null?'':String(n/100).replace('.',',')
export const number=(l:Lot)=>l.qty.trim()===''?l.before:/^\d+$/.test(l.qty.trim())?Number(l.qty):NaN
export const parsePrice=(value:string,fallback:number|null)=>value.trim()===''?fallback:/^\d+(?:[.,]\d{1,2})?$/.test(value.trim())?Math.round(Number(value.replace(',','.'))*100):NaN
export const cents=(l:Lot)=>parsePrice(l.price,l.old)
export const validCost=(n:number|null):n is number=>n!==null&&Number.isSafeInteger(n)&&n>=0&&n<=10000000000
export const priceDelta=(now:number|null,initial:number|null)=>initial!==null&&validCost(now)?now-initial:0
export function lotPriceDelta(l:Lot,lastCost:number|null){
 if((l.id&&!(number(l)>0))||skip(l))return 0
 return priceDelta(cents(l),l.id?l.old:lastCost)
}
export const validQty=(n:number)=>Number.isInteger(n)&&n>=0&&n<=1000000
export const base=(p:Row)=>p.lots.reduce((a,l)=>a+l.before,0)
export const actual=(p:Row)=>p.lots.reduce((a,l)=>a+(Number.isFinite(number(l))?number(l):0),0)
export function clean(l:Lot){return {...l,qty:String(l.before),price:priceText(l.old)}}
export function rows(sheet:Sheet):Row[]{return sheet.products.map(p=>({...p,lots:p.lots.map(b=>clean({key:String(b.id),id:b.id,before:b.remaining,old:b.cost,date:b.received,qty:'',price:''}))}))}
export function newLot(p:Row,today:string,qty='',surplus=false):Lot{return {key:crypto.randomUUID(),id:0,before:0,old:null,date:today,qty,price:p.seed??priceText(p.last_cost),surplus}}
export const changed=(l:Lot)=>!l.id||number(l)!==l.before||cents(l)!==l.old
export const touched=(p:Row)=>!!p.seed||p.lots.some(changed)
export const skip=(l:Lot)=>!l.id&&l.qty.trim()!==''&&number(l)===0
export function invalid(l:Lot){const cost=cents(l);return !skip(l)&&(!validQty(number(l))||!validCost(cost)||!l.id&&(!number(l)||!/^\d{4}-\d{2}-\d{2}$/.test(l.date)))}
export function setTotal(p:Row,target:number,today:string):Row{
 if(!validQty(target))return p
 let diff=target-actual(p)
 if(!diff)return p
 let lots=[...p.lots]
 if(diff>0){const i=lots.findIndex(l=>l.surplus);if(i>=0){lots[i]={...lots[i],qty:String(number(lots[i])+diff)}}else lots.push(newLot(p,today,String(diff),true))}
 else {
  const ordered=lots.map((l,i)=>({l,i})).sort((a,b)=>Number(!!b.l.surplus)-Number(!!a.l.surplus)||a.l.date.localeCompare(b.l.date)||a.i-b.i)
  for(const {l,i} of ordered){const take=Math.min(-diff,number(l));if(take>0){lots[i]={...l,qty:String(number(l)-take)};diff+=take}if(diff===0)break}
  lots=lots.filter(l=>l.id||number(l)>0)
 }
 return {...p,lots}
}
export function changes(p:Row):Change[]{
 const out:Change[]=[]
 for(const l of p.lots){if(skip(l)||!changed(l)||invalid(l))continue
  const n=number(l),cost=cents(l)!,delta=n-l.before,kept=Math.min(n,l.before),lot=l.id?'Партия №'+l.id:'Новая партия · '+l.date
  if(delta)out.push({name:p.name,lot:delta>0&&l.id?lot+' · излишек в новую партию':lot,kind:delta>0?'Пополнение':'Списание',before:l.before,after:n,delta,cost:delta>0?cost:l.old!,old:delta>0?(l.old??p.last_cost??cost):l.old!})
  if(l.id&&kept>0&&cost!==l.old)out.push({name:p.name,lot,kind:'Переоценка остатка',before:kept,after:kept,delta:0,cost,old:l.old!})
 }
 return out
}
export function payload(data:Row[]){return data.map(p=>({product_id:p.id,version:p.version,lines:p.lots.filter(l=>changed(l)&&!skip(l)).map(l=>({batch_id:l.id,quantity:number(l),cost:cents(l),...(!l.id?{received:l.date}:{})}))})).filter(p=>p.lines.length)}

// Keep a full count atomic even behind the shop's 32 KiB default proxy limit.
export async function inventoryRequestBody(value:object){
 const json=JSON.stringify(value),headers:Record<string,string>={'Content-Type':'application/json'}
 const source=new Blob([json])
 if(source.size<=24576||typeof CompressionStream==='undefined')return {headers,body:json}
 headers['Content-Encoding']='gzip'
 return {headers,body:await new Response(source.stream().pipeThrough(new CompressionStream('gzip'))).blob()}
}
