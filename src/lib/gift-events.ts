/**
 * v696 · LỊCH SỰ KIỆN QUÀ TẶNG thị trường US cho seller POD — data nằm trong code, tính toán
 * thuần (không gọi API, không AI) nên khối "Upcoming events" của Daily Brief LUÔN đúng.
 *
 * Mỗi sự kiện có leadDays = tổng runway khuyến nghị (design → list → ads). Từ daysLeft suy ra
 * PHASE hành động — seller POD chết vì lên list TRỄ chứ không phải thiếu ý tưởng:
 *   daysLeft > leadDays          → "On radar"       (chưa cần làm)
 *   leadDays ≥ daysLeft > 21     → "Design & list"  (tuần này phải chốt design + lên list)
 *   21 ≥ daysLeft > 10           → "Push ads"       (list phải xong rồi — dồn ads)
 *   10 ≥ daysLeft ≥ 0            → "Last call"      (sát cutoff ship hàng personalized)
 */

export type GiftEvent = {
  name: string;
  date: string;      // YYYY-MM-DD (đã resolve theo năm)
  daysLeft: number;
  tier: "major" | "mid" | "niche" | "season";
  leadDays: number;
  phase: "radar" | "design" | "ads" | "lastcall";
  angle: string;     // gợi ý góc đánh POD — cũng được bơm vào prompt AI để ra ý tưởng cụ thể
};

type Def = { name: string; tier: GiftEvent["tier"]; leadDays: number; angle: string; when: (y: number) => Date };

const d = (y: number, m: number, day: number) => new Date(Date.UTC(y, m - 1, day));
// Chủ nhật thứ n của tháng (n từ 1)
const nthSunday = (y: number, m: number, n: number) => {
  const first = d(y, m, 1); const dow = first.getUTCDay();
  return d(y, m, 1 + ((7 - dow) % 7) + (n - 1) * 7);
};
const nthDow = (y: number, m: number, dow: number, n: number) => {
  const first = d(y, m, 1); const fd = first.getUTCDay();
  return d(y, m, 1 + ((dow - fd + 7) % 7) + (n - 1) * 7);
};
const lastMonday = (y: number, m: number) => {
  const last = d(y, m + 1, 0); const dow = last.getUTCDay();
  return d(y, m, last.getUTCDate() - ((dow - 1 + 7) % 7));
};
// Easter (Computus — thuật toán Anonymous Gregorian)
const easter = (y: number) => {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, dd = Math.floor(b / 4), e = b % 4,
    f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - dd - g + 15) % 30,
    i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451),
    mo = Math.floor((h + l - 7 * m + 114) / 31), da = ((h + l - 7 * m + 114) % 31) + 1;
  return d(y, mo, da);
};
const thanksgiving = (y: number) => nthDow(y, 11, 4, 4); // thứ Năm thứ 4 của tháng 11

