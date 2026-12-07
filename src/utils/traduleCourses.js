/**
 * traduleCourses.js — 블로그가 링크·호출해도 되는 트레쥴 코스 표 (D-176)
 *
 * 표: config/tradule_courses.json (지역·일수 라벨·별칭·광역 키워드). 코드에 지역을 하드코딩하지 않는다.
 *  - 표에 있는 지역: 코스 페이지 `/course/{지역}/{라벨}` 로 링크, course-brief 는 표의 일수로 글당 1회만.
 *  - 표 밖 지역·광역 키워드: `/course/all` 로만 링크, course-brief 를 부르지 않는다(트레쥴 즉석 생성·구글 무료 한도 소진 방지).
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TABLE_PATH = path.resolve(__dirname, '../../config/tradule_courses.json');

let cache = null;
export function loadCourseTable() {
  if (cache) return cache;
  const raw = JSON.parse(fs.readFileSync(TABLE_PATH, 'utf8'));
  const daysOf = (label) => Number(String(label).match(/(\d+)\s*박\s*(\d+)\s*일/)?.[2] ?? 0);
  cache = {
    base: raw.base ?? 'https://www.tradule.co.kr',
    allPath: raw.allCoursesPath ?? '/course/all',
    courses: (raw.courses ?? []).map((c) => ({ ...c, days: daysOf(c.label) })),
    aliases: raw.aliases ?? {},
    broad: raw.broadKeywords ?? [],
  };
  return cache;
}

/** 키워드에서 표의 코스를 찾는다. 광역 키워드만 있으면 null. @returns {{region,label,days,scope}|null} */
export function courseForKeyword(keyword) {
  const t = loadCourseTable();
  const kw = String(keyword ?? '');
  for (const c of t.courses) if (kw.includes(c.region)) return c;
  for (const [alias, region] of Object.entries(t.aliases)) {
    if (kw.includes(alias)) return t.courses.find((c) => c.region === region) ?? null;
  }
  return null;
}

/** 지역명(정식)으로 표의 코스. */
export function courseForRegion(region) {
  return loadCourseTable().courses.find((c) => c.region === region) ?? null;
}

/**
 * 블로그 → 트레쥴 링크. utm_source=maeilg 고정, utm_campaign 은 글 식별값.
 * 표에 없는 지역이면 /course/all.
 */
export function traduleLink(region, campaign) {
  const t = loadCourseTable();
  const c = region ? courseForRegion(region) : null;
  const pathPart = c ? `/course/${encodeURIComponent(c.region)}/${encodeURIComponent(c.label)}` : t.allPath;
  const q = `utm_source=maeilg&utm_medium=blog&utm_campaign=${encodeURIComponent(String(campaign ?? 'blog'))}`;
  return { url: `${t.base}${pathPart}?${q}`, course: c, isAll: !c };
}
