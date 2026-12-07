import { fileURLToPath } from 'url';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import axios from 'axios';
import { config } from '../config/index.js';
import logger from '../utils/logger.js';
import { readJSON, writeJSON } from '../utils/fileIO.js';
import { throttle } from '../utils/rateLimiter.js';
import { findRelatedPosts, buildRelatedPostsHtml, RELATED_POSTS_CSS } from '../utils/internalLinks.js';
import { getThemeStyles, getCategoryIcon } from './theme_styler.js';
import { isOverseasRegion, extractRegion } from './tradule_source.js';
import { splitKeywordPhrases } from './blog_content_enhancer.js';
import { buildDayPoints, buildDaySubtitle, getFacilitySpot, inferSpotKind, dayLegMinutes, isBoatLeg, isIslandName, groupByDay } from '../utils/dayCard.js';
import { buildLeadSentence } from '../utils/courseTitle.js';
import { loadTaggedCoupangEntries, deriveTravelTags, pickTravelCoupang, placeTravelCoupang, coupangLineHtml, recordRecentCoupang, MAX_COUPANG_PER_POST, MAX_TOTAL_AFFILIATE_PER_POST } from '../utils/coupangTravel.js';
import { APPROVED_AFFILIATE_BRANDS, MAX_AFFILIATE_LINKS_PER_POST } from '../data/affiliateBrands.js';
import { traduleHeaders } from '../utils/traduleHttp.js';
import { traduleLink, courseForKeyword } from '../utils/traduleCourses.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// 파트너스 수수료 고지 문구 (법적 의무)
const PARTNERS_DISCLOSURE =
  '<p class="partners-disclosure">※ 이 포스팅은 쿠팡 파트너스 활동의 일환으로, ' +
  '이에 따른 일정액의 수수료를 제공받습니다.</p>';

// ── 트래블페이아웃(travelpayouts) 제휴 링크 — 순위 5 ────────────────────────
// marker/trs는 전 프로그램 공통 (실측). 링크 형식:
//   https://tp.media/r?campaign_id={CID}&marker=765548&p={P}&sub_id={SUB}&trs=563085&u={ENCODED}
const TRAVELPAYOUTS_MARKER = '765548';
const TRAVELPAYOUTS_TRS    = '563085';
const TRAVELPAYOUTS_PROGRAMS = {
  yesim:  { campaignId: 224, p: 5998, url: 'https://yesim.tech/ko/', label: '예심(Yesim) eSIM — 즉시 개통' },
  airalo: { campaignId: 541, p: 8310, url: 'https://airalo.com',     label: 'Airalo eSIM' },
};
const TRAVELPAYOUTS_DISCLOSURE =
  '<p class="partners-disclosure">※ 일부 링크는 제휴 링크이며, 구매 시 소정의 수수료를 받습니다. ' +
  '구매자가 지불하는 금액에는 차이가 없습니다.</p>';

function buildTravelpayoutsLink(programKey, subId) {
  const prog = TRAVELPAYOUTS_PROGRAMS[programKey];
  if (!prog) return null;
  const params = new URLSearchParams({
    campaign_id: String(prog.campaignId),
    marker: TRAVELPAYOUTS_MARKER,
    p: String(prog.p),
    sub_id: subId,
    trs: TRAVELPAYOUTS_TRS,
    u: prog.url,
  });
  return `https://tp.media/r?${params.toString()}`;
}

// sub_id 패턴 추출 — keyword_miner.js의 TRAVEL_SEED_PATTERNS와 동일한 유형 목록.
// blog_{지역}_{패턴} 형태로 트래블페이아웃 대시보드에서 글별 전환을 구분한다.
const KNOWN_TRAVEL_PATTERNS = ['1박2일 코스', '당일치기', '여행 코스', '가볼만한곳', '카페거리', '맛집 코스'];

function buildTravelSubId(region, keyword) {
  const matched = KNOWN_TRAVEL_PATTERNS.find((p) => keyword.includes(p));
  const pattern = (matched || keyword).replace(/\s+/g, '');
  return `blog_${region}_${pattern}`;
}

/**
 * 해외 코스에만 eSIM 제휴 블록을 붙인다 (국내 코스에는 아무것도 붙이지 않음 — 지시서 §1).
 * Klook은 도시별 고유 URL이 확인된 경우에만 쓰는데 현재 확인된 목록이 없어 제외.
 */
function buildTravelpayoutsBlock(content) {
  const region = content.trip_data?.region ?? null;
  if (!region || !isOverseasRegion(region)) return { html: '', footerHtml: '', disclosureHtml: '' };

  const subId = buildTravelSubId(region, content.keyword ?? '');
  const yesimUrl  = buildTravelpayoutsLink('yesim', subId);
  const airaloUrl = buildTravelpayoutsLink('airalo', subId);
  if (!yesimUrl) return { html: '', footerHtml: '', disclosureHtml: '' };

  const html =
    `<div class="cta-box" style="border:1px solid #bfdbfe;background:#f0f9ff;">` +
    `<h3>📶 ${region} 현지 데이터, 미리 준비하기</h3>` +
    `<p>공항에서 유심 찾아 헤매지 않아도 됩니다. eSIM은 출국 전에 앱으로 미리 설치해두면 도착하자마자 바로 연결됩니다.</p>` +
    `<a href="${yesimUrl}" target="_blank" rel="nofollow sponsored noopener" ` +
    `style="display:inline-block;margin-top:10px;padding:10px 24px;background:#2563eb;` +
    `color:#fff;font-weight:bold;border-radius:4px;text-decoration:none;font-size:15px;">` +
    `${TRAVELPAYOUTS_PROGRAMS.yesim.label} →</a>` +
    (airaloUrl
      ? ` <a href="${airaloUrl}" target="_blank" rel="nofollow sponsored noopener" ` +
        `style="display:inline-block;margin-top:10px;margin-left:8px;padding:10px 24px;background:#fff;` +
        `color:#2563eb;font-weight:bold;border:1px solid #2563eb;border-radius:4px;text-decoration:none;font-size:15px;">` +
        `${TRAVELPAYOUTS_PROGRAMS.airalo.label} →</a>`
      : '') +
    `</div>`;

  // 푸터용 축약 버전 — 본문 중간과 똑같은 카드를 또 넣으면 도배로 보이므로(지시서: 도배 금지)
  // 링크 한 줄만 남긴다.
  const footerHtml =
    `<p style="font-size:13px;color:#64748b;">📶 <a href="${yesimUrl}" target="_blank" rel="nofollow sponsored noopener">` +
    `${region} eSIM 미리 준비하기 (${TRAVELPAYOUTS_PROGRAMS.yesim.label})</a></p>`;

  return { html, footerHtml, disclosureHtml: TRAVELPAYOUTS_DISCLOSURE };
}

// 카테고리별 섹션 헤더 색상
const CATEGORY_COLOR = {
  economy:       '#2563eb',
  finance:       '#d97706',
  realestate:    '#16a34a',
  health:        '#0891b2',
  entertainment: '#9333ea',
  social:        '#dc2626',
};

const CATEGORY_EMOJI = {
  economy:       '📊',
  finance:       '💰',
  realestate:    '🏠',
  health:        '💊',
  entertainment: '🎬',
  social:        '👥',
};

const CATEGORY_KR = {
  economy:       '경제·금융',
  finance:       '재테크·금융',
  realestate:    '부동산',
  health:        '건강',
  entertainment: '연예·사회',
  social:        '생활·사회',
  // travel은 고정 라벨이 아니라 trip_data.region 기준 국내/해외로 동적 판정 (buildCategoryLabel)
};

/**
 * 본문 상단 배지 문구. travel 카테고리는 CATEGORY_KR 고정값 대신
 * trip_data.region이 국내/해외 어디인지로 "국내여행"/"해외여행"을 판정한다
 * (지시서 §2-1: 이전엔 이 배지만 "경제·이슈" 기본값으로 남아있었음 — 티스토리
 * 카테고리 자체는 window.Config 수정으로 이미 맞게 잡히는 것과는 별개 경로).
 */
/**
 * 실측 버그(2026-09-18, 작업지시서 §5-①): 하노이/규슈처럼 trip_data가 없는(지역 매칭
 * 실패) 해외 키워드에서 배지가 "국내여행"으로 잘못 표시됨 — region이 null이면 무조건
 * "국내여행"을 기본값으로 찍고 있었기 때문. trip_data.region이 없으면 키워드 텍스트에서
 * extractRegion()으로 한 번 더 찾아보고, 그래도 못 찾으면(정말 지역이 특정 안 되는
 * 종합형 글) 국내/해외를 단정하지 말고 중립 라벨을 쓴다.
 */
function buildCategoryLabel(content) {
  if (content.category === 'travel') {
    const region = content.trip_data?.region ?? extractRegion(content.keyword ?? '');
    if (!region) return '여행'; // 국내/해외 단정 불가 — 지어내지 않음
    return isOverseasRegion(region) ? '해외여행' : '국내여행';
  }
  return CATEGORY_KR[content.category] ?? '경제·이슈';
}

// ── 마크다운 → HTML 변환 (GPT 출력의 **bold**, *italic*, 리스트 처리) ──────
function markdownToHtml(text) {
  if (!text) return '';
  let html = text;

  // 리스트 블록 처리 (연속된 - 항목을 <ul>로 묶기)
  html = html.replace(/((?:^|\n)[*-] .+)+/g, (block) => {
    const items = block.trim().split(/\n/).map((l) =>
      `<li>${l.replace(/^[*-] /, '').trim()}</li>`
    ).join('');
    return `<ul style="padding-left:22px;margin:10px 0;line-height:1.9">${items}</ul>`;
  });

  // 순서 있는 리스트 블록
  html = html.replace(/((?:^|\n)\d+\. .+)+/g, (block) => {
    const items = block.trim().split(/\n/).map((l) =>
      `<li>${l.replace(/^\d+\. /, '').trim()}</li>`
    ).join('');
    return `<ol style="padding-left:22px;margin:10px 0;line-height:1.9">${items}</ol>`;
  });

  // bold → strong
  html = html.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
  // italic (남은 단일 * 또는 _)
  html = html.replace(/\*(.+?)\*/g, '<em>$1</em>');
  html = html.replace(/_(.+?)_/g, '<em>$1</em>');

  // 빈 줄 → 단락 구분
  html = html.replace(/\n{2,}/g, '</p><p style="margin:0 0 14px;line-height:1.9">');
  // 단순 줄바꿈
  html = html.replace(/\n/g, '<br>');

  return html;
}

