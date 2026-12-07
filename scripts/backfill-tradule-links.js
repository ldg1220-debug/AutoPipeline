#!/usr/bin/env node
/**
 * backfill-tradule-links.js — 이미 발행한 글에 트레쥴 코스 버튼을 소급 적용한다 (D-176, 요청서 1-6).
 *
 * 대상: 발행 글 중 키워드가 트레쥴 코스 표(config/tradule_courses.json) 12개 지역인 글.
 *   --fix-nontable 을 붙이면 표 밖 지역 글의 기존 트레쥴 링크(즉석 생성을 부르는 /course/{지역}/{일수}·course-open)를
 *   /course/all 로 바꾼다(버튼 추가 없음).
 * 바꾸는 것:
 *   ① 기존 트레쥴 링크 블록 제거: div.tradule-cta, a.tradule-btn, course-open 링크가 든 짧은 <p>/<div>(텍스트 300자 이하만)
 *   ② 첫 문단 바로 아래: "📍 이 글의 동선을 지도로 보기 → 트레쥴 {지역} {N박M일} 코스" 버튼
 *   ③ FAQ(없으면 관련 글·본문 끝) 바로 위: "트레쥴에서 이 코스를 내 일정으로 담아 날짜만 바꿔 쓰세요" 버튼
 *   주소: {코스 페이지}?utm_source=maeilg&utm_medium=blog&utm_campaign={글 번호}
 *
 * 사용법:
 *   node scripts/backfill-tradule-links.js --dry                 # 기본값. 아무것도 수정 안 함
 *   node scripts/backfill-tradule-links.js --apply --post 286    # 1건 먼저 확인 권장
 *   node scripts/backfill-tradule-links.js --apply               # 하루 10건(기본 --limit 10)
 * 안전장치: 수정 전 원문을 output/backup/tradule-backfill/{글번호}.html 로 백업(실패 시 그 글 건너뜀),
 *           처리한 글은 done.json 에 남겨 재실행 시 건너뜀, 글 사이 1초 대기. 글 삭제 없음.
 */
import { fileURLToPath } from 'url';
import path from 'path';
import fs from 'fs/promises';
import { chromium } from 'playwright';
import { config } from '../src/config/index.js';
import logger from '../src/utils/logger.js';
import { createTistoryContext, isLoggedIn } from '../src/utils/playwright_session.js';
import { courseForKeyword, traduleLink } from '../src/utils/traduleCourses.js';
import db from '../src/db/db.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const isApply = args.includes('--apply');
const isDry = !isApply;
const limitArg = args.indexOf('--limit');
const limit = limitArg !== -1 ? parseInt(args[limitArg + 1], 10) : 10; // 하루 10건
const postArg = args.indexOf('--post');
const onlyPostId = postArg !== -1 ? args[postArg + 1] : null;
const isHeaded = args.includes('--headed');
const fixNonTable = args.includes('--fix-nontable');

const BACKUP_DIR = path.resolve(__dirname, '../output/backup/tradule-backfill');
const DONE_PATH = path.join(BACKUP_DIR, 'done.json');
const REQUEST_DELAY_MS = 1000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function launchBrowser(headless = true) {
  const channels = ['msedge', 'chrome'];
  for (const channel of channels) {
    try {
      return await chromium.launch({ headless, channel });
    } catch { /* 다음 채널 시도 */ }
  }
  return chromium.launch({ headless });
}

async function loadDone() {
  try {
    const raw = await fs.readFile(DONE_PATH, 'utf8');
    return new Set(JSON.parse(raw));
  } catch {
    return new Set();
  }
}

async function saveDone(doneSet) {
  await fs.mkdir(BACKUP_DIR, { recursive: true });
  await fs.writeFile(DONE_PATH, JSON.stringify([...doneSet], null, 2), 'utf8');
}

/**
 * 현재 편집 페이지의 TinyMCE 본문을 읽는다.
 */
async function getCurrentContent(page) {
  await page.waitForTimeout(1000);
  let content = await page.evaluate(() => {
    const ed = window.tinyMCE?.activeEditor ?? window.tinyMCE?.editors?.[0];
    return ed ? ed.getContent() : null;
  });
  if (content == null) {
    for (const frame of page.frames()) {
      try {
        const found = await frame.evaluate(() => {
          const ed = window.tinyMCE?.activeEditor ?? window.tinyMCE?.editors?.[0];
          return ed ? ed.getContent() : null;
        });
        if (found != null) { content = found; break; }
      } catch { /* 다음 frame */ }
    }
  }
  return content;
}

/**
 * TinyMCE 본문을 새 HTML로 교체한다 (append가 아니라 replace).
 */
