/*!
 * 리톡영어 TV 수업 보드 · 애플펜슬 필기 오버레이 (ritalk-pen.js)
 * ------------------------------------------------------------------
 * 5개 터치 수업 앱(gram3-p34 / gram3-rest / daily1-l1 / solve-l1 / read101-ch01)에
 * <script src="../assets/ritalk-pen.js"></script> 한 줄로 붙여 쓰는 공통 필기 모듈.
 *
 *  - 평소(펜 OFF): 캔버스는 pointer-events:none → 기존 버튼·단어팝업·오디오·내비 100% 그대로.
 *  - 하단 내비바 오른쪽 빈 자리(초기화 버튼 왼쪽)에 플로팅 「✏️ 펜」 버튼.
 *  - 펜 ON: 슬라이드 영역(#slideArea) 위에 투명 캔버스 2장(확정 레이어 + 현재 획 레이어).
 *  - 도구: 펜(빨강·파랑·검정) / 형광펜(노랑·민트) / 지우개 / 굵기(얇게·굵게) / 되돌리기 / 이 장 지우기 / 닫기.
 *  - 「펜만」 모드(아이패드 기본): pointerType==='pen'만 그리기, 손가락 터치는 기존 버튼으로 통과(팜 리젝션 보완).
 *  - 「손+펜」 모드(PC·안드로이드 기본): 손가락·마우스·펜 모두 그리기.
 *  - iPadOS Safari 애플펜슬 보호(v2): 펜 ON 동안 문서 캡처 단계에서 stylus 터치(touchType==='stylus')의
 *    touchstart/touchmove/touchend/touchcancel 기본 동작을 막고(스크롤·텍스트 선택·Scribble 차단),
 *    #slideArea에 rt-pen-active 클래스(-webkit-user-select:none 등)를 붙인다. 손가락(direct)은 그대로 통과.
 *    pointercancel로 획이 끊기면 2점 이상 그려진 조각은 확정(commit)한다.
 *  - 벡터 획(정규화 좌표 0~1)으로 저장 → 화면 크기·회전(resize)에도 선이 유지.
 *  - 슬라이드(__ritok.app.idx)별로 필기를 따로 보존(Map) → 슬라이드 이동 후 돌아와도 그대로.
 *  - 수정 후에는 각 앱의 스크립트 태그를 ?v=2로 올려 캐시를 갱신한다.
 */
