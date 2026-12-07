import { fileURLToPath } from 'url';
import path from 'path';
import axios from 'axios';
import { config } from '../config/index.js';
import logger from '../utils/logger.js';
import { writeJSON } from '../utils/fileIO.js';
import { throttle, retryOn503 } from '../utils/rateLimiter.js';
import { fetchMonthlyVolumeMap } from '../utils/naverSearchAd.js';
import { loadSparseRegions } from '../utils/sparseRegions.js';
import { loadLatestVolumeReport } from '../utils/courseTitle.js';
import { REGION_TREE, extractRegion, regionStyle } from './tradule_source.js';
import { REGION_PROFILES, isValidCombo } from '../data/regionProfiles.js';
import db from '../db/db.js';
import { loadCourseTable } from '../utils/traduleCourses.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// 제외 패턴 — 상호명·지명·의미없는 자동완성 필터
const BLACKLIST_PATTERNS = [
  /의원|병원$|클리닉$|약국$|센터$|스튜디오$|[샵숍]$|마트$/,   // 상호명 접미사
  /[가-힣]{2,4}(구|시|군|동|로|역|읍|면|리)\s*(피부|스킨|뷰티|헬스)/,  // 지역+카테고리
  /^[가-힣]{2,6}(피부과|피부관리실|피부샵|뷰티샵|헤어샵)$/,            // 상호명 전체
  /rpg|게임|공략|패치|업데이트|캐릭터/i,                              // 게임 관련
  /^https?:\/\//i,                                                  // URL 그대로 — 콘텐츠 가치 없음
  /\.(co\.kr|com|or\.kr|net|kr)(\/|$)/i,                             // 도메인 형태 — 시스템 검색어
  /마사지|출장|op\b|오피|풀싸롱|콜걸|애인대행|만남|토렌트|토토|먹튀|탑툰|망가|일본망가|av\s*다시보기|성인용품/i,
  // 위 단어들은 부동산·금융 등 무관한 키워드 뒤에 스팸 SEO 목적으로 붙는 경우가 많음
  // (예: "신도시 마사지 탑툰") — 자동완성 어뷰징 패턴, 콘텐츠 가치 없고 광고성/성인 콘텐츠 혼입
  /디시(인사이드)?$|갤러리$|커뮤니티$|블라인드$|에펨코리아|펨코|루리웹/,
  // 커뮤니티/갤러리 사이트명이 검색어 뒤에 붙는 자동완성 — "코인투자 방법 디시"처럼
  // 본 키워드와 무관한 커뮤니티명이 혼입된 것으로, 블로그 콘텐츠 키워드로 부적합
];

export function isBlacklisted(keyword) {
  return BLACKLIST_PATTERNS.some((re) => re.test(keyword));
}

// ── 여행 채널 전환: 시드를 트레쥴 지역 트리 × 코스 패턴에서 생성 ───────────────
// (기존 경제·부동산·뷰티 하드코딩 시드는 채널 전환 후에도 남아있었음 — 여기서 대체)
const TRAVEL_SEED_PATTERNS = ['{지역} 여행 코스', '{지역} {n}박{m}일', '{지역} {n}박{m}일']; // 개수 계산용 — 실제 생성은 아래 generateTravelSeeds
// D-122(작업지시서 AUAB5B1): 트레쥴이 코스를 주는 것이 검증된 지역만 시드로 쓴다 — 프로파일 등록 지역 + 아래 검증 지역.
const TRAVEL_SEED_EXTRA_REGIONS = ['시드니', '세부', '코타키나발루'];

/** 오늘의 1년 중 며칠째인지 (지역 로테이션 오프셋으로 사용). */
function dayOfYear(date = new Date()) {
  const start = new Date(date.getFullYear(), 0, 0);
  const diff = date - start;
  return Math.floor(diff / 86400000);
}

/**
 * 최근 N일 이내 발행(status='used')된 키워드에서 지역명을 뽑아 후순위로 미룰 지역 집합을 만든다.
 * (완전히 제외하지는 않음 — 로테이션이 한 바퀴 돌면 다시 나올 수 있어야 하므로 순서만 뒤로 미룸)
 */
function getRecentlyUsedRegions(withinDays = 21) {
  const cutoff = new Date(Date.now() - withinDays * 24 * 60 * 60 * 1000).toISOString();
  try {
    const rows = db.prepare(
      `SELECT keyword FROM keywords WHERE status = 'used' AND used_at IS NOT NULL AND used_at >= ?`
    ).all(cutoff);
    const used = new Set();
    for (const { keyword } of rows) {
      const region = extractRegion(keyword);
      if (region) used.add(region);
    }
    return used;
  } catch (err) {
    logger.warn(`[keyword_miner] 최근 발행 지역 조회 실패 (계속 진행): ${err.message}`);
    return new Set();
  }
}