// ── 블로그 스타일시트 (카테고리 테마 포함) ───────────────────────────────────
function buildBlogStyles(category) {
  return `<style>
/* 포스트 전체 래퍼 — 기본 스킨에서도 가독성 확보 */
.mae-wrap{max-width:780px;margin:0 auto;font-family:'Noto Sans KR','Apple SD Gothic Neo','Malgun Gothic',sans-serif;font-size:16px;line-height:1.9;color:#1e293b;word-break:keep-all}
.mae-wrap p{margin:0 0 14px}
/* 헤더 진입 배너 */
.mae-hero{background:linear-gradient(135deg,#0f172a 0%,#1e3a8a 100%);color:#fff;border-radius:14px;padding:28px 24px 22px;margin:0 0 28px;position:relative;overflow:hidden}
.mae-hero::before{content:'';position:absolute;right:-20px;top:-20px;width:160px;height:160px;background:rgba(255,255,255,.04);border-radius:50%}
.mae-hero .hero-tag{font-size:12px;background:rgba(255,255,255,.18);padding:3px 12px;border-radius:20px;display:inline-block;margin-bottom:10px;letter-spacing:.5px}
.mae-hero .hero-title{margin:0 0 8px;font-size:22px;font-weight:700;line-height:1.4}
.mae-hero p{margin:0;font-size:14px;opacity:.85;line-height:1.7}
/* 소개 */
.blog-intro{background:#f8fafc;border-radius:10px;padding:16px 20px;color:#475569;margin:0 0 20px;font-size:15px;line-height:1.8;border-left:4px solid #94a3b8}
/* TL;DR */
.tldr-box{background:linear-gradient(135deg,#1e3a8a,#2563eb);color:#fff;border-radius:12px;padding:20px 24px;margin:0 0 28px;box-shadow:0 4px 20px rgba(30,58,138,.25)}
.tldr-box h4{margin:0 0 10px;font-size:14px;opacity:.8;letter-spacing:.5px;text-transform:uppercase}
.tldr-box ul{margin:0;padding-left:20px;font-size:14px;line-height:2}
.tldr-box li::marker{color:#93c5fd}
/* 섹션 헤더 */
.section-hdr{display:flex;align-items:center;gap:10px;margin:36px 0 8px;border-bottom:2px solid #e2e8f0;padding-bottom:10px}
.section-hdr .s-num{background:var(--cat-color,#2563eb);color:#fff;font-size:11px;font-weight:700;padding:3px 10px;border-radius:20px;flex-shrink:0;letter-spacing:.3px}
.section-hdr h2,.section-hdr h3{margin:0;font-size:19px;color:#0f172a;font-weight:700}
/* 이미지 */
.blog-img-wrap{margin:18px 0 8px;border-radius:12px;overflow:hidden;box-shadow:0 2px 12px rgba(0,0,0,.1)}
.blog-img-wrap img{width:100%;display:block}
.photo-credit{font-size:11px;color:#94a3b8;text-align:right;margin-top:4px}
/* callout */
.callout{background:#eff6ff;border-left:4px solid #3b82f6;padding:13px 18px;border-radius:0 8px 8px 0;margin:16px 0;font-size:14px;line-height:1.8;color:#1e40af}
/* 키워드 하이라이트 */
.keyword-mark{background:#fef3c7;padding:1px 5px;border-radius:3px;font-weight:700;color:#92400e}
/* 인포카드 */
.info-card-wrap{margin:20px 0;border-radius:10px;overflow:hidden;box-shadow:0 2px 10px rgba(0,0,0,.08)}
.info-card-wrap img{width:100%;display:block}
/* FAQ */
.faq-wrap{margin:24px 0}
.faq-item{background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:18px 22px;margin:12px 0;box-shadow:0 1px 4px rgba(0,0,0,.05)}
.faq-item:hover{border-color:#93c5fd;box-shadow:0 2px 12px rgba(59,130,246,.1)}
.faq-q{font-weight:700;color:#1e3a8a;margin-bottom:8px;font-size:15px}
.faq-q::before{content:'Q. ';color:#3b82f6}
.faq-a{color:#374151;font-size:14px;line-height:1.8}
/* 제휴 */
.affiliate-block{background:#fffbeb;border:1px solid #fde68a;border-radius:10px;padding:16px 20px;margin:18px 0}
.affiliate-block ul{margin:8px 0 0;padding-left:20px;line-height:1.9}
/* 키워드 태그 */
.keyword-tags{margin:24px 0;display:flex;flex-wrap:wrap;gap:8px}
.keyword-tag{background:#e0e7ff;color:#3730a3;font-size:12px;padding:5px 14px;border-radius:20px;font-weight:600}
/* CTA */
.cta-box{background:linear-gradient(135deg,#1e3a8a 0%,#3b82f6 100%);color:#fff;border-radius:14px;padding:32px 24px;text-align:center;margin:36px 0;box-shadow:0 6px 24px rgba(30,58,138,.3)}
.cta-box h3{margin:0 0 10px;font-size:20px;font-weight:700}
.cta-box p{margin:0 0 16px;font-size:14px;opacity:.9;line-height:1.7}
/* 트레쥴 코스 CTA(본문 중간·푸터 공용) — 지시서 2026-09-16 §3: 광고 배너처럼 보이던
   .cta-box 대신 연회색 + 왼쪽 세로선의 슬림한 한 줄 링크로 축소 */
.tradule-cta{background:#f8fafc;border-left:4px solid #2563eb;border-radius:0 8px 8px 0;padding:14px 18px;margin:28px 0;font-size:15px}
.tradule-cta a{color:#1e40af;font-weight:600;text-decoration:none}
.timeline-table{margin:24px 0}
.timeline-table h4{margin:0 0 10px;font-size:16px}
.timeline-table h5{margin:16px 0 8px;font-size:14px;font-weight:700;color:#374151}
.timeline-table table{width:100%;border-collapse:collapse;font-size:14px;margin-bottom:12px}
.timeline-table th,.timeline-table td{border:1px solid #e5e7eb;padding:8px 10px;text-align:left}
.timeline-table th{background:#f9fafb;font-weight:600}
.distance-disclosure{font-size:12px;color:#9ca3af;margin:-8px 0 16px}
.partners-disclosure{font-size:12px;color:#9ca3af;margin-top:24px;padding-top:12px;border-top:1px solid #e5e7eb}
.fact-sources{font-size:13px;color:#6b7280;margin:20px 0;padding:12px 16px;background:#f9fafb;border-radius:8px}
.fact-sources p{margin:0 0 6px}
.fact-sources ul{margin:0;padding-left:18px}
.fact-sources a{color:#4b5563}
${RELATED_POSTS_CSS}
${getThemeStyles(category)}
</style>`;
}

// ── 이동거리/시간 표기 — distanceSource 기반 자동 판정 (2026-09-15부터) ──────────
// 과거(09-08~09-09)엔 수동 스위치(STRAIGHT_LINE_DISTANCE_MODE)로 전환했으나, 트레쥴이
// 응답에 distanceSource("route" | "straight")를 실어주는 것을 확인(2026-09-15 회신) —
// 경로 조회 실패 시 응답별로 "straight"가 될 수 있으므로 포스트마다 자동 판정한다.
// distanceSource가 없는(구버전 캐시 등) 경우는 "route"로 간주 — 지금까지 실제 경로였던
// 기간이 훨씬 길고, 없다고 직선거리로 단정하면 오히려 불필요한 고지가 남발될 수 있음.
function isStraightLineDistance(tripData) {
  return tripData?.distanceSource === 'straight';
}

// ── ① TL;DR 박스 ──────────────────────────────────────────────────────────
// 지시서 A-1: "~라면 ~가 중요합니다" 식 섹션 첫 문장 복붙은 요약이 아니라 정보 0.
// trip_data가 있으면 실제 수치·동선(거리·스팟수·평점·리뷰수)만으로 구성하고,
// 없을 때만 기존 방식(섹션 첫 문장)으로 폴백한다.
function buildTldrBox(sections, tripData, factCheck) {
  // 2026-09-18: trip_data 없는 종합형 글의 TL;DR이 본문 첫 문장을 그대로 복사해
  // "읽을 이유가 없다"는 지적 — fact_check(검증된 사실)가 있으면 그 수치로 대체한다.
  const bullets = tripData?.spots?.length
    ? buildTldrBulletsFromTripData(tripData)
    : (factCheck?.verifiedFacts?.length ? buildTldrBulletsFromFactCheck(factCheck) : buildTldrBulletsFromSections(sections));
  if (!bullets.length) return '';
  return (
    `<div class="tldr-box">\n` +
    `<h4>한눈에 보기</h4>\n` +
    `<ul>\n${bullets.join('\n')}\n</ul>\n` +
    `</div>`
  );
}

