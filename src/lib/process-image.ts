import { db, schema } from "@/lib/db";
import { eq } from "drizzle-orm";
import { readFile, writeFile } from "@/lib/storage";
import { isEmbFile } from "@/lib/design-kinds";

export const MAX_ATTEMPTS = 3;

export type ProcessResult =
  | { ok: true; already?: boolean; skipped?: string; thumbKey?: string; previewKey?: string }
  | { ok: false; error: string; attempts: number; giveUp: boolean };

/**
 * Sinh thumbnail 300px + preview 1200px WebP cho 1 file, an toàn cho file nặng:
 * - Xử lý TUẦN TỰ (thumb xong mới tới preview) để giảm đỉnh RAM (tránh OOM với ảnh lớn).
 * - Có đếm số lần thử + lưu lỗi; quá MAX_ATTEMPTS thì dừng, không lặp vô hạn.
 */
export async function processFile(fileId: string): Promise<ProcessResult> {
  const [f] = await db.select().from(schema.designFiles).where(eq(schema.designFiles.id, fileId)).limit(1);
  if (!f) return { ok: false, error: "not found", attempts: 0, giveUp: true };
  if (f.processingStatus === "ready") return { ok: true, already: true };
  if (f.kind === "video") {
    await db.update(schema.designFiles).set({ processingStatus: "ready" }).where(eq(schema.designFiles.id, f.id));
    return { ok: true, skipped: "video" };
  }
  // FILE MÁY THÊU (.dst/.emb…) không phải ảnh — sharp mở là lỗi, hàng đợi sẽ thử lại 3 lần rồi
  // đánh "failed" đỏ trên UI dù file hoàn toàn hợp lệ. Đánh ready luôn, không sinh thumbnail.
  if (isEmbFile(f.filename) || isEmbFile(f.storageKey)) {
    await db.update(schema.designFiles).set({ processingStatus: "ready" }).where(eq(schema.designFiles.id, f.id));
    return { ok: true, skipped: "embroidery" };
  }
  // v695 · VECTOR in ấn (.eps/.ai/.pdf) — sharp/libvips trên Vercel không build kèm ghostscript/pdfium
  // nên mở là lỗi → retry 3 lần rồi "failed" đỏ dù file hợp lệ. Đánh ready luôn, không thumbnail (giống .dst).
  const VEC_RX = /\.(eps|ai|pdf)(\?|#|$)/i;
  if (VEC_RX.test(f.filename ?? "") || VEC_RX.test(f.storageKey)) {
    await db.update(schema.designFiles).set({ processingStatus: "ready" }).where(eq(schema.designFiles.id, f.id));
    return { ok: true, skipped: "vector" };
  }
  // v695 · File quá nặng (EPS/TIFF 300MB…) — readFile kéo NGUYÊN file vào RAM function là OOM/timeout.
  // Bỏ thumbnail, đánh ready: file vẫn tải về/đẩy fulfill bình thường qua URL gốc.
  if ((f.sizeBytes ?? 0) > 200 * 1048576) {
    await db.update(schema.designFiles).set({ processingStatus: "ready" }).where(eq(schema.designFiles.id, f.id));
    return { ok: true, skipped: "too-large" };
  }

  await db.update(schema.designFiles).set({ processingStatus: "processing" }).where(eq(schema.designFiles.id, f.id));
  try {
    const sharp = (await import("sharp")).default;
    // Giới hạn dùng RAM của libvips để không OOM với ảnh siêu lớn
    sharp.cache(false);
    sharp.concurrency(1);

    const src = await readFile(f.storageKey);
    const meta = await sharp(src, { limitInputPixels: 1_000_000_000 }).metadata();

    const base = f.storageKey.replace(/(\.[a-zA-Z0-9]+)?$/, "");
    const thumbKey = base + ".thumb.webp";
    const previewKey = base + ".preview.webp";

    // TUẦN TỰ: giảm một nửa đỉnh bộ nhớ so với chạy song song
    const thumb = await sharp(src, { limitInputPixels: 1_000_000_000 })
      .rotate().resize(300, 300, { fit: "inside", withoutEnlargement: true }).webp({ quality: 78 }).toBuffer();
    await writeFile(thumbKey, thumb, "image/webp");

    const preview = await sharp(src, { limitInputPixels: 1_000_000_000 })
      .rotate().resize(1200, 1200, { fit: "inside", withoutEnlargement: true }).webp({ quality: 85 }).toBuffer();
    await writeFile(previewKey, preview, "image/webp");

    await db.update(schema.designFiles).set({
      thumbKey, previewKey, width: meta.width, height: meta.height,
      processingStatus: "ready", processError: null,
    }).where(eq(schema.designFiles.id, f.id));

    return { ok: true, thumbKey, previewKey };
  } catch (e) {
    const attempts = (f.processAttempts ?? 0) + 1;
    const giveUp = attempts >= MAX_ATTEMPTS;
    await db.update(schema.designFiles).set({
      processingStatus: "failed",
      processAttempts: attempts,
      processError: String((e as Error)?.message ?? e).slice(0, 500),
    }).where(eq(schema.designFiles.id, f.id));
    return { ok: false, error: String(e), attempts, giveUp };
  }
}
