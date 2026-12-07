/**
 * 블로그 파이프라인 1회 즉시 실행 스크립트
 * npm run blog:pipeline
 * npm run blog:pipeline -- --auto   (키워드 선택 프롬프트 건너뜀)
 */
import readline from 'readline';
import axios from 'axios';
import fs from 'fs';
import { mineKeywords, generateTravelSeeds } from '../src/agents/keyword_miner.js';
import { enhanceAllBlogDrafts, rewriteUnderperformers, sanitizeDaysAgainstTripData, regenerateFailedSections } from '../src/agents/blog_content_enhancer.js';
import { buildAllAssets } from '../src/agents/blog_asset_builder.js';
import { monetizeAll, reloadCoupangLinks } from '../src/agents/monetizer.js';
import { publishBlogPosts, editBlogPosts } from '../src/agents/blog_publisher.js';
import { runBlogAnalytics, identifyUnderperformers } from '../src/agents/blog_analytics.js';
import { runBlogQA } from '../src/agents/qa_editor.js';
import { runProjectManagerReview } from '../src/agents/project_manager.js';
import { groupSimilarTopics } from '../src/agents/topic_grouper.js';
import { analyzeCompetitors } from '../src/agents/competitor_analyzer.js';
import { attachTripData, looksLikeTravelKeyword, extractRegion } from '../src/agents/tradule_source.js';
import { courseForKeyword } from '../src/utils/traduleCourses.js';
import { writeJSON } from '../src/utils/fileIO.js';
import { config } from '../src/config/index.js';
import logger from '../src/utils/logger.js';
import { recordSparseRegions } from '../src/utils/sparseRegions.js';
import { preflight, filterDuplicates, selectFinalPost, recordLoginRequired, notifyLoginRequiredOnce, MAX_CANDIDATES_PER_RUN } from '../src/utils/unattendedGuard.js';
import { installApiUsageTracking } from '../src/utils/apiUsage.js';
import db from '../src/db/db.js';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.resolve(__dirname, '../output');
const date = new Date().toISOString().slice(0, 10).replace(/-/g, '');

// ── CLI 인자 파싱 ──────────────────────────────────────────────────────────
// --force-keyword "키워드"  : 특정 키워드를 무조건 최우선 처리
// --force-category "카테고리": force-keyword의 카테고리 지정 (생략 시 지역명 포함
//                              여부로 travel/economy 자동 판정, §5 아래 참고)
// --auto                    : 키워드 선택 프롬프트 건너뜀 (자동 선택)
const args = process.argv.slice(2);
// 2026-09-29(실사고: `--draft-only:` — 끝에 콜론이 붙어 플래그가 인식되지 않고 발행 단계까지 진행, 그날 이미
// 발행된 키워드라 발행기가 건너뛰어 피해는 없었음): 모르는 `--옵션`이 있으면 발행 전에 중단한다.
// (--force-keyword/--force-category의 값은 `--`로 시작하지 않으므로 여기서 걸리지 않는다.)
const KNOWN_FLAGS = new Set(['--auto', '--draft-only', '--force-category', '--force-keyword', '--single', '--no-assets']);
if (args.includes('--no-assets') && !args.includes('--draft-only')) {
  console.error('[blog:pipeline] 중단: --no-assets는 이미지 없는 테스트용이라 --draft-only와 함께만 쓸 수 있습니다(이미지 없는 글이 실발행되는 것을 막음).');
  process.exit(1);
}
const unknownFlags = args.filter((a) => a.startsWith('--') && !KNOWN_FLAGS.has(a));
if (unknownFlags.length) {
  console.error(`[blog:pipeline] 중단: 알 수 없는 옵션 ${unknownFlags.map((f) => `"${f}"`).join(', ')}\n` +
    `  사용 가능: ${[...KNOWN_FLAGS].join(' ')}\n  오타(끝의 ':' 등)를 확인하세요 — 인식 안 된 --draft-only는 실제 발행으로 이어질 수 있습니다.`);
  process.exit(1);
}
const forceKwIdx = args.indexOf('--force-keyword');
// 2026-09-22 실측: cli.js가 아니라 이 스크립트를 직접 호출할 때도 따옴표로 감싼
// 구를 그대로 붙여 넣을 수 있어("'도쿄', '테마파크 투어'") 여기서도 한 번 걷어낸다.
const forceKeyword = forceKwIdx !== -1 ? args[forceKwIdx + 1]?.replace(/['"‘’“”]/g, '').trim() || null : null;
// 2026-09-29(실사고: `--force-keyword "세부 5박7일"--draft-only` — 닫는 따옴표 뒤 공백이 없어
// Windows cmd가 두 토큰을 한 인자로 합쳤고, --draft-only가 적용되지 않아 "세부 5박7일--draft-only"
// 제목의 글이 실발행됨, maeilg.com/270). 키워드 안에 "--플래그"가 섞여 있으면 발행 전에 중단한다.
if (forceKeyword && /(^|[^\w-])--[a-z][\w-]*/i.test(forceKeyword)) {
  console.error(`[blog:pipeline] 중단: --force-keyword 값에 옵션(--...)이 섞여 있습니다: "${forceKeyword}"\n` +
    `  닫는 따옴표 뒤에 공백이 있는지 확인하세요. 예) --force-keyword "세부 5박7일" --draft-only`);
  process.exit(1);
}
const forceCatIdx = args.indexOf('--force-category');
// 2026-09-22(작업지시서 "매칭 실패는 '통과'가 아니라 '스킵'입니다" §5): --force-category를
// 명시하지 않으면 기본값 'economy'가 그대로 Pass1 프롬프트에 들어가 "경제 채널" 페르소나
// 드리프트("30대 직장인, 재테크 관심자")를 유도했다(실측: "일본 여행"이 category=economy로
// 표시된 회차에서 매번 경고 발생). 지역명이 포함된 키워드는 travel로 자동 판정한다.
const forceCategory = forceCatIdx !== -1
  ? args[forceCatIdx + 1]
  : (forceKeyword && looksLikeTravelKeyword(forceKeyword) ? 'travel' : 'economy');
// --draft-only: 티스토리 발행(Part 5)과 그 이후 발행 의존 단계(6/6.5/7)를 건너뛰고
// monetized_{date}.json까지만 만든다 — cli.js 대화형 런처의 "초안만 만들기" 기본값용
// (지시서 2026-09-16 §4: "기본값을 초안만으로 두세요 — 실수로 발행되는 것보다 낫다").
const draftOnly = args.includes('--draft-only');
// D-127: 호출별 사용량 기록 + 초안 모드에서는 쓰이지 않는 썸네일(DALL-E) 생성을 건너뛴다.
installApiUsageTracking(args.filter((a) => a.startsWith('--')).join(' ') || 'blog');
if (draftOnly) process.env.AP_SKIP_THUMBNAIL = '1';
// --no-assets: Part 3(썸네일 이미지 생성·정보카드·사진 검색)를 건너뛴다 — 본문 게이트만 반복 테스트할 때 이미지 생성 비용을 아끼려는 용도.
// 결과 HTML엔 이미지·정보카드가 없다(발행용이 아님).
const noAssets = args.includes('--no-assets');
// --single: --force-keyword와 함께 쓰면 Part 1의 자동 시드 채굴(generateTravelSeeds→
// mineKeywords, 실제 자동완성 API + DB 보충)을 완전히 건너뛰고 그 키워드 하나만 처리한다.
// 실측(cli.js 사용자 피드백, 2026-09-17): "하노이"만 지정했는데 targetCount(=postsPerDay×2)
// 를 채우려고 무관한 키워드(오사카/나고야 등)를 추가로 채굴·선택해 API를 낭비하고 있었음.
// cli.js의 "키워드 직접 지정" 경로가 이 플래그를 붙인다.
// 2026-09-22(같은 지시서 §4): --force-keyword만 주고 --single을 깜빡하면 30초짜리 채굴을
// 그대로 다 돌고, 채굴에서 나온 무관한 키워드가 선택 화면에 같이 뜬다("지정했는데 왜
// 고르라고 물어보는지 이해가 안 됨") — --force-keyword 자체가 --single을 내포하게 한다.
const singleMode = args.includes('--single') || Boolean(forceKeyword);
// --force-keyword로 이미 처리할 키워드가 정해졌으면 후보가 사실상 1개뿐이라 대화형
// 선택 화면(120초 대기)이 의미가 없다 — autoMode로 취급해 즉시 진행한다.
const autoMode = args.includes('--auto') || !process.stdin.isTTY || Boolean(forceKeyword);
// 무인 실행 안전장치(지시서 2026-11-03): --auto 로 자동 선정 + 실제 발행하는 실행에만 적용한다.
// (--force-keyword 직접 발행·--draft-only 초안은 사람이 지켜보는 실행이라 제외)
// 하루 2편 상한 · 실행당 1편 · 로그인 만료 사전 점검 · 중복 발행 금지 · 근거 경로(COURSE_GROUNDED_DESC=on)+내용 게이트 통과 글만.
const unattended = args.includes('--auto') && !forceKeyword && !draftOnly;
if (unattended) process.env.COURSE_GROUNDED_DESC = 'on';
const publishedRowsForGuard = () => db
  .prepare(`SELECT keyword, title, status, published_at FROM blog_posts WHERE status = 'published'`)
  .all();

/**
 * 각 키워드를 서로 내용이 겹치지 않는 독립적인 글 주제 2~3개로 확장한다.
 * 반환된 배열의 각 항목이 블로그 포스트 1개가 된다.
 *
 * --auto 모드나 API 키 없을 때는 원본 keywords를 그대로 반환.
 *
 * @param {object[]} keywords  점수 정렬된 키워드 배열
 * @returns {Promise<object[]>} 확장된 주제 배열 (각 항목 = 블로그 포스트 1개)
 */
async function expandKeywordsToAngles(keywords) {
  if (autoMode || !config.openai?.apiKey) return keywords;

  console.log('\n⏳ 키워드별 독립 글 주제 생성 중...');

  const results = await Promise.allSettled(
    keywords.map(async (kw) => {
      const keyword  = kw.keyword ?? kw;
      const category = kw.category ?? 'economy';

      try {
        const res = await axios.post(
          'https://api.openai.com/v1/chat/completions',
          {
            model: 'gpt-4o-mini',
            messages: [{
              role: 'user',
              content:
                `한국 블로그 키워드 "${keyword}" (${category})\n\n` +
                `이 키워드를 기반으로 각각 완전히 독립된 블로그 포스트가 될 수 있는 구체적인 주제 2~3개를 만들어줘.\n\n` +
                `조건:\n` +
                `- 주제끼리 내용이 겹치면 안 됨 (독자가 둘 다 읽을 이유가 있어야 함)\n` +
                `- 각 주제는 단독 포스트로 충분한 분량과 깊이가 가능해야 함\n` +
                `- title: 검색에 잘 걸리는 구체적인 문장형 제목 (40자 이내)\n` +
                `- desc: 이 글에서 독자가 얻는 핵심 가치 한 줄 (30자 이내)\n` +
                `- points: 글에서 다룰 핵심 소제목 2개 (각 15자 이내)\n` +
                `- products: 이 글에서 독자에게 추천할 구체적인 소비재 제품 카테고리 1~2개\n` +
                `  (예: ["선스틱","수분크림"] / 금융·부동산 정보글이면 ["재테크 서적"] / 순수 정보글이면 [])\n\n` +
                `JSON만 반환: {"angles":[{"title":"...","desc":"...","points":["...","..."],"products":["..."]}]}`
            }],
            temperature: 0.4,
            max_tokens: 400,
          },
          {
            headers: {
              Authorization: `Bearer ${config.openai.apiKey}`,
              'Content-Type': 'application/json',
            },
            timeout: 15000,
          }
        );
        const parsed = JSON.parse(res.data.choices[0].message.content);
        return {
          parentKeyword: keyword,
          category,
          score: kw.score ?? 0,
          forced: kw.forced ?? false,
          angles: Array.isArray(parsed.angles) ? parsed.angles : [],
        };
      } catch {
        // API 실패 시 원본 키워드를 단일 항목으로 폴백
        return {
          parentKeyword: keyword,
          category,
          score: kw.score ?? 0,
          forced: kw.forced ?? false,
          angles: [{ title: keyword, desc: '', points: [] }],
        };
      }
    })
  );

  const expanded = [];
  results.forEach((r, i) => {
    if (r.status !== 'fulfilled') {
      // Promise 자체 실패 시 원본 유지
      expanded.push({ ...keywords[i], parentKeyword: keywords[i].keyword ?? keywords[i] });
      return;
    }
    const { parentKeyword, category, score, forced, angles } = r.value;
    for (const a of angles) {
      expanded.push({
        keyword:       a.title ?? parentKeyword,
        parentKeyword,
        category,
        score,
        forced,
        blog_draft:    null,
        angleDesc:     a.desc ?? '',
        anglePoints:   Array.isArray(a.points) ? a.points : [],
        angleProducts: Array.isArray(a.products) ? a.products : [],
      });
    }
  });

  return expanded;
}

/**
 * 확장된 주제 목록을 부모 키워드 기준으로 그룹핑해 출력하고,
 * 사용자가 번호로 원하는 항목을 선택하게 한다.
 *
 * TIMEOUT_SEC 초 안에 입력 없거나 Enter만 치면 전체 자동 선택.
 * --auto 또는 비-TTY 환경에서는 즉시 자동 선택.
 *
 * @param {object[]} items     expandKeywordsToAngles() 반환값
 * @param {number}   timeoutSec 입력 대기 시간(초), 기본 120
 * @returns {Promise<object[]>} 선택된 항목 배열
 */
async function askUserKeywordSelection(items, timeoutSec = 120) {
  if (autoMode) return items;

  const catEmoji = { finance: '📈', economy: '💹', realestate: '🏠', health: '💊', beauty: '✨', social: '📰', entertainment: '🎬' };
  const SEP = '─'.repeat(66);

  // 현재 links.json 상태 로드 (선택 화면에서 ✅/❌ 표시용)
  const currentLinks = loadLinksJson().entries ?? [];

  // 부모 키워드 기준 그룹핑 (순서 유지)
  const groups = [];
  const groupMap = new Map();
  for (const item of items) {
    const pk = item.parentKeyword ?? item.keyword;
    if (!groupMap.has(pk)) {
      const g = { parentKeyword: pk, category: item.category, items: [] };
      groups.push(g);
      groupMap.set(pk, g);
    }
    groupMap.get(pk).items.push(item);
  }

  // 번호를 flat하게 부여 (1, 2, 3, ...)
  let num = 0;
  const flatList = []; // 인덱스 → item 매핑용

  console.log('\n' + SEP);
  console.log('📋 오늘 작성할 블로그 주제 후보');
  console.log(SEP);

  for (const group of groups) {
    const emoji = catEmoji[group.category] ?? '📌';
    console.log(`\n  [${emoji} ${group.parentKeyword}]`);

    for (const item of group.items) {
      num++;
      flatList.push(item);
      const numStr = String(num).padStart(3);
      console.log(`  ${numStr}. ${item.keyword}`);
      if (item.angleDesc) {
        console.log(`        → ${item.angleDesc}`);
      }
      if (item.anglePoints?.length) {
        console.log(`           • ${item.anglePoints.join('  •  ')}`);
      }
      if (item.angleProducts?.length) {
        const productStatus = item.angleProducts.map((p) =>
          hasLinkForProduct(p, currentLinks) ? `${p} ✅` : `${p} ❌`
        ).join('  ');
        console.log(`        🛒 추천 제품: ${productStatus}`);
      }
    }
  }

  console.log('\n' + SEP);
  console.log('번호를 입력하세요 (예: 1,3,5  /  1-3 범위  /  !4 = 4번만 제외하고 전체  /  Enter = 전체 자동 선택)');
  console.log(`⏱  ${timeoutSec}초 내 입력 없으면 자동 선택됩니다.\n`);

  // "1-3" 같은 범위 표기를 개별 번호로 펼친다 (제외 토큰 "!4"는 그대로 둠)
  const expandRanges = (str) => str.replace(/(\d+)\s*-\s*(\d+)/g, (_, a, b) => {
    const from = parseInt(a, 10), to = parseInt(b, 10);
    return Array.from({ length: Math.abs(to - from) + 1 }, (__, k) => Math.min(from, to) + k).join(',');
  });

  const toIndices = (str) => new Set(
    expandRanges(str)
      .split(',')
      .map((s) => parseInt(s.trim(), 10) - 1)
      .filter((n) => Number.isFinite(n) && n >= 0 && n < flatList.length)
  );

  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: false });
    let answered = false;

    const done = (selected, reason) => {
      if (answered) return;
      answered = true;
      clearTimeout(timer);
      rl.close();
      console.log(`\n✅ ${reason} (${selected.length}개):`);
      selected.forEach((k) => console.log(`   - ${k.keyword}`));
      console.log();
      resolve(selected);
    };

    const timer = setTimeout(() => {
      done(items, `⏱ ${timeoutSec}초 초과 — 자동 선택`);
    }, timeoutSec * 1000);

    rl.once('line', (line) => {
      const input = line.trim();
      if (!input) return done(items, '→ 전체 자동 선택');

      // "!4" 또는 "!4,!7" — 해당 번호만 제외하고 나머지 전체 선택
      const tokens = input.split(',').map((s) => s.trim());
      const excludeTokens = tokens.filter((t) => t.startsWith('!'));
      const includeTokens = tokens.filter((t) => !t.startsWith('!') && t !== '');

      if (excludeTokens.length > 0 && includeTokens.length === 0) {
        const excludeIdx = toIndices(excludeTokens.map((t) => t.slice(1)).join(','));
        const remaining = flatList.filter((_, i) => !excludeIdx.has(i));
        if (remaining.length === 0) return done(items, '→ 제외 결과 0개 — 전체 자동 선택');
        return done(remaining, `→ ${excludeIdx.size}개 제외, 나머지 선택`);
      }

      const indices = toIndices(includeTokens.join(','));
      if (indices.size === 0) return done(items, '→ 유효한 번호 없음 — 전체 자동 선택');

      const unique = [...indices];
      done(unique.map((i) => flatList[i]), '→ 선택 완료');
    });
  });
}