function buildTldrBulletsFromTripData(tripData) {
  const spots = tripData.spots ?? [];
  const bullets = [];
  const straightLine = isStraightLineDistance(tripData);

  if (straightLine) {
    // 소요시간·이동수단은 직선거리 추정이라 근거 없음 — 거리만, 출처를 명시해 남긴다.
    const distancePart = tripData.totalDistanceKm ? `직선거리 기준 약 ${tripData.totalDistanceKm}km · ` : '';
    bullets.push(`<li>${distancePart}${spots.length}곳</li>`);
  } else {
    const totalHours = spots.reduce((sum, s) => sum + (s.toNextMinutes ?? 0), 0) / 60;
    const distancePhrase = formatDistancePhrase(tripData);
    const distancePart = distancePhrase ? `${distancePhrase} · ` : '';
    const timePart = totalHours > 0 ? ` · 약 ${totalHours < 1 ? Math.round(totalHours * 60) + '분' : totalHours.toFixed(1) + '시간'}` : '';
    bullets.push(`<li>${distancePart}${spots.length}곳${timePart}</li>`);
  }

  // ratingSource(2026-09-15 확인 필드, 예: "Google"/"Kakao")가 있으면 평점 옆에 출처
  // 표기 — 이전 지시서 지적("무표기가 제일 위험", B-4) 대응. 없으면 생략.
  // 2026-10-01: 항목마다 ", google"을 붙이지 않는다 — 출처는 "종류별 장소 순위" 섹션에서 글 전체에 한 번만 밝힌다.
  const sourceSuffix = '';
  const route = spots.map((s) => s.name).join(' → '); // D-159: 평점·리뷰 수 제거
  bullets.push(`<li>${route}</li>`);

  if (!straightLine) {
    const modes = [...new Set(spots.map((s) => s.toNextMode).filter(Boolean))];
    if (modes.length) {
      const modeKr = { car: '차량', walk: '도보', transit: '대중교통', bus: '버스', train: '기차', boat: '배편', ferry: '배편' };
      bullets.push(`<li>이동수단: ${modes.map((m) => modeKr[m] ?? m).join(', ')} 기준</li>`);
    }
  }

  return bullets;
}

/** trip_data 없는 종합형 글의 TL;DR — 검증된 사실(factSearch)의 수치를 그대로 목록화. */
function buildTldrBulletsFromFactCheck(factCheck) {
  const bullets = factCheck.verifiedFacts.slice(0, 4).map((f) => `<li>${f}</li>`);
  if (factCheck.sources?.length) {
    bullets.push(`<li>출처 ${factCheck.sources.length}건 확인됨</li>`);
  }
  return bullets;
}

/** 거리 관련 문구 아래 1회만 노출하는 직선거리 고지 — distanceSource==='straight'일 때만. */
function buildStraightLineDisclosure(tripData) {
  if (!isStraightLineDistance(tripData) || !tripData?.spots?.length) return '';
  return `<p class="distance-disclosure">※ 거리는 장소 간 직선거리 기준입니다. 실제 이동 거리와 시간은 경로에 따라 더 깁니다.</p>`;
}

function buildTldrBulletsFromSections(sections) {
  return (sections ?? [])
    .slice(0, 5)
    .map((s) => {
      // 마크다운 제거 후 첫 문장 추출
      const plain = (s.body ?? '').replace(/\*\*(.+?)\*\*/g, '$1').replace(/\*(.+?)\*/g, '$1').replace(/_(.+?)_/g, '$1');
      const first = plain.split(/(?<=[.!?])\s+/)[0].trim();
      return first ? `<li>${first}</li>` : null;
    })
    .filter(Boolean);
}

// ── B-3(작업지시서 §B): 동선 타임라인 표 ──────────────────────────────────
// trip_data의 order/rating/toNextMinutes/toNextMode를 프로즈로 풀어쓰지 않고
// 표로 그대로 노출한다 — 이미 있는 데이터이므로 트레쥴 응답 확장 없이 가능.
const MODE_KR = { car: '차량', walk: '도보', transit: '대중교통', bus: '버스', train: '기차' };

function formatToNext(spot, straightLine) {
  // distanceSource==='straight'일 때는 toNextMinutes/toNextMode도 같은 직선거리÷고정속도
  // 추정값이라 TL;DR과 동일한 이유로 신뢰할 수 없음 — 표에서도 시간·이동수단 대신 "-"만 남긴다.
  if (straightLine) return '-';
  if (spot.toNextMinutes == null) return '-';
  const mode = spot.toNextFallback === 'driving' ? '차량 기준 ' : (spot.toNextMode ? `${MODE_KR[spot.toNextMode] ?? spot.toNextMode} ` : '');
  return `${mode}${spot.toNextMinutes}분`;
}

function formatRating(spot, ratingSource = null) {
  if (typeof spot.rating !== 'number') return '-';
  const reviewPart = typeof spot.reviewCount === 'number' ? ` (${spot.reviewCount.toLocaleString()})` : '';
  return `★${spot.rating}${reviewPart}`;
}

// 지시서 §2(2026-09-08): course-brief의 imageUrl(번호 마커 + 동선 라인 지도, 트레쥴 워터마크
// 포함)을 본문에 삽입한다. 이 글에만 있는 자산이라 무관한 Pexels 스톡 사진보다 신뢰도가 높음.
// null이면(옛 캐시·GCP Maps 미활성 지역 등) 조용히 생략 — 창작 금지(C-2 원칙과 동일 취지).
function buildCourseMapImage(tripData) {
  if (!tripData?.imageUrl) return '';
  const label = `${tripData.region ?? ''} ${tripData.days === 1 ? '당일' : `${tripData.days ?? ''}일`} 코스`.trim();
  return (
    `<div class="blog-img-wrap">\n` +
    `<img src="${tripData.imageUrl}" alt="${label} 지도" loading="lazy" />\n` +
    `<p class="photo-credit">코스 지도 · 트레쥴</p>\n` +
    `</div>`
  );
}

/** tripData.dayTotals 값이 숫자든 { distanceKm, spots } 객체든 방어적으로 처리
 *  (실측 확인: write-kin-answer.js와 동일한 스키마 이슈, 2026-09-18). */
function extractDayKm(entry) {
  if (entry == null) return null;
  if (typeof entry === 'number') return entry;
  if (typeof entry === 'object') return entry.distanceKm ?? entry.km ?? entry.total ?? null;
  return null;
}

/**
 * 2026-09-28 정정(작업지시서 "세부 글 해부" §2, 실측): dayTotals가 배열
 * `[{day:1,distanceKm:7.2},{day:2,...},...]` 형태로 올 때 `dayTotals[String(day)]`
 * (예: `dayTotals["1"]`)로 찾으면, 배열 인덱스 "1"은 **두 번째** 원소(day:2)를
 * 가리켜 하루씩 밀리는 사고가 났다("1일차" 자리에 실제 2일차 값 표시, 실제
 * 1일차 7.2km는 통째로 누락). day 필드를 직접 매칭해서 찾는다 — 객체로 오는
 * 옛 스키마({"1":{...}})도 계속 지원.
 */
function findDayTotal(dayTotals, day) {
  if (!dayTotals) return null;
  if (Array.isArray(dayTotals)) {
    return dayTotals.find((d) => d?.day === day || Number(d?.day) === day) ?? null;
  }
  return dayTotals[String(day)] ?? dayTotals[day] ?? null;
}

/**
 * 2026-09-22(작업지시서 "일본 여행 → 일본은 통과시키면 안 됩니다" §6): totalDistanceKm은
 * 트레쥴 API가 "일자 내 이동만" 합산한 값이다 — 이걸 "총 이동 72.6km"라고 쓰면 다일차
 * 코스에서 일자 간 이동(도시 간 이동 등)이 빠진 채 총량처럼 읽혀 오해를 부른다(같은
 * 도시 코스에서도 향후 사고 방지를 위해 표기를 통일한다). dayTotals가 있으면 일자별
 * 값을 그대로 보여주고, 없으면 "하루 평균"으로만 표현해 "총합"이라는 인상을 피한다.
 */
function formatDistancePhrase(tripData) {
  const totalKm = tripData?.totalDistanceKm;
  if (!totalKm) return '';
  const days = tripData?.days ?? 1;

  const dayNumbers = Array.from({ length: days }, (_, i) => i + 1);
  // D-147: 종일 일정(facilityDay) 날은 km 대신 "N일차 종일(장소)"로 표기하고 평균에서 제외한다.
  const byDay = groupByDay(tripData?.spots ?? []);
  const perDay = dayNumbers.map((day) => {
    const list = byDay.get(day) ?? [];
    const fac = getFacilitySpot(tripData, day, list);
    if (fac) return { day, facility: fac.name };
    const km = extractDayKm(findDayTotal(tripData?.dayTotals, day));
    // D-150: 거리 0(배편 날처럼 집계 안 된 날)은 "0km"로 쓰지 않고 평균에서도 뺀다 — 한눈에 보기·FAQ와 같은 기준.
    if (typeof km === 'number' && km > 0) return { day, km };
    return { day, boat: list.some((sp, i) => isBoatLeg(sp, list[i + 1])) };
  });
  const measured = perDay.filter((x) => typeof x.km === 'number');

  if (days <= 1 || measured.length === 0 || measured.length + perDay.filter((x) => x.facility).length < 2) {
    return `이동 ${totalKm}km`;
  }

  const avgKm = (measured.reduce((sum, x) => sum + x.km, 0) / measured.length).toFixed(1);
  const breakdown = perDay
    .map((x) => (x.facility ? `${x.day}일차 종일(${x.facility})` : typeof x.km === 'number' ? `${x.day}일차 ${x.km}km` : x.boat ? `${x.day}일차 배편 이동` : null))
    .filter(Boolean)
    .join(' · ');
  return `${measured.length < perDay.length ? '이동한 날 평균' : '하루 평균 이동'} ${avgKm}km (${breakdown})`;
}

/**
 * 일차별로 표를 나눈다 (작업지시서 2026-09-18 "본문이 검정 글 덩어리" §1 — "1번이
 * 전부입니다"). 예전엔 스팟을 순서대로 한 표에 다 넣어서 "1일차/2일차" 구분이 안
 * 보였다. write-kin-answer.js의 day-그룹 로직과 같은 방식.
 */
