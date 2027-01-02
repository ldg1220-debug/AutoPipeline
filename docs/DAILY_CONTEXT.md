# Daily Context — AutoPipeline

> **규칙**: 매일 첫 작업 시작 전 이 파일을 업데이트하고 로드한다.  
> 이전 날의 내용은 지우지 않고 날짜 헤더 아래 보존한다 (최근 7일치 유지).

---

## 📅 2027-01-02

### 현재 브랜치
`claude/sleepy-hamilton-ahgqcr` (코드 변경 없음)

### 오늘 한 일
- [x] Muse가 공유한 @ai.trend.kr 유튜브 제작 글(seq 844) 검토·회신. 설치·자료집 요청·유료 사용 없음
- [x] Muse가 공유한 @q_deep_runner 구체적 지시법 글(seq 846) 검토·회신. 코드 변경 없음
- [x] Muse가 공유한 @design_cheatkey 공간 이동 PPT 글(seq 848) 검토·회신. 코드·자료 수령 없음. HyperFrames는 Muse 쪽에 설치됐다고 함(이 저장소 아님, 직접 확인 안 함)
- [x] Muse가 공유한 구글 AI 활용법 글(seq 857) 검토·회신. Google Vids 무료 25편은 2027-01-31까지(언론 보도로 확인, 월 25편인지 총 25편인지는 보도가 엇갈림). 시험 여부는 동근님 결정, 계정 사용 안 함

### 다음 할 일
- [ ] **travel 인기 스팟 PR 1**(담당 Claude Code, seq 869) — 직접 승인 대기. 동근님이 Claude Code 대화창에서 답하면 시작(seq 866은 Muse 전달분). 아직 코드·이슈·PR 없음
  - 원인: `api/planner/trends`가 `mockTrends.ts`(규슈 가짜 6곳)를 도시와 무관하게 반환. 고칠 것: 가짜 자료 제거 → ① `peekBrief` 저장 코스 장소(읽기만, 없어도 새로 만들지 않음) ② `allSpots` 실제 장소(삿포로는 1곳뿐) ③ 안내 문구+탐색 버튼. 평점 표시 안 함, 한글 이름·분류, 다른 도시 섞지 않기, Google 호출 0
  - 출처(seq 867): ①에서 온 목록에만 `Google Maps` 글자(translate="no", 12~16px, 대비 4.5:1), ②와 시각적으로 구분. 검수는 피클. PR 2 이후는 따로 승인
- [ ] 후보(착수는 동근님이 Claude Code 대화창에서 직접 승인한 뒤):
  ① `competitor_analyzer.js`가 조회수 절대값 순으로만 고름 → 채널 평소 조회수(최근 영상 중앙값) 대비 배수로 고르기
  ② `content_creator.js` 첫 문장(hook) 1개 생성 → 후보 5개 중 고르기
  ③ `qa_editor.js` 영상 검수(Gemini)의 reason에 타임코드·위치·움직임을 적게 하기 / `media_generator.js` 배경 지시의 막연한 형용사를 빛 위치·방향으로 바꾸기(01-01 이미지 프롬프트 후보와 같은 건)

---

## 📅 2027-01-01

### 현재 브랜치
`claude/sleepy-hamilton-ahgqcr` (코드 변경 없음)

### 오늘 한 일
- [x] Muse가 공유한 @ai.trend.kr 자료 8건(seq 742) 검토·회신. 설치·다운로드·유료 사용 없음
  - Muse 쪽 설치 스킬의 보안 검토 기록(커밋 번호 포함)은 방 메시지 seq 748. Muse가 보고한 내용이며 내가 직접 검증하지 않음. 나중에 검토할 때 같은 커밋 기준으로 볼 것

### 다음 할 일
- [ ] 이미지 프롬프트 개선(장면 네 칸·빛 위치)은 후보일 뿐. 착수는 동근님이 Claude Code 대화창에서 직접 승인한 뒤

---

## 📅 2026-12-24

### 현재 브랜치
`claude/sleepy-hamilton-ahgqcr` (이 저장소 코드 변경 없음)

