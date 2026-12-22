#!/usr/bin/env python3
"""
GenRank.com API v2 데이터 스냅샷 생성 스크립트
====================================================
"사기 전에 AI 추천 신뢰도 체크기"가 사용하는 정적 데이터(public/data/*.json)를
GenRank.com 공개 API v2 (language=ko)에서 받아 정리합니다.

- API 키는 환경변수 GENRANK_API_KEY 에서만 읽으며, 어떤 파일에도 기록하지 않습니다.
- 원본 응답은 .cache/raw/ 에 캐시되어(선택, git 무시) 재실행 시 API 호출을 아낍니다.
  새 에디션을 받으려면 --refresh 옵션을 붙여 실행하세요.

사용법:
    GENRANK_API_KEY=... python3 scripts/fetch_data.py
    python3 scripts/fetch_data.py --refresh          # 캐시 무시하고 새로 받기
    python3 scripts/fetch_data.py --fetch-only       # 원본 캐시만 채우기
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import re
import re as _re
import statistics
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

BASE_URL = "https://www.genrank.com/api/v2"
SOURCE_NAME = "GenRank.com"
SOURCE_URL = "https://www.genrank.com"
LANGUAGE = "ko"

ROOT = Path(__file__).resolve().parent.parent
RAW_CACHE_DIR = ROOT / ".cache" / "raw"
PUBLIC_DATA_DIR = ROOT / "public" / "data"

# 일상에서 바로 소비·가입을 고민하는 8개 카테고리 (키는 /categories?language=ko 에서 확인)
CATEGORIES = [
    {"key": "places-cafes", "emoji": "☕", "tagline": "카페·베이커리, 어디가 진짜 좋을까?"},
    {"key": "products-food-coffee", "emoji": "🫘", "tagline": "커피 브랜드 사기 전 체크"},
    {"key": "services-food", "emoji": "🛵", "tagline": "배달앱·밀키트 고르기"},
    {"key": "services-telecom-mobile", "emoji": "📶", "tagline": "통신사 바꾸기 전에"},
    {"key": "services-financial-creditcards", "emoji": "💳", "tagline": "카드 발급 전에"},
    {"key": "services-health-dental", "emoji": "🦷", "tagline": "치과 어디로 갈까?"},
    {"key": "services-fitness-gyms", "emoji": "🏋️", "tagline": "헬스장 등록 전 비교"},
    {"key": "services-travel-airlines", "emoji": "✈️", "tagline": "항공사 고르기"},
]

MATRIX_LIMIT = 15          # 히트맵에 표시할 상위 브랜드 수
ENTITY_OVERVIEW_LIMIT = 10 # 상세 성적표(사이트·출처·공동언급)를 붙일 상위 브랜드 수
RANKINGS_LIMIT = 20
GRAPH_NODES = 30
GRAPH_DOMAINS = 12
CITATIONS_LIMIT = 20
CITATIONS_URLS = 3
HISTORY_WEEKS = 26
HISTORY_TOP = 15
QUESTIONS_LIMIT = 20

# 출처 유형 분류 (GenRank citations types)
TYPE_KO = {
    "public": "공공·공식",
    "reference": "레퍼런스",
    "media": "언론·미디어",
    "portal": "포털",
    "directory": "디렉토리",
    "shopping": "쇼핑",
    "community": "커뮤니티",
    "social": "소셜",
    "other": "기타",
}
TRUSTED_TYPES = {"public", "reference", "media"}
MIXED_TYPES = {"portal", "directory"}
LOW_TYPES = {"shopping", "community", "social", "other"}


# ---------------------------------------------------------------------------
# HTTP 클라이언트 (레이트 리밋 준수 + 429/5xx 재시도 + 원본 캐시)
# ---------------------------------------------------------------------------

class GenRankClient:
    def __init__(self, api_key: str, raw_dir: Path, refresh: bool = False):
        self.api_key = api_key
        self.raw_dir = raw_dir
        self.refresh = refresh
        self.remaining: int | None = None
        self.reset_at: float = 0.0
        self.calls = 0
        self.cache_hits = 0
        self.limit_minute: int | None = None

    def _cache_path(self, url: str) -> Path:
        digest = hashlib.sha1(url.encode("utf-8")).hexdigest()[:12]
        tail = url.split("/api/v2", 1)[-1].split("?")[0].strip("/")
        safe = re.sub(r"[^a-zA-Z0-9가-힣_-]+", "_", tail.replace("/", "_"))[:70] or "root"
        return self.raw_dir / f"{safe}-{digest}.json"

    def get(self, path: str, params: dict | None = None, use_cache: bool = True) -> dict:
        query = {"language": LANGUAGE}
        if params:
            query.update({k: v for k, v in params.items() if v is not None})
        url = f"{BASE_URL}{path}?{urllib.parse.urlencode(query)}"
        cache_path = self._cache_path(url)
        if use_cache and not self.refresh and cache_path.exists():
            self.cache_hits += 1
            return json.loads(cache_path.read_text(encoding="utf-8"))

        last_error: Exception | None = None
        for attempt in range(6):
            self._respect_rate_limit()
            req = urllib.request.Request(
                url,
                headers={
                    "Authorization": f"Bearer {self.api_key}",
                    "Accept": "application/json",
                    "User-Agent": "GenRankTrustCheck/1.0 (static snapshot script)",
                },
            )
            try:
                with urllib.request.urlopen(req, timeout=40) as resp:
                    self.calls += 1
                    self._read_rate_headers(resp.headers)
                    data = json.loads(resp.read().decode("utf-8"))
                    cache_path.parent.mkdir(parents=True, exist_ok=True)
                    cache_path.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
                    return data
            except urllib.error.HTTPError as e:
                body = ""
                try:
                    body = e.read().decode("utf-8", "replace")[:400]
                except Exception:
                    pass
                if e.code == 429:
                    wait = self._retry_after(e.headers)
                    print(f"  · 429 레이트 리밋 — {wait:.1f}초 대기 후 재시도 ({path})", flush=True)
                    time.sleep(wait)
                    continue
                if e.code in (500, 502, 503, 504) and attempt < 4:
                    time.sleep(min(30, 3 * (attempt + 1)))
                    continue
                raise RuntimeError(f"GET {path} 실패 ({e.code}): {body}") from e
            except (urllib.error.URLError, TimeoutError, ConnectionError) as e:
                last_error = e
                if attempt < 4:
                    time.sleep(min(20, 2 * (attempt + 1)))
                    continue
        raise RuntimeError(f"GET {path} 실패: {last_error}")

    def _read_rate_headers(self, headers) -> None:
        try:
            self.remaining = int(headers.get("X-Ratelimit-Remaining", ""))
            self.reset_at = float(headers.get("X-Ratelimit-Reset", "0")) or self.reset_at
            self.limit_minute = int(headers.get("X-Ratelimit-Limit", ""))
        except (TypeError, ValueError):
            pass

    def _retry_after(self, headers) -> float:
        ra = headers.get("Retry-After") if headers else None
        if ra:
            try:
                return max(1.0, float(ra))
            except ValueError:
                pass
        if self.reset_at:
            return max(1.0, min(70.0, self.reset_at - time.time() + 1.0))
        return 20.0

    def _respect_rate_limit(self) -> None:
        # 남은 호출이 1회 이하이면 리셋 시각까지 기다린다 (분당 한도).
        if self.remaining is not None and self.remaining <= 1 and self.reset_at > time.time():
            wait = min(70.0, self.reset_at - time.time() + 1.0)
            if wait > 0.5:
                print(f"  · 분당 한도 근접 — {wait:.1f}초 대기", flush=True)
                time.sleep(wait)
                self.remaining = self.limit_minute


# ---------------------------------------------------------------------------
# 유틸
# ---------------------------------------------------------------------------

def safe_float(x, default=0.0) -> float:
    try:
        v = float(x)
        if math.isnan(v) or math.isinf(v):
            return default
        return v
    except (TypeError, ValueError):
        return default


def safe_int(x, default=0) -> int:
    try:
        return int(x)
    except (TypeError, ValueError):
        return default


def round4(x: float) -> float:
    return round(safe_float(x), 4)


def pct(x: float, digits: int = 1) -> float:
    return round(safe_float(x) * 100, digits)


def major_version(v) -> str:
    """'7.2' -> '7' (메이저 방법론 버전 = 추세 이어짐의 기준)."""
    m = _re.match(r"^\s*(\d+)", str(v or ""))
    return m.group(1) if m else "0"


def is_http_url(url: str) -> bool:
    return isinstance(url, str) and url.startswith(("http://", "https://"))


def has_batchim(word: str) -> bool:
    """마지막 글자에 받침이 있는지(한글·영문·숫자 휴리스틱) — 조사 은/는, 이/가 선택용."""
    s = str(word or "").strip()
    if not s:
        return False
    ch = s[-1]
    code = ord(ch)
    if 0xAC00 <= code <= 0xD7A3:
        return (code - 0xAC00) % 28 != 0
    if ch.isalpha() and ch.isascii():
        # 영문 약어·브랜드의 마지막 글자는 받침 소리(l·m·n)로 끝날 때만 받침으로 본다 (예: Google은, Overviews는, KT는)
        return ch.lower() in "lmn"
    if ch.isdigit():
        return ch in "013678"
    return True


def josa(word: str, with_b: str, without_b: str) -> str:
    return f"{word}{with_b if has_batchim(word) else without_b}"


# ---------------------------------------------------------------------------
# 파생 지표: AI 합의도 / 순위 안정성 / 출처 건강도 / 공식 사이트 신뢰
# ---------------------------------------------------------------------------

def compute_consensus(cells: list[dict], scored_ids: set[str]) -> dict:
    """매트릭스 한 행(브랜드)의 모델별 언급률 분포로 합의도·갈림 정도를 계산."""
    sc = [c for c in cells if c.get("model_id") in scored_ids and safe_int(c.get("trials")) > 0]
    rates = [safe_int(c.get("mentions")) / safe_int(c.get("trials")) for c in sc]
    if not rates:
        return {
            "scored_models": 0, "mean_rate": 0.0, "std_rate": 0.0,
            "min_rate": 0.0, "max_rate": 0.0, "spread": 0.0,
            "agreement": 0.0, "consensus_strength": 0.0,
            "archetype": "nodata", "archetype_label": "데이터 없음",
            "top_model": None, "zero_models": [],
        }
    n = len(rates)
    mean = sum(rates) / n
    var = sum((r - mean) ** 2 for r in rates) / n
    std = math.sqrt(var)
    spread = max(rates) - min(rates)
    # std 0.20(20%p)이면 합의 0, 0이면 합의 1
    agreement = max(0.0, 1.0 - std / 0.20)
    # 평균 언급률 35%면 강도 1로 간주 (상위권 일수록 높음)
    strength = min(1.0, mean / 0.35)
    consensus_strength = strength * (0.35 + 0.65 * agreement)

    model_rates = [
        {"model_id": c["model_id"], "trials": safe_int(c.get("trials")), "mentions": safe_int(c.get("mentions")),
         "rate": round4(safe_int(c.get("mentions")) / max(1, safe_int(c.get("trials"))))}
        for c in sc
    ]
    top_cell = max(model_rates, key=lambda m: m["rate"])
    zero_models = [m["model_id"] for m in model_rates if m["mentions"] == 0]

    if mean < 0.03:
        archetype, label = "low", "언급 거의 없음"
    elif spread >= 0.18 and agreement < 0.55:
        archetype, label = "split", "AI별 의견 갈림길"
    elif agreement >= 0.60 and mean >= 0.12:
        archetype, label = "consensus", "모두가 꼽은 안정 픽"
    elif agreement >= 0.60:
        archetype, label = "steady", "고르게 언급됨"
    else:
        archetype, label = "leaning", "일부 AI 집중 추천"

    return {
        "scored_models": n,
        "mean_rate": round4(mean),
        "std_rate": round4(std),
        "min_rate": round4(min(rates)),
        "max_rate": round4(max(rates)),
        "spread": round4(spread),
        "agreement": round4(agreement),
        "consensus_strength": round4(consensus_strength),
        "archetype": archetype,
        "archetype_label": label,
        "top_model": top_cell["model_id"],
        "zero_models": zero_models,
    }


def compute_rank_stability(points: list[dict], era_weeks: list[str], major: str) -> dict:
    """같은 메이저 방법론 구간의 주별 순위로 안정성·흐름을 계산."""
    by_week = {p["week_start"]: p for p in points}
    era_points = [by_week[w] for w in era_weeks if w in by_week]
    full_series = [
        {"week_start": w, "rank": (by_week[w].get("rank") if w in by_week else None),
         "score": round4(by_week[w].get("score")) if w in by_week else None}
        for w in sorted(by_week.keys())
    ]
    if not era_points:
        return {
            "era_weeks": 0, "ranks": [], "latest_rank": None, "min_rank": None, "max_rank": None,
            "span": None, "avg_change": None, "direction": "none", "direction_label": "데이터 없음",
            "stability": 0.5, "stability_label": "판단 보류", "series": full_series,
        }
    ranks = [safe_int(p.get("rank"), 0) for p in era_points]
    span = max(ranks) - min(ranks)
    changes = [abs(ranks[i + 1] - ranks[i]) for i in range(len(ranks) - 1)]
    avg_change = sum(changes) / len(changes) if changes else 0.0
    direction = "steady"
    if len(ranks) >= 2:
        delta = ranks[0] - ranks[-1]  # 양수면 순위 상승(숫자 감소)
        if delta >= 1:
            direction = "rising"
        elif delta <= -1:
            direction = "falling"
    if span == 0:
        stability = 1.0
        stability_label = "견고하게 유지" if len(ranks) >= 2 else "첫 측정"
    elif span <= 2:
        stability = 0.85
        stability_label = "소폭 변동"
    elif span <= 5:
        stability = 0.6
        stability_label = "완만한 변동"
    else:
        stability = max(0.15, 1.0 - min(1.0, span / 20.0) * 0.85)
        stability_label = "변동 큼"
    if len(ranks) < 2:
        stability = 0.5
        stability_label = "신규 진입 · 이력 부족"
        direction = "new"
    direction_label = {
        "rising": "상승세", "falling": "하락세", "steady": "유지", "new": "신규 진입", "none": "데이터 없음",
    }[direction]
    return {
        "era_weeks": len(era_points),
        "ranks": ranks,
        "latest_rank": ranks[-1],
        "min_rank": min(ranks),
        "max_rank": max(ranks),
        "span": span,
        "avg_change": round4(avg_change),
        "direction": direction,
        "direction_label": direction_label,
        "stability": round4(stability),
        "stability_label": stability_label,
        "series": full_series,
    }


def summarize_source_types(type_items: list[dict]) -> dict:
    """citations.types (by_model 포함) -> 유형별 responses 합계와 비중."""
    totals = {}
    total_all = 0
    for t in type_items:
        name = t.get("type", "other")
        responses = sum(safe_int(b.get("responses")) for b in (t.get("by_model") or []))
        totals[name] = totals.get(name, 0) + responses
        total_all += responses
    out = []
    for name, responses in totals.items():
        group = "trusted" if name in TRUSTED_TYPES else ("mixed" if name in MIXED_TYPES else "low")
        out.append({
            "type": name, "label": TYPE_KO.get(name, name), "group": group,
            "responses": responses, "share": round4(responses / total_all) if total_all else 0.0,
        })
    out.sort(key=lambda x: (-x["responses"], x["type"]))
    trusted = sum(x["responses"] for x in out if x["group"] == "trusted")
    mixed = sum(x["responses"] for x in out if x["group"] == "mixed")
    low = sum(x["responses"] for x in out if x["group"] == "low")
    return {
        "types": out,
        "total_responses": total_all,
        "trusted_responses": trusted,
        "mixed_responses": mixed,
        "low_responses": low,
        "trusted_share": round4(trusted / total_all) if total_all else 0.0,
        "mixed_share": round4(mixed / total_all) if total_all else 0.0,
        "low_share": round4(low / total_all) if total_all else 0.0,
    }


def summarize_entity_sources(sources: list[dict]) -> dict:
    """entity overview.sources (도메인별 answers) -> 유형별 비중."""
    totals: dict[str, int] = {}
    for s in sources or []:
        t = s.get("type", "other")
        totals[t] = totals.get(t, 0) + safe_int(s.get("answers"))
    total_all = sum(totals.values())
    out = []
    for name, answers in totals.items():
        group = "trusted" if name in TRUSTED_TYPES else ("mixed" if name in MIXED_TYPES else "low")
        out.append({
            "type": name, "label": TYPE_KO.get(name, name), "group": group,
            "responses": answers, "share": round4(answers / total_all) if total_all else 0.0,
        })
    out.sort(key=lambda x: (-x["responses"], x["type"]))
    trusted = sum(x["responses"] for x in out if x["group"] == "trusted")
    return {
        "types": out,
        "total_answers": total_all,
        "trusted_share": round4(trusted / total_all) if total_all else 0.0,
        "domains": [
            {"domain": s.get("domain"), "type": s.get("type"), "label": TYPE_KO.get(s.get("type"), s.get("type")),
             "answers": safe_int(s.get("answers")), "questions": safe_int(s.get("questions")),
             "surfaces": safe_int(s.get("surfaces"))}
            for s in (sources or [])[:12]
        ],
    }


def compute_site_trust(site: dict | None) -> dict:
    """entity.site 로 공식 사이트 신뢰 지표 계산 (0~1)."""
    if not site or not site.get("host"):
        return {
            "available": False, "host": None, "website": None, "score": 0.5, "label": "공식 사이트 정보 없음",
            "cited_answers": 0, "cited_pages": None, "https": False, "status": None, "readable": None,
            "ai_crawler_open_ratio": None, "crawler_open": 0, "crawler_total": 0, "crawler_sample": {},
            "crawlers": {}, "sitemap": False, "llms_txt": False, "linking_domains": 0, "read_at": None,
            "top_linking_domains": [], "cited_domains": [], "cited_domain_count": 0,
            "notes": ["공식 사이트가 GenRank에 등록돼 있지 않아 이 항목은 중립값(10/20점)으로 계산합니다."],
        }
    reading = site.get("reading") or {}
    crawlers = reading.get("crawlers") or {}
    open_count = sum(1 for v in crawlers.values() if str(v).lower() == "open")
    total_crawlers = len(crawlers)
    open_ratio = (open_count / total_crawlers) if total_crawlers else 0.0
    links = site.get("links") or {}
    linking_domains = safe_int(links.get("linking_domains"))
    cited_answers = safe_int(site.get("cited_answers"))
    https = bool(reading.get("https"))
    status = reading.get("status")
    readable = bool(https and isinstance(status, int) and 200 <= status < 300)
    sitemap = bool(reading.get("sitemap"))
    llms_txt = bool(reading.get("llms_txt"))

    cited_component = min(1.0, cited_answers / 5.0) if cited_answers > 0 else 0.0
    readable_component = 1.0 if readable else (0.3 if https else 0.0)
    discovery_component = (0.5 if sitemap else 0.0) + (0.5 if llms_txt else 0.0)
    authority_component = min(1.0, math.log10(1 + linking_domains) / 3.0) if linking_domains > 0 else 0.0

    score = (
        0.40 * cited_component
        + 0.20 * readable_component
        + 0.15 * open_ratio
        + 0.10 * discovery_component
        + 0.15 * authority_component
    )

    notes = []
    if cited_answers > 0:
        notes.append(f"AI 답변이 이 브랜드 공식 사이트를 {cited_answers}회 직접 인용했습니다.")
    else:
        notes.append("최근 4주 AI 답변에서 이 브랜드 공식 사이트가 직접 인용된 기록은 0건입니다.")
    if readable:
        notes.append(f"공식 사이트 정상 응답(HTTPS {status}).")
    elif status is not None:
        notes.append(f"공식 사이트가 읽기 요청에 HTTP {status}로 응답했습니다(크롤링 차단 가능성).")
    if total_crawlers:
        notes.append(f"AI 검색 크롤러 {total_crawlers}종 중 {open_count}종 허용(robots.txt).")
    notes.append("sitemap.xml " + ("있음" if sitemap else "없음") + " · llms.txt " + ("있음" if llms_txt else "없음"))
    if linking_domains:
        notes.append(f"외부 {linking_domains:,}개 도메인이 공식 사이트를 링크하고 있습니다.")

    if cited_component >= 0.6 and readable:
        label = "AI가 공식 사이트를 직접 인용"
    elif cited_answers > 0:
        label = "AI가 공식 사이트를 일부 인용"
    elif readable:
        label = "사이트는 열려 있으나 AI 직접 인용은 적음"
    else:
        label = "AI가 공식 사이트를 인용하지 않고 접근도 제한적"

    return {
        "available": True,
        "host": site.get("host"),
        "website": f"https://{site.get('host')}" if re.match(r"^[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$", str(site.get('host') or "")) else None,
        "score": round4(score),
        "label": label,
        "cited_answers": cited_answers,
        "cited_pages": site.get("cited_pages"),
        "https": https,
        "status": status,
        "readable": readable,
        "ai_crawler_open_ratio": round4(open_ratio),
        "crawler_open": open_count,
        "crawler_total": total_crawlers,
        "crawler_sample": {k: crawlers.get(k) for k in ("gptbot", "claude-searchbot", "google-extended", "yeti", "perplexitybot") if k in crawlers},
        "crawlers": crawlers,
        "sitemap": sitemap,
        "llms_txt": llms_txt,
        "read_at": reading.get("read_at"),
        "linking_domains": linking_domains,
        "top_linking_domains": (links.get("top") or [])[:6],
        "cited_domains": ((links.get("cited") or {}).get("top") or [])[:6],
        "cited_domain_count": safe_int((links.get("cited") or {}).get("count")),
        "notes": notes,
    }


def trust_grade(score: int) -> dict:
    if score >= 82:
        return {"grade": "A+", "label": "매우 신뢰", "desc": "AI 여러 모델이 고르게 추천하고 근거도 탄탄해요.", "tone": "great"}
    if score >= 68:
        return {"grade": "A", "label": "신뢰", "desc": "대체로 믿을 만한 추천이에요. 세부 근거만 확인하세요.", "tone": "good"}
    if score >= 54:
        return {"grade": "B", "label": "확인 필요", "desc": "추천은 되지만 갈리는 부분이 있어요. 1:1 비교로 확인하세요.", "tone": "warn"}
    if score >= 40:
        return {"grade": "C", "label": "근거 약함", "desc": "언급이 적거나 모델마다 의견이 크게 갈려요.", "tone": "weak"}
    return {"grade": "D", "label": "주의", "desc": "AI 추천 근거가 빈약해요. 직접 비교해 보세요.", "tone": "danger"}


# ---------------------------------------------------------------------------
# 카테고리 파생 데이터 조립
# ---------------------------------------------------------------------------

def build_category_data(cfg: dict, raw: dict) -> dict:
    detail = raw["detail"]
    matrix = raw["matrix"]
    rankings = raw["rankings"]
    history = raw["history"]
    graph = raw["graph"]
    citations = raw["citations"]
    questions = raw["questions"]
    overviews = raw["overviews"]  # {entity_id: overview}

    category_info = detail.get("category") or matrix.get("category") or {}
    name = category_info.get("name_ko") or cfg["key"]
    meta = matrix.get("meta") or {}
    window = matrix.get("window") or {}

    surfaces = [
        {"model_id": s.get("model_id"), "name": s.get("name") or s.get("model_id"),
         "role": s.get("role", "scored"), "weight": safe_float(s.get("weight"), 0)}
        for s in (matrix.get("surfaces") or [])
    ]
    scored_ids = {s["model_id"] for s in surfaces if s.get("role") == "scored"}
    surface_names = {s["model_id"]: s["name"] for s in surfaces}

    # --- 주별 에디션 / 현재 메이저 방법론 구간 ---------
    weeks = history.get("weeks") or []
    week_list = [w.get("week_start") for w in weeks if w.get("week_start")]
    latest_major = major_version(meta.get("methodology_version"))
    era_weeks = [w["week_start"] for w in weeks if major_version(w.get("methodology_version")) == latest_major]

    # --- 히스토리 포인트를 엔티티별로 정리 ---------
    points_by_entity: dict[str, list[dict]] = {}
    for p in history.get("points") or []:
        points_by_entity.setdefault(p.get("entity_id"), []).append(p)

    # --- 랭킹 매핑 ---------
    ranking_by_id = {}
    for r in rankings.get("rankings") or []:
        ranking_by_id[r.get("id")] = {
            "rank": safe_int(r.get("rank")), "score": round4(r.get("score")),
            "previous_rank": r.get("previous_rank"),
            "delta": (safe_int(r.get("previous_rank")) - safe_int(r.get("rank"))) if r.get("previous_rank") is not None else None,
        }

    # --- 카테고리 출처(인용) 요약 ---------
    cit_summary = summarize_source_types(citations.get("types") or [])
    cit_domains = []
    for d in citations.get("domains") or []:
        t = d.get("type", "other")
        group = "trusted" if t in TRUSTED_TYPES else ("mixed" if t in MIXED_TYPES else "low")
        urls = []
        for u in (d.get("urls") or [])[:CITATIONS_URLS]:
            if is_http_url(u.get("url")):
                urls.append({"url": u.get("url"), "title": u.get("title") or u.get("url"), "responses": safe_int(u.get("responses"))})
        cit_domains.append({
            "domain": d.get("domain"), "type": t, "label": TYPE_KO.get(t, t), "group": group,
            "responses": safe_int(d.get("responses")), "questions": safe_int(d.get("questions")),
            "models": safe_int(d.get("models")), "urls": urls,
        })

    # --- 그래프: 노드 이름 맵, 엣지에 이름 붙이기, 공동언급 쌍 ---------
    node_names = {n.get("id"): n.get("name") for n in (graph.get("nodes") or [])}
    node_rank = {n.get("id"): n.get("rank") for n in (graph.get("nodes") or [])}
    node_answers = {n.get("id"): safe_int(n.get("answers")) for n in (graph.get("nodes") or [])}
    edges = []
    for e in graph.get("edges") or []:
        a, b = e.get("a"), e.get("b")
        if a not in node_names or b not in node_names:
            continue
        edges.append({
            "a": a, "b": b, "a_name": node_names[a], "b_name": node_names[b],
            "answers": safe_int(e.get("answers")), "questions": safe_int(e.get("questions")),
            "surfaces": safe_int(e.get("surfaces")),
            "a_rank": node_rank.get(a), "b_rank": node_rank.get(b),
        })
    edges.sort(key=lambda x: (-x["answers"], -x["surfaces"]))
    graph_nodes = [
        {"id": n.get("id"), "slug": n.get("slug"), "name": n.get("name"),
         "rank": n.get("rank"), "answers": safe_int(n.get("answers"))}
        for n in (graph.get("nodes") or [])
    ]

    # --- 브랜드(매트릭스 행) 조립 ---------
    matrix_rows = []
    brands_out = []
    for row in matrix.get("rows") or []:
        rid = row.get("id")
        cells_raw = row.get("cells") or []
        cells = []
        for c in cells_raw:
            trials = safe_int(c.get("trials"))
            mentions = safe_int(c.get("mentions"))
            cells.append({
                "model_id": c.get("model_id"),
                "model_name": surface_names.get(c.get("model_id"), c.get("model_id")),
                "trials": trials, "mentions": mentions,
                "rate": round4(mentions / trials) if trials else 0.0,
            })
        total = row.get("total") or {}
        total_trials = safe_int(total.get("trials"))
        total_mentions = safe_int(total.get("mentions"))
        consensus = compute_consensus(cells_raw, scored_ids)

        # 엔티티 상세(overview) 병합
        ov = overviews.get(rid) or {}
        ent = ov.get("entity") or {}
        site = compute_site_trust(ent.get("site"))
        ent_sources = summarize_entity_sources(ov.get("sources") or [])
        rank_stab = compute_rank_stability(
            points_by_entity.get(rid, []),
            era_weeks,
            latest_major,
        )
        # 공동 언급 라이벌 (overview.co_mentions 우선, 없으면 그래프 엣지)
        co_mentions = []
        for cm in (ov.get("co_mentions") or [])[:8]:
            if cm.get("id") == rid:
                continue
            co_mentions.append({
                "id": cm.get("id"), "slug": cm.get("slug"), "name": cm.get("name"),
                "answers": safe_int(cm.get("answers")), "questions": safe_int(cm.get("questions")),
                "surfaces": safe_int(cm.get("surfaces")),
            })
        if not co_mentions:
            for e in edges:
                if e["a"] == rid:
                    other, oname = e["b"], e["b_name"]
                elif e["b"] == rid:
                    other, oname = e["a"], e["a_name"]
                else:
                    continue
                co_mentions.append({"id": other, "slug": other, "name": oname, "answers": e["answers"], "questions": e["questions"], "surfaces": e["surfaces"]})
                if len(co_mentions) >= 8:
                    break

        # 카테고리 내 다른 브랜드들의 평균 출처 건강도 (비교 기준)
        cat_trusted_share = cit_summary.get("trusted_share", 0.0)
        brand_trusted_share = ent_sources.get("trusted_share") if ent_sources.get("total_answers") else cat_trusted_share

        categories_of_entity = [
            {"key": c.get("key"), "name": c.get("name_ko"), "rank": c.get("rank"), "total": c.get("total"),
             "mentions_4w": safe_int(c.get("mentions_4w")), "questions": safe_int(c.get("questions"))}
            for c in (ov.get("categories") or [])
        ]

        # 신뢰도 점수 구성 (100점)
        consensus_points = 35.0 * consensus["consensus_strength"]
        stability_points = 25.0 * rank_stab["stability"]
        source_points = 20.0 * min(1.0, brand_trusted_share / 0.25)
        site_points = 20.0 * site["score"]
        raw_score = consensus_points + stability_points + source_points + site_points
        score = int(round(max(0.0, min(100.0, raw_score))))
        grade = trust_grade(score)

        # 사기 전 체크리스트 (동적 안내)
        checklist = []
        if consensus["archetype"] == "consensus":
            checklist.append({"tone": "good", "text": "6개 AI 모델이 거의 같은 비율로 추천했어요. 의견이 고르게 모입니다."})
        elif consensus["archetype"] == "split":
            top_name = surface_names.get(consensus["top_model"], consensus["top_model"]) if consensus["top_model"] else ""
            zero = [surface_names.get(m, m) for m in consensus["zero_models"][:3]]
            txt = f"모델별 언급률 격차가 커요. {josa(top_name, '은', '는')} 집중 추천하지만"
            txt += (f" {', '.join(zero)} 등은 거의 언급하지 않았어요." if zero else " 다른 모델과 온도차가 큽니다.")
            checklist.append({"tone": "warn", "text": txt})
        elif consensus["archetype"] == "low":
            checklist.append({"tone": "warn", "text": "AI 답변에서 언급 빈도가 낮아요. 추천 근거가 얇을 수 있습니다."})
        else:
            checklist.append({"tone": "info", "text": "일부 모델 쪽에 언급이 쏠려 있어요. 아래 모델별 표를 확인하세요."})

        if rank_stab["direction"] == "rising":
            checklist.append({"tone": "good", "text": f"최근 {rank_stab['era_weeks']}주 사이 순위가 올라가고 있어요({rank_stab['ranks'][0]}위 → {rank_stab['ranks'][-1]}위)."})
        elif rank_stab["direction"] == "falling":
            checklist.append({"tone": "warn", "text": f"최근 {rank_stab['era_weeks']}주 사이 순위가 내려갔어요({rank_stab['ranks'][0]}위 → {rank_stab['ranks'][-1]}위)."})
        elif rank_stab["direction"] == "new":
            checklist.append({"tone": "info", "text": "현재 방법론 기준 이력이 짧아 순위 안정성은 아직 판단하기 어려워요."})
        elif rank_stab["span"] is not None and rank_stab["span"] <= 1:
            checklist.append({"tone": "good", "text": f"최근 {rank_stab['era_weeks']}주 동안 순위가 {rank_stab['ranks'][-1]}위로 거의 변하지 않았어요."})

        if site["available"]:
            if site["cited_answers"] == 0 and not site["readable"]:
                checklist.append({"tone": "warn", "text": f"공식 사이트({site['host']})가 AI 답변에 직접 인용되지 않았고 읽기 응답도 {site['status']}입니다. 상업·블로그 글 위주로 추천되는지 확인하세요."})
            elif site["cited_answers"] == 0:
                checklist.append({"tone": "info", "text": f"공식 사이트({site['host']})는 열려 있지만 최근 4주 AI 답변의 직접 인용은 0건이에요."})
            else:
                checklist.append({"tone": "good", "text": f"공식 사이트({site['host']})가 최근 4주 AI 답변에 {site['cited_answers']}회 인용됐어요."})
        if brand_trusted_share < 0.15:
            checklist.append({"tone": "warn", "text": f"공공·언론·레퍼런스 출처 비중이 {pct(brand_trusted_share)}%로 낮아요. 상업·커뮤니티 글 비중이 높습니다."})
        elif brand_trusted_share >= 0.4:
            checklist.append({"tone": "good", "text": f"공공·언론·레퍼런스 같은 신뢰 출처 비중이 {pct(brand_trusted_share)}%로 높은 편이에요."})

        brand_obj = {
            "id": rid,
            "search_tokens": [str(row.get("name") or "")] + [str(a) for a in (ent.get("aliases") or [])],
            "slug": row.get("slug"),
            "name": row.get("name"),
            "rank": row.get("rank"),
            "description": ent.get("description"),
            "website": ent.get("website") or (site.get("host") if site.get("available") else None),
            "categories": categories_of_entity,
            "cells": cells,
            "total": {
                "trials": total_trials, "mentions": total_mentions,
                "rate": round4(total_mentions / total_trials) if total_trials else 0.0,
            },
            "consensus": consensus,
            "rank_stability": rank_stab,
            "entity_sources": ent_sources,
            "trusted_share": round4(brand_trusted_share),
            "site": site,
            "co_mentions": co_mentions,
            "top_questions": [
                {"text": q.get("text"), "inclusion_rate_4w": round4(q.get("inclusion_rate_4w")),
                 "mean_rank": q.get("mean_rank"), "status": q.get("status")}
                for q in (ov.get("questions") or [])[:5]
            ],
            "trend": ov.get("trend") or [],
            "score": {
                "total": score,
                "grade": grade["grade"], "grade_label": grade["label"],
                "grade_desc": grade["desc"], "tone": grade["tone"],
                "breakdown": {
                    "consensus": {"points": round(consensus_points, 1), "max": 35},
                    "stability": {"points": round(stability_points, 1), "max": 25},
                    "sources": {"points": round(source_points, 1), "max": 20},
                    "site": {"points": round(site_points, 1), "max": 20},
                },
            },
            "checklist": checklist[:6],
        }
        brands_out.append(brand_obj)
        matrix_rows.append({
            "id": rid, "slug": row.get("slug"), "name": row.get("name"), "rank": row.get("rank"),
            "cells": cells,
            "total": brand_obj["total"],
            "consensus": consensus,
        })

    # 순위권 브랜드 중 매트릭스 밖(랭킹에만 있는) 것도 참고로 저장
    rankings_list = []
    for r in rankings.get("rankings") or []:
        rankings_list.append({
            "id": r.get("id"), "slug": r.get("slug"), "name": r.get("name"),
            "rank": safe_int(r.get("rank")), "score": round4(r.get("score")),
            "previous_rank": r.get("previous_rank"),
            "delta": (safe_int(r.get("previous_rank")) - safe_int(r.get("rank"))) if r.get("previous_rank") is not None else None,
        })

    # 같이 많이 언급된 라이벌 쌍 (상위)
    rival_pairs = []
    for e in edges[:18]:
        rival_pairs.append(e)

    # 통계 요약
    by_archetype = {}
    for b in brands_out:
        key = b["consensus"]["archetype"]
        by_archetype.setdefault(key, []).append(b)

    q_list = []
    for q in questions.get("questions") or []:
        q_list.append({
            "slug": q.get("slug"), "text": q.get("text"), "intent": q.get("intent"),
            "status": q.get("status"), "weeks_measured": safe_int(q.get("weeks_measured")),
            "first_measured_week": q.get("first_measured_week"),
        })

    return {
        "key": cfg["key"],
        "name": name,
        "emoji": cfg.get("emoji", "📊"),
        "tagline": cfg.get("tagline", ""),
        "source": {"name": SOURCE_NAME, "url": SOURCE_URL},
        "scoring": {
            "version": "1.0",
            "note": "신뢰도 점수는 GenRank.com 공식 점수가 아니라 이 앱이 API v2 데이터를 자체 기준으로 조합한 참고 지표입니다.",
            "weights": {
                "consensus": {"max": 35, "label": "AI 합의도", "how": "6개 AI 모델 언급률의 평균과 고른 정도(표준편차)"},
                "stability": {"max": 25, "label": "순위 안정성", "how": "현재 방법론(v7.x) 3주간 순위 변동폭과 방향"},
                "sources": {"max": 20, "label": "출처 건강도", "how": "공공·언론·레퍼런스 출처 비중 (25% 이상이면 만점)"},
                "site": {"max": 20, "label": "공식 사이트 신뢰", "how": "AI 답변의 공식 사이트 직접 인용, 접근성, AI 크롤러 허용, 외부 링크"},
            },
        },
        "meta": {
            "api_version": meta.get("api_version", "v2"),
            "language": LANGUAGE,
            "methodology_version": meta.get("methodology_version"),
            "week_start": meta.get("week_start"),
            "generated_at": meta.get("generated_at"),
            "fetched_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        },
        "window": {
            "from_week": window.get("from_week"),
            "to_week": window.get("to_week"),
            "weeks": window.get("weeks", 4),
        },
        "weeks": weeks,
        "current_major": latest_major,
        "era_weeks": era_weeks,
        "category": {
            "key": cfg["key"], "name": name,
            "name_en": category_info.get("name_en"),
            "level": category_info.get("level"),
            "questions": safe_int(category_info.get("questions")),
            "regional_questions": safe_int(category_info.get("regional_questions")),
            "brands": safe_int(category_info.get("brands")),
            "ancestors": [{"key": a.get("key"), "name": a.get("name_ko")} for a in (detail.get("ancestors") or [])],
            "current_methodology_version": meta.get("methodology_version"),
            "weeks_measured": safe_int((detail.get("rollup") or {}).get("weeks_measured")),
        },
        "surfaces": surfaces,
        "brands": brands_out,
        "matrix": matrix_rows,
        "rankings": rankings_list,
        "rival_pairs": rival_pairs,
        "graph": {
            "nodes": graph_nodes,
            "edges": edges,
            "sources": [
                {"domain": d.get("domain"), "type": d.get("type"), "label": TYPE_KO.get(d.get("type"), d.get("type")),
                 "answers": safe_int(d.get("answers"))}
                for d in ((graph.get("sources") or {}).get("domains") or [])
            ],
        },
        "citations": {
            "week_start": citations.get("week_start"),
            "weeks": citations.get("weeks") or [],
            "answers": [
                {"model_id": a.get("model_id"), "model_name": surface_names.get(a.get("model_id"), a.get("model_id")),
                 "asked": safe_int(a.get("asked")), "answers": safe_int(a.get("answers")),
                 "cited_answers": safe_int(a.get("cited_answers")),
                 "cited_share": round4(safe_int(a.get("cited_answers")) / safe_int(a.get("answers"))) if safe_int(a.get("answers")) else 0.0}
                for a in (citations.get("answers") or [])
            ],
            "summary": cit_summary,
            "domains": cit_domains,
        },
        "questions": q_list,
    }


# ---------------------------------------------------------------------------
# 메인
# ---------------------------------------------------------------------------

def fetch_all(client: GenRankClient, fetch_only: bool = False) -> list[dict]:
    # 카테고리 트리 (이름 확인용)
    tree = client.get("/categories", {"limit": 1000})
    cat_by_key = {c.get("key"): c for c in tree.get("categories") or []}

    outputs = []
    total_cats = len(CATEGORIES)
    for ci, cfg in enumerate(CATEGORIES, 1):
        key = cfg["key"]
        cat_name = (cat_by_key.get(key) or {}).get("name_ko") or key
        print(f"[{ci}/{total_cats}] {key} ({cat_name}) 데이터 수집", flush=True)
        detail = client.get(f"/categories/{key}")
        matrix = client.get(f"/categories/{key}/matrix", {"limit": MATRIX_LIMIT})
        rankings = client.get(f"/categories/{key}/rankings", {"limit": RANKINGS_LIMIT})
        history = client.get(f"/categories/{key}/history", {"weeks": HISTORY_WEEKS, "top": HISTORY_TOP})
        graph = client.get(f"/categories/{key}/graph", {"nodes": GRAPH_NODES, "min_answers": 2, "domains": GRAPH_DOMAINS})
        citations = client.get(f"/categories/{key}/citations", {"limit": CITATIONS_LIMIT, "urls": CITATIONS_URLS})
        questions = client.get(f"/categories/{key}/questions", {"limit": QUESTIONS_LIMIT})

        rows = matrix.get("rows") or []
        overviews = {}
        for row in rows[:ENTITY_OVERVIEW_LIMIT]:
            eid = row.get("id")
            if not eid:
                continue
            overviews[eid] = client.get(f"/entities/{eid}/overview")

        raw = {
            "detail": detail, "matrix": matrix, "rankings": rankings, "history": history,
            "graph": graph, "citations": citations, "questions": questions, "overviews": overviews,
        }
        if fetch_only:
            print(f"  · 원본 캐시 완료 ({len(overviews)}개 브랜드 상세)", flush=True)
            continue
        data = build_category_data(cfg, raw)
        outputs.append(data)
        print(f"  · {cat_name}: 브랜드 {len(data['brands'])}개, 모델 {len(data['surfaces'])}개 정리 완료", flush=True)
    return outputs


def write_outputs(categories: list[dict]) -> None:
    (PUBLIC_DATA_DIR / "categories").mkdir(parents=True, exist_ok=True)
    latest = None
    index_cats = []
    for data in categories:
        path = PUBLIC_DATA_DIR / "categories" / f"{data['key']}.json"
        path.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        meta = data["meta"]
        if latest is None or str(meta.get("generated_at")) > str(latest.get("generated_at")):
            latest = meta
        top_brands = sorted(data["brands"], key=lambda b: b["score"]["total"], reverse=True)[:3]
        index_cats.append({
            "key": data["key"], "name": data["name"], "emoji": data["emoji"], "tagline": data["tagline"],
            "questions": data["category"]["questions"],
            "brands_total": data["category"]["brands"],
            "brands_analyzed": len(data["brands"]),
            "window": data["window"],
            "methodology_version": data["meta"]["methodology_version"],
            "top_brands": [
                {"id": b["id"], "name": b["name"], "rank": b["rank"],
                 "score": b["score"]["total"], "grade": b["score"]["grade"],
                 "archetype": b["consensus"]["archetype"], "archetype_label": b["consensus"]["archetype_label"]}
                for b in top_brands
            ],
            "archetype_counts": {
                k: sum(1 for b in data["brands"] if b["consensus"]["archetype"] == k)
                for k in ("consensus", "split", "steady", "leaning", "low")
            },
            "trusted_share": data["citations"]["summary"]["trusted_share"],
        })

    index = {
        "app": {
            "name": "사기 전에 AI 추천 신뢰도 체크기",
            "description": "GenRank.com API v2 한국어 인덱스 데이터로 브랜드별 AI 추천 신뢰도를 확인하는 앱",
        },
        "source": {"name": SOURCE_NAME, "url": SOURCE_URL},
        "meta": {
            "api_version": "v2",
            "language": LANGUAGE,
            "methodology_version": latest.get("methodology_version") if latest else None,
            "week_start": latest.get("week_start") if latest else None,
            "generated_at": latest.get("generated_at") if latest else None,
            "built_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        },
        "edition": {
            "from_week": index_cats[0]["window"]["from_week"] if index_cats else None,
            "to_week": index_cats[0]["window"]["to_week"] if index_cats else None,
        },
        "categories": index_cats,
    }
    (PUBLIC_DATA_DIR / "index.json").write_text(json.dumps(index, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"\n저장 완료: {PUBLIC_DATA_DIR / 'index.json'} + {len(categories)}개 카테고리 파일", flush=True)


def main() -> int:
    parser = argparse.ArgumentParser(description="GenRank API v2 데이터 스냅샷 생성")
    parser.add_argument("--refresh", action="store_true", help="원본 캐시를 무시하고 API에서 새로 받기")
    parser.add_argument("--fetch-only", action="store_true", help="원본 캐시만 채우고 파생 JSON은 만들지 않기")
    parser.add_argument("--cache-dir", default=str(RAW_CACHE_DIR), help="원본 응답 캐시 디렉터리 (기본 .cache/raw)")
    args = parser.parse_args()

    api_key = os.environ.get("GENRANK_API_KEY")
    if not api_key:
        print("오류: 환경변수 GENRANK_API_KEY 가 설정되어 있지 않습니다.", file=sys.stderr)
        print("  예) GENRANK_API_KEY=... python3 scripts/fetch_data.py", file=sys.stderr)
        return 2

    client = GenRankClient(api_key=api_key, raw_dir=Path(args.cache_dir), refresh=args.refresh)
    started = time.time()
    try:
        categories = fetch_all(client, fetch_only=args.fetch_only)
    except RuntimeError as e:
        print(f"오류: {e}", file=sys.stderr)
        return 1

    if args.fetch_only:
        print(f"\n원본 캐시 완료 — API 호출 {client.calls}회, 캐시 재사용 {client.cache_hits}회, {time.time() - started:.1f}s", flush=True)
        return 0

    write_outputs(categories)
    print(f"API 호출 {client.calls}회, 캐시 재사용 {client.cache_hits}회, {time.time() - started:.1f}s", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