function buildTimelineTable(tripData) {
  const spots = tripData?.spots ?? [];
  if (spots.length === 0) return '';

  // distanceSource==='straight'일 때는 "다음까지"가 전부 "-"가 되는 무의미한 열이라
  // 아예 뺀다(순서/장소/평점만).
  const straightLine = isStraightLineDistance(tripData);
  const showNextCol = !straightLine;
  const nextTh = showNextCol ? '<th>다음까지</th>' : '';

  const byDay = new Map();
  for (const spot of spots) {
    const day = spot.day ?? 1;
    if (!byDay.has(day)) byDay.set(day, []);
    byDay.get(day).push(spot);
  }
  const dayNumbers = [...byDay.keys()].sort((a, b) => a - b);
  const kmLabel = straightLine ? '직선거리 약' : '이동';

  const blocks = dayNumbers.map((day) => {
    const daySpots = byDay.get(day);
    const dayEntry = findDayTotal(tripData.dayTotals, day);
    const dayKm = extractDayKm(dayEntry);
    const kmSuffix = dayKm
      ? ` (${kmLabel} ${dayKm}km)`
      : (dayNumbers.length === 1 && tripData.totalDistanceKm ? ` (${kmLabel} ${tripData.totalDistanceKm}km)` : '');

    const rows = daySpots.map((s) => {
      const nextTd = showNextCol ? `<td>${formatToNext(s, straightLine)}</td>` : '';
      return `<tr><td>${s.order ?? ''}</td><td>${s.name}</td>${nextTd}</tr>`;
    }).join('\n');

    return (
      `<h5>${dayNumbers.length > 1 ? `${day}일차` : (tripData.days === 1 ? '당일' : `${day}일차`)}${kmSuffix}</h5>\n` +
      `<table>\n<thead><tr><th>순서</th><th>장소</th>${nextTh}</tr></thead>\n` +
      `<tbody>\n${rows}\n</tbody>\n</table>`
    );
  });

  return (
    `<div class="timeline-table">\n` +
    `<h4>🗺️ 동선 타임라인</h4>\n` +
    blocks.join('\n\n') +
    `\n</div>`
  );
}

// ── ① 키워드 하이라이트 (각 키워드 첫 등장만) ─────────────────────────────
function highlightKeywords(text, keywords) {
  if (!keywords?.length || !text) return text;
  let result = text;
  for (const kw of keywords) {
    if (kw.length < 2) continue;
    const esc = kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // 첫 등장만 하이라이트 — 과도한 마킹 방지
    result = result.replace(new RegExp(esc), `<span class="keyword-mark">${kw}</span>`);
  }
  return result;
}

// ── ① 키워드 태그 클라우드 ────────────────────────────────────────────────
function buildKeywordTags(keywords) {
  if (!keywords?.length) return '';
  const tags = keywords
    .slice(0, 10)
    .map((kw) => `<span class="keyword-tag">#${kw}</span>`)
    .join('\n');
  return `<div class="keyword-tags">\n${tags}\n</div>`;
}

// 애드센스 슬롯 HTML — 실제 슬롯 ID는 .env에서 주입
function adsenseSlot(position) {
  const clientId = process.env.ADSENSE_CLIENT_ID || 'ca-pub-XXXXXXXXXX';
  const slotId   = process.env.ADSENSE_SLOT_ID   || '0000000000';
  return (
    `<!-- AdSense: ${position} -->\n` +
    `<ins class="adsbygoogle" style="display:block" ` +
    `data-ad-client="${clientId}" data-ad-slot="${slotId}" ` +
    `data-ad-format="auto" data-full-width-responsive="true"></ins>\n` +
    `<script>(adsbygoogle = window.adsbygoogle || []).push({});</script>`
  );
}

// ── 쿠팡 파트너스 Open API ─────────────────────────────────────────────────

/**
 * data/coupang/links.json → COUPANG_MANUAL_LINKS 환경변수 순으로 링크를 로드한다.
 */
const COUPANG_LINKS_FILE = path.resolve(__dirname, '../../data/coupang/links.json');

function loadManualCoupangLinks() {
  const result = [];

  // 1순위: data/coupang/links.json
  try {
    const raw = JSON.parse(fs.readFileSync(COUPANG_LINKS_FILE, 'utf8'));
    for (const entry of raw.entries ?? []) {
      if (!entry.url || entry.url.includes('REPLACE_ME')) continue;
      if (Array.isArray(entry.tags) && entry.tags.length) continue; // D-144: 태그 항목은 여행 글 전용(coupangTravel.js) — 경제 글 랜덤 폴백에 섞이지 않게 제외
      for (const kw of entry.keywords ?? []) {
        result.push({ keyword: kw, ...entry });
      }
    }
  } catch { /* 파일 없으면 무시 */ }

  // 2순위: COUPANG_MANUAL_LINKS 환경변수 (레거시)
  const envRaw = process.env.COUPANG_MANUAL_LINKS;
  if (envRaw) {
    for (const entry of envRaw.split(',')) {
      const idx = entry.indexOf(':');
      if (idx < 0) continue;
      const kw  = entry.slice(0, idx).trim();
      const url = entry.slice(idx + 1).trim();
      if (kw && url && !result.find((r) => r.keyword === kw)) {
        result.push({ keyword: kw, name: kw, url, html: null, blog_html: null });
      }
    }
  }

  return result;
}

let MANUAL_COUPANG_ENTRIES = loadManualCoupangLinks();

/** 파이프라인 중 links.json이 갱신됐을 때 인메모리 캐시를 새로 로드한다. */
export function reloadCoupangLinks() {
  MANUAL_COUPANG_ENTRIES = loadManualCoupangLinks();
  logger.info(`[monetizer] 쿠팡 링크 재로드: ${MANUAL_COUPANG_ENTRIES.length}개`);
}

/**
 * 키워드와 가장 잘 매칭되는 수동 딥링크를 반환한다.
 * 완전 일치 → 부분 일치 순으로 검색.
 */
export function getManualCoupangLink(keyword) {
  if (MANUAL_COUPANG_ENTRIES.length === 0) return null;

  // 모든 매칭 수집 (완전 일치 + 부분 일치)
  const matches = MANUAL_COUPANG_ENTRIES.filter(
    (e) => e.keyword === keyword || keyword.includes(e.keyword) || e.keyword.includes(keyword.slice(0, 3))
  );

  // 매칭 없으면 전체 중 랜덤 폴백
  const pool = matches.length > 0 ? matches : MANUAL_COUPANG_ENTRIES;

  // 같은 product id끼리 중복 제거 후 랜덤 선택 (로테이션)
  const unique = [...new Map(pool.map((e) => [e.id, e])).values()];
  const picked = unique[Math.floor(Math.random() * unique.length)];
  return { url: picked.url, label: picked.name, html: picked.html ?? null, blog_html: picked.blog_html ?? null };
}
function buildCoupangSignature(method, url, secretKey) {
  const datetime = new Date().toISOString().replace(/[-:]/g, '').split('.')[0] + 'Z';
  const path_ = new URL(url).pathname + new URL(url).search;
  const message = datetime + method + path_;
  const signature = crypto
    .createHmac('sha256', secretKey)
    .update(message)
    .digest('hex');
  return { datetime, signature };
}

async function searchCoupangProducts(keyword, limit = 3) {
  const { accessKey, secretKey, partnersId } = config.coupang;
  if (!accessKey || !secretKey) return [];

  const url = `https://api-gateway.coupang.com/v2/providers/affiliate_open_api/apis/openapi/v1/products/search?keyword=${encodeURIComponent(keyword)}&limit=${limit}`;
  const { datetime, signature } = buildCoupangSignature('GET', url, secretKey);

  try {
    await throttle(500);
    const res = await axios.get(url, {
      headers: {
        Authorization: `CEA algorithm=HmacSHA256, access-key=${accessKey}, signed-date=${datetime}, signature=${signature}`,
        'Content-Type': 'application/json;charset=UTF-8',
      },
      timeout: 10000,
    });

    return (res.data?.data?.productData ?? []).map((p) => ({
      name:       p.productName,
      price:      p.productPrice,
      deep_link:  p.productUrl,
      image_url:  p.productImage,
      rating:     p.productRating,
    }));
  } catch (err) {
    logger.warn(`[monetizer] Coupang API failed for "${keyword}": ${err.message}`);
    return [];
  }
}

// ── 제휴 링크 HTML 블록 생성 ───────────────────────────────────────────────
function buildAffiliateBlock(products, anchorText) {
  if (products.length === 0) return '';

  const items = products.slice(0, 2).map((p) => {
    const priceText = p.price ? `<span style="font-size:13px;color:#f59e0b;font-weight:bold;">${Number(p.price).toLocaleString()}원</span>` : '';
    return (
      `<a href="${p.deep_link}" target="_blank" rel="nofollow sponsored" ` +
      `style="display:flex;align-items:center;gap:12px;text-decoration:none;color:#1e293b;padding:10px 0;border-bottom:1px solid #e2e8f0;">` +
      (p.image_url ? `<img src="${p.image_url}" alt="${p.name}" style="width:56px;height:56px;object-fit:contain;border-radius:8px;flex-shrink:0;">` : `<span style="font-size:24px;flex-shrink:0;">🛒</span>`) +
      `<div><div style="font-size:14px;font-weight:600;line-height:1.4;">${p.name.slice(0, 40)}${p.name.length > 40 ? '…' : ''}</div>` +
      `${priceText}<span style="font-size:12px;color:#64748b;"> 쿠팡 최저가 →</span></div></a>`
    );
  }).join('\n');

  return (
    `<div style="border:1px solid #fde68a;border-radius:12px;padding:16px 20px;margin:20px 0;background:#fffbeb;">\n` +
    `<p style="font-size:13px;font-weight:700;color:#92400e;margin:0 0 8px;">🛒 ${anchorText}</p>\n` +
    items + '\n' +
    `<p style="font-size:11px;color:#94a3b8;margin:10px 0 0;">이 포스팅은 쿠팡 파트너스 활동의 일환으로, 이에 따른 일정액의 수수료를 제공받습니다.</p>\n` +
    `</div>`
  );
}

// ── 섹션 HTML 렌더링 ───────────────────────────────────────────────────────

// 섹션 번호에 맞는 이모지 레이블
const SECTION_LABELS = ['① 핵심 정보', '② 자세히 보기', '③ 심층 분석', '④ 실전 적용', '⑤ 마무리'];

// 2026-09-29(작업지시서 "사실은 맞췄습니다. 이제 읽히는 글로" §4 · "일자 카드 다듬기"): 일자 섹션을
// 카드로 — (그날 지도) + 부제 + 표 + 데이터로 만든 "이 날의 포인트". 공용 로직은 utils/dayCard.js.
const DAY_HEADING_PATTERN = /(\d+)\s*일차/;

