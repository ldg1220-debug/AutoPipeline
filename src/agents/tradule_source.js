/**
 * tradule_source.js — 트레쥴 코스 API 연동 (Part 1.7)
 *
 * GET {TRADULE_API_BASE}/api/content/course-brief?region=&days=
 * 를 호출해 실제 평점·리뷰수·동선 데이터를 keywordData.contents[].trip_data에 주입한다.
 * blog_content_enhancer.js의 pass3Body는 이미 content.trip_data를 프롬프트에 배선해뒀으므로
 * 이 필드만 채우면 코드 수정 없이 실데이터가 본문에 반영된다.
 *
 * C-2 계약 (2026-09-22 재정정 — 작업지시서 "제 노이즈 필터가 경주를 죽였습니다"):
 *   - 평점 없는 스팟은 제외한다 (노이즈·진짜 명소를 가르는 기준은 지역명이 아니라
 *     평점이었음 — "경주 황리단길"처럼 지명이 이름에 들어있어도 평점이 있으면 유지).
 *   - 평점 있는 스팟이 6개 미만이면 days를 하나씩 줄여 재시도하고, 그래도 미달이면
 *     해당 키워드는 글을 쓰지 않고 스킵한다.
 *   - 일자 간 마지막→첫 스팟 좌표 거리가 100km를 넘으면(도시 변경 의심) 스킵한다.
 *   - 평점·리뷰수·거리·이동시간은 응답값만 사용 — 창작 금지.
 *   - appUrl을 글당 1회 링크.
 *   - API 실패 시 throw하지 않고 스킵한다 (파이프라인 전체를 막지 않음).
 */
import { inferSpotKind } from '../utils/dayCard.js';
import { fileURLToPath } from 'url';
import path from 'path';
import fs from 'fs';
import axios from 'axios';
import { config } from '../config/index.js';
import logger from '../utils/logger.js';
import { writeJSON } from '../utils/fileIO.js';
import { REGION_PROFILES } from '../data/regionProfiles.js';
import { searchRegionSpots } from '../utils/factSearch.js';
import { traduleHeaders } from '../utils/traduleHttp.js';
import { courseForKeyword } from '../utils/traduleCourses.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname  = path.dirname(__filename);

// 2026-09-18: 트레쥴 공식 /api/content/regions(198곳, PR #227)를 직접 호출해 확인한 뒤
// 그 응답을 스냅샷으로 저장한 파일 — src/data/tradule_regions.json (scripts/
// refresh-tradule-regions.js로 재조회 가능). "나트랑"(공식 표기 "냐짱")·"치앙마이"
// (공식 목록에 없음)처럼 표기가 다르거나 실제로 지원 안 되는 지역이 하드코딩에 섞여
// 있었던 것으로 확인됨. 발리·괌·싱가포르·세부처럼 이 공식 목록에도 없는 지역은
// 여전히 제외 상태 그대로 유지된다.
//
// 2026-09-22 정정(작업지시서): 응답의 domestic/overseas 각 항목은 { name, parent }
// 구조다(예: { name:"종로", parent:"서울" }). 처음엔 name만 뽑아 평탄화했는데, 그러면
// "서울"·"부산"·"제주"·"인천"처럼 트레쥴이 구 단위(parent)로만 갖고 있는 대형 지역이
// 통째로 빠진다 — course-brief?region=서울로 실제 호출하면 200이 오는데도(실측 확인)
// name 목록에 없다는 이유로 "지역 매칭 실패"가 났었다. 스냅샷은 원본 구조({name,parent})
// 그대로 저장하고, 여기서 자식(name)·부모(parent) 두 집합을 모두 만든다.
const REGIONS_DATA_PATH = path.resolve(__dirname, '../data/tradule_regions.json');
function loadRegionsSnapshot() {
  try {
    const raw = JSON.parse(fs.readFileSync(REGIONS_DATA_PATH, 'utf8'));
    return { domestic: raw.domestic ?? [], overseas: raw.overseas ?? [] };
  } catch (err) {
    logger.warn(`[tradule_source] tradule_regions.json 로드 실패, 빈 목록으로 진행: ${err.message}`);
    return { domestic: [], overseas: [] };
  }
}
const REGIONS_SNAPSHOT = loadRegionsSnapshot();

const COURSE_BRIEF_PATH = '/api/content/course-brief';

// 2026-09-22 C-2 상향(작업지시서 "일본 여행 → 일본은 통과시키면 안 됩니다" §5): 예전
// 기준(3곳)이 국가/광역권 단위 오매칭까지 전부 통과시키고 있었음(일본 4곳, 전라 5곳
// 다 3곳보다 많아 그대로 발행 대상이 됨). 지역 매칭 자체를 화이트리스트로 막은 뒤에도
// 남는 사고(예: 지역명 그대로 포함된 스팟, 평점 없는 스팟 과반)를 한 번 더 거른다.
const MIN_SPOTS = 6;
// 리뷰 수가 이 미만이면 평점을 신뢰할 수 없다고 보고 본문 인용 대상에서 제외한다.
// (실측: 경주 "황남시장 ★2.5 (리뷰 2)" — 트레쥴 원본 수정과 무관하게 여기서도 방어)
const MIN_REVIEW_COUNT_FOR_RATING = 30;
// 좌표 기준 같은 코스 안에서 날짜가 바뀔 때 이 거리(km)를 넘으면 도시가 바뀐 것으로
// 보고 스킵한다 — totalDistanceKm이 "일자 내 이동만" 합산해서 이런 구간(예: 도쿄→교토
// 약 370km)이 누락된 채 "총 이동 72.6km" 같은 명백한 오류 문장이 나가는 것을 막는다.
const MAX_INTER_DAY_JUMP_KM = 100;

// ── 트레쥴 지역 트리 — 임의 파싱 대신 트레쥴 공식 목록으로만 매칭한다 ──────────
// DOMESTIC_REGIONS/OVERSEAS_REGIONS는 "자식(구체적)" 지역명 배열 — 기존 계약(문자열
// 배열) 그대로 유지해 keyword_miner.js의 시드 생성 등 기존 호출부를 안 건드린다.
// 목록이 비어있으면(파일 로드 실패) 지역 매칭이 전부 실패하므로 최소한의 폴백을 둔다.
const FALLBACK_DOMESTIC = ['서울', '부산', '제주', '인천', '경주', '강릉', '전주', '여수', '통영', '속초', '춘천', '양양', '군산', '목포', '거제', '남해', '담양'];
const FALLBACK_OVERSEAS = ['후쿠오카', '오사카', '도쿄', '삿포로', '나고야', '오키나와', '방콕', '다낭', '타이베이', '상하이', '홍콩'];
const domesticNames = REGIONS_SNAPSHOT.domestic.map((r) => (typeof r === 'string' ? r : r.name)).filter(Boolean);
const overseasNames = REGIONS_SNAPSHOT.overseas.map((r) => (typeof r === 'string' ? r : r.name)).filter(Boolean);
export const DOMESTIC_REGIONS = domesticNames.length ? domesticNames : FALLBACK_DOMESTIC;
export const OVERSEAS_REGIONS = overseasNames.length ? overseasNames : FALLBACK_OVERSEAS;
export const REGION_TREE = [...DOMESTIC_REGIONS, ...OVERSEAS_REGIONS];

