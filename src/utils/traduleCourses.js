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
  const pathPart = c ? coursePath(c.region, c.label) : t.allPath;
  const q = `utm_source=maeilg&utm_medium=blog&utm_campaign=${encodeURIComponent(String(campaign ?? 'blog'))}`;
  return { url: `${t.base}${pathPart}?${q}`, course: c, isAll: !c };
}

/** 코스 페이지 경로 — 표에 있는 지역·라벨만 정본(색인되는) 주소가 된다. */
export function coursePath(region, label) {
  return `/course/${encodeURIComponent(region)}/${encodeURIComponent(label)}`;
}

// ── 깨진 코스 링크 차단 (D-177) ──────────────────────────────────────────────
// 트레쥴은 예전에 숫자 주소(/course/하노이/3)를 라벨 주소로 308 리다이렉트했지만(2026-09 확인),
// 지금은 숫자 주소에 200 + "코스를 찾을 수 없어요" + noindex 로 답한다. 표에 없는 라벨
// (/course/청주/1박2일 등)도 200 + "코스를 준비하고 있어요" + noindex 다. 즉 상태코드만 보면
// 정상으로 보이지만 사람·검색엔진에는 빈 페이지이고, GSC 색인 제외(NOINDEX) 알림의 원인이 된다.
// 그래서 발행 직전 본문 HTML 을 표(table of indexed courses) 기준으로 한 번 더 훑어
// 표 밖 코스 주소는 /course/all 로 바꾼다 — 어떤 코드 경로가 링크를 만들었든 막힌다.
const COURSE_URL_RE = /https?:\/\/(?:www\.)?tradule\.co\.kr\/course\/[^\s"'<>()]*/g;

/** URL 한 개를 표 기준으로 분류한다. 표에 있으면 null. */
function classifyCourseUrl(raw, allowed) {
  const clean = String(raw).replace(/&amp;/g, '&');
  const qIndex = clean.indexOf('?');
  const pathPart = qIndex === -1 ? clean : clean.slice(0, qIndex);
  let pathname;
  try { pathname = new URL(pathPart).pathname; } catch { return null; }
  const segments = pathname.split('/').filter(Boolean); // ['course', 지역, 라벨]
  if (segments[0] !== 'course') return null;
  if (segments.length === 1) return null;
  // /course/all(코스 모음)·/course/{지역}(지역 허브)는 코스 조합 주소가 아니므로 건드리지 않는다.
  if (segments.length === 2) return null;
  const region = decodeURIComponent(segments[1]);
  const label = decodeURIComponent(segments[2]);
  if (allowed.has(`${region}/${label}`)) return null;
  const kind = /^\d+$/.test(label) ? 'numeric' : 'unlisted';
  return { kind, path: pathname, region, label };
}

/** 본문 HTML 에서 표에 없는 트레쥴 코스 주소를 찾는다(네트워크 없음). @returns {{url,kind,path}[]} */
export function findUnindexedCourseLinks(html) {
  const allowed = new Set(loadCourseTable().courses.map((c) => `${c.region}/${c.label}`));
  const re = new RegExp(COURSE_URL_RE.source, 'g');
  const found = [];
  for (const m of String(html ?? '').matchAll(re)) {
    const bad = classifyCourseUrl(m[0], allowed);
    if (bad) found.push({ url: m[0], ...bad });
  }
  return found;
}

/**
 * 표에 없는 코스 주소를 /course/all 로 바꾼다(utm·앵커 텍스트는 그대로).
 * @returns {{html: string, rewrites: {from: string, to: string, kind: string, path: string}[]}}
 */
export function rewriteUnindexedCourseLinks(html) {
  const text = String(html ?? '');
  const allowed = new Set(loadCourseTable().courses.map((c) => `${c.region}/${c.label}`));
  const allUrl = `${loadCourseTable().base}${loadCourseTable().allPath}`;
  const re = new RegExp(COURSE_URL_RE.source, 'g');
  const rewrites = [];
  const out = text.replace(re, (raw) => {
    const bad = classifyCourseUrl(raw, allowed);
    if (!bad) return raw;
    const qIndex = raw.indexOf('?');
    const tail = qIndex === -1 ? '' : raw.slice(qIndex);
    const to = allUrl + tail;
    rewrites.push({ from: raw, to, kind: bad.kind, path: bad.path });
    return to;
  });
  return { html: out, rewrites };
}
