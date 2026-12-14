#!/usr/bin/env node
/**
 * audit-tradule-links.js — 이미 발행한 글에 남아 있는 "빈 트레쥴 코스 링크"를 찾는다 (D-177).
 *
 * 왜 필요한가: 트레쥴은 표(config/tradule_courses.json) 밖 코스 주소에 200 으로 답하지만
 *   · 숫자 일수(/course/하노이/3) → "코스를 찾을 수 없어요" + noindex
 *   · 표 밖 라벨(/course/청주/1박2일) → "코스를 준비하고 있어요" + noindex
 * 상태코드만 보면 정상이라 깨진 줄 모르고, 검색엔진에는 빈 페이지(soft 404·NOINDEX 제외)로 들어간다.
 *
 * 이 스크립트는 **읽기만** 한다(티스토리 로그인·수정 없음). 고치는 일은 글 편집이 필요하므로
 * `scripts/backfill-tradule-links.js --apply --fix-nontable`(PC + 티스토리 로그인)로 한다.
 *
 * 사용법:
 *   node scripts/audit-tradule-links.js                       # maeilg.com 사이트맵 최근 40편
 *   node scripts/audit-tradule-links.js --limit 300           # 더 많이
 *   node scripts/audit-tradule-links.js --url https://maeilg.com/291
 *   node scripts/audit-tradule-links.js --live                # 코스 주소를 실제로 열어 200·noindex 까지 확인
 *   node scripts/audit-tradule-links.js --json out.json       # 결과를 파일로
 * 깨진 링크가 1개라도 있으면 종료코드 1 (없으면 0).
 */
import fs from 'fs/promises';
import { findUnindexedCourseLinks, loadCourseTable } from '../src/utils/traduleCourses.js';

const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i !== -1 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : fallback;
};

const SITE = opt('site', 'https://maeilg.com');
const LIMIT = Number(opt('limit', 40));
const ONLY_URL = opt('url', null);
const LIVE = flag('live');
const JSON_OUT = opt('json', null);
const DELAY_MS = 400;
const UA = 'MaeilgLinkAudit/1.0 (+https://maeilg.com)';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getText(url, { timeout = 15000 } = {}) {
  const res = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(timeout), redirect: 'follow' });
  const text = await res.text();
  return { status: res.status, url: res.url, text };
}

async function postUrlsFromSitemap() {
  const { status, text } = await getText(`${SITE}/sitemap.xml`);
  if (status !== 200) throw new Error(`사이트맵 응답 ${status}`);
  const locs = [...text.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1].trim());
  // /m/NNN 은 /NNN 과 같은 글(모바일 뷰)이라 한 번만 센다.
  const posts = new Set();
  for (const u of locs) {
    const m = u.match(/^(.*\/)(?:m\/)?(\d+)\/?$/);
    if (!m) continue;
    posts.add(`${m[1].replace(/\/m\/$/, '/')}${m[2]}`);
  }
  return [...posts].slice(0, LIMIT);
}

/** HTML 에서 트레쥴 코스 주소만 뽑는다(표 기준 판정 포함). */
function courseLinks(html) {
  return findUnindexedCourseLinks(html);
}

/** 코스 주소를 실제로 열어 상태·noindex·제목을 본다. */
async function probeLive(url) {
  const clean = url.split('#')[0];
  try {
    const { status, text } = await getText(clean, { timeout: 20000 });
    const title = text.match(/<title>([^<]*)<\/title>/)?.[1]?.trim() ?? '';
    const noindex = /<meta[^>]+name="robots"[^>]+content="[^"]*noindex/i.test(text);
    const empty = /코스를 찾을 수 없어요|코스를 준비하고 있어요/.test(title);
    return { status, noindex, empty, title };
  } catch (err) {
    return { status: 0, error: err.message };
  }
}

