import { NextResponse } from "next/server";
import { getSqlPool, sql } from "@/lib/db";
import { requireSystemPermission } from "@/lib/auth/system-permissions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Kind = "accessories" | "faults";
const noStore = { "Cache-Control": "no-store" };
const fail = (message: string, status = 400) => NextResponse.json({ error: message }, { status, headers: noStore });
const validId = (v: unknown): v is number => Number.isSafeInteger(v) && Number(v) > 0;
const textValue = (v: unknown, max: number) => typeof v === "string" ? v.trim().slice(0, max) : "";
const parseAccessoryScope = (value: unknown): number | null | undefined => {
  if (value === null) return null;
  const parsed = Number(value);
  return validId(parsed) ? parsed : undefined;
};

export async function GET(request: Request) {
  const auth = await requireSystemPermission(request, "repair.catalog.manage");
  if (!auth.ok) return auth.response;
  const url = new URL(request.url);
  const rawTypeId = url.searchParams.get("deviceTypeId");
  const globalOnly = rawTypeId === "global";
  const parsedTypeId = rawTypeId && /^\\d{1,10}$/.test(rawTypeId) ? Number(rawTypeId) : null;
  const deviceTypeId = parsedTypeId && validId(parsedTypeId) ? parsedTypeId : null;
  try {
    const pool = await getSqlPool();
    const [types, accessories, faults] = await Promise.all([
      pool.request().query("SELECT DeviceTypeId id,Name name,SortOrder sortOrder,IsActive isActive FROM dbo.RepairDeviceTypes ORDER BY SortOrder,Name;"),
      pool.request().input("DeviceTypeId", sql.Int, deviceTypeId).input("GlobalOnly", sql.Bit, globalOnly).query(`
        SELECT a.AccessoryId id,a.DeviceTypeId deviceTypeId,
          COALESCE(t.Name,N'عمومی') deviceTypeName,a.Name name,a.Description description,
          a.SortOrder sortOrder,a.IsActive isActive
        FROM dbo.RepairDeviceAccessories a
        LEFT JOIN dbo.RepairDeviceTypes t ON t.DeviceTypeId=a.DeviceTypeId
        WHERE (@GlobalOnly=1 AND a.DeviceTypeId IS NULL)
           OR (@GlobalOnly=0 AND (@DeviceTypeId IS NULL OR a.DeviceTypeId=@DeviceTypeId OR a.DeviceTypeId IS NULL))
        ORDER BY CASE WHEN a.DeviceTypeId IS NULL THEN 0 ELSE 1 END,t.SortOrder,a.SortOrder,a.Name;`),
      pool.request().input("DeviceTypeId", sql.Int, globalOnly ? -1 : deviceTypeId).query(`
        SELECT f.FaultId id,f.Code code,f.Title title,f.Description description,f.Category category,
          m.DeviceTypeId deviceTypeId,t.Name deviceTypeName,m.SortOrder sortOrder,
          CONVERT(bit,CASE WHEN m.IsActive=1 AND f.IsActive=1 THEN 1 ELSE 0 END) isActive
        FROM dbo.RepairDeviceFaultTemplates m JOIN dbo.RepairFaults f ON f.FaultId=m.FaultId
        JOIN dbo.RepairDeviceTypes t ON t.DeviceTypeId=m.DeviceTypeId
        WHERE (@DeviceTypeId IS NULL OR m.DeviceTypeId=@DeviceTypeId)
        ORDER BY t.SortOrder,m.SortOrder,f.SortOrder,f.Title;`)
    ]);
    return NextResponse.json({
      types: types.recordset.map(x=>({id:Number(x.id),name:String(x.name),sortOrder:Number(x.sortOrder),isActive:Boolean(x.isActive)})),
      accessories: accessories.recordset.map(x=>({id:Number(x.id),deviceTypeId:x.deviceTypeId==null?null:Number(x.deviceTypeId),deviceTypeName:String(x.deviceTypeName),name:String(x.name),description:x.description==null?"":String(x.description),sortOrder:Number(x.sortOrder),isActive:Boolean(x.isActive)})),
      faults: faults.recordset.map(x=>({id:Number(x.id),code:String(x.code),title:String(x.title),description:x.description==null?"":String(x.description),category:x.category==null?"":String(x.category),deviceTypeId:Number(x.deviceTypeId),deviceTypeName:String(x.deviceTypeName),sortOrder:Number(x.sortOrder),isActive:Boolean(x.isActive)}))
    }, {headers:noStore});
  } catch (error) {
    console.error("GET /api/admin/repair-catalog failed", error);
    return fail("دریافت کاتالوگ تعمیرات انجام نشد. مهاجرت دیتابیس Master را بررسی کنید.",503);
  }
}