// 부모(광역) 지역명 — "서울"·"부산"·"제주"·"인천" 등. course-brief가 실제로 200을 주는
// 것을 실측 확인함(2026-09-22, D-039). DOMESTIC_PARENT_REGIONS/OVERSEAS_PARENT_REGIONS는
// "해외 여부 판정용" 전체 부모 목록 — 여기엔 국가명(일본/독일 등)·국내 광역권(경기/강원/
// 충청/전라/경상)까지 전부 들어있다.
const domesticParents = [...new Set(REGIONS_SNAPSHOT.domestic.map((r) => r?.parent).filter(Boolean))];
const overseasParents = [...new Set(REGIONS_SNAPSHOT.overseas.map((r) => r?.parent).filter(Boolean))];
export const DOMESTIC_PARENT_REGIONS = domesticParents;
export const OVERSEAS_PARENT_REGIONS = overseasParents;

// 2026-09-22 재정정(작업지시서 "일본 여행 → 일본은 통과시키면 안 됩니다"): 위 전체
// 부모 목록을 키워드 매칭에 그대로 쓰면 "일본 여행"이 region=일본으로, "전라 여행"이
// region=전라로 매칭돼버린다. 실측 확인: course-brief는 국가/광역권 단위로 호출하면
// 응답을 주긴 하지만 totalDistanceKm이 "일자 내 이동만" 합산한 값이라 도시가 바뀌는
// 날(예: 도쿄→교토 약370km)은 그 구간이 통째로 누락된다 — "일본 2박3일 총 72.6km"
// 같은 명백한 오류 문장이 나간다. 국내는 시 단위(서울/부산/인천/제주)만 실제로 도시
// 하나 안에서 동선이 성립함을 확인했고, 경기/강원/충청/전라/경상 같은 광역권은 여러
// 도시가 뒤섞여(예: "전라" 응답에 "쿠팡 전라광주2,5센터 카페" 같은 지역명 문자열
// 검색 결과가 섞임) 국가 단위와 같은 문제였다. 그래서 매칭용 부모 목록은 이 4곳으로만
// 화이트리스트한다 — 해외 국가는 전부 제외.
const MATCHABLE_PARENT_REGIONS = ['서울', '부산', '인천', '제주'].filter((r) => domesticParents.includes(r));

/** trip_data.region(또는 키워드에서 추출한 지역명)이 해외인지 판정한다. 부모(국가명)도 포함. */
export function isOverseasRegion(region) {
  return OVERSEAS_REGIONS.includes(region) || overseasParents.includes(region);
}

// 2026-09-23(작업지시서 "코타키나발루는 이미 됩니다" §4): cli.js에만 있던
// REGION_ALIASES가 여기(extractRegion)엔 없어서, cli.js가 "발리"를 화면에
// "우붓"으로 보여주고 확인까지 받아놓고도 실제로 파이프라인에 넘기는 키워드
// 원문은 "발리 5박 6일"이라 extractRegion()이 다시 매칭 실패 → course-brief에
// region=발리로 그대로 나가 404 → 웹 검색 폴백까지 갔다가 스킵되는 사고가
// 실측 확인됐다. cli.js와 동일한 별칭을 여기서도 적용해 키워드 매칭 단계부터
// "우붓"으로 정규화되게 한다 — 트레쥴에 공식 aliases가 오면 그쪽으로 교체.
const REGION_ALIASES = {
  '나트랑':   '냐짱',
  '타이페이': '타이베이',
  '호치민':   '호찌민',
  '발리':     '우붓',
  '코타':     '코타키나발루',
};

/**
 * 키워드 앞부분에서 트레쥴 지역과 일치하는 지역명을 추출한다.
 * 자식(구체적) 지역명을 먼저 찾고, 없으면 매칭 가능한 부모(서울/부산/인천/제주)만
 * 찾는다 — "홍대"가 있으면 "서울"보다 "홍대"를 우선한다(작업지시서 2026-09-22 §3).
 * 국내 광역권(경기/강원/충청/전라/경상)·해외 국가명은 매칭 대상에서 제외한다(같은 날
 * 안에서도 도시가 바뀌어 동선 데이터가 부정확해지는 문제 — 위 주석 참고). 각 단계
 * 안에서는 가장 긴 이름이 우선("서울" vs "서울숲" 같은 오매칭 방지).
 */
export function extractRegion(keyword) {
  for (const [alias, official] of Object.entries(REGION_ALIASES)) {
    if (keyword.includes(alias) && REGION_TREE.includes(official)) return official;
  }

  const childMatch = REGION_TREE
    .filter((region) => keyword.includes(region))
    .sort((a, b) => b.length - a.length)[0];
  if (childMatch) return childMatch;

  const parentMatch = MATCHABLE_PARENT_REGIONS
    .filter((region) => keyword.includes(region))
    .sort((a, b) => b.length - a.length)[0];
  return parentMatch ?? null;
}

// 2026-09-25(작업지시서 "휴양지 글은 일수 상한과 구성이 다릅니다" §1, 짝 지시서
// "코스일수 5일까지 확장" 배포 확인 후 착수): /api/content/regions 응답에
// style: "city" | "resort" 가 실측 확인됨(예: "오사카"→city, "세부"→resort).
// course-brief도 스타일별 상한을 강제한다(실측: 오사카 days=6 → 400
// "days exceeds this region's style limit"(city, maxDays:5), 세부는 days=7까지
// 허용 — 다만 세부는 아직 스팟 데이터가 6~7일치를 못 채워 422 insufficient_spots가
// 날 수 있음, 이건 상한 문제가 아니라 데이터 커버리지 문제). city=5, resort=7로
// 로컬 상한도 맞춘다. name(자식)에 없으면 parent(광역/국가) 기준 샘플 스타일로
// 폴백 — MATCHABLE_PARENT_REGIONS(서울/부산/인천/제주)는 모두 style:"city"로
// 확인됨.
const STYLE_MAX_DAYS = { city: 5, resort: 7 };
const DEFAULT_MAX_DAYS = 3; // 스타일 정보가 없는 지역(구 스냅샷·미분류)의 안전 기본값
const regionStyleByName = new Map();
const regionStyleByParentSample = new Map();
for (const r of [...REGIONS_SNAPSHOT.domestic, ...REGIONS_SNAPSHOT.overseas]) {
  if (r?.name && r?.style) regionStyleByName.set(r.name, r.style);
  if (r?.parent && r?.style && !regionStyleByParentSample.has(r.parent)) {
    regionStyleByParentSample.set(r.parent, r.style);
  }
}
function regionMaxDays(region) {
  const style = regionStyleByName.get(region) ?? regionStyleByParentSample.get(region);
  return STYLE_MAX_DAYS[style] ?? DEFAULT_MAX_DAYS;
}

/** trip_data.style로 내려보낼 "city"|"resort"|null — 본문 구성·제목 패턴을 다르게 할 때 사용(§2·§3). */
export function regionStyle(region) {
  return regionStyleByName.get(region) ?? regionStyleByParentSample.get(region) ?? null;
}

/**
 * 키워드에서 "1박2일"/"2박3일"/"3박4일"/"당일치기" 등을 days로 환산한다. 기본 1일.
 * 2026-09-22 정정(실측): "오사카, USJ, 2박 3일" → 기존 로직은 밤 수(nights)만 보고
 * "1박 이상이면 무조건 days=2"로 상한을 걸었는데, 이게 틀렸다 — 정규식이 이미
 * 캡처한 일수(match[2])를 버리고 있었으므로 그걸 그대로 쓴다. API 상한은
 * 지역 스타일마다 달라(city=5, resort=7 — 2026-09-25 확장) 여기서는 걸지 않고
 * resolveDays()에서 지역별로 건다.
 */
function extractDays(keyword) {
  if (/당일|하루/.test(keyword)) return 1;
  const match = keyword.match(/(\d+)\s*박\s*(\d+)\s*일/);
  if (match) {
    const nights = Number(match[1]);
    const days = Number(match[2]);
    // D-153: 3박5일→days=4, 4박6일→days=5 (트레쥴 페이지 "3박4일·3박5일" 병기와 일치). 5박7일은 7 그대로.
    if (nights >= 3 && nights <= 4 && days === nights + 2) return nights + 1;
    return Math.max(days || 1, 1);
  }
  return 1;
}