async function main() {
  const urls = ONLY_URL ? [ONLY_URL] : await postUrlsFromSitemap();
  if (!urls.length) { console.log('검사할 글 주소가 없습니다.'); return; }

  const table = loadCourseTable();
  console.log(`\n트레쥴 코스 링크 점검 — 대상 ${urls.length}편 (표 ${table.courses.length}개 조합: ${table.courses.map((c) => `${c.region} ${c.label}`).join(' · ')})\n`);

  const brokenByPost = [];
  const brokenUrls = new Map(); // url → count
  const okUrls = new Set();
  const errors = [];

  for (const url of urls) {
    try {
      const { status, text } = await getText(url);
      if (status !== 200) { errors.push({ url, reason: `HTTP ${status}` }); await sleep(DELAY_MS); continue; }
      const bad = courseLinks(text);
      for (const m of new Set([...text.matchAll(/https?:\/\/(?:www\.)?tradule\.co\.kr\/course\/[^\s"'<>()]*/g)].map((x) => x[0]))) {
        if (!bad.some((b) => b.url === m)) okUrls.add(m);
      }
      if (bad.length) {
        brokenByPost.push({ post: url, links: bad });
        for (const b of bad) brokenUrls.set(b.url, (brokenUrls.get(b.url) ?? 0) + 1);
      }
    } catch (err) {
      errors.push({ url, reason: err.message });
    }
    await sleep(DELAY_MS);
  }

  console.log(`검사한 글: ${urls.length}편 · 깨진 링크가 있는 글: ${brokenByPost.length}편 · 읽기 실패: ${errors.length}편\n`);
  if (brokenByPost.length) {
    const kinds = { numeric: 0, unlisted: 0 };
    for (const p of brokenByPost) for (const l of p.links) kinds[l.kind] = (kinds[l.kind] ?? 0) + 1;
    console.log(`깨진 링크 ${brokenUrls.size}종 (숫자 일수 ${kinds.numeric}건 · 표 밖 라벨 ${kinds.unlisted}건)`);
    for (const [url, count] of [...brokenUrls.entries()].sort((a, b) => b[1] - a[1])) {
      console.log(`  · ${decodeURIComponent(url)}  ← ${count}편`);
    }
    console.log('\n글별:');
    for (const p of brokenByPost) {
      console.log(`  ${p.post}`);
      for (const l of p.links) console.log(`     - [${l.kind}] ${decodeURIComponent(l.path)}`);
    }
  } else {
    console.log('깨진 트레쥴 코스 링크가 없습니다. ✅');
  }

  let liveReport = null;
  if (LIVE) {
    const targets = [...new Set([...brokenUrls.keys(), ...okUrls])];
    console.log(`\n실제 페이지 확인 (${targets.length}개 주소)...`);
    liveReport = [];
    for (const url of targets) {
      const r = await probeLive(url);
      const verdict = r.status === 200 && !r.noindex && !r.empty ? 'OK' : '문제';
      liveReport.push({ url, ...r, verdict });
      console.log(`  [${verdict}] ${r.status}${r.noindex ? ' noindex' : ''}${r.empty ? ' 빈 코스' : ''} — ${decodeURIComponent(url.split('?')[0])}${r.title ? ` (${r.title})` : ''}`);
      await sleep(DELAY_MS);
    }
  }

  if (errors.length) {
    console.log('\n읽기 실패:');
    for (const e of errors) console.log(`  · ${e.url} — ${e.reason}`);
  }

  const report = { checkedAt: new Date().toISOString(), posts: urls.length, brokenByPost, brokenUrls: [...brokenUrls.keys()], okUrls: [...okUrls], errors, live: liveReport };
  if (JSON_OUT) { await fs.writeFile(JSON_OUT, JSON.stringify(report, null, 2), 'utf8'); console.log(`\n결과 저장: ${JSON_OUT}`); }

  if (brokenByPost.length) {
    console.log('\n고치는 방법(글 편집은 티스토리 로그인이 필요):');
    console.log('  node scripts/backfill-tradule-links.js --apply --fix-nontable     # PC 에서, 백업 후 하루 10건씩');
  }
  process.exitCode = brokenByPost.length ? 1 : 0;
}

main().catch((err) => { console.error(`점검 실패: ${err.message}`); process.exit(1); });