/**
 * 트레쥴 지역 트리 × 코스 패턴으로 시드 키워드를 생성한다.
 * 매 실행마다 day-of-year 기준으로 지역 목록을 로테이션하고, 최근 발행된 지역은 후순위로 민다.
 * @param {number} count - 생성할 시드 개수 (기본 30, 6개 패턴이므로 지역 5개 사용)
 */
/** 최근 N일 이내 발행된 키워드의 "지역|N박M일" 집합 — 같은 지역·같은 일수 재시드 방지(D-153). */
function getRecentRegionDays(withinDays = 30) {
  const cutoff = new Date(Date.now() - withinDays * 24 * 60 * 60 * 1000).toISOString();
  const set = new Set();
  try {
    const rows = db.prepare(`SELECT keyword FROM keywords WHERE status = 'used' AND used_at IS NOT NULL AND used_at >= ?`).all(cutoff);
    for (const { keyword } of rows) {
      const region = extractRegion(keyword);
      const m = keyword.match(/(\d+)\s*박\s*(\d+)\s*일/);
      if (region && m) set.add(`${region}|${m[1]}박${m[2]}일`);
    }
  } catch { /* DB 조회 실패는 무시 */ }
  return set;
}

/**
 * D-153(AUAFF21): 검색량 리포트(region-days-volume-*.json)가 있으면 "{지역} {대표 일수}"를 시드로 쓴다.
 * 대표 일수 = 리포트 top 중 박 수 표기(당일치기 제외) 상위 2개, 검색량이 게이트(minMonthlyVolume) 이상인 것만.
 * 리포트가 없거나 시드가 하나도 안 나오면 null → 기존 패턴 시드로 폴백.
 */
function generateSeedsFromVolumeReport(count) {
  const report = loadLatestVolumeReport();
  if (!report) return null;
  const minVolume = config.naverSearchAd?.minMonthlyVolume ?? 1000;
  const usedRegions = getRecentlyUsedRegions();
  const recentRD = getRecentRegionDays(30);
  const offset = dayOfYear() % Math.max(Object.keys(report).length, 1);
  const names = Object.keys(report);
  const rotated = [...names.slice(offset), ...names.slice(0, offset)];
  const ordered = [...rotated.filter((r) => !usedRegions.has(r)), ...rotated.filter((r) => usedRegions.has(r))];
  const sparse = loadSparseRegions();
  const seeds = [];
  for (const region of ordered) {
    if (sparse.has(region)) continue; // D-158: 최근 트레쥴 데이터 부족으로 스킵된 지역
    const e = report[region];
    const tops = (e?.top ?? []).filter((l) => l !== '당일치기' && (e[l] ?? 0) >= minVolume).slice(0, 2);
    for (const label of tops) {
      if (recentRD.has(`${region}|${label}`)) continue;
      seeds.push(`${region} ${label}`);
    }
    if (seeds.length >= count) break;
  }
  if (!seeds.length) return null;
  logger.info(`[keyword_miner] 검색량 리포트 기반 시드 ${seeds.length}개: ${seeds.slice(0, 12).join(', ')}${seeds.length > 12 ? ' …' : ''}`);
  return seeds.slice(0, count);
}

/**
 * D-176(요청서 1-5): 트레쥴 코스 표 12개 지역 시드 — 표의 일수 그대로("{지역} {N박M일}", "… 코스"),
 * 12~2월에는 겨울·연말·설 연휴 시드("{지역} 겨울 여행 코스", "{지역} N월 여행")를 앞에 둔다.
 */
export function generateCourseTableSeeds(count) {
  const { courses } = loadCourseTable();
  const month = new Date().getMonth() + 1;
  const winter = month === 12 || month <= 2;
  const offset = dayOfYear() % Math.max(courses.length, 1);
  const rotated = [...courses.slice(offset), ...courses.slice(0, offset)];
  const recentRD = getRecentRegionDays(30);
  const seeds = [];
  for (const c of rotated) {
    if (winter) seeds.push(`${c.region} 겨울 여행 코스`, `${c.region} ${month}월 여행`);
    if (!recentRD.has(`${c.region}|${c.label}`)) seeds.push(`${c.region} ${c.label}`, `${c.region} ${c.label} 코스`);
  }
  return [...new Set(seeds)].slice(0, count);
}