/**
 * A-3(작업지시서 §A): keyword_miner의 조합 차단(A-2)을 --force-keyword로 우회한 경우를 막는
 * 2차 방어. REGION_PROFILES에 등록된 지역이면 extractDays() 결과가 최소 일정 미만일 때
 * (예: "오사카 당일치기" → days=1) 최소값으로 강제 조정하고 경고 로그를 남긴다.
 * 조용히 바꾸면 나중에 왜 다른 일정으로 나갔는지 추적이 안 되므로 반드시 로그를 남긴다.
 *
 * 2026-09-28(작업지시서 "maxDays 단위 버그는 경주만의 문제가 아닙니다" §3): 이전엔
 * 여기서 profile.maxDays로도 상한을 걸었는데, REGION_PROFILES의 maxDays는 이 파일
 * 밖 DAY_PATTERNS(키워드 시드 생성용, "2박3일 코스": {days:2}처럼 "박" 단위)와 같은
 * 값을 재사용하고 있어 여기(실제 일수 비교)와 단위가 안 맞았다 — 경주만의 문제가
 * 아니라 여수·통영·순천·거제·속초 전부 실측으로 3일 데이터가 충분한데도 2일로
 * 깎였다(작업지시서 실측 표 참고). 값을 지역마다 고치는 대신, 상한 비교 자체를
 * 없애고 트레쥴이 이미 하고 있는 판정(도시형 ≤5일·휴양형 ≤7일·스팟 부족 시 422)에
 * 맡긴다 — 아래 regionMaxDays()의 스타일 기반 클램프가 그 역할을 한다. minDays
 * (당일치기 차단 같은 "비현실적으로 짧은 조합" 방지)는 그대로 유지한다.
 */
function resolveDays(region, keyword) {
  const raw = extractDays(keyword);
  const profile = REGION_PROFILES[region];
  const maxDays = regionMaxDays(region);

  let resolved = raw;
  if (profile && raw < profile.minDays) {
    logger.warn(`[sanity] "${region} ${keyword}"(days=${raw})은 비현실적 → days=${profile.minDays}로 조정`);
    resolved = profile.minDays;
  }
  // 지역 스타일별 상한(city=5, resort=7, 미분류=3)에 최종 클램프 — REGION_PROFILES의
  // maxDays(단위가 다른 값)는 더 이상 여기서 쓰지 않는다.
  return Math.min(resolved, maxDays);
}

// 첫 호출은 콜드 스타트 + 캐시 미스 + Google 라이브 조회가 겹치면 8초를 넘길 수 있음(실측:
// 1차 실행 timeout×2 → 2분 뒤 재실행 시 캐시 히트로 즉시 응답). API 문제가 아니라 타임아웃
// 설정 문제이므로 30초로 넉넉히 잡는다.
const COURSE_BRIEF_TIMEOUT_MS = 30000;
const RETRY_GAP_MS = 3000; // 콜드 스타트 회복 시간을 두고 재시도

// D-160(AUTOPI2 B-1): 마지막 조회가 "일시 불가"(503·타임아웃·네트워크 오류)였는지. 422(스팟 부족, 영구)와 구분해 희소 지역 기록에서 뺀다.
let lastCourseBriefTransient = null;
export function lastCourseBriefTransientReason() { return lastCourseBriefTransient; }

async function fetchCourseBrief(region, days) {
  lastCourseBriefTransient = null;
  try {
    const apiBase = config.tradule?.apiBase || 'https://www.tradule.co.kr';
    const res = await axios.get(`${apiBase}${COURSE_BRIEF_PATH}`, {
      params: { region, days },
      headers: traduleHeaders(),
      timeout: COURSE_BRIEF_TIMEOUT_MS,
    });
    return res.data ?? null;
  } catch (err) {
    const status = err?.response?.status;
    if (status === 503 || status == null || status >= 500) lastCourseBriefTransient = status === 503 ? '트레쥴 일시 불가(503)' : `트레쥴 일시 불가(${status ?? err.code ?? '응답 없음'})`;
    logger.warn(`[tradule_source] "${region}"(${days}일) 코스 조회 실패: ${err.message}${lastCourseBriefTransient ? ` — ${lastCourseBriefTransient}, 이번 실행에서만 건너뜀` : ''}`);
    return null;
  }
}

export async function fetchCourseBriefWithRetry(region, days) {
  let result = await fetchCourseBrief(region, days);
  if (!result) {
    await new Promise((r) => setTimeout(r, RETRY_GAP_MS));
    result = await fetchCourseBrief(region, days);
  }
  return result;
}

/**
 * 리뷰 수가 적어 신뢰할 수 없는 평점을 null로 치환한다 (장소 자체는 코스에 유지).
 * 응답값만 쓰는 C-2 원칙을 지키면서, 신뢰도 낮은 값이 본문에 그대로 실리는 것만 막는다.
 */
/**
 * D-134(트레쥴 #298 v32): 구간 단위 출처. distanceSource는 "route" | "straight" | "mixed"이고 spots[i].toNextSource가 구간별 "route" | "straight"다.
 * 직선거리 구간(toNextSource 'straight', 또는 toNextSource가 없는 구버전 응답에서 distanceSource가 'straight')은 분·수단이 추정값이라 null로 비워
 * 이후 모든 단계가 "시간 없는 구간"으로 일관되게 다루게 한다(route 구간은 그대로 분 표기). toNextFallback 'driving'은 차량으로 대체한 구간(표기 "차량 기준").
 */
export function normalizeLegSources(spots, distanceSource) {
  return (spots ?? []).map((sp) => {
    const src = sp.toNextSource ?? (distanceSource === 'straight' ? 'straight' : 'route');
    const out = { ...sp, toNextSource: sp.toNextSource ?? (sp.toNextMinutes == null && sp.toNextMode == null ? undefined : src) };
    if (src === 'straight' && sp.toNextMinutes != null) { out.toNextMinutes = null; out.toNextMode = null; out.toNextSource = 'straight'; }
    if (sp.toNextFallback === 'driving' && out.toNextSource !== 'straight') out.toNextMode = 'car'; // 차량 대체 구간 — 게이트가 "대중교통 N분"을 정답으로 보지 않게
    return out;
  });
}

export function sanitizeSpots(spots) {
  return (spots ?? []).map((spot) => {
    const reviewCount = spot.reviewCount ?? null;
    const trustworthy = typeof reviewCount === 'number' && reviewCount >= MIN_REVIEW_COUNT_FOR_RATING;
    return {
      ...spot,
      rating:      trustworthy ? spot.rating : null,
      reviewCount: trustworthy ? spot.reviewCount : null,
      // 마지막 스팟은 toNextMinutes가 null로 옴 — 그대로 유지, 본문 작성 시
      // "다음 장소까지" 문장을 만들지 말라고 prompts/blog_pass3_body.md에서 지시함.
    };
  });
}

