#!/usr/bin/env python3
"""
스냅샷·비밀값 검증 스크립트
============================
1) public/data/*.json 구조와 값이 정상인지 확인
2) 저장소 어디에도 GENRANK_API_KEY 값(또는 grk_ 형태의 키)이 들어가지 않았는지 확인
3) 정적 배포용 상대 경로가 유지되는지 확인

사용법:
    python3 scripts/validate_snapshot.py
    GENRANK_API_KEY=... python3 scripts/validate_snapshot.py   # 키 값 대조까지 수행
"""

from __future__ import annotations

import json
import os
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "public" / "data"
SKIP_DIRS = {".git", ".cache", "__pycache__", ".venv", "venv", "node_modules"}
TEXT_SUFFIXES = {".py", ".js", ".css", ".html", ".md", ".json", ".yml", ".yaml", ".txt", ".svg", ""}

errors: list[str] = []
warnings: list[str] = []


def err(msg: str) -> None:
    errors.append(msg)
    print(f"  ✗ {msg}")


def warn(msg: str) -> None:
    warnings.append(msg)
    print(f"  ! {msg}")


def check_data() -> dict:
    print("1) 데이터 스냅샷 점검")
    index_path = DATA_DIR / "index.json"
    if not index_path.exists():
        err("public/data/index.json 이 없습니다. scripts/fetch_data.py 를 먼저 실행하세요.")
        return {}
    idx = json.loads(index_path.read_text(encoding="utf-8"))
    for k in ("meta", "edition", "categories", "source"):
        if k not in idx:
            err(f"index.json 에 '{k}' 가 없습니다.")
    cats = idx.get("categories") or []
    if len(cats) < 6:
        err(f"카테고리가 6개 미만입니다: {len(cats)}")
    if not idx.get("edition", {}).get("from_week") or not idx.get("edition", {}).get("to_week"):
        err("index.json edition(from_week/to_week) 누락")
    if not idx.get("meta", {}).get("methodology_version"):
        err("index.json meta.methodology_version 누락")

    total_brands = 0
    total_domains = 0
    for c in cats:
        key = c["key"]
        p = DATA_DIR / "categories" / f"{key}.json"
        if not p.exists():
            err(f"카테고리 파일 누락: {p.name}")
            continue
        d = json.loads(p.read_text(encoding="utf-8"))
        if not d.get("name") or not d.get("brands") or not d.get("surfaces"):
            err(f"{key}: name/brands/surfaces 누락")
        brands = d.get("brands") or []
        surfaces = d.get("surfaces") or []
        if len(brands) < 10:
            err(f"{key}: 브랜드가 10개 미만 ({len(brands)})")
        if len(surfaces) < 4:
            err(f"{key}: 모델이 4개 미만 ({len(surfaces)})")
        if not (d.get("citations") or {}).get("domains"):
            err(f"{key}: citations.domains 비어 있음")
        if not d.get("rival_pairs"):
            err(f"{key}: rival_pairs 비어 있음")
        if not d.get("questions"):
            err(f"{key}: questions 비어 있음")
        if d.get("source", {}).get("name") != "GenRank.com":
            err(f"{key}: GenRank.com 출처 표기 누락")
        if not d.get("meta", {}).get("methodology_version") or not d.get("window", {}).get("from_week"):
            err(f"{key}: 방법론 버전/에디션 기간 누락")

        for b in brands:
            total_brands += 1
            sc = b.get("score") or {}
            if not isinstance(sc.get("total"), int) or not (0 <= sc["total"] <= 100):
                err(f"{key}/{b.get('name')}: score.total 범위 이상 ({sc.get('total')})")
            if sc.get("grade") not in ("A+", "A", "B", "C", "D"):
                err(f"{key}/{b.get('name')}: grade 이상 ({sc.get('grade')})")
            cons = b.get("consensus") or {}
            for field in ("mean_rate", "std_rate", "spread", "agreement"):
                v = cons.get(field)
                if v is None or v != v or v < 0 or v > 1.5:
                    err(f"{key}/{b.get('name')}: consensus.{field} 값 이상 ({v})")
            cells = b.get("cells") or []
            if len(cells) != len(surfaces):
                err(f"{key}/{b.get('name')}: cells 수 불일치 ({len(cells)} != {len(surfaces)})")
            for cell in cells:
                if cell["mentions"] > cell["trials"]:
                    err(f"{key}/{b.get('name')}: mentions > trials")
                if cell["trials"] and abs(cell["rate"] - cell["mentions"] / cell["trials"]) > 0.002:
                    err(f"{key}/{b.get('name')}: rate 계산 불일치")
            if not b.get("rank_stability", {}).get("series"):
                err(f"{key}/{b.get('name')}: rank_stability.series 누락")
        total_domains += len((d.get("citations") or {}).get("domains") or [])
        print(f"  ✓ {key:<34} 브랜드 {len(brands):>2} · 모델 {len(surfaces)} · 인용 도메인 {len((d.get('citations') or {}).get('domains') or [])}")

    print(f"  → 카테고리 {len(cats)}개 · 브랜드 {total_brands}개 · 인용 도메인 {total_domains}개")
    return {"categories": len(cats), "brands": total_brands, "domains": total_domains}