export function generateTravelSeeds(count = 30) {
  // D-176: 시드의 절반 이상은 트레쥴 코스 표 12개 지역으로 채운다(나머지 절반은 기존 검색량 리포트·패턴 시드).
  const tableSeeds = generateCourseTableSeeds(Math.ceil(count / 2));
  const rest = generateTravelSeedsBase(count - tableSeeds.length);
  const merged = [...new Set([...tableSeeds, ...rest])].slice(0, count);
  logger.info(`[keyword_miner] 트레쥴 코스 표 시드 ${tableSeeds.length}개 + 기타 ${merged.length - tableSeeds.length}개`);
  return merged;
}

function generateTravelSeedsBase(count = 30) {
  if (count <= 0) return [];
  const fromReport = generateSeedsFromVolumeReport(count);
  if (fromReport) return fromReport;
  const usedRegions = getRecentlyUsedRegions();

  const offset = dayOfYear() % REGION_TREE.length;
  const rotated = [...REGION_TREE.slice(offset), ...REGION_TREE.slice(0, offset)];
  // 최근 발행된 지역은 뒤로 밀되, 로테이션 순서 자체는 유지 (완전 제외 아님)
  const prioritized = rotated.filter((r) => !usedRegions.has(r));
  const deprioritized = rotated.filter((r) => usedRegions.has(r));
  const orderedRegions = [...prioritized, ...deprioritized];

  const regionsNeeded = Math.ceil(count / 3);

  // D-122: 시드 지역은 트레쥴 지원 + 검증된 지역만, 패턴은 "{지역} 여행 코스" + "{지역} N박N+1일"(도시형 1~4박, 휴양형 2~6박).
  // "가볼만한곳·당일치기·카페거리·맛집 코스"는 코스 데이터와 맞지 않아 제외.
  const eligible = orderedRegions.filter((r) => REGION_PROFILES[r] || TRAVEL_SEED_EXTRA_REGIONS.includes(r));
  const pickedRegions = eligible.slice(0, regionsNeeded);
  const seeds = [];
  const dayIdx = dayOfYear();
  for (const region of pickedRegions) {
    const resort = regionStyle(region) === 'resort';
    const [minN, maxN] = resort ? [2, 6] : [1, 4];
    const validNights = [];
    for (let n = minN; n <= maxN; n++) {
      const prof = REGION_PROFILES[region]; // 프로파일의 min/maxDays는 "박" 단위
      if (!prof || (n >= prof.minDays && n <= prof.maxDays)) validNights.push(n);
    }
    seeds.push(`${region} 여행 코스`);
    // 매일 다른 일정이 나오도록 일자 기준 로테이션으로 2개 선택
    for (let k = 0; k < Math.min(2, validNights.length); k++) {
      const n = validNights[(dayIdx + k) % validNights.length];
      const kw = `${region} ${n}박${n + 1}일`;
      if (!seeds.includes(kw)) seeds.push(kw);
    }
  }

  logger.info(`[keyword_miner] 여행 시드 생성: 지역 ${pickedRegions.length}개(${pickedRegions.join(', ')}) × 패턴 ${TRAVEL_SEED_PATTERNS.length}개 → 유효 ${seeds.length}개`);
  return seeds.slice(0, count);
}

// 상업적 의도 키워드 — 이 단어가 포함된 롱테일은 전환율이 높다
const COMMERCIAL_WORDS = [
  '추천', '비교', '후기', '가격', '방법', '순위', '최저가',
  '쿠폰', '할인', '이유', '원인', '대처', '해결', '선택',
  '차이', '장단점', '좋은', '최고', '베스트', '리뷰',
];

