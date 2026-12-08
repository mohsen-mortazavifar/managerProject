import { NextResponse } from "next/server";
import { getSqlPool, sql } from "@/lib/db";
import { requireAuth } from "@/lib/auth/guard";
import { getTenantSecurityRoles, getTenantSecurityUserRoleId, setTenantSecurityUserActive, setTenantSecurityUserRole } from "@/lib/tenant-security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const json = (body: object, status = 200) =>
  NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "no-store" },
  });

async function getOwnerTenant(userId: string, tenantId: string) {
  const pool = await getSqlPool();
  const result = await pool.request()
    .input("userId", sql.BigInt, userId)
    .input("tenantId", sql.BigInt, tenantId)
    .query(`
      SELECT TOP (1) tu.TenantId
      FROM dbo.TenantUsers tu
      INNER JOIN dbo.Tenants t ON t.TenantId = tu.TenantId
      WHERE tu.UserId = @userId
        AND tu.TenantId = @tenantId
        AND tu.IsActive = 1
        AND tu.IsOwner = 1
        AND t.DeletedAt IS NULL
        AND t.Status = N'Active'
      ORDER BY t.CreatedAt DESC;
    `);
  return result.recordset[0] ?? null;
}

export async function GET(request: Request) {
  const auth = await requireAuth(request);
  if (!auth.ok) return auth.response;

  if (auth.user.isPlatformUser) {
    return json({ error: "این بخش مخصوص مالک کسب‌وکار است." }, 403);
  }

  try {
    const tenant = await getOwnerTenant(auth.user.userId, auth.user.tenantId!);
    if (!tenant) {
      return json({ error: "دسترسی مالک کسب‌وکار لازم است یا کسب‌وکار هنوز فعال نشده است." }, 403);
    }

    const pool = await getSqlPool();
    const capacityResult = await pool.request().input("tenantId", sql.BigInt, tenant.TenantId).query(`
      SELECT
        t.PlanMaxUsers,
        t.ExtraUsers,
        t.PlanMaxUsers + t.ExtraUsers AS MaxUsers,
        (SELECT COUNT_BIG(*) FROM dbo.TenantUsers tu
         INNER JOIN dbo.Users u ON u.UserId = tu.UserId
         WHERE tu.TenantId = t.TenantId AND tu.IsActive = 1 AND u.DeletedAt IS NULL) AS ActiveUsers,
        (SELECT COUNT_BIG(*) FROM dbo.WorkspaceInvitations i
         WHERE i.TenantId = t.TenantId AND i.AcceptedAt IS NULL AND i.RevokedAt IS NULL
           AND i.ExpiresAt > SYSUTCDATETIME()) AS PendingInvitations
      FROM dbo.Tenants t
      WHERE t.TenantId = @tenantId AND t.DeletedAt IS NULL;
    `);
    const capacityRow = capacityResult.recordset[0];
    if (!capacityRow) return json({ error: "اطلاعات ظرفیت کسب‌وکار پیدا نشد." }, 404);
    const maxUsers = Number(capacityRow.MaxUsers ?? 0);
    const activeUsers = Number(capacityRow.ActiveUsers ?? 0);
    const pendingInvitations = Number(capacityRow.PendingInvitations ?? 0);
    const usedUsers = activeUsers + pendingInvitations;
    const [membersResult, tenantRoles] = await Promise.all([
      pool.request()
        .input("tenantId", sql.BigInt, tenant.TenantId)
        .query(`
          SELECT
            tu.TenantUserId,
            u.UserId,
            u.FullName,
            u.Mobile,
            u.Email,
            CASE WHEN u.PasswordHash IS NULL OR LTRIM(RTRIM(u.PasswordHash)) = N'' THEN 0 ELSE 1 END AS HasPassword,
            tu.IsOwner,
            tu.IsActive,
            tu.JoinedAt,
            STRING_AGG(r.Name, N',') AS RoleNames
          FROM dbo.TenantUsers tu
          INNER JOIN dbo.Users u ON u.UserId = tu.UserId
          LEFT JOIN dbo.UserRoles ur ON ur.TenantUserId = tu.TenantUserId
          LEFT JOIN dbo.Roles r ON r.RoleId = ur.RoleId
          WHERE tu.TenantId = @tenantId
            AND u.DeletedAt IS NULL
          GROUP BY
            tu.TenantUserId, u.UserId, u.FullName, u.Mobile,
            u.Email, u.PasswordHash, tu.IsOwner, tu.IsActive, tu.JoinedAt
          ORDER BY tu.IsOwner DESC, u.FullName;
        `),
      getTenantSecurityRoles(tenant.TenantId),
    ]);

    const tenantRoleIds = await Promise.all(membersResult.recordset.map(async (row) => ({
      tenantUserId: String(row.TenantUserId),
      roleId: await getTenantSecurityUserRoleId(tenant.TenantId, row.UserId),
    })));
    const roleByTenantUser = new Map(tenantRoleIds.map((item) => [item.tenantUserId, item.roleId]));

    return json({
      members: membersResult.recordset.map((row) => ({
        tenantUserId: String(row.TenantUserId),
        tenantRoleId: roleByTenantUser.get(String(row.TenantUserId)) ?? null,
        userId: String(row.UserId),
        fullName: String(row.FullName),
        mobile: row.Mobile == null ? "" : String(row.Mobile),
        email: row.Email == null ? "" : String(row.Email),
        hasPassword: Boolean(row.HasPassword),
        isOwner: Boolean(row.IsOwner),
        isActive: Boolean(row.IsActive),
        joinedAt: row.JoinedAt,
        roles: row.RoleNames ? String(row.RoleNames).split(",") : [],
      })),
      roles: tenantRoles,
      capacity: {
        planMaxUsers: Number(capacityRow.PlanMaxUsers ?? 0),
        extraUsers: Number(capacityRow.ExtraUsers ?? 0),
        maxUsers,
        activeUsers,
        pendingInvitations,
        usedUsers,
        availableUsers: Math.max(0, maxUsers - usedUsers),
        isOverLimit: usedUsers > maxUsers,
      },
    });
  } catch {
    return json({ error: "دریافت فهرست کاربران ممکن نشد." }, 503);
  }
}

