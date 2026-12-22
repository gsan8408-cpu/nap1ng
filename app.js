/* ==========================================================================
   사기 전에 AI 추천 신뢰도 체크기 — app.js
   100% 정적(static) 앱: public/data/*.json (GenRank.com API v2 스냅샷)만 읽는다.
   API 키는 어디에도 사용되지 않는다.
   ========================================================================== */
(function () {
  'use strict';

  var DATA_BASE = './data';
  var SORT_OPTIONS = [
    { id: 'score', label: '신뢰도순' },
    { id: 'rank', label: 'GenRank 순위순' },
    { id: 'consensus', label: '합의도순' },
    { id: 'split', label: '갈림 많음순' }
  ];
  var MODEL_TINY = {
    'openai/gpt-6-luna': 'GPT-6',
    'serpapi/naver-ai-overview': '네이버 AI',
    'anthropic/claude-haiku-5.5': 'Claude',
    'google/gemini-3.5-flash-lite': 'Gemini',
    'serpapi/google-ai-overview': 'Google AI',
    'serpapi/naver-ai-mode': '네이버 탭'
  };
  var MODEL_SHORT = {
    'openai/gpt-6-luna': 'GPT-6 Luna',
    'serpapi/naver-ai-overview': '네이버 AI 브리핑',
    'anthropic/claude-haiku-5.5': 'Claude Haiku 5.5',
    'google/gemini-3.5-flash-lite': 'Gemini 3.5 Flash-Lite',
    'serpapi/google-ai-overview': 'Google AI Overviews',
    'serpapi/naver-ai-mode': '네이버 AI 탭'
  };
  var ARCH_ICON = { consensus: '✓', split: '⚡', steady: '≈', leaning: '◐', low: '–' };
  var TONE_COLOR = { great: '#0b8a7a', good: '#2458d6', warn: '#c2740a', weak: '#5c6b82', danger: '#c8332b' };
  var TYPE_GROUP_LABEL = { trusted: '신뢰 출처', mixed: '포털·디렉토리', low: '상업·커뮤니티' };

  var state = {
    index: null,
    cats: new Map(),
    view: { name: 'home' },
    sort: 'score',
    compare: {},
    search: { open: false, results: [], active: -1 },
    pendingScroll: null
  };
  var prevView = { name: 'loading' };
  var searchItems = [];
  var toastTimer = null;

  /* ------------------------------------------------------------------ utils */
  var ESC_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  function esc(v) {
    return String(v === null || v === undefined ? '' : v).replace(/[&<>"']/g, function (c) { return ESC_MAP[c]; });
  }
  function safeUrl(u) {
    var s = String(u || '');
    return /^https?:\/\//i.test(s) ? s : '#';
  }
  function fmtPct(rate, digits) {
    var d = digits === undefined ? 0 : digits;
    var n = (Number(rate) || 0) * 100;
    return n.toFixed(d) + '%';
  }
  function fmtPp(rate) { return Math.round((Number(rate) || 0) * 100) + '%p'; }
  function fmtNum(n) { return (Number(n) || 0).toLocaleString('ko-KR'); }
  function fmtWeight(w) { return Math.round(Number(w) || 0) + '%'; }
  function weekShort(iso) {
    if (!iso) return '';
    var p = String(iso).split('-');
    return p.length >= 3 ? (Number(p[1]) + '/' + Number(p[2])) : iso;
  }
  function dateDot(iso) {
    if (!iso) return '';
    var d = String(iso).slice(0, 10);
    return d.replace(/-/g, '.');
  }
  function norm(s) { return String(s === null || s === undefined ? '' : s).toLowerCase().replace(/\s+/g, ''); }
  function hasBatchim(word) {
    var s = String(word === null || word === undefined ? '' : word).trim();
    if (!s) return false;
    var code = s.charCodeAt(s.length - 1);
    if (code >= 0xac00 && code <= 0xd7a3) return (code - 0xac00) % 28 !== 0;
    var ch = s.charAt(s.length - 1).toLowerCase();
    if (ch >= 'a' && ch <= 'z') return 'lmn'.indexOf(ch) !== -1;
    if (ch >= '0' && ch <= '9') return '013678'.indexOf(ch) !== -1;
    return true;
  }
  function josa(word, withB, withoutB) { return String(word) + (hasBatchim(word) ? withB : withoutB); }
  var MODEL_EXTRA = {
    'google/gemini-3.5-flash-lite': { name: 'Gemini 3.5', sub: 'Flash-Lite' }
  };
  function syncHeaderHeight() {
    var header = document.querySelector('.site-header');
    if (!header) return;
    var h = header.offsetHeight || 0;
    if (h > 0) document.documentElement.style.setProperty('--header-h', h + 'px');
  }

  function modelShort(cat, modelId) {
    if (MODEL_SHORT[modelId]) return MODEL_SHORT[modelId];
    var s = (cat.surfaces || []).filter(function (x) { return x.model_id === modelId; })[0];
    return s ? s.name : String(modelId);
  }
  function modelTiny(cat, modelId) {
    if (MODEL_TINY[modelId]) return MODEL_TINY[modelId];
    var full = modelShort(cat, modelId);
    return full.length > 10 ? full.slice(0, 9) + '…' : full;
  }
  function surfaceFor(cat, modelId) {
    return (cat.surfaces || []).filter(function (s) { return s.model_id === modelId; })[0] || null;
  }
  function topCell(b) {
    var cells = (b.cells || []).slice().sort(function (x, y) { return y.rate - x.rate || y.mentions - x.mentions; });
    return cells[0] || { model_id: '', rate: 0, mentions: 0, trials: 0 };
  }
  function lowCell(b) {
    var cells = (b.cells || []).slice().sort(function (x, y) { return x.rate - y.rate || x.mentions - y.mentions; });
    return cells[0] || { model_id: '', rate: 0, mentions: 0, trials: 0 };
  }
  function groupShares(types) {
    var g = { trusted: 0, mixed: 0, low: 0 };
    (types || []).forEach(function (t) { g[t.group] = (g[t.group] || 0) + (Number(t.share) || 0); });
    return g;
  }
  function showToast(msg) {
    var el = document.getElementById('toast');
    if (!el) return;
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.hidden = true; }, 2600);
  }

  /* ------------------------------------------------------------------ data */
  function loadAll() {
    return fetch(DATA_BASE + '/index.json', { cache: 'no-cache' }).then(function (r) {
      if (!r.ok) throw new Error('index.json HTTP ' + r.status);
      return r.json();
    }).then(function (idx) {
      state.index = idx;
      return Promise.all((idx.categories || []).map(function (c) {
        return fetch(DATA_BASE + '/categories/' + encodeURIComponent(c.key) + '.json', { cache: 'no-cache' })
          .then(function (r) {
            if (!r.ok) throw new Error(c.key + ' HTTP ' + r.status);
            return r.json();
          })
          .then(function (data) { state.cats.set(c.key, data); });
      }));
    }).then(function () {
      buildSearchIndex();
    });
  }

  function buildSearchIndex() {
    searchItems = [];
    (state.index.categories || []).forEach(function (c) {
      searchItems.push({
        type: 'category', key: c.key, name: c.name, emoji: c.emoji, sub: c.tagline || '카테고리 전체 보기',
        hay: norm(c.name + ' ' + c.key + ' ' + (c.tagline || ''))
      });
      var cat = state.cats.get(c.key);
      if (!cat) return;
      (cat.brands || []).forEach(function (b) {
        var tokens = (b.search_tokens && b.search_tokens.length ? b.search_tokens : [b.name]);
        searchItems.push({
          type: 'brand', key: c.key, catName: c.name, emoji: c.emoji, id: b.id, name: b.name,
          sub: '#' + b.rank + ' · ' + c.name, score: b.score.total, grade: b.score.grade, tone: b.score.tone,
          hay: norm([b.name].concat(tokens).concat([c.name]).join(' '))
        });
      });
    });
  }

  /* ---------------------------------------------------------------- routing */
  function parseHash() {
    var raw = String(location.hash || '').replace(/^#/, '');
    var parts = raw.split('/').filter(Boolean).map(function (p) { try { return decodeURIComponent(p); } catch (e) { return p; } });
    if (parts[0] === 'c' && parts[1] && state.cats.has(parts[1])) {
      var view = { name: 'category', key: parts[1], brandId: null };
      if (parts[2] === 'b' && parts[3]) view.brandId = parts[3];
      return view;
    }
    return { name: 'home' };
  }
  function go(hash) {
    if (location.hash === hash) { onRoute(); }
    else { location.hash = hash; }
  }
  function catHash(key, brandId) {
    var h = '#/c/' + encodeURIComponent(key);
    if (brandId) h += '/b/' + encodeURIComponent(brandId);
    return h;
  }
  function closeModal() {
    if (state.view.name === 'category' && state.view.brandId) {
      go(catHash(state.view.key));
    }
  }
  function onRoute() {
    if (!state.index) return;
    var next = parseHash();
    var sameCat = prevView.name === 'category' && next.name === 'category' && prevView.key === next.key;
    var modalChanging = !(prevView.name === 'category' && next.name === 'category' && prevView.key === next.key && prevView.brandId === next.brandId);
    state.view = next;
    closeSearch();
    if (next.name === 'category') ensureCompare(next.key);
    render();
    if (!sameCat) window.scrollTo(0, 0);
    if (next.brandId) {
      document.body.style.overflow = 'hidden';
      if (modalChanging) {
        var closeBtn = document.querySelector('.modal-close');
        if (closeBtn) closeBtn.focus({ preventScroll: true });
      }
    } else {
      document.body.style.overflow = '';
      if (prevView.name === 'category' && prevView.brandId && prevView.key === next.key) {
        // 모달 닫힘: 초점을 원래 브랜드 카드로 되돌린다
        var card = document.querySelector('[data-action="open-brand"][data-brand="' + cssEscape(prevView.brandId) + '"]');
        if (card) card.focus({ preventScroll: true });
      }
    }
    if (state.pendingScroll) {
      var targetId = state.pendingScroll;
      state.pendingScroll = null;
      requestAnimationFrame(function () {
        var el = document.getElementById(targetId);
        if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    }
    prevView = next;
  }
  function cssEscape(s) { return String(s).replace(/["\\]/g, '\\$&'); }

  function ensureCompare(key) {
    var cat = state.cats.get(key);
    if (!cat) return;
    var byRank = (cat.brands || []).slice().sort(function (a, b) { return (a.rank === null ? 999 : a.rank) - (b.rank === null ? 999 : b.rank); });
    var cur = state.compare[key];
    var validA = cur && (cat.brands || []).some(function (b) { return b.id === cur.a; });
    var validB = cur && (cat.brands || []).some(function (b) { return b.id === cur.b; });
    if (!validA || !validB) {
      state.compare[key] = { a: byRank[0] ? byRank[0].id : null, b: byRank[1] ? byRank[1].id : null };
    }
  }
  function getCompare(cat) {
    ensureCompare(cat.key);
    return state.compare[cat.key] || { a: null, b: null };
  }

  /* ---------------------------------------------------------------- render */
  function render() {
    var main = document.getElementById('main');
    if (!state.index) return;
    renderHeaderMeta();
    renderFooter();
    var v = state.view;
    if (v.name === 'category') {
      main.innerHTML = renderCategory(v.key);
    } else {
      main.innerHTML = renderHome();
    }
    renderModal();
    syncHeaderHeight();
  }

  function renderHeaderMeta() {
    var idx = state.index;
    var chip = document.getElementById('editionChip');
    if (chip && idx) {
      chip.innerHTML = '<b>' + esc(idx.meta.week_start) + '</b> 에디션 · 방법론 v' + esc(idx.meta.methodology_version) + ' · <span class="nowrap">GenRank.com</span>';
      chip.setAttribute('title', 'GenRank.com 한국어 인덱스 · 4주 집계(' + (idx.edition.from_week || '') + ' ~ ' + (idx.edition.to_week || '') + ')');
    }
  }
  function renderFooter() {
    var idx = state.index;
    if (!idx) return;
    var meta = document.getElementById('footerMeta');
    if (meta) {
      meta.innerHTML = ' · 한국어 인덱스 · 에디션 ' + esc(idx.edition.from_week) + ' ~ ' + esc(idx.edition.to_week) +
        ' · 방법론 v' + esc(idx.meta.methodology_version) + ' · API v' + esc(idx.meta.api_version) +
        ' · 스냅샷 ' + esc(dateDot(idx.meta.built_at)) + ' ' + esc(String(idx.meta.built_at || '').slice(11, 16)) + ' UTC';
    }
    var note = document.getElementById('footerNote');
    if (note) {
      note.textContent = '이 앱의 신뢰도 점수·등급(A+~D)은 GenRank.com의 공식 점수가 아니라, GenRank.com 공개 API v2 데이터를 이 앱이 자체 기준(합의도 35 · 순위 안정성 25 · 출처 건강도 20 · 공식 사이트 신뢰 20)으로 조합한 참고 지표입니다. 수치와 인용 출처의 최신 내용은 GenRank.com에서 확인하세요.';
    }
  }

  /* -------------------------------------------------------------- home view */
  function renderHome() {
    var idx = state.index;
    var totalBrands = 0;
    state.cats.forEach(function (c) { totalBrands += (c.brands || []).length; });
    var hl = computeHighlights();

    var html = '';
    html += '<section class="hero">' +
      '<span class="eyebrow">GenRank.com API v2 · 한국어 인덱스 · ' + esc(idx.meta.week_start) + ' 에디션</span>' +
      '<h1>사기 전에, <span class="hl">AI 추천 신뢰도</span>부터<br>확인하세요</h1>' +
      '<p class="lede">AI 6개 모델이 같은 브랜드를 고르는지, 순위가 흔들리지 않는지, 어떤 출처를 보고 추천하는지 — ' +
      'GenRank.com의 실제 데이터를 한 장의 <b>신뢰도 성적표</b>로 정리했어요.</p>' +
      '<div class="hero-stats">' +
        '<div class="hero-stat"><strong>' + (idx.categories || []).length + '개</strong><span>일상 카테고리</span></div>' +
        '<div class="hero-stat"><strong>' + totalBrands + '개</strong><span>브랜드 성적표</span></div>' +
        '<div class="hero-stat"><strong>6개 AI</strong><span>모델 합의도 · v' + esc(idx.meta.methodology_version) + '</span></div>' +
      '</div>' +
    '</section>';

    html += '<section class="section" aria-labelledby="homeCatsTitle">' +
      '<div class="section-head"><div><h2 id="homeCatsTitle">어떤 걸 사기 전인가요?</h2>' +
      '<p class="section-desc">카테고리를 고르면 브랜드별 신뢰도 성적표와 1:1 맞대결이 열립니다. 위 검색창에서 브랜드를 바로 찾을 수도 있어요.</p></div></div>' +
      '<div class="cat-grid">' + (idx.categories || []).map(renderCatCard).join('') + '</div>' +
    '</section>';

    html += '<section class="section" aria-labelledby="homeHlTitle">' +
      '<div class="section-head"><div><h2 id="homeHlTitle">데이터가 말해주는 오늘의 발견</h2>' +
      '<p class="section-desc">실제 GenRank.com 4주 데이터에서 뽑은 눈에 띄는 대목이에요.</p></div></div>' +
      '<div class="highlight-grid">' + renderHighlights(hl) + '</div>' +
    '</section>';

    html += renderMethodSection();
    return html;
  }

  function renderCatCard(c) {
    var top = (c.top_brands || [])[0];
    var archCounts = c.archetype_counts || {};
    var chips = '';
    if (archCounts.consensus) chips += '<span class="pill tone-consensus">✓ 안정 픽 ' + archCounts.consensus + '</span>';
    if (archCounts.split) chips += '<span class="pill tone-split">⚡ 갈림길 ' + archCounts.split + '</span>';
    if (!chips) chips = '<span class="pill">' + c.brands_analyzed + '개 브랜드 분석</span>';
    return '<a class="cat-card" href="#/c/' + encodeURIComponent(c.key) + '">' +
      '<div class="cat-card-top">' +
        '<span class="cat-emoji" aria-hidden="true">' + esc(c.emoji) + '</span>' +
        '<div><h3>' + esc(c.name) + '</h3><p class="cat-tag">' + esc(c.tagline) + '</p></div>' +
        '<svg class="cat-arrow" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>' +
      '</div>' +
      '<div class="cat-card-meta">' + chips +
        '<span class="meta-chip">출처 신뢰 ' + fmtPct(c.trusted_share, 0) + '</span>' +
      '</div>' +
      (top ? '<div class="cat-card-foot"><span class="cat-top-brand">신뢰도 1위 <b>' + esc(top.name) + '</b> · ' + top.score + '점 ' + esc(top.grade) + '</span>' +
        '<span class="grade grade-' + esc(top.tone || toneFromGrade(top.grade)) + '">' + esc(top.grade) + '</span></div>' : '') +
    '</a>';
  }
  function toneFromGrade(g) {
    return { 'A+': 'great', 'A': 'good', 'B': 'warn', 'C': 'weak', 'D': 'danger' }[g] || 'weak';
  }

  function computeHighlights() {
    var all = [];
    state.cats.forEach(function (cat) {
      (cat.brands || []).forEach(function (b) { all.push({ cat: cat, b: b }); });
    });
    var cBest = all.filter(function (x) { return x.b.consensus.mean_rate >= 0.15; })
      .sort(function (a, b) { return b.b.consensus.consensus_strength - a.b.consensus.consensus_strength; })[0];
    var sBest = all.filter(function (x) { return x.b.rank !== null && x.b.rank <= 3 && x.b.consensus.mean_rate >= 0.15; })
      .sort(function (a, b) { return b.b.consensus.spread - a.b.consensus.spread; })[0];
    var catsArr = [];
    state.cats.forEach(function (c) { catsArr.push(c); });
    catsArr.sort(function (a, b) { return b.citations.summary.trusted_share - a.citations.summary.trusted_share; });
    var siteBest = all.filter(function (x) { return x.b.site && x.b.site.available && x.b.site.cited_answers > 0; })
      .sort(function (a, b) { return b.b.site.cited_answers - a.b.site.cited_answers; })[0];
    return { cBest: cBest, sBest: sBest, catBest: catsArr[0], catWorst: catsArr[catsArr.length - 1], siteBest: siteBest };
  }

  function renderHighlights(hl) {
    var out = '';
    if (hl.cBest) {
      var x = hl.cBest; var c = x.b.consensus;
      out += highlightCard('teal', '가장 고른 추천', x.b.name + ' · ' + x.cat.name,
        '6개 모델 평균 언급률 ' + fmtPct(c.mean_rate) + ', 모델 간 편차는 단 ' + fmtPp(c.std_rate) + '. ' +
        '어느 AI에게 물어도 비슷하게 추천받는 브랜드예요.',
        '합의 지수 ' + c.consensus_strength.toFixed(2) + ' · 신뢰도 ' + x.b.score.total + '점',
        x.cat, x.b);
    }
    if (hl.sBest) {
      var sx = hl.sBest; var sb = sx.b.consensus;
      var top = topCell(sx.b); var low = lowCell(sx.b);
      out += highlightCard('amber', '가장 갈리는 추천', sx.b.name + ' · ' + sx.cat.name,
        josa(modelTiny(sx.cat, top.model_id), '은', '는') + ' ' + fmtPct(top.rate) + '를 추천했지만 ' +
        josa(modelTiny(sx.cat, low.model_id), '은', '는') + ' ' + fmtPct(low.rate) + '에 그쳤어요. 어떤 AI를 쓰느냐에 따라 결론이 바뀝니다.',
        '격차 ' + fmtPp(sb.spread) + ' · 표준편차 ' + fmtPp(sb.std_rate),
        sx.cat, sx.b);
    }
    if (hl.catBest && hl.catWorst) {
      out += highlightCard('violet', '출처가 가장 건강한 카테고리', hl.catBest.name + ' ' + fmtPct(hl.catBest.citations.summary.trusted_share, 1),
        'AI 답변이 인용한 출처 중 공공·언론·레퍼런스 비중이 가장 높아요. 반대로 ' + josa(hl.catWorst.name, '은', '는') +
        ' ' + fmtPct(hl.catWorst.citations.summary.trusted_share, 1) + '로 블로그·커뮤니티 의존도가 높습니다.',
        'GenRank.com 인용 도메인 유형 분석',
        hl.catBest, null);
    }
    if (hl.siteBest) {
      var sbx = hl.siteBest;
      out += highlightCard('', '공식 사이트가 가장 많이 인용된 브랜드', sbx.b.name + ' · ' + sbx.cat.name,
        '최근 4주 AI 답변에서 공식 사이트(' + sbx.b.site.host + ')가 직접 ' + sbx.b.site.cited_answers + '회 인용됐어요. ' +
        '광고성 글보다 공식 정보를 근거로 추천받는다는 신호입니다.',
        'AI 크롤러 ' + sbx.b.site.crawler_open + '/' + sbx.b.site.crawler_total + '종 허용 · 외부 링크 ' + fmtNum(sbx.b.site.linking_domains) + '개 도메인',
        sbx.cat, sbx.b);
    }
    return out || '<div class="empty-note">표시할 하이라이트가 없습니다.</div>';
  }

  function highlightCard(kind, kicker, title, body, foot, cat, brand) {
    var attrs = brand
      ? ' data-action="open-brand" data-cat="' + esc(cat.key) + '" data-brand="' + esc(brand.id) + '"'
      : ' data-action="open-category" data-cat="' + esc(cat.key) + '"';
    return '<button type="button" class="highlight ' + kind + '"' + attrs + '>' +
      '<span class="hl-kicker">' + esc(kicker) + '</span>' +
      '<span class="hl-title">' + esc(title) + '</span>' +
      '<span class="hl-body">' + esc(body) + '</span>' +
      '<span class="hl-foot">' + esc(foot) + '</span>' +
    '</button>';
  }

  function renderMethodSection() {
    var idx = state.index;
    return '<section class="section" aria-labelledby="methodTitle">' +
      '<div class="section-head"><div><h2 id="methodTitle">신뢰도 점수는 이렇게 계산해요</h2>' +
      '<p class="section-desc">100점 만점 · 네 가지 신호를 더합니다. GenRank.com 공식 점수가 아닌 이 앱의 참고 지표예요.</p></div></div>' +
      '<div class="pillars">' +
        '<div class="pillar"><div class="p-top"><span class="p-name">AI 합의도</span><span class="p-pts">35점</span></div><p>6개 AI 모델의 언급률 평균과 고른 정도(표준편차). 모두가 비슷하게 꼽을수록 높아요.</p></div>' +
        '<div class="pillar"><div class="p-top"><span class="p-name">순위 안정성</span><span class="p-pts">25점</span></div><p>현재 방법론(v' + esc(idx.meta.methodology_version) + ') 기준 최근 3주간 순위 변동폭. 흔들리지 않을수록 높아요.</p></div>' +
        '<div class="pillar"><div class="p-top"><span class="p-name">출처 건강도</span><span class="p-pts">20점</span></div><p>이 브랜드를 언급한 AI 답변이 인용한 출처 중 공공·언론·레퍼런스 비중. 25% 이상이면 만점이에요.</p></div>' +
        '<div class="pillar"><div class="p-top"><span class="p-name">공식 사이트 신뢰</span><span class="p-pts">20점</span></div><p>AI 답변의 공식 사이트 직접 인용, 사이트 접근성, AI 크롤러 허용, 외부 링크 수를 봐요.</p></div>' +
      '</div>' +
      '<details class="method-details"><summary>계산 방식과 데이터 한계 자세히 보기</summary>' +
        '<div class="method-body">' +
          '<ul>' +
            '<li><b>데이터 범위</b>: GenRank.com API v2 한국어 인덱스 · 4주 집계 ' + esc(idx.edition.from_week) + ' ~ ' + esc(idx.edition.to_week) +
              ' · 방법론 v' + esc(idx.meta.methodology_version) + '. 카테고리별 상위 15개 브랜드(매트릭스)와 상위 10개 브랜드의 상세(공식 사이트·출처·공동 언급)를 분석합니다.</li>' +
            '<li><b>AI 합의도</b>: 모델별 언급률 p = 언급 수 ÷ 측정 문항 수(4주). 평균이 높고 표준편차가 낮을수록 높은 점수입니다. 언급률 격차가 18%p 이상이면 "AI별 의견 갈림길"로 분류해요.</li>' +
            '<li><b>순위 안정성</b>: 메이저 방법론 버전이 같은 최근 3개 에디션만 비교합니다(2026-12-06 이전은 방법론 v4.x로 기준이 달라 제외). 순위 변동이 0이면 25점 만점, 신규 진입은 중립 처리해요.</li>' +
            '<li><b>출처 건강도</b>: GenRank.com이 분류한 도메인 유형 중 public·reference·media를 "신뢰 출처"로 묶어 비중을 봅니다. 브랜드별 4주 인용 출처가 기준이며, 25% 이상이면 20점 만점이에요.</li>' +
            '<li><b>공식 사이트 신뢰</b>: site.cited_answers(공식 사이트 직접 인용), HTTPS 응답 상태, AI 검색 크롤러(robots.txt) 허용 비율, sitemap/llms.txt 유무, 외부 링크 도메인 수를 합산합니다. 공식 사이트 정보가 없으면 중립 0.5(10점)로 계산해요.</li>' +
            '<li><b>한계</b>: 이 점수는 구매 결정을 대신하지 않는 참고 지표입니다. 가격·혜택·계약 조건은 공식 채널에서 확인하세요.</li>' +
          '</ul>' +
          '<div class="disclaimer">데이터 출처: <a href="https://www.genrank.com" target="_blank" rel="noopener noreferrer">GenRank.com</a> — AI 답변에서 브랜드가 언급된 정도와 인용 출처를 집계한 한국어 인덱스입니다. 스냅샷 생성: ' + esc(dateDot(idx.meta.built_at)) + '. 키가 필요한 실시간 호출은 이 앱(정적 사이트)에 포함되어 있지 않습니다.</div>' +
        '</div>' +
      '</details>' +
    '</section>';
  }

  /* ---------------------------------------------------------- category view */
  function sortBrands(brands, mode) {
    var arr = (brands || []).slice();
    if (mode === 'rank') {
      arr.sort(function (a, b) { return (a.rank === null ? 999 : a.rank) - (b.rank === null ? 999 : b.rank); });
    } else if (mode === 'consensus') {
      arr.sort(function (a, b) { return b.consensus.consensus_strength - a.consensus.consensus_strength || a.rank - b.rank; });
    } else if (mode === 'split') {
      arr.sort(function (a, b) { return b.consensus.spread - a.consensus.spread || a.rank - b.rank; });
    } else {
      arr.sort(function (a, b) { return b.score.total - a.score.total || a.rank - b.rank; });
    }
    return arr;
  }

  function renderCategory(key) {
    var cat = state.cats.get(key);
    if (!cat) return '<div class="error-state"><h2>카테고리를 찾을 수 없어요.</h2><button class="btn" data-action="go-home">홈으로</button></div>';
    var brands = cat.brands || [];
    var summary = cat.citations.summary || {};
    var archCounts = { consensus: 0, split: 0, steady: 0, leaning: 0, low: 0 };
    brands.forEach(function (b) { archCounts[b.consensus.archetype] = (archCounts[b.consensus.archetype] || 0) + 1; });
    var sortedBrands = sortBrands(brands, state.sort);
    var firstQ = (cat.questions || [])[0];

    var html = '';
    html += '<nav class="breadcrumb" aria-label="위치">' +
      '<button type="button" class="crumb-back" data-action="go-home">← 모든 카테고리</button><span aria-hidden="true">/</span><span>' + esc(cat.name) + '</span></nav>';

    html += '<section class="card cat-hero" aria-labelledby="catTitle">' +
      '<div class="cat-hero-top">' +
        '<span class="cat-emoji" aria-hidden="true">' + esc(cat.emoji) + '</span>' +
        '<div><h1 id="catTitle">' + esc(cat.name) + '</h1><p class="cat-tag">' + esc(cat.tagline) + '</p></div>' +
      '</div>' +
      '<div class="cat-meta-row">' +
        '<span class="meta-chip">AI 질문 ' + esc(cat.category.questions) + '개</span>' +
        '<span class="meta-chip">상위 ' + brands.length + ' / 전체 ' + fmtNum(cat.category.brands) + '개 브랜드 분석</span>' +
        '<span class="meta-chip">GenRank.com · 4주 ' + esc(weekShort(cat.window.from_week)) + '~' + esc(weekShort(cat.window.to_week)) + '</span>' +
        '<span class="meta-chip">방법론 v' + esc(cat.meta.methodology_version) + '</span>' +
      '</div>' +
      '<div class="cat-summary-grid">' +
        '<div class="summary-tile"><strong>' + fmtPct(summary.trusted_share, 1) + '</strong><span>카테고리 신뢰 출처 비중</span></div>' +
        '<div class="summary-tile"><strong>' + (archCounts.consensus + archCounts.steady) + '개</strong><span>고르게 꼽히는 브랜드</span></div>' +
        '<div class="summary-tile"><strong>' + (archCounts.split + archCounts.leaning) + '개</strong><span>AI별 의견이 갈리는 브랜드</span></div>' +
        '<div class="summary-tile"><strong>' + fmtPct((cat.citations.answers || []).reduce(function (s, a) { return s + a.cited_share; }, 0) / Math.max(1, (cat.citations.answers || []).length), 0) + '</strong><span>답변의 출처 인용률(평균)</span></div>' +
      '</div>' +
      (firstQ ? '<p class="small muted">AI에게 가장 많이 묻는 질문: “' + esc(firstQ.text) + '”</p>' : '') +
    '</section>';

    html += '<nav class="subnav" aria-label="이 카테고리 섹션 바로가기">' +
      '<button type="button" data-action="scroll" data-target="scorecards">① 성적표</button>' +
      '<button type="button" data-action="scroll" data-target="heatmap">② AI 합의도</button>' +
      '<button type="button" data-action="scroll" data-target="split">안정 픽 vs 갈림길</button>' +
      '<button type="button" data-action="scroll" data-target="rivals">공동 언급 라이벌</button>' +
      '<button type="button" data-action="scroll" data-target="stability">③ 순위 안정성</button>' +
      '<button type="button" data-action="scroll" data-target="sources">④ 출처 건강도</button>' +
      '<button type="button" data-action="scroll" data-target="compare">⑤ 1:1 맞대결</button>' +
    '</nav>';

    /* 1. scorecards */
    html += '<section class="section" id="scorecards" aria-labelledby="scoreTitle">' +
      '<div class="section-head"><div><h2 id="scoreTitle"><span class="step">1</span>브랜드 신뢰도 성적표</h2>' +
      '<p class="section-desc">사기 전에 볼 4가지 신호를 합친 점수예요. 카드를 누르면 상세 성적표가 열립니다.</p></div></div>' +
      '<div class="sort-row" role="group" aria-label="성적표 정렬">' +
        '<span class="sort-label">정렬</span>' +
        SORT_OPTIONS.map(function (o) {
          return '<button type="button" class="sort-chip" data-action="sort" data-sort="' + o.id + '" aria-pressed="' + (state.sort === o.id ? 'true' : 'false') + '">' + esc(o.label) + '</button>';
        }).join('') +
      '</div>' +
      '<div class="brand-grid">' + sortedBrands.map(function (b) { return renderBrandCard(cat, b); }).join('') + '</div>' +
      '<p class="tiny muted" style="margin-top:10px">점수 = AI 합의도 35 + 순위 안정성 25 + 출처 건강도 20 + 공식 사이트 신뢰 20. GenRank.com 공식 점수가 아닌 이 앱의 참고 지표입니다.</p>' +
    '</section>';

    /* 2. heatmap */
    html += renderHeatmapSection(cat);

    /* split vs consensus */
    html += renderSplitSection(cat);

    /* rivals */
    html += renderRivalsSection(cat);

    /* 3. stability */
    html += renderStabilitySection(cat);

    /* 4. sources */
    html += renderSourcesSection(cat);

    /* questions */
    if ((cat.questions || []).length) html += renderQuestionsSection(cat);

    /* 5. compare */
    html += renderCompareSection(cat);

    return html;
  }

  function renderBrandCard(cat, b) {
    var c = b.consensus;
    var bd = b.score.breakdown;
    var arch = c.archetype;
    function metric(label, pts, max) {
      var w = Math.max(0, Math.min(100, (pts / max) * 100));
      return '<div class="bc-metric">' +
        '<div class="bc-metric-top"><span>' + esc(label) + '</span><b>' + Math.round(pts) + '/' + max + '</b></div>' +
        '<div class="bc-metric-bar"><i style="width:' + w.toFixed(1) + '%"></i></div>' +
      '</div>';
    }
    return '<button type="button" class="brand-card" data-action="open-brand" data-cat="' + esc(cat.key) + '" data-brand="' + esc(b.id) + '" aria-label="' + esc(b.name) + ' 신뢰도 성적표 자세히 보기">' +
      '<div class="bc-head">' +
        '<span class="bc-rank">#' + esc(b.rank === null ? '-' : b.rank) + '</span>' +
        '<div class="bc-title">' +
          '<span class="bc-name">' + esc(b.name) + '</span>' +
          '<div class="bc-tags"><span class="pill tone-' + esc(arch) + '">' + ARCH_ICON[arch] + ' ' + esc(c.archetype_label) + '</span>' +
            (b.rank_stability && b.rank_stability.direction !== 'none' ? '<span class="pill">' + esc(b.rank_stability.direction_label) + '</span>' : '') +
          '</div>' +
        '</div>' +
        '<div class="bc-score"><span class="score-num">' + b.score.total + '<small>점</small></span><span class="grade grade-' + esc(b.score.tone) + '">' + esc(b.score.grade) + '</span></div>' +
      '</div>' +
      '<div class="bc-bar tone-' + esc(b.score.tone) + '"><i style="width:' + Math.max(2, b.score.total) + '%"></i></div>' +
      '<div class="bc-metrics">' +
        metric('AI 합의도', bd.consensus.points, 35) +
        metric('순위 안정성', bd.stability.points, 25) +
        metric('출처 건강도', bd.sources.points, 20) +
        metric('공식 사이트', bd.site.points, 20) +
      '</div>' +
      '<div class="bc-foot"><span>' + esc(consensusInsight(cat, b)) + '</span><span class="bc-cta">성적표 보기 →</span></div>' +
    '</button>';
  }

  function consensusInsight(cat, b) {
    var c = b.consensus;
    if (c.archetype === 'split' || c.archetype === 'leaning') {
      var top = topCell(b); var low = lowCell(b);
      return modelTiny(cat, top.model_id) + ' ' + fmtPct(top.rate) + ' ↔ ' + modelTiny(cat, low.model_id) + ' ' + fmtPct(low.rate);
    }
    return '6개 모델 평균 ' + fmtPct(c.mean_rate) + ' 언급 · 편차 ' + fmtPp(c.std_rate);
  }

  function heatColor(t) {
    // #eef4ff -> #1746d1
    var lo = [238, 244, 255], hi = [23, 70, 209];
    var r = Math.round(lo[0] + (hi[0] - lo[0]) * t);
    var g = Math.round(lo[1] + (hi[1] - lo[1]) * t);
    var b = Math.round(lo[2] + (hi[2] - lo[2]) * t);
    return 'rgb(' + r + ',' + g + ',' + b + ')';
  }

  function renderHeatmapSection(cat) {
    var brands = (cat.brands || []).slice().sort(function (a, b) { return (a.rank === null ? 999 : a.rank) - (b.rank === null ? 999 : b.rank); });
    var maxRate = 0.01;
    brands.forEach(function (b) { (b.cells || []).forEach(function (c) { if (c.rate > maxRate) maxRate = c.rate; }); });
    var cap = Math.max(0.3, maxRate);

    var head = '<tr><th scope="col">브랜드 (GenRank 순위)</th>' +
      (cat.surfaces || []).map(function (s) {
        return '<th scope="col" title="' + esc(s.name) + '">' + esc(modelTiny(cat, s.model_id)) +
          '<span class="th-weight">가중치 ' + fmtWeight(s.weight) + '</span></th>';
      }).join('') + '</tr>';

    var body = brands.map(function (b) {
      var cells = (cat.surfaces || []).map(function (s) {
        var c = (b.cells || []).filter(function (x) { return x.model_id === s.model_id; })[0];
        if (!c) return '<td class="hm-cell"><div class="hm-chip" style="background:#f1f4f9;color:#9aa8bd">–</div></td>';
        var rate = Number(c.rate) || 0;
        var t = Math.max(0, Math.min(1, rate / cap));
        var bg = rate === 0 ? '#f1f4f9' : heatColor(0.10 + 0.90 * t);
        var fg = t > 0.52 && rate > 0 ? '#ffffff' : (rate === 0 ? '#9aa8bd' : '#16305e');
        var label = b.name + ' · ' + s.name + ': ' + c.mentions + '/' + c.trials + '회 언급 (' + fmtPct(rate) + ')';
        return '<td class="hm-cell"><div class="hm-chip" style="background:' + bg + ';color:' + fg + '" title="' + esc(label) + '" aria-label="' + esc(label) + '">' + fmtPct(rate) + '</div></td>';
      }).join('');
      return '<tr>' +
        '<th scope="row"><button type="button" class="row-btn" data-action="open-brand" data-cat="' + esc(cat.key) + '" data-brand="' + esc(b.id) + '">' +
          '<span class="hm-rank">' + esc(b.rank === null ? '-' : b.rank) + '</span>' +
          '<span class="hm-arch ' + esc(b.consensus.archetype) + '" title="' + esc(b.consensus.archetype_label) + '"></span>' +
          '<span class="hm-name">' + esc(b.name) + '</span>' +
        '</button></th>' + cells + '</tr>';
    }).join('');

    return '<section class="section" id="heatmap" aria-labelledby="heatTitle">' +
      '<div class="section-head"><div><h2 id="heatTitle"><span class="step">2</span>AI 합의도 히트맵</h2>' +
      '<p class="section-desc">숫자는 각 AI 모델이 이 브랜드를 답변에서 <b>언급한 비율</b>(언급 수 ÷ 측정 문항 수)이에요. 진할수록 그 모델이 더 많이 추천합니다.</p></div></div>' +
      '<div class="card" style="padding:8px"><div class="table-scroll"><table class="heatmap">' +
        '<caption class="sr-only">' + esc(cat.name) + ' 브랜드별 AI 모델 언급률 매트릭스 (GenRank.com, 4주 ' + esc(cat.window.from_week) + '~' + esc(cat.window.to_week) + ', 방법론 v' + esc(cat.meta.methodology_version) + ')</caption>' +
        '<thead>' + head + '</thead><tbody>' + body + '</tbody>' +
      '</table></div></div>' +
      '<div class="heatmap-legend">' +
        '<span class="legend-scale">언급률 <i style="background:#f1f4f9"></i>0%' +
          '<i style="background:' + heatColor(0.25) + '"></i><i style="background:' + heatColor(0.5) + '"></i>' +
          '<i style="background:' + heatColor(0.75) + '"></i><i style="background:' + heatColor(1) + '"></i>' + fmtPct(cap) + '</span>' +
        '<span class="legend-dot"><span class="hm-arch consensus"></span>모두가 꼽은 안정 픽</span>' +
        '<span class="legend-dot"><span class="hm-arch split"></span>AI별 의견 갈림길</span>' +
        '<span class="legend-dot"><span class="hm-arch leaning"></span>일부 AI 집중 추천</span>' +
        '<span class="legend-dot"><span class="hm-arch steady"></span>고르게 언급됨</span>' +
      '</div>' +
      '<p class="tiny muted" style="margin-top:6px">표 머리글의 가중치(%)는 GenRank.com이 각 모델에 두는 비중입니다. 출처: GenRank.com</p>' +
    '</section>';
  }

  function miniBarsHtml(b, mode) {
    var cells = (b.cells || []);
    var max = 0.05;
    cells.forEach(function (c) { if (c.rate > max) max = c.rate; });
    var topId = topCell(b).model_id;
    var lowId = lowCell(b).model_id;
    var mean = b.consensus.mean_rate;
    return '<div class="mini-bars" aria-hidden="true">' + cells.map(function (c) {
      var h = Math.max(8, Math.round(Math.min(100, (c.rate / max) * 100)));
      var cls = '';
      if (mode === 'split') {
        if (c.model_id === topId && c.rate > 0) cls = 'hi';
        else if (c.model_id === lowId) cls = 'lo';
        else cls = 'mid';
      } else {
        cls = c.rate >= mean ? 'hi' : 'mid';
      }
      return '<i class="' + cls + '" style="height:' + h + '%" title="' + esc(fmtPct(c.rate)) + '"></i>';
    }).join('') + '</div>';
  }

  function renderSplitSection(cat) {
    var brands = cat.brands || [];
    var picks = brands.filter(function (b) { return b.consensus.archetype === 'consensus' || b.consensus.archetype === 'steady'; })
      .sort(function (a, b) {
        var pa = a.consensus.archetype === 'consensus' ? 0 : 1;
        var pb = b.consensus.archetype === 'consensus' ? 0 : 1;
        return pa - pb || b.consensus.consensus_strength - a.consensus.consensus_strength || a.rank - b.rank;
      }).slice(0, 5);
    var splits = brands.filter(function (b) { return b.consensus.archetype === 'split' || b.consensus.archetype === 'leaning'; })
      .sort(function (a, b) {
        var pa = a.consensus.archetype === 'split' ? 0 : 1;
        var pb = b.consensus.archetype === 'split' ? 0 : 1;
        return pa - pb || b.consensus.spread - a.consensus.spread || a.rank - b.rank;
      }).slice(0, 5);

    function item(b, mode) {
      var c = b.consensus;
      var sub;
      if (mode === 'split') {
        var top = topCell(b); var low = lowCell(b);
        sub = modelTiny(cat, top.model_id) + ' ' + fmtPct(top.rate) + ' ↔ ' + modelTiny(cat, low.model_id) + ' ' + fmtPct(low.rate) + ' · 격차 ' + fmtPp(c.spread);
      } else {
        sub = '평균 ' + fmtPct(c.mean_rate) + ' · 편차 ' + fmtPp(c.std_rate) + ' · 합의 ' + c.consensus_strength.toFixed(2);
      }
      return '<button type="button" class="pick-item" data-action="open-brand" data-cat="' + esc(cat.key) + '" data-brand="' + esc(b.id) + '">' +
        '<div class="pick-main"><div class="pick-name"><span class="r">#' + esc(b.rank) + '</span> ' + esc(b.name) + '</div>' +
        '<div class="pick-sub">' + esc(sub) + '</div></div>' +
        '<div class="pick-bars">' + miniBarsHtml(b, mode) + '</div>' +
        '<div class="pick-score"><b>' + b.score.total + '</b><span>' + esc(b.score.grade) + '등급</span></div>' +
      '</button>';
    }

    return '<section class="section" id="split" aria-labelledby="splitTitle">' +
      '<div class="section-head"><div><h2 id="splitTitle">모두가 꼽은 안정 픽 vs AI별 의견 갈림길</h2>' +
      '<p class="section-desc">왼쪽은 어느 모델에게 물어도 비슷하게 추천받는 브랜드, 오른쪽은 모델에 따라 추천이 갈리는 브랜드예요. 작은 막대 6개는 모델별 언급률입니다.</p></div></div>' +
      '<div class="duo-grid">' +
        '<div class="card panel">' +
          '<div class="panel-head"><h3>✓ 모두가 꼽은 안정 픽</h3><span class="count">' + picks.length + '개</span></div>' +
          '<div class="pick-list">' + (picks.length ? picks.map(function (b) { return item(b, 'pick'); }).join('') : '<div class="empty-note">이 카테고리에는 고른 추천을 받은 브랜드가 없어요.</div>') + '</div>' +
        '</div>' +
        '<div class="card panel">' +
          '<div class="panel-head"><h3>⚡ AI별 의견 갈림길</h3><span class="count">' + splits.length + '개</span></div>' +
          '<div class="pick-list">' + (splits.length ? splits.map(function (b) { return item(b, 'split'); }).join('') : '<div class="empty-note">모델 간 의견 차이가 큰 브랜드는 없어요.</div>') + '</div>' +
        '</div>' +
      '</div>' +
    '</section>';
  }

  function renderRivalsSection(cat) {
    var pairs = (cat.rival_pairs || []).slice(0, 8);
    var byId = {};
    (cat.brands || []).forEach(function (b) { byId[b.id] = b; });
    var maxAns = pairs.length ? pairs[0].answers : 1;
    var rows = pairs.map(function (e, i) {
      var both = byId[e.a] && byId[e.b];
      var w = Math.max(5, Math.round((e.answers / Math.max(1, maxAns)) * 100));
      return '<div class="rival">' +
        '<span class="hm-rank">' + (i + 1) + '</span>' +
        '<div class="rival-names"><button type="button" class="row-link" data-action="open-brand" data-cat="' + esc(cat.key) + '" data-brand="' + esc(e.a) + '"' + (byId[e.a] ? '' : ' disabled') + '>' + esc(e.a_name) + '</button>' +
          '<span class="vs">↔</span>' +
          '<button type="button" class="row-link" data-action="open-brand" data-cat="' + esc(cat.key) + '" data-brand="' + esc(e.b) + '"' + (byId[e.b] ? '' : ' disabled') + '>' + esc(e.b_name) + '</button></div>' +
        '<div class="rival-bar-wrap"><div class="rival-bar"><i style="width:' + w + '%"></i></div>' +
          '<div class="rival-meta">' + e.answers + '개 답변 · ' + e.surfaces + '/6 모델</div></div>' +
        '<button type="button" class="btn small match-btn" data-action="compare-pair" data-cat="' + esc(cat.key) + '" data-a="' + esc(e.a) + '" data-b="' + esc(e.b) + '"' +
          (both ? '' : ' disabled title="상세 성적표가 있는 상위 10개 브랜드끼리만 맞대결할 수 있어요"') + '>맞대결</button>' +
      '</div>';
    }).join('');
    return '<section class="section" id="rivals" aria-labelledby="rivalsTitle">' +
      '<div class="section-head"><div><h2 id="rivalsTitle">자주 함께 거론되는 라이벌</h2>' +
      '<p class="section-desc">같은 AI 답변에서 나란히 언급된 횟수(4주 공동 언급 그래프)예요. 실제 구매 고민은 이 라이벌끼리 갈리는 경우가 많죠.</p></div></div>' +
      '<div class="card" style="padding:6px 12px">' + (rows ? '<div class="rival-list">' + rows + '</div>' : '<div class="empty-note">공동 언급 데이터가 없어요.</div>') + '</div>' +
      '<p class="tiny muted" style="margin-top:6px">출처: GenRank.com 공동 언급 그래프(최근 4주 · 상위 ' + (cat.graph.nodes || []).length + '개 브랜드)</p>' +
    '</section>';
  }

  function dirClass(direction) {
    return { rising: 'dir-rising', falling: 'dir-falling', steady: 'dir-steady', new: 'dir-new' }[direction] || '';
  }
  function dirIcon(direction) {
    return { rising: '▲', falling: '▼', steady: '•', new: '＋' }[direction] || '•';
  }

  function renderStabilitySection(cat) {
    var brands = (cat.brands || []).slice().sort(function (a, b) { return a.rank - b.rank; });
    var rows = brands.map(function (b) {
      var rs = b.rank_stability || {};
      var ranks = rs.ranks || [];
      var seq = ranks.map(function (r, i) {
        var arrow = i > 0 ? '<span class="arrow" aria-hidden="true">→</span>' : '';
        return arrow + '<span class="rk' + (i === ranks.length - 1 ? ' now' : '') + '">' + r + '위</span>';
      }).join('');
      var spanTxt = rs.span === null || rs.span === undefined ? '–' : (rs.span === 0 ? '변동 없음' : rs.span + '계단');
      return '<tr>' +
        '<td><button type="button" class="row-link" data-action="open-brand" data-cat="' + esc(cat.key) + '" data-brand="' + esc(b.id) + '">' + esc(b.name) + '</button></td>' +
        '<td><span class="rank-seq">' + (seq || '–') + '</span></td>' +
        '<td class="nowrap">' + esc(spanTxt) + '</td>' +
        '<td class="nowrap"><span class="dir-badge ' + dirClass(rs.direction) + '">' + dirIcon(rs.direction) + ' ' + esc(rs.direction_label || '–') + '</span> <span class="tiny muted">' + esc(rs.stability_label || '') + '</span></td>' +
      '</tr>';
    }).join('');
    var eraTxt = (cat.era_weeks || []).map(weekShort).join(' → ');
    return '<section class="section" id="stability" aria-labelledby="stabTitle">' +
      '<div class="section-head"><div><h2 id="stabTitle"><span class="step">3</span>순위 안정성 — 최근 3주 흐름</h2>' +
      '<p class="section-desc">같은 방법론(v' + esc(cat.current_major) + '.x)으로 측정된 최근 3개 에디션(' + esc(eraTxt) + ')의 GenRank 순위 변화예요. 흔들리지 않으면 신뢰할 수 있는 추천이에요.</p></div></div>' +
      '<div class="card" style="padding:4px 0"><div class="table-scroll" style="padding:0 8px"><table class="stab-table">' +
        '<thead><tr><th scope="col">브랜드</th><th scope="col">최근 3주 순위</th><th scope="col">변동폭</th><th scope="col">흐름</th></tr></thead>' +
        '<tbody>' + rows + '</tbody>' +
      '</table></div></div>' +
      '<p class="tiny muted" style="margin-top:6px">2026-12-06 에디션부터 방법론이 v4.x → v7.x로 바뀌어, 그 이전 순위는 추세 비교에서 제외했어요. 9주 전체 그래프는 각 브랜드 성적표에서 볼 수 있습니다.</p>' +
    '</section>';
  }

  function stackedBarHtml(trusted, mixed, low) {
    function seg(cls, v) {
      if (v <= 0.0001) return '';
      return '<i class="' + cls + '" style="width:' + (v * 100).toFixed(1) + '%"></i>';
    }
    return '<div class="stack-bar" role="img" aria-label="신뢰 출처 ' + fmtPct(trusted, 1) + ', 포털·디렉토리 ' + fmtPct(mixed, 1) + ', 상업·커뮤니티 ' + fmtPct(low, 1) + '">' +
      seg('seg-trusted', trusted) + seg('seg-mixed', mixed) + seg('seg-low', low) + '</div>';
  }
  function stackLegendHtml(trusted, mixed, low) {
    return '<div class="stack-legend">' +
      '<span><i class="seg-trusted"></i>신뢰 출처(공공·언론·레퍼런스) <b>' + fmtPct(trusted, 1) + '</b></span>' +
      '<span><i class="seg-mixed"></i>포털·디렉토리 <b>' + fmtPct(mixed, 1) + '</b></span>' +
      '<span><i class="seg-low"></i>상업·커뮤니티·기타 <b>' + fmtPct(low, 1) + '</b></span>' +
    '</div>';
  }
  function typeChipsHtml(types) {
    return '<div class="type-chips">' + (types || []).map(function (t) {
      if (!t.responses) return '';
      return '<span class="type-chip g-' + esc(t.group) + '">' + esc(t.label) + ' <b>' + t.responses + '</b></span>';
    }).join('') + '</div>';
  }

  function renderSourcesSection(cat) {
    var cit = cat.citations || {};
    var s = cit.summary || {};
    var g = groupShares(s.types || []);
    var cov = (cit.answers || []).slice().sort(function (a, b) {
      var ia = (cat.surfaces || []).map(function (x) { return x.model_id; }).indexOf(a.model_id);
      var ib = (cat.surfaces || []).map(function (x) { return x.model_id; }).indexOf(b.model_id);
      return ia - ib;
    });
    var covHtml = cov.map(function (a) {
      return '<div class="cov-row"><span class="cov-name" title="' + esc(a.model_name) + '">' + esc(modelTiny(cat, a.model_id)) + '</span>' +
        '<div class="cov-bar"><i style="width:' + Math.round((a.cited_share || 0) * 100) + '%"></i></div>' +
        '<span class="cov-val">' + a.cited_answers + '/' + a.answers + ' 답변</span></div>';
    }).join('');

    var domains = (cit.domains || []).slice(0, 10).map(function (d) {
      var urls = (d.urls || []).map(function (u) {
        return '<a href="' + esc(safeUrl(u.url)) + '" target="_blank" rel="noopener noreferrer">' + esc(u.title || u.url) + '</a>';
      }).join('');
      return '<div class="domain-item">' +
        '<div class="domain-top"><span class="domain-name">' + esc(d.domain) + '</span>' +
          '<span class="type-chip g-' + esc(d.group) + '">' + esc(d.label) + '</span>' +
          '<span class="domain-stats">' + d.responses + '개 답변 · ' + d.questions + '개 문항 · ' + d.models + '/6 모델</span></div>' +
        (urls ? '<div class="domain-urls">' + urls + '</div>' : '') +
      '</div>';
    }).join('');

    return '<section class="section" id="sources" aria-labelledby="srcTitle">' +
      '<div class="section-head"><div><h2 id="srcTitle"><span class="step">4</span>출처 건강도 — 무엇을 보고 추천하나</h2>' +
      '<p class="section-desc">AI 답변이 인용한 도메인을 GenRank.com 유형 분류로 묶었어요. 공공·언론·레퍼런스(신뢰 출처) 비중이 높을수록 추천 근거가 건강합니다.</p></div></div>' +
      '<div class="source-layout">' +
        '<div class="card panel">' +
          '<div class="panel-head"><h3>이 카테고리 출처 구성</h3><span class="count">' + esc(dateDot(cit.week_start)) + ' 주</span></div>' +
          stackedBarHtml(g.trusted, g.mixed, g.low) +
          stackLegendHtml(g.trusted, g.mixed, g.low) +
          typeChipsHtml(s.types || []) +
          '<div style="margin-top:6px"><h4 class="small" style="font-weight:800;margin-bottom:6px">모델별 출처 인용률</h4><div class="cov-list">' + (covHtml || '<div class="empty-note">데이터 없음</div>') + '</div></div>' +
          '<p class="tiny muted">인용률 = 해당 모델의 답변 중 하나 이상의 출처를 인용한 비율. 유형 합계 ' + (s.total_responses || 0) + '건.</p>' +
        '</div>' +
        '<div class="card panel">' +
          '<div class="panel-head"><h3>가장 많이 인용된 도메인 · 실제 링크</h3><span class="count">상위 ' + Math.min(10, (cit.domains || []).length) + '개</span></div>' +
          '<div class="domain-list">' + (domains || '<div class="empty-note">인용 데이터가 없어요.</div>') + '</div>' +
          '<p class="tiny muted">링크는 AI 답변이 실제로 인용한 페이지예요(외부 사이트). 출처: GenRank.com</p>' +
        '</div>' +
      '</div>' +
    '</section>';
  }

  function intentKo(i) {
    return { best: '추천', compare: '비교', choose: '선택', transactional: '거래' }[i] || '질문';
  }
  function renderQuestionsSection(cat) {
    return '<section class="section" id="questions" aria-labelledby="qTitle">' +
      '<div class="section-head"><div><h2 id="qTitle">AI에게 많이 묻는 질문</h2>' +
      '<p class="section-desc">이 카테고리에서 GenRank.com이 추적하는 실제 질문이에요. 내 고민과 비슷한 질문이 있는지 보세요.</p></div></div>' +
      '<div class="q-chips">' + (cat.questions || []).map(function (q, i) {
        return '<span class="q-chip"><b>Q' + (i + 1) + '</b>' + esc(q.text) + '</span>';
      }).join('') + '</div>' +
    '</section>';
  }

  /* -------------------------------------------------------------- compare */
  function renderCompareSection(cat) {
    var c = getCompare(cat);
    var byRank = (cat.brands || []).slice().sort(function (a, b) { return a.rank - b.rank; });
    function options(selected) {
      return byRank.map(function (b) {
        return '<option value="' + esc(b.id) + '"' + (b.id === selected ? ' selected' : '') + '>#' + esc(b.rank) + ' ' + esc(b.name) + '</option>';
      }).join('');
    }
    return '<section class="section" id="compare" aria-labelledby="cmpTitle">' +
      '<div class="section-head"><div><h2 id="cmpTitle"><span class="step">5</span>두 브랜드 1:1 맞대결</h2>' +
      '<p class="section-desc">같은 카테고리 안에서 두 브랜드를 골라 보세요. AI 모델별로 어느 쪽을 더 추천하는지, 의견이 갈리는지 바로 보여드려요.</p></div></div>' +
      '<div class="card" style="padding:14px">' +
        '<div class="compare-controls">' +
          '<label for="cmpA">브랜드 A<select id="cmpA">' + options(c.a) + '</select></label>' +
          '<button type="button" class="swap-btn" data-action="compare-swap" aria-label="두 브랜드 맞바꾸기">⇄</button>' +
          '<label for="cmpB">브랜드 B<select id="cmpB">' + options(c.b) + '</select></label>' +
        '</div>' +
        '<div id="comparePanel">' + renderComparePanel(cat) + '</div>' +
      '</div>' +
    '</section>';
  }

  function renderComparePanel(cat) {
    var c = getCompare(cat);
    var a = (cat.brands || []).filter(function (b) { return b.id === c.a; })[0];
    var b = (cat.brands || []).filter(function (b) { return b.id === c.b; })[0];
    if (!a || !b) return '<div class="cmp-empty">비교할 브랜드를 선택해 주세요.</div>';
    if (a.id === b.id) return '<div class="cmp-empty">서로 다른 두 브랜드를 선택해 주세요. (A와 B가 같아요)</div>';

    var rows = (cat.surfaces || []).map(function (s) {
      var ca = (a.cells || []).filter(function (x) { return x.model_id === s.model_id; })[0] || { rate: 0, mentions: 0, trials: 0 };
      var cb = (b.cells || []).filter(function (x) { return x.model_id === s.model_id; })[0] || { rate: 0, mentions: 0, trials: 0 };
      return { s: s, ra: Number(ca.rate) || 0, rb: Number(cb.rate) || 0, ma: ca.mentions || 0, mb: cb.mentions || 0, ta: ca.trials || 0, tb: cb.trials || 0 };
    });

    var aWins = 0, bWins = 0, ties = 0;
    rows.forEach(function (r) {
      if (r.ra > r.rb) aWins++; else if (r.rb > r.ra) bWins++; else ties++;
    });
    var n = rows.length;
    var verdict;
    if (aWins === n) {
      verdict = { cls: 'good', icon: '🏆', title: a.name + ' · ' + (ties === 0 ? 'AI 만장일치 추천' : '전 모델 우세'),
        sub: n + '개 모델 모두에서 ' + b.name + '보다 언급률이 높아요.' + (ties ? ' (' + ties + '개 모델 동률)' : '') };
    } else if (bWins === n) {
      verdict = { cls: 'good', icon: '🏆', title: b.name + ' · ' + (ties === 0 ? 'AI 만장일치 추천' : '전 모델 우세'),
        sub: n + '개 모델 모두에서 ' + a.name + '보다 언급률이 높아요.' + (ties ? ' (' + ties + '개 모델 동률)' : '') };
    } else if (ties === n) {
      verdict = { cls: 'neutral', icon: '🤝', title: '두 브랜드가 모든 모델에서 동률',
        sub: '6개 모델의 언급률이 완전히 같아요. 취향·가격·위치로 고르세요.' };
    } else if (aWins > 0 && bWins === 0) {
      verdict = { cls: 'info', icon: '↗', title: a.name + ' 우세 (' + aWins + '개 모델 앞섬' + (ties ? ' · ' + ties + '개 동률' : '') + ')',
        sub: josa(b.name, '이', '가') + ' 앞서는 모델은 없어요.' };
    } else if (bWins > 0 && aWins === 0) {
      verdict = { cls: 'info', icon: '↗', title: b.name + ' 우세 (' + bWins + '개 모델 앞섬' + (ties ? ' · ' + ties + '개 동률' : '') + ')',
        sub: josa(a.name, '이', '가') + ' 앞서는 모델은 없어요.' };
    } else {
      verdict = { cls: 'warn', icon: '⚡', title: '모델별 호불호 갈림 (' + a.name + ' ' + aWins + ' : ' + b.name + ' ' + bWins + (ties ? ' · 동률 ' + ties : '') + ')',
        sub: 'AI 모델마다 더 많이 추천하는 브랜드가 달라요. 어떤 AI를 쓰느냐에 따라 결론이 바뀝니다.' };
    }

    var rowsHtml = rows.map(function (r) {
      var sum = r.ra + r.rb;
      var wa = sum > 0 ? (r.ra / sum) * 100 : 0;
      var wb = sum > 0 ? (r.rb / sum) * 100 : 0;
      var aWin = r.ra > r.rb, bWin = r.rb > r.ra;
      var equal = r.ra === r.rb;
      return '<div class="cmp-row">' +
        '<div class="cmp-pct' + (aWin ? ' win' : '') + '">' + fmtPct(r.ra) + '</div>' +
        '<div class="cmp-mid">' +
          '<div class="cmp-model" title="' + esc(r.s.name) + '">' + esc(modelShort(cat, r.s.model_id)) + '</div>' +
          '<div class="tug' + (equal ? ' equal' : '') + '" role="img" aria-label="' + esc(r.s.name) + ': ' + esc(a.name) + ' ' + fmtPct(r.ra) + ', ' + esc(b.name) + ' ' + fmtPct(r.rb) + '">' +
            '<div class="a" style="width:' + wa.toFixed(1) + '%"></div>' +
            '<div class="b" style="width:' + wb.toFixed(1) + '%"></div>' +
          '</div>' +
        '</div>' +
        '<div class="cmp-pct right' + (bWin ? ' win' : '') + '">' + fmtPct(r.rb) + '</div>' +
      '</div>';
    }).join('');

    var diff = a.score.total - b.score.total;
    var diffTxt = diff === 0 ? '두 브랜드 신뢰도 점수가 같아요.' : ('신뢰도 점수는 ' + (diff > 0 ? josa(a.name, '이', '가') + ' ' + diff + '점 더 높아요.' : josa(b.name, '이', '가') + ' ' + Math.abs(diff) + '점 더 높아요.'));

    function head(brand, side) {
      return '<div class="cmp-brand ' + side + '">' +
        '<div class="cb-name">#' + esc(brand.rank) + ' ' + esc(brand.name) + '</div>' +
        '<div class="cb-meta">' + esc(brand.consensus.archetype_label) + '</div>' +
        '<div class="cb-score"><span class="score-num">' + brand.score.total + '<small>점</small></span><span class="grade grade-' + esc(brand.score.tone) + '">' + esc(brand.score.grade) + '</span></div>' +
      '</div>';
    }

    return '<div class="cmp-heads">' + head(a, 'left') + '<span class="cmp-vs" aria-hidden="true">VS</span>' + head(b, 'right') + '</div>' +
      '<div class="verdict ' + verdict.cls + '"><span class="v-icon" aria-hidden="true">' + verdict.icon + '</span><span>' + esc(verdict.title) + '<small>' + esc(verdict.sub) + '</small></span></div>' +
      '<div class="cmp-rows">' + rowsHtml + '</div>' +
      '<p class="tiny muted" style="margin-top:10px">숫자 = 해당 모델의 4주 언급률(언급 수 ÷ 측정 문항 수) · ' + esc(dateDot(cat.window.from_week)) + '~' + esc(dateDot(cat.window.to_week)) + ' · 방법론 v' + esc(cat.meta.methodology_version) + ' · ' + esc(diffTxt) + '</p>';
  }

  function updateComparePanel() {
    if (state.view.name !== 'category') return;
    var cat = state.cats.get(state.view.key);
    var panel = document.getElementById('comparePanel');
    if (panel && cat) panel.innerHTML = renderComparePanel(cat);
  }

  /* ----------------------------------------------------------- brand modal */
  function renderModal() {
    var root = document.getElementById('modalRoot');
    var v = state.view;
    if (!root) return;
    if (v.name !== 'category' || !v.brandId) { root.innerHTML = ''; return; }
    var cat = state.cats.get(v.key);
    if (!cat) { root.innerHTML = ''; return; }
    var b = (cat.brands || []).filter(function (x) { return x.id === v.brandId; })[0];
    if (!b) { root.innerHTML = ''; return; }

    root.innerHTML = '<div class="modal-backdrop" data-action="modal-backdrop">' +
      '<article class="modal" role="dialog" aria-modal="true" aria-labelledby="modalTitle">' +
        '<div class="modal-top">' +
          '<button type="button" class="modal-close" data-action="close-modal" aria-label="성적표 닫기">✕</button>' +
          '<div class="modal-title-wrap">' +
            '<div class="mt-eyebrow">' + esc(cat.emoji) + ' ' + esc(cat.name) + ' · GenRank 종합 #' + esc(b.rank) + ' / ' + fmtNum(cat.category.brands) + '</div>' +
            '<h2 id="modalTitle">' + esc(b.name) + ' 신뢰도 성적표</h2>' +
          '</div>' +
        '</div>' +
        '<div class="modal-body">' +
          renderModalHero(cat, b) +
          renderModalConsensus(cat, b) +
          renderModalStability(cat, b) +
          renderModalSources(cat, b) +
          renderModalSite(cat, b) +
          renderModalRivals(cat, b) +
          renderModalChecklist(cat, b) +
          renderModalQuestions(cat, b) +
        '</div>' +
      '</article>' +
    '</div>';
  }

  function renderModalHero(cat, b) {
    var bd = b.score.breakdown;
    var ringLen = 2 * Math.PI * 42;
    var dash = (b.score.total / 100) * ringLen;
    var color = TONE_COLOR[b.score.tone] || '#2458d6';
    var host = (b.site && b.site.available) ? b.site.host : (b.website || null);
    var c = b.consensus;
    var rs = b.rank_stability || {};

    function bdRow(label, pts, max) {
      var w = Math.max(0, Math.min(100, (pts / max) * 100));
      return '<div class="bd-row"><span class="bd-name">' + esc(label) + '</span>' +
        '<div class="bd-bar"><i style="width:' + w.toFixed(1) + '%"></i></div>' +
        '<span class="bd-pts">' + Math.round(pts) + '<small>/' + max + '</small></span></div>';
    }
    return '<section class="card report-hero">' +
      '<div class="report-hero-top">' +
        '<div class="rh-main">' +
          '<div class="report-tags">' +
            '<span class="pill tone-' + esc(c.archetype) + '">' + ARCH_ICON[c.archetype] + ' ' + esc(c.archetype_label) + '</span>' +
            '<span class="pill">GenRank #' + esc(b.rank) + '</span>' +
            (rs.direction ? '<span class="pill ' + (rs.direction === 'falling' ? 'tone-split' : '') + '">' + dirIcon(rs.direction) + ' ' + esc(rs.direction_label) + '</span>' : '') +
          '</div>' +
          '<h3 class="report-brand" style="margin-top:8px">' + esc(b.name) + '</h3>' +
          (b.description ? '<p class="report-desc">' + esc(b.description) + '</p>' : '') +
          (host ? '<p style="margin-top:6px"><a class="site-link" href="' + esc(safeUrl('https://' + host)) + '" target="_blank" rel="noopener noreferrer">' + esc(host) + ' ↗</a></p>' : '') +
        '</div>' +
        '<div class="ring-wrap" role="img" aria-label="신뢰도 점수 ' + b.score.total + '점, 100점 만점, ' + esc(b.score.grade) + '등급">' +
          '<svg viewBox="0 0 100 100" aria-hidden="true">' +
            '<circle class="ring-bg" cx="50" cy="50" r="42" fill="none" stroke-width="9"></circle>' +
            '<circle class="ring-fg" cx="50" cy="50" r="42" fill="none" stroke-width="9" stroke="' + color + '" stroke-dasharray="' + dash.toFixed(2) + ' ' + ringLen.toFixed(2) + '"></circle>' +
          '</svg>' +
          '<div class="ring-center"><div><b>' + b.score.total + '</b><span>/100</span></div></div>' +
        '</div>' +
      '</div>' +
      '<div class="grade-line"><span class="grade grade-' + esc(b.score.tone) + '">' + esc(b.score.grade) + '</span>' +
        '<span class="gl-text"><b>' + esc(b.score.grade_label) + '</b> — ' + esc(b.score.grade_desc) + '</span></div>' +
      '<div class="breakdown">' +
        bdRow('AI 합의도', bd.consensus.points, 35) +
        bdRow('순위 안정성', bd.stability.points, 25) +
        bdRow('출처 건강도', bd.sources.points, 20) +
        bdRow('공식 사이트', bd.site.points, 20) +
      '</div>' +
      '<div class="modal-actions">' +
        '<button type="button" class="btn small primary" data-action="compare-with" data-cat="' + esc(cat.key) + '" data-brand="' + esc(b.id) + '">⇄ 이 브랜드로 1:1 맞대결</button>' +
        '<button type="button" class="btn small" data-action="close-modal">카테고리로 돌아가기</button>' +
      '</div>' +
      '<p class="tiny muted">위 점수는 GenRank.com 공식 점수가 아니라 이 앱이 GenRank.com API v2 데이터로 계산한 참고 지표입니다.</p>' +
    '</section>';
  }

  function consensusLead(cat, b) {
    var c = b.consensus;
    var top = topCell(b); var low = lowCell(b);
    var n = c.scored_models || 6;
    if (c.archetype === 'consensus') {
      return n + '개 모델이 모두 고르게 추천했어요. 평균 언급률 ' + fmtPct(c.mean_rate) + ', 모델 간 편차는 ' + fmtPp(c.std_rate) + '에 불과합니다.';
    }
    if (c.archetype === 'split') {
      return '추천이 모델마다 갈립니다. ' + josa(modelShort(cat, top.model_id), '은', '는') + ' ' + fmtPct(top.rate) + '로 적극 추천하지만, ' +
        josa(modelShort(cat, low.model_id), '은', '는') + ' ' + fmtPct(low.rate) + '에 그쳤어요(격차 ' + fmtPp(c.spread) + ').';
    }
    if (c.archetype === 'leaning') {
      return '평균 언급률은 ' + fmtPct(c.mean_rate) + '지만 ' + modelShort(cat, top.model_id) + '(' + fmtPct(top.rate) + ') 쪽에 추천이 쏠려 있어요. 모델 간 격차 ' + fmtPp(c.spread) + '.';
    }
    if (c.archetype === 'steady') {
      return '언급률은 ' + fmtPct(c.mean_rate) + '로 높지 않지만, ' + n + '개 모델이 비슷하게 언급해요(편차 ' + fmtPp(c.std_rate) + ').';
    }
    return 'AI 답변에서 언급이 거의 없어요(평균 ' + fmtPct(c.mean_rate) + ').';
  }

  function renderModalConsensus(cat, b) {
    var c = b.consensus;
    var cells = (cat.surfaces || []).map(function (s) {
      var cell = (b.cells || []).filter(function (x) { return x.model_id === s.model_id; })[0];
      return { s: s, cell: cell || { rate: 0, mentions: 0, trials: 0, model_id: s.model_id } };
    });
    var rows = cells.map(function (x) {
      var cell = x.cell;
      var rate = Number(cell.rate) || 0;
      var isTop = c.top_model === x.s.model_id && rate > 0;
      var isZero = (cell.mentions || 0) === 0;
      var w = rate > 0 ? Math.max(6, rate * 100) : 2;
      var extra = MODEL_EXTRA[x.s.model_id];
      var mName = extra ? extra.name : modelShort(cat, x.s.model_id);
      var mSub = extra && extra.sub ? extra.sub + ' · ' : '';
      return '<div class="model-row' + (isTop ? ' is-top' : '') + (isZero ? ' is-zero' : '') + '">' +
        '<div class="m-name">' + esc(mName) + '<small>' + esc(mSub) + '가중치 ' + fmtWeight(x.s.weight) + '</small></div>' +
        '<div class="m-bar"><i style="width:' + Math.min(100, w).toFixed(1) + '%"></i></div>' +
        '<div class="m-val">' + fmtPct(rate) + '<small>' + (cell.mentions || 0) + '/' + (cell.trials || 0) + '회</small></div>' +
      '</div>';
    }).join('');

    return '<section class="card r-section">' +
      '<div class="r-section-head"><h3><span class="r-step">1</span>AI 합의도 · 의견 갈림길</h3>' +
        '<span class="pill tone-' + esc(c.archetype) + '">' + ARCH_ICON[c.archetype] + ' ' + esc(c.archetype_label) + '</span></div>' +
      '<p class="r-lead">' + esc(consensusLead(cat, b)) + '</p>' +
      '<div class="model-list">' + rows + '</div>' +
      '<p class="tiny muted">막대 = 모델이 이 브랜드를 언급한 비율(언급 수 ÷ 측정 문항 수) · 4주 ' + esc(dateDot(cat.window.from_week)) + '~' + esc(dateDot(cat.window.to_week)) +
        ' · 평균 ' + fmtPct(c.mean_rate) + ' · 표준편차 ' + fmtPp(c.std_rate) + ' · 격차 ' + fmtPp(c.spread) + ' · 출처 GenRank.com</p>' +
    '</section>';
  }

  function renderTrendSvg(cat, b) {
    var rs = b.rank_stability || {};
    var series = rs.series || [];
    var pts = series.filter(function (p) { return p.rank !== null && p.rank !== undefined; });
    if (pts.length < 2) {
      return '<div class="trend-wrap"><p class="small muted">순위 추이가 그릴 만큼 쌓이지 않았어요.</p></div>';
    }
    var eraSet = {};
    (cat.era_weeks || []).forEach(function (w) { eraSet[w] = true; });
    var W = 320, H = 112, padL = 26, padR = 14, padT = 16, padB = 22;
    var n = series.length;
    var minRank = Math.min.apply(null, pts.map(function (p) { return p.rank; }));
    var maxRank = Math.max.apply(null, pts.map(function (p) { return p.rank; }));
    if (minRank === maxRank) { minRank = Math.max(1, minRank - 1); maxRank = maxRank + 1; }
    var xStep = n > 1 ? (W - padL - padR) / (n - 1) : 0;
    function x(i) { return padL + i * xStep; }
    function y(rank) { return padT + ((rank - minRank) / (maxRank - minRank)) * (H - padT - padB); }

    var eraIdx = [];
    series.forEach(function (p, i) { if (eraSet[p.week_start]) eraIdx.push(i); });
    var bandStartIdx = eraIdx.length ? eraIdx[0] : n;
    var bandX = bandStartIdx > 0 ? (x(bandStartIdx) + x(bandStartIdx - 1)) / 2 : padL - 4;

    var svg = '<svg class="trend-svg" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="주별 GenRank 순위 추이: ' + esc(pts.map(function (p) { return weekShort(p.week_start) + ' ' + p.rank + '위'; }).join(', ')) + '">';
    if (eraIdx.length) {
      svg += '<rect class="era-band" x="' + Math.max(padL - 6, bandX).toFixed(1) + '" y="4" width="' + (W - padR - Math.max(padL - 6, bandX) + 2).toFixed(1) + '" height="' + (H - 8) + '" rx="6"></rect>';
      if (bandStartIdx > 0) svg += '<line class="break-line" x1="' + bandX.toFixed(1) + '" y1="6" x2="' + bandX.toFixed(1) + '" y2="' + (H - 8) + '"></line>';
    }
    // y guide labels (min / max rank)
    svg += '<text x="4" y="' + (y(minRank) + 3).toFixed(1) + '">' + minRank + '위</text>';
    svg += '<text x="4" y="' + (y(maxRank) + 3).toFixed(1) + '">' + maxRank + '위</text>';

    // lines: old (pre-era) & era
    var oldPath = '', eraPath = '';
    var oldSeg = [], eraSeg = [];
    series.forEach(function (p, i) {
      if (p.rank === null || p.rank === undefined) return;
      var isEra = !!eraSet[p.week_start];
      if (!isEra) {
        var prevOld = series[i - 1];
        if (prevOld && prevOld.rank !== null && prevOld.rank !== undefined && !eraSet[prevOld.week_start]) {
          oldSeg.push('M' + x(i - 1).toFixed(1) + ' ' + y(prevOld.rank).toFixed(1) + 'L' + x(i).toFixed(1) + ' ' + y(p.rank).toFixed(1));
        }
      } else {
        var prevEra = series[i - 1];
        if (prevEra && prevEra.rank !== null && prevEra.rank !== undefined && eraSet[prevEra.week_start]) {
          eraSeg.push('M' + x(i - 1).toFixed(1) + ' ' + y(prevEra.rank).toFixed(1) + 'L' + x(i).toFixed(1) + ' ' + y(p.rank).toFixed(1));
        }
      }
    });
    if (oldSeg.length) svg += '<path class="line-old" d="' + oldSeg.join(' ') + '"></path>';
    if (eraSeg.length) svg += '<path class="line-era" d="' + eraSeg.join(' ') + '"></path>';

    series.forEach(function (p, i) {
      if (p.rank === null || p.rank === undefined) return;
      var isEra = !!eraSet[p.week_start];
      svg += '<circle class="' + (isEra ? 'dot-era' : 'dot-old') + '" cx="' + x(i).toFixed(1) + '" cy="' + y(p.rank).toFixed(1) + '" r="' + (isEra ? 3.1 : 2.2) + '"><title>' + esc(weekShort(p.week_start) + ' · ' + p.rank + '위') + '</title></circle>';
      if (isEra) svg += '<text class="rank-label" x="' + x(i).toFixed(1) + '" y="' + (y(p.rank) - 6).toFixed(1) + '" text-anchor="middle">' + p.rank + '위</text>';
    });

    // x labels: first, era start, last
    svg += '<text x="' + x(0).toFixed(1) + '" y="' + (H - 6) + '" text-anchor="start">' + esc(weekShort(series[0].week_start)) + '</text>';
    if (bandStartIdx > 0 && bandStartIdx < n) {
      svg += '<text x="' + (bandX + 4).toFixed(1) + '" y="' + (H - 6) + '" text-anchor="start">방법론 v' + esc(cat.current_major) + ' 시작</text>';
    }
    svg += '<text x="' + x(n - 1).toFixed(1) + '" y="' + (H - 6) + '" text-anchor="end">' + esc(weekShort(series[n - 1].week_start)) + '</text>';
    svg += '</svg>';
    return '<div class="trend-wrap">' + svg +
      '<div class="trend-note"><span>점선 = 이전 방법론(v4.x) · 실선 = 현재(v' + esc(cat.current_major) + '.x) · Y축은 순위(위쪽이 상위)</span></div>' +
    '</div>';
  }

  function renderModalStability(cat, b) {
    var rs = b.rank_stability || {};
    var ranks = rs.ranks || [];
    var spanTxt = rs.span === null || rs.span === undefined ? '–' : (rs.span === 0 ? '변동 없음' : '최대 ' + rs.span + '계단');
    return '<section class="card r-section">' +
      '<div class="r-section-head"><h3><span class="r-step">2</span>순위 안정성</h3>' +
        '<span class="dir-badge ' + dirClass(rs.direction) + '">' + dirIcon(rs.direction) + ' ' + esc(rs.direction_label || '데이터 없음') + '</span></div>' +
      '<p class="r-lead">' + esc(rankStabilityLead(cat, b)) + '</p>' +
      renderTrendSvg(cat, b) +
      '<div class="kv-grid">' +
        '<div class="kv"><span>최근 ' + ((cat.era_weeks || []).length) + '주 순위</span><b>' + (ranks.length ? ranks.join(' → ') + '위' : '–') + '</b></div>' +
        '<div class="kv"><span>변동폭</span><b>' + esc(spanTxt) + '</b></div>' +
        '<div class="kv"><span>안정성 점수</span><b>' + Math.round((rs.stability || 0) * 25) + ' / 25점</b></div>' +
        '<div class="kv"><span>판정</span><b>' + esc(rs.stability_label || '–') + '</b></div>' +
      '</div>' +
      '<p class="tiny muted">순위는 GenRank.com 한국어 인덱스 주별 에디션 기준 · 현재 방법론 v' + esc(cat.meta.methodology_version) + ' · 방법론 대변경(v4.x→v7.x) 주간은 비교에서 분리했습니다.</p>' +
    '</section>';
  }
  function rankStabilityLead(cat, b) {
    var rs = b.rank_stability || {};
    var ranks = rs.ranks || [];
    var n = (cat.era_weeks || []).length;
    if (!ranks.length) return '최근 순위 이력이 없어요.';
    if (ranks.length < 2) return '현재 방법론(v' + cat.current_major + '.x) 기준 첫 측정 주라 안정성은 아직 판단하기 어려워요(현재 ' + ranks[ranks.length - 1] + '위).';
    if (rs.span === 0) return '최근 ' + n + '주 동안 ' + ranks[ranks.length - 1] + '위를 한 번도 벗어나지 않았어요. 순위가 매우 견고합니다.';
    if (rs.direction === 'rising') return '최근 ' + n + '주 사이 ' + ranks[0] + '위에서 ' + ranks[ranks.length - 1] + '위로 올라왔어요(최대 변동 ' + rs.span + '계단). 상승 흐름입니다.';
    if (rs.direction === 'falling') return '최근 ' + n + '주 사이 ' + ranks[0] + '위에서 ' + ranks[ranks.length - 1] + '위로 내려왔어요(최대 변동 ' + rs.span + '계단). 흐름을 지켜보세요.';
    return '최근 ' + n + '주 순위가 ' + ranks.join(' → ') + '위로 움직였어요(최대 변동 ' + rs.span + '계단). ' + (rs.stability_label || '');
  }

  function renderModalSources(cat, b) {
    var es = b.entity_sources || {};
    var hasBrand = es && es.total_answers > 0 && es.types && es.types.length;
    var types = hasBrand ? es.types : ((cat.citations.summary && cat.citations.summary.types) || []);
    var g = groupShares(types);
    var title = hasBrand
      ? '이 브랜드를 언급한 AI 답변 ' + es.total_answers + '건이 인용한 출처 유형이에요.'
      : '이 브랜드의 개별 출처 데이터는 수집 범위 밖(상위 10개 브랜드만 수집)이라, 카테고리 전체 출처 건강도로 대신 보여드려요.';
    var domainList = '';
    if (hasBrand && es.domains && es.domains.length) {
      domainList = '<div class="domain-list">' + es.domains.slice(0, 6).map(function (d) {
        return '<div class="domain-item"><div class="domain-top"><span class="domain-name">' + esc(d.domain) + '</span>' +
          '<span class="type-chip g-' + esc(groupOfType(cat, d.type)) + '">' + esc(d.label || d.type) + '</span>' +
          '<span class="domain-stats">' + d.answers + '개 답변 · ' + d.surfaces + '/6 모델</span></div></div>';
      }).join('') + '</div>';
    }
    return '<section class="card r-section">' +
      '<div class="r-section-head"><h3><span class="r-step">3</span>출처 건강도</h3>' +
        '<button type="button" class="btn small ghost" data-action="close-to-sources">카테고리 인용 URL 보기 →</button></div>' +
      '<p class="r-lead">' + esc(title) + '</p>' +
      stackedBarHtml(g.trusted, g.mixed, g.low) +
      stackLegendHtml(g.trusted, g.mixed, g.low) +
      typeChipsHtml(types) +
      (hasBrand ? '<p class="tiny muted">이 브랜드 출처 건강도 점수: ' + Math.round(b.score.breakdown.sources.points) + '/20점 (신뢰 출처 비중 ' + fmtPct(b.trusted_share, 1) + ', 25% 이상이면 만점)</p>' : '') +
      (domainList || '') +
    '</section>';
  }
  function groupOfType(cat, t) {
    if (t === 'public' || t === 'reference' || t === 'media') return 'trusted';
    if (t === 'portal' || t === 'directory') return 'mixed';
    return 'low';
  }

  function renderModalSite(cat, b) {
    var s = b.site || {};
    if (!s.available) {
      return '<section class="card r-section">' +
        '<div class="r-section-head"><h3><span class="r-step">4</span>공식 사이트 신뢰</h3><span class="pill tone-low">정보 없음</span></div>' +
        '<p class="r-lead">GenRank.com에 이 브랜드의 공식 사이트 정보가 등록돼 있지 않아, 이 항목은 중립값(10/20점)으로 계산했어요. AI 답변에서 이 브랜드가 어떤 사이트와 함께 언급되는지는 위 출처 건강도에서 확인할 수 있어요.</p>' +
      '</section>';
    }
    var readTxt = s.readable ? ('HTTPS ' + s.status + ' 정상') : (s.status !== null && s.status !== undefined ? ('HTTP ' + s.status + ' · 접근 제한') : '응답 정보 없음');
    var crawlerPct = (s.crawler_total || 0) > 0 ? Math.round((s.ai_crawler_open_ratio || 0) * 100) : 0;
    var discTxt = (s.sitemap ? 'sitemap 있음' : 'sitemap 없음') + ' · ' + (s.llms_txt ? 'llms.txt 있음' : 'llms.txt 없음');
    var linkChips = (s.top_linking_domains || []).map(function (d) {
      return '<span class="domain-chip">' + esc(d.domain) + '</span>';
    }).join('');
    var citedChips = (s.cited_domains || []).map(function (d) {
      return '<span class="domain-chip">' + esc(d.domain) + '</span>';
    }).join('');

    return '<section class="card r-section">' +
      '<div class="r-section-head"><h3><span class="r-step">4</span>공식 사이트 신뢰</h3>' +
        '<span class="pill ' + (s.score >= 0.7 ? 'tone-consensus' : (s.score >= 0.45 ? 'tone-steady' : 'tone-split')) + '">' + Math.round(b.score.breakdown.site.points) + ' / 20점</span></div>' +
      '<p class="r-lead"><a class="site-link" href="' + esc(safeUrl(s.website || ('https://' + s.host))) + '" target="_blank" rel="noopener noreferrer">' + esc(s.host) + ' ↗</a> — ' + esc(s.label) + '</p>' +
      '<div class="kv-grid">' +
        '<div class="kv ' + (s.cited_answers > 0 ? 'good' : 'warn') + '"><span>AI 답변의 공식 사이트 직접 인용</span><b>' + s.cited_answers + '회</b></div>' +
        '<div class="kv ' + (s.readable ? 'good' : 'warn') + '"><span>사이트 응답</span><b>' + esc(readTxt) + '</b></div>' +
        '<div class="kv ' + (crawlerPct >= 80 ? 'good' : (crawlerPct > 0 ? 'warn' : 'bad')) + '"><span>AI 검색 크롤러 허용</span><b>' + s.crawler_open + ' / ' + s.crawler_total + '종 (' + crawlerPct + '%)</b></div>' +
        '<div class="kv ' + ((s.sitemap && s.llms_txt) ? 'good' : '') + '"><span>검색엔진 안내 파일</span><b>' + esc(discTxt) + '</b></div>' +
        '<div class="kv"><span>외부에서 링크한 도메인</span><b>' + fmtNum(s.linking_domains) + '개</b></div>' +
        '<div class="kv"><span>공식 사이트를 인용한 도메인</span><b>' + fmtNum(s.cited_domain_count) + '개</b></div>' +
      '</div>' +
      '<ul class="note-list">' + (s.notes || []).map(function (n) { return '<li>' + esc(n) + '</li>'; }).join('') + '</ul>' +
      (linkChips ? '<div><p class="tiny muted" style="font-weight:700;margin-bottom:4px">공식 사이트를 링크한 주요 도메인</p><div class="domain-chips">' + linkChips + '</div></div>' : '') +
      (citedChips ? '<div><p class="tiny muted" style="font-weight:700;margin-bottom:4px">AI 답변에 인용된 페이지와 이어진 주요 도메인</p><div class="domain-chips">' + citedChips + '</div></div>' : '') +
      (s.read_at ? '<p class="tiny muted">사이트 점검 시각: ' + esc(dateDot(s.read_at)) + ' · 출처 GenRank.com</p>' : '') +
    '</section>';
  }

  function renderModalRivals(cat, b) {
    var byId = {};
    (cat.brands || []).forEach(function (x) { byId[x.id] = x; });
    var cms = (b.co_mentions || []).slice(0, 6);
    var rows = cms.map(function (cm) {
      var other = byId[cm.id];
      var btnAttrs = other
        ? ' data-action="open-brand" data-cat="' + esc(cat.key) + '" data-brand="' + esc(cm.id) + '"'
        : ' disabled';
      return '<button type="button" class="co-item"' + btnAttrs + '>' +
        '<span class="co-name">' + esc(cm.name) + '</span>' +
        '<span class="co-meta">' + cm.answers + '개 답변 · ' + cm.surfaces + '/6 모델</span>' +
        (other ? '<span class="co-go">' + other.score.total + '점 ' + esc(other.score.grade) + ' · 성적표 →</span>' : '<span class="co-go muted">상세 없음</span>') +
      '</button>';
    }).join('');
    return '<section class="card r-section">' +
      '<div class="r-section-head"><h3><span class="r-step">5</span>함께 거론되는 경쟁 브랜드</h3><span class="pill">공동 언급</span></div>' +
      '<p class="r-lead">같은 AI 답변에서 이 브랜드와 나란히 언급된 횟수예요. 구매 전에 이 라이벌과 1:1 맞대결을 해보세요.</p>' +
      (rows ? '<div class="co-list">' + rows + '</div>' : '<div class="empty-note">공동 언급 데이터가 없어요.</div>') +
      '<p class="tiny muted">출처: GenRank.com 공동 언급(최근 4주) · 브랜드 이름을 누르면 그 브랜드의 성적표가 열립니다.</p>' +
    '</section>';
  }

  function renderModalChecklist(cat, b) {
    var items = b.checklist || [];
    var icons = { good: '✓', warn: '!', info: 'i' };
    return '<section class="card r-section">' +
      '<div class="r-section-head"><h3>사기 전 체크리스트</h3><span class="pill">' + items.length + '개 항목</span></div>' +
      '<div class="check-list">' + items.map(function (it) {
        return '<div class="check-item ' + esc(it.tone) + '"><span class="ci-icon" aria-hidden="true">' + (icons[it.tone] || '·') + '</span><span>' + esc(it.text) + '</span></div>';
      }).join('') + '</div>' +
    '</section>';
  }

  function renderModalQuestions(cat, b) {
    var qs = b.top_questions || [];
    if (!qs.length) return '';
    return '<section class="card r-section">' +
      '<div class="r-section-head"><h3>AI에게 이런 질문에서 추천됨</h3><span class="pill">상위 질문</span></div>' +
      '<div class="q-list">' + qs.map(function (q) {
        var inc = Math.round((q.inclusion_rate_4w || 0) * 100);
        return '<div class="q-row"><span class="q-text">“' + esc(q.text) + '”</span>' +
          '<span class="q-meta">' + inc + '% 답변 포함' + (q.mean_rank ? ' · 평균 ' + q.mean_rank + '위' : '') + '</span></div>';
      }).join('') + '</div>' +
    '</section>';
  }

  /* ---------------------------------------------------------------- search */
  function openSearch() {
    var box = document.getElementById('searchResults');
    var input = document.getElementById('globalSearch');
    if (!box || !input) return;
    var q = norm(input.value);
    if (!q) { closeSearch(); return; }
    var matches = searchItems.filter(function (it) { return it.hay.indexOf(q) !== -1; });
    matches.sort(function (a, b) {
      var an = norm(a.name), bn = norm(b.name);
      var sa = an === q ? 0 : (an.indexOf(q) === 0 ? 1 : 2);
      var sb = bn === q ? 0 : (bn.indexOf(q) === 0 ? 1 : 2);
      if (sa !== sb) return sa - sb;
      if (a.type !== b.type) return a.type === 'brand' ? -1 : 1;
      return (a.rank || 0) - (b.rank || 0);
    });
    state.search.results = matches.slice(0, 8);
    state.search.active = state.search.results.length ? 0 : -1;
    state.search.open = true;
    renderSearchResults();
    input.setAttribute('aria-expanded', 'true');
  }
  function renderSearchResults() {
    var box = document.getElementById('searchResults');
    if (!box) return;
    if (!state.search.open) { box.hidden = true; box.innerHTML = ''; return; }
    if (!state.search.results.length) {
      box.innerHTML = '<div class="search-empty">검색 결과가 없어요. 브랜드 이름이나 카테고리(예: 치과, 카페)를 다르게 입력해 보세요.</div>';
      box.hidden = false;
      return;
    }
    box.innerHTML = state.search.results.map(function (it, i) {
      var active = i === state.search.active ? ' is-active' : '';
      if (it.type === 'category') {
        return '<button type="button" class="search-item' + active + '" role="option" data-action="search-pick" data-idx="' + i + '">' +
          '<span class="si-emoji" aria-hidden="true">' + esc(it.emoji) + '</span>' +
          '<span class="si-main"><span class="si-name">' + esc(it.name) + '</span><span class="si-sub">카테고리 · ' + esc(it.sub) + '</span></span>' +
          '<span class="si-score">전체</span></button>';
      }
      return '<button type="button" class="search-item' + active + '" role="option" data-action="search-pick" data-idx="' + i + '">' +
        '<span class="si-emoji" aria-hidden="true">' + esc(it.emoji) + '</span>' +
        '<span class="si-main"><span class="si-name">' + esc(it.name) + '</span><span class="si-sub">' + esc(it.sub) + '</span></span>' +
        '<span class="si-score">' + it.score + '점 ' + esc(it.grade) + '</span></button>';
    }).join('');
    box.hidden = false;
  }
  function closeSearch() {
    state.search.open = false;
    state.search.results = [];
    state.search.active = -1;
    var box = document.getElementById('searchResults');
    var input = document.getElementById('globalSearch');
    var clear = document.getElementById('searchClear');
    if (box) { box.hidden = true; box.innerHTML = ''; }
    if (input) input.setAttribute('aria-expanded', 'false');
    if (clear) clear.hidden = !(input && input.value);
  }
  function pickSearch(idx) {
    var it = state.search.results[idx];
    if (!it) return;
    var input = document.getElementById('globalSearch');
    if (input) { input.value = ''; input.blur(); }
    closeSearch();
    if (it.type === 'category') go('#/c/' + encodeURIComponent(it.key));
    else go(catHash(it.key, it.id));
  }

  /* ---------------------------------------------------------------- events */
  document.addEventListener('click', function (e) {
    var el = e.target.closest ? e.target.closest('[data-action]') : null;
    if (!el) {
      if (!e.target.closest || !e.target.closest('.search-row')) closeSearch();
      return;
    }
    var action = el.getAttribute('data-action');
    if (action === 'go-home') { go('#/'); return; }
    if (action === 'open-category') { go('#/c/' + encodeURIComponent(el.getAttribute('data-cat'))); return; }
    if (action === 'open-brand') {
      if (el.disabled) return;
      go(catHash(el.getAttribute('data-cat'), el.getAttribute('data-brand')));
      return;
    }
    if (action === 'close-modal') { closeModal(); return; }
    if (action === 'modal-backdrop') { if (e.target === el) closeModal(); return; }
    if (action === 'sort') { state.sort = el.getAttribute('data-sort'); render(); return; }
    if (action === 'scroll') {
      var target = document.getElementById(el.getAttribute('data-target'));
      if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }
    if (action === 'compare-pair') {
      var catKey = el.getAttribute('data-cat');
      if (state.view.name === 'category' && state.view.key === catKey) {
        state.compare[catKey] = { a: el.getAttribute('data-a'), b: el.getAttribute('data-b') };
        var selA = document.getElementById('cmpA'); var selB = document.getElementById('cmpB');
        if (selA) selA.value = state.compare[catKey].a;
        if (selB) selB.value = state.compare[catKey].b;
        updateComparePanel();
        var cmp = document.getElementById('compare');
        if (cmp) cmp.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
      return;
    }
    if (action === 'compare-swap') {
      if (state.view.name === 'category') {
        var key = state.view.key;
        var cur = getCompare(state.cats.get(key));
        state.compare[key] = { a: cur.b, b: cur.a };
        var sa = document.getElementById('cmpA'); var sb = document.getElementById('cmpB');
        if (sa) sa.value = state.compare[key].a;
        if (sb) sb.value = state.compare[key].b;
        updateComparePanel();
      }
      return;
    }
    if (action === 'compare-with') {
      if (state.view.name !== 'category') return;
      var key2 = state.view.key;
      var cat = state.cats.get(key2);
      var brandId = el.getAttribute('data-brand');
      var other = (cat.brands || []).slice().sort(function (a, b) { return a.rank - b.rank; })
        .filter(function (b) { return b.id !== brandId; })[0];
      if (other) state.compare[key2] = { a: brandId, b: other.id };
      state.pendingScroll = 'compare';
      go(catHash(key2));
      return;
    }
    if (action === 'close-to-sources') {
      if (state.view.name === 'category') {
        state.pendingScroll = 'sources';
        go(catHash(state.view.key));
      }
      return;
    }
    if (action === 'search-pick') { pickSearch(Number(el.getAttribute('data-idx'))); return; }
    if (action === 'retry-load') { location.reload(); return; }
  });

  document.addEventListener('change', function (e) {
    if (state.view.name !== 'category') return;
    var key = state.view.key;
    if (e.target && (e.target.id === 'cmpA' || e.target.id === 'cmpB')) {
      var cur = getCompare(state.cats.get(key));
      state.compare[key] = {
        a: e.target.id === 'cmpA' ? e.target.value : cur.a,
        b: e.target.id === 'cmpB' ? e.target.value : cur.b
      };
      updateComparePanel();
    }
  });

  document.addEventListener('input', function (e) {
    if (e.target && e.target.id === 'globalSearch') {
      var clear = document.getElementById('searchClear');
      if (clear) clear.hidden = !e.target.value;
      state.search.open = true;
      openSearch();
    }
  });

  document.addEventListener('keydown', function (e) {
    var input = document.getElementById('globalSearch');
    if (e.key === 'Escape') {
      if (state.search.open) { closeSearch(); if (input) input.blur(); return; }
      if (state.view.name === 'category' && state.view.brandId) { closeModal(); return; }
    }
    if (input && document.activeElement === input && state.search.open) {
      if (e.key === 'ArrowDown' && state.search.results.length) {
        e.preventDefault();
        state.search.active = (state.search.active + 1) % state.search.results.length;
        renderSearchResults();
      } else if (e.key === 'ArrowUp' && state.search.results.length) {
        e.preventDefault();
        state.search.active = (state.search.active - 1 + state.search.results.length) % state.search.results.length;
        renderSearchResults();
      } else if (e.key === 'Enter' && state.search.active >= 0) {
        e.preventDefault();
        pickSearch(state.search.active);
      }
    }
  });

  document.addEventListener('focusin', function (e) {
    if (e.target && e.target.id === 'globalSearch' && e.target.value) openSearch();
  });

  document.getElementById('searchClear').addEventListener('click', function (e) {
    e.stopPropagation();
    var input = document.getElementById('globalSearch');
    if (input) { input.value = ''; input.focus(); }
    closeSearch();
  });

  document.addEventListener('click', function (e) {
    if (!e.target.closest || !e.target.closest('.search-row')) closeSearch();
  });

  window.addEventListener('hashchange', onRoute);
  window.addEventListener('resize', syncHeaderHeight);

  /* ------------------------------------------------------------------ boot */
  function renderLoading() {
    var main = document.getElementById('main');
    if (main) {
      main.innerHTML = '<div class="loading-state"><div class="spinner" aria-hidden="true"></div><p>GenRank.com 데이터 스냅샷을 불러오고 있어요…</p></div>';
    }
  }
  function renderError(err) {
    var main = document.getElementById('main');
    if (!main) return;
    main.innerHTML = '<div class="error-state"><h2>데이터를 불러오지 못했어요</h2>' +
      '<p class="muted small">잠시 후 다시 시도해 주세요. 로컬에서 파일을 직접 열었다면 <code>python3 -m http.server</code> 같은 로컬 웹서버로 열어야 합니다.</p>' +
      '<p class="tiny muted" style="margin-top:8px">' + esc(err && err.message ? err.message : '') + '</p>' +
      '<p style="margin-top:14px"><button type="button" class="btn primary" data-action="retry-load">다시 시도</button></p></div>';
  }

  function boot() {
    renderLoading();
    loadAll().then(function () {
      onRoute();
    }).catch(function (err) {
      renderError(err);
    });
  }

  // 테스트/디버깅용 최소 노출 (UI에는 영향 없음)
  window.__trustCheck = { fmtPct: fmtPct, heatColor: heatColor, parseHash: parseHash };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
