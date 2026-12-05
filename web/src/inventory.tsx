import {SectionPage} from './components/section-page'
import {Fragment,memo,useCallback,useEffect,useRef,useState} from 'react'
import {Button} from './components/ui/button'
import {DetailDialog} from './components/ui/detail-dialog'
import {useToast} from './components/ui/toast'
import {ProductName} from './thumbnail'
import type {Request} from './stock'
import {actual,base,cents,changed,changes,clean,fmt,invalid,lotPriceDelta,newLot,number,parsePrice,payload,priceDelta,priceText,rows,setTotal,touched,validQty} from './inventory-model'
import type {Lot,Row,Sheet} from './inventory-model'
import './inventory.css'

function Fact({value,label,total=false,edited,onValue,onTotal,fieldId}:{fieldId?:string;value:string;label:string;total?:boolean;edited:boolean;onValue:(s:string)=>void;onTotal?:(s:string|null)=>void}){
 const [typing,setTyping]=useState<string|null>(null)
 const displayed=total?(typing??value):value
 const val=displayed.trim()===''?Number(value):Number(displayed)
 function commit(s:string){setTyping(null);onTotal?.(null);onValue(s)}
 return <span className="inv-fact"><span className="inv-step">
 <button type="button" aria-label={'Уменьшить на 1 · '+label} disabled={!validQty(val)||val===0} onMouseDown={e=>e.preventDefault()} onClick={()=>commit(String(val-1))}>−</button>
 <input id={fieldId} aria-label={label} inputMode="numeric" className={edited?'ed':''} value={displayed}
 onChange={e=>{if(total){setTyping(e.target.value);onTotal?.(e.target.value)}else onValue(e.target.value)}}
 onBlur={()=>{if(total&&typing!==null)commit(typing)}} onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();e.currentTarget.blur()}}}/>
 <button type="button" aria-label={'Увеличить на 1 · '+label} disabled={!validQty(val)||val>=1000000} onMouseDown={e=>e.preventDefault()} onClick={()=>commit(String(val+1))}>+</button></span>
 <button type="button" className="inv-small" aria-label={'Обнулить · '+label} disabled={val===0&&displayed!==''} onMouseDown={e=>e.preventDefault()} onClick={()=>commit('0')}>Обнулить</button></span>
}
function PriceDelta({value}:{value:number}){
 return <span className="inv-badge price" title="Изменение закупочной цены за штуку">{value>0?'+':'−'}{fmt(Math.abs(value))} ₸</span>
}
function Badge({qty,prices}:{qty:number;prices:number[]}){
 const deltas=[...new Set(prices.filter(Boolean))]
 return <>{!!qty&&<span className={'inv-badge '+(qty>0?'plus':'minus')} title="Изменение количества">{qty>0?'+':''}{qty}</span>}
 {deltas.length===1?<PriceDelta value={deltas[0]}/>:deltas.length>1?<span className="inv-badge price" title="Изменение закупочной цены указано у каждой партии">По партиям</span>:null}
 {!qty&&!deltas.length&&<span className="inv-muted">—</span>}</>
}
type Edit=(id:number,op:(p:Row)=>Row)=>void
const ProductRows=memo(function ProductRows({p,today,edit,pendingPlan}:{p:Row;today:string;edit:Edit;pendingPlan:(p:Row,s:string|null)=>void}){
 const [pending,setPending]=useState<string|null>(null)
 const [warn,setWarn]=useState('')
 const focusLot=useRef('')
 useEffect(()=>{if(!focusLot.current)return;const field=document.getElementById('inv-qty-'+focusLot.current) as HTMLInputElement|null
  if(field){field.focus();field.select();focusLot.current=''}},[p.lots])
 const set=(op:(p:Row)=>Row)=>edit(p.id,op)
 const one=p.lots.length===1&&p.lots[0].id?p.lots[0]:undefined
 const changeLot=(key:string,patch:Partial<Lot>)=>set(p=>({...p,lots:p.lots.map(l=>l.key===key?{...l,...patch}:l)}))
 function reset(key?:string){setPending(null);pendingPlan(p,null);setWarn('');set(p=>({...p,seed:key?p.seed:undefined,lots:p.lots.flatMap(l=>key&&key!==l.key?[l]:l.id?[clean(l)]:[])}))}
 const lotLabel=(l:Lot)=>l.id?'партия '+l.id:'новая партия '+(p.lots.filter(x=>!x.id).findIndex(x=>x.key===l.key)+1)
 const fact=(l:Lot)=><Fact fieldId={'inv-qty-'+l.key} value={l.qty} label={'Факт · '+p.name+' · '+lotLabel(l)} edited={number(l)!==l.before} onValue={qty=>changeLot(l.key,{qty})}/>
 const cost=(l:Lot)=><input className={'inv-cost '+(cents(l)!==l.old?'ed':'')} inputMode="decimal" aria-label={'Закупочная цена · '+p.name+' · '+lotLabel(l)} value={l.price} placeholder="Цена" onChange={e=>changeLot(l.key,{price:e.target.value})}/>
 const resetButton=(l?:Lot)=><button type="button" className="inv-small" aria-label={'Сбросить изменения · '+p.name+(l?' · '+lotLabel(l):'')} onClick={()=>reset(l?.key)}>Сбросить</button>
 return <><tr data-product={p.id}><td><ProductName product={p} category={p.category} name={p.name}/><small>{p.category_name}{one?' · партия №'+one.id:!p.lots.length?' · нет в наличии':' · по партиям'}</small></td>
 <td>{base(p)}</td><td>{one?fact(one):<Fact label={'Общий фактический остаток · '+p.name} value={String(actual(p))} total edited={actual(p)!==base(p)} onTotal={s=>{setPending(s);pendingPlan(p,s)}} onValue={s=>{
 const n=Number(s);if(s.trim()==='')return;if(!/^\d+$/.test(s)||!validQty(n)){setWarn('Введите целое количество от 0 до 1 000 000');return}setWarn('');set(p=>setTotal(p,n,today))}}/>}</td>
 <td>{one?cost(one):p.lots.length?<small>по партиям</small>:<input className="inv-cost" aria-label={'Цена новой партии · '+p.name} value={p.seed??priceText(p.last_cost)} placeholder="Цена" inputMode="decimal" onChange={e=>{const seed=e.target.value;set(p=>({...p,seed}))}}/>}</td>
 <td><span className="inv-change"><Badge qty={actual(p)-base(p)} prices={p.lots.length?p.lots.map(l=>lotPriceDelta(l,p.last_cost)):[priceDelta(parsePrice(p.seed??'',p.last_cost),p.last_cost)]}/>{(touched(p)||pending!==null)&&resetButton()}</span></td>
 <td><button className="inv-link" aria-label={'Добавить партию · '+p.name} onClick={()=>{const l=newLot(p,today);focusLot.current=l.key;set(p=>({...p,lots:[...p.lots,l]}))}}>+ Партия</button></td></tr>
 {!one&&p.lots.map(l=><tr key={l.key} className="inv-lot"><td><span className="inv-branch"/> {l.id?'Партия №'+l.id:'Новая партия'} {l.id?<small>{l.date}</small>:<input aria-label={'Дата · '+p.name+' · '+lotLabel(l)} type="date" value={l.date} onChange={e=>changeLot(l.key,{date:e.target.value})}/>}</td>
 <td>{l.before}</td><td>{fact(l)}</td><td>{cost(l)}</td><td><span className="inv-change"><Badge qty={number(l)-l.before} prices={[lotPriceDelta(l,p.last_cost)]}/>{changed(l)&&resetButton(l)}</span></td><td>{!l.id&&<button className="inv-small" aria-label={'Убрать · '+p.name+' · '+lotLabel(l)} onClick={()=>reset(l.key)}>×</button>}</td></tr>)}
 {(warn||p.lots.some(invalid))&&<tr><td className="inv-error" colSpan={6}>{warn||'Проверьте количество, закупочную цену и дату партии.'}</td></tr>}</>
})