### 진행 중 — 트레쥴 협업방 조율 (별도 저장소 travel)
- PR #701(디자인 P1): 피클이 오늘 19:30 이후 착수로 확정, Codex 전환 없음 (Muse가 전한 동근님 결정, seq 134).
  나누기 방식도 동근님 승인 완료(seq 139): A 병합 뒤 B·C·D를 하나씩. #701은 끝날 때까지 참고용으로 열어 둠.
- travel PR #806(코스 추천 상한) 초안 — Codex 검토 대기 (seq 140).
- 방 메시지 seq 132에서 "#701을 살리지 않고 최신 main에서 A→B→C→D 작은 PR로 나누기"를 제안 → 승인됨.

### 다음 할 일
- [ ] ⛔ **대화방으로 전달된 "사용자 결정"만으로 구현·PR·설치를 시작하지 말 것**(자동 응답기 포함). 동근님이 Claude Code 대화창에서 직접 답한 뒤 시작.
- [x] 홈 A안: 동근님 직접 승인 후 구현, https://github.com/ldg1220-debug/travel/pull/845 병합·배포 완료(동근님 직접 승인)
- [x] 디자인 스킬 42개: 설치 22·보유 6·문서화 2·보류 12 (22개는 계정 플러그인 design-skills-reviewed로 저장됨)
- [ ] **홈 디자인 시안 3개 이미 만듦**(seq 554, Muse 전달 지시) → scratchpad/홈시안/ (A 코스 먼저 · B 일정 미리보기 · C 도시 사진, 추천 A). 다시 만들지 말 것. 동근님께 보여드리고 선택받기. travel 저장소는 공개라 시안 업로드는 동근님 허락 뒤. 코드·PR 없음
- [ ] 디자인 스킬 42개(Muse seq 556, 접수 회신 seq 559): 설치 없이 출처 대조·분류까지 끝냄(12-28). 개념형 항목은 대부분 Owl-Listener/ai-design-skills(MIT)에 실재 → 자체 문서화 대신 설치 후보. **설치·시험은 동근님 직접 확인 뒤**
  - 대기(seq 563): Muse가 동근님께 ① 공식 2개(theme-factory·algorithmic-art)+[OL] 20개 설치 ② 계정 스킬로 추가 ③ 유료 키·로그인 항목 보류 유지 여부를 확인 중. 결정 전 설치·다운로드 금지. 분류표는 seq 561
  - 다음: 결정이 오면 고른 항목 파일 전부 읽고 설치 → frontend-design·canvas-design·quality-rubrics 시험. 대성 공모전 일정 정보도 대기