async function setContent(page, html) {
  const applied = await page.evaluate((newHtml) => {
    const ed = window.tinyMCE?.activeEditor ?? window.tinyMCE?.editors?.[0];
    if (ed) { ed.setContent(newHtml); ed.fire('change'); return true; }
    return false;
  }, html);
  if (applied) return true;

  for (const frame of page.frames()) {
    try {
      const found = await frame.evaluate((newHtml) => {
        const ed = window.tinyMCE?.activeEditor ?? window.tinyMCE?.editors?.[0];
        if (ed) { ed.setContent(newHtml); ed.fire('change'); return true; }
        return false;
      }, html);
      if (found) return true;
    } catch { /* 다음 frame */ }
  }
  return false;
}


/** 실제 DOM으로 기존 트레쥴 링크 블록을 걷어내고 버튼 2개를 넣는다. */
async function applyButtons(page, html, link) {
  return page.evaluate(({ rawHtml, link }) => {
    const box = document.createElement('div');
    box.innerHTML = rawHtml;
    let removed = 0;
    const isTradule = (a) => /tradule\.co\.kr/.test(a.getAttribute('href') || '');
    for (const el of [...box.querySelectorAll('div.tradule-cta, a.tradule-btn')]) { if (box.contains(el)) { el.remove(); removed++; } }
    for (const a of [...box.querySelectorAll('a')].filter(isTradule)) {
      if (!box.contains(a)) continue; // box는 문서에 붙어 있지 않아 isConnected가 항상 false — contains로 판정
      const holder = a.closest('p, div');
      if (holder && holder !== box && (holder.textContent || '').trim().length <= 300) { holder.remove(); removed++; }
      else { a.remove(); removed++; }
    }
    const btn = (text, top) => {
      const a = document.createElement('a');
      a.className = 'tradule-btn'; a.href = link.url; a.target = '_blank'; a.rel = 'noopener';
      a.setAttribute('style', `display:block;margin:${top ? '0 0 22px' : '24px 0 22px'};padding:14px 16px;border-radius:12px;background:#eff6ff;border:1px solid #bfdbfe;color:#1d4ed8;font-weight:700;text-decoration:none;line-height:1.5`);
      a.textContent = text;
      return a;
    };
    if (link.isAll) {
      // 표 밖 지역: 버튼 없이, 걷어낸 링크 자리 대신 본문 끝에 /course/all 링크 한 줄만
      const p = document.createElement('p'); p.setAttribute('style', 'margin:16px 0;font-size:14px');
      const a = document.createElement('a'); a.href = link.url; a.target = '_blank'; a.rel = 'noopener'; a.textContent = '트레쥴에서 다른 여행 코스 보기'; p.appendChild(a);
      (box.querySelector('.mae-wrap') ?? box).appendChild(p);
      return { html: box.innerHTML, removed, added: 0 };
    }
    const root = box.querySelector('.mae-wrap') ?? box;
    const firstP = [...root.querySelectorAll('p')].find((p) => (p.textContent || '').trim().length > 20);
    const top = btn(`📍 이 글의 동선을 지도로 보기 → 트레쥴 ${link.courseName} 코스`, true);
    if (firstP) firstP.insertAdjacentElement('afterend', top); else root.prepend(top);
    const bottom = btn('트레쥴에서 이 코스를 내 일정으로 담아 날짜만 바꿔 쓰세요', false);
    const faqH = [...root.querySelectorAll('h2')].find((h) => /자주 묻는|FAQ/.test(h.textContent || ''));
    const anchor = faqH ? (faqH.closest('.section-hdr') ?? faqH) : root.querySelector('.related-posts, .related-wrap');
    if (anchor) anchor.insertAdjacentElement('beforebegin', bottom); else root.appendChild(bottom);
    return { html: box.innerHTML, removed, added: 2 };
  }, { rawHtml: html, link });
}

