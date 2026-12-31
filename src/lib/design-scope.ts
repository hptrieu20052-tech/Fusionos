// v772 · PHẠM VI xem design (Design Studio) — tách khỏi GET /api/designs, NGUYÊN VĂN, để route xuất Excel dùng chung:
// người dùng tải về đúng những design họ thấy trên lưới, không hơn.
import { sql as dsql, type SQL } from "drizzle-orm";
import { schema } from "@/lib/db";

/**
 * Điều kiện WHERE trên bảng `designs` (không alias) cho một người dùng. null = không giới hạn (admin / scope all).
 * `scope` = resolveScope(session, "designs"), `scopeIds` = scopeOwnerIds(session, "designs").
 */
export function designScopeCond(role: string, scope: string, scopeIds: string[] | null): SQL | null {
  if (!(scopeIds && scopeIds.length)) return null;
  const idList = dsql.join(scopeIds.map((x) => dsql`${x}::uuid`), dsql`, `);
  // PHẠM VI (chốt 2026-07-20):
  // · scope TEAM = "dữ liệu THUẦN trong team": có người của team tham gia, VÀ seller lẫn designer (nếu có gán)
  //   đều phải thuộc team → không bao giờ thấy tên/dữ liệu team khác. Design lai 2 team chỉ admin/scope all thấy.
  // · scope OWN = theo VAI: designer thấy design mình vẽ/upload; seller thấy design shop mình.
  if (scope === "team") {
    return dsql`(
        (${schema.designs.designerId} IN (${idList}) OR ${schema.designs.sellerId} IN (${idList}) OR ${schema.designs.creatorId} IN (${idList}))
        AND (${schema.designs.sellerId} IS NULL OR ${schema.designs.sellerId} IN (${idList}))
        AND (${schema.designs.designerId} IS NULL OR ${schema.designs.designerId} IN (${idList}))
      )`;
  }
  if (role === "designer") return dsql`(${schema.designs.designerId} IN (${idList}) OR ${schema.designs.creatorId} IN (${idList}))`;
  if (role === "seller") return dsql`(${schema.designs.sellerId} IN (${idList}) OR ${schema.designs.creatorId} IN (${idList}))`;
  return dsql`(
        ${schema.designs.designerId} IN (${idList})
        OR ${schema.designs.sellerId} IN (${idList})
        OR ${schema.designs.creatorId} IN (${idList})
      )`;
}