// ── D-137(AUTOPI4): 트레쥴 코스 페이지 CTA + 장소 단위 제휴 ─────────────────────────────
// 트레쥴 CTA는 공개 코스 페이지(/course/{지역}/{일수})로만 연결한다(planner·course-open 금지 — 로그인 독자의 계획 덮어쓰기 위험).
// 발행 직전 링크가 200이 아니면 CTA를 넣지 않는다(트레쥴 코스 페이지 404 회귀 동안 자동으로 빠짐).
// D-157(AUTOPI2): 트레쥴은 숫자 주소(/course/하노이/3)를 정본 라벨 주소(/course/하노이/2박3일)로 영구 리다이렉트한다 — 처음부터 라벨 주소로 링크한다.
const TRADULE_DAY_LABELS = { 1: '당일치기', 2: '1박2일', 3: '2박3일', 4: '3박4일', 5: '4박5일', 6: '5박6일', 7: '5박7일' };
export function traduleDayLabel(days) { return TRADULE_DAY_LABELS[days] ?? String(days); }

async function buildTraduleCoursePageUrl(tripData, slug) {
  if (!tripData?.region || !tripData?.days) return null;
  let origin = 'https://www.tradule.co.kr';
  try { if (tripData.appUrl) origin = new URL(tripData.appUrl).origin; } catch { /* 기본값 */ }
  const base = `${origin}/course/${encodeURIComponent(tripData.region)}/${encodeURIComponent(traduleDayLabel(tripData.days))}`;
  const url = `${base}?utm_source=maeilg&utm_medium=blog&utm_campaign=${encodeURIComponent(slug || tripData.region)}`;
  for (const method of ['HEAD', 'GET']) {
    try {
      const res = await fetch(base, { method, headers: traduleHeaders(), redirect: 'manual', // 라벨 주소는 리다이렉트 없이 200이어야 정상
         signal: AbortSignal.timeout(8000) });
      if (res.status === 200) return url;
      if (method === 'HEAD' && (res.status === 405 || res.status === 501)) continue;
      logger.warn(`[monetizer] 트레쥴 코스 페이지 ${res.status} → CTA 생략: ${base}`);
      return null;
    } catch (err) {
      if (method === 'GET') { logger.warn(`[monetizer] 트레쥴 코스 페이지 확인 실패 → CTA 생략: ${err.message}`); return null; }
    }
  }
  return null;
}

function buildPlaceAffiliateLinks(tripData, slug) {
  const out = { byDay: new Map(), hotelHtml: '', count: 0 };
  if (!tripData?.spots?.length || APPROVED_AFFILIATE_BRANDS.length === 0) return out;
  const region = tripData.region ?? '';
  const subId = `blog_${region}_${slug || ''}`.replace(/[^a-zA-Z0-9가-힣_-]/g, '_').slice(0, 60); // blog_{지역}_{slug} (eSIM 링크 규칙과 동일)
  const pick = (kind) => APPROVED_AFFILIATE_BRANDS.find((b) => b.kind === kind && (b.regions === '*' || (Array.isArray(b.regions) && b.regions.includes(region))));
  const mk = (b, query) => b.urlTemplate
    .replace(/\{query2\}/g, encodeURIComponent(encodeURIComponent(query)))
    .replace(/\{query\}/g, encodeURIComponent(query))
    .replace(/\{region\}/g, encodeURIComponent(region))
    .replace(/\{subId\}/g, encodeURIComponent(subId));
  const link = (b, query, text) =>
    `<a href="${mk(b, query)}" target="_blank" rel="nofollow sponsored noopener">${text}</a>`;
  let count = 0;
  const hotel = pick('hotel');
  const reserveHotel = hotel ? 1 : 0;
  const byDay = groupByDay(tripData.spots);
  for (const [day, list] of [...byDay.entries()].sort((a, b) => a[0] - b[0])) {
    if (count + reserveHotel >= MAX_AFFILIATE_LINKS_PER_POST) break;
    const facility = getFacilitySpot(tripData, day, list);
    const island = list.find((sp) => isIslandName(sp.name)) ?? list.find((sp) => /선착장/.test(sp.name ?? '')); // 섬 이름이 검색어로 더 정확
    const entry = list.find((sp) => /전망대|수족관|아쿠아리움|타워|tower|동물원|테마파크/i.test(sp.name ?? ''));
    let target = null; let kind = null;
    if (facility) { target = facility; kind = 'ticket'; }
    else if (island) { target = island; kind = 'tour'; }
    else if (entry) { target = entry; kind = 'ticket'; }
    const brand = kind ? pick(kind) : null;
    if (!brand) continue;
    out.byDay.set(day, `<p style="margin:0 0 14px;font-size:14px">🎟 ${link(brand, target.name, `${target.name} ${brand.label ?? (kind === 'tour' ? '투어 확인' : '입장권 확인')}`)} <span style="color:#94a3b8">(제휴 링크)</span></p>\n`);
    count += 1;
  }
  if (hotel && region) {
    out.hotelHtml = `<p style="margin:0 0 14px;font-size:14px">🏨 ${link(hotel, region, `${region} 숙소 보기`)} <span style="color:#94a3b8">(제휴 링크)</span></p>`;
    count += 1;
  }
  out.count = count;
  return out;
}

function buildDayCardHtml(tripData, day, narrativeHtml, extraHtml = '') {
  const daySpots = (tripData.spots ?? []).filter((sp) => (sp.day ?? 1) === day).sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  if (daySpots.length === 0) return '';
  const subtitle = buildDaySubtitle(daySpots, tripData.distanceSource === 'straight', getFacilitySpot(tripData, day, daySpots));
  const straightLine = isStraightLineDistance(tripData);
  const rows = daySpots.map((sp, idx) => {
    const isLast = idx === daySpots.length - 1;
    const next = isLast ? '—' : (isBoatLeg(sp, daySpots[idx + 1]) ? '배편 (시간 미확인)' : formatToNext(sp, straightLine));
    return `<tr><td>${idx + 1}</td><td>${sp.name}</td><td>${inferSpotKind(sp) ?? '—'}</td>${straightLine ? '' : `<td>${next}</td>`}</tr>`;
  }).join('\n');
  const points = buildDayPoints(tripData, day);
  const dayMapUrl = tripData.dayImageUrls?.[day - 1];
  const mapHtml = dayMapUrl
    ? `<div class="blog-img-wrap"><img src="${dayMapUrl}" alt="${day}일차 동선 지도" loading="lazy" style="width:100%;height:auto;display:block;" /></div>\n`
    : '';
  return (
    mapHtml +
    (subtitle ? `<p style="margin:0 0 10px;color:#64748b;font-size:14px">${subtitle}</p>\n` : '') +
    `<div class="timeline-table"><table>\n<thead><tr><th>순서</th><th>장소</th><th>종류</th>${straightLine ? '' : '<th>다음 이동</th>'}</tr></thead>\n<tbody>\n${rows}\n</tbody>\n</table></div>\n` +
    (points.length ? `<p style="margin:10px 0 14px;line-height:1.9"><b>이 날의 포인트</b> — ${points.join(' ')}</p>\n` : '') +
    (narrativeHtml ? `<p style="margin:0 0 14px;line-height:1.9">${narrativeHtml}</p>\n` : '') +
    extraHtml
  );
}

/**
 * @param {Array}  sections
 * @param {Object} affiliateMap  - position별 제휴 HTML
 * @param {Array}  bodyImages    - blog_assets.body_images
 * @param {Array}  seoKeywords   - 하이라이트할 키워드 목록
 * @param {string} catColor      - 카테고리 색상 hex
 * @param {Object} tripData      - 일자 카드 생성용(없으면 일반 렌더)
 */
/**
 * D-155(AUTOPI1): 평점·리뷰 출처 표기. Google 값에는 정책이 요구하는 "Google Maps"(대소문자·번역 고정, 줄바꿈 금지, translate="no")만 쓰고,
 * 카카오 등 다른 출처는 그 출처명 그대로 — Google이 아닌 값에 Google Maps를 붙이지 않는다. 출처를 모르면 아무것도 쓰지 않는다.
 */
export function ratingAttributionHtml(tripData) {
  // D-159(AUTOPI4): 평점·리뷰를 더 쓰지 않으므로 문구는 "장소 정보 제공". 출처가 카카오면 카카오맵, 그 외(미표기 포함)는 Google Maps(트레쥴 장소 데이터 출처).
  const src = String(tripData?.ratingSource ?? '').trim();
  if (!tripData?.spots?.length) return '';
  const style = 'font-size:12px;color:#5E5E5E;margin:4px 0 16px';
  if (/kakao/i.test(src)) return `<p style="${style}">장소 정보 제공: 카카오맵</p>`;
  if (src && !/google/i.test(src)) return `<p style="${style}">장소 정보 제공: ${src.replace(/[<>&]/g, '')}</p>`;
  return `<p style="${style}">장소 정보 제공: <span translate="no" style="white-space:nowrap;font-family:Roboto,sans-serif;font-weight:400">Google Maps</span></p>`;
}