// ── Part 1.7.5: 발행 전 스팟 검수 (신규) ────────────────────────────────
// 트레쥴이 매번 새로 뽑는 코스에는 사람이 5초면 알아채는 문제가 섞여 나온다
// (황남시장 ★2.5/리뷰2, "경주 용황 광 옛날통닭 치킨 맥주 호프 저녁 야식" 같은
// 상호명 등). 계획을 새로 짜는 대신, 자동 생성된 스팟 목록을 발행 전에 한 번
// 사람이 훑어보고 이상한 것만 제외하는 저비용 검수 단계.
const MIN_REVIEW_COUNT_WARN = 30;   // 이 미만이면 "리뷰 적음" 경고 (sanitizeSpots의 30과 동일 기준)
const MAX_SPOT_NAME_LEN = 25;       // 이 초과면 "이름 김" 경고

function formatSpotForReview(spot, idx) {
  const ratingText = typeof spot.rating === 'number' ? `★ ${spot.rating}` : '★ -';
  const reviewText = typeof spot.reviewCount === 'number' ? `(리뷰 ${spot.reviewCount.toLocaleString()})` : '(리뷰 -)';
  const warnings = [];
  // 평점·리뷰 경고는 상호 배타적으로 표시한다 (작업지시서 §4 — "경고 피로" 방지).
  // 관광지·거리 이름은 평점 자체가 없는 게 정상이라 "평점 없음"만 표시하고,
  // 평점은 있는데 표본이 적은(황남시장 ★2.5/리뷰2 같은) 진짜 위험 신호만 "리뷰 적음"으로 구분한다.
  if (spot.rating == null) {
    warnings.push('⚠ 평점 없음');
  } else if (spot.reviewCount == null || spot.reviewCount < MIN_REVIEW_COUNT_WARN) {
    warnings.push('⚠ 리뷰 적음');
  }
  if ((spot.name ?? '').length > MAX_SPOT_NAME_LEN) warnings.push('⚠ 이름 김');
  const num = `${idx + 1}.`.padEnd(4);
  const name = (spot.name ?? '').padEnd(MAX_SPOT_NAME_LEN + 20);
  return `${num}${name}${ratingText.padEnd(9)}${reviewText.padEnd(16)}${warnings.length ? '  ' + [...new Set(warnings)].join(' ') : ''}`;
}

const SPOT_REVIEW_TIMEOUT_SEC = 120;

/**
 * readline 한 줄 입력을 Promise로 받는다. 120초 타임아웃 포함 — 초과 시 빈 문자열(전체 사용)로
 * 진행한다. rl.question()은 자체 타임아웃이 없어 무한 대기 위험이 있었음(작업지시서 §3) —
 * askUserKeywordSelection과 동일하게 rl.once('line', ...) 패턴으로 직접 구현.
 */
