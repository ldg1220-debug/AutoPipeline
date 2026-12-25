// node --test test/traduleCourseLinks.test.js  (npm run test:tradule)
// D-177: 본문에 숫자 일수(/course/하노이/3)·표 밖 라벨(/course/청주/1박2일) 코스 주소가 남지 않는지 검증한다.
// 트레쥴은 그런 주소에 200 + "코스를 찾을 수 없어요/준비하고 있어요" + noindex 로 답한다(2026-12-14 실측).
// 네트워크·DB·브라우저 미사용 — 표(config/tradule_courses.json)만 읽는다.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  loadCourseTable, traduleLink, coursePath, findUnindexedCourseLinks, rewriteUnindexedCourseLinks,
} from '../src/utils/traduleCourses.js';

const enc = encodeURIComponent;
const courseUrl = (region, label) => `https://www.tradule.co.kr${coursePath(region, label)}`;

test('표에 있는 지역: 라벨 코스 주소로 링크한다', () => {
  const link = traduleLink('하노이', '하노이-3박4일');
  assert.equal(link.isAll, false);
  assert.equal(link.course.label, '3박4일');
  assert.ok(link.url.startsWith(`${courseUrl('하노이', '3박4일')}?`), link.url);
  assert.match(link.url, /utm_source=maeilg&utm_medium=blog&utm_campaign=/);
});

test('표에 없는 지역: /course/all 로 링크한다', () => {
  for (const region of ['청주', '나고야', '마카오', '푸꾸옥', null]) {
    const link = traduleLink(region, 'slug');
    assert.equal(link.isAll, true, String(region));
    assert.ok(link.url.startsWith('https://www.tradule.co.kr/course/all?'), link.url);
  }
});

test('표 13개 조합은 모두 라벨 코스 주소가 되고, 그 주소는 검사에서 걸리지 않는다', () => {
  const regions = ['도쿄', '오사카', '후쿠오카', '삿포로', '타이베이', '홍콩', '다낭', '방콕', '세부', '하노이', '제주', '경주', '부산'];
  assert.deepEqual(new Set(loadCourseTable().courses.map((c) => c.region)), new Set(regions));
  for (const region of regions) {
    const link = traduleLink(region, 'slug');
    assert.equal(link.isAll, false, region);
    assert.ok(link.url.startsWith(`https://www.tradule.co.kr${coursePath(link.course.region, link.course.label)}?`), link.url);
    assert.equal(findUnindexedCourseLinks(`<a href="${link.url}">x</a>`).length, 0, region);
  }
});

test('깨진 코스 주소 찾기: 숫자 일수·표 밖 라벨만 걸러진다', () => {
  const html = [
    `<a href="${courseUrl('하노이', '3')}?utm_source=maeilg">숫자</a>`,              // 숫자 일수
    `<a href="${courseUrl('청주', '1박2일')}?utm_source=maeilg">표 밖</a>`,          // 표 밖 지역
    `<a href="${courseUrl('오사카', '2박3일')}?utm_source=maeilg">정상</a>`,          // 표 안
    `<a href="https://www.tradule.co.kr/course/all?utm_source=maeilg">모음</a>`,   // 정상
    `<a href="https://www.tradule.co.kr/course/${enc('도쿄')}">허브</a>`,            // 지역 허브 — 건드리지 않음
  ].join('\n');
  const found = findUnindexedCourseLinks(html);
  assert.equal(found.length, 2);
  assert.deepEqual(new Set(found.map((f) => f.kind)), new Set(['numeric', 'unlisted']));
  assert.deepEqual(new Set(found.map((f) => `${f.region}/${f.label}`)), new Set(['하노이/3', '청주/1박2일']));
});

test('깨진 코스 주소 바꾸기: /course/all 로, utm·앵커 텍스트는 그대로', () => {
  const numeric = `${courseUrl('하노이', '3')}?utm_source=maeilg&utm_medium=blog&utm_campaign=${enc('하노이-2박3일')}`;
  const html = `<div class="tradule-cta"><a class="tradule-btn" href="${numeric}">📍 이 글의 동선을 지도로 보기</a></div>`;
  const { html: out, rewrites } = rewriteUnindexedCourseLinks(html);
  assert.equal(rewrites.length, 1);
  assert.equal(rewrites[0].kind, 'numeric');
  assert.ok(out.includes(`https://www.tradule.co.kr/course/all?utm_source=maeilg&utm_medium=blog&utm_campaign=${enc('하노이-2박3일')}`), out);
  assert.ok(!out.includes('/course/%ED%95%98%EB%85%B8%EC%9D%B4/3'), out);
  assert.ok(out.includes('📍 이 글의 동선을 지도로 보기'), '앵커 텍스트는 유지');
});

test('HTML 이스케이프(&amp;)된 utm 도 그대로 보존한다', () => {
  const html = `<a href="${courseUrl('평창', '1박2일')}?utm_source=maeilg&amp;utm_medium=blog&amp;utm_campaign=${enc('평창-1박2일')}">평창</a>`;
  const { html: out, rewrites } = rewriteUnindexedCourseLinks(html);
  assert.equal(rewrites.length, 1);
  assert.ok(out.includes('course/all?utm_source=maeilg&amp;utm_medium=blog&amp;utm_campaign='), out);
});

test('정상 주소는 한 글자도 바뀌지 않는다', () => {
  const html = [
    `<a href="${courseUrl('도쿄', '2박3일')}?utm_source=maeilg&utm_medium=blog&utm_campaign=x">도쿄</a>`,
    '<a href="https://www.tradule.co.kr/course/all?utm_source=maeilg">모음</a>',
    '<a href="https://maeilg.com/286">내부 링크</a>',
  ].join('\n');
  const { html: out, rewrites } = rewriteUnindexedCourseLinks(html);
  assert.equal(rewrites.length, 0);
  assert.equal(out, html);
});

test('두 번 돌려도 더 바뀌는 것이 없다(멱등)', () => {
  const html = `<a href="${courseUrl('하노이', '3')}?utm_source=maeilg">a</a><a href="${courseUrl('나고야', '3박4일')}">b</a>`;
  const once = rewriteUnindexedCourseLinks(html);
  const twice = rewriteUnindexedCourseLinks(once.html);
  assert.equal(twice.rewrites.length, 0);
  assert.equal(twice.html, once.html);
  assert.equal(findUnindexedCourseLinks(once.html).length, 0);
});