(function () {
  'use strict';
  if (window.__ritalkPen) return;

  /* ------------------------------------------------------------ 상수 */
  var PEN_COLORS = [
    { key: 'red',   css: '#E53935', name: '빨강 펜' },
    { key: 'blue',  css: '#1E6FD9', name: '파랑 펜' },
    { key: 'black', css: '#1B2430', name: '검정 펜' }
  ];
  var HL_COLORS = [
    { key: 'yellow', css: 'rgba(255,230,0,0.38)', sw: '#FFE94A', name: '노랑 형광펜' },
    { key: 'mint',   css: 'rgba(74,222,128,0.32)', sw: '#7BE3A2', name: '민트 형광펜' }
  ];
  var WIDTH = { pen: { thin: 3.4, thick: 6.5 }, hl: { thin: 18, thick: 30 }, erase: { thin: 26, thick: 40 } };

  var isAppleTablet = /iPad|iPhone|iPod/.test(navigator.userAgent || '') ||
    ((navigator.platform === 'MacIntel' || /Macintosh/.test(navigator.userAgent || '')) && (navigator.maxTouchPoints || 0) > 1);

  var S = {
    on: false,
    tool: 'pen',           // 'pen' | 'hl' | 'erase'
    color: PEN_COLORS[0].css,
    hl: HL_COLORS[0].css,
    size: 'thin',          // 'thin' | 'thick'
    mode: isAppleTablet ? 'penonly' : 'all'   // 'penonly' | 'all'
  };

  /* ------------------------------------------------------------ 상태 저장 */
  var strokesByKey = new Map();   // slideKey -> stroke[]
  var undoByKey = new Map();      // slideKey -> action[]
  var curKey = null;
  var active = null;              // 진행 중 획 { id, stroke, rect, type }
  var lastStrokeAt = 0;
  var lastUiDownAt = 0;           // 펜만 모드에서 손가락·마우스가 UI를 누른 시각
  var stylusTouchIds = {};        // iPadOS Safari에서 스타일러스로 시작해 기본 동작을 막고 있는 터치 identifier
  var touchGuardBound = false;    // 문서 터치 가드 리스너가 붙어 있는지

  var stage, slideArea, toggleBtn, toolbar;
  var commitCv, liveCv, commitCtx, liveCtx;
  var undoBtn, clearBtn, modeBtn, doneBtn;
  var sizeBtns = [], swBtns = [];
  var manualPos = null;           // 교사가 툴바를 끌어 옮긴 위치 {left, top}
  var dockSpot = null;            // 자동 도킹 위치 {left, top}

  /* ------------------------------------------------------------ 유틸 */
  function mk(tag, cls, txt) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (txt !== undefined && txt !== null) e.textContent = txt;
    return e;
  }
  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
  function curStrokes() {
    if (!curKey) return [];
    var a = strokesByKey.get(curKey);
    if (!a) { a = []; strokesByKey.set(curKey, a); }
    return a;
  }
  function curUndo() {
    if (!curKey) return [];
    var a = undoByKey.get(curKey);
    if (!a) { a = []; undoByKey.set(curKey, a); }
    return a;
  }
  function slideKey() {
    try {
      var r = window.__ritok;
      if (r && r.app && typeof r.app.idx === 'number') return 'idx:' + r.app.idx;
    } catch (e) {}
    var pn = document.getElementById('pgNow');
    return 'pg:' + (pn ? pn.textContent : '0');
  }

  /* ------------------------------------------------------------ CSS */
  function injectCSS() {
    if (document.getElementById('rtPenStyle')) return;
    var css = [
      /* 슬라이드 영역 위 투명 필기 레이어 */
      '.rt-pen-canvas{position:absolute; left:0; top:58px; width:100%; height:730px; z-index:15; pointer-events:none;',
      '  touch-action:none; -webkit-user-select:none; user-select:none; -webkit-touch-callout:none;}',
      /* 펜 ON 동안 슬라이드 영역의 텍스트 선택·롱프레스 콜아웃·Scribble 간섭 방지 (펜 OFF 시 제거) */
      '#slideArea.rt-pen-active, #slideArea.rt-pen-active *{-webkit-user-select:none; user-select:none; -webkit-touch-callout:none;}',
      /* 플로팅 펜 버튼 (스테이지 안, 내비바 오른쪽 빈 자리) */
      '.rt-pen-toggle{position:absolute; z-index:40; display:inline-flex; align-items:center; justify-content:center; gap:8px;',
      '  height:44px; padding:0 16px; border-radius:12px; border:2px solid #C89B3C; background:#FFFEFB; color:#0E1F3D;',
      '  font-family:inherit; font-size:21px; font-weight:800; line-height:1; letter-spacing:-0.005em; cursor:pointer; white-space:nowrap;',
      '  box-shadow:0 2px 0 rgba(14,31,61,.08); -webkit-tap-highlight-color:transparent; appearance:none; -webkit-appearance:none;}',
      '.rt-pen-toggle:active{transform:translateY(1px)}',
      '.rt-pen-toggle.on{background:#0E1F3D; color:#fff; border-color:#0E1F3D; box-shadow:inset 0 -4px 0 #C89B3C}',
      '.rt-pen-toggle .rt-pt-dot{display:none; width:9px; height:9px; border-radius:50%; background:#C89B3C; flex:0 0 auto}',
      '.rt-pen-toggle.has .rt-pt-dot{display:inline-block}',
      '.rt-pen-toggle.on .rt-pt-dot{background:#F0C766}',
      /* 도구 모음 (화면 고정 알약형 한 줄 바 · 끌어서 옮기기 가능) */
      '.rt-pen-bar{position:fixed; z-index:900; display:none; align-items:center; gap:6px; height:54px; padding:0 10px 0 8px; box-sizing:border-box;',
      '  border-radius:27px; background:#FFFEFB; border:1.5px solid #D5D0C2; box-shadow:0 10px 28px rgba(14,31,61,.22);',
      '  font-family:"Noto Sans CJK KR","Noto Sans KR","Apple SD Gothic Neo","Malgun Gothic","Segoe UI",Roboto,sans-serif; color:#0E1F3D;',
      '  -webkit-user-select:none; user-select:none; touch-action:manipulation; white-space:nowrap;}',
      '.rt-pen-bar.open{display:flex}',
      '.rt-pen-bar *{box-sizing:border-box}',
      '.rt-pb-grip{flex:0 0 auto; display:flex; align-items:center; height:100%; padding:0 4px 0 2px; font-size:18px; color:#8A8F97; cursor:grab; touch-action:none}',
      '.rt-pb-grip:active{cursor:grabbing}',
      '.rt-pb-row{display:flex; gap:5px; align-items:center; flex:0 0 auto}',
      '.rt-pb-sep{width:1px; height:28px; background:#E6E0D0; margin:0 2px; flex:0 0 auto}',
      '.rt-pb-sw{width:26px; height:26px; border-radius:50%; border:2.5px solid #fff; box-shadow:0 0 0 1.5px #CBC5B5; cursor:pointer; padding:0; flex:0 0 auto; appearance:none; -webkit-appearance:none}',
      '.rt-pb-sw.sel{box-shadow:0 0 0 2.5px #0E1F3D}',
      '.rt-pb-hl{width:32px; height:24px; border-radius:6px; border:2px solid #fff; box-shadow:0 0 0 1.5px #CBC5B5; cursor:pointer; padding:0; flex:0 0 auto; appearance:none; -webkit-appearance:none}',
      '.rt-pb-hl.sel{box-shadow:0 0 0 2.5px #0E1F3D}',
      '.rt-pb-btn{flex:0 0 auto; height:36px; border-radius:10px; border:1.5px solid #CBC5B5; background:#fff; font-family:inherit; font-size:13px; font-weight:800; letter-spacing:-0.02em; color:#0E1F3D; cursor:pointer; padding:0 10px; white-space:nowrap; appearance:none; -webkit-appearance:none}',
      '.rt-pb-btn:active{transform:translateY(1px)}',
      '.rt-pb-btn.sel{background:#0E1F3D; color:#fff; border-color:#0E1F3D}',
      '.rt-pb-btn:disabled{opacity:.35; cursor:default; transform:none}',
      '.rt-pb-seg{display:flex; height:36px; border:1.5px solid #CBC5B5; border-radius:10px; overflow:hidden; background:#fff; flex:0 0 auto}',
      '.rt-pb-seg button{width:38px; height:100%; border:none; background:transparent; font-family:inherit; font-size:12.5px; font-weight:800; color:#0E1F3D; cursor:pointer; padding:0}',
      '.rt-pb-seg button + button{border-left:1.5px solid #DDD6C6}',
      '.rt-pb-seg button.sel{background:#0E1F3D; color:#fff}',
      '.rt-pb-x{flex:0 0 auto; width:30px; height:34px; border:none; background:transparent; color:#5B6069; font-size:18px; line-height:1; font-weight:800; cursor:pointer; padding:0; border-radius:8px}',
      '.rt-pb-x:active{background:#EDE8DA}',
      '.rt-pb-done{background:#0E1F3D; color:#fff; border-color:#0E1F3D}'
    ].join('\n');
    var st = document.createElement('style');
    st.id = 'rtPenStyle';
    st.textContent = css;
    document.head.appendChild(st);
  }

  /* ------------------------------------------------------------ DOM 구성 */
  function buildCanvases() {
    commitCv = mk('canvas', 'rt-pen-canvas');
    liveCv = mk('canvas', 'rt-pen-canvas');
    commitCv.id = 'rtPenCommit'; liveCv.id = 'rtPenLive';
    commitCv.setAttribute('aria-hidden', 'true'); liveCv.setAttribute('aria-hidden', 'true');
    stage.appendChild(commitCv);
    stage.appendChild(liveCv);
    commitCtx = commitCv.getContext('2d');
    liveCtx = liveCv.getContext('2d');
    liveCv.addEventListener('contextmenu', function (e) { e.preventDefault(); });
  }

  function buildToolbar() {
    toolbar = mk('div', 'rt-pen-bar');
    toolbar.id = 'rtPenBar';
    toolbar.setAttribute('data-rt-pen-ui', '');
    toolbar.setAttribute('role', 'toolbar');
    toolbar.setAttribute('aria-label', '필기 도구');

    // 끌어서 옮기는 손잡이
    var grip = mk('span', 'rt-pb-grip', '⠿');
    grip.title = '끌어서 옮기기 (두 번 누르면 제자리)';
    grip.addEventListener('pointerdown', startBarDrag);
    grip.addEventListener('dblclick', function () {
      manualPos = null; dockSpot = null;
      try { localStorage.removeItem('rtPenBarPos'); } catch (e) {}
      dockToolbar();
    });
    toolbar.appendChild(grip);

    // 펜 색 3종
    var rowP = mk('div', 'rt-pb-row');
    PEN_COLORS.forEach(function (c) {
      var b = mk('button', 'rt-pb-sw');
      b.type = 'button'; b.title = c.name; b.setAttribute('aria-label', c.name);
      b.setAttribute('data-tool', 'pen'); b.setAttribute('data-key', c.key);
      b.style.background = c.css;
      b.addEventListener('click', function () {
        S.tool = 'pen'; S.color = c.css; refreshUI(); this.blur();
      });
      swBtns.push(b);
      rowP.appendChild(b);
    });
    toolbar.appendChild(rowP);

    // 형광펜 2종
    var rowH = mk('div', 'rt-pb-row');
    HL_COLORS.forEach(function (c) {
      var b = mk('button', 'rt-pb-hl');
      b.type = 'button'; b.title = c.name; b.setAttribute('aria-label', c.name);
      b.setAttribute('data-tool', 'hl'); b.setAttribute('data-key', c.key);
      b.style.background = c.sw;
      b.addEventListener('click', function () {
        S.tool = 'hl'; S.hl = c.css; refreshUI(); this.blur();
      });
      swBtns.push(b);
      rowH.appendChild(b);
    });
    toolbar.appendChild(rowH);

    toolbar.appendChild(mk('div', 'rt-pb-sep'));

    // 지우개
    var er = mk('button', 'rt-pb-btn', '지우개');
    er.type = 'button'; er.title = '지우개 (획 지우기)';
    er.setAttribute('data-role', 'eraser');
    er.addEventListener('click', function () {
      S.tool = 'erase'; refreshUI(); this.blur();
    });
    toolbar.appendChild(er);
    eraserBtn = er;

    // 굵기
    var seg = mk('div', 'rt-pb-seg');
    [['thin', '얇게'], ['thick', '굵게']].forEach(function (d) {
      var b = mk('button', '', d[1]);
      b.type = 'button'; b.setAttribute('data-size', d[0]);
      b.addEventListener('click', function () { S.size = d[0]; refreshUI(); this.blur(); });
      sizeBtns.push(b);
      seg.appendChild(b);
    });
    toolbar.appendChild(seg);

    toolbar.appendChild(mk('div', 'rt-pb-sep'));

    // 되돌리기
    undoBtn = mk('button', 'rt-pb-btn', '↶ 되돌리기');
    undoBtn.type = 'button'; undoBtn.title = '마지막 필기 되돌리기';
    undoBtn.addEventListener('click', function () { doUndo(); this.blur(); });
    toolbar.appendChild(undoBtn);

    // 이 장 지우기
    clearBtn = mk('button', 'rt-pb-btn', '이 장 지우기');
    clearBtn.type = 'button'; clearBtn.title = '이 슬라이드 필기 모두 지우기 (되돌리기 가능)';
    clearBtn.addEventListener('click', function () { doClear(); this.blur(); });
    toolbar.appendChild(clearBtn);

    toolbar.appendChild(mk('div', 'rt-pb-sep'));

    // 펜만 / 손+펜 토글
    modeBtn = mk('button', 'rt-pb-btn', '펜만');
    modeBtn.type = 'button';
    modeBtn.addEventListener('click', function () {
      S.mode = (S.mode === 'penonly') ? 'all' : 'penonly';
      applyMode(); refreshUI(); this.blur();
    });
    toolbar.appendChild(modeBtn);

    // 완료
    doneBtn = mk('button', 'rt-pb-btn rt-pb-done', '완료');
    doneBtn.type = 'button'; doneBtn.title = '필기 닫기 (필기는 화면에 남음)';
    doneBtn.addEventListener('click', function () { setPen(false); this.blur(); });
    toolbar.appendChild(doneBtn);

    // 닫기 ✕
    var x = mk('button', 'rt-pb-x', '✕');
    x.type = 'button'; x.title = '펜 닫기'; x.setAttribute('aria-label', '펜 닫기');
    x.addEventListener('click', function () { setPen(false); this.blur(); });
    toolbar.appendChild(x);

    document.body.appendChild(toolbar);
  }
  var eraserBtn;

  function buildToggle() {
    toggleBtn = mk('button', 'rt-pen-toggle');
    toggleBtn.id = 'rtPenToggle';
    toggleBtn.type = 'button';
    toggleBtn.setAttribute('data-rt-pen-ui', '');
    toggleBtn.setAttribute('aria-pressed', 'false');
    toggleBtn.setAttribute('aria-label', '애플펜슬 필기 켜기');
    toggleBtn.appendChild(mk('span', 'rt-pt-ico', '✏️'));
    toggleBtn.appendChild(mk('span', 'rt-pt-lab', '펜'));
    toggleBtn.appendChild(mk('span', 'rt-pt-dot', ''));
    toggleBtn.addEventListener('click', function () {
      setPen(!S.on);
      this.blur();
    });
    stage.appendChild(toggleBtn);
  }

  /* ------------------------------------------------------------ 위치 계산 */
  function placeToggle() {
    if (!toggleBtn || !stage) return;
    var sr = stage.getBoundingClientRect();
    if (!sr.width || !stage.offsetWidth) return;
    var scale = sr.width / stage.offsetWidth;
    if (!(scale > 0.01)) return;

    var ref = document.getElementById('btnReset');
    var nav = document.querySelector('.navbar');
    var navR = nav ? nav.getBoundingClientRect() : sr;
    var refLeftDesign;
    var refRect = ref ? ref.getBoundingClientRect() : null;
    if (refRect && refRect.width) {
      refLeftDesign = (refRect.left - sr.left) / scale;
    } else {
      refLeftDesign = stage.offsetWidth - 26 - 90; // fallback: navbar 오른쪽 안쪽
    }
    var navTopDesign = (navR.top - sr.top) / scale;
    var navHDesign = navR.height / scale || 58;
    var btnH = 44;
    var topDesign = navTopDesign + (navHDesign - btnH) / 2;
    var gap = 10;

    // 왼쪽(페이지 표시·이전/다음 버튼)과 겹치지 않는지 확인 → 좁으면 조금 더 조여서라도 navspace 안에 둔다
    var w = toggleBtn.offsetWidth || 100;
    var leftDesign = refLeftDesign - gap - w;
    var pg = document.querySelector('.navbar .pg');
    if (pg) {
      var pr = pg.getBoundingClientRect();
      var pgRight = (pr.right - sr.left) / scale;
      if (leftDesign < pgRight + 8) leftDesign = pgRight + 8;
    }
    toggleBtn.style.left = Math.round(leftDesign) + 'px';
    toggleBtn.style.top = Math.round(topDesign) + 'px';
  }

  function barSize() {
    var opened = toolbar.classList.contains('open');
    if (!opened) { toolbar.style.visibility = 'hidden'; toolbar.style.display = 'flex'; }
    var w = toolbar.offsetWidth || 620, h = toolbar.offsetHeight || 54;
    if (!opened) { toolbar.style.display = ''; toolbar.style.visibility = ''; }
    return { w: w, h: h };
  }

  /* 슬라이드 내용(글자·버튼)을 가장 덜 가리는 자리를 골라 자동 도킹 (기본: 아래 여백) */
  function bestSpot(sr, size) {
    var boxes = [];
    var nodes = slideArea.querySelectorAll('button, a, select, input, *');
    for (var i = 0; i < nodes.length; i++) {
      var e = nodes[i];
      var isCtl = /^(BUTTON|A|SELECT|INPUT)$/.test(e.tagName);
      if (!isCtl && e.children.length) continue;
      if (!isCtl && !(e.textContent && e.textContent.trim())) continue;
      var r = e.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) continue;
      boxes.push({ l: r.left, t: r.top, r: r.right, b: r.bottom, w: isCtl ? 2.2 : 1 });
    }
    var vw = window.innerWidth || 1024, vh = window.innerHeight || 768;
    var w = Math.min(size.w, sr.width - 16);
    var cands = [
      { x: 'c', y: 'b' },   // 아래 가운데 (기본)
      { x: 'l', y: 'b' }, { x: 'r', y: 'b' },
      { x: 'c', y: 't' }, { x: 'l', y: 't' }, { x: 'r', y: 't' },
      { x: 'c', y: 'm' }
    ];
    var best = null;
    for (var c = 0; c < cands.length; c++) {
      var cd = cands[c];
      var L = cd.x === 'c' ? (sr.left + (sr.width - w) / 2) : (cd.x === 'l' ? sr.left + 10 : sr.right - 10 - w);
      var T = cd.y === 'b' ? (sr.bottom - 8 - size.h) : (cd.y === 't' ? sr.top + 8 : sr.top + (sr.height - size.h) / 2);
      if (T < 4) T = 4;
      if (T + size.h > vh - 4) T = Math.max(4, vh - 4 - size.h);
      var score = 0;
      for (var k = 0; k < boxes.length; k++) {
        var b = boxes[k];
        var ow = Math.min(L + size.w, b.r) - Math.max(L, b.l);
        var oh = Math.min(T + size.h, b.b) - Math.max(T, b.t);
        if (ow > 0 && oh > 0) score += ow * oh * b.w;
      }
      if (!best || score < best.score) best = { score: score, left: L, top: T };
    }
    dockSpot = { left: Math.round(best.left), top: Math.round(Math.max(4, best.top)) };
  }

  function dockToolbar() {
    if (!toolbar || !slideArea) return;
    var sr = slideArea.getBoundingClientRect();
    if (!sr.width) return;
    var size = barSize();
    var vw = window.innerWidth || 1024, vh = window.innerHeight || 768;
    if (manualPos) {
      dockSpot = { left: manualPos.left, top: manualPos.top };
    } else if (!dockSpot) {
      bestSpot(sr, size);
    }
    var L = clamp(dockSpot.left, 4, Math.max(4, vw - size.w - 4));
    var T = clamp(dockSpot.top, 4, Math.max(4, vh - size.h - 4));
    dockSpot.left = Math.round(L); dockSpot.top = Math.round(T);
    toolbar.style.left = dockSpot.left + 'px';
    toolbar.style.top = dockSpot.top + 'px';
  }
  function placeToolbar() { dockToolbar(); }

  function startBarDrag(e) {
    if (!toolbar || (e.target && e.target.closest && e.target.closest('.rt-pb-x'))) return;
    if (e.cancelable) e.preventDefault();
    e.stopPropagation();
    var r = toolbar.getBoundingClientRect();
    var offX = e.clientX - r.left, offY = e.clientY - r.top;
    var pid = e.pointerId;
    function move(ev) {
      if (ev.pointerId !== pid) return;
      if (ev.cancelable) ev.preventDefault();
      ev.stopPropagation();
      var L = clamp(ev.clientX - offX, 2, Math.max(2, window.innerWidth - r.width - 2));
      var T = clamp(ev.clientY - offY, 2, Math.max(2, window.innerHeight - r.height - 2));
      toolbar.style.left = Math.round(L) + 'px';
      toolbar.style.top = Math.round(T) + 'px';
    }
    function up(ev) {
      if (ev.pointerId !== pid) return;
      window.removeEventListener('pointermove', move, true);
      window.removeEventListener('pointerup', up, true);
      window.removeEventListener('pointercancel', up, true);
      manualPos = { left: Math.round(parseFloat(toolbar.style.left) || r.left), top: Math.round(parseFloat(toolbar.style.top) || r.top) };
      dockSpot = { left: manualPos.left, top: manualPos.top };
      try { localStorage.setItem('rtPenBarPos', JSON.stringify(manualPos)); } catch (err) {}
    }
    window.addEventListener('pointermove', move, true);
    window.addEventListener('pointerup', up, true);
    window.addEventListener('pointercancel', up, true);
  }

  /* ------------------------------------------------------------ 캔버스 크기·그리기 */
  function resizeCanvases() {
    if (!commitCv || !liveCv) return;
    var r = liveCv.getBoundingClientRect();
    if (!r.width || !r.height) return;
    var dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    var w = Math.max(1, Math.round(r.width * dpr));
    var h = Math.max(1, Math.round(r.height * dpr));
    if (commitCv.width !== w || commitCv.height !== h) {
      commitCv.width = w; commitCv.height = h;
      liveCv.width = w; liveCv.height = h;
    } else {
      liveCtx.clearRect(0, 0, w, h);
    }
    redraw();
  }

  function designWidth() { return liveCv ? (liveCv.offsetWidth || liveCv.clientWidth || 1600) : 1600; }

  function pressureFactor(pz, usePz) {
    if (!usePz || pz === null || pz === undefined || pz < 0) return 1;
    return clamp(0.75 + 0.65 * pz, 0.75, 1.35);   // 0.75 ~ 1.35배로 클램핑
  }

  function smoothPath(ctx, pts, W, H) {
    var n = pts.length;
    ctx.moveTo(pts[0][0] * W, pts[0][1] * H);
    if (n === 2) { ctx.lineTo(pts[1][0] * W, pts[1][1] * H); return; }
    for (var i = 1; i < n - 1; i++) {
      var mx = (pts[i][0] + pts[i + 1][0]) / 2 * W;
      var my = (pts[i][1] + pts[i + 1][1]) / 2 * H;
      ctx.quadraticCurveTo(pts[i][0] * W, pts[i][1] * H, mx, my);
    }
    ctx.lineTo(pts[n - 1][0] * W, pts[n - 1][1] * H);
  }

  function renderStroke(ctx, s, W, H, preview) {
    var pts = s.pts;
    if (!pts || !pts.length) return;
    var cw = liveCv.offsetWidth || liveCv.clientWidth || 1600;
    var k = W / cw;
    ctx.save();
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    var isErase = (s.t === 'erase');
    if (isErase) {
      if (preview) { ctx.globalCompositeOperation = 'source-over'; ctx.strokeStyle = 'rgba(14,31,61,0.22)'; }
      else { ctx.globalCompositeOperation = 'destination-out'; ctx.strokeStyle = '#000'; }
    } else {
      ctx.globalCompositeOperation = 'source-over';
      ctx.strokeStyle = s.c;
    }
    if (s.t === 'pen' || (isErase && preview)) {
      // 펜: 필압에 따라 구간별 두께
      var base = s.w * k;
      if (pts.length === 1) {
        var r0 = base * pressureFactor(pts[0][2], s.pz) / 2;
        ctx.beginPath(); ctx.fillStyle = ctx.strokeStyle; ctx.arc(pts[0][0] * W, pts[0][1] * H, r0, 0, Math.PI * 2); ctx.fill();
      } else {
        for (var i = 1; i < pts.length; i++) {
          var a = pts[i - 1], b = pts[i];
          var wa = base * pressureFactor(a[2], s.pz), wb = base * pressureFactor(b[2], s.pz);
          ctx.beginPath(); ctx.lineWidth = (wa + wb) / 2;
          ctx.moveTo(a[0] * W, a[1] * H); ctx.lineTo(b[0] * W, b[1] * H); ctx.stroke();
        }
      }
    } else {
      // 형광펜·지우개: 한 획을 단일 패스로 → 같은 획이 겹쳐도 탁해지지 않음
      ctx.lineWidth = s.w * k;
      if (pts.length === 1) {
        ctx.beginPath(); ctx.fillStyle = ctx.strokeStyle; ctx.arc(pts[0][0] * W, pts[0][1] * H, ctx.lineWidth / 2, 0, Math.PI * 2); ctx.fill();
      } else {
        ctx.beginPath(); smoothPath(ctx, pts, W, H); ctx.stroke();
      }
    }
    ctx.restore();
  }

  function clearLive() {
    if (!liveCtx) return;
    liveCtx.clearRect(0, 0, liveCv.width, liveCv.height);
  }

  function redraw() {
    if (!commitCtx) return;
    commitCtx.clearRect(0, 0, commitCv.width, commitCv.height);
    var list = curStrokes();
    for (var i = 0; i < list.length; i++) renderStroke(commitCtx, list[i], commitCv.width, commitCv.height, false);
  }

  function drawLive() {
    if (!liveCtx) return;
    clearLive();
    if (active && active.stroke.pts.length) renderStroke(liveCtx, active.stroke, liveCv.width, liveCv.height, true);
  }

  /* ------------------------------------------------------------ 슬라이드 전환 */
  function checkSlide() {
    var k = slideKey();
    if (!curKey) {
      curKey = k;
      if (!strokesByKey.has(k)) strokesByKey.set(k, []);
      redraw(); refreshUI();
      return;
    }
    if (k !== curKey) {
      if (active) cancelStroke();
      curKey = k;
      if (!strokesByKey.has(k)) strokesByKey.set(k, []);
      redraw();
      refreshUI();
    }
  }

  /* ------------------------------------------------------------ 펜 ON/OFF·모드 */
  function applyMode() {
    if (!liveCv) return;
    var drawAll = S.on && S.mode === 'all';
    liveCv.style.pointerEvents = drawAll ? 'auto' : 'none';
    commitCv.style.pointerEvents = 'none';
    if (slideArea) {
      if (S.on) slideArea.classList.add('rt-pen-active');
      else slideArea.classList.remove('rt-pen-active');
    }
    if (S.on) attachTouchGuard(); else detachTouchGuard();
  }

  function setPen(on) {
    if (S.on === on) return;
    S.on = on;
    if (!on && active) cancelStroke();
    toolbar.classList.toggle('open', on);
    applyMode();
    refreshUI();
    if (on) {
      resizeCanvases();
      if (!manualPos) dockSpot = null;   // 이 슬라이드 내용에 맞춰 가장 덜 가리는 자리로
      dockToolbar();
    }
  }

  function refreshUI() {
    if (!toggleBtn) return;
    var list = curStrokes(), hist = curUndo();
    toggleBtn.classList.toggle('on', S.on);
    toggleBtn.classList.toggle('has', list.length > 0);
    toggleBtn.setAttribute('aria-pressed', S.on ? 'true' : 'false');
    toggleBtn.setAttribute('aria-label', S.on ? '애플펜슬 필기 끄기' : '애플펜슬 필기 켜기');
    var lab = toggleBtn.querySelector('.rt-pt-lab');
    if (lab) lab.textContent = S.on ? '펜 ON' : '펜';
    if (undoBtn) undoBtn.disabled = hist.length === 0;
    if (clearBtn) clearBtn.disabled = list.length === 0;
    swBtns.forEach(function (b) {
      var tool = b.getAttribute('data-tool'), key = b.getAttribute('data-key');
      var sel = (tool === 'pen' && S.tool === 'pen' && PEN_COLORS.filter(function (c) { return c.key === key; })[0].css === S.color) ||
                (tool === 'hl' && S.tool === 'hl' && HL_COLORS.filter(function (c) { return c.key === key; })[0].css === S.hl);
      b.classList.toggle('sel', !!sel);
    });
    if (eraserBtn) eraserBtn.classList.toggle('sel', S.tool === 'erase');
    sizeBtns.forEach(function (b) { b.classList.toggle('sel', b.getAttribute('data-size') === S.size); });
    if (modeBtn) {
      var po = S.mode === 'penonly';
      modeBtn.classList.toggle('sel', po);
      modeBtn.textContent = po ? '펜만 ✓' : '손+펜';
      modeBtn.title = po
        ? '지금은 애플펜슬만 필기해요. 손가락은 버튼 조작. 누르면 손가락·마우스로도 그려요.'
        : '지금은 손가락·마우스로도 그려요. 누르면 애플펜슬만 필기해요.';
    }
  }

  /* ------------------------------------------------------------ 되돌리기·지우기 */
  function doUndo() {
    if (active) return;
    var list = curStrokes(), hist = curUndo();
    if (!hist.length) return;
    var act = hist.pop();
    if (act.k === 's') list.pop();
    else if (act.k === 'c') { for (var i = 0; i < act.list.length; i++) list.push(act.list[i]); }
    redraw(); clearLive(); refreshUI();
  }

  function doClear() {
    if (active) cancelStroke();
    var list = curStrokes();
    if (!list.length) return;
    curUndo().push({ k: 'c', list: list.slice() });
    list.length = 0;
    redraw(); clearLive(); refreshUI();
  }

  /* ------------------------------------------------------------ 획 그리기 (Pointer Events) */
  function inCanvasRect(e) {
    var r = liveCv.getBoundingClientRect();
    return e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
  }

  function makeStroke(isPen) {
    var pz = isPen;
    if (S.tool === 'erase') return { t: 'erase', c: '#000', w: WIDTH.erase[S.size], pz: pz, pts: [] };
    if (S.tool === 'hl') return { t: 'hl', c: S.hl, w: WIDTH.hl[S.size], pz: pz, pts: [] };
    return { t: 'pen', c: S.color, w: WIDTH.pen[S.size], pz: pz, pts: [] };
  }

  function addPoint(stroke, e, rect) {
    var nx = clamp((e.clientX - rect.left) / rect.width, 0, 1);
    var ny = clamp((e.clientY - rect.top) / rect.height, 0, 1);
    var p = (stroke.pz && typeof e.pressure === 'number' && e.pressure > 0) ? e.pressure : -1;
    var last = stroke.pts[stroke.pts.length - 1];
    if (last) {
      var dx = (nx - last[0]) * rect.width, dy = (ny - last[1]) * rect.height;
      if (dx * dx + dy * dy < 0.35) return;   // 미세 중복점 거르기
    }
    stroke.pts.push([nx, ny, p]);
  }

  function startStroke(e) {
    var rect = liveCv.getBoundingClientRect();
    var isPen = e.pointerType === 'pen';
    var s = makeStroke(isPen);
    active = { id: e.pointerId, stroke: s, rect: rect, type: e.pointerType };
    addPoint(s, e, rect);
    lastStrokeAt = Date.now();
    try { liveCv.setPointerCapture(e.pointerId); } catch (err) {}
    drawLive();
  }

  function cancelStroke() {
    if (!active) return;
    try { liveCv.releasePointerCapture(active.id); } catch (err) {}
    active = null;
    clearLive();
  }

  function finishStroke() {
    if (!active) return;
    var s = active.stroke;
    try { liveCv.releasePointerCapture(active.id); } catch (err) {}
    active = null;
    clearLive();
    lastStrokeAt = Date.now();
    if (!s.pts.length) return;
    curStrokes().push(s);
    curUndo().push({ k: 's' });
    renderStroke(commitCtx, s, commitCv.width, commitCv.height, false);
    refreshUI();
  }

  function isUiTarget(t) {
    return !!(t && t.closest && t.closest('[data-rt-pen-ui]'));
  }

  function onDown(e) {
    if (!S.on) return;
    var isPen = e.pointerType === 'pen';
    if (!isPen) lastUiDownAt = Date.now();
    if (isUiTarget(e.target)) return;

    // 펜이 그리는 중에 닿은 손가락(손바닥)은 무시 → 팜 리젝션 보완
    if (active && S.mode === 'penonly' && !isPen) {
      if (e.cancelable) e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (active) return;

    if (S.mode === 'penonly') {
      if (!isPen) return;               // 손가락·마우스는 기존 버튼/UI로 그대로 통과
      if (!inCanvasRect(e)) return;     // 보드 밖(상단바·내비바 버튼)에서는 펜도 버튼 조작
    } else {
      // 손+펜 모드: 이벤트는 슬라이드 위 라이브 캔버스에서만 시작된다
      if (e.target !== liveCv) return;
    }
    // 애플펜슬(pointerType==='pen')은 어떤 경우에도 기본 동작(스크롤·선택)을 막고 획을 시작한다
    if (isPen) e.preventDefault();
    else if (e.cancelable) e.preventDefault();
    e.stopPropagation();
    startStroke(e);
  }

  function onMove(e) {
    if (!active) return;
    if (e.pointerId !== active.id) return;
    if (e.cancelable) e.preventDefault();
    e.stopPropagation();
    var evs = null;
    try { evs = e.getCoalescedEvents ? e.getCoalescedEvents() : null; } catch (err) { evs = null; }
    if (!evs || !evs.length) evs = [e];
    for (var i = 0; i < evs.length; i++) addPoint(active.stroke, evs[i], active.rect);
    drawLive();
  }

  function onUp(e) {
    if (!active) return;
    if (e.pointerId !== active.id) return;
    if (e.cancelable) e.preventDefault();
    e.stopPropagation();
    if (e.type === 'pointercancel') {
      // iPad Safari가 제스처를 가로챌 때 pointercancel을 보낸다.
      // 이미 2점 이상 그려진 획은 깜빡 사라지지 않게 확정하고, 점이 하나뿐이면 버린다.
      if (active.stroke.pts.length >= 2) finishStroke(); else cancelStroke();
      return;
    }
    finishStroke();
  }

  function onClickCapture(e) {
    if (!S.on) return;
    if (isUiTarget(e.target)) return;
    if (S.mode === 'penonly' && active) { e.preventDefault(); e.stopPropagation(); return; }
    // 펜 획 직후 생기는 합성 클릭이 슬라이드 버튼을 누르지 않게
    // (손가락·마우스가 방금 눌러서 생긴 진짜 클릭은 그대로 통과시킨다)
    if (S.mode === 'penonly' && (Date.now() - lastStrokeAt) < 300 && (Date.now() - lastUiDownAt) > 120) {
      e.preventDefault(); e.stopPropagation();
    }
  }

  /* ------------------------------------------------------------ iPadOS Safari 애플펜슬 터치 가드 */
  // iPad Safari는 pointer-events:none 캔버스 아래 DOM에 애플펜슬이 닿으면 그 요소의 touch-action 기준으로
  // 스크롤·텍스트 선택·Scribble을 시작하고 pointercancel을 보낸다. 펜 ON 동안 문서 캡처 단계에서
  // touch 이벤트를 먼저 받아 stylus 터치(touchType==='stylus')만 기본 동작을 막는다.
  // 손가락 터치(touchType==='direct')와 [data-rt-pen-ui] 버튼 위 터치는 절대 막지 않는다.
  var TOUCH_GUARD_OPTS = { passive: false, capture: true };

  function isStylusTouch(t) { return !!t && t.touchType === 'stylus'; }

  function touchInCanvas(t) {
    if (!liveCv) return false;
    var r = liveCv.getBoundingClientRect();
    return t.clientX >= r.left && t.clientX <= r.right && t.clientY >= r.top && t.clientY <= r.bottom;
  }

  function onTouchGuardStart(e) {
    if (!S.on) return;
    var list = e.changedTouches || [];
    var block = false;
    var ui = isUiTarget(e.target);
    for (var i = 0; i < list.length; i++) {
      var t = list[i];
      if (!isStylusTouch(t)) continue;          // 손가락(direct)은 기존 버튼 클릭 그대로
      if (ui) continue;                          // [data-rt-pen-ui] 툴바·펜 버튼 위 터치는 막지 않음
      if (!touchInCanvas(t)) continue;           // 상단바·내비바 버튼 위 펜 터치도 그대로 통과
      stylusTouchIds[t.identifier] = true;
      block = true;
    }
    if (block && e.cancelable) e.preventDefault();
  }

  function onTouchGuardMove(e) {
    if (!S.on) return;
    var list = e.touches || [];
    var block = false;
    for (var i = 0; i < list.length; i++) {
      var t = list[i];
      if (isStylusTouch(t) && stylusTouchIds[t.identifier]) { block = true; break; }
    }
    if (block && e.cancelable) e.preventDefault();
  }

  function onTouchGuardEnd(e) {
    var list = e.changedTouches || [];
    var block = false;
    for (var i = 0; i < list.length; i++) {
      var t = list[i];
      if (stylusTouchIds[t.identifier]) { block = true; delete stylusTouchIds[t.identifier]; }
    }
    if (!S.on || !block) return;
    if (e.cancelable) e.preventDefault();
  }

  function attachTouchGuard() {
    if (touchGuardBound) return;
    touchGuardBound = true;
    stylusTouchIds = {};
    document.addEventListener('touchstart', onTouchGuardStart, TOUCH_GUARD_OPTS);
    document.addEventListener('touchmove', onTouchGuardMove, TOUCH_GUARD_OPTS);
    document.addEventListener('touchend', onTouchGuardEnd, TOUCH_GUARD_OPTS);
    document.addEventListener('touchcancel', onTouchGuardEnd, TOUCH_GUARD_OPTS);
  }

  function detachTouchGuard() {
    if (!touchGuardBound) return;
    touchGuardBound = false;
    stylusTouchIds = {};
    document.removeEventListener('touchstart', onTouchGuardStart, true);
    document.removeEventListener('touchmove', onTouchGuardMove, true);
    document.removeEventListener('touchend', onTouchGuardEnd, true);
    document.removeEventListener('touchcancel', onTouchGuardEnd, true);
  }

  function bindEvents() {
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('pointermove', onMove, true);
    window.addEventListener('pointerup', onUp, true);
    window.addEventListener('pointercancel', onUp, true);
    window.addEventListener('click', onClickCapture, true);
    window.addEventListener('resize', onResize);
    window.addEventListener('orientationchange', function () { setTimeout(onResize, 120); });
    if (window.visualViewport) {
      try { window.visualViewport.addEventListener('resize', onResize); } catch (e) {}
    }
    if (window.ResizeObserver) {
      try {
        var ro = new ResizeObserver(function () { scheduleResize(); });
        ro.observe(slideArea);
        ro.observe(stage);
      } catch (e) {}
    }
    document.addEventListener('keydown', function (e) {
      if (!S.on) return;
      if (e.key === 'Escape') { setPen(false); }
    });
  }

  var resizeQueued = false;
  function scheduleResize() {
    if (resizeQueued) return;
    resizeQueued = true;
    requestAnimationFrame(function () {
      resizeQueued = false;
      placeToggle();
      resizeCanvases();
      if (!manualPos) dockSpot = null;
      if (S.on) placeToolbar();
    });
  }
  function onResize() {
    placeToggle();
    resizeCanvases();
    if (!manualPos) dockSpot = null;
    if (S.on) placeToolbar();
  }

  /* ------------------------------------------------------------ 시작 */
  function boot() {
    stage = document.getElementById('stage');
    slideArea = document.getElementById('slideArea');
    if (!stage || !slideArea) return;

    injectCSS();
    buildCanvases();
    buildToolbar();
    buildToggle();
    bindEvents();

    try {
      var saved = JSON.parse(localStorage.getItem('rtPenBarPos') || 'null');
      if (saved && typeof saved.left === 'number' && typeof saved.top === 'number') manualPos = saved;
    } catch (e0) {}

    applyMode();
    checkSlide();
    refreshUI();
    resizeCanvases();
    placeToggle();

    setTimeout(onResize, 80);
    setTimeout(onResize, 320);
    setInterval(function () { checkSlide(); placeToggle(); }, 150);

    window.__ritalkPen = {
      state: S,
      strokes: strokesByKey,
      undoMap: undoByKey,
      slideKey: slideKey,
      setPen: setPen,
      isTouchGuardBound: function () { return touchGuardBound; },
      undo: doUndo,
      clear: doClear,
      redraw: redraw
    };
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