export async function POST(request: Request) {
  const auth = await requireSystemPermission(request, "repair.catalog.manage");
  if (!auth.ok) return auth.response;
  let body: any; try { body = await request.json(); } catch { return fail("بدنه درخواست معتبر نیست."); }
  const kind = body?.kind as Kind;
  const deviceTypeId = parseAccessoryScope(body?.deviceTypeId);
  const name = textValue(body?.name,160);
  const description = textValue(body?.description,500);
  const sortOrder = Number.isInteger(Number(body?.sortOrder)) ? Number(body.sortOrder) : 0;
  if (!["accessories","faults"].includes(kind) || deviceTypeId === undefined || (kind === "faults" && !validId(deviceTypeId)) || !name) {
    return fail("عنوان و دامنه استفاده معتبر الزامی است.");
  }
  const pool = await getSqlPool();
  try {
    if (deviceTypeId !== null) {
      const type = await pool.request().input("id",sql.Int,deviceTypeId).query("SELECT 1 FROM dbo.RepairDeviceTypes WHERE DeviceTypeId=@id;");
      if (!type.recordset.length) return fail("نوع دستگاه پیدا نشد.",404);
    }
    if (kind === "accessories") {
      const result = await pool.request().input("type",sql.Int,deviceTypeId).input("name",sql.NVarChar(160),name)
        .input("description",sql.NVarChar(500),description||null).input("sort",sql.Int,sortOrder)
        .query(`INSERT dbo.RepairDeviceAccessories(DeviceTypeId,Name,Description,SortOrder)
          OUTPUT INSERTED.AccessoryId id VALUES(@type,@name,@description,@sort);`);
      return NextResponse.json({id:Number(result.recordset[0].id)},{status:201,headers:noStore});
    }
    const code = textValue(body?.code,50) || "FAULT-" + Date.now().toString(36).toUpperCase();
    const category = textValue(body?.category,100);
    const tx = await pool.transaction();
    try {
      await tx.begin();
      const fault = await tx.request().input("code",sql.NVarChar(50),code).input("title",sql.NVarChar(160),name)
        .input("description",sql.NVarChar(500),description||null).input("category",sql.NVarChar(100),category||null)
        .input("sort",sql.Int,sortOrder).query(`INSERT dbo.RepairFaults(Code,Title,Description,Category,SortOrder)
          OUTPUT INSERTED.FaultId id VALUES(@code,@title,@description,@category,@sort);`);
      const faultId = Number(fault.recordset[0].id);
      await tx.request().input("type",sql.Int,deviceTypeId).input("fault",sql.Int,faultId).input("sort",sql.Int,sortOrder)
        .query("INSERT dbo.RepairDeviceFaultTemplates(DeviceTypeId,FaultId,SortOrder) VALUES(@type,@fault,@sort);");
      await tx.commit();
      return NextResponse.json({id:faultId},{status:201,headers:noStore});
    } catch (e) { await tx.rollback().catch(()=>undefined); throw e; }
  } catch (error) {
    console.error("POST /api/admin/repair-catalog failed",error);
    return fail("ثبت مورد انجام نشد؛ ممکن است عنوان یا کد تکراری باشد.",409);
  }
}