function askLine(rl, question, timeoutSec = SPOT_REVIEW_TIMEOUT_SEC) {
  return new Promise((resolve) => {
    let answered = false;
    process.stdout.write(question);

    const onLine = (line) => {
      if (answered) return;
      answered = true;
      clearTimeout(timer);
      resolve(line.trim());
    };

    const timer = setTimeout(() => {
      if (answered) return;
      answered = true;
      rl.removeListener('line', onLine);
      console.log(`\n⏱ ${timeoutSec}초 초과 — 전체 사용으로 진행합니다`);
      resolve('');
    }, timeoutSec * 1000);

    rl.once('line', onLine);
  });
}

/**
 * --auto 모드에서는 완전히 건너뛰고 전체 사용 (무인 실행이 입력을 기다리며 멈추면 안 됨).
 * 각 키워드별로 스팟 목록을 보여주고, 공백 구분 번호로 제외하거나 's'로 키워드 자체를 스킵한다.
 * 제외 후 3곳 미만이면 C-2 계약대로 그 키워드를 스킵한다. 제외 내역은 로그에 남긴다(패턴 파악용).
 */
async function reviewSpotsInteractive(contentData) {
  if (autoMode) return contentData;

  const targets = contentData.contents.filter((c) => c.trip_data?.spots?.length);
  if (targets.length === 0) return contentData;

  console.log('\n' + '─'.repeat(66));
  console.log('📋 발행 전 스팟 검수 — 이상한 스팟만 번호로 제외하세요');
  console.log('─'.repeat(66));

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: false });
  // readPastedInput()의 pause()가 stdin의 readableFlowing을 false로 만들어두면, 뒤이어
  // 붙는 새 readline이 'line' 리스너를 달아도 자동으로 다시 흐르지 않는다 (작업지시서 §3) —
  // 명시적으로 resume해서 이 단계가 조용히 멈추는 걸 막는다.
  process.stdin.resume();
  const skippedKeywords = [];

  for (const content of targets) {
    const spots = content.trip_data.spots;
    console.log(`\n[${content.keyword}] 스팟 ${spots.length}곳 · 총 ${content.trip_data.totalDistanceKm ?? '?'}km\n`);
    spots.forEach((s, i) => console.log('  ' + formatSpotForReview(s, i)));

    const answer = (await askLine(
      rl,
      '\n제외할 번호 (공백 구분, 엔터 = 전체 사용, s = 이 키워드 스킵): '
    )).trim();

    if (answer.toLowerCase() === 's') {
      content.skip_reason = '발행 전 검수에서 사용자가 스킵';
      skippedKeywords.push(content.keyword);
      logger.info(`[blog:pipeline] Part 1.7.5: "${content.keyword}" 사용자 스킵`);
      continue;
    }

    if (!answer) {
      console.log(`→ ${spots.length}곳 전체로 진행합니다`);
      continue;
    }

    const excludeIdx = new Set(
      answer.split(/\s+/).map((s) => parseInt(s, 10) - 1).filter((n) => Number.isFinite(n) && n >= 0 && n < spots.length)
    );
    if (excludeIdx.size === 0) {
      console.log(`→ 유효한 번호 없음 — ${spots.length}곳 전체로 진행합니다`);
      continue;
    }

    const excluded = spots.filter((_, i) => excludeIdx.has(i));
    const remaining = spots.filter((_, i) => !excludeIdx.has(i));
    logger.info(`[blog:pipeline] Part 1.7.5: "${content.keyword}" 스팟 ${excluded.length}개 제외: ${excluded.map((s) => s.name).join(', ')}`);

    if (remaining.length < 3) {
      // C-2 계약: 스팟 3개 미만이면 억지로 쓰지 않고 스킵
      content.skip_reason = `검수 후 스팟 ${remaining.length}개 (최소 3개 미만)`;
      skippedKeywords.push(content.keyword);
      console.log(`→ 제외 후 ${remaining.length}곳뿐이라 이 키워드는 스킵합니다`);
      continue;
    }

    // 스팟을 빼면 order·toNextMinutes/Mode·totalDistanceKm이 전부 6곳 기준 파생값으로
    // 남아 사실과 다른 수치가 된다 (예: 5곳인데 6곳 기준 거리가 TL;DR에 그대로 인용됨).
    // 인접 관계가 바뀌므로 이동시간·이동수단은 폐기하고, order는 다시 매긴다.
    // totalDistanceKm은 좌표 직선거리로도 추정하지 않는다 — 원본은 도보/차량 경로 거리라
    // 값이 달라지므로, 틀린 숫자보다 없는 숫자가 낫다.
    content.trip_data = {
      ...content.trip_data,
      spots: remaining.map((s, i) => ({
        ...s,
        order: i + 1,
        toNextMinutes: null,
        toNextMode: null,
      })),
      totalDistanceKm: null,
    };
    console.log(`→ ${remaining.length}곳으로 진행합니다 (거리·이동시간은 재계산 불가로 생략)`);
  }

  rl.close();

  if (skippedKeywords.length > 0) {
    console.log(`\n검수 결과 ${skippedKeywords.length}개 키워드 스킵: ${skippedKeywords.join(', ')}`);
  }

  contentData.contents = contentData.contents.filter((c) => !c.skip_reason);
  return contentData;
}

// ── 쿠팡 링크 관리 헬퍼 ──────────────────────────────────────────────────

const COUPANG_LINKS_PATH = path.resolve(__dirname, '../data/coupang/links.json');

function loadLinksJson() {
  try { return JSON.parse(fs.readFileSync(COUPANG_LINKS_PATH, 'utf8')); }
  catch { return { entries: [] }; }
}

function hasLinkForProduct(product, entries) {
  const p = product.replace(/\s/g, '').toLowerCase();
  return entries.some((e) =>
    (e.keywords ?? []).some((kw) => {
      const k = kw.replace(/\s/g, '').toLowerCase();
      return k.includes(p) || p.includes(k);
    })
  );
}