export async function POST() {
  return json({
    error: "افزودن مستقیم عضو غیرفعال است. برای ایجاد یا فعال‌سازی عضویت باید دعوت‌نامه و تأیید شماره موبایل انجام شود.",
    code: "OTP_INVITATION_REQUIRED",
  }, 409);
}


export async function PATCH(request: Request) {
  const auth = await requireAuth(request);
  if (!auth.ok) return auth.response;
  if (auth.user.isPlatformUser) return json({ error: "این بخش مخصوص مالک کسب‌وکار است." }, 403);
  let body: unknown;
  try { body = await request.json(); } catch { return json({ error: "درخواست نامعتبر است." }, 400); }
  if (!body || typeof body !== "object" || Array.isArray(body)) return json({ error: "درخواست نامعتبر است." }, 400);
  const input = body as { tenantUserId?: unknown; isActive?: unknown; roleId?: unknown };
  if (typeof input.tenantUserId !== "string" || !/^\d+$/.test(input.tenantUserId)) return json({ error: "شناسه عضویت معتبر نیست." }, 400);
  const hasActiveChange = typeof input.isActive === "boolean";
  const hasRoleChange = (typeof input.roleId === "string" || typeof input.roleId === "number") && /^\d+$/.test(String(input.roleId));
  if ((!hasActiveChange && !hasRoleChange) ||
      (input.isActive !== undefined && typeof input.isActive !== "boolean") ||
      (input.roleId !== undefined && !hasRoleChange)) {
    return json({ error: "وضعیت یا نقش انتخاب‌شده معتبر نیست." }, 400);
  }
  try {
    const tenant = await getOwnerTenant(auth.user.userId, auth.user.tenantId!);
    if (!tenant) return json({ error: "این عملیات فقط برای مالک کسب‌وکار مجاز است." }, 403);
    const pool = await getSqlPool();
    const tx = new sql.Transaction(pool);
    await tx.begin();
    try {
      // Serialize membership activation/deactivation with invitation reservations.
      const tenantCapacityResult = await new sql.Request(tx)
        .input("tenantId", sql.BigInt, tenant.TenantId)
        .query(`
          SELECT PlanMaxUsers + ExtraUsers AS MaxUsers
          FROM dbo.Tenants WITH (UPDLOCK, HOLDLOCK)
          WHERE TenantId = @tenantId AND DeletedAt IS NULL AND Status = N'Active';
        `);
      const maxUsers = Number(tenantCapacityResult.recordset[0]?.MaxUsers ?? 0);
      if (!tenantCapacityResult.recordset[0]) {
        await tx.rollback();
        return json({ error: "کسب‌وکار فعال یا قابل دسترسی نیست." }, 403);
      }

      const memberResult = await new sql.Request(tx).input("tenantId", sql.BigInt, tenant.TenantId)
        .input("tenantUserId", sql.BigInt, input.tenantUserId)
        .query(`SELECT TenantUserId, UserId, IsOwner, IsActive FROM dbo.TenantUsers WITH (UPDLOCK, HOLDLOCK)
                WHERE TenantId = @tenantId AND TenantUserId = @tenantUserId;`);
      const member = memberResult.recordset[0];
      if (!member || Boolean(member.IsOwner)) {
        await tx.rollback();
        return json({ error: "عضویت پیدا نشد یا امکان تغییر مالک وجود ندارد." }, 404);
      }
      if (hasActiveChange && input.isActive === false && String(member.UserId) === auth.user.userId) {
        await tx.rollback();
        return json({ error: "نمی‌توانید حساب خودتان را غیرفعال کنید." }, 409);
      }
      if (hasActiveChange) {
        if (input.isActive === true && !Boolean(member.IsActive)) {
          const activeCountResult = await new sql.Request(tx)
            .input("tenantId", sql.BigInt, tenant.TenantId)
            .query(`
              SELECT
                (SELECT COUNT_BIG(*)
                 FROM dbo.TenantUsers tu
                 INNER JOIN dbo.Users u ON u.UserId = tu.UserId
                 WHERE tu.TenantId = @tenantId AND tu.IsActive = 1 AND u.DeletedAt IS NULL) AS ActiveUsers,
                (SELECT COUNT_BIG(*)
                 FROM dbo.WorkspaceInvitations i
                 WHERE i.TenantId = @tenantId AND i.AcceptedAt IS NULL AND i.RevokedAt IS NULL
                   AND i.ExpiresAt > SYSUTCDATETIME()) AS PendingInvitations;
            `);
          const activeCount = Number(activeCountResult.recordset[0]?.ActiveUsers ?? 0);
          const pendingInvitations = Number(activeCountResult.recordset[0]?.PendingInvitations ?? 0);
          if (activeCount + pendingInvitations >= maxUsers) {
            await tx.rollback();
            return json({ error: "ظرفیت کاربران با احتساب دعوت‌های در انتظار تکمیل است؛ برای فعال‌سازی این کاربر باید ظرفیت اضافه شود یا یک دعوت/عضویت دیگر آزاد شود.", code: "USER_CAPACITY_EXCEEDED" }, 409);
          }
        }
        await setTenantSecurityUserActive(tenant.TenantId, member.UserId, Boolean(input.isActive));
        await new sql.Request(tx).input("tenantId", sql.BigInt, tenant.TenantId)
          .input("tenantUserId", sql.BigInt, input.tenantUserId).input("isActive", sql.Bit, input.isActive)
          .query(`UPDATE dbo.TenantUsers SET IsActive = @isActive
                  WHERE TenantId = @tenantId AND TenantUserId = @tenantUserId AND IsOwner = 0;`);
      }
      if (hasRoleChange) {
        const tenantRoles = await getTenantSecurityRoles(tenant.TenantId);
        const selectedRole = tenantRoles.find((role) => role.roleId === String(input.roleId));
        if (!selectedRole) throw new Error("ROLE_NOT_FOUND");

        // Update the tenant-local identity first; don't commit a master role change if tenant sync fails.
        const masterRoleName = selectedRole.name === "Administrator" ? "TenantManager" : "TenantUser";
        const masterRoleResult = await new sql.Request(tx).input("roleName", sql.NVarChar(200), masterRoleName)
          .query("SELECT TOP (1) RoleId FROM dbo.Roles WHERE Name = @roleName AND IsSystemRole = 1;");
        const masterRoleId = masterRoleResult.recordset[0]?.RoleId;
        if (!masterRoleId) throw new Error("MASTER_ROLE_NOT_FOUND");

        await new sql.Request(tx).input("tenantUserId", sql.BigInt, input.tenantUserId).input("roleId", sql.BigInt, masterRoleId)
          .query(`DELETE FROM dbo.UserRoles WHERE TenantUserId = @tenantUserId;
                  INSERT INTO dbo.UserRoles (TenantUserId, RoleId, AssignedAt)
                  VALUES (@tenantUserId, @roleId, SYSUTCDATETIME());`);

        const identityResult = await new sql.Request(tx)
          .input("tenantUserId", sql.BigInt, input.tenantUserId)
          .query("SELECT UserId FROM dbo.TenantUsers WHERE TenantUserId = @tenantUserId;");
        const memberUserId = identityResult.recordset[0]?.UserId;
        if (!memberUserId) throw new Error("MEMBER_NOT_FOUND");

        await setTenantSecurityUserRole(tenant.TenantId, memberUserId, selectedRole.roleId);
      }
      await tx.commit();
      return json({ message: hasRoleChange ? "نقش عضو با موفقیت تغییر کرد." : input.isActive ? "عضویت فعال شد." : "عضویت غیرفعال شد." });
    } catch (error) {
      try { await tx.rollback(); } catch { /* transaction may already have ended */ }
      throw error;
    }
  } catch (error) {
    if (error instanceof Error && error.message.includes("LAST_ADMIN")) return json({ error: "حداقل یک مدیر فعال باید در کسب‌وکار باقی بماند." }, 409);
    if (error instanceof Error && error.message.includes("TENANT_USER_NOT_FOUND")) return json({ error: "حساب متناظر در دیتابیس تعمیرگاه پیدا نشد؛ وضعیت عضویت تغییر نکرد." }, 409);
    return json({ error: "تغییر وضعیت یا نقش عضو انجام نشد." }, 503);
  }
}