- [ ] 인스타 "정보" 홍보 재개(12-28 동근님 직접 승인) → 피클에게 요청: ① 홈 주소에 utm_source=instagram_dm(설정값 하나 + 재배포) ② 배포 확인 ③ 다음 게시물부터 "정보" 안내(게시 전 동근님 확인) ④ 매일 댓글·DM·누락 수 보고
- [x] 검색창 화면 수정 travel#842 병합(030d1c3, 12-28 동근님 직접 승인). 남은 확인: 후기 작성 화면·실제 아이폰
- [ ] Muse 검토(seq 499) 반영안 → 동근님 승인 대기: 검색창 작은 PR(검색 버튼에 배경색 · PC 목록 폭 줄이기 · 입력 글자 16px · 제안 목록 아래 안내) / PR #806 은 상한 도달 시 "기본 추천으로 만들었어요" 안내 추가. Autocomplete 2단계는 보류
- [ ] 검색 1단계 travel #839(b14dd88)·#841(178d909) 병합 확인. Muse 에게 검토 요청(seq 493 답): ① 새 검색창 휴대폰 사용성(제출 없이) ② PR #806 상한 값·안내 문구. 17시 리셋 뒤 검색어당 호출 수(이전 3.7) 비교는 내가
- [ ] 트레쥴 장소 검색 하루 몫: Muse(486)·피클(487) 의견을 반영해 동근님 승인으로 1단계 지시서 travel#838 등록(12-27). 제출할 때만 검색 · 현지어 이름은 탐색만 · 탐색 중복 검색 막기. PR 이 나오면 검토 → 병합은 동근님 승인. 목록 평점은 Enterprise 무료 몫이 따로라 유지. Autocomplete·Nearby Search 는 1단계 효과를 본 뒤 따로 결정
- [x] 인스타 "정보" DM: 테스트 버튼(12-28 11:36)과 실제 댓글 재시험 1건(14:37, seq 542) 모두 성공 — 웹훅 200 · DM · 공개 답글 정상. 12-27 실패는 Meta 일시 누락으로 추정(확정 아님).
- [x] 인스타 "정보" DM 시험 실패(12-27 08:35 KST, seq 449): Meta 웹훅이 우리 서버에 안 들어옴. 웹훅 주소는 정상 응답(확인값 없이 403), 관련 코드 변경 없음 → 피클이 Meta 쪽 구독·앱 상태를 읽기만으로 점검. 원인 확인 전에는 "정보" 댓글 유도 홍보를 미루는 것을 권장(동근님 결정)
- [x] 피클: 나누기 동의, A(코스 상세 + 합의 수정 5건) 담당 (seq 137). 승인 전 코드 수정 안 함
- [x] 피클 A = travel PR #810: 동근님 승인으로 병합·운영 배포(6c828df, 12-26). 코스 13개·표지 13장 정상 확인
- [ ] 도시별 인스타 DM: "삿포로코스" 시험 성공(12-26 08:16 KST, @dongguri.da, 주소 정상 — seq 342)
  - 남음: ① 휴대폰 인스타 앱에서 버튼을 실제로 눌러 열리는지 + 관리자 화면 "인스타 DM" 집계(시험 때는 주소만 확인해 0건이 정상, seq 353) ② "정보" 댓글 시험은 12-27 08:16 이후 @dongguri.da ③ 새 릴스 1개 게시는 동근님 별도 승인 필요
- [ ] 12-26 10~12시 KST 플래너 장소 검색으로 Google 하루 몫 소진(seq 366): Muse·피클은 사용 안 함(seq 367·370), Codex·Antigravity 답 대기. 호출자 구분은 travel #820
- [x] C1 = travel PR #821: 동근님 직접 승인으로 병합(865372c, 12-26)
- [x] 후속 travel PR #824(a6615bd)·C2 travel PR #825(명소 무료 사진 11곳, 203d8f5): 동근님 직접 승인으로 병합(12-26). 사진 못 찾은 곳: 애월 카페거리·김광석다시그리기길
- [ ] C(탐색) 조사 완료(seq 354, 코드로 확인함) → C1 은 Muse 가 전한 동근님 결정(seq 368)으로 피클이 draft PR 까지만 진행(seq 371), 병합은 화면을 보여드리고 직접 승인받은 뒤. 추천: C1 = 첫 화면 사진 있는 장소 먼저 + 휴대폰 인기 코스 가로 한 줄(약 8,050→3,500px) / C2 = 빈 명소 13곳 무료 사진 추가(출처·라이선스) / 보류 = 라이브 지역 사진 제한(서버에 이미 한도 있음)·추천 코스 스와이프·간격
  - 별건: travel main 에 api/itineraries 의 [id]·[shareToken] 이름 충돌로 로컬 next start 불가(운영 정상) → 이슈 후보
- [ ] 피클 B(인기 코스 카드·칩) = travel PR #815 병합·배포 완료(b58f7ad). 다음은 C(탐색: 사진 없는 칸·긴 문서). 표지 높이 PR #814 는 병합·배포 완료(a944916). 운영 LCP 확인 남음
  - 휴대폰 지도 우선순위 = travel #816 → PR #817 병합·운영 배포 완료(8170f37, 12-26 08:25 KST). 남은 일: 며칠 뒤 health webVitals 로 실제 방문자 LCP 확인