// 카테고리 분류 키워드 매핑
// travel을 맨 앞에 둔다 — 여행 채널 전환 이후 기본 카테고리이며,
// classifyCategory는 첫 매치를 반환하므로 순서가 우선순위다.
const CATEGORY_MAP = {
  travel:      ['여행', '코스', '당일치기', '1박', '2박', '가볼만한곳', '가볼 만한', '카페거리', '맛집', '관광', '스팟', '일정', '동선', '숙소', '펜션', '게스트하우스', '항공권', '패키지여행', '자유여행', '드라이브코스'],
  finance:     ['주식', '펀드', '투자', '금리', '대출', '예금', '적금', '채권', '코인', 'ETF', '배당', '증권', '재테크'],
  economy:     ['경제', 'GDP', '인플레', '물가', '환율', '무역', '수출', '수입', '경기', '금융', '한은', '기준금리'],
  realestate:  ['부동산', '아파트', '전세', '월세', '청약', '분양', '임대', '집값', '매매', '갭투자', '빌라', '오피스텔'],
  health:      ['건강', '다이어트', '운동', '병원', '약', '영양', '수면', '헬스', '식단'],
  beauty:      ['피부', '미용', '스킨케어', '세안', '보습', '클렌징', '선크림', '선스틱', '마스크팩', '에센스', '크림', '여드름', '건성', '지성', '민감성', '화장품', '뷰티', '자외선차단', '수분크림', '영양크림', '토너', '앰플', '각질', '트러블', '피부관리'],
  social:      ['취업', '이직', '연봉', '직장', '사회', '트렌드', '뉴스', '정책', '세금', '복지'],
  entertainment: ['연예', '아이돌', '드라마', '영화', '유튜브', '인플루언서', '방송'],
};

// 네이버 자동완성 (비공식 — 무료, 안정적)
async function fetchNaverSuggest(seed) {
  try {
    const res = await axios.get('https://ac.search.naver.com/nx/ac', {
      params: { q: seed, st: 1, r_format: 'json', r_enc: 'UTF-8', lang: 'ko', q_enc: 'UTF-8' },
      headers: { 'User-Agent': 'Mozilla/5.0', Referer: 'https://www.naver.com' },
      timeout: 8000,
    });
    const items = res.data?.items?.[0] ?? [];
    return items.map((item, idx) => ({ keyword: Array.isArray(item) ? item[0] : item, rank: idx, source: 'naver' }));
  } catch (err) {
    logger.warn(`[keyword_miner] Naver suggest failed for "${seed}": ${err.message}`);
    return [];
  }
}

// 구글 자동완성
async function fetchGoogleSuggest(seed) {
  try {
    const res = await axios.get('https://suggestqueries.google.com/complete/search', {
      params: { client: 'chrome', hl: 'ko', gl: 'kr', q: seed },
      headers: { 'User-Agent': 'Mozilla/5.0' },
      timeout: 8000,
    });
    const suggestions = res.data?.[1] ?? [];
    return suggestions.map((kw, idx) => ({ keyword: kw, rank: idx, source: 'google' }));
  } catch (err) {
    logger.warn(`[keyword_miner] Google suggest failed for "${seed}": ${err.message}`);
    return [];
  }
}

// 유튜브 자동완성 — 롱테일 발굴에 강함
async function fetchYouTubeSuggest(seed) {
  try {
    const res = await axios.get('https://suggestqueries.google.com/complete/search', {
      // ds=yt 가 없으면 client=youtube 응답이 JSON 배열이 아닌 문자열로 와서
      // res.data?.[1] 이 배열이 아닌 단일 문자가 되어 .map 호출이 깨지는 경우가 있음
      params: { client: 'youtube', ds: 'yt', hl: 'ko', gl: 'kr', q: seed },
      headers: { 'User-Agent': 'Mozilla/5.0' },
      timeout: 8000,
    });
    let data = res.data;
    if (typeof data === 'string') {
      try {
        data = JSON.parse(data);
      } catch {
        data = null;
      }
    }
    const suggestions = Array.isArray(data?.[1]) ? data[1] : [];
    return suggestions.map((kw, idx) => ({ keyword: kw, rank: idx, source: 'youtube' }));
  } catch (err) {
    logger.warn(`[keyword_miner] YouTube suggest failed for "${seed}": ${err.message}`);
    return [];
  }
}

/**
 * 검색량 게이트 — 네이버 검색광고 키워드도구의 절대 월간 검색수(PC+모바일)가
 * 임계값(NAVER_MIN_MONTHLY_VOLUME, 기본 300) 미만인 키워드는 탈락시킨다.
 * (194편 실패 원인: 검색량이 사실상 없는 주제로 글을 써서 노출이 안 됨)
 *
 * 데이터랩(2026-08-27 확인: 앱 등록 화면에 데이터랩·검색 API 자체가 없어 발급 불가)을
 * 대체해 검색광고 API(searchad.naver.com, 별개 시스템)를 쓴다 — 상대 비율이 아닌
 * 절대 검색수를 반환하므로 "월 300건 이상" 같은 의미 있는 기준을 세울 수 있다.
 *
 * 키 미설정 시 동작:
 *   - autoMode(스케줄 트리거 / --auto) → fail-closed: 에러를 던져 파이프라인을 중단한다.
 *     게이트 없는 자동 발행은 이 게이트를 만들기 이전과 결과가 같아지므로,
 *     조용히 스킵되는 것이 가장 위험하다.
 *   - 수동 실행(기본값, --dry 포함) → fail-open: 경고만 남기고 통과시킨다.
 */
