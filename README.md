# 사기 전에 AI 추천 신뢰도 체크기

> **"AI가 추천해 줬는데, 믿고 사도 될까?"**
> GenRank.com API v2의 한국어 인덱스 데이터로 브랜드별 **AI 추천 신뢰도 성적표**를 만들어 주는 정적 웹 앱입니다.

GenRank.com 개발 트랙 공모전 출품작 · 주제: **사기 전에 AI 추천 신뢰도 체크기**
(기존 아이디어 "오늘 뭐 고르지? AI 의견 갈림길 비교기"의 AI 합의도·의견 갈림길 시각화를 성적표 안으로 합쳤습니다.)

- **데이터 출처**: [GenRank.com](https://www.genrank.com) API v2 · 한국어 인덱스(`language=ko`)
- **데이터 에디션**: 4주 집계 `2026-11-29 ~ 2026-12-20` · 최신 에디션 `2026-12-20` · 방법론 **v7.2**
- **스냅샷 생성**: 2026-12-22 (UTC)
- **앱 성격**: 서버·DB 없는 100% 정적 사이트 (HTML + CSS + Vanilla JS). API 키는 클라이언트에 전혀 포함되지 않습니다.

> ⚠️ 이 앱의 **신뢰도 점수(0~100)와 등급(A+~D)은 GenRank.com 공식 점수가 아니라**, GenRank.com API v2 데이터를 이 앱이 자체 기준으로 조합한 **참고 지표**입니다. GenRank.com의 공식 순위·점수는 각 브랜드 성적표의 "GenRank 종합 #N"과 언급률 수치로 그대로 표시합니다.

---

## 스크린샷

| 홈 (데스크톱) | 카테고리 성적표 (데스크톱) |
| --- | --- |
| ![홈](screenshots/01-home-desktop.png) | ![카테고리](screenshots/02-category-desktop.png) |

| 홈 (모바일) | 카테고리 (모바일) | 브랜드 성적표 모달 (모바일) |
| --- | --- | --- |
| ![모바일 홈](screenshots/03-home-mobile.png) | ![모바일 카테고리](screenshots/04-category-mobile.png) | ![모바일 성적표](screenshots/05-brand-modal-mobile.png) |

---

## 무엇을 해 주나요?

일상에서 "사기 전에" 고민되는 **8개 카테고리 · 120개 브랜드**의 성적표를 제공합니다.
검색창에서 브랜드(예: `스타벅스`, `KT`)나 카테고리(예: `치과`, `배달`)를 바로 찾을 수 있습니다.

### 브랜드 성적표 — 5가지 섹션

1. **AI 합의도 · 의견 갈림길** — `/categories/{key}/matrix`
   - 6개 AI 모델(GPT-6 Luna, 네이버 AI 브리핑, Claude Haiku 5.5, Gemini 3.5 Flash-Lite, Google AI Overviews, 네이버 AI 탭)별 **언급률 = 언급 수 ÷ 측정 문항 수**
   - 히트맵(브랜드 × 모델), 모델 간 표준편차·격차를 계산해 **"모두가 꼽은 안정 픽" / "AI별 의견 갈림길" / "일부 AI 집중 추천" / "고르게 언급됨"**으로 분류
2. **순위 안정성** — `/categories/{key}/history`
   - 현재 방법론(v7.x) 3개 에디션(12/06·12/13·12/20)의 순위 변동폭·방향(상승/유지/하락)과 안정성 점수
   - 9주 전체 순위 추이 그래프(방법론 대변경 v4.x→v7.0 지점 표시, 이전 구간은 점선으로 분리)
3. **출처 건강도** — `/categories/{key}/citations` + `/entities/{id}/overview`
   - AI 답변이 인용한 도메인을 GenRank.com 유형으로 분류: **공공·공식 / 레퍼런스 / 언론·미디어(신뢰 출처)** vs **포털·디렉토리** vs **쇼핑·커뮤니티·소셜·기타**
   - 모델별 출처 인용률, 가장 많이 인용된 도메인과 **실제 인용 URL 링크**
4. **공식 사이트 신뢰 & 경쟁 브랜드** — `/entities/{id}/overview`(`entity.site`) + 공동 언급
   - 공식 사이트가 AI 답변에 직접 인용된 횟수(`site.cited_answers`), HTTPS·응답 상태, AI 검색 크롤러 허용 비율, `sitemap`/`llms.txt` 유무, 외부 링크 도메인 수
   - 같은 AI 답변에서 나란히 언급된 경쟁 브랜드(공동 언급)와 카테고리 공동 언급 그래프(`/graph`)의 라이벌 쌍
5. **1:1 맞대결** — 같은 카테고리 두 브랜드를 골라 모델별 언급률을 좌우 막대로 비교
   - 결과 배지: `AI 만장일치 추천` / `전 모델 우세` / `모델별 호불호 갈림` / `동률`
   - 두 브랜드의 신뢰도 점수 차이도 함께 표시

### 사기 전 체크리스트 (자동 생성)
성적표 하단에 브랜드 데이터에서 뽑아낸 동적 체크리스트가 붙습니다. 예:
- "모델별 언급률 격차가 커요. Gemini 3.5 Flash-Lite는 집중 추천하지만 네이버 AI 탭은 6%에 그쳤어요."
- "공식 사이트(twosome.co.kr)가 AI 답변에 직접 인용되지 않았고 읽기 응답도 403입니다."
- "공공·언론·레퍼런스 출처 비중이 0.0%로 낮아요. 상업·커뮤니티 글 비중이 높습니다."

---

## 신뢰도 점수 산정 방식 (자체 지표)

| 항목 | 배점 | 계산 |
| --- | --- | --- |
| **AI 합의도** | 35 | `평균 언급률 강도(35% 이상이면 1.0) × (0.35 + 0.65 × 합의도)`<br>합의도 = `max(0, 1 − 모델 간 표준편차 ÷ 0.20)` |
| **순위 안정성** | 25 | 현재 방법론(v7.x) 최근 3주 순위 변동폭: 0칸=25점, 2칸 이하=21점, 5칸 이하=15점, 이후 완만 감소. 신규 진입은 중립(12.5점) |
| **출처 건강도** | 20 | 이 브랜드를 언급한 AI 답변의 인용 출처 중 `public · reference · media` 비중 (25% 이상이면 만점) |
| **공식 사이트 신뢰** | 20 | `0.40×직접 인용 + 0.20×HTTPS 정상 응답 + 0.15×AI 크롤러 허용 비율 + 0.10×sitemap/llms.txt + 0.15×외부 링크 도메인 수` (사이트 정보 없으면 중립 0.5) |

**등급 컷**: `A+ ≥ 82` (매우 신뢰) · `A ≥ 68` (신뢰) · `B ≥ 54` (확인 필요) · `C ≥ 40` (근거 약함) · `D < 40` (주의)

**알아둘 한계**
- 매트릭스는 카테고리 상위 15개 브랜드 기준이며, 공식 사이트·브랜드별 출처·공동 언급 상세는 상위 10개 브랜드만 수집합니다(그 외 브랜드는 출처 건강도를 카테고리 평균으로 대체).
- 안정성은 방법론 대변경(2026-12-06, v4.x → v7.x) 이후 3개 에디션만 비교합니다.
- GenRank.com 한국어 인덱스는 매주 일요일 새 에디션이 나오며, 이 앱의 수치는 스냅샷 시점 기준으로 고정되어 있습니다. 가격·혜택·계약 조건은 공식 채널에서 다시 확인하세요.

---

## 포함된 카테고리 (8개 · 120개 브랜드)

| 카테고리 | key | AI 질문 | 분석/전체 브랜드 | 신뢰 출처 비중 | 신뢰도 상위 3 |
| --- | --- | ---: | ---: | ---: | --- |
| ☕ 카페 및 베이커리 | `places-cafes` | 8 | 15 / 361 | 11.5% | 투썸 57(B), 성심당 54(B), 컴포즈커피 53(C) |
| 🫘 커피 | `products-food-coffee` | 8 | 15 / 518 | 4.9% | 스타벅스 50(C), 테라로사 49(C), 모모스커피 48(C) |
| 🛵 음식 배달 및 밀키트 | `services-food` | 6 | 15 / 199 | 15.3% | 컬리 (Kurly) 68(A), 쿠팡이츠 68(A), 배달의민족 57(B) |
| 📶 이동통신 | `services-telecom-mobile` | 5 | 15 / 61 | 23.2% | SK텔레콤 85(A+), KT 75(A), Holafly 67(B) |
| 💳 신용카드 | `services-financial-creditcards` | 8 | 15 / 179 | 5.3% | 신한카드 Mr.Life 54(B), 신한카드 Deep Oil 52(C), 삼성카드 & MILEAGE PLATINUM 48(C) |
| 🦷 치과 | `services-health-dental` | 5 | 15 / 216 | 11.4% | 유디치과 61(B), 경희대학교치과병원 61(B), 서울대학교치과병원 58(B) |
| 🏋️ 헬스장 | `services-fitness-gyms` | 8 | 15 / 272 | 3.8% | 짐박스 63(B), 스포애니 61(B), 애니타임 피트니스 52(C) |
| ✈️ 항공사 | `services-travel-airlines` | 6 | 15 / 79 | 21.1% | Singapore Airlines 76(A), 아시아나항공 69(A), Korean Air 67(B) |

### 데이터에서 바로 보이는 재미있는 대목

- **가장 고른 추천**: 이동통신 **SK텔레콤** — 6개 모델 모두 75~85% 언급(평균 80%, 표준편차 2.9%p, 합의 지수 0.91), 신뢰도 85점 A+.
- **가장 갈리는 추천**: 헬스장 **스포애니** — Gemini 3.5 Flash-Lite는 75%, 네이버 AI 탭은 6% (격차 69%p, 표준편차 22.5%p). 같은 브랜드인데 어떤 AI에게 묻느냐에 따라 결론이 바뀝니다.
- **모델별 반전**: 카페 및 베이커리에서 **스타벅스**는 GPT-6 Luna 0% ↔ Claude Haiku 5.5 31%로 갈립니다.
- **의견이 가장 고른 픽**: 음식 배달 **쿠팡이츠 · 배달의민족** — 두 브랜드 모두 모델 간 표준편차 2%p(합의 지수 0.92).
- **출처 건강도 격차**: 이동통신 카테고리는 신뢰 출처 비중 23.2%인 반면, 헬스장은 3.8%·커피는 4.9%로 포털·커뮤니티 의존도가 높습니다.
- **공식 사이트 직접 인용**: 이동통신 **KT** — AI 답변에서 공식 사이트(kt.com)가 최근 4주간 27회 직접 인용됐습니다.

---

## 프로젝트 구조

```
genrank-trust-check/
├── public/                        ← 정적 사이트 루트 (GitHub Pages에 배포되는 폴더)
│   ├── index.html                 ← 단일 페이지 HTML (메타·검색·헤더/푸터)
│   ├── styles.css                 ← 모바일 우선 반응형 스타일 (외부 의존성 0)
│   ├── app.js                     ← 라우팅(#/c/{key})·렌더링·검색·비교·모달 (Vanilla JS)
│   ├── favicon.svg
│   ├── .nojekyll
│   └── data/
│       ├── index.json             ← 카테고리 목록·에디션·방법론 메타
│       └── categories/
│           ├── places-cafes.json
│           ├── products-food-coffee.json
│           ├── services-food.json
│           ├── services-telecom-mobile.json
│           ├── services-financial-creditcards.json
│           ├── services-health-dental.json
│           ├── services-fitness-gyms.json
│           └── services-travel-airlines.json
├── scripts/
│   ├── fetch_data.py              ← GenRank API v2 → public/data/*.json 스냅샷 생성
│   └── validate_snapshot.py       ← 데이터 구조·API 키 유출·상대 경로 검증
├── screenshots/                   ← README용 데스크톱/모바일 스크린샷
├── .github/workflows/pages.yml    ← GitHub Pages 자동 배포 (Actions)
├── .gitignore                     ← .env, .cache/, __pycache__ 등 제외
└── README.md
```

### 각 데이터 파일에 담긴 내용
- `meta` / `window` / `weeks`: API v2 버전, 언어, 방법론 버전, 4주 집계 기간, 9개 에디션의 방법론 버전
- `surfaces`: 6개 모델의 이름·역할(`scored`)·가중치
- `brands[15]`: 순위, 모델별 언급 수/언급률(`cells`), 합의도(`consensus`), 순위 안정성(`rank_stability`: 9주 시리즈·현재 구간 순위·변동폭·방향), 출처 유형(`entity_sources`), 공식 사이트(`site`), 공동 언급(`co_mentions`), 신뢰도 점수·등급(`score`), 동적 체크리스트(`checklist`)
- `citations`: 유형별 구성(`summary`), 도메인 목록과 실제 인용 URL(`domains[].urls`)
- `rival_pairs` / `graph`: 공동 언급 쌍·노드·출처 흐름
- `questions`: 카테고리의 실제 AI 질문 목록

---

## 로컬에서 실행하기

정적 사이트이므로 **로컬 HTTP 서버**로 열면 됩니다 (`file://`로 직접 열면 `fetch`가 막힙니다).

```bash
cd genrank-trust-check
python3 -m http.server 8000 --directory public
# 브라우저에서 http://localhost:8000 접속
```

또는 `npx serve public` / `vercel dev` 등 아무 정적 서버나 사용해도 됩니다.

---

## 데이터 새로 받기 (스냅샷 갱신)

`scripts/fetch_data.py` 는 **환경변수 `GENRANK_API_KEY`** 에서만 키를 읽습니다.
키는 어떤 파일에도 기록·출력되지 않으며, 클라이언트 코드(`public/`)에는 전혀 들어가지 않습니다.

```bash
# 1) 키를 환경변수로만 지정 (셸 히스토리·파일에 남기지 않도록 주의)
read -rs GENRANK_API_KEY && export GENRANK_API_KEY
# (또는 기존 환경에 이미 설정돼 있다면 그대로 사용)

# 2) 스냅샷 생성 (기본: .cache/raw 원본 캐시 재사용)
python3 scripts/fetch_data.py

# 새 에디션을 받으려면 캐시를 무시하고 새로 호출
python3 scripts/fetch_data.py --refresh

# 3) 검증 (구조 + API 키 유출 + 상대 경로)
python3 scripts/validate_snapshot.py
```

- 호출 엔드포인트: `/categories`, `/categories/{key}`, `/matrix`, `/rankings`, `/history`, `/graph`, `/citations`, `/questions`, `/entities/{id}/overview` (총 137회, 분당 30회 레이트 리밋에 맞춰 자동 대기·재시도)
- 원본 응답 캐시: `.cache/raw/` (`.gitignore`에 포함 — 커밋되지 않음)
- 카테고리를 바꾸려면 `scripts/fetch_data.py` 상단의 `CATEGORIES` 목록만 수정하면 됩니다.

> GenRank.com API v2 규칙을 따릅니다: 모든 요청에 `Authorization: Bearer $GENRANK_API_KEY` + `language=ko`, 화면 곳곳과 푸터에 **GenRank.com** 출처·에디션 주간·방법론 버전을 명시.

---

## 배포하기

### GitHub Pages (포함된 워크플로 사용)
`.github/workflows/pages.yml` 이 `main` 브랜치에 푸시될 때마다 `public/` 폴더를 그대로 GitHub Pages로 배포합니다.

1. GitHub에 새 저장소를 만들고 이 폴더를 push (`main` 브랜치)
2. 저장소 **Settings → Pages → Build and deployment → Source** 가 **GitHub Actions** 인지 확인  
   (워크플로의 `configure-pages` 단계에서 `enablement: true` 로 자동 활성화를 시도합니다. 권한 문제로 실패하면 설정에서 직접 GitHub Actions를 선택하세요.)
3. Actions 탭에서 “Deploy static app to GitHub Pages” 완료 후 접속:
   `https://<계정>.github.io/<저장소 이름>/`

모든 자산·데이터 경로가 상대 경로(`./styles.css`, `./app.js`, `./data/...`)이고 해시 라우팅(`#/c/places-cafes`)을 쓰므로 **하위 경로 배포에서도 그대로 동작**합니다.

### Vercel / Netlify / Cloudflare Pages (대안)
- Framework Preset: **Other** · Root Directory: `.` · Output/Public Directory: `public` · Build Command: 없음
- 별도 환경변수나 서버 함수가 필요 없습니다 (정적 파일만 제공).

---

## 데이터 · 라이선스 고지

- 수치·순위·인용 출처 데이터: **© [GenRank.com](https://www.genrank.com)** — GenRank.com API v2를 통해 제공받은 데이터를 그대로 가공해 표시합니다.
- 인용 URL은 AI 답변이 실제로 참고한 외부 웹페이지로 연결되며, 각 페이지의 저작권은 해당 사이트에 있습니다.
- 이 앱이 계산한 신뢰도 점수·등급·체크리스트 문구는 앱 자체의 해석이며 GenRank.com의 공식 견해가 아닙니다.