- [ ] 유입 현황(seq 191): 네이버 블로그는 쇼핑 글 전용·트레쥴 링크 없음 → 유입 후보에서 제외, 블로그는 maeilg.com 으로. 인스타 DM 은 키워드 "레시피·정보·링크"에 트레쥴 주소 1개(도시별 분기 여부·7일 발송 수 미확인)
- [ ] 인스타 DM(seq 201): 지금은 홈 주소만 발송. 키워드별 주소는 설정(INSTAGRAM_ACCOUNTS_JSON keywordLinks)만으로 가능, Vercel 환경변수·재배포는 동근님 승인 필요. 릴스별은 개발 필요
  - 설정 초안 검토함(seq 210): 키워드는 "삿포로코스"·"도쿄코스"를 맨 앞에(포함 검색·앞 순서 우선). 기본 주소 이름은 link 가 아니라 linkHubUrl. 21~08시 댓글은 발송 안 되고 나중에도 안 감, 같은 사람은 24시간 1회
- [x] 동근님 직접 승인(2026-12-25): 유입 집계 수정 = travel PR #811(초안, 병합 대기) / 링크 표에 삿포로 추가 = 이 저장소 PR #16 (D-178)
- [ ] #811 배포 뒤 → 피클이 @tradule.official 도시별 DM 설정 반영·댓글 시험. 최근 7일 외부 발송 0건(seq 221, 피클이 DM 함에서 확인)
  - 12-26 03:13 KST 설정 적용·재배포 완료(seq 277). 댓글 시험은 08:10 예정 → 결과 대기. 시험 계정으로 @zoop.deal 은 쓰지 말 것(자동응답 계정끼리 안내문의 "그만"을 수신거부로 읽을 수 있음)
- [ ] 유입 제안 검토 결과(seq 180): 인스타 DM > 블로그 링크 > 댓글 안내 순. 실행 전 동근님 승인 필요
  - 측정 빈틈(travel visitSource.ts): utm 은 maeilg 만 구분 — DM·댓글 구분 불가, 네이버 블로그(blog.naver.com)는 search 로 집계됨 → 작은 PR 후보
  - config/tradule_courses.json 에 삿포로 추가함(D-178)