async function applySearchVolumeGate(candidates) {
  const { apiKey, secretKey, customerId } = config.naverSearchAd ?? {};
  if (!apiKey || !secretKey || !customerId) {
    if (config.runtime.autoMode) {
      throw new Error(
        '[keyword_miner] NAVER_SEARCHAD_API_KEY/SECRET_KEY/CUSTOMER_ID 미설정 — 자동 실행(autoMode)에서는 ' +
        '검색량 게이트 없이 발행할 수 없습니다. searchad.naver.com에서 키를 발급해 .env에 설정하거나 ' +
        '수동 실행(--auto 없이)으로 진행하세요.'
      );
    }
    logger.warn(
      '[keyword_miner] NAVER_SEARCHAD_API_KEY 미설정 — 검색량 게이트 스킵(수동 실행이라 통과).'
    );
    return candidates;
  }

  const minVolume = config.naverSearchAd.minMonthlyVolume ?? 1000;
  // D-153: 검색량 리포트에 있는 "{지역} {N박M일}" 키워드는 API를 다시 부르지 않고 리포트 값을 쓴다.
  const volumeMap = {};
  const report = loadLatestVolumeReport();
  if (report) {
    for (const [region, e] of Object.entries(report)) {
      for (const [label, v] of Object.entries(e)) {
        if (label !== 'top' && typeof v === 'number') volumeMap[`${region}${label}`.replace(/\s+/g, '')] = v;
      }
    }
  }
  const need = candidates.map((c) => c.keyword).filter((k) => volumeMap[k.replace(/\s+/g, '')] === undefined);
  if (need.length) Object.assign(volumeMap, await fetchMonthlyVolumeMap(need));

  const passed = [];
  const dropped = [];

  for (const c of candidates) {
    const norm = c.keyword.replace(/\s+/g, '');
    const volume = volumeMap[norm];
    if (volume === undefined) {
      // 데이터가 아예 없는 경우(API가 해당 키워드를 인식 못함) — 판단 불가.
      // autoMode(무인 실행)는 게이트를 건너뛰는 결과와 같아지므로 fail-closed로 탈락시킨다
      // (maeilg.com 3개월 클릭 14회 실측 — "판단 불가 → 통과"가 사실상 게이트 무력화였음).
      // 수동 실행은 사람이 결과를 보고 판단할 수 있으니 fail-open으로 통과시켜 후보로만 남긴다.
      if (config.runtime.autoMode) {
        dropped.push(`${c.keyword}(volume 없음)`);
      } else {
        passed.push({ ...c, search_volume: null });
      }
      continue;
    }
    if (volume >= minVolume) {
      passed.push({ ...c, search_volume: volume });
    } else {
      dropped.push(`${c.keyword}(${volume})`);
    }
  }

  if (dropped.length > 0) {
    logger.info(`[keyword_miner] 검색량 게이트 탈락 (임계값 ${minVolume}): ${dropped.join(', ')}`);
  }
  if (passed.length > 0) {
    logger.info(`[keyword_miner] 검색량 게이트 통과 (임계값 ${minVolume}): ` +
      passed.map((c) => `${c.keyword}(${c.search_volume ?? '?'})`).join(', '));
  }

  // D-117: 트레쥴 코스는 카페·맛집·축제·단풍 같은 주제 전용 데이터가 아니다 — 이런 키워드로 글을 만들면 관광지 코스가 카페 글 제목으로
  // 나가는 불일치(예: "도쿄 카페 추천" → 스카이트리·디즈니랜드 8곳)가 생긴다. 채굴 결과에서 제외.
  const UNSUPPORTED_TOPIC = /카페|맛집|축제|단풍|벚꽃|야시장|빵집|디저트|술집|바\s*추천|경비|비용|예산|가격|패키지|항공권|할인|쿠폰/;
  const supported = passed.filter((c) => !UNSUPPORTED_TOPIC.test(c.keyword));
  if (supported.length !== passed.length) {
    logger.info(`[keyword_miner] 코스 데이터가 못 받치는 주제어 키워드 ${passed.length - supported.length}개 제외: ${passed.filter((c) => UNSUPPORTED_TOPIC.test(c.keyword)).map((c) => c.keyword).join(', ')}`);
  }
  return supported;
}

