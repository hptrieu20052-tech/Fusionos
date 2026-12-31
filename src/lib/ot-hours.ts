// v772 · MẪU OT của designer = design UP LÊN FUSION (designs.created_at) NGOÀI giờ làm ở văn phòng, tính theo giờ Việt Nam.
// Luật do user chốt 31-12-2026:
//   · Thứ 2 → Thứ 6: giờ làm 08:00–17:00, cho thêm 30 phút để làm xong rồi up → up tới hết 17:30 vẫn là trong giờ.
//   · Thứ 7: chỉ làm buổi sáng 08:00–11:30 (+30 phút như ngày thường → tới hết 12:00).
//   · Chủ nhật: nghỉ → up giờ nào cũng là OT.
//   · Trước 08:00 (làm khuya / sáng sớm) cũng là OT — user không trả lời câu này, đây là giả định (đã nói với user).
// Ngày lễ CHƯA tính (ngày lễ rơi vào Thứ 2–6 vẫn theo giờ ngày thường). Giờ nghỉ trưa tính là trong giờ.
// Một chỗ định nghĩa, hai cách dùng: SQL cho báo cáo và hàm JS thuần (test đối chiếu hai bên phải ra cùng kết quả).
export const OT_TZ = "Asia/Ho_Chi_Minh";            // UTC+7, không đổi giờ mùa
export const OT_START_MIN = 8 * 60;                  // 08:00
export const OT_WEEKDAY_END_MIN = 17 * 60 + 30;      // 17:30 (17:00 + 30 phút)
export const OT_SAT_END_MIN = 12 * 60;               // 12:00 (11:30 + 30 phút)

export type OtKind = "" | "weekday" | "sat" | "sun";

/** Loại OT của một thời điểm (Date / chuỗi ISO): "" = trong giờ làm. Hàm thuần, không phụ thuộc múi giờ máy chạy. */
export function otKind(at: Date | string): OtKind {
  const t = typeof at === "string" ? Date.parse(at) : at.getTime();
  if (isNaN(t)) return "";
  const local = new Date(t + 7 * 3600000);            // dịch sang giờ VN rồi đọc bằng các hàm UTC
  const dow = local.getUTCDay();                        // 0 CN … 6 T7
  const mins = local.getUTCHours() * 60 + local.getUTCMinutes();
  if (dow === 0) return "sun";
  if (dow === 6) return mins < OT_START_MIN || mins > OT_SAT_END_MIN ? "sat" : "";
  return mins < OT_START_MIN || mins > OT_WEEKDAY_END_MIN ? "weekday" : "";
}

/** Điều kiện SQL (Postgres) cho một cột timestamptz. `col` do code truyền vào (tên cột cố định), không phải dữ liệu người dùng. */
export function otSql(col: string): { any: string; weekday: string; sat: string; sun: string } {
  const local = `(${col} AT TIME ZONE '${OT_TZ}')`;
  const dow = `extract(isodow from ${local})`;         // 1 T2 … 7 CN
  const mins = `(extract(hour from ${local}) * 60 + extract(minute from ${local}))`;
  const weekday = `(${dow} <= 5 AND (${mins} < ${OT_START_MIN} OR ${mins} > ${OT_WEEKDAY_END_MIN}))`;
  const sat = `(${dow} = 6 AND (${mins} < ${OT_START_MIN} OR ${mins} > ${OT_SAT_END_MIN}))`;
  const sun = `(${dow} = 7)`;
  return { any: `(${weekday} OR ${sat} OR ${sun})`, weekday, sat, sun };
}

export const OT_RULE_TEXT = "OT = designs uploaded outside office hours (Vietnam time): Mon–Fri before 08:00 or after 17:30 · Saturday before 08:00 or after 12:00 · Sunday all day. Public holidays are not counted separately.";
