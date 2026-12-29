// v763 · AI POLICY AUDIT cho MỘT listing — cùng prompt ("shopify.policy", admin sửa ở Manager Prompts), cùng cách
// dựng dữ liệu và cùng cách chấm với route /api/shopify-products/policy-ai (v179). Tách ra lib để route
// set-status gọi được trước khi cho SELLER bật Active. (Route policy-ai cũ giữ nguyên, chưa chuyển sang dùng file này.)
import { db, schema } from "@/lib/db";
import { eq } from "drizzle-orm";
import type { PolicyHit } from "@/lib/policy-scan";
import { orChatJSON } from "@/lib/ai/openrouter";
import { getPrompt } from "@/lib/ai/prompt-store";

const IMG_MAX = 3;
const clip = (s: unknown, n: number) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);
const FIELDS = ["title", "description", "tags", "seo_title", "seo_description", "feed_title", "feed_description", "image", "other"];

export type AuditRow = {
  id: string; title: string; bodyHtml?: string | null; tags?: string | null; images?: unknown;
  seoTitle?: string | null; seoDescription?: string | null; feedTitle?: string | null; feedDescription?: string | null;
  productType?: string | null; vendor?: string | null;
};

/** Tối đa 3 ảnh đầu (theo position), chỉ https, thu nhỏ 900px — như route policy-ai. */
export function auditImageUrls(v: unknown): string[] {
  const arr = (Array.isArray(v) ? v : []) as { src?: string; position?: number }[];
  return arr.slice().sort((a, b) => (a?.position ?? 99) - (b?.position ?? 99))
    .map((i) => String(i?.src ?? "").trim())
    .filter((s) => /^https:\/\//i.test(s))
    .slice(0, IMG_MAX)
    .map((s) => s + (s.indexOf("?") >= 0 ? "&" : "?") + "width=900");
}

/** Phần dữ liệu listing gửi cho model. */
export function auditUserText(r: AuditRow): string {
  const plain = String(r.bodyHtml ?? "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  return `LISTING FIELDS
title: ${clip(r.title, 250)}
tags: ${clip(r.tags, 500) || "(empty)"}
description: ${clip(plain, 1500) || "(empty)"}
seo_title: ${clip(r.seoTitle, 120) || "(empty)"}
seo_description: ${clip(r.seoDescription, 250) || "(empty)"}
feed_title: ${clip(r.feedTitle, 200) || "(empty)"}
feed_description: ${clip(r.feedDescription, 1500) || "(empty)"}
product_type: ${clip(r.productType, 80) || "(empty)"} · vendor: ${clip(r.vendor, 80) || "(empty)"}`;
}

type RawAudit = { risk?: string; findings?: { issue?: string; where?: string; severity?: string; fix?: string }[] } | null | undefined;

/** Câu trả lời của model → mức rủi ro + danh sách vấn đề (hàm thuần). */
export function gradeAudit(o: RawAudit): { risk: "clean" | "medium" | "high"; findings: PolicyHit[] } {
  const findings: PolicyHit[] = (Array.isArray(o?.findings) ? o!.findings! : [])
    .map((f) => ({
      term: clip(f?.issue, 160),
      field: (FIELDS.indexOf(String(f?.where)) >= 0 ? String(f!.where) : "other") as PolicyHit["field"],
      severity: (f?.severity === "high" ? "high" : "medium") as PolicyHit["severity"],
      fix: clip(f?.fix, 300) || undefined,
      src: "ai" as const,
    }))
    .filter((h) => h.term);
  const risk = findings.some((h) => h.severity === "high") || o?.risk === "high" ? "high"
    : findings.length || o?.risk === "medium" ? "medium" : "clean";
  return { risk, findings };
}

/**
 * Kết quả audit đã lưu có còn dùng được không: phải có, và listing không bị sửa sau lần audit
 * (updated_at mới hơn policy_checked_at quá 5 giây = đã sửa → phải soi lại).
 */
export function auditIsFresh(row: { policyRisk?: string | null; policyCheckedAt?: Date | string | null; updatedAt?: Date | string | null }): boolean {
  if (!row.policyRisk || !row.policyCheckedAt) return false;
  const checked = new Date(row.policyCheckedAt as string).getTime();
  const updated = row.updatedAt ? new Date(row.updatedAt as string).getTime() : 0;
  if (!(checked > 0)) return false;
  return updated - checked <= 5000;
}

/**
 * Chạy audit cho 1 listing và GHI kết quả (policy_risk / policy_hits / policy_checked_at).
 * Có ảnh thì gửi kèm ảnh; model không nhận ảnh / lỗi ở lần có ảnh → thử lại chỉ với chữ (vẫn bắt được tên thương hiệu,
 * tên người nổi tiếng trong title / tags / mô tả). Cả hai lần đều lỗi thì ném lỗi — người gọi quyết định chặn hay không.
 */
export async function auditListing(r: AuditRow, opts?: { model?: string; timeoutMs?: number }): Promise<{ risk: "clean" | "medium" | "high"; findings: PolicyHit[]; usedImages: boolean }> {
  const system = await getPrompt("shopify.policy");
  const user = auditUserText(r);
  const images = auditImageUrls(r.images);
  const timeoutMs = Math.max(8000, Math.min(45000, opts?.timeoutMs ?? 45000));
  let raw: RawAudit = null;
  let usedImages = images.length > 0;
  try {
    raw = await orChatJSON<NonNullable<RawAudit>>(system, user, { model: opts?.model, maxTokens: 3000, temperature: 0.2, reasoning: "low", images, timeoutMs });
  } catch (e) {
    if (!images.length) throw e;
    usedImages = false;
    raw = await orChatJSON<NonNullable<RawAudit>>(system, user, { model: opts?.model, maxTokens: 3000, temperature: 0.2, reasoning: "low", timeoutMs: Math.min(timeoutMs, 30000) });
  }
  const g = gradeAudit(raw);
  await db.update(schema.shopifyProducts)
    .set({ policyRisk: g.risk, policyHits: g.findings, policyCheckedAt: new Date(), updatedAt: new Date() })
    .where(eq(schema.shopifyProducts.id, r.id));
  return { risk: g.risk, findings: g.findings, usedImages };
}