export function classifyCategory(keyword) {
  for (const [category, words] of Object.entries(CATEGORY_MAP)) {
    if (words.some((w) => keyword.includes(w))) return category;
  }
  // 여행 채널 전환 이후 기본 카테고리 — 지역명만 있고 위 키워드가 안 붙은 경우
  // (예: "경주 1박2일 코스"에서 패턴 치환이 예상과 다르게 온 경우 등) 대비용 폴백
  return 'travel';
}

function hasCommercialIntent(keyword) {
  return COMMERCIAL_WORDS.some((w) => keyword.includes(w));
}

/**
 * 수집된 제안들을 합산해 키워드별 점수를 계산한다.
 *
 * 점수 공식 (계획서 인용):
 *   score = log(search_volume) × (1 - competition) × commercial_intent
 *
 * 실제 검색량을 알 수 없으므로 자동완성 순위·출처 다양성으로 근사한다:
 *   search_volume_proxy  = sourceDiversity × rankScore
 *   competition_proxy    = keyword.length < 6 ? 0.8 : 0.3  (단어 짧을수록 경쟁 높음)
 *   commercial_intent    = 상업적 단어 포함 시 1.3, 아니면 1.0
 */
function scoreKeywords(allSuggestions) {
  // keyword → { sources: Set, rankSum, count } 집계
  const map = new Map();

  for (const { keyword, rank, source } of allSuggestions) {
    const kw = keyword.trim().replace(/\s+/g, ' ');  // 공백 정규화
    if (!kw || kw.length < 3) continue;
    if (isBlacklisted(kw)) continue;

    if (!map.has(kw)) map.set(kw, { sources: new Set(), rankSum: 0, count: 0 });
    const entry = map.get(kw);
    entry.sources.add(source);
    entry.rankSum += rank;
    entry.count += 1;
  }

  const scored = [];
  for (const [keyword, { sources, rankSum, count }] of map) {
    const sourceDiversity = sources.size / 3;
    const avgRank = rankSum / count;
    const rankScore = Math.max(0, 1 - avgRank / 10);
    const competition = keyword.replace(/\s/g, '').length < 6 ? 0.8 : 0.3;
    const commercial = hasCommercialIntent(keyword) ? 1.3 : 1.0;
    // 실제 검색량 반영은 이후 applySearchVolumeGate(검색광고 API)가 하드 게이트로 처리한다.
    const searchVolumeProxy = sourceDiversity * 0.5 + rankScore * 0.5;
    const score = Math.log1p(searchVolumeProxy * 10) * (1 - competition) * commercial;

    scored.push({
      keyword,
      score: Math.round(score * 1000) / 1000,
      category: classifyCategory(keyword),
      commercial: hasCommercialIntent(keyword) ? 1 : 0,
      sources: [...sources].join(','),
    });
  }

  return scored.sort((a, b) => b.score - a.score);
}

function filterNewKeywords(scored) {
  // D-120: 30일 이상 지난 'used' 키워드는 재사용 허용 — 같은 도시를 지금 계절에 맞춰 다시 쓴다(기존 90일).
  const REUSE_DAYS = 30;
  const cutoff = new Date(Date.now() - REUSE_DAYS * 24 * 60 * 60 * 1000).toISOString();
  const stmt = db.prepare('SELECT status, used_at FROM keywords WHERE keyword = ?');

  // 특정 브랜드·병원명·고유명사 — 저작권·허위광고 위험으로 블로그 제외
  const BRAND_PATTERNS = [
    /피부과의원/,     // 특정 피부과 병원명
    /피부과\s*(목동|강남|홍대|신촌|종로|잠실|분당|수원|인천|부산)/,
    /병원\s*(목동|강남|홍대|신촌|종로|잠실|분당)/,
    /의원\s*(목동|강남|홍대)/,
    /edi$/i,          // 국민연금edi, 건강보험edi — 시스템 검색어, 콘텐츠 가치 낮음
  ];

  // 키워드에 박힌 연도가 올해(currentYear)보다 오래된 경우 제외
  // (네이버 자동완성/데이터랩이 "선스틱 추천 2024" 같은 과거 연도 키워드를 그대로 반환함)
  const currentYear = new Date().getFullYear();

  return scored.filter(({ keyword }) => {
    // 브랜드·고유명사 제외
    if (BRAND_PATTERNS.some((re) => re.test(keyword))) {
      logger.debug(`[keyword_miner] 블랙리스트 제외: "${keyword}"`);
      return false;
    }

    const yearMatch = keyword.match(/\b(20\d{2})\b/);
    if (yearMatch && Number(yearMatch[1]) < currentYear) {
      logger.debug(`[keyword_miner] 과거 연도 키워드 제외: "${keyword}"`);
      return false;
    }

    const row = stmt.get(keyword);
    if (!row) return true;                                           // 신규
    if (row.status === 'pending') return false;                     // 이미 대기 중
    if (row.status === 'used' && row.used_at && row.used_at < cutoff) return true; // 30일+ 재사용
    return false;
  });
}