export async function PATCH(request: Request) {
  const auth = await requireSystemPermission(request, "repair.catalog.manage");
  if (!auth.ok) return auth.response;
  let body: any; try { body = await request.json(); } catch { return fail("بدنه درخواست معتبر نیست."); }
  const kind = body?.kind as Kind, id = Number(body?.id), deviceTypeId = parseAccessoryScope(body?.deviceTypeId);
  const name = textValue(body?.name,160), description = textValue(body?.description,500);
  const sortOrder = Number.isInteger(Number(body?.sortOrder)) ? Number(body.sortOrder) : 0;
  if (!["accessories","faults"].includes(kind) || !validId(id) || deviceTypeId === undefined ||
      (kind === "faults" && !validId(deviceTypeId)) || !name) return fail("اطلاعات ویرایش معتبر نیست.");
  try {
    const pool = await getSqlPool();
    if (kind === "accessories") {
      const result = await pool.request().input("id",sql.Int,id).input("type",sql.Int,deviceTypeId).input("name",sql.NVarChar(160),name)
        .input("description",sql.NVarChar(500),description||null).input("sort",sql.Int,sortOrder)
        .query(`UPDATE dbo.RepairDeviceAccessories SET Name=@name,Description=@description,SortOrder=@sort,UpdatedAt=SYSUTCDATETIME()
          WHERE AccessoryId=@id AND ((DeviceTypeId=@type) OR (DeviceTypeId IS NULL AND @type IS NULL)); SELECT @@ROWCOUNT affected;`);
      if (!Number(result.recordset[0]?.affected)) return fail("متعلق پیدا نشد.",404);
    } else {
      const code=textValue(body?.code,50),category=textValue(body?.category,100);
      const tx=await pool.transaction();try{await tx.begin();
        const updated=await tx.request().input("id",sql.Int,id).input("title",sql.NVarChar(160),name)
          .input("description",sql.NVarChar(500),description||null).input("category",sql.NVarChar(100),category||null)
          .input("code",sql.NVarChar(50),code||null).query(`UPDATE dbo.RepairFaults SET Title=@title,Description=@description,Category=@category,
            Code=COALESCE(@code,Code) WHERE FaultId=@id; SELECT @@ROWCOUNT affected;`);
        if(!Number(updated.recordset[0]?.affected)) throw new Error("NOT_FOUND");
        await tx.request().input("id",sql.Int,id).input("type",sql.Int,deviceTypeId).input("sort",sql.Int,sortOrder)
          .query(`IF EXISTS(SELECT 1 FROM dbo.RepairDeviceFaultTemplates WHERE DeviceTypeId=@type AND FaultId=@id)
            UPDATE dbo.RepairDeviceFaultTemplates SET SortOrder=@sort,IsActive=1 WHERE DeviceTypeId=@type AND FaultId=@id
            ELSE INSERT dbo.RepairDeviceFaultTemplates(DeviceTypeId,FaultId,SortOrder) VALUES(@type,@id,@sort);`);
        await tx.commit();
      }catch(e){await tx.rollback().catch(()=>undefined);if(e instanceof Error&&e.message==="NOT_FOUND")return fail("ایراد پیدا نشد.",404);throw e;}
    }
    return NextResponse.json({message:"تغییرات ذخیره شد."},{headers:noStore});
  } catch (error) { console.error("PATCH /api/admin/repair-catalog failed",error);return fail("ذخیره تغییرات انجام نشد؛ کد یا عنوان را بررسی کنید.",409); }
}

export async function DELETE(request: Request) {
  const auth = await requireSystemPermission(request, "repair.catalog.manage");
  if (!auth.ok) return auth.response;
  let body:any;try{body=await request.json()}catch{return fail("بدنه درخواست معتبر نیست.")}
  const kind=body?.kind as Kind,id=Number(body?.id),deviceTypeId=parseAccessoryScope(body?.deviceTypeId);
  if(!["accessories","faults"].includes(kind)||!validId(id)||deviceTypeId===undefined||(kind==="faults"&&!validId(deviceTypeId)))return fail("شناسه مورد معتبر نیست.");
  try{
    const pool=await getSqlPool();
    const result=kind==="accessories"
      ? await pool.request().input("id",sql.Int,id).input("type",sql.Int,deviceTypeId).query("UPDATE dbo.RepairDeviceAccessories SET IsActive=0,UpdatedAt=SYSUTCDATETIME() WHERE AccessoryId=@id AND ((DeviceTypeId=@type) OR (DeviceTypeId IS NULL AND @type IS NULL)); SELECT @@ROWCOUNT affected;")
      : await pool.request().input("id",sql.Int,id).input("type",sql.Int,deviceTypeId).query("UPDATE dbo.RepairDeviceFaultTemplates SET IsActive=0 WHERE FaultId=@id AND DeviceTypeId=@type; SELECT @@ROWCOUNT affected;");
    if(!Number(result.recordset[0]?.affected))return fail("مورد پیدا نشد.",404);
    return NextResponse.json({message:"مورد غیرفعال شد."},{headers:noStore});
  }catch(error){console.error("DELETE /api/admin/repair-catalog failed",error);return fail("غیرفعال‌سازی مورد انجام نشد.",503)}
}