def check_secrets() -> None:
    print("2) 비밀값(API 키) 유출 점검")
    key = os.environ.get("GENRANK_API_KEY") or ""
    key_hits = 0
    pattern = re.compile(r"grk_[A-Za-z0-9]{8,}")
    pattern_hits = []
    for dirpath, dirnames, filenames in os.walk(ROOT):
        dirnames[:] = [d for d in dirnames if d not in SKIP_DIRS]
        for fn in filenames:
            p = Path(dirpath) / fn
            if p.suffix.lower() not in TEXT_SUFFIXES and p.name not in {"Gemini", ".nojekyll"}:
                continue
            try:
                text = p.read_text(encoding="utf-8", errors="ignore")
            except OSError:
                continue
            if key and key in text:
                key_hits += 1
                err(f"API 키 값이 파일에 포함됨: {p.relative_to(ROOT)}")
            for m in pattern.finditer(text):
                pattern_hits.append((str(p.relative_to(ROOT)), m.group(0)[:6] + "…"))
    if key_hits == 0:
        print("  ✓ GENRANK_API_KEY 값과 일치하는 문자열 없음" if key else "  · GENRANK_API_KEY 환경변수 미설정 — 키 값 대조 생략")
    if pattern_hits:
        for rel, frag in pattern_hits[:10]:
            err(f"grk_ 형태의 키로 보이는 문자열: {rel} ({frag})")
    else:
        print("  ✓ grk_ 형태의 API 키 문자열 없음")
    # 자주 쓰는 비밀 파일이 실수로 있는지
    for bad in (".env", "public/.env"):
        if (ROOT / bad).exists():
            warn(f"{bad} 파일이 존재합니다 (.gitignore 대상이지만 커밋 전 확인 권장)")
    gi = (ROOT / ".gitignore").read_text(encoding="utf-8") if (ROOT / ".gitignore").exists() else ""
    for token in (".env", ".cache", "__pycache__"):
        if token not in gi:
            err(f".gitignore 에 '{token}' 항목이 없습니다.")
    print("  ✓ .gitignore 에 .env / .cache / __pycache__ 포함")


def check_static_paths() -> None:
    print("3) 정적 배포 상대 경로 점검")
    html = (ROOT / "public" / "index.html").read_text(encoding="utf-8")
    for ref in ("styles.css", "app.js", "favicon.svg"):
        if f'./{ref}' not in html:
            err(f"index.html 에서 상대 경로 './{ref}' 를 찾지 못했습니다.")
    js = (ROOT / "public" / "app.js").read_text(encoding="utf-8")
    if "'./data'" not in js and '"./data"' not in js:
        err("app.js 의 데이터 경로가 상대 경로(./data)가 아닙니다.")
    if re.search(r'["\']/(data|styles\.css|app\.js)', html + js):
        err("루트 절대 경로('/data', '/styles.css' 등)가 있어 하위 경로 배포에서 깨질 수 있습니다.")
    for needle in ("GENRANK_API_KEY", "Bearer "):
        if needle in js or needle in html:
            err(f"클라이언트 코드에 '{needle}' 언급이 있습니다.")
    if (ROOT / ".github" / "workflows" / "pages.yml").exists():
        print("  ✓ .github/workflows/pages.yml 존재")
    else:
        warn(".github/workflows/pages.yml 이 없습니다.")
    print("  ✓ 상대 경로(./styles.css, ./app.js, ./data/...) 및 API 키 미포함 확인")


def main() -> int:
    print("GenRank 신뢰도 체크기 스냅샷 검증\n" + "=" * 44)
    stats = check_data()
    check_secrets()
    check_static_paths()
    print("\n" + "=" * 44)
    if errors:
        print(f"실패: 오류 {len(errors)}건, 경고 {len(warnings)}건")
        return 1
    print(f"통과: 오류 0건, 경고 {len(warnings)}건 · {stats}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