/**
 * LLM 기반 의미 검증 — 정규식 블랙리스트로 못 거르는 "단어 조합은 멀쩍한데 뜻이 안 통하는"
 * 자동완성 노이즈(예: "음쓰기 정부지원금", "신도시 배달기사")를 한 번에 걸러낸다.
 * OPENAI_API_KEY 없으면 조용히 스킵 (전체 통과).
 */
function buildCoherencePrompt(keywords) {
  return (
    `다음은 자동완성 API에서 수집한 블로그 키워드 후보 목록이다. ` +
    `실제 사람이 검색할 만큼 의미가 통하는 키워드만 골라라.\n` +
    `제외 기준: 서로 무관한 단어가 어색하게 붙어 의미가 안 통하는 것, ` +
    `오타로 보이는 것, 검색 의도를 알 수 없는 것, 커뮤니티/갤러리 사이트명이 혼입된 것.\n` +
    `목록:\n${keywords.map((k, i) => `${i}. ${k}`).join('\n')}\n\n` +
    `JSON만 응답: {"keep_indices": [의미 통하는 항목의 번호들]}`
  );
}

async function filterViaOpenAI(keywords) {
  if (!config.openai?.apiKey) return null;
  const res = await axios.post(
    'https://api.openai.com/v1/chat/completions',
    {
      model: 'gpt-4o-mini',
      messages: [{ role: 'user', content: buildCoherencePrompt(keywords) }],
      response_format: { type: 'json_object' },
      temperature: 0,
    },
    {
      headers: { Authorization: `Bearer ${config.openai.apiKey}`, 'Content-Type': 'application/json' },
      timeout: 20000,
    }
  );
  const { keep_indices } = JSON.parse(res.data.choices[0].message.content);
  return Array.isArray(keep_indices) ? keep_indices : null;
}

// gemini-2.0-flash/1.5-flash는 v1beta에서 404(모델 없음) 확인됨 — 사다리에서 제외
const COHERENCE_GEMINI_MODELS = ['gemini-2.5-flash', 'gemini-2.5-flash-lite'];

async function filterViaGemini(keywords) {
  if (!config.gemini?.apiKey) return null;
  for (const model of COHERENCE_GEMINI_MODELS) {
    try {
      const res = await retryOn503(() =>
        axios.post(
          `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${config.gemini.apiKey}`,
          {
            contents: [{ parts: [{ text: buildCoherencePrompt(keywords) }] }],
            generationConfig: { response_mime_type: 'application/json' },
          },
          { headers: { 'Content-Type': 'application/json' }, timeout: 20000 }
        )
      );
      const text = res.data.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
      const match = text.match(/\{[\s\S]*\}/);
      if (!match) continue;
      const { keep_indices } = JSON.parse(match[0]);
      if (Array.isArray(keep_indices)) return keep_indices;
    } catch (err) {
      logger.warn(`[keyword_miner] Gemini 의미 검증(${model}) 실패: ${err.message}`);
    }
  }
  return null;
}

/**
 * LLM 기반 의미 검증 — 정규식 블랙리스트로 못 거르는 "단어 조합은 멀쩍한데 뜻이 안 통하는"
 * 자동완성 노이즈(예: "음쓰기 정부지원금", "신도시 배달기사")를 한 번에 걸러낸다.
 * OpenAI 실패(레이트리밋·결제한도) 시 Gemini로 폴백. 둘 다 없으면/실패하면 전체 통과.
 */
async function filterIncoherentKeywords(keywords) {
  if (keywords.length === 0) return keywords;

  let keepIndices = null;
  try {
    await throttle(500);
    keepIndices = await filterViaOpenAI(keywords);
  } catch (err) {
    logger.warn(`[keyword_miner] OpenAI 의미 검증 실패, Gemini로 폴백 시도: ${err.message}`);
  }

  if (keepIndices === null) {
    keepIndices = await filterViaGemini(keywords);
  }

  if (keepIndices === null) {
    logger.warn('[keyword_miner] LLM 의미 검증 모두 실패/미설정 (전체 통과)');
    return keywords;
  }

  const kept = keepIndices.filter((i) => Number.isInteger(i) && i >= 0 && i < keywords.length).map((i) => keywords[i]);
  const dropped = keywords.filter((k) => !kept.includes(k));
  if (dropped.length > 0) {
    logger.info(`[keyword_miner] LLM 의미 검증 제외: ${dropped.join(', ')}`);
  }
  return kept;
}