export function Inventory({request}:{request:Request}){
 const [sheet,setSheet]=useState<Sheet>();const [data,setData]=useState<Row[]>([])
 const [error,setError]=useState(''),[notice,setNotice]=useState(''),[loading,setLoading]=useState(true)
 const [search,find]=useState(''),[category,choose]=useState(''),[only,setOnly]=useState(false)
 const [review,setReview]=useState(false),[reason,setReason]=useState(''),[busy,setBusy]=useState(false),[conflict,setConflict]=useState(false)
 const [reload,refresh]=useState(0);const [rowEpoch,setRowEpoch]=useState(0)
 const sending=useRef(false),attempt=useRef({sig:'',id:''}),current=useRef(data);current.current=data
 const toast=useToast()
 useEffect(()=>{let alive=true
 request<Sheet>('inventory').then(next=>{if(!alive)return
  const prev=new Map(current.current.map(p=>[p.id,p])),stale:string[]=[]
  const merged=rows(next).map(p=>{const old=prev.get(p.id);if(!old||!touched(old))return p;if(old.version===p.version)return {...p,lots:old.lots,seed:old.seed};stale.push(p.name);return p})
  setSheet(next);setData(merged);setRowEpoch(x=>x+1);setReview(false);setConflict(false);setError('');setNotice(stale.length?'Проверьте заново: '+stale.join(', ')+'. Правки остальных товаров сохранены.':'')
 }).catch(e=>{if(alive)setError(e.message)}).finally(()=>{if(alive)setLoading(false)})
 return()=>{alive=false}},[request,reload])
 const edit=useCallback<Edit>((id,op)=>{setData(list=>list.map(p=>p.id===id?op(p):p))},[])
 const dirty=data.filter(touched),plan=dirty.flatMap(changes),plus=plan.reduce((s,l)=>s+Math.max(0,l.delta),0),minus=plan.reduce((s,l)=>s-Math.min(0,l.delta),0)
 const bad=dirty.some(p=>p.lots.some(invalid))
 const [pendingTarget,setPendingTarget]=useState(false)
 const pendingPlan=useCallback((p:Row,s:string|null)=>{setPendingTarget(s!==null&&/^\d+$/.test(s)&&validQty(Number(s))&&Number(s)!==actual(p))},[])
 const visible=data.filter(p=>(!category||category===p.category)&&p.name.toLocaleLowerCase('ru').includes(search.trim().toLocaleLowerCase('ru'))&&(!only||touched(p)))
 function fetchAgain(){setLoading(true);refresh(x=>x+1)}
 async function apply(){if(sending.current||bad||!plan.length||!reason.trim()||conflict)return
  const body={items:payload(data),reason:reason.trim()},sig=JSON.stringify(body)
  if(attempt.current.sig!==sig)attempt.current={sig,id:crypto.randomUUID()}
  sending.current=true;setBusy(true);setError('')
  try{const res=await request<{id:number}>('inventory','POST',{...body,request_id:attempt.current.id})
   current.current=[];setData([]);setReview(false);setReason('');setSheet(undefined);attempt.current={sig:'',id:''};toast('Инвентаризация №'+res.id+' проведена');fetchAgain()
  }catch(e){setError((e as Error).message);setConflict((e as {status?:number}).status===409)}
  finally{sending.current=false;setBusy(false)}
 }
 return <SectionPage title="Инвентаризация" className="inventory"
   description="Внесите фактические остатки и закупочные цены. Проверьте изменения перед применением.">
 {!review&&error&&<p role="alert" className="error">{error} <Button variant="outline" disabled={loading} onClick={fetchAgain}>Обновить остатки</Button></p>}
 {notice&&<p role="status">{notice}</p>}{loading&&<p role="status">Загрузка остатков…</p>}
 {sheet&&<><div className="inv-metrics">{[['Товаров в списке',data.length],['Товаров с изменениями',dirty.length],['К пополнению',plus+' шт.'],['К списанию',minus+' шт.']].map(([label,n])=><div key={label}><small>{label}</small><strong>{n}</strong></div>)}</div>
 <div className="inv-panel"><h2>Товары и партии <small>{visible.length} из {data.length}</small></h2>
 <div className="inv-filters"><input type="search" aria-label="Поиск по названию" placeholder="Поиск по названию" value={search} onChange={e=>find(e.target.value)}/>
 <label className="check"><input type="checkbox" checked={only} onChange={e=>setOnly(e.target.checked)}/> Только с изменениями</label>
 <div className="inv-categories" role="group" aria-label="Категории товаров">{[{id:'',name:'Все категории'},...sheet.categories].map(c=><button type="button" key={c.id} aria-pressed={category===c.id} onClick={()=>choose(c.id)}>{c.name}</button>)}</div></div>
 <div className="table-scroll"><table className="inv-table">
 <colgroup><col/><col className="inv-col-book"/><col className="inv-col-fact"/><col className="inv-col-cost"/><col className="inv-col-change"/><col className="inv-col-actions"/></colgroup>
 <thead><tr>{['Товар / партия','По учёту, шт.','Факт, шт.','Закупка, ₸/шт.','Изменение','Действия'].map(h=><th key={h}>{h}</th>)}</tr></thead><tbody>
 {visible.map(p=><ProductRows key={rowEpoch+'-'+p.id} p={p} today={sheet.today} edit={edit} pendingPlan={pendingPlan}/>)}{!visible.length&&<tr><td colSpan={6}>Товары не найдены</td></tr>}
 </tbody></table></div></div>
 <footer className="inv-footer"><div><strong>Изменено товаров: {dirty.length}</strong><small>{bad?'Заполните количество, цену и дату в отмеченных строках.':'Сначала откроется детализация изменений.'}</small></div>
 <Button disabled={(!plan.length&&!pendingTarget)||bad||busy||loading} onClick={()=>{if(plan.length&&!bad){setError('');setReview(true)}}}>Дальше</Button></footer></>}
 {review&&<DetailDialog title="Проверить изменения" closeLabel="Вернуться к пересчёту" onDismiss={()=>setReview(false)} busy={busy||loading} actions={conflict?<Button onClick={fetchAgain} disabled={loading}>Обновить остатки</Button>:<Button disabled={busy||!reason.trim()} onClick={apply}>Применить</Button>}>
 <p>К пополнению: {plus} шт. · К списанию: {minus} шт.</p><div className="table-scroll"><table><thead><tr>{['Товар / партия','Действие','Остаток, шт.','Закупка, ₸/шт.'].map(h=><th key={h}>{h}</th>)}</tr></thead><tbody>
 {plan.map((l,i)=><Fragment key={i}><tr><td>{l.name}<small>{l.lot}</small></td><td>{l.kind}</td><td>{l.before===l.after?l.after:l.before+' → '+l.after}</td><td>{l.old!==l.cost?fmt(l.old)+' → ':''}{fmt(l.cost)}{l.old!==l.cost&&<> <PriceDelta value={l.cost-l.old}/></>}</td></tr></Fragment>)}</tbody></table></div>
 {plan.some(l=>l.kind==='Переоценка остатка')&&<p>Новая цена относится только к оставшимся единицам. Себестоимость прошлых продаж сохранится.</p>}
 <label>Обоснование<textarea required rows={3} maxLength={1000} value={reason} disabled={busy} onChange={e=>setReason(e.target.value)} placeholder="Например, пересчёт после закрытия смены"/></label>
 {error&&<p role="alert" className="error">{error}</p>}</DetailDialog>}
 </SectionPage>
}