const DEFS: Def[] = [
  { name: "Valentine's Day", tier: "major", leadDays: 45, angle: "Quà đôi lứa & gia đình: puzzle tên, storybook 'I love you', áo đôi, gối thêu tên/ngày kỷ niệm", when: (y) => d(y, 2, 14) },
  { name: "International Women's Day", tier: "mid", leadDays: 25, angle: "Quà cho mẹ/bà/vợ: quote tôn vinh phụ nữ, thiết kế hoa + tên", when: (y) => d(y, 3, 8) },
  { name: "St. Patrick's Day", tier: "mid", leadDays: 30, angle: "Áo shamrock + tên, áo gia đình 'Lucky', thiết kế họ gia đình Ireland", when: (y) => d(y, 3, 17) },
  { name: "Easter", tier: "mid", leadDays: 35, angle: "Quà giỏ Phục sinh: storybook thỏ cá nhân hoá, puzzle tên, áo trẻ em", when: easter },
  { name: "National Pet Day", tier: "niche", leadDays: 21, angle: "Quà chủ thú cưng: áo dog/cat mom, gối tên pet, thiết kế dấu chân", when: (y) => d(y, 4, 11) },
  { name: "Teacher Appreciation Week", tier: "niche", leadDays: 30, angle: "Quà giáo viên: áo/túi 'Best Teacher', bảng tên lớp, sách cảm ơn", when: (y) => nthDow(y, 5, 1, 1) },
  { name: "Nurses Week", tier: "niche", leadDays: 30, angle: "Tri ân y tá: áo tên y tá, thiết kế chủ đề badge, quà cảm ơn", when: (y) => d(y, 5, 6) },
  { name: "Mother's Day", tier: "major", leadDays: 45, angle: "Sự kiện POD lớn nhất nửa đầu năm: áo 'Mama' + tên con, photo book tặng mẹ, gối thêu, puzzle tên con tặng mẹ", when: (y) => nthSunday(y, 5, 2) },
  { name: "Graduation season", tier: "season", leadDays: 40, angle: "Áo Class of {year}, storybook tốt nghiệp, khung tên cho tân cử nhân", when: (y) => d(y, 5, 20) },
  { name: "Memorial Day", tier: "mid", leadDays: 21, angle: "Áo gia đình yêu nước, thiết kế mở màn mùa hè", when: (y) => lastMonday(y, 5) },
  { name: "Father's Day", tier: "major", leadDays: 45, angle: "Áo 'Dad' + tên con, thiết kế bố mê câu cá/BBQ, photo book tặng bố, puzzle chủ đề dụng cụ", when: (y) => nthSunday(y, 6, 3) },
  { name: "Independence Day (July 4th)", tier: "mid", leadDays: 30, angle: "Áo gia đình yêu nước, thiết kế 'All-American kid', puzzle tên cờ Mỹ", when: (y) => d(y, 7, 4) },
  { name: "Back to School", tier: "season", leadDays: 35, angle: "Nhãn tên, áo ngày đầu đi học, quà giáo viên, storybook năm học mới", when: (y) => d(y, 8, 5) },
  { name: "National Dog Day", tier: "niche", leadDays: 21, angle: "Áo dog mom/dad, gối tên chó, thiết kế theo giống chó", when: (y) => d(y, 8, 26) },
  { name: "Grandparents Day", tier: "niche", leadDays: 30, angle: "Áo 'Grandma/Grandpa est.', thiết kế tên cháu, photo book cháu tặng ông bà", when: (y) => { const laborDay = nthDow(y, 9, 1, 1); return new Date(laborDay.getTime() + 6 * 86400000); } },
  { name: "Halloween", tier: "major", leadDays: 40, angle: "Áo Halloween trẻ em + tên, storybook ma mị dễ thương, áo gia đình hoá trang, thiết kế trick-or-treat", when: (y) => d(y, 10, 31) },
  { name: "National Cat Day", tier: "niche", leadDays: 21, angle: "Áo cat mom, thiết kế tên mèo, gối dấu chân", when: (y) => d(y, 10, 29) },
  { name: "Veterans Day", tier: "mid", leadDays: 25, angle: "Áo tri ân cựu binh trong gia đình, thiết kế cờ", when: (y) => d(y, 11, 11) },
  { name: "Thanksgiving", tier: "mid", leadDays: 35, angle: "Áo gia đình 'Thankful', thiết kế tên mùa thu, gối 'Grateful'", when: thanksgiving },
  { name: "Black Friday / Cyber Monday", tier: "major", leadDays: 30, angle: "Cuối tuần traffic đỉnh — restock best-seller, bundle quà, dồn ngân sách ads (sự kiện BÁN HÀNG, không phải chủ đề thiết kế)", when: (y) => new Date(thanksgiving(y).getTime() + 86400000) },
  { name: "Christmas", tier: "major", leadDays: 60, angle: "Mùa POD lớn nhất năm: thiết kế kiểu ornament cá nhân hoá, storybook Giáng sinh + tên bé, áo pyjama gia đình, chủ đề tất tên, puzzle kỷ niệm", when: (y) => d(y, 12, 25) },
  { name: "New Year", tier: "mid", leadDays: 21, angle: "Thiết kế 'Hello {year}', quà ảnh tổng kết năm của gia đình, năm mới đầu đời của bé", when: (y) => d(y + 1, 1, 1) },
];

export function upcomingGiftEvents(now = new Date(), horizonDays = 75, max = 8): GiftEvent[] {
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const out: GiftEvent[] = [];
  for (const def of DEFS) {
    // Sự kiện của năm nay đã qua → lấy của năm sau (nằm ngoài horizon thì bị lọc ở dưới)
    for (const y of [now.getUTCFullYear(), now.getUTCFullYear() + 1]) {
      const dt = def.when(y);
      const daysLeft = Math.round((dt.getTime() - today) / 86400000);
      if (daysLeft < 0 || daysLeft > horizonDays) continue;
      const phase: GiftEvent["phase"] = daysLeft > def.leadDays ? "radar" : daysLeft > 21 ? "design" : daysLeft > 10 ? "ads" : "lastcall";
      out.push({
        name: def.name, tier: def.tier, leadDays: def.leadDays, daysLeft, phase,
        date: dt.toISOString().slice(0, 10),
        angle: def.angle.replace("{year}", String(dt.getUTCFullYear())),
      });
      break; // mỗi sự kiện chỉ lấy 1 lần (lần xuất hiện gần nhất)
    }
  }
  out.sort((a, b) => a.daysLeft - b.daysLeft);
  return out.slice(0, max);
}