function saveKeywords(keywords) {
  const insert = db.prepare(`
    INSERT OR IGNORE INTO keywords (keyword, category, score, commercial, sources)
    VALUES (@keyword, @category, @score, @commercial, @sources)
  `);
  // 30일 지나 재사용되는 키워드는 status를 pending으로 리셋
  const resetReuse = db.prepare(`
    UPDATE keywords SET status='pending', used_at=NULL, created_at=datetime('now','localtime')
    WHERE keyword=@keyword AND status='used'
  `);
  const upsertMany = db.transaction((kws) => {
    for (const kw of kws) {
      const result = insert.run(kw);
      if (result.changes === 0) resetReuse.run({ keyword: kw.keyword });
    }
  });
  upsertMany(keywords);
}

/**
 * 시드 키워드에서 롱테일 키워드를 발굴하고 점수화한다.
 *
 * @param {string[]} seeds - 확장할 시드 키워드 목록
 * @param {number}   topN  - 상위 N개만 반환 (기본 30)
 */
export async function mineKeywords(seeds, topN = 30) {
  if (seeds.length === 0) {
    logger.warn('[keyword_miner] No seed keywords provided.');
    return { mined_at: new Date().toISOString(), keywords: [] };
  }

  logger.info(`[keyword_miner] Mining from ${seeds.length} seeds: ${seeds.join(', ')}`);

  const allSuggestions = [];

  for (const seed of seeds) {
    await throttle(500);

    const [naver, google, youtube] = await Promise.all([
      fetchNaverSuggest(seed),
      fetchGoogleSuggest(seed),
      fetchYouTubeSuggest(seed),
    ]);

    const seedSuggestions = [...naver, ...google, ...youtube];
    allSuggestions.push(...seedSuggestions);
    logger.info(`[keyword_miner] "${seed}" → ${seedSuggestions.length}개 제안 수집`);
  }

  // 1차 점수 계산
  const scored = scoreKeywords(allSuggestions);
  const shortlisted = filterNewKeywords(scored).slice(0, topN * 2); // 게이트 탈락분 감안해 여유 있게 추출

  // 검색광고 API 검색량 게이트 — 실제로 글로 쓸 후보만 대상으로 조회 (여기서 걸러야 194편 같은 실패가 안 남)
  const gated = (await applySearchVolumeGate(shortlisted)).slice(0, topN);

  // 정규식으로 못 거른 "단어는 멀쩍한데 뜻이 안 통하는" 노이즈를 LLM으로 한 번 더 검증
  const sane = await filterIncoherentKeywords(gated.map((k) => k.keyword));
  const saneSet = new Set(sane);
  const newKeywords = gated.filter((k) => saneSet.has(k.keyword));

  saveKeywords(newKeywords);
  logger.info(`[keyword_miner] ${newKeywords.length}개 신규 키워드 저장 (DB 중복 제외)`);

  return {
    mined_at: new Date().toISOString(),
    seed_count: seeds.length,
    total_suggestions: allSuggestions.length,
    new_keywords: newKeywords.length,
    contents: newKeywords,
  };
}

// 단독 실행
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  (async () => {
    try {
      // KEYWORD_SEEDS 환경변수로 명시적 오버라이드한 경우만 그 값을 쓰고,
      // 그 외에는 여행 지역×코스 패턴 시드를 생성한다 (여행 채널 전환).
      const seeds = process.env.KEYWORD_SEEDS
        ? process.env.KEYWORD_SEEDS.split(',').map((s) => s.trim()).filter(Boolean)
        : generateTravelSeeds(30);

      const result = await mineKeywords(seeds);
      const date = new Date().toISOString().slice(0, 10).replace(/-/g, '');
      const outPath = path.resolve(__dirname, `../../output/keywords/keywords_${date}.json`);
      await writeJSON(outPath, result);
      logger.info(`[keyword_miner] Saved to ${outPath}`);
      console.log(JSON.stringify(result, null, 2));
    } catch (err) {
      logger.error('[keyword_miner] Fatal error', { message: err.message });
      process.exit(1);
    }
  })();
}