/** 위경도 두 점 사이 거리(km) — 일자 간 도시 이동 감지용(§5 마지막 항목). */
function haversineKm(lat1, lng1, lat2, lng2) {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/**
 * spot 응답의 위경도 필드 — 실측 확인(2026-09-22, 작업지시서 "매칭 실패는 '통과'가
 * 아니라 '스킵'입니다" §1): 평탄한 `lat`/`lng` 구조이고 중첩(`latitude`,
 * `coordinate.lat` 등)은 없다. 예: { day, lat, lng, name, order, rating, ... }
 */
function spotLatLng(spot) {
  const { lat, lng } = spot ?? {};
  return typeof lat === 'number' && typeof lng === 'number' ? { lat, lng } : null;
}

/**
 * 일자 간 마지막↔첫 스팟 좌표 거리가 MAX_INTER_DAY_JUMP_KM을 넘으면 도시가 바뀐
 * 것으로 보고 true를 반환한다(§5 "마지막 항목이 국가 단위를 근본적으로 막습니다").
 * 좌표 필드를 찾을 수 없으면(응답 스키마 미확인) 판단을 보류하고 false를 반환 —
 * 응답값만 쓰는 C-2 원칙상 없는 데이터로 추측해 스킵시키지 않는다.
 */
function hasInterDayCityJump(spots) {
  const byDay = new Map();
  for (const spot of spots) {
    const day = spot.day ?? 1;
    if (!byDay.has(day)) byDay.set(day, []);
    byDay.get(day).push(spot);
  }
  const dayNumbers = [...byDay.keys()].sort((a, b) => a - b);

  for (let i = 0; i < dayNumbers.length - 1; i += 1) {
    const currentDaySpots = byDay.get(dayNumbers[i]);
    const nextDaySpots = byDay.get(dayNumbers[i + 1]);
    const from = spotLatLng(currentDaySpots[currentDaySpots.length - 1]);
    const to = spotLatLng(nextDaySpots[0]);
    if (!from || !to) continue;

    const distanceKm = haversineKm(from.lat, from.lng, to.lat, to.lng);
    if (distanceKm > MAX_INTER_DAY_JUMP_KM) return true;
  }
  return false;
}

/**
 * 평점 없는 스팟을 제외한다. 2026-09-22 재정정(작업지시서 "제 노이즈 필터가
 * 경주를 죽였습니다"): 원래 있던 filterNoisySpots(장소명에 region 문자열 포함 시
 * 제외)는 "경주 황리단길"(리뷰 7,771) 같은 진짜 명소까지 지명이 이름에 들어있다는
 * 이유로 잘라냈다 — 실측: 노이즈("전라맛집"·"경주원조콩국" 등)는 전부 평점이
 * 없고, 진짜 명소는 지명이 이름에 들어있어도 평점이 있다. 판별자는 지역명이 아니라
 * 평점이었다. 규칙을 이 하나로 통일 — sanitizeSpots() 이후(리뷰 수 부족으로 null
 * 처리된 것 포함) rating이 null인 스팟을 그냥 목록에서 제외한다.
 */
// 2026-09-29(작업지시서 "QA 통과한 세부 초안을 한 줄씩 대조했습니다" §5): 트레쥴이
// 휴양형에 해변을 최소 1곳 보장하도록 고쳤는데(#278), "평점 없는 스팟 제외"가
// 그 해변을 다시 빼버렸다 — 공용 해변·섬·폭포·공원 같은 자연 명소는 원래 평점이
// 없거나 리뷰가 적은 게 정상이다(누가 "운영"하는 장소가 아니므로). 이런 자연
// 명소는 평점이 없어도 유지한다 — 다만 프롬프트에 평점이 안 넘어가므로 본문에서
// 평점 숫자를 인용할 일도 없다(지어낼 데이터 자체가 없음).
// 2026-09-28 확장(작업지시서 "세부 초안 2차 대조" §6): "수바-배즈바스 퍼블릭
// 비치"가 여전히 빠지는 게 실측 확인됨 — "비치"(한글 음역, "해변"이 아님)가
// 패턴에 없었다. "산"·"호수" 같은 한 글자짜리 일반 단어는 다른 지명(부산 등)에
// 흔히 섞여 오탐 위험이 커서 넣지 않는다 — 지시서가 예로 든 것 중 구체적으로
// 확인된 것만 추가.
const NATURAL_LANDMARK_PATTERN = /해변|비치|beach|island|섬|폭포|falls?|공원|park/i;

function filterUnratedSpots(spots) {
  return spots.filter((spot) => {
    if (typeof spot.rating === 'number') return true;
    return NATURAL_LANDMARK_PATTERN.test(`${spot?.name ?? ''} ${spot?.category ?? ''}`);
  });
}

// 2026-09-29(작업지시서 "휴양지 4일 이상은 잠시 발행을 막아주세요" §3-②, 이어서
// "방어 필터에 공항 추가"): 트레쥴 응답에 관광지가 아니라 여행사 사무실(GEM
// Travels·Travel Cebu·Explore Cebu Tours & Travel·Cebu Daily Tours)과 교통
// 시설(막탄 세부 국제공항 등 공항·터미널)이 스팟으로 섞여 나오는 게 실측
// 확인됨 — RESORT_LONG_STAY_ENABLED=false는 4일 이상만 막으므로, 지금도
// 발행되는 "세부 2박3일" 3일 코스에도 둘째 날 방문지로 공항이 그대로 들어간다.
// "6일차엔 Travel Cebu를 방문하세요"·"둘째 날은 막탄 세부 국제공항"처럼 말이
// 안 되는 코스를 막는다. 트레쥴 쪽에 수정을 요청해뒀지만(짝 지시서), 고쳐진
// 뒤에도 방어선으로 남긴다 — 미지원 지역 웹 검색 폴백(searchRegionSpots)에도
// 같은 위험이 있으므로 여기서 한 번에 거른다.
const TRAVEL_AGENCY_PATTERN = /\b(tours?|travels?|travel\s*agency)\b|여행사|공항|airport|터미널|terminal/i;

// 2026-09-29(작업지시서 "tonextmode-null" 선행 §2): 지역 이름 그 자체가 스팟으로 내려오는 경우("세부 섬" —
// 세부 지역에 "세부 섬"이라는 실제 방문지가 아닌 지역 대표 항목)를 뺀다. 이름이 지역명 또는 지역명+섬/시와
// 정확히 같을 때만(경주 황리단길처럼 지역명이 부분 포함된 실제 명소는 D-050에서 이미 유지하기로 함).
function filterRegionSelfSpots(spots, region) {
  if (!region) return spots;
  const selfNames = new Set([region, `${region} 섬`, `${region}섬`, `${region}시`]);
  return spots.filter((spot) => !selfNames.has((spot?.name ?? '').trim()));
}

function filterTravelAgencySpots(spots) {
  return spots.filter((spot) => !TRAVEL_AGENCY_PATTERN.test(spot?.name ?? ''));
}

// 부모(국가/광역권) → 자식(구체 지역) 매핑 — 매칭 실패 시 대체 후보 제안용(§3).
const parentToChildren = new Map();
for (const r of [...REGIONS_SNAPSHOT.domestic, ...REGIONS_SNAPSHOT.overseas]) {
  if (!r?.parent || !r?.name) continue;
  if (!parentToChildren.has(r.parent)) parentToChildren.set(r.parent, []);
  parentToChildren.get(r.parent).push(r.name);
}
const childToParent = new Map();
for (const [parent, children] of parentToChildren) for (const c of children) childToParent.set(c, parent);
/** D-161: 지역(자식)의 상위 권역(국가·광역). 모르면 null. 관련 글을 같은 나라/권역으로 넓힐 때 쓴다. */
export function regionParent(region) { return childToParent.get(region) ?? null; }
const ALL_PARENTS = [...domesticParents, ...overseasParents];

/**
 * 키워드에 트레쥴 지역(자식이든, 매칭에서 제외된 국가/광역권 부모든)이 포함돼 있으면
 * 여행 키워드로 판정한다. 작업지시서 2026-09-22 "매칭 실패는 '통과'가 아니라
 * '스킵'입니다" §5: --force-keyword가 카테고리를 명시하지 않으면 기본값 'economy'로
 * 들어가는데, 이 category 문자열이 그대로 Pass1 프롬프트에 들어가 "경제 채널"
 * 페르소나를 유도하는 원인이었다(예: "일본 여행"이 category=economy로 표시되면
 * LLM이 "30대 직장인, 재테크 관심자" 식으로 드리프트). 지역명이 있으면 travel로
 * 자동 판정해 이 경로 자체를 막는다.
 */
// D-118(작업지시서 AU453E1): 코스 데이터가 못 받치는 주제형 키워드 — 지역 매칭이 안 되면 LLM 호출 전에 스킵한다.
export const TOPIC_KEYWORD_PATTERN = /축제|페스티벌|단풍|벚꽃|불꽃|야경\s*명소|가볼\s*만한\s*곳|카페|맛집/;

// D-122: trip_data로 확인할 수 없는 주제 — 지역이 있어도 항상 스킵(예: "부산 가을 축제").
// D-154: 경비·비용·예산·가격·패키지·항공권·할인·쿠폰도 trip_data에 없는 정보라 확인 불가(홍콩 3박4일 경비 → 제목·태그가 비용을 약속하는데 본문엔 비용이 없었음).
export const UNVERIFIABLE_TOPIC_PATTERN = /축제|페스티벌|단풍|벚꽃|불꽃|야경|경비|비용|예산|가격|패키지|항공권|할인|쿠폰|얼마/;
// 주제어 → 코스에 그 종류의 스팟이 3곳 이상 있어야 하는 키워드(예: "도쿄 카페 추천" → 카페 3곳).
const THEME_SPOT_RULES = [
  { word: /카페/, label: '카페', match: (sp) => inferSpotKind(sp) === '카페' },
  { word: /맛집/, label: '맛집(식사)', match: (sp) => inferSpotKind(sp) === '식사' },
  { word: /온천/, label: '온천', match: (sp) => /온천|onsen|spa|스파/i.test(sp.name ?? '') },
];

/** 주제어(카페·맛집·온천) 키워드면 코스에 그 종류 스팟이 3곳 이상인지 확인 — 부족하면 사유 문자열, 아니면 null. */
function themeMismatchReason(keyword, spots) {
  for (const rule of THEME_SPOT_RULES) {
    if (!rule.word.test(keyword ?? '')) continue;
    const n = (spots ?? []).filter(rule.match).length;
    if (n < 3) return `주제어(${rule.label})에 맞는 스팟 ${n}곳 — 코스와 주제 불일치`;
  }
  return null;
}

export function looksLikeTravelKeyword(keyword) {
  if (!keyword) return false;
  if (TOPIC_KEYWORD_PATTERN.test(keyword)) return true; // 카테고리가 economy로 가지 않게 travel 우선
  if (extractRegion(keyword)) return true;
  return ALL_PARENTS.some((p) => keyword.includes(p));
}

/**
 * 키워드가 매칭 제외 대상 부모(국가/광역권) 이름을 그대로 포함하면, 그 아래 구체
 * 지역(코스가 실제로 성립하는 자식) 후보를 몇 개 제안한다. "일본 여행" → 오사카·
 * 후쿠오카·도쿄… 식으로 대체 키워드를 골라 쓸 수 있게 로그로만 남긴다(자동 치환은
 * 하지 않음 — 어떤 도시로 좁힐지는 편집 판단이 필요하므로).
 */
function suggestChildRegions(keyword) {
  const excludedParent = ALL_PARENTS
    .filter((p) => keyword.includes(p))
    .sort((a, b) => b.length - a.length)[0];
  if (!excludedParent) return null;
  const children = parentToChildren.get(excludedParent) ?? [];
  if (children.length === 0) return null;
  return { parent: excludedParent, children: children.slice(0, 5) };
}

/**
 * 트레쥴이 지원하지 않는 지역명을 웹 검색으로 대체할 때(2026-09-23) 쓸 검색어/
 * 표시용 라벨을 만든다 — "모리셔스 5박 7일"에서 일정 표현·범용 단어를 떼어내
 * "모리셔스"만 남긴다. 못 떼어내면(모호하면) 원본 키워드를 그대로 쓴다(호출부에서
 * 폴백).
 */
function guessRegionLabel(keyword) {
  const clean = (keyword ?? '')
    .replace(/\d+\s*박\s*\d*\s*일?|\d+\s*일(?!차)|당일치기|여행|코스|투어|일정/g, '')
    .replace(/[,&]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return clean;
}

/**
 * keywordData.contents 각 항목에 trip_data(스팟 배열)를 주입한다.
 * 2026-09-22 정정(작업지시서 "매칭 실패는 '통과'가 아니라 '스킵'입니다" §3): 지역
 * 매칭 실패 시 trip_data 없이 그냥 통과시키면, category='travel'인 코스 키워드가
 * QA 단계에서 "평점·리뷰수·거리 등 실제 수치 인용 필요"로 계속 REJECTED되는
 * 무한루프에 빠진다(수치는 trip_data에만 있는데 trip_data가 없으니 영원히 통과
 * 못함). travel 키워드는 trip_data를 못 붙이면 발행 대상에서 제외한다. category가
 * travel이 아닌 일반 키워드(경제 등)는 애초에 trip_data가 필요 없으므로 그대로
 * 통과시킨다 — 전체 키워드를 다 스킵하면 안 됨.
 * API 실패 / 응답 실패 / spots 6개 미만인 항목도 동일하게 skip_reason만 남기고
 * 통과시킨다 — 이후 단계(enhanceAllBlogDrafts 등)에서 skip_reason이 있는 항목은
 * 글을 쓰지 않도록 걸러야 한다 (C-2 계약).
 */
export async function attachTripData(keywordData) {
  const contents = keywordData.contents ?? [];
  if (contents.length === 0) return keywordData;

  const rawResponses = {};
  const updated = [];
  let themeSkipped = false;

  for (const item of contents) {
    // D-176: 트레쥴 코스 표(config/tradule_courses.json)에 있는 지역·일수로만 course-brief를 부른다.
    // 표 밖 지역·광역 키워드는 API를 부르지 않고(트레쥴 즉석 생성·구글 무료 한도 소진 방지) trip_data 없이 통과 — 링크는 /course/all.
    const tableCourse = courseForKeyword(item.keyword ?? '');
    if (item.category === 'travel' || tableCourse) {
      if (!tableCourse) {
        logger.info(`[tradule_source] "${item.keyword}" → 트레쥴 코스 표 밖 — course-brief 호출 안 함, 링크는 /course/all`);
        updated.push({ ...item, tradule_link_all: true });
        continue;
      }
      const kwDays = /\d+\s*박\s*\d+\s*일|당일|하루/.test(item.keyword ?? '') ? extractDays(item.keyword ?? '') : tableCourse.days;
      if (kwDays !== tableCourse.days) {
        const msg = `트레쥴 코스 일수와 다름 — ${tableCourse.region}은(는) ${tableCourse.label} 코스만 있음(표에 없는 일수는 호출하지 않음)`;
        logger.warn(`[tradule_source] "${item.keyword}" → ${msg} → 스킵`);
        updated.push({ ...item, skip_reason: msg });
        continue;
      }
    }
    if (!tableCourse) { updated.push(item); continue; } // 표 밖(여행 아닌 키워드 포함)은 어떤 경우에도 트레쥴 API를 부르지 않는다
    const region = tableCourse.region;
    if (region && UNVERIFIABLE_TOPIC_PATTERN.test(item.keyword ?? '')) {
      const msg = '주제(축제·단풍·벚꽃·야경 등)는 코스 데이터로 확인할 수 없음 — 현재 미지원(도시+일수 형태로: 예) 통영 1박 2일)';
      logger.warn(`[tradule_source] "${item.keyword}" → ${msg} → LLM 호출 없이 스킵`);
      updated.push({ ...item, skip_reason: msg });
      continue;
    }
    if (!region && TOPIC_KEYWORD_PATTERN.test(item.keyword ?? '')) {
      const msg = '코스 데이터가 없는 주제형 키워드 — 현재 미지원(도시+일수 형태로: 예) 통영 1박 2일)';
      logger.warn(`[tradule_source] "${item.keyword}" → ${msg} → LLM 호출 없이 스킵`);
      updated.push({ ...item, skip_reason: msg });
      continue;
    }
    if (!region) {
      if (item.category === 'travel') {
        // 2026-09-23(작업지시서 "물어놓고 스킵하면 안 됩니다" §5): "지역 매칭 실패"
        // 하나로 뭉뚱그리면 "코타키나발루"(트레쥴 미지원 도시)와 "일본"(국가 단위라
        // 의도적으로 제외)이 같은 사유로 찍혀 진단이 안 된다. 키워드에 제외된
        // 국가/광역권 이름이 그대로 포함돼 있는지로 원인을 나눈다.
        const suggestion = suggestChildRegions(item.keyword ?? '');
        const isExcludedParent = Boolean(suggestion);
        let webSearchTriedButShort = false;

        // 2026-09-23 추가(사용자 요청 "트레쥴에 없으면 없는대로... 인터넷 이용하면
        // 안돼?"): 국가/광역권 단위 제외(일본 등)는 그대로 스킵 유지 — 도시를
        // 구체화하지 않고 웹 검색으로 때우면 D-040이 막으려던 "다도시 뒤섞임" 문제가
        // 그대로 재발한다. 반면 "코타키나발루"처럼 트레쥴에 아예 없는 지역은 웹 검색
        // 폴백을 시도한다 — 스팟별 평점·리뷰수까지 검색 스니펫에 실제로 있는 것만
        // 뽑고(지어내지 않음), C-2와 동일하게 평점 없는 스팟 제외·최소 6곳 기준을
        // 그대로 적용한다.
        if (!isExcludedParent) {
          const webRegion = guessRegionLabel(item.keyword ?? '') || item.keyword;
          // 미매칭 지역이라 스타일을 알 수 없으므로 안전 기본 상한(3일)만 건다 —
          // 라이브 프로브(바로 아래)가 성공하면 regionMaxDays()로 다시 정확히 계산됨.
          const webDays = Math.min(Math.max(extractDays(item.keyword ?? ''), 1), DEFAULT_MAX_DAYS);

          // 2026-09-23(작업지시서 "코타키나발루는 이미 됩니다. 스냅샷이 옛것입니다"
          // §5): 스냅샷 대조만으로 "미지원"이라 단정하면, 스냅샷이 뒤처진 사이
          // 트레쥴이 이미 지원을 시작한 지역(실측: 코타키나발루)까지 웹 검색으로
          // 잘못 빠진다. 웹 검색 폴백 전에 course-brief를 직접 한 번 불러 실제로도
          // 미지원인지 라이브로 확인한다 — 성공하면 진짜 트레쥴 데이터를 쓴다
          // (더 정확하고, 좌표·거리·appUrl·지도까지 붙는다).
          const liveProbe = await fetchCourseBriefWithRetry(webRegion, webDays);
          if (liveProbe && Array.isArray(liveProbe.spots)) {
            const liveCleanSpots = filterTravelAgencySpots(filterUnratedSpots(normalizeLegSources(sanitizeSpots(liveProbe.spots), liveProbe.distanceSource)));
            if (liveCleanSpots.length >= MIN_SPOTS && !hasInterDayCityJump(liveCleanSpots)) {
              logger.info(`[tradule_source] "${item.keyword}" → 스냅샷엔 없었지만 라이브로는 지원됨(지역: ${webRegion}) → 트레쥴 데이터로 진행`);
              updated.push({
                ...item,
                trip_data: {
                  region:          liveProbe.region ?? webRegion,
                  days:            liveProbe.days ?? webDays,
                  totalDistanceKm: liveProbe.totalDistanceKm ?? null,
                  spots:           liveCleanSpots,
                  appUrl:          liveProbe.appUrl ?? null,
                  imageUrl:        liveProbe.imageUrl ?? null,
                  dayImageUrls:    liveProbe.dayImageUrls ?? null,
                  ratingSource:    liveProbe.ratingSource ?? null,
                  distanceSource:  liveProbe.distanceSource ?? null,
                  dayTotals:       liveProbe.dayTotals ?? null,
                  style:           regionStyle(liveProbe.region ?? webRegion),
                },
              });
              continue;
            }
          }

          const webBrief = await searchRegionSpots(webRegion, webDays);
          if (webBrief) {
            rawResponses[item.keyword] = webBrief;
            const webCleanSpots = filterTravelAgencySpots(filterUnratedSpots(webBrief.spots));
            if (webCleanSpots.length >= MIN_SPOTS) {
              logger.info(`[tradule_source] "${item.keyword}" → 트레쥴 미지원, 웹 검색으로 스팟 ${webCleanSpots.length}개 확보`);
              updated.push({
                ...item,
                trip_data: {
                  region:          webBrief.region,
                  days:            webBrief.days,
                  totalDistanceKm: null,
                  spots:           webCleanSpots,
                  appUrl:          null,
                  imageUrl:        null,
                  ratingSource:    webBrief.ratingSource,
                  distanceSource:  null,
                  dayTotals:       null,
                  sourceType:      'web_search',
                  sources:         webBrief.sources,
                  style:           regionStyle(webBrief.region),
                },
              });
              continue;
            }
            logger.warn(`[tradule_source] "${item.keyword}" → 웹 검색도 스팟 부족 (스팟 ${webCleanSpots.length}개, 최소 ${MIN_SPOTS}개) → 스킵`);
            webSearchTriedButShort = true;
          }
        }

        const reason = isExcludedParent
          ? '국가/광역권 단위는 코스 불가'
          : webSearchTriedButShort
            ? '트레쥴 지원 목록에 없는 지역 (웹 검색도 스팟 부족)'
            : '트레쥴 지원 목록에 없는 지역';
        const suggestionMsg = suggestion
          ? ` (대체 후보: ${suggestion.children.map((c) => `${c} 2박3일 코스`).join(', ')})`
          : '';
        logger.warn(`[tradule_source] "${item.keyword}" → 코스 데이터 없음 (${reason}), 스킵${suggestionMsg}`);
        updated.push({ ...item, skip_reason: reason });
      } else {
        logger.info(`[tradule_source] "${item.keyword}" → 지역 매칭 실패, trip_data 없이 통과 (travel 아님)`);
        updated.push(item);
      }
      continue;
    }

    const startDays = tableCourse ? tableCourse.days : resolveDays(region, item.keyword ?? ''); // D-176: 표의 일수 고정
    // D-107: 요청 일수가 지역 상한(도시형 5일·휴양형 7일)을 넘으면 조용히 줄여 발행하지 않고
    // 상한을 알리며 스킵한다(예: "시드니 5박6일" → 4박5일로 바뀌어 나가던 문제).
    const requestedDays = extractDays(item.keyword ?? '');
    const capDays = regionMaxDays(region);
    if (requestedDays > capDays) {
      const msg = `요청한 ${requestedDays}일이 ${region}의 최대 일정(${capDays}일 = ${capDays - 1}박${capDays}일)을 넘어 만들 수 없음`;
      logger.warn(`[tradule_source] "${item.keyword}"(지역: ${region}) → ${msg} → 일수를 줄여 발행하지 않고 스킵`);
      updated.push({ ...item, skip_reason: msg });
      continue;
    }
    const isResortStyleRegion = regionStyle(region) === 'resort';

    // 2026-09-29(작업지시서 "휴양지 4일 이상은 잠시 발행을 막아주세요" §3-①):
    // 트레쥴 #275 배포 후 "세부 days=7"이 더 이상 422가 아니라 200(18곳)을 주지만,
    // 그 18곳 중 다수가 여행사 사무실(Cebu Daily Tours·GEM Travels·Travel Cebu·
    // Explore Cebu Tours & Travel)·스파로, "6일차엔 Travel Cebu를 방문하세요"
    // 같은 말이 안 되는 코스가 나온다(실측 확인). 트레쥴 쪽 구성이 고쳐지기 전까지
    // 휴양형 4일 이상 코스는 플래그로 보류한다 — 3일로 줄여서 발행하지 않고
    // 스킵한다(D-055 원칙 유지). 트레쥴이 고치면 이 값을 true로 바꾼다.
    // 2026-09-28(작업지시서 "세부 초안 3차" §11): 이 플래그를 막았던 조건(게이트⑥
    // 구간 대조)이 확인됐다는 사용자 확인에 따라 켠다 — 단, 같은 지시서 §2·§3·§4
    // (과거형 체험 서술·거짓 제목·본문 소요시간 불일치)는 일수와 무관하게 발행을
    // 막는 별개 문제라 이번 커밋에서 같이 고쳤다(§2 Pass3 시제 규칙+게이트⑤ 확장,
    // §3 제목 최솟값 정정, §4 stripMismatchedDurationMentions).
    const RESORT_LONG_STAY_ENABLED = true;
    if (isResortStyleRegion && startDays >= 4 && !RESORT_LONG_STAY_ENABLED) {
      logger.warn(`[tradule_source] "${item.keyword}" → 휴양형 장기 코스 보류 중(트레쥴 구성 개선 대기), 스킵`);
      updated.push({ ...item, skip_reason: '휴양형 4일 이상 코스 보류 중 (트레쥴 구성 개선 대기)' });
      continue;
    }

    // 2026-09-22 재정정(작업지시서 "제 노이즈 필터가 경주를 죽였습니다" §4): MIN_SPOTS(6)가
    // 딱 그 경계에 걸리면(예: 경주 = 정확히 6곳) course-brief 응답이 호출마다 곳수가
    // 달라져서 같은 키워드가 어떤 호출에선 통과하고 어떤 호출에선 스킵되는 문제가
    // 있었다. days를 하나씩 줄여 재시도한다 — 하루 줄이면 스팟이 그만큼의 날짜에
    // 재배정돼 하루당 밀도가 올라간다(§4 "재시도 쪽이 낫습니다").
    // 2026-09-28 정정(작업지시서 "세부 글 해부" §8): 위 로직을 휴양지(resort)에도
    // 그대로 적용하면 "세부 5박7일"이 조용히 "세부 2박3일"로 줄어버린다 — 실측
    // 확인: 트레쥴은 세부 5~7일 요청 자체는 받아주지만(400 아님) 지금은 후보
    // 스팟이 부족해 422가 난다(데이터 커버리지 문제, 상한 문제 아님). 휴양지는
    // 일수를 줄여 쓰지 않고 원래 요청한 일수 그대로 시도만 하고, 부족하면 스킵한다
    // — 트레쥴 쪽 스팟이 늘어나면 다음 실행에서 그대로 살아난다.
    let brief = null;
    let days = startDays;
    // 2026-09-28(작업지시서 "세 번 다 반려된 이유" §3): filterUnratedSpots()로
    // 평점 없는 스팟을 아예 빼고 그 목록을 trip_data.spots로 그대로 내보냈더니,
    // 트레쥴이 실제로 준 "A→B→C" 구간 사슬에서 가운데(B, 평점 없음)가 빠져
    // "A→C"가 되는데 toNextMinutes/toNextMode는 원래 "A→B" 값 그대로 남아
    // 트레쥴에 없는 가짜 구간이 만들어졌다(실측: 경주 황리단길→대구갈비 8분을
    // 빼면 "황리단길→성동시장 8분"이라는, 트레쥴에 없는 구간이 생김). 경로용
    // 스팟 목록(cleanSpots)은 평점 유무와 무관하게 트레쥴이 준 전체를 그대로
    // 쓰고, "평점 있는 스팟이 최소 6곳인가"라는 생존성 판정에만 별도로
    // filterUnratedSpots()를 쓴다. 여행사·공항 스팟은 실제 방문지가 아니므로
    // 여전히 경로에서도 제외한다(구간 사슬 문제가 실측 확인된 적 없음).
    let cleanSpots = [];
    let ratedCount = 0;
    const attemptLog = [];
    let sawSparse = false;
    let themeSkipReason = null;
    let transientReason = null;
    let sparseAtRequested = null; // 사용자가 요청한 일수 자체가 희소 코스인 경우의 일자별 스팟 수
    const minDayToTry = (tableCourse || isResortStyleRegion) ? startDays : 1; // D-176: 표 코스는 일수를 줄여 재호출하지 않는다(글당 1회)
    for (let d = startDays; d >= minDayToTry; d -= 1) {
      const attempt = tableCourse ? await fetchCourseBrief(region, d) : await fetchCourseBriefWithRetry(region, d); // D-176: 표 코스는 재시도 없이 1회
      if (!attempt && lastCourseBriefTransient) { transientReason = lastCourseBriefTransient; break; }
      const rawCount = Array.isArray(attempt?.spots) ? attempt.spots.length : 0;
      const sanitized = Array.isArray(attempt?.spots) ? normalizeLegSources(sanitizeSpots(attempt.spots), attempt.distanceSource) : [];
      const agencyFiltered = filterRegionSelfSpots(filterTravelAgencySpots(sanitized), region);
      // D-159(AUTOPI4): 트레쥴이 평점·리뷰를 더 주지 않는다(ratingPolicy on-click) — 생존성 판정은 평점이 아니라 스팟 수만 본다.
      const ratedSpots = agencyFiltered;
      const agencyDropped = sanitized.length - agencyFiltered.length;
      // 2026-09-30(발행글 대조: 시드니 days=5 응답이 6·6·1·1·1곳 — 3~5일차가 스팟 하나짜리 카드로 발행됨): 여러 날 코스에서
      // 스팟이 2곳 미만인 날이 있거나 요청한 일수만큼 날이 채워지지 않으면 "희소 코스"로 보고, 일수를 줄여 재시도한다.
      const perDay = new Map();
      for (const sp of agencyFiltered) perDay.set(sp.day ?? 1, (perDay.get(sp.day ?? 1) ?? 0) + 1);
      // D-123(AUA3DE1 §2-1): 주제 판정을 일자 판정보다 먼저 — "도쿄 카페 추천"이 일자 사유로 스킵되고 facilityDay 예외가 들어가면 통과하는 재발 방지.
      const themeReason = themeMismatchReason(item.keyword, agencyFiltered);
      if (themeReason) { themeSkipReason = themeReason; break; }
      // D-123(AUA3DE1 §2): facilityDay(시설 하나가 하루를 쓰는 날, 트레쥴 #295)는 1곳이어도 희소 판정에서 제외한다.
      const dtRaw = attempt?.dayTotals;
      const facilityDays = new Set();
      for (const sp of agencyFiltered) if (sp.facilityDay === true) facilityDays.add(sp.day ?? 1);
      for (const e of (Array.isArray(dtRaw) ? dtRaw : Object.entries(dtRaw ?? {}).map(([k, v]) => ({ day: Number(k), ...v })))) {
        if (e?.facilityDay === true && typeof e.day === 'number') facilityDays.add(e.day);
      }
      const sparse = d > 1 && (perDay.size < d || [...perDay.entries()].some(([day, n]) => n < 2 && !(n === 1 && facilityDays.has(day))));
      if (sparse) sawSparse = true;
      // 2026-09-30(사용자 지적: "시드니 5박6일 요청했는데 1박2일"): 요청한 일수의 코스가 희소(하루 1곳 이하인 날)이면 조용히 더 짧은
      // 코스로 바꿔 발행하지 말고, 이유를 알리고 스킵한다. (평점 있는 스팟 부족으로 일수를 줄이는 기존 재시도와는 별개.)
      if (sparse && d === startDays) {
        sparseAtRequested = [...perDay.entries()].sort((a, b) => a[0] - b[0]).map(([, n]) => n).join('·');
        break;
      }
      attemptLog.push(
        `${d}일=${agencyFiltered.length}곳(원본${rawCount}, 평점있는곳${ratedSpots.length}, 여행사·공항제외-${agencyDropped}${sparse ? ', 하루 1곳 이하인 날 있음→희소' : ''})`
      );
      if (ratedSpots.length >= MIN_SPOTS && !sparse) {
        brief = attempt;
        days = d;
        cleanSpots = agencyFiltered;
        ratedCount = ratedSpots.length;
        break;
      }
      // 이번 시도가 최선이면 (스킵하게 되더라도) 로그·디버그 저장용으로 남겨둔다.
      if (!sparse && (!brief || ratedSpots.length > ratedCount)) {
        brief = attempt;
        days = d;
        cleanSpots = agencyFiltered;
        ratedCount = ratedSpots.length;
      }
    }
    if (transientReason) {
      logger.warn(`[tradule_source] "${item.keyword}"(지역: ${region}) → ${transientReason} → 이번 실행만 스킵(희소 지역으로 기록하지 않음, 다음 실행에서 재시도)`);
      updated.push({ ...item, skip_reason: transientReason });
      continue;
    }
    if (themeSkipReason) {
      logger.warn(`[tradule_source] "${item.keyword}"(지역: ${region}) → ${themeSkipReason} → 스킵`);
      updated.push({ ...item, skip_reason: themeSkipReason });
      continue;
    }
    if (sparseAtRequested) {
      const msg = `${startDays}일 코스가 일자별 ${sparseAtRequested}곳으로 하루 1곳 이하인 날이 있어 요청한 일수로 만들 수 없음(트레쥴 일자 분배 문제)`;
      logger.warn(`[tradule_source] "${item.keyword}"(지역: ${region}) → ${msg} → 다른 일수로 바꾸지 않고 스킵`);
      updated.push({ ...item, skip_reason: msg });
      continue;
    }
    rawResponses[item.keyword] = brief;

    if (ratedCount < MIN_SPOTS) {
      const retryNote = isResortStyleRegion
        ? `휴양지라 일수를 줄이지 않고 ${startDays}일 그대로 시도함 — 데이터 부족, 상한 문제 아님`
        : `일수를 줄여도 ${MIN_SPOTS}곳 미달`;
      logger.warn(
        `[tradule_source] "${item.keyword}"(지역: ${region}) → 코스 스팟 부족, ${retryNote} ` +
        `(시도: ${attemptLog.join(', ')}) → 이 키워드는 글쓰기 스킵 대상으로 표시`
      );
      updated.push({ ...item, skip_reason: (!brief && sawSparse) ? '일자별 스팟이 부족한 코스(하루 1곳 이하인 날 존재, 일수를 줄여도 마찬가지)' : `코스 스팟 ${ratedCount}개 (최소 ${MIN_SPOTS}개)` });
      continue;
    }
    if (days !== startDays) {
      logger.info(`[tradule_source] "${item.keyword}"(지역: ${region}) → ${startDays}일로는 부족해 ${days}일로 재시도 성공`);
    }

    if (hasInterDayCityJump(cleanSpots)) {
      logger.warn(
        `[tradule_source] "${item.keyword}"(지역: ${region}) → 일자 간 좌표 이동거리가 ` +
        `${MAX_INTER_DAY_JUMP_KM}km 초과 (도시 변경 의심) → 스킵`
      );
      updated.push({ ...item, skip_reason: '일자 간 도시 변경 의심 (좌표 이동거리 초과)' });
      continue;
    }

    for (const rule of THEME_SPOT_RULES) {
      if (!rule.word.test(item.keyword ?? '')) continue;
      const n = cleanSpots.filter(rule.match).length;
      if (n < 3) {
        const msg = `주제어(${rule.label})에 맞는 스팟 ${n}곳 — 코스와 주제 불일치`;
        logger.warn(`[tradule_source] "${item.keyword}"(지역: ${region}) → ${msg} → 스킵`);
        updated.push({ ...item, skip_reason: msg });
        themeSkipped = true;
        break;
      }
    }
    if (themeSkipped) { themeSkipped = false; continue; }

    updated.push({
      ...item,
      trip_data: {
        region:          brief.region ?? region,
        days:            brief.days ?? days,
        totalDistanceKm: brief.totalDistanceKm ?? null,
        spots:           cleanSpots,
        appUrl:          brief.appUrl ?? null,
        // 코스 지도 이미지(번호 마커 + 동선 라인, 트레쥴 워터마크 포함) — 지시서 §2:
        // 그 글에만 있는 자산이라 Pexels 무관 스톡 사진보다 신뢰도가 높음. null이면 본문에서 생략.
        imageUrl:        brief.imageUrl ?? null,
        // 2026-09-29(트레쥴 #280): 일자별 동선 지도 — 일자 카드 맨 위에 쓴다. 없으면 null(그날은 지도 없이).
        dayImageUrls:    Array.isArray(brief.dayImageUrls) ? brief.dayImageUrls : null,
        // 2026-09-15 실측 확인(트레쥴 응답 스키마 회신): 평점·거리 출처 표기 의무 대응(B-4,
        // 이전 지시서에서 "무표기가 제일 위험" 지적됨) 및 일차별 거리(dayTotals, 있으면만)
        // — 멀티데이 코스 "N일차 (총 Nkm)" 헤딩에 사용. 둘 다 응답에 없을 수 있으므로 null 허용.
        ratingSource:    brief.ratingSource ?? null,
        distanceSource:  brief.distanceSource ?? null,
        // 2026-09-15 첫 실전 발행(maeilg.com/258) 실측: 값이 숫자가 아니라
        // { "1": { distanceKm: 15.2, spots: 6 }, ... } 형태 객체로 옴 — 사용부(write-kin-answer.js
        // extractDayKm())가 숫자·객체 둘 다 방어적으로 처리하도록 이미 수정됨.
        dayTotals:       brief.dayTotals ?? null,
        // 2026-09-25(작업지시서 "휴양지 글은 일수 상한과 구성이 다릅니다" §2·§3):
        // "city"|"resort" — blog_content_enhancer.js가 본문 구성·제목 패턴을
        // 다르게 하는 데 쓴다.
        style:           regionStyle(brief.region ?? region),
      },
    });
    logger.info(`[tradule_source] "${item.keyword}"(지역: ${region}) → 스팟 ${cleanSpots.length}개 확보`);
  }

  // 디버깅용 원본 응답 저장
  try {
    const date = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const outPath = path.resolve(__dirname, `../../output/blog/tripdata_${date}.json`);
    await writeJSON(outPath, rawResponses);
  } catch (err) {
    logger.warn(`[tradule_source] tripdata 디버그 저장 실패 (계속 진행): ${err.message}`);
  }

  return { ...keywordData, contents: updated };
}

// 단독 실행 (디버깅용)
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  (async () => {
    const testKeyword = process.argv[2] ?? '경주 1박2일 코스';
    const result = await attachTripData({ contents: [{ keyword: testKeyword, category: 'travel' }] });
    console.log(JSON.stringify(result, null, 2));
  })();
}