function renderSections(sections, affiliateMap, bodyImages = [], seoKeywords = [], catColor = '#2563eb', tripData = null, extras = {}) {
  // 2026-09-29(§3): 같은 이미지는 글 안에서 1번만. 예전엔 섹션 인덱스에 맞는 이미지가
  // 없으면 bodyImages[i % length]로 순환해 같은 사진·지도가 여러 섹션에 반복됐다.
  const usedImageUrls = new Set();
  // D-110: 본문 첫 이미지로 이미 들어가는 코스 지도를 첫 섹션 이미지로 또 넣지 않는다.
  if (tripData?.imageUrl) usedImageUrls.add(tripData.imageUrl);
  let lastDayIdx = -1;
  if (tripData?.spots?.length) sections.forEach((sec, idx) => { if (!sec.html && DAY_HEADING_PATTERN.test(sec.heading ?? '')) lastDayIdx = idx; });
  return sections
    .map((s, i) => {
      const tag = s.level === 'h3' ? 'h3' : 'h2';
      const hookKey = `section${i + 1}_end`;
      const affiliateHtml = affiliateMap[hookKey] ?? '';
      const dayMatch = (tripData?.spots?.length && !s.html) ? (s.heading ?? '').match(DAY_HEADING_PATTERN) : null;

      // 섹션 인덱스와 정확히 일치하는 이미지만(순환 금지). 일자 섹션에는 스톡 사진을 넣지 않는다.
      let imgData = dayMatch ? null : (bodyImages.find((img) => img.section_index === i) ?? null);
      // 작가명이 빈 Pexels 사진("Photo by Pexels on Pexels")은 제외, 중복 URL도 제외
      if (imgData?.pexels_id && !(imgData.photographer ?? '').trim()) imgData = null;
      if (imgData && usedImageUrls.has(imgData.image_url)) imgData = null;
      if (imgData?.image_url) usedImageUrls.add(imgData.image_url);
      // 첫 섹션 이미지에는 메인 키워드 포함 (SEO alt 최적화)
      const altText = i === 0
        ? `${seoKeywords[0] ?? ''} - ${s.heading}`.trim()
        : `${s.heading} (${seoKeywords[0] ?? ''})`.trim();
      const creditHtml = imgData?.pexels_id
        ? `<p class="photo-credit">Photo by ${imgData.photographer} on Pexels</p>\n`
        : '';
      const imageHtml = imgData?.image_url
        ? `<div class="blog-img-wrap">\n` +
          `<img src="${imgData.image_url}" alt="${altText}" loading="lazy" style="width:100%;height:auto;display:block;" />\n` +
          creditHtml +
          `</div>`
        : '';

      let contentHtml;
      if (s.html) {
        // D-166: 근거 설명 템플릿 — 코드가 만든 HTML을 그대로 쓴다. {{ATTRIBUTION}}·{{DAY_EXTRA_n}} 자리만 치환한다.
        contentHtml = s.html
          .replace('{{ATTRIBUTION}}', extras.ratingAttrHtml ?? '')
          .replace('{{NEXT_DAY_LINK}}', extras.nextDayLinkHtml ?? '')
          .replace('{{CHECKLIST_EXTRA}}', extras.checklistHtml ?? '')
          .replace(/\{\{DAY_EXTRA_(\d+)\}\}/g, (_, d) => extras.dayAffiliate?.get(Number(d)) ?? '');
      } else if (dayMatch) {
        // 본문 = "코드 목록\n\n해설" — 목록은 표로 대체하고 해설만 남긴다.
        const rawBody = s.body ?? '';
        const idx = rawBody.indexOf('\n\n');
        const narrative = idx >= 0 ? rawBody.slice(idx + 2) : '';
        const narrativeHtml = narrative ? highlightKeywords(markdownToHtml(narrative), seoKeywords) : '';
        contentHtml = buildDayCardHtml(tripData, Number(dayMatch[1]), narrativeHtml, extras.dayAffiliate?.get(Number(dayMatch[1])) ?? '');
      } else {
        // 마크다운 → HTML 변환 후 키워드 하이라이트. ("핵심:" callout 상자는 2026-09-29 제거 —
        // 첫 문장을 그대로 복사해 한 섹션에 같은 내용이 반복됐다.)
        contentHtml = `<p style="margin:0 0 14px;line-height:1.9">${highlightKeywords(markdownToHtml(s.body ?? ''), seoKeywords)}</p>\n`
          // <p> 안에 <ul>/<ol>이 들어가는 잘못된 중첩 정리(블록 앞뒤에서 문단을 닫고 다시 연다)
          .replace(/<p style="margin:0 0 14px;line-height:1.9">(<(?:ul|ol)\b)/g, '$1')
          .replace(/(<\/(?:ul|ol)>)<\/p>/g, '$1');
      }

      return (
        // ① 섹션 헤더: 번호 뱃지 + 카테고리 색상
        (s.id === 'closing' ? (extras.bottomCtaHtml ?? '') : '') + // D-176: 마무리 바로 위 트레쥴 버튼
        // D-172: 근거 템플릿 중간 광고는 2일차 이상 코스에서 가운데 일차 앞에 1회
        (s.html && s.day && (tripData?.days ?? 1) >= 2 && s.day === Math.floor((tripData?.days ?? 1) / 2) + 1 ? (extras.adBetweenDays ?? '') : '') +
        `<div class="section-hdr" style="--cat-color:${catColor}">\n` +
        (s.html ? '' : `<span class="s-num">${i + 1}</span>\n`) + // D-172: 근거 템플릿은 번호 배지 없이 H2만
        `<${tag}${s.id ? ` id="${s.id}"` : ''}>${s.heading}</${tag}>\n` +
        `</div>\n` +
        `${imageHtml}\n` +
        contentHtml +
        `${affiliateHtml}` +
        (/한눈에/.test(s.heading ?? '') ? (extras.afterGlanceHtml ?? '') : '') +
        (s.id === 'overview' ? (extras.adAfterOverview ?? '') : '') +
        (i === lastDayIdx ? (extras.ratingAttrHtml ?? '') : '')
      );
    })
    .join('\n\n');
}

function renderFaq(faqList) {
  if (!faqList?.length) return '';
  const items = faqList
    .map(
      (f) =>
        `<div class="faq-item">` +
        `<div class="faq-q">${f.q}</div>` +
        `<div class="faq-a">${markdownToHtml(f.a)}</div>` +
        `</div>`
    )
    .join('\n');
  return `<h2 id="faq">자주 묻는 질문 (FAQ)</h2>\n<div class="faq-wrap">\n${items}\n</div>`;
}

/**
 * blog_draft에 광고 슬롯 + 쿠팡 제휴 링크를 삽입하고 최종 HTML을 생성한다.
 *
 * 삽입 규칙 (계획서 인용):
 *   - 애드센스: 제목 아래 / 본문 중간 / 본문 끝
 *   - 쿠팡 링크: affiliate_hooks의 position에 따라 삽입
 *   - 파트너스 고지문: 쿠팡 링크 있을 때만 푸터에 자동 삽입
 */