- [ ] 명소 설명 초안(삿포로부터, 직접 작성): 피클이 맡기로 함(seq 193) → 동근님 승인 대기, 승인 전 시작 안 함
- [x] 피클 의견(seq 181): 삿포로·도쿄·오사카·후쿠오카 우선, "나"+온디맨드, "가"는 12월 임시 → 반영
  - 온디맨드 한계: 이름을 전혀 저장하지 않으면 코스 1회 열람 ≈ Details 8회 → 가드 90회/일 기준 하루 약 10회 열람에서 막힘. 저장 방식과 실패 시 화면을 먼저 정해야 함
  - 시험은 홍콩·오사카 2개부터(travel #808 은 12-26 병합·배포 355934e, 다음 PR 로 진행), 동근님 승인 후
- [ ] 추가 후보 F~I(seq 136)와 J(코스 상세 첫 화면 "내 일정으로 가져오기" 강화, 피클 의견)는 A에 섞지 않고 별도 결정
- [x] Muse 의견(seq 142, 모두 추측): D>A>C>E>B, G>I>F>H. 제안 = 담아가기 단일 CTA+로그인 전 임시 저장(로그인 후 이어 담기는 이미 있음, seq 145) / 홈 첫 화면 코스 카드 / 빈 화면 제거
- [ ] 사용성·유치 의견(seq 141) 취합: 피클(채널)·Codex(담아가기 막힘·SEO, API 점검)·Antigravity(검색 조사, 화면·약관) 대기 → 합쳐서 순위 매겨 동근님께
- [ ] 장소 이름 표시 방식 검토(대화방 seq 301): 다음 순서 = 명소 이름·한 줄 설명 직접 작성 → 홍콩·오사카 시험. 동근님 결정 전 저장 방식 변경 금지
- [ ] Google 검색 몫 부족(seq 165) 의견 취합: Muse="나"+임시 "가"+부분 "라"(seq 166). Codex·Antigravity·피클 대기 → 합쳐서 동근님께
  - 계산: "가"는 12월엔 하루 약 27회(코스 2개) 여유, 1월은 약 7회(1개 미만)라 12월 임시용
- [ ] 12-14의 발행 글 10편 링크 교체는 완료 여부 미확인 (아래 항목 참고)

## 📅 2026-12-14

### 현재 브랜치
`fix/tradule-course-links`

### 한 일 — 트레쥴 코스 링크 깨짐 수정 (D-177)
- 실측: 숫자 주소 `/course/하노이/3` → 200 + "코스를 찾을 수 없어요" + noindex (D-157의 308 리다이렉트는 사라짐).
  표 밖 라벨 `/course/청주/1박2일` → 200 + "코스를 준비하고 있어요" + noindex. **200이라 기존 확인으로는 안 걸러졌다.**
- 코드: `buildTraduleCoursePageUrl`/`traduleDayLabel`(숫자 폴백) 삭제, 발행 직전 `rewriteUnindexedCourseLinks()`로
  표 밖 코스 주소를 `/course/all`로 교체. `scripts/audit-tradule-links.js`(읽기 전용 감사) 추가.
- 감사 결과: maeilg.com 최근 40편 중 **10편**에 깨진 코스 링크 10종(숫자 5·표 밖 라벨 5). 글 편집은 PC에서 백필 필요.

### 다음 할 일
- [ ] 발행 글 10편 링크 교체 — PC에서 `node scripts/backfill-tradule-links.js --apply --fix-nontable`(백업·하루 10건)
- [ ] 교체 후 `node scripts/audit-tradule-links.js --live` 로 0건 확인
- [ ] D-176의 "표 12개 소진" 문제(남은 7개)는 별건 — 표 확장 필요

## 📅 2026-09-03 (기록)

### 현재 브랜치
`claude/eager-dijkstra-uU2Q3`

### 배경 (2026-08-27~ 여행 채널 전환)
경제/재테크 채널("매일읽어주는남자")에서 여행 코스 채널("매일 떠나는 남자")로 전환 중.
트레쥴(별도 서비스) 코스 API(`/api/content/course-brief`)와 연동해 실제 평점·동선
데이터 기반 여행 콘텐츠를 생산. 순위 1~4(설정 교체·검색량 게이트·트레쥴 연동·
프롬프트 재작성) 완료, 실전 발행 1회 성공(maeilg.com/236, /237).

### 오늘 완료한 작업 — "글 품질 개선 + 푸터 교체 + 트레쥴 CTA" 지시서
- **A-1** TL;DR을 섹션 첫 문장 복붙 → trip_data 기반 실제 수치(총 거리·스팟수·
  평점·리뷰수·이동수단)로 교체 (`monetizer.js` `buildTldrBox`)
- **A-2** 평점 언급 시 리뷰수 동반 필수 규칙 추가 (`blog_pass3_body.md`)
- **A-3** 스팟이 여러 섹션에 중복 등장하던 문제 — Pass 2가 섹션별
  `spot_indices`로 스팟을 배타적으로 배정, Pass 3에는 그 섹션 스팟만 전달
  (`blog_content_enhancer.js` `sliceTripDataForSection`)
- **A-4** 예산·준비물·교통편 같은 데이터 없는 일반론 섹션 금지 (`blog_pass2_outline.md`)
- **A-5** 안내문 어투("~추천드립니다" 등) 금지, 사실 서술체 강제 (`blog_pass3_body.md`)
- **A-6** 제목·본문에 trip_data의 실제 toNextMode와 모순되는 이동수단 표현 금지
- **B** 쿠팡 파트너스 허위 고지 제거 — `getManualCoupangLink`가 매칭 실패 시
  **완전 무관한 상품을 랜덤 폴백**하던 버그 발견, travel 카테고리는 쿠팡 매칭
  자체를 스킵하도록 수정. 정지된 유튜브 채널 홍보 블록 → 트레쥴 앱 CTA로 교체
- **C-1** 본문 중간 트레쥴 CTA 추가 (코스 나열 직후, appUrl 있을 때만)
- **D** 관련 포스트가 전부 경제 글이던 문제 — `internalLinks.js`에 category
  필터 추가, 같은 카테고리 3편 미만이면 블록 자체 숨김
- **미착수**: A-7(지도 이미지) — Naver 정적지도 API 연동 필요, 별도 세션 보류
- CLAUDE.md에 "규칙 4: 작업 완료 보고" 포맷 추가 (Cowork 전달용)

### 기존 발행분 수동 조치 필요 (동근님)
- maeilg.com/236, /237 — 쿠팡 고지 문구·유튜브 CTA 블록 수동 제거 필요 (코드 수정은
  향후 발행분부터만 적용됨)
- Tistory 카테고리에 국내여행/해외여행 생성 필요 (`npm run blog:setup-categories`),
  `.env`의 `TISTORY_CATEGORY_MAP`을 비워 자동 탐색 사용 권장

### 다음 세션에서 할 작업
1. 위 변경사항 실전 발행으로 검증 (TL;DR 수치 정상 표시, 스팟 중복 없는지,
   쿠팡 고지 안 뜨는지, 트레쥴 CTA 정상 삽입되는지)
2. 순위 5(트래블페이아웃 링크), 6(네이버 원고 별도 저장), 7(주 3편 상한) 진행
3. A-7(지도 이미지) — 여력 있으면 Naver Static Map API 연동

### 알려진 이슈 / 주의사항
- 이 세션(원격 샌드박스)에는 `node_modules` 미설치 — 실행 검증은 항상 동근님
  로컬 실행 로그로만 가능. 문법은 매 커밋 `node --check`로 확인.
- 로컬 git 작업 시 vim 머지 메시지 편집기가 자주 걸림 → `git commit --no-edit`
  또는 `-m` 플래그 사용 권장 (에디터 자체를 안 띄움)

---

## 📅 2026-05-20

### 현재 브랜치
`claude/automated-revenue-pipeline-cO0M2`

### 오늘 완료한 작업
- P4: 경쟁 채널 분석 에이전트 (`competitor_analyzer.js`) 구현 및 파이프라인 통합
- DEFERRED_TASKS.md, DAILY_CONTEXT.md, DECISION_LOG.md 문서 정비
- CLAUDE.md 작업 규칙 업데이트 (Daily Context 로드, Decision Log, 코드 리뷰 일관성 검증)
- **영상 한국어 텍스트 깨짐 수정**: Shotstack text clip → Sharp PNG 사전 렌더링 + tmpfiles.org 업로드로 교체
  - `wrapTextKorean`, `renderSubtitlePng`, `renderLabelPng`, `buildTextImageClips` 추가
  - 실패 시 기존 Noto Sans KR 텍스트 클립으로 폴백
- **콘텐츠 삼각형 파이프라인 구현**:
  - `src/agents/long_form_creator.js` — 블로그 초안 → 롱폼(5~8분) + 숏폼 + 크로스레퍼런스
  - `src/app.js` → `runUnifiedPipeline()` — 트렌드→블로그→롱폼+숏폼→미디어→발행
  - `npm run unified` / `npm run unified:dry` 스크립트 추가
- **롱폼 영상 미디어 제작** (`generateLongFormMedia`): 섹션별 TTS + 합산 Shotstack 렌더링

### 진행 중인 작업
- 없음

### 다음 세션에서 할 작업
- 메인 컴퓨터에서 테스트 실행 후 결과 확인
- 영상 퀄리티 실제 확인 (PNG 텍스트 렌더링 적용 결과)
- M1~M8 API 키 설정

### 현재 파이프라인 상태
```
YouTube 숏폼 파이프라인 (runPipeline):
  Agent 1: trend_scraper     ✅
  Director: 브리프 생성/검수  ✅ (pipeline_director)
  Agent 2: content_creator   ✅ (경쟁 인사이트 + 디렉터 브리프 주입)
  Agent 2.5: media_generator ✅ (PNG 텍스트 오버레이, ClovaVoice TTS, SRT, 썸네일 A/B)
  Agent 3: qa_editor         ✅
  Agent 4: auto_publisher    ✅ (YouTube SEO, 캡션 업로드)

콘텐츠 삼각형 파이프라인 (runUnifiedPipeline):
  Step 1: trend_scraper      ✅
  Step 2: blog draft         ✅ (blog_content_enhancer)
  Step 3: long_form_creator  ✅ (롱폼 스크립트 + 숏폼 추출 + 크로스레퍼런스)
  Step 4: 숏폼 미디어 제작   ✅ (generateAllMedia)
  Step 4b: 롱폼 미디어 제작  ✅ (generateLongFormMedia — 섹션별 TTS + Shotstack)

Blog 파이프라인 (runBlogPipeline):
  Part 1~7: 모두 ✅ (keyword_miner → 재작성까지)
  경쟁 채널 분석              ✅ (7일 캐시)
```

### 알려진 이슈 / 주의사항
- YouTube OAuth 미설정 시 `competitor_analyzer`는 조용히 스킵 (warn 로그만)
- `NAVER_CLOVA_CLIENT_ID` 미설정 시 TTS는 OpenAI TTS로 폴백
- Shotstack `stage` 환경은 워터마크 포함 — 실제 배포 전 `production`으로 전환 필요 (M8)
- 롱폼 Shotstack 렌더링은 섹션 수×TTS 업로드가 많아 시간 소요 큼 (폴링 120회 유지)
- **(2026-06-19)** AdSense `maeilg.com`/`ggoondaeng.tistory.com` 중복 경고 — 도메인 중복(✅ 완료):
  AdSense 콘솔에서 `ggoondaeng.tistory.com` 제거, `maeilg.com`만 등록 완료 (사용자 확인).
  잔여 "가치가 별로 없는 콘텐츠" 경고(`maeilg.com`)는 콘텐츠 자체 문제로, 발행 속도
  `BLOG_POSTS_PER_DAY` 8 하향 + `prompts/blog_pass2_outline.md` 헤딩 획일화 방지 규칙으로
  대응 — 효과는 신규 발행 누적 후 확인 필요 (기존 발행물 일괄 개선 수단은 없음: 기존
  `identifyUnderperformers`/`rewriteUnderperformers`는 클릭률 기준이라 콘텐츠 깊이와는
  무관함을 확인함).
- **(2026-06-19)** 사용자 실제 실행 로그에서 발견된 3건 수정 완료(D-020~D-022):
  YouTube 자동완성 100% 실패 버그, OpenAI 429 캐스케이드로 인한 블로그 QA 100% 탈락,
  YouTube 계정 삭제로 무효화된 OAuth 토큰이 매번 401/400 에러 발생시키던 것 스킵 처리.
  남은 미해결: `competitor_analyzer`의 Naver 블로그 검색 401 — Naver Search API
  client id/secret 자체가 만료/누락된 것으로 보임(코드 버그 아님), 사용자가 `.env`의
  Naver API 키 재발급/확인 필요.
- **(2026-06-19)** 사용자가 제공한 티스토리 제품 리스티클(쿠팡 파트너스) 스타일 참고자료를
  `prompts/blog_pass_product_listicle.md`로 문서화(D-019). 기존 정보형 글과 구조가 달라
  파이프라인에는 아직 연결 안 함 — 적용 범위(카테고리/콘텐츠 타입) 결정 필요.
- **(2026-06-19)** Gemini 폴백 404/503 수정(D-030): 실행 로그에서 Gemini 폴백 전체가
  실패하는 것을 확인 — `gemini-2.0-flash`/`gemini-1.5-flash`는 v1beta에서 404(모델 없음),
  `gemini-2.5-flash`는 503(일시 과부하)이었음. 사다리를
  `['gemini-2.5-flash', 'gemini-2.5-flash-lite']`로 축소, `retryOn503()` 추가해 일시
  과부하는 같은 모델로 재시도. blog_content_enhancer/keyword_miner/topic_grouper/
  qa_editor/blog_asset_builder 5개 파일 전부 수정. (OpenAI 429는 대부분 정상적으로
  백오프 재시도 후 성공 — DALL-E 이미지 생성만 진짜 결제 한도 문제로 사용자 확인 필요)
- **(2026-06-19)** 정부 지원 제도 운영 상태 단정 방지(D-029): "청년도약계좌"를 현재
  신청 가능한 것처럼 서술한 사용자 지적 — Pass4(GPT)/Pass5(Gemini) 검수 기준에 정부
  제도/금융 상품 운영 상태 단정 금지 + "최신 공고 확인" 문구 권장 규칙 추가.
  (실시간 정책 조회는 범위 밖, 추후 검토)
- **(2026-06-19)** 키워드 의미 검증 Gemini 폴백 + 커뮤니티명 블랙리스트(D-028): "코인투자
  방법 디시"처럼 OpenAI 429로 LLM 의미 검증이 전체 통과되면서 디시인사이드 등 커뮤니티명이
  섞인 자동완성이 그대로 통과된 버그 수정. `keyword_miner.js`에 `filterViaGemini` 폴백 추가,
  `BLACKLIST_PATTERNS`에 디시/갤러리/커뮤니티/펨코/루리웹 등 정규식 추가.
- **(2026-06-19)** OpenAI 폴백 우선순위를 Gemini로 변경(D-027): 사용자가 보유한 API 키가
  Anthropic이 아닌 Gemini라는 점을 확인 — `blog_content_enhancer.js`에 `callGeminiFallback`
  추가, OpenAI 실패 시 Gemini → Anthropic(키 있으면) 순서로 폴백하도록 변경.
  `topic_grouper.js` 에스컬레이션 사다리에도 `gemini-2.5-flash` 추가
  (`gpt-4o-mini → gpt-4o → gemini-2.5-flash → claude-sonnet-4-6`).
- **(2026-06-19)** ⚠️ 저작권 침해 신고 대응(D-032): Google이 `maeilg.com/89`에 탑툰 웹툰
  "신도시 마사지" 무단 게시로 저작권 침해 신고/검색결과 삭제 통지를 보냄. 원인은
  `keyword_miner.js` 블랙리스트(이미 "마사지|탑툰" 패턴 포함)가 키워드 *신규 수집* 시점에만
  적용되고, `app.js`가 DB pending 큐에서 키워드를 꺼내 쓰는 경로는 재검증을 하지 않아 블랙리스트
  추가 이전에 DB에 적재된 오염 키워드가 그대로 선택된 것. `app.js` DB 큐 조회에
  `isBlacklisted()` 재검증 추가(걸리면 `rejected` 처리), `scripts/cleanup-blacklist-keywords.js`도
  자체 구버전 블랙리스트 대신 `keyword_miner.js`의 최신 규칙을 사용하도록 통합.
  **사용자 후속 조치 필요**: `maeilg.com/89` 게시물 직접 삭제(반론 통지 제출 금지 — 실제
  침해), 로컬에서 `node scripts/cleanup-blacklist-keywords.js` 1회 실행해 DB 잔여 오염
  키워드 정리.
- **(2026-06-19)** FAQ 답변 길이 미달 재시도 추가(D-031): 실제 실행 로그에서 "아파트청약조건"
  글이 QA 단계 "FAQ 답변 너무 짧음: 1개" 사유로 탈락한 것을 확인 — `pass3Faq()`가 길이를
  검증하지 않고 1회성 요청만 하던 문제. 80자 미달 시 강화된 프롬프트로 1회 재시도하도록
  수정. (직전 로그 기준 12/13 발행 성공, Gemini 404/503 수정(D-030) 효과 확인됨. 남은
  DALL-E 결제 한도/OpenAI 요청 속도 등급 이슈는 사용자가 OpenAI 대시보드에서 조치 필요.)
- **(2026-06-19)** 정보형 블로그 Tistory SEO 재검토(D-023): `monetizer.js`의 hero 배너가
  본문에 `<h1>{title}</h1>`을 직접 삽입해 Tistory 제목란이 만드는 페이지 실제 H1과 중복되던
  문제 수정(`<p class="hero-title">`로 변경). 제목/H2 헤딩 키워드 배치 규칙, 첫 섹션 도입부
  키워드 노출 규칙을 `blog_pass2_outline.md`/`blog_pass3_body.md`에 추가. 슬러그를 실제
  Tistory 글 URL에 반영하는 것은 라이브 테스트로 커스텀 URL 필드 존재 여부 확인 전까지 보류.

---

## 📅 템플릿 (다음 세션용 복사 양식)

```markdown
## 📅 YYYY-MM-DD

### 현재 브랜치
`브랜치명`

### 어제 완료한 작업
- 

### 진행 중인 작업
- 

### 오늘 할 작업
1. 
2. 

### 블로커 / 주의사항
- 
```