async function main() {
  console.log(`\n트레쥴 버튼 소급 적용 — 모드: ${isDry ? 'DRY-RUN (미리보기만, 저장 안 함)' : '⚠️  APPLY (실제 저장)'} / 최대 ${limit}건${onlyPostId ? ` / post=${onlyPostId}` : ''}${fixNonTable ? ' / 표 밖 지역 링크도 /course/all 로' : ''}\n`);
  const blogName = config.tistory?.blogName;
  if (!blogName) { console.error('❌ TISTORY_BLOG_NAME 미설정'); process.exit(1); }

  let posts = db.prepare(`SELECT id, keyword, post_url FROM blog_posts WHERE status = 'published' AND post_url IS NOT NULL ORDER BY published_at DESC`).all()
    .map((p) => ({ ...p, postId: p.post_url?.match(/\/(\d+)\/?$/)?.[1], course: courseForKeyword(p.keyword ?? '') }))
    .filter((p) => p.postId && (p.course || fixNonTable));
  if (onlyPostId) posts = posts.filter((p) => p.postId === String(onlyPostId));
  const done = isDry ? new Set() : await loadDone();
  posts = posts.filter((p) => !done.has(p.postId)).slice(0, limit);
  if (!posts.length) { console.log('처리할 글이 없습니다.'); return; }
  console.log(`대상: ${posts.length}건\n`);
  if (!isDry) await fs.mkdir(BACKUP_DIR, { recursive: true });

  const browser = await launchBrowser(!isHeaded);
  const context = await createTistoryContext(browser);
  if (!context) { console.error('❌ Tistory 로그인 세션 없음 — npm run blog:login 먼저 실행하세요.'); await browser.close(); process.exit(1); }
  const page = await context.newPage();
  if (!(await isLoggedIn(page))) { console.error('❌ 세션 만료됨 — npm run blog:login 다시 실행하세요.'); await browser.close(); process.exit(1); }

  let changed = 0; const failures = [];
  for (const post of posts) {
    const { postId } = post;
    try {
      if (!(await isLoggedIn(page))) { console.error(`\n❌ 세션 만료(postId=${postId}) — 로그인 후 재실행하세요.`); break; }
      const tl = traduleLink(post.course?.region ?? null, postId);
      const link = { url: tl.url, isAll: tl.isAll, courseName: tl.course ? `${tl.course.region} ${tl.course.label}` : '' };
      await page.goto(`https://${blogName}.tistory.com/manage/post/${postId}/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await page.waitForSelector('#post-title-inp, input[name="title"]', { timeout: 20000 });
      const original = await getCurrentContent(page);
      if (original == null) { failures.push({ postId, reason: '본문 읽기 실패' }); await sleep(REQUEST_DELAY_MS); continue; }
      const { html: updated, removed, added } = await applyButtons(page, original, link);
      console.log(`${isDry ? '🔍' : '✏️ '} [${postId}] "${post.keyword}" — 기존 링크 ${removed}개 제거 · 버튼 ${added}개 추가 → ${link.url}`);
      if (isDry) { changed++; await sleep(REQUEST_DELAY_MS); continue; }
      const backupPath = path.join(BACKUP_DIR, `${postId}.html`);
      try { await fs.writeFile(backupPath, original, 'utf8'); } catch (e) { failures.push({ postId, reason: `백업 실패: ${e.message}` }); continue; }
      if (!(await setContent(page, updated))) { failures.push({ postId, reason: '본문 교체 실패' }); continue; }
      // visibility 유지하며 저장
      let saved = false;
      await page.route('**/manage/post.json', async (route) => {
        let data = {};
        try { data = JSON.parse(route.request().postData() ?? '{}'); } catch { /* 유지 */ }
        data.visibility = 20;
        try {
          const resp = await route.fetch({ postData: JSON.stringify(data) });
          saved = true;
          await route.fulfill({ response: resp });
        } catch {
          await route.continue({ postData: JSON.stringify(data) });
        }
      });

      await page.waitForTimeout(1500);
      let sidebarOpened = false;
      for (const sel of ['button:has-text("완료")', 'button:has-text("발행")', '[role="button"]:has-text("발행")']) {
        try {
          const el = await page.$(sel);
          if (!el || !(await el.isVisible().catch(() => false))) continue;
          await el.click({ timeout: 3000 });
          sidebarOpened = true;
          break;
        } catch { /* 다음 시도 */ }
      }
      if (sidebarOpened) {
        await page.waitForTimeout(1500);
        for (const sel of ['button:has-text("공개 발행")', 'button:has-text("발행")', 'button:has-text("저장")']) {
          try { await page.click(sel, { timeout: 5000 }); break; } catch { /* 다음 시도 */ }
        }
        await page.waitForTimeout(2000);
      }
      await page.unroute('**/manage/post.json');

      if (!sidebarOpened || !saved) {
        console.log(`⚠️  [${postId}] 저장 확인 안 됨 (sidebar=${sidebarOpened}, apiSaved=${saved}) — 브라우저로 직접 확인 필요`);
        failures.push({ postId, reason: '저장 확인 안 됨' });
        await sleep(REQUEST_DELAY_MS);
        continue;
      }

      console.log(`✅ [${postId}] 저장 완료 — 백업: ${backupPath}`);
      changed++; done.add(postId); await saveDone(done);
    } catch (err) {
      console.log(`❌ [${postId}] 처리 실패: ${err.message}`);
      logger.error(`[backfill-tradule-links] postId=${postId} 처리 실패`, { message: err.message });
      failures.push({ postId, reason: err.message });
    }
    await sleep(REQUEST_DELAY_MS);
  }
  await browser.close();
  console.log(`\n대상 ${posts.length}건 / 처리 ${changed}건 / 실패 ${failures.length}건`);
  for (const f of failures) console.log(`  - [${f.postId}] ${f.reason}`);
  if (isDry) console.log('\n미리보기입니다. 실제 저장: node scripts/backfill-tradule-links.js --apply --post <글번호>  (1건 먼저 확인 권장)');
}

main().catch((err) => { console.error('치명적 오류:', err); process.exit(1); });
