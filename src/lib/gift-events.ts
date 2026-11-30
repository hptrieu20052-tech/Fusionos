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
  { name: "Valentine's Day", tier: "major", leadDays: 45, angle: "Couple & family love gifts: custom name puzzles, 'I love you' storybooks, matching tees, embroidered pillows with names/dates", when: (y) => d(y, 2, 14) },
  { name: "International Women's Day", tier: "mid", leadDays: 25, angle: "Gifts for mom/grandma/wife: empowering quotes, floral name designs", when: (y) => d(y, 3, 8) },
  { name: "St. Patrick's Day", tier: "mid", leadDays: 30, angle: "Shamrock name tees, 'Lucky' family shirts, Irish family name designs", when: (y) => d(y, 3, 17) },
  { name: "Easter", tier: "mid", leadDays: 35, angle: "Easter basket stuffers: personalized bunny storybooks, name puzzles, kids' Easter tees", when: easter },
  { name: "National Pet Day", tier: "niche", leadDays: 21, angle: "Pet-portrait gifts: dog/cat mom tees, pet name pillows, paw-print designs", when: (y) => d(y, 4, 11) },
  { name: "Teacher Appreciation Week", tier: "niche", leadDays: 30, angle: "Teacher gifts: 'Best Teacher' tees & totes, classroom name signs, thank-you books", when: (y) => nthDow(y, 5, 1, 1) },
  { name: "Nurses Week", tier: "niche", leadDays: 30, angle: "Nurse appreciation: nurse name tees, badge-themed designs, thank-you gifts", when: (y) => d(y, 5, 6) },
  { name: "Mother's Day", tier: "major", leadDays: 45, angle: "Top POD event: 'Mama' tees with kids' names, photo books for mom, embroidered pillows, name puzzles from kids", when: (y) => nthSunday(y, 5, 2) },
  { name: "Graduation season", tier: "season", leadDays: 40, angle: "Class of {year} tees, graduation storybooks, name frames for grads", when: (y) => d(y, 5, 20) },
  { name: "Memorial Day", tier: "mid", leadDays: 21, angle: "Patriotic family tees, summer-kickoff designs", when: (y) => lastMonday(y, 5) },
  { name: "Father's Day", tier: "major", leadDays: 45, angle: "'Dad' tees with kids' names, fishing/grill-dad designs, photo books for dad, toolbox-theme puzzles", when: (y) => nthSunday(y, 6, 3) },
  { name: "Independence Day (July 4th)", tier: "mid", leadDays: 30, angle: "Patriotic family shirts, 'All-American kid' designs, flag name puzzles", when: (y) => d(y, 7, 4) },
  { name: "Back to School", tier: "season", leadDays: 35, angle: "Name labels, first-day-of-school tees, teacher gifts, school-year storybooks", when: (y) => d(y, 8, 5) },
  { name: "National Dog Day", tier: "niche", leadDays: 21, angle: "Dog mom/dad tees, dog name pillows, breed-specific designs", when: (y) => d(y, 8, 26) },
  { name: "Grandparents Day", tier: "niche", leadDays: 30, angle: "'Grandma/Grandpa est.' tees, grandkids-name designs, photo books from grandkids", when: (y) => { const laborDay = nthDow(y, 9, 1, 1); return new Date(laborDay.getTime() + 6 * 86400000); } },
  { name: "Halloween", tier: "major", leadDays: 40, angle: "Kids' Halloween tees with names, spooky-cute storybooks, family costume shirts, trick-or-treat designs", when: (y) => d(y, 10, 31) },
  { name: "National Cat Day", tier: "niche", leadDays: 21, angle: "Cat mom tees, cat name designs, paw pillows", when: (y) => d(y, 10, 29) },
  { name: "Veterans Day", tier: "mid", leadDays: 25, angle: "Veteran family honor tees, flag designs", when: (y) => d(y, 11, 11) },
  { name: "Thanksgiving", tier: "mid", leadDays: 35, angle: "Family matching 'Thankful' tees, fall name designs, 'Grateful' pillows", when: thanksgiving },
  { name: "Black Friday / Cyber Monday", tier: "major", leadDays: 30, angle: "Peak traffic weekend — best-sellers restock, gift bundles, ads budget peak (not a design theme, a SALES event)", when: (y) => new Date(thanksgiving(y).getTime() + 86400000) },
  { name: "Christmas", tier: "major", leadDays: 60, angle: "Biggest POD season: personalized ornaments-style designs, Christmas storybooks with child's name, family pajama-style tees, name stockings-theme, keepsake puzzles", when: (y) => d(y, 12, 25) },
  { name: "New Year", tier: "mid", leadDays: 21, angle: "'Hello {year}' designs, family year-review photo gifts, baby's first New Year", when: (y) => d(y + 1, 1, 1) },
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