async function monetizeBlogDraft(content) {
  const { keyword, blog_draft, blog_assets } = content;
  if (!blog_draft?.sections?.length) {
    logger.warn(`[monetizer] No sections found, skipping: ${keyword}`);
    return content;
  }

  const seoKeywords = blog_draft.seo_keywords ?? splitKeywordPhrases(keyword);
  const catColor    = CATEGORY_COLOR[content.category] ?? '#2563eb';

  const affiliateHooks = blog_draft.affiliate_hooks ?? [];
  const affiliateMap = {};
  let hasAffiliate = false;

  // 여행 채널 전환 이후 쿠팡은 콘텐츠와 무관해짐 — 제휴는 트래블페이아웃으로 대체 예정(순위 5,
  // 아직 미구현). getManualCoupangLink는 매칭 실패 시 "전체 중 랜덤 폴백"을 하기 때문에,
  // travel 카테고리에서 호출하면 여행 글에 완전히 무관한 상품이 랜덤으로 붙는다
  // (실측: maeilg.com/236·237에 쿠팡 고지만 있고 실제로는 무관한 링크가 랜덤 삽입됨).
  // → travel 카테고리는 쿠팡 매칭 자체를 건너뛴다.
  const coupangEnabled = content.category !== 'travel';

  if (coupangEnabled) {
    for (const hook of affiliateHooks) {
      const products = await searchCoupangProducts(hook.product_category ?? keyword);
      if (products.length > 0) {
        affiliateMap[hook.position] = buildAffiliateBlock(products, hook.anchor_text);
        hasAffiliate = true;
      } else {
        // API 없을 때: 수동 딥링크 폴백 (blog_html 있으면 우선 사용)
        const manual = getManualCoupangLink(hook.product_category ?? keyword);
        if (manual) {
          affiliateMap[hook.position] = manual.blog_html
            ? manual.blog_html
            : buildAffiliateBlock(
                [{ name: `${manual.label} 관련 추천 상품 보기`, deep_link: manual.url }],
                hook.anchor_text
              );
          hasAffiliate = true;
        }
      }
    }

    // affiliate_hooks가 없어도 수동 딥링크가 있으면 conclusion_top에 자동 삽입
    if (!hasAffiliate) {
      const manual = getManualCoupangLink(keyword);
      if (manual) {
        affiliateMap['conclusion_top'] = manual.blog_html
          ? manual.blog_html
          : buildAffiliateBlock(
              [{ name: `${manual.label} 관련 추천 상품 보기`, deep_link: manual.url }],
              '관련 상품'
            );
        hasAffiliate = true;
      }
    }
  }

  const conclusionAffiliate = affiliateMap['conclusion_top'] ?? '';
  const bodyImages = blog_assets?.body_images ?? [];

  // 순위 5: 트래블페이아웃 — 해외 코스에만 eSIM 제휴 블록 (국내는 아무것도 안 붙임, §1)
  // 배치: 본문 중간(코스 나열 직후) 1회 + 푸터 1회 — 지시서 명시. 도배 방지를 위해
  // 푸터는 카드 전체가 아니라 링크 한 줄(footerHtml)만 넣는다.
  const { html: travelpayoutsHtml, footerHtml: travelpayoutsFooterHtml, disclosureHtml: travelpayoutsDisclosure } =
    buildTravelpayoutsBlock(content);

  // ① TL;DR 박스
  const tldrHtml     = blog_draft.grounded ? '' : buildTldrBox(blog_draft.sections, content.trip_data, content.fact_check); // D-166: 근거 설명 템플릿은 개요 표가 대신한다
  const distanceDisclosureHtml = buildStraightLineDisclosure(content.trip_data); // 임시 조치(2026-09-08), 1회만
  const courseMapHtml = buildCourseMapImage(content.trip_data);
  // 2026-09-29(작업지시서 "카드형 세부 7일 초안" §5): 일자 카드가 같은 표를 이미 보여주므로 위쪽
  // 전체 타임라인 표는 뺀다(요약 TL;DR과 전체 코스 지도는 유지). 일자 섹션이 없는 글만 표를 쓴다.
  const hasDayCards = (blog_draft.sections ?? []).some((sec) => /\d+\s*일차/.test(sec.heading ?? '')) && content.trip_data?.spots?.length;
  const timelineHtml = hasDayCards ? '' : buildTimelineTable(content.trip_data);

  // ① 키워드 태그 클라우드
  const tagCloudHtml = buildKeywordTags(seoKeywords);

  // ③ 인포그래픽 카드 (blog_asset_builder가 생성한 로컬 파일 → base64 인라인)
  let infoCardHtml = '';
  if (blog_assets?.info_card) {
    try {
      const { readFile } = await import('fs/promises');
      const cardBuf = await readFile(blog_assets.info_card);
      const b64 = cardBuf.toString('base64');
      infoCardHtml =
        `<div class="blog-img-wrap">\n` +
        `<img src="data:image/jpeg;base64,${b64}" alt="${keyword} 핵심 지표" loading="lazy" />\n` +
        `</div>`;
    } catch (err) {
      logger.warn(`[monetizer] Info card embed failed: ${err.message}`);
    }
  }

  // ① 섹션 HTML (키워드 하이라이트 + 섹션 헤더 + 섹션별 이미지)
  // D-137: 트레쥴 코스 페이지 CTA(200 확인된 경우만) + 장소 단위 제휴 링크(승인 브랜드 설정 시에만).
  // D-176: 트레쥴 링크는 코스 표(config/tradule_courses.json)로만 만든다 — 표에 있는 지역은 표의 일수 코스 페이지, 그 밖은 /course/all.
  // 트레쥴 페이지를 미리 열어 확인하지 않는다(표 밖 주소를 열면 트레쥴이 즉석 생성을 한다). utm_campaign 은 글 슬러그(발행 전이라 글 번호를 모름).
  const isTravelPost = content.category === 'travel' || Boolean(content.trip_data?.spots?.length) || content.tradule_link_all;
  const linkRegion = content.trip_data?.region ?? courseForKeyword(keyword)?.region ?? null;
  const tlink = isTravelPost ? traduleLink(linkRegion, blog_draft.slug || keyword) : null;
  const traduleCourseUrl = tlink?.url ?? null;
  const courseName = tlink && !tlink.isAll ? `${tlink.course.region} ${tlink.course.label}` : null;
  const btnStyle = 'display:block;margin:0 0 22px;padding:14px 16px;border-radius:12px;background:#eff6ff;border:1px solid #bfdbfe;color:#1d4ed8;font-weight:700;text-decoration:none;line-height:1.5';
  const topTraduleBtn = tlink ? `<a class="tradule-btn" href="${traduleCourseUrl}" target="_blank" rel="noopener" style="${btnStyle}">📍 ${courseName ? `이 글의 동선을 지도로 보기 → 트레쥴 ${courseName} 코스` : '여행 코스를 지도로 보기 → 트레쥴 코스 모음'}</a>` : '';
  const midTraduleLink = tlink ? `<p style="margin:0 0 18px;font-size:14px"><a href="${traduleCourseUrl}" target="_blank" rel="noopener">${courseName ? `트레쥴에서 ${courseName} 코스를 지도로 보기` : '트레쥴에서 다른 여행 코스 보기'}</a></p>` : '';
  const bottomTraduleBtn = tlink ? `<a class="tradule-btn" href="${traduleCourseUrl}" target="_blank" rel="noopener" style="${btnStyle.replace('margin:0 0 22px', 'margin:24px 0 22px')}">${courseName ? '트레쥴에서 이 코스를 내 일정으로 담아 날짜만 바꿔 쓰세요' : '트레쥴에서 코스를 골라 내 일정으로 담아 보세요'}</a>` : '';
  const traduleCtaLine = midTraduleLink;
  const placeAff = buildPlaceAffiliateLinks(content.trip_data, blog_draft.slug);
  // D-144(AU18291): 여행 글 쿠팡 — 코스 태그와 맞는 준비물만(최대 2개, 전체 제휴 5개 이내). 태그 항목이 없으면 아무것도 안 붙는다.
  const coupangPrep = { count: 0, ids: [], restHtml: '' };
  if (content.category === 'travel' && content.trip_data?.spots?.length) {
    const entries = loadTaggedCoupangEntries();
    if (entries.length) {
      const derived = deriveTravelTags(content.trip_data, isOverseasRegion(content.trip_data.region ?? ''));
      const budget = Math.min(MAX_COUPANG_PER_POST, MAX_TOTAL_AFFILIATE_PER_POST - placeAff.count - (travelpayoutsHtml ? 1 : 0));
      const picked = pickTravelCoupang(entries, derived, budget);
      const placed = placeTravelCoupang(picked, derived);
      if (blog_draft.grounded) {
        // D-172: 근거 템플릿은 준비물(쿠팡)을 "떠나기 전 체크리스트" 한 곳에 모은다 — 본문 곳곳에 흩지 않는다
        coupangPrep.checklistHtml = `<p style="margin:0 0 14px;font-size:14px">🧳 ${picked.map(coupangLineHtml).join(' · ')}</p>`; // coupangLineHtml이 이미 "준비물 —"을 붙인다
      } else for (const [day, list] of placed.byDay) {
        const html = `<p style="margin:0 0 14px;font-size:14px">🧳 ${list.map(coupangLineHtml).join(' · ')}</p>\n`;
        placeAff.byDay.set(day, (placeAff.byDay.get(day) ?? '') + html);
      }
      if (!blog_draft.grounded && placed.rest.length) coupangPrep.restHtml = `<p style="margin:0 0 14px;font-size:14px">🧳 ${placed.rest.map(coupangLineHtml).join(' · ')}</p>`;
      coupangPrep.count = picked.length;
      coupangPrep.ids = picked.map((e) => e.id);
      if (picked.length) {
        logger.info(`[monetizer] 쿠팡 여행 품목 ${picked.length}개 (태그: ${[...derived.tags].join(',')}): ${picked.map((e) => e.id).join(', ')}`);
        if (!process.env.AP_SKIP_THUMBNAIL) recordRecentCoupang(coupangPrep.ids); // 초안 전용 실행은 최근 이력에 남기지 않는다
      }
    }
  }
  const nextDayLinkHtml = ''; // D-176: days+1 코스 링크는 만들지 않는다(표 밖 일수)
  const sectionsHtml = renderSections(blog_draft.sections, affiliateMap, bodyImages, seoKeywords, catColor, content.trip_data,
    blog_draft.grounded
      ? {
        // D-172: 광고는 시간표 아래 · 일차 사이 · FAQ 앞 3곳, 제휴(준비물·숙소·eSIM)는 체크리스트 한 곳
        dayAffiliate: placeAff.byDay, ratingAttrHtml: ratingAttributionHtml(content.trip_data), nextDayLinkHtml,
        afterGlanceHtml: traduleCtaLine,
        bottomCtaHtml: bottomTraduleBtn,
        adAfterOverview: adsenseSlot('after_timetable'),
        adBetweenDays: adsenseSlot('between_days'),
        checklistHtml: `${coupangPrep.checklistHtml ?? ''}${placeAff.hotelHtml}${travelpayoutsHtml ?? ''}`,
      }
      : { dayAffiliate: placeAff.byDay, nextDayLinkHtml, afterGlanceHtml: `${traduleCtaLine}${placeAff.hotelHtml}${coupangPrep.restHtml}` });
  const faqHtml      = renderFaq(blog_draft.faq);

  // 2026-09-18: 지원금/이벤트성 키워드로 웹 검색 사실 검증(factSearch.js)을 거친 글이면
  // 출처를 밝힌다 — 지어낸 주장이 아니라 실제 검색 결과에 근거했음을 투명하게 보여준다.
  // D-122: 지원금·제도 고지는 경제 글용 — 트레쥴 코스 글에는 붙이지 않는다.
  const sourcesHtml = (content.fact_check?.sources?.length && !content.trip_data?.spots?.length)
    ? `<div class="fact-sources"><p>※ 이 글의 지원금·제도 관련 내용은 아래 출처를 참고해 작성했으며, ` +
      `정확한 조건은 공식 채널에서 다시 확인하세요.</p><ul>` +
      content.fact_check.sources.slice(0, 3).map((s) =>
        `<li><a href="${s.url}" target="_blank" rel="noopener nofollow">${s.title || s.url}</a></li>`
      ).join('') +
      `</ul></div>`
    : '';

  // JSON-LD: Article + FAQPage 스키마 합산
  const faqSchema = blog_draft.faq?.length
    ? {
        '@context': 'https://schema.org',
        '@type': 'FAQPage',
        mainEntity: blog_draft.faq.map((f) => ({
          '@type': 'Question',
          name: f.q,
          acceptedAnswer: { '@type': 'Answer', text: f.a },
        })),
      }
    : null;
  const jsonLdScript = [
    blog_draft.json_ld
      ? `<script type="application/ld+json">${JSON.stringify(blog_draft.json_ld)}</script>`
      : '',
    faqSchema
      ? `<script type="application/ld+json">${JSON.stringify(faqSchema)}</script>`
      : '',
    // Open Graph + Twitter Card 메타태그
    `<meta property="og:title" content="${(blog_draft.title ?? keyword).replace(/"/g, '&quot;')}" />`,
    `<meta property="og:description" content="${(blog_draft.meta_description ?? '').replace(/"/g, '&quot;')}" />`,
    `<meta property="og:type" content="article" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<meta name="twitter:title" content="${(blog_draft.title ?? keyword).replace(/"/g, '&quot;')}" />`,
  ].filter(Boolean).join('\n');

  // 내부 링크: 발행된 관련 포스트 조회 (최대 3개)
  const currentPostUrl = content.blog_post_url ?? null;
  let relatedPostsHtml = '';
  try {
    const related = await findRelatedPosts(keyword, currentPostUrl, undefined, content.category);
    relatedPostsHtml = buildRelatedPostsHtml(related);
    if (related.length > 0) {
      logger.info(`[monetizer] Internal links: ${related.length}개 관련 포스트 연결 (${keyword})`);
    }
  } catch (err) {
    logger.warn(`[monetizer] Internal links failed: ${err.message}`);
  }

  // YouTube 채널은 정지됨(2026-06) — 존재하지 않는 채널 홍보는 즉시 제거.
  // 트레쥴 코스 API(course-brief)의 appUrl을 대신 홍보한다 (본문 중간 1회 + 푸터 1회, C항).
  const tripAppUrl = content.trip_data?.appUrl ?? null;
  const tripRegion = content.trip_data?.region ?? keyword;

  // §5(지시서 2026-09-16): 트레쥴 쪽 "계획 덮어쓰기" 버그 재발 — CTA(course-open)를 누르면
  // 로그인 상태 독자의 기존 계획이 덮어써질 수 있음. 트레쥴이 수정 완료를 알려줄 때까지
  // appUrl 링크를 전부 끈다(본문 중간·푸터 둘 다). 비로그인 독자는 영향 없지만, 로그인
  // 독자가 실제로 계획을 잃는 사고보다 링크 하나 며칠 빠지는 쪽이 낫다는 판단.
  // 트레쥴이 수정을 알려오면 이 스위치 하나만 false로 되돌리면 된다.
  // D-137: 예전 CTA(course-open appUrl)는 로그인 독자의 계획 덮어쓰기 위험으로 중단 상태였다. 이제 공개 코스 페이지(/course/{지역}/{일수})로만 연결하며
  // 글 중간(코스 한눈에 보기 아래)과 글 끝 두 곳에 같은 한 줄 CTA를 둔다. 링크가 200이 아니면 둘 다 생략된다.
  const midBodyCta = '';
  const ctaBox = blog_draft.grounded ? '' : bottomTraduleBtn; // 근거 템플릿은 마무리 위에 이미 있음

  // hero 배너 (제목 + 메타설명)
  const heroHtml =
    `<div class="mae-hero">` +
    `<span class="hero-tag">${getCategoryIcon(content.category)} ${buildCategoryLabel(content)}</span>` +
    // Tistory 제목 입력란(#post-title-inp)이 스킨에서 페이지 실제 <h1>으로 렌더링되므로
    // 본문에 또 <h1>을 넣으면 한 페이지에 H1이 2개가 되어 SEO 감점 요인이 됨 → 비-헤딩 태그로 처리
    `<p class="hero-title">${blog_draft.title ?? keyword}</p>` +
    `<p>${blog_draft.meta_description ?? ''}</p>` +
    `</div>`;

  // D-153: 코스 글은 히어로(카테고리 태그·제목 반복·메타 반복) 대신 한 문장 요약으로 시작한다 — 티스토리 목록 미리보기가 본문 첫 텍스트를 쓰기 때문.
  const leadText = blog_draft.lead ? String(blog_draft.lead).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') : null;
  const leadHtml = content.trip_data?.spots?.length
    ? `<p class="course-lead" style="margin:0 0 24px;font-size:17px;line-height:1.8;color:#1e293b">${leadText ?? buildLeadSentence(content.trip_data, keyword)}</p>`
    : heroHtml;

  const innerHtml = [
    leadHtml,
    topTraduleBtn,                                // D-176: 첫 문단 바로 아래 트레쥴 버튼
    // 쿠팡 파트너스 대가성 문구는 반드시 콘텐츠 최상단(제목 근처)에 있어야 한다.
    // 예전엔 맨 아래(hasAffiliate ? PARTNERS_DISCLOSURE)에만 있어서 본문 73% 지점에
    // 위치하는 사례가 실측됐음 — 공정위 지침상 "고지 미흡"으로 판정될 수 있는 위치.
    // 제휴 링크가 있을 때만(hasAffiliate) 여기 노출하고, 링크 카드 옆(buildAffiliateBlock
    // 내부)에도 동일 문구를 남겨 "링크 근처 재고지" 권장사항도 함께 충족한다.
    (hasAffiliate || (blog_draft.grounded && coupangPrep.count > 0)) ? PARTNERS_DISCLOSURE : '', // D-171 ⑬: 근거 템플릿은 쿠팡 고지를 상단 1회만
    blog_draft.grounded ? '' : adsenseSlot('title_below'),
    tldrHtml,                                     // TL;DR 박스
    tldrHtml ? ratingAttributionHtml(content.trip_data) : '', // D-155: 평점이 나오는 한눈에 보기 아래 출처
    (!blog_draft.grounded && coupangPrep.count > 0) ? PARTNERS_DISCLOSURE : '', // D-144: 쿠팡 링크가 있으면 TL;DR 아래 대가성 고지
    distanceDisclosureHtml,                       // 임시 조치(2026-09-08): 직선거리 기준 고지 (거리 언급 직후 1회)
    courseMapHtml,                                // §2(2026-09-08): 코스 지도 (트레쥴 워터마크) — 본문 첫 이미지
    timelineHtml,                                 // B-3: 동선 타임라인 표
    midBodyCta,                                   // §6(2026-09-18): 코스 표 바로 아래로 위치 이동
    infoCardHtml,                                 // 핵심 수치 인포그래픽
    sectionsHtml,                                 // 섹션 본문
    blog_draft.grounded ? '' : travelpayoutsHtml, // 순위 5: 해외 코스 eSIM 제휴 (근거 템플릿은 체크리스트 안)
    travelpayoutsDisclosure,                      // 위 블록이 실제로 있을 때만 고지
    placeAff.count > 0 && !travelpayoutsDisclosure ? TRAVELPAYOUTS_DISCLOSURE : '', // D-137: 장소 제휴 링크가 있을 때 고지
    blog_draft.grounded ? '' : adsenseSlot('mid_content'),
    conclusionAffiliate,
    blog_draft.grounded ? adsenseSlot('before_faq') : '',
    faqHtml,
    sourcesHtml,                                  // 2026-09-18: 지원금/이벤트성 키워드 웹 검색 출처
    relatedPostsHtml,                             // 관련 포스트 내부 링크
    (!blog_draft.grounded && coupangPrep.count > 0) ? PARTNERS_DISCLOSURE : '', // D-144: 하단 재고지
    blog_draft.grounded ? '' : tagCloudHtml, // 키워드 태그 클라우드 (근거 템플릿은 태그 1개짜리 블록이라 생략 — 태그는 티스토리 태그 칸으로)
    ctaBox,
    blog_draft.grounded ? '' : travelpayoutsFooterHtml, // 순위 5 §1: 푸터 배치 (근거 템플릿은 체크리스트 1회만)
    blog_draft.grounded ? '' : adsenseSlot('post_end'),
  ].filter(Boolean).join('\n\n');

  const html = [
    buildBlogStyles(content.category),
    jsonLdScript,
    `<div class="mae-wrap">\n${innerHtml}\n</div>`,
  ].filter(Boolean).join('\n\n');

  logger.info(`[monetizer] Monetized: ${keyword} (images: ${bodyImages.length}, affiliate links: ${Object.keys(affiliateMap).length + placeAff.count + coupangPrep.count})`);

  return {
    ...content,
    blog_draft: {
      ...blog_draft,
      monetized_html: html,
      // D-171 ⑭: 최종 HTML에 제휴 링크(rel=sponsored)가 하나라도 있으면 true — Klook 등 장소 제휴 링크가 있는데 false이던 문제
      has_affiliate:  hasAffiliate || /rel="nofollow sponsored/.test(html),
      tradule_url:    traduleCourseUrl, // D-176: 발행 기록(logs/tradule_links.csv)용
      tradule_region: tlink?.course?.region ?? (tlink ? 'all' : null),
    },
  };
}

