"use client";

import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight, Plus, RefreshCw, Pencil, Trash2, X, Save, Package, Wrench } from "lucide-react";

type DeviceType={id:number;name:string;sortOrder:number;isActive:boolean};
type CatalogItem={id:number;deviceTypeId:number|null;deviceTypeName:string;name:string;description:string;sortOrder:number;isActive:boolean;code?:string;title?:string;category?:string};
type Kind="accessories"|"faults";
const empty={name:"",description:"",category:"",sortOrder:"0"};
export default function RepairCatalogPage(){
 const router=useRouter();
 const [token]=useState(()=>typeof window==="undefined"?"":sessionStorage.getItem("repairMasterAccessToken")??"");
 const [types,setTypes]=useState<DeviceType[]>([]);
 const [accessories,setAccessories]=useState<CatalogItem[]>([]);
 const [faults,setFaults]=useState<CatalogItem[]>([]);
 const [deviceTypeId,setDeviceTypeId]=useState("");
 const [kind,setKind]=useState<Kind>("accessories");
 const [form,setForm]=useState(empty);
 const [editing,setEditing]=useState<CatalogItem|null>(null);
 const [showForm,setShowForm]=useState(false);
 const [loading,setLoading]=useState(true);
 const [saving,setSaving]=useState(false);
 const [busyId,setBusyId]=useState<number|null>(null);
 const [error,setError]=useState("");
 const [notice,setNotice]=useState("");
 const load=useCallback(async()=>{
  if(!token){router.replace("/login");return}
  setLoading(true);setError("");
  try{
   const response=await fetch("/api/admin/repair-catalog"+(deviceTypeId?"?deviceTypeId="+deviceTypeId:""),{headers:{Authorization:"Bearer "+token},cache:"no-store"});
   const data=await response.json();
   if(response.status===401){sessionStorage.removeItem("repairMasterAccessToken");router.replace("/login");return}
   if(!response.ok)throw new Error(data.error||"دریافت کاتالوگ ناموفق بود.");
   setTypes(data.types||[]);setAccessories(data.accessories||[]);setFaults(data.faults||[]);
   if(!deviceTypeId&&data.types?.length)setDeviceTypeId(kind==="accessories"?"global":String(data.types.find((x:DeviceType)=>x.isActive)?.id??data.types[0].id));
  }catch(e){setError(e instanceof Error?e.message:"ارتباط با سرور برقرار نشد.")}
  finally{setLoading(false)}
 },[token,router,deviceTypeId,kind]);
 useEffect(()=>{void load()},[load]);
 const items=useMemo(()=>kind==="accessories"
  ? accessories.filter(x=>deviceTypeId==="global"?x.deviceTypeId===null:(x.deviceTypeId===null||x.deviceTypeId===Number(deviceTypeId)))
  : faults.filter(x=>x.deviceTypeId===Number(deviceTypeId)),[kind,accessories,faults,deviceTypeId]);
 const selectedType=types.find(x=>String(x.id)===deviceTypeId);
 const selectedScopeLabel=deviceTypeId==="global"?"عمومی (تمام دستگاه‌ها)":selectedType?.name||"نوع دستگاه انتخاب نشده";
 function openCreate(){setEditing(null);setForm(empty);setError("");setShowForm(true)}
 function openEdit(item:CatalogItem){setEditing(item);setForm({name:item.name,description:item.description||"",category:item.category||"",sortOrder:String(item.sortOrder)});setError("");setShowForm(true)}
 async function save(e:FormEvent){e.preventDefault();if(!deviceTypeId||(kind==="faults"&&deviceTypeId==="global"))return;setSaving(true);setError("");setNotice("");
  try{
   const response=await fetch("/api/admin/repair-catalog",{method:editing?"PATCH":"POST",headers:{Authorization:"Bearer "+token,"Content-Type":"application/json"},body:JSON.stringify({kind,deviceTypeId:editing?editing.deviceTypeId:(kind==="accessories"&&deviceTypeId==="global"?null:Number(deviceTypeId)),id:editing?.id,name:form.name,description:form.description,category:form.category,sortOrder:Number(form.sortOrder)})});
   const data=await response.json();if(!response.ok)throw new Error(data.error||"ذخیره مورد انجام نشد.");
   setShowForm(false);setNotice(editing?"تغییرات ذخیره شد.":"مورد جدید اضافه شد.");await load();
  }catch(e){setError(e instanceof Error?e.message:"ذخیره انجام نشد.")}finally{setSaving(false)}
 }
 async function deactivate(item:CatalogItem){
  if(!window.confirm(item.deviceTypeId===null?"این متعلق عمومی برای تمام دستگاه‌ها غیرفعال شود؟":"این مورد از فهرست انتخابی این نوع دستگاه غیرفعال شود؟"))return;
  setBusyId(item.id);setError("");setNotice("");
  try{const response=await fetch("/api/admin/repair-catalog",{method:"DELETE",headers:{Authorization:"Bearer "+token,"Content-Type":"application/json"},body:JSON.stringify({kind,id:item.id,deviceTypeId:item.deviceTypeId})});const data=await response.json();if(!response.ok)throw new Error(data.error||"غیرفعال‌سازی انجام نشد.");setNotice("مورد غیرفعال شد.");await load()}
  catch(e){setError(e instanceof Error?e.message:"عملیات انجام نشد.")}finally{setBusyId(null)}
 }
 return <main className="tenant-page" dir="rtl">
  <header className="tenant-topbar"><button className="tenant-back" onClick={()=>router.push("/")}><ArrowRight size={17}/> داشبورد</button><div className="tenant-brand"><span>RM</span><strong>کاتالوگ تعمیرات</strong></div><button className="tenant-refresh" onClick={()=>void load()} disabled={loading}><RefreshCw size={16}/> بروزرسانی</button></header>
  <section className="tenant-content repair-catalog-page">
   <div className="tenant-heading"><div className="tenant-title-icon"><Package size={22}/></div><div><h1>مدیریت متعلقات و ایرادات دستگاه</h1><p>فهرست‌های سراسری مورد استفاده در فرم پذیرش تمام تعمیرگاه‌ها</p></div></div>
   {error&&<div className="tenant-error" role="alert">{error}</div>}{notice&&<div className="tenant-success" role="status">{notice}</div>}
   <section className="repair-catalog-toolbar">
    <label>{kind==="accessories"?"دامنه متعلقات":"نوع دستگاه"}<select value={deviceTypeId} onChange={e=>setDeviceTypeId(e.target.value)}>{kind==="accessories"&&<option value="global">عمومی (تمام دستگاه‌ها)</option>}{types.filter(x=>x.isActive).map(x=><option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
    <div className="repair-catalog-tabs" role="tablist" aria-label="نوع کاتالوگ">
     <button type="button" className={kind==="accessories"?"active":""} onClick={()=>setKind("accessories")}><Package size={16}/> متعلقات همراه</button>
     <button type="button" className={kind==="faults"?"active":""} onClick={()=>{setKind("faults");if(deviceTypeId==="global")setDeviceTypeId(String(types.find(x=>x.isActive)?.id??""));}}><Wrench size={16}/> ایرادات دستگاه</button>
    </div>
    <button className="tenant-primary repair-catalog-add" onClick={openCreate} disabled={!deviceTypeId||(kind==="faults"&&deviceTypeId==="global")}><Plus size={17}/> افزودن مورد</button>
   </section>
   <div className="repair-catalog-context"><strong>{selectedScopeLabel}</strong><span>{kind==="accessories"?"متعلقات قابل انتخاب هنگام پذیرش":"ایرادات پیشنهادی برای عیب‌یابی دستگاه"}</span><small>{new Intl.NumberFormat("fa-IR").format(items.length)} مورد</small></div>
   {loading?<div className="tenant-state">در حال دریافت فهرست...</div>:items.length===0?<div className="tenant-state"><Package size={28}/><strong>موردی برای این دستگاه تعریف نشده است</strong><span>از دکمه افزودن مورد برای شروع استفاده کنید.</span></div>:
    <div className="repair-catalog-list">{items.map(item=><article className={"repair-catalog-item "+(!item.isActive?"inactive":"")} key={item.id}>
      <div className="repair-catalog-item-main"><div className="repair-catalog-item-title"><strong>{kind==="faults"?item.title||item.name:item.name}</strong>{!item.isActive&&<span className="tenant-status is-suspended">غیرفعال</span>}</div>
       {kind==="faults"&&<small>{item.code}{item.category?" · "+item.category:""}</small>}{kind==="accessories"&&<small>{item.deviceTypeId===null?"عمومی (تمام دستگاه‌ها)":item.deviceTypeName}</small>}
       {item.description&&<p>{item.description}</p>}
       <small>ترتیب نمایش: {new Intl.NumberFormat("fa-IR").format(item.sortOrder)}</small>
      </div>
      <div className="repair-catalog-actions"><button type="button" onClick={()=>openEdit(item)} aria-label="ویرایش"><Pencil size={16}/> ویرایش</button><button type="button" className="danger" onClick={()=>void deactivate(item)} disabled={busyId===item.id}><Trash2 size={16}/> {busyId===item.id?"در حال انجام":"غیرفعال‌سازی"}</button></div>
    </article>)}</div>}
   <p className="tenant-note">غیرفعال‌سازی، مورد را از انتخاب‌های جدید حذف می‌کند و اطلاعات ثبت‌شده در پذیرش‌های قبلی را تغییر نمی‌دهد. تغییرات این صفحه برای همه تعمیرگاه‌ها اعمال می‌شود.</p>
  </section>
  {showForm&&<div className="tenant-modal-backdrop" role="presentation" onMouseDown={e=>{if(e.target===e.currentTarget)setShowForm(false)}}><section className="tenant-modal" role="dialog" aria-modal="true" aria-labelledby="catalog-form-title">
   <div className="tenant-modal-heading"><div><h2 id="catalog-form-title">{editing?"ویرایش مورد":"افزودن مورد جدید"}</h2><p>{editing?(editing.deviceTypeId===null?"عمومی (تمام دستگاه‌ها)":editing.deviceTypeName):selectedScopeLabel} · {kind==="accessories"?"متعلقات همراه":"ایرادات دستگاه"}</p></div><button type="button" aria-label="بستن" onClick={()=>setShowForm(false)}><X size={19}/></button></div>
   <form onSubmit={save} className="repair-catalog-form">
    <label>عنوان *<input autoFocus required maxLength={160} value={form.name} onChange={e=>setForm({...form,name:e.target.value})} placeholder={kind==="accessories"?"مثلاً ریموت کنترل":"مثلاً روشن نشدن دستگاه"}/></label>
    {kind==="faults"&&<label>دسته‌بندی<input maxLength={100} value={form.category} onChange={e=>setForm({...form,category:e.target.value})} placeholder="مثلاً برق، مکانیکی، عملکردی"/></label>}
    <label>توضیحات<textarea rows={3} maxLength={500} value={form.description} onChange={e=>setForm({...form,description:e.target.value})} placeholder="توضیحات اختیاری"/></label>
    <label>ترتیب نمایش<input type="number" step="1" value={form.sortOrder} onChange={e=>setForm({...form,sortOrder:e.target.value})}/></label>
    {error&&<p className="tenant-error" role="alert">{error}</p>}
    <div className="tenant-modal-actions"><button type="button" className="tenant-cancel" onClick={()=>setShowForm(false)}>انصراف</button><button type="submit" className="tenant-primary" disabled={saving}><Save size={16}/>{saving?"در حال ذخیره...":"ذخیره"}</button></div>
   </form>
  </section></div>}
 </main>
}