function parseCoupangHtml(html) {
  const urlMatch = html.match(/href=["']([^"']*(?:coupang|link\.coupang)[^"']+)["']/i);
  const imgMatch = html.match(/<img[^>]+src=["']([^"']+)["']/i);
  return { url: urlMatch?.[1] ?? null, imageUrl: imgMatch?.[1] ?? null };
}

function buildCoupangCard(url, imageUrl, name, category) {
  const THEME = {
    beauty:     { border: '#fde68a', bg: '#fffbeb', text: '#78350f', tag: '✨ 뷰티 제품 추천' },
    health:     { border: '#bbf7d0', bg: '#f0fdf4', text: '#14532d', tag: '💊 건강 제품 추천' },
    finance:    { border: '#bfdbfe', bg: '#eff6ff', text: '#1e3a8a', tag: '📈 재테크 추천' },
    economy:    { border: '#bfdbfe', bg: '#eff6ff', text: '#1e3a8a', tag: '💹 추천 도서' },
    realestate: { border: '#bbf7d0', bg: '#f0fdf4', text: '#14532d', tag: '🏠 부동산 추천' },
  };
  const c = THEME[category] ?? THEME.economy;
  return (
    `<div style="border:1px solid ${c.border};border-radius:12px;padding:14px 16px;margin:20px 0;background:${c.bg};">\n` +
    `<p style="font-size:12px;font-weight:700;color:${c.text};margin:0 0 10px;">${c.tag}</p>\n` +
    `<a href="${url}" target="_blank" rel="nofollow sponsored" referrerpolicy="unsafe-url"\n` +
    `   style="display:flex;align-items:center;gap:14px;text-decoration:none;color:#1e293b;">\n` +
    (imageUrl ? `<img src="${imageUrl}" alt="${name}" style="width:64px;height:auto;border-radius:8px;flex-shrink:0;object-fit:cover;" referrerpolicy="unsafe-url">\n` : '') +
    `<div><strong style="font-size:14px;line-height:1.5;display:block;">${name}</strong>\n` +
    `<span style="font-size:12px;color:#64748b;">쿠팡에서 최저가 확인 →</span></div>\n` +
    `</a>\n` +
    `<p style="font-size:10px;color:#94a3b8;margin:8px 0 0;">이 포스팅은 쿠팡 파트너스 활동의 일환으로, 이에 따른 일정액의 수수료를 제공받습니다.</p>\n` +
    `</div>`
  );
}

/**
 * 여러 줄로 붙여넣을 수 있는 입력을 읽는다.
 * 빈 줄(Enter)이 오거나 timeoutSec 초 경과 시 종료.
 */
async function readPastedInput(timeoutSec = 90) {
  return new Promise((resolve) => {
    const lines = [];
    let answered = false;

    const finish = (result) => {
      if (answered) return;
      answered = true;
      clearTimeout(timer);
      process.stdin.removeListener('data', onData);
      process.stdin.pause();
      resolve(result.trim());
    };

    const timer = setTimeout(() => finish(''), timeoutSec * 1000);

    const onData = (chunk) => {
      const text = chunk.toString();
      for (const line of text.split('\n')) {
        if (line.trim() === '' && lines.length > 0) { finish(lines.join('\n')); return; }
        if (line.trim() === '' && lines.length === 0) { finish(''); return; }
        lines.push(line.trimEnd());
      }
    };

    process.stdin.setEncoding('utf8');
    process.stdin.on('data', onData);
    process.stdin.resume();
  });
}

/**
 * 선택된 글 중 쿠팡 링크가 없는 제품을 목록으로 보여주고,
 * 사용자가 쿠팡 파트너스 블로그 태그를 붙여넣으면 links.json에 저장한다.
 * --auto 모드에서는 건너뜀.
 */
async function checkAndPromptMissingLinks(selectedItems) {
  if (autoMode) return;

  const linksData = loadLinksJson();
  const entries   = linksData.entries ?? [];

  // 선택된 글들의 추천 제품 중 링크 없는 것 수집 (중복 제거)
  const missing = [];
  const seen    = new Set();
  for (const item of selectedItems) {
    for (const product of item.angleProducts ?? []) {
      const key = product.replace(/\s/g, '').toLowerCase();
      if (!seen.has(key) && !hasLinkForProduct(product, entries)) {
        seen.add(key);
        missing.push({ product, item });
      }
    }
  }

  if (missing.length === 0) return;

  const SEP = '─'.repeat(66);
  console.log('\n' + SEP);
  console.log('🛒 선택한 글에 쿠팡 링크가 없는 추천 제품이 있습니다');
  console.log(SEP);
  for (const { product, item } of missing) {
    console.log(`  ❌ ${product}  ← "${item.keyword}"`);
  }
  console.log('\n쿠팡 파트너스 블로그 태그를 붙여넣으면 자동으로 저장됩니다.');
  console.log('(건너뛰려면 바로 Enter / 태그 붙여넣기 후 빈 줄 입력으로 완료)\n');

  let anyAdded = false;

  for (const { product, item } of missing) {
    process.stdout.write(`▶ [${product}] 태그 붙여넣기 (Enter = 건너뜀):\n`);
    const html = await readPastedInput(90);

    if (!html) { console.log('  → 건너뜀\n'); continue; }

    // URL만 붙여넣은 경우도 처리
    const isUrl = /^https?:\/\//.test(html) && !html.includes('<');
    const url      = isUrl ? html : parseCoupangHtml(html).url;
    const imageUrl = isUrl ? null  : parseCoupangHtml(html).imageUrl;

    if (!url) { console.log('  ⚠️  URL을 찾지 못했습니다. 건너뜁니다.\n'); continue; }

    const id      = `${product}_${Date.now()}`.replace(/[\s/\\]/g, '_');
    const blogHtml = buildCoupangCard(url, imageUrl, product, item.category);

    entries.push({
      id,
      name:      product,
      url,
      image:     imageUrl ?? '',
      keywords:  [product, ...(item.anglePoints ?? []).slice(0, 2)],
      blog_html: blogHtml,
    });

    console.log(`  ✅ 저장됨: ${product} → ${url.slice(0, 60)}...\n`);
    anyAdded = true;
  }

  if (anyAdded) {
    linksData.entries = entries;
    await fs.promises.writeFile(COUPANG_LINKS_PATH, JSON.stringify(linksData, null, 2));
    console.log('💾 links.json 업데이트 완료 — 이번 발행에 바로 적용됩니다.\n');
  }
}

async function main() {
  const start = Date.now();
  logger.info('[blog:pipeline] ===== 블로그 파이프라인 시작 =====');
  // D-113: .env가 안 읽히면(다른 폴더에서 실행·파일 없음) 키 없이 빈 초안 → QA 반려 → 재작성이 돌며 원인이 가려진다. 즉시 중단.
  if (!config.openai?.apiKey) {
    console.error('[blog:pipeline] 중단: OPENAI_API_KEY가 없습니다. 프로젝트 폴더(AutoPipeline)의 .env 파일과 현재 위치를 확인하세요. (메뉴 8번 = 환경변수 확인)');
    process.exit(1);
  }
  // 무인 실행 사전 점검: 하루 상한(KST) → 티스토리 로그인. 실패하면 LLM 비용을 쓰기 전에 즉시 종료.
  if (unattended) {
    const pf = await preflight({ rows: publishedRowsForGuard() });
    if (!pf.ok) {
      logger.warn(`[blog:pipeline] 무인 사전 점검 중단 (${pf.code}): ${pf.message}`);
      console.log(`[blog:pipeline] ${pf.message}`);
      process.exit(pf.code === 'login_required' ? 2 : 0);
    }
    logger.info(`[blog:pipeline] 무인 사전 점검 통과 — 오늘 발행 ${pf.count}편, 이번 실행 최대 1편`);
  }
  if (forceKeyword) logger.info(`[blog:pipeline] --force-keyword: "${forceKeyword}" (카테고리: ${forceCategory})`);

  // Part 1: Keyword Miner
  // --single(§ 위 주석 참고): --force-keyword 하나만 처리 — 자동 시드 채굴/DB 보충/예고
  // 키워드 배치를 전부 건너뛴다. 그 외에는 기존 그대로(여행 지역×코스 패턴 시드 채굴 후
  // targetCount만큼 채움).
  const postsPerDay = config.runtime.blogPostsPerDay ?? 5;
  const fetchMultiplier = 2;
  const targetCount = singleMode ? 1 : postsPerDay * fetchMultiplier;

  let keywordData = { contents: [] };
  let rawKeywords = [];

  if (singleMode) {
    logger.info('[blog:pipeline] --single: 자동 시드 채굴 건너뜀 (--force-keyword만 처리)');
    // 2026-09-23 실측: --single이 채굴을 건너뛰니 output/keywords/keywords_{date}.json이
    // 아예 안 생겨서, project_manager.js의 파이프라인 단계 검수가 "단계 출력 파일 없음:
    // 키워드"를 ERROR로 띄웠다(--force-keyword는 cli.js를 거치면 항상 --single을 내포하므로
    // 이제 거의 모든 실행에서 뜨는 상시 오탐이 됨). --single로 처리한 키워드를 그대로
    // 최소 기록해 검수 파일이 실제 상황을 반영하게 한다.
    await writeJSON(`${outDir}/keywords/keywords_${date}.json`, {
      contents: forceKeyword ? [{ keyword: forceKeyword, category: forceCategory, score: 100, forced: true }] : [],
      mode: 'single',
    });
  } else {
    // KEYWORD_SEEDS 오버라이드가 없으면 여행 지역×코스 패턴 시드를 생성한다 (여행 채널 전환).
    const seeds = process.env.KEYWORD_SEEDS
      ? process.env.KEYWORD_SEEDS.split(',').map((s) => s.trim()).filter(Boolean)
      : generateTravelSeeds(30);
    keywordData = await mineKeywords(seeds, config.keywordMiner.topN);
    await writeJSON(`${outDir}/keywords/keywords_${date}.json`, keywordData);

    // keyword_miner는 { keywords: [...] } 반환 → contents 포맷으로 변환
    rawKeywords = keywordData.keywords ?? keywordData.contents ?? [];

    // D-161(AU17C31 ③): 자동 모드 후보는 코스형만 — "{지역} + (N박M일|당일치기|코스|일정|동선)". "발리 여행지 추천"·"신혼 여행지 추천"·"동해 드라이브 코스"는 제외.
    const isCourseKeyword = (kw) => !!extractRegion(kw ?? '')
      && /\d+\s*박\s*\d+\s*일|당일치기|코스|일정|동선|\d+\s*월\s*여행|겨울\s*여행|연말\s*여행/.test(kw)
      && !/드라이브|여행지|추천|맛집|카페/.test(kw);
    if (!forceKeyword && !singleMode) {
      const nonCourse = rawKeywords.filter((k) => !isCourseKeyword(k.keyword ?? k));
      if (nonCourse.length) {
        logger.info(`[blog:pipeline] 코스형이 아닌 후보 ${nonCourse.length}개 제외: ${nonCourse.map((k) => k.keyword ?? k).join(', ')}`);
        rawKeywords = rawKeywords.filter((k) => isCourseKeyword(k.keyword ?? k));
      }
    }

    // 신규 키워드가 목표치에 못 미치면 DB pending으로 채움
    // D-121: 스킵 대비 여분 후보(candidateExtra)까지 DB pending으로 채운다.
    const fillTarget = targetCount + ((singleMode || forceKeyword) ? 0 : 4);
    if (rawKeywords.length < fillTarget) {
      const need = fillTarget - rawKeywords.length;
      const existingKws = new Set(rawKeywords.map((k) => (k.keyword ?? k).toLowerCase()));
      // 여행 채널 전환 이전(경제·부동산·뷰티 등)에 쌓인 DB pending 잔여물이 계속 섞여 나오는
      // 문제 방지 — category = 'travel'인 것만 보충 대상으로 삼는다.
      const dbKeywords = db
        .prepare(`SELECT keyword, category, score FROM keywords WHERE status = 'pending' AND category = 'travel' AND keyword NOT LIKE '%<%' AND keyword NOT LIKE '%N박M일%' ORDER BY score DESC LIMIT ?`)
        .all(need * 6);  // 중복 제거·코스형 필터 여분 확보
      // D-161: 코스형이 아닌 pending은 status='skipped_non_course'로 정리(삭제 아님). --force-keyword/단일 모드는 건드리지 않는다.
      if (!forceKeyword && !singleMode) {
        const bad = dbKeywords.filter((k) => !isCourseKeyword(k.keyword));
        for (const k of bad) db.prepare(`UPDATE keywords SET status = 'skipped_non_course' WHERE keyword = ? AND status = 'pending'`).run(k.keyword);
        if (bad.length) logger.info(`[blog:pipeline] DB pending ${bad.length}개 코스형 아님 → skipped_non_course: ${bad.map((k) => k.keyword).join(', ')}`);
      }
      const fillKws = dbKeywords.filter((k) => !existingKws.has(k.keyword.toLowerCase()) && (forceKeyword || singleMode || isCourseKeyword(k.keyword))).slice(0, need);
      if (fillKws.length > 0) {
        logger.info(`[blog:pipeline] 신규 ${rawKeywords.length}개 부족 → DB pending(travel) ${fillKws.length}개 보충`);
        rawKeywords = [...rawKeywords, ...fillKws];
      } else {
        logger.info(`[blog:pipeline] 신규 ${rawKeywords.length}개 부족하지만 DB pending에 travel 카테고리 후보가 없음 (${rawKeywords.length}개로 진행)`);
      }
    }

    // ── 예고(promised) 키워드 최우선 배치 ──────────────────────────────────
    // 이전 영상 대본에서 "다음 영상 예고"로 추출된 키워드를 가장 앞에 배치한다.
    // VIDEO_PIPELINE_ENABLED=false(영상 중단) 이후로는 새로 생성될 일이 없고,
    // 여행 채널 전환 이전 경제 채널 시절 잔여물만 남아있을 수 있으므로 travel만 채택한다.
    try {
      const promisedRows = db
        .prepare(`SELECT keyword, category, score FROM keywords WHERE status = 'promised' AND category = 'travel' ORDER BY score DESC`)
        .all();
      if (promisedRows.length > 0) {
        const promisedSet = new Set(promisedRows.map((r) => r.keyword.toLowerCase()));
        // 기존 목록에서 promised와 중복되는 항목 제거 후 promised를 앞에 삽입
        rawKeywords = [
          ...promisedRows,
          ...rawKeywords.filter((k) => !promisedSet.has((k.keyword ?? k).toLowerCase())),
        ];
        logger.info(`[blog:pipeline] 예고 키워드 ${promisedRows.length}개 최우선 배치: ${promisedRows.map((r) => `"${r.keyword}"`).join(', ')}`);
        // promised → pending 상태로 복원 (발행 후 used로 전환됨)
        db.prepare(`UPDATE keywords SET status = 'pending' WHERE status = 'promised'`).run();
      }
    } catch (err) {
      logger.warn(`[blog:pipeline] 예고 키워드 로드 실패 (계속 진행): ${err.message}`);
    }
  }

  // ── --force-keyword 처리: 지정된 키워드를 맨 앞에 삽입 ─────────────────
  if (forceKeyword) {
    const forcedKw = { keyword: forceKeyword, category: forceCategory, score: 100, forced: true };
    rawKeywords = [
      forcedKw,
      ...rawKeywords.filter((k) => (k.keyword ?? k).toLowerCase() !== forceKeyword.toLowerCase()),
    ];
    // DB에도 등록해서 중복 체크 등이 정상 작동하도록 보장
    try {
      db.prepare(
        `INSERT INTO keywords (keyword, category, score, status, sources)
         VALUES (?, ?, 100, 'pending', 'force_keyword')
         ON CONFLICT(keyword) DO UPDATE SET status = 'pending', score = MAX(score, 100)`
      ).run(forceKeyword, forceCategory);
    } catch { /* 무시 */ }
  }

  // 점수 내림차순 정렬 (promised/forced는 이미 앞에 있으므로 그것들 제외하고 나머지만 정렬)
  const pinnedCount = (forceKeyword ? 1 : 0) +
    rawKeywords.filter((k) => k.forced).length;
  const pinned = rawKeywords.slice(0, pinnedCount);
  const rest   = rawKeywords.slice(pinnedCount);
  rest.sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
  // D-176(요청서 1-5): 자동 모드에서는 트레쥴 코스 표 12개 지역 키워드를 앞에 둔다(같은 그룹 안에서는 점수 순 유지) — 발행 글 절반 이상이 표 지역이 되도록
  if (!forceKeyword) {
    const inTable = (k) => Boolean(courseForKeyword(k.keyword ?? k));
    rest.splice(0, rest.length, ...rest.filter(inTable), ...rest.filter((k) => !inTable(k)));
  }
  rawKeywords = [...pinned, ...rest];

  const hotCount = rawKeywords.filter((k) => (k.score ?? 0) >= 70).length;
  // D-120: 자동 모드는 후보를 넉넉히 뽑아 두고, 트레쥴 데이터 부족으로 스킵되면 다음 후보로 넘어간다(Part 1.7 이후 targetCount로 자름).
  const candidateExtra = (singleMode || forceKeyword) ? 0 : 8; // D-158: 4→8 (10/16 실측: 후보 6개가 전부 트레쥴 데이터 부족으로 스킵돼 글 0편)
  const postLimit = Math.min(targetCount + candidateExtra, rawKeywords.length);
  rawKeywords = rawKeywords.slice(0, postLimit);
  logger.info(`[blog:pipeline] 키워드 ${rawKeywords.length}개 선택 (HOT:${hotCount}개, 목표:${postsPerDay}개×${fetchMultiplier})`);

  const contentData = {
    ...keywordData,
    contents: rawKeywords.map((k) => ({
      keyword:    k.keyword ?? k,
      category:   k.category ?? 'economy',
      score:      k.score ?? 0,
      forced:     k.forced ?? false,
      blog_draft: null,
    })),
  };
  logger.info(`[blog:pipeline] Part 1 완료. 키워드: ${contentData.contents.length}개`);

  if (!contentData.contents.length) {
    logger.warn('[blog:pipeline] 처리할 키워드 없음 (신규 + DB pending 모두 0). 종료.');
    process.exit(0);
  }

  // Part 1.5: Topic Grouper — 유사 주제 키워드 묶기 (D-127: 키워드 1개면 묶을 대상이 없어 LLM 호출 2회를 생략)
  try {
    // D-132: 여행 키워드만이면 묶기를 생략한다 — 같은 지역 키워드는 Part 1.56(하루 1개)이 정리하고, 묶으면 "오키나와 4박5일 일정 & 오키나와 3박4일 & …"처럼 일수가 다른 키워드가 한 제목으로 합쳐져 SEO 키워드·일수 판정이 깨진다.
    const allTravel = contentData.contents.length > 0 && contentData.contents.every((c) => c.category === 'travel');
    const grouped = (contentData.contents.length <= 1 || allTravel)
      ? (logger.info(`[blog:pipeline] Part 1.5: ${allTravel ? '여행 키워드만 — ' : '키워드 1개 — '}주제 묶기 생략(LLM 호출 없음)`), contentData)
      : await groupSimilarTopics(contentData);
    Object.assign(contentData, grouped);
    logger.info(`[blog:pipeline] Part 1.5 완료. ${grouped.original_count ?? '?'}개 → ${grouped.grouped_count ?? contentData.contents.length}개 포스트`);
  } catch (err) {
    logger.warn(`[blog:pipeline] Part 1.5 Topic Grouper 실패 (계속 진행): ${err.message}`);
  }

  // Topic Grouper 후 forced 플래그 전파 — 그룹 키워드에 forceKeyword가 포함되면 강제 표시
  if (forceKeyword) {
    const forceNorm = forceKeyword.toLowerCase().replace(/\s/g, '');
    for (const c of contentData.contents) {
      if (!c.forced && c.keyword.toLowerCase().replace(/[\s&]/g, '').includes(forceNorm)) {
        c.forced = true;
        logger.info(`[blog:pipeline] 강제 키워드 포함 그룹 보호: "${c.keyword}"`);
      }
    }
  }

  // Part 1.54: 시즌 미스매치 키워드 제거
  // 한국 기준: 3~5월=봄, 6~8월=여름, 9~11월=가을, 12~2월=겨울
  try {
    const curMonth = new Date().getMonth() + 1; // 1-12
    const curSeason = curMonth >= 3 && curMonth <= 5 ? '봄'
      : curMonth >= 6 && curMonth <= 8 ? '여름'
      : curMonth >= 9 && curMonth <= 11 ? '가을'
      : '겨울';

    // 각 시즌을 나타내는 키워드 패턴
    const SEASON_PATTERNS = {
      봄:  [/봄/,  /환절기봄/, /꽃가루/, /봄철/],
      여름: [/여름/, /더위/, /냉감/, /자외선차단/, /땀/, /여름철/],
      가을: [/가을/, /환절기가을/, /낙엽/, /가을철/],
      겨울: [/겨울/, /동절기/, /한파/, /건조한겨울/, /겨울철/, /겨울피부/],
    };

    const offSeasonPatterns = Object.entries(SEASON_PATTERNS)
      .filter(([s]) => s !== curSeason)
      .flatMap(([, patterns]) => patterns);

    const before154 = contentData.contents.length;
    contentData.contents = contentData.contents.filter((c) => {
      if (c.forced) return true;
      const kw = c.keyword;
      const isOffSeason = offSeasonPatterns.some((p) => p.test(kw));
      if (isOffSeason) {
        logger.info(`[blog:pipeline] Part 1.54: "${kw}" 제외 → 현재 시즌(${curSeason})과 맞지 않음`);
        return false;
      }
      return true;
    });
    const removed154 = before154 - contentData.contents.length;
    if (removed154 > 0) logger.info(`[blog:pipeline] Part 1.54: 시즌 미스매치 ${removed154}개 제외 (현재: ${curSeason})`);
    else logger.info(`[blog:pipeline] Part 1.54: 시즌 필터 통과 (현재: ${curSeason})`);
  } catch (err) {
    logger.warn(`[blog:pipeline] Part 1.54 시즌 필터 실패 (계속 진행): ${err.message}`);
  }

  // Part 1.55: 이미 발행된 포스트와 중복 주제 제거 (21일 이내, 6글자 공통 부분문자열 기준)
  try {
    // blog_posts에는 used_at 컬럼이 없음(published_at만 존재) — 잘못된 컬럼명으로
    // 매 실행마다 이 단계 전체가 예외로 죽어 중복 제거가 조용히 스킵되고 있었음.
    const published = db
      .prepare(`SELECT keyword FROM blog_posts WHERE status = 'published' AND published_at >= datetime('now', '-21 days')`)
      .all()
      .map((r) => r.keyword.replace(/[\s&]/g, '').toLowerCase());

    const normalize = (kw) => (kw ?? '').replace(/[\s&]/g, '').toLowerCase();

    // 공통 조사/어미를 제거한 후 6글자 이상 실질 키워드가 겹쳐야 유사로 판단
    // "추천", "방법", "디시", "더쿠" 등 범용 단어는 제외 후 매칭
    const GENERIC_TOKENS = ['추천', '방법', '디시', '더쿠', '가이드', '정리', '총정리', '완벽', '비교'];
    const stripGeneric = (s) => {
      let r = s;
      for (const t of GENERIC_TOKENS) r = r.split(t).join('');
      return r;
    };

    // D-154: 지역이 다른 키워드는 "3박4일일정" 같은 공통 꼬리 때문에 유사로 잡히면 안 된다(푸꾸옥 3박4일 일정이 삿포로3박4일일정과 유사로 제외됨).
    // 둘 다 지역이 있으면 같은 지역일 때만 비교한다.
    const regionOf = (norm) => extractRegion(norm) ?? null;
    const isSimilar = (kwNorm, pubNorm) => {
      const ra = regionOf(kwNorm); const rb = regionOf(pubNorm);
      if (ra && rb && ra !== rb) return false;
      const kwCore = stripGeneric(kwNorm);
      const pubCore = stripGeneric(pubNorm);
      if (kwCore.length < 2 || pubCore.length < 2) return false;
      const shorter = kwCore.length <= pubCore.length ? kwCore : pubCore;
      const longer  = kwCore.length <= pubCore.length ? pubCore : kwCore;
      // 한쪽이 다른 쪽을 포함: 전체 포함은 항상 중복
      if (shorter.length >= 4 && longer.includes(shorter)) return true;
      // 부분 일치: 6글자 이상 실질 키워드가 겹쳐야 유사
      for (let len = 6; len <= shorter.length; len++) {
        for (let s = 0; s <= shorter.length - len; s++) {
          if (longer.includes(shorter.slice(s, s + len))) return true;
        }
      }
      return false;
    };


    const before = contentData.contents.length;
    contentData.contents = contentData.contents.filter((c) => {
      if (c.forced) return true;  // --force-keyword 지정 항목은 중복 체크 면제
      const kwNorm = normalize(c.keyword);
      const dupPub = published.find((pk) => isSimilar(kwNorm, pk));
      if (dupPub) {
        logger.info(`[blog:pipeline] Part 1.55: "${c.keyword}" 제외 → 발행된 유사 키워드: "${dupPub}"`);
        return false;
      }
      return true;
    });
    // D-161(AU17C31 ②): 같은 지역 + 같은 일수 코스는 60일 안에 발행된 글이 있으면 중복 — 위 21일·부분문자열 검사가 놓치던 경우(오사카 2박3일 vs "오사카 2박3일, USJ와 …").
    // DB 대기열에서 다시 채운 키워드도 같은 경로를 지난다. 지역·일수를 정규화해 비교한다.
    const nightsOf = (kw) => { const m = (kw ?? '').match(/(\d+)\s*박\s*(\d+)\s*일/); return m ? `${m[1]}박${m[2]}일` : /당일/.test(kw ?? '') ? '당일' : null; };
    const publishedWide = db
      .prepare(`SELECT keyword, title FROM blog_posts WHERE status = 'published' AND published_at >= datetime('now', '-60 days')`)
      .all()
      .map((r) => ({ keyword: r.keyword, region: extractRegion(`${r.keyword ?? ''}`) ?? extractRegion(`${r.title ?? ''}`), nights: nightsOf(r.keyword) ?? nightsOf(r.title) }));
    contentData.contents = contentData.contents.filter((c) => {
      if (c.forced) return true;
      const reg = extractRegion(c.keyword ?? ''); const nt = nightsOf(c.keyword);
      if (!reg || !nt) return true;
      const hit = publishedWide.find((p) => p.region === reg && p.nights === nt);
      if (hit) { logger.info(`[blog:pipeline] Part 1.55: "${c.keyword}" 제외 → 60일 안에 같은 지역+일수 발행 글: "${hit.keyword}" (${reg} ${nt})`); return false; }
      return true;
    });
    const removed = before - contentData.contents.length;
    if (removed > 0) logger.info(`[blog:pipeline] Part 1.55: 중복 주제 ${removed}개 제외 (이미 발행됨)`);
    else logger.info('[blog:pipeline] Part 1.55: 중복 없음');
  } catch (err) {
    logger.warn(`[blog:pipeline] Part 1.55 중복 체크 실패 (계속 진행): ${err.message}`);
  }

  // Part 1.56: 당일 유사 테마 중복 제한 — 같은 루트 키워드는 하루 1개만
  try {
    const normalize = (s) => (s ?? '').replace(/[\s&]/g, '').toLowerCase();

    // 각 포스트 키워드에서 2글자 이상의 공통 토큰을 뽑아 테마 클러스터 생성
    const contents = contentData.contents;
    const assigned = new Array(contents.length).fill(-1); // 클러스터 인덱스
    let clusterIdx = 0;

    for (let i = 0; i < contents.length; i++) {
      if (assigned[i] !== -1) continue;
      const kwI = normalize(contents[i].keyword);
      assigned[i] = clusterIdx;
      for (let j = i + 1; j < contents.length; j++) {
        if (assigned[j] !== -1) continue;
        const kwJ = normalize(contents[j].keyword);
        // 한쪽이 다른 쪽에 4글자 이상 포함되거나, 4글자 이상 공통 부분문자열 존재
        // D-154: 지역이 서로 다르면 같은 테마 클러스터가 아니다("경비"·"3박4일" 같은 공통 꼬리로 다른 지역 글이 연기되던 문제).
        const rI = extractRegion(contents[i].keyword); const rJ = extractRegion(contents[j].keyword);
        if (rI && rJ && rI !== rJ) continue;
        const shorter = kwI.length <= kwJ.length ? kwI : kwJ;
        const longer  = kwI.length <= kwJ.length ? kwJ : kwI;
        let shared = false;
        if (shorter.length >= 4 && longer.includes(shorter)) {
          shared = true;
        } else {
          // 4글자 이상 공통 부분문자열 탐색
          for (let len = 4; len <= shorter.length && !shared; len++) {
            for (let s = 0; s <= shorter.length - len && !shared; s++) {
              if (longer.includes(shorter.slice(s, s + len))) shared = true;
            }
          }
        }
        if (shared) assigned[j] = clusterIdx;
      }
      clusterIdx++;
    }

    // 클러스터별로 첫 번째 포스트만 유지 (forced 항목은 항상 유지)
    const keepSet = new Set();
    for (let ci = 0; ci < clusterIdx; ci++) {
      const idxs = assigned.map((a, i) => (a === ci ? i : -1)).filter((i) => i >= 0);
      if (idxs.length > 1) {
        // forced 항목이 있으면 그것을 우선 유지
        const forcedIdx = idxs.find((i) => contents[i].forced);
        const kept = forcedIdx ?? idxs[0];
        keepSet.add(kept);
        const deferred = idxs.filter((i) => i !== kept).map((i) => contents[i].keyword);
        logger.info(`[blog:pipeline] Part 1.56: 같은 테마 클러스터 — 유지: "${contents[kept].keyword}" / 내일로 연기: ${deferred.map((k) => `"${k}"`).join(', ')}`);
      } else {
        keepSet.add(idxs[0]);
      }
    }

    const before156 = contentData.contents.length;
    contentData.contents = contentData.contents.filter((_, i) => keepSet.has(i));
    const deferred156 = before156 - contentData.contents.length;
    if (deferred156 > 0) logger.info(`[blog:pipeline] Part 1.56 완료: ${deferred156}개 연기 (DB pending 유지)`);
    else logger.info('[blog:pipeline] Part 1.56: 유사 테마 중복 없음');
  } catch (err) {
    logger.warn(`[blog:pipeline] Part 1.56 실패 (계속 진행): ${err.message}`);
  }

  // ── 키워드 → 독립 글 주제 확장 + 사용자 선택 ───────────────────────────
  // 각 키워드를 2~3개의 독립 글 주제로 확장한 뒤 사용자가 선택한다.
  // --auto 또는 비-TTY 환경에서는 확장 없이 원본 키워드 그대로 진행.
  const expandedItems   = await expandKeywordsToAngles(contentData.contents);
  const userSelectedKws = await askUserKeywordSelection(expandedItems);
  contentData.contents  = userSelectedKws;
  logger.info(`[blog:pipeline] 선택된 글 주제 ${contentData.contents.length}개로 진행`);

  // 선택된 글에 필요한 쿠팡 링크 없으면 입력 요청 → links.json 저장 → 인메모리 캐시 갱신
  await checkAndPromptMissingLinks(contentData.contents);
  reloadCoupangLinks();

  if (!contentData.contents.length) {
    logger.warn('[blog:pipeline] 선택된 키워드 없음. 종료.');
    process.exit(0);
  }

  // Part 1.6: Competitor Analyzer — 인사이트 캐시 (7일 주기)
  try {
    await analyzeCompetitors();
    logger.info('[blog:pipeline] Part 1.6 완료 (경쟁 채널 분석).');
  } catch (err) {
    logger.warn(`[blog:pipeline] Part 1.6 Competitor Analyzer 실패 (계속 진행): ${err.message}`);
  }

  // Part 1.7: Tradule Source — 여행 코스 실데이터(평점·리뷰수·동선) 주입
  try {
    contentData.contents = (await attachTripData(contentData)).contents;
    const skipped = contentData.contents.filter((c) => c.skip_reason);
    // D-158: 스팟 부족으로 스킵된 지역은 14일간 시드에서 뺀다(--force-keyword 실행은 기록하지 않음).
    if (!forceKeyword) recordSparseRegions(skipped.filter((c) => /코스 스팟 \d+개/.test(c.skip_reason ?? '')).map((c) => extractRegion(c.keyword)));
    if (skipped.length > 0) {
      logger.info(
        `[blog:pipeline] Part 1.7: 트레쥴 데이터 부족으로 ${skipped.length}개 스킵: ` +
        skipped.map((c) => `"${c.keyword}"(${c.skip_reason})`).join(', ')
      );
    }
    // C-2 계약: 스팟 3개 미만(=trip_data 없이 skip_reason만 있는 항목)은 글을 쓰지 않는다.
    // 단, 지역 매칭 자체가 안 된 키워드(여행 코스가 아닌 일반 키워드)는 trip_data 없이도 통과시킨다.
    contentData.contents = contentData.contents.filter((c) => !c.skip_reason);

    // 2026-09-28 실측("세부 5박 7일" → 실제 코스는 3일뿐이라 재시도 성공): title·
    // meta_description·seo_keywords에만 개별로 sanitizeDaysAgainstTripData를
    // 적용했더니, 그 필드들을 안 거치는 다른 곳들(섹션 헤딩, QA 프롬프트의
    // "키워드:" 줄, blog_asset_builder.js의 정보 카드·썸네일 헤드라인 등)이
    // 전부 원본 content.keyword("세부 5박 7일")를 그대로 써서 한 글 안에서 값이
    // 다섯 갈래로 흩어지는 사고가 났다(제목=2박3일, 정보카드=5박7일, 본문 섹션
    // 제목=5박7일, 본문 서술은 3일치 스팟인데 5일차까지 지어냄...). 하위 호출부를
    // 하나씩 패치하는 대신, 이 시점에 content.keyword 자체를 trip_data.days
    // 기준으로 정정해서 그 뒤로 keyword를 읽는 모든 단계(Pass1~3, QA, 에셋 빌더,
    // 발행)가 처음부터 같은 값을 쓰게 한다 — title 등에 남아있는 개별
    // sanitizeDaysAgainstTripData 호출은 이제 2차 안전망으로만 남는다.
    // 2026-09-28(작업지시서 "세부 글 해부" §8): keyword를 정정하면 중복 발행
    // 위험이 생긴다 — "세부 5박 7일"을 "세부 2박3일"로 줄였는데 이미 "세부
    // 2박3일" 글이 있으면 같은 검색어를 두 글이 나눠 먹는다. ①원본 키워드는
    // original_keyword에 보존(중복 발행 체크·키워드 소진 기록이 원본 기준으로
    // 계속 동작해야 다음 실행에서 "세부 5박 7일"이 또 안 뽑힌다). ②정정된 값이
    // 이미 발행된 포스트와 겹치면 이 키워드는 스킵한다(--force-keyword는
    // Part 1.55의 중복 체크를 면제받지만, 이 사후 정정값은 사용자가 직접
    // 요청한 게 아니라 시스템이 대신 골라준 값이므로 면제하지 않는다).
    let dupCheckPublished = null;
    for (const c of contentData.contents) {
      if (!c.trip_data) continue;
      const original = c.keyword;
      const corrected = sanitizeDaysAgainstTripData(c.keyword, c.trip_data, c.keyword);
      if (corrected === original) continue;
      c.original_keyword = original;
      c.keyword = corrected;

      if (dupCheckPublished === null) {
        dupCheckPublished = db
          .prepare(`SELECT keyword FROM blog_posts WHERE status = 'published' AND published_at >= datetime('now', '-21 days')`)
          .all()
          .map((r) => r.keyword.replace(/[\s&]/g, '').toLowerCase());
      }
      const correctedNorm = corrected.replace(/[\s&]/g, '').toLowerCase();
      const dupPub = dupCheckPublished.find((pk) => pk === correctedNorm || pk.includes(correctedNorm) || correctedNorm.includes(pk));
      if (dupPub) {
        logger.warn(`[blog:pipeline] "${original}" → "${corrected}"로 정정됐으나 이미 발행된 키워드와 중복 → 스킵`);
        c.skip_reason = `일수 정정 후("${corrected}") 이미 발행된 포스트와 중복`;
      }
    }
    contentData.contents = contentData.contents.filter((c) => !c.skip_reason);
    // D-133: 같은 지역 글은 한 번의 실행에 1개만(나고야 2박3일·4박5일이 같은 날 둘 다 발행돼 검색 경쟁) — 앞선 후보를 남기고 나머지는 다음 실행으로.
    if (!singleMode && !forceKeyword) {
      const seenRegion = new Set();
      contentData.contents = contentData.contents.filter((c) => {
        const r = c.trip_data?.region;
        if (!r) return true;
        if (seenRegion.has(r)) { logger.info(`[blog:pipeline] Part 1.7: "${c.keyword}" 제외 — 같은 실행에 이미 ${r} 글이 있어 다음 실행으로`); return false; }
        seenRegion.add(r);
        return true;
      });
    }
    if (!singleMode && !forceKeyword && contentData.contents.length > targetCount) {
      logger.info(`[blog:pipeline] Part 1.7: 후보 ${contentData.contents.length}개 중 앞의 ${targetCount}개만 진행 (스킵 대비 여분 제외)`);
      contentData.contents = contentData.contents.slice(0, targetCount);
    }
    logger.info(`[blog:pipeline] Part 1.7 완료. 진행 대상: ${contentData.contents.length}개`);
  } catch (err) {
    logger.warn(`[blog:pipeline] Part 1.7 Tradule Source 실패 (계속 진행, trip_data 없이): ${err.message}`);
  }

  // 무인 실행: 기존 발행 기록(기간 제한 없음)과 같은 키워드 / 같은 지역+일수는 제외하고, 후보는 첫 키워드 + 재시도 1개까지만.
  if (unattended) {
    const { kept, dropped } = filterDuplicates(contentData.contents, publishedRowsForGuard(), extractRegion);
    for (const d of dropped) logger.info(`[blog:pipeline] 무인 중복 방지: "${d.keyword}" 제외 — ${d.reason}`);
    contentData.contents = kept.slice(0, MAX_CANDIDATES_PER_RUN);
    logger.info(`[blog:pipeline] 무인 후보 ${contentData.contents.length}개 (순차 생성: 게이트 실패 시에만 다음 키워드 1회 재시도)`);
  }

  if (!contentData.contents.length) {
    logger.warn('[blog:pipeline] Part 1.7 이후 남은 키워드 없음. 종료.');
    process.exit(0);
  }

  // Part 1.7.5: 발행 전 스팟 검수 — --auto 모드는 건너뜀 (무인 실행 유지)
  await reviewSpotsInteractive(contentData);
  if (!contentData.contents.length) {
    logger.warn('[blog:pipeline] Part 1.7.5 검수 이후 남은 키워드 없음. 종료.');
    process.exit(0);
  }

  // Part 2~2.5(+무인 게이트): 후보 단위로 실행할 수 있게 함수로 묶는다. 통과한 글이 없으면 null.
  // 무인 실행은 후보를 순차로 1개씩만 생성한다(첫 키워드가 통과하면 두 번째는 LLM을 쓰지 않음 — D-172).
  async function draftAndGate(contentData) {
  // Part 2: Content Enhancer
  const draftData = await enhanceAllBlogDrafts(contentData);
  await writeJSON(`${outDir}/blog/draft_${date}.json`, draftData);
  logger.info(`[blog:pipeline] Part 2 완료. 초안: ${draftData.contents?.length ?? 0}개`);

  // Part 2.5: Blog QA — 정합성·흐름·분량 검수 + 자동 재작성
  let qaData = draftData;
  try {
    qaData = await runBlogQA(draftData);
    const rejected = qaData.contents?.filter((c) => c.blog_qa?.status === 'REJECTED').length ?? 0;
    const approved = qaData.contents?.filter((c) => c.blog_qa?.status !== 'REJECTED').length ?? 0;
    logger.info(`[blog:pipeline] Part 2.5 완료. 승인: ${approved}개 / 탈락: ${rejected}개`);
    await writeJSON(`${outDir}/blog/qa_${date}.json`, qaData);

    // REJECTED 항목 → 재작성 1회 시도
    // 2026-09-28(작업지시서 "세 번 다 반려된 이유" §2④): 예전엔 REJECTED면
    // 모든 섹션 body를 비우고 Pass1부터 전체를 다시 돌렸는데, 그때마다
    // 게이트가 다시 걸러내면서 매번 더 짧아지는 사고가 반복됐다(실측:
    // 세부 4080→2221자, 경주 3243→1662자, 세부5박7일 3784→1345자). 반려
    // 사유 문자열에서 문제된 섹션 헤딩만 뽑아 그 섹션만 재생성한다
    // (regenerateFailedSections — 순손실이면 원본 섹션을 그대로 유지).
    // 헤딩을 못 뽑는 반려 사유(예: 구조적 문제)만 있으면 안전장치로 기존
    // 전체 재작성 경로를 그대로 쓴다.
    const HEADING_LIST_ISSUE = /(?:섹션 글자 수 미달|구체 수치 부족): \[([^\]]+)\]/g;
    function extractFailedHeadings(issues) {
      const headings = new Set();
      for (const issue of issues ?? []) {
        for (const m of issue.matchAll(HEADING_LIST_ISSUE)) {
          m[1].split(',').map((h) => h.trim()).filter(Boolean).forEach((h) => headings.add(h));
        }
      }
      return [...headings];
    }

    const rejectedItems = qaData.contents?.filter((c) => c.blog_qa?.status === 'REJECTED') ?? [];
    if (rejectedItems.length > 0) {
      logger.info(`[blog:pipeline] QA 탈락 ${rejectedItems.length}개 → 재작성 시도`);
      try {
        const partial = [];
        const needsFullRewrite = [];
        for (const c of rejectedItems) {
          // D-146: 코드 조립 초안은 LLM 재생성/전체 재작성을 하지 않는다(같은 코드 조립이 반복되거나 창작 문장이 섞임) — 반려 사유만 남기고 제외.
          if (c.blog_draft?.assembled === 'code') {
            logger.warn(`[blog:pipeline] "${c.keyword}" 코드 조립 초안 QA 반려 — 재작성 생략: ${(c.blog_qa?.issues ?? []).join(' / ')}`);
            continue;
          }
          let failedHeadings = extractFailedHeadings(c.blog_qa?.issues);
          const hasShortFaq = (c.blog_qa?.issues ?? []).some((i) => i.includes('FAQ 답변 너무 짧음'));
          // 2026-09-30(Cowork 지시서): "글 전체 분량 부족"만으로 반려되면 문제 헤딩이 없어 전체 재작성(Pass1~5 재실행, 비용 2배)으로
          // 갔는데, 재작성본이 오히려 더 짧은 경우까지 있었다(시드니 1박2일 2,876자 → 2,199자). LLM이 쓴 산문 섹션 중 가장 짧은
          // 한 섹션만 다시 만든다(일자 카드·"코스 한눈에 보기" 같은 코드 생성 섹션 제외).
          const lengthOnly = (c.blog_qa?.issues ?? []).some((i) => i.includes('글 전체 분량 부족'));
          if (failedHeadings.length === 0 && !hasShortFaq && lengthOnly) {
            const candidates = (c.blog_draft?.sections ?? []).filter((sec) => sec.generated !== 'code' && !/\d+\s*일차|한눈에|종류별\s*장소|장소별\s*한\s*줄/.test(sec.heading ?? ''));
            const shortest = candidates.sort((a, b) => (a.body?.length ?? 0) - (b.body?.length ?? 0))[0];
            if (shortest) failedHeadings = [shortest.heading];
            // D-136: 창작 차단으로 LLM 산문 섹션이 전부 사라진 코스 글(오사카 2913자)은 전체 재작성(gpt-4o 7회) 대신 "장소별 상세" 섹션 하나를 새로 만들어 채운다.
            else if (c.trip_data?.spots?.length && c.blog_draft?.sections) {
              c.blog_draft.sections.push({ level: 2, heading: '장소별 상세', body: '' });
              failedHeadings = ['장소별 상세'];
            }
          }
          if (failedHeadings.length > 0 || hasShortFaq) {
            partial.push({ content: c, failedHeadings, hasShortFaq });
          } else {
            needsFullRewrite.push(c);
          }
        }

        const partialResults = [];
        for (const { content: c, failedHeadings, hasShortFaq } of partial) {
          logger.info(`[blog:pipeline] "${c.keyword}" → 섹션 ${failedHeadings.length}개${hasShortFaq ? ' + 짧은 FAQ' : ''}만 재생성: [${failedHeadings.join(', ')}]`);
          partialResults.push(await regenerateFailedSections(c, failedHeadings, { regenShortFaq: hasShortFaq }));
        }

        let fullRewriteResults = [];
        if (needsFullRewrite.length > 0) {
          logger.info(`[blog:pipeline] "${needsFullRewrite.map((c) => c.keyword).join(', ')}" → 헤딩 특정 불가, 전체 재작성`);
          const retryInput = {
            ...draftData,
            contents: needsFullRewrite.map((c) => ({
              ...c,
              qa_feedback:    c.blog_qa?.suggestions ?? [],
              qa_issues:      c.blog_qa?.issues ?? [],
              blog_draft: c.blog_draft ? {
                ...c.blog_draft,
                sections: (c.blog_draft.sections ?? []).map((s) => ({ ...s, body: '' })),
              } : null,
            })),
          };
          const retryDraft = await enhanceAllBlogDrafts(retryInput);
          fullRewriteResults = retryDraft.contents ?? [];
        }

        const retryQa = await runBlogQA({ ...draftData, contents: [...partialResults, ...fullRewriteResults] });
        const retryApproved = retryQa.contents?.filter((c) => c.blog_qa?.status !== 'REJECTED') ?? [];
        logger.info(`[blog:pipeline] 재작성 후 승인: ${retryApproved.length}/${rejectedItems.length}개`);

        qaData = {
          ...qaData,
          contents: [
            ...(qaData.contents?.filter((c) => c.blog_qa?.status !== 'REJECTED') ?? []),
            ...retryApproved,
          ],
        };
      } catch (retryErr) {
        logger.warn(`[blog:pipeline] 재작성 실패 (${retryErr.message}). 원본 통과 항목만 사용.`);
        qaData = {
          ...qaData,
          contents: qaData.contents?.filter((c) => c.blog_qa?.status !== 'REJECTED') ?? [],
        };
      }
    }

    if (qaData.contents.length === 0) {
      logger.warn('[blog:pipeline] QA 통과 항목 없음 (재작성 포함).');
      return null;
    }
  } catch (err) {
    logger.warn(`[blog:pipeline] Part 2.5 QA 실패 (${err.message}). 원본으로 계속.`);
    qaData = draftData;
  }

  // 무인 실행: 내용 게이트(QA) 통과 + 근거 경로 코스 글만, 그중 1편. 못 넘으면 발행하지 않는다.
  if (unattended) {
    const { selected, rejected } = selectFinalPost(qaData.contents);
    for (const r of rejected) logger.warn(`[blog:pipeline] 무인 게이트 탈락, 발행 안 함: "${r.keyword}" (${r.blog_qa?.status === 'REJECTED' ? 'QA 반려' : '근거 경로 글 아님'})`);
    qaData = { ...qaData, contents: selected };
    if (!selected.length) {
      logger.warn('[blog:pipeline] 무인 실행: 이 후보는 게이트를 통과하지 못함.');
      return null;
    }
    logger.info(`[blog:pipeline] 무인 실행: 발행 대상 1편 확정 — "${selected[0].keyword}"`);
  }
  return { draftData, qaData };
  }

  let draftData;
  let qaData;
  {
    let result = null;
    if (unattended) {
      // 순차 생성: 첫 후보가 게이트를 통과하면 끝, 탈락했을 때만 다음 키워드로 1회 재시도(LLM 비용 최대 1편분 추가).
      const candidates = contentData.contents.slice(0, MAX_CANDIDATES_PER_RUN);
      for (let i = 0; i < candidates.length && !result; i++) {
        if (i > 0) logger.info(`[blog:pipeline] 무인 실행: 앞 후보 게이트 탈락 → 다음 키워드 "${candidates[i].keyword}" 1회 재시도`);
        result = await draftAndGate({ ...contentData, contents: [candidates[i]] });
      }
      if (!result) logger.warn('[blog:pipeline] 무인 실행: 게이트를 통과한 글 없음 — 이번 실행은 발행하지 않고 종료.');
    } else {
      result = await draftAndGate(contentData);
    }
    if (!result) process.exit(0);
    ({ draftData, qaData } = result);
  }

  // Part 3: Asset Builder
  let assetData;
  try {
    if (noAssets) {
      logger.info('[blog:pipeline] --no-assets: Part 3(이미지·정보카드) 건너뜀 — 발행용 초안이 아님');
      assetData = qaData;
    } else {
      assetData = await buildAllAssets(qaData);
      await writeJSON(`${outDir}/blog/assets_${date}.json`, assetData);
      logger.info('[blog:pipeline] Part 3 완료.');
    }
  } catch (err) {
    logger.warn(`[blog:pipeline] Part 3 실패 (계속 진행): ${err.message}`);
    assetData = draftData;
  }

  // Part 4: Monetizer
  let monetizedData;
  try {
    monetizedData = await monetizeAll(assetData);
    await writeJSON(`${outDir}/blog/monetized_${date}.json`, monetizedData);
    logger.info('[blog:pipeline] Part 4 완료.');
  } catch (err) {
    logger.warn(`[blog:pipeline] Part 4 실패 (계속 진행): ${err.message}`);
    monetizedData = assetData;
  }

  // --draft-only: 여기서 멈춘다. Part 5(발행)와 이후 발행 의존 단계는 건너뛰고
  // monetized_{date}.json 경로만 안내한다.
  if (draftOnly) {
    const elapsedDraft = ((Date.now() - start) / 1000).toFixed(1);
    logger.info(`[blog:pipeline] --draft-only: 발행 건너뜀 (${elapsedDraft}s)`);
    console.log('\n초안 생성 완료 (발행 안 함):');
    monetizedData.contents?.forEach((c) => {
      console.log(`  - ${c.keyword}`);
    });
    console.log(`\n  ${outDir}/blog/monetized_${date}.json`);
    // 2026-09-29(작업지시서 §8): 기존 글(예: /269) URL을 살려 교체할 수 있도록 최종 HTML을 파일로도
    // 저장한다 — 티스토리 편집 화면(HTML 모드)에 붙여넣기용. 발행 경로가 "새 글"뿐이라 필요하다.
    for (const c of monetizedData.contents ?? []) {
      let html = c.blog_draft?.monetized_html;
      if (!html) continue;
      const slug = (c.blog_draft?.slug || c.keyword).replace(/[^a-zA-Z0-9가-힣-]+/g, '-');
      const htmlPath = `${outDir}/blog/html/${slug}.html`;
      try {
        await fs.promises.mkdir(path.dirname(htmlPath), { recursive: true });
        // D-108: 티스토리는 HTML 모드로 붙인 data: URI 이미지를 제거해 빈칸이 된다 → 이미지는 파일로 저장하고
        // 해당 블록(인포카드 등)은 뺀다. 수동 업로드 후 붙이도록 로그로 안내.
        let imgIdx = 0;
        const assetDir = `${outDir}/blog/html/${slug}_assets`;
        const dataImg = /(<div class="(?:info-card-wrap|blog-img-wrap)">\s*)?<img\b([^>]*?)src="data:image\/(\w+);base64,([^"]+)"([^>]*)>(\s*<\/div>)?/g;
        const pending = [];
        html = html.replace(dataImg, (m, open, pre, ext, b64, post) => {
          imgIdx += 1;
          const isInfo = /핵심 지표/.test(pre + post);
          const file = `${assetDir}/${isInfo ? 'info_card' : `image_${imgIdx}`}.${ext === 'jpeg' ? 'jpg' : ext}`;
          pending.push({ file, b64 });
          return '';
        });
        for (const { file, b64 } of pending) {
          await fs.promises.mkdir(assetDir, { recursive: true });
          await fs.promises.writeFile(file, Buffer.from(b64, 'base64'));
          console.log(`  수동 업로드 필요: ${file}`);
        }
        // 티스토리 제목 칸은 HTML과 별개 — 수동 교체 때 같이 바꾸도록 파일 맨 위에 남긴다.
        const titleText = (c.blog_draft?.title ?? '').replace(/--/g, '- -');
        if (titleText) html = `<!-- TITLE: ${titleText} -->\n${html}`;
        await fs.promises.writeFile(htmlPath, html, "utf-8");
        console.log(`  ${htmlPath}`);
      } catch (err) {
        logger.warn(`[blog:pipeline] HTML 저장 실패 (${slug}): ${err.message}`);
      }
    }
    return;
  }

  // Part 5: Publisher
  const publishedData = await publishBlogPosts(monetizedData);
  await writeJSON(`${outDir}/blog/published_${date}.json`, publishedData);
  const pubCount = publishedData.contents?.filter((c) => c.blog_publish?.status === 'published').length ?? 0;
  logger.info(`[blog:pipeline] Part 5 완료. 발행: ${pubCount}개`);
  // 발행기는 세션 만료 시 blog_publish 없이 그대로 돌려준다 → 무인 실행이면 로그인 필요로 기록.
  if (unattended && pubCount === 0 && (publishedData.contents ?? []).some((c) => !c.blog_publish)) {
    recordLoginRequired('발행 단계에서 세션 만료 감지');
    await notifyLoginRequiredOnce();
  }

  // Part 6: Analytics (매일 실행 — 단독 실행 시 조건 없음)
  try {
    await runBlogAnalytics();
    logger.info('[blog:pipeline] Part 6 완료.');
  } catch (err) {
    logger.warn(`[blog:pipeline] Part 6 실패: ${err.message}`);
  }

  // Part 6.5: 성과 부진 포스트 자동 재작성
  try {
    const underperformers = identifyUnderperformers();
    if (underperformers.length > 0) {
      logger.info(`[blog:pipeline] Part 6.5: ${underperformers.length}개 성과 부진 포스트 재작성 시작`);
      const rewrites = await rewriteUnderperformers(underperformers);
      if (rewrites.length > 0) {
        const editResults = await editBlogPosts(rewrites);
        const edited = editResults.filter((r) => r.edit_status === 'edited').length;
        logger.info(`[blog:pipeline] Part 6.5 완료. 재작성 적용: ${edited}/${rewrites.length}건`);
        await writeJSON(`${outDir}/analytics/rewrites_${date}.json`, {
          rewritten_at: new Date().toISOString(), results: editResults,
        });
      }
    } else {
      logger.info('[blog:pipeline] Part 6.5: 재작성 대상 없음.');
    }
  } catch (err) {
    logger.warn(`[blog:pipeline] Part 6.5 성과 재작성 실패 (계속 진행): ${err.message}`);
  }

  const elapsed = ((Date.now() - start) / 1000).toFixed(1);
  logger.info(`[blog:pipeline] ===== 완료 (${elapsed}s) =====`);

  // 결과 요약 출력
  console.log('\n발행 결과:');
  publishedData.contents?.forEach((c) => {
    const s = c.blog_publish;
    console.log(`  [${s?.status ?? '?'}] ${c.keyword} → ${s?.url ?? '-'}`);
  });

  // Part 7: 프로젝트 매니저 검수 — 전체 파이프라인 품질·이상 점검
  try {
    await runProjectManagerReview();
    logger.info('[blog:pipeline] Part 7 (프로젝트 검수) 완료.');
  } catch (err) {
    logger.warn(`[blog:pipeline] Part 7 실패: ${err.message}`);
  }
}

main().catch((err) => {
  logger.error('[blog:pipeline] 치명적 오류', { message: err.message });
  process.exit(1);
});