export async function monetizeAll(contentData) {
  const contents = contentData?.contents ?? [];

  if (contents.length === 0) {
    logger.warn('[monetizer] No contents to monetize.');
    return { ...contentData, contents: [] };
  }

  const monetized = [];
  for (const content of contents) {
    try {
      monetized.push(await monetizeBlogDraft(content));
    } catch (err) {
      logger.error(`[monetizer] Failed: ${content.keyword}`, { message: err.message });
      monetized.push(content);
    }
  }

  return { ...contentData, monetized_at: new Date().toISOString(), contents: monetized };
}

// 단독 실행
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  (async () => {
    try {
      const date = new Date().toISOString().slice(0, 10).replace(/-/g, '');
      let contentData;

      try {
        contentData = await readJSON(
          path.resolve(__dirname, `../../output/blog/draft_${date}.json`)
        );
      } catch {
        logger.warn('[monetizer] No blog draft found. Using mock.');
        contentData = {
          generated_at: new Date().toISOString(),
          contents: [{
            keyword: '경기침체 공포',
            category: 'economy',
            blog_draft: {
              title: '경기침체 공포 완벽 정리',
              meta_description: '경기침체가 내 월급에 미치는 영향을 알아봅니다.',
              sections: [
                { level: 'h2', heading: '경기침체란 무엇인가', body: '경기침체는 2분기 연속 GDP가 감소하는 상태입니다.' },
                { level: 'h2', heading: '내 직장에 미치는 영향', body: '기업 매출 감소 → 구조조정 → 고용 불안으로 이어집니다.' },
              ],
              faq: [
                { q: '경기침체 대비 방법은?', a: '비상금 6개월치를 먼저 마련하세요.' },
              ],
              affiliate_hooks: [
                { position: 'section2_end', product_category: '재테크 서적', anchor_text: '경기침체 대비 필독서' },
              ],
              json_ld: null,
            },
          }],
        };
      }

      const result = await monetizeAll(contentData);
      const outPath = path.resolve(__dirname, `../../output/blog/monetized_${date}.json`);
      await writeJSON(outPath, result);
      logger.info(`[monetizer] Saved to ${outPath}`);
      // HTML 미리보기 (첫 콘텐츠만)
      const first = result.contents[0];
      if (first?.blog_draft?.monetized_html) {
        console.log('\n── HTML 미리보기 (앞 500자) ──\n');
        console.log(first.blog_draft.monetized_html.slice(0, 500));
      }
    } catch (err) {
      logger.error('[monetizer] Fatal error', { message: err.message });
      process.exit(1);
    }
  })();
}
