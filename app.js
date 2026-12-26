'use strict';
/* 이지스캔 — 100% 클라이언트 문서 스캐너 */
const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const PRESETS = {
  auto: { flat: 80, desp: 30, con: 45, color: 'color' },
  bw:   { flat: 90, desp: 60, con: 70, color: 'bw' },
  hl:   { flat: 85, desp: 20, con: 30, color: 'hl' },
  orig: { flat: 0,  desp: 0,  con: 0,  color: 'none' },
};
const S = { pages: [], cur: -1, mode: 'adjust', compare: false, book: false };
const mk = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };
const ctx2d = c => c.getContext('2d', { willReadFrequently: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));

function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('show'), 1800); }
function show(id) { $$('.view').forEach(v => v.classList.toggle('active', v.id === id)); }

/* ---------- 이미지 로딩 ---------- */
function fitCanvas(src, w, h, max) {
  const s = Math.min(1, max / Math.max(w, h));
  const c = mk(Math.round(w * s), Math.round(h * s));
  ctx2d(c).drawImage(src, 0, 0, c.width, c.height);
  return c;
}
async function fileToCanvas(file) {
  const url = URL.createObjectURL(file);
  try { const img = new Image(); img.src = url; await img.decode(); return fitCanvas(img, img.naturalWidth, img.naturalHeight, 3000); }
  finally { URL.revokeObjectURL(url); }
}
function addPage(canvas) {
  const page = { src: canvas, quad: detectQuad(canvas), rot: 0, set: { ...PRESETS.auto, preset: 'auto' }, strokes: [], thumb: '', curveOn: S.book && !!window.Curve, curve: null };
  S.pages.push(page);
  makeThumb(page);
  return page;
}

/* ---------- 테두리 자동 감지 ---------- */
function detectQuad(src) {
  const W = src.width, H = src.height, s = 256 / Math.max(W, H);
  const w = Math.max(8, Math.round(W * s)), h = Math.max(8, Math.round(H * s));
  const c = mk(w, h), x = ctx2d(c); x.drawImage(src, 0, 0, w, h);
  const d = x.getImageData(0, 0, w, h).data, n = w * h, g = new Uint8Array(n), hist = new Array(256).fill(0);
  for (let i = 0; i < n; i++) {
    const r = d[i * 4], gg = d[i * 4 + 1], b = d[i * 4 + 2];
    const mx = Math.max(r, gg, b), mn = Math.min(r, gg, b);
    // 밝고 채도가 낮은 영역(종이)을 강조
    const v = Math.max(0, Math.min(255, (0.299 * r + 0.587 * gg + 0.114 * b) - (mx - mn) * 0.5));
    g[i] = v; hist[g[i]]++;
  }
  // Otsu
  let sum = 0; for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sB = 0, wB = 0, best = 0, t = 128;
  for (let i = 0; i < 256; i++) {
    wB += hist[i]; if (!wB) continue; const wF = n - wB; if (!wF) break;
    sB += i * hist[i]; const mB = sB / wB, mF = (sum - sB) / wF, v = wB * wF * (mB - mF) ** 2;
    if (v > best) { best = v; t = i; }
  }
  // 가장 큰 밝은 연결 영역
  const lab = new Int32Array(n), stack = new Int32Array(n);
  let bestLab = 0, bestSize = 0, cur = 0;
  for (let i = 0; i < n; i++) {
    if (g[i] <= t || lab[i]) continue;
    cur++; let sp = 0, size = 0; stack[sp++] = i; lab[i] = cur;
    while (sp) {
      const p = stack[--sp]; size++; const px = p % w, py = (p / w) | 0;
      const nb = [px > 0 ? p - 1 : -1, px < w - 1 ? p + 1 : -1, py > 0 ? p - w : -1, py < h - 1 ? p + w : -1];
      for (const q of nb) if (q >= 0 && !lab[q] && g[q] > t) { lab[q] = cur; stack[sp++] = q; }
    }
    if (size > bestSize) { bestSize = size; bestLab = cur; }
  }
  const inset = () => [[W * .05, H * .05], [W * .95, H * .05], [W * .95, H * .95], [W * .05, H * .95]];
  if (bestSize < n * 0.08 || bestSize > n * 0.985) return inset();
  let tl, tr, br, bl, a = Infinity, b2 = -Infinity, c2 = -Infinity, d2 = Infinity;
  for (let i = 0; i < n; i++) {
    if (lab[i] !== bestLab) continue;
    const px = i % w, py = (i / w) | 0, s1 = px + py, s2 = px - py;
    if (s1 < a) { a = s1; tl = [px, py]; } if (s1 > b2) { b2 = s1; br = [px, py]; }
    if (s2 > c2) { c2 = s2; tr = [px, py]; } if (s2 < d2) { d2 = s2; bl = [px, py]; }
  }
  const q = [tl, tr, br, bl].map(([px, py]) => [Math.min(W, (px + .5) / s), Math.min(H, (py + .5) / s)]);
  return polyArea(q) < W * H * 0.08 ? inset() : q;
}
function polyArea(q) { let a = 0; for (let i = 0; i < 4; i++) { const [x1, y1] = q[i], [x2, y2] = q[(i + 1) % 4]; a += x1 * y2 - x2 * y1; } return Math.abs(a / 2); }

/* ---------- 4점 호모그래피 ---------- */
function solve(A, b) {
  const n = b.length;
  for (let i = 0; i < n; i++) A[i] = [...A[i], b[i]];
  for (let c = 0; c < n; c++) {
    let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    [A[c], A[p]] = [A[p], A[c]];
    for (let r = 0; r < n; r++) if (r !== c) { const f = A[r][c] / A[c][c]; for (let k = c; k <= n; k++) A[r][k] -= f * A[c][k]; }
  }
  return A.map((row, i) => row[n] / row[i]);
}
function homography(from, to) {
  const A = [], b = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = from[i], [u, v] = to[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
  }
  return [...solve(A, b), 1];
}
const dist = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]);
function warp(page) {
  const src = page.src, q = page.quad;
  if (!page.srcData) page.srcData = ctx2d(src).getImageData(0, 0, src.width, src.height);
  let ow = Math.max(dist(q[0], q[1]), dist(q[3], q[2])), oh = Math.max(dist(q[0], q[3]), dist(q[1], q[2]));
  const sc = Math.min(1, 2400 / Math.max(ow, oh)); ow = Math.max(4, Math.round(ow * sc)); oh = Math.max(4, Math.round(oh * sc));
  const Hm = homography([[0, 0], [ow, 0], [ow, oh], [0, oh]], q);
  const out = mk(ow, oh), octx = ctx2d(out), od = octx.createImageData(ow, oh), o = od.data;
  const sd = page.srcData.data, SW = src.width, SH = src.height;
  let k = 0;
  for (let y = 0; y < oh; y++) for (let x = 0; x < ow; x++, k += 4) {
    const X = x + .5, Y = y + .5, den = Hm[6] * X + Hm[7] * Y + 1;
    let sx = (Hm[0] * X + Hm[1] * Y + Hm[2]) / den - .5, sy = (Hm[3] * X + Hm[4] * Y + Hm[5]) / den - .5;
    sx = Math.max(0, Math.min(SW - 1.001, sx)); sy = Math.max(0, Math.min(SH - 1.001, sy));
    const x0 = sx | 0, y0 = sy | 0, fx = sx - x0, fy = sy - y0, i0 = (y0 * SW + x0) * 4, i1 = i0 + SW * 4;
    for (let c = 0; c < 3; c++) {
      const top = sd[i0 + c] + (sd[i0 + 4 + c] - sd[i0 + c]) * fx, bot = sd[i1 + c] + (sd[i1 + 4 + c] - sd[i1 + c]) * fx;
      o[k + c] = top + (bot - top) * fy;
    }
    o[k + 3] = 255;
  }
  octx.putImageData(od, 0, 0);
  return out;
}
function rotate(c, rot) {
  rot = ((rot % 4) + 4) % 4; if (!rot) return c;
  const r = rot % 2 ? mk(c.height, c.width) : mk(c.width, c.height), x = ctx2d(r);
  x.translate(r.width / 2, r.height / 2); x.rotate(rot * Math.PI / 2); x.drawImage(c, -c.width / 2, -c.height / 2);
  return r;
}

/* ---------- 보정 필터 ---------- */
function background(src) {
  // 축소 → 최대값 필터(글자 제거) → 블러 → 확대 = 조명/그림자 맵
  const s = Math.min(1, 160 / Math.max(src.width, src.height));
  const w = Math.max(2, Math.round(src.width * s)), h = Math.max(2, Math.round(src.height * s));
  const sm = mk(w, h), x = ctx2d(sm); x.drawImage(src, 0, 0, w, h);
  const id = x.getImageData(0, 0, w, h); let d = id.data;
  const pass = (fn, r) => {
    const o = new Uint8ClampedArray(d);
    for (let y = 0; y < h; y++) for (let xx = 0; xx < w; xx++) for (let c = 0; c < 3; c++) {
      let acc = fn === 'max' ? 0 : 0, cnt = 0;
      for (let dy = -r; dy <= r; dy++) { const yy = Math.min(h - 1, Math.max(0, y + dy));
        for (let dx = -r; dx <= r; dx++) { const x2 = Math.min(w - 1, Math.max(0, xx + dx)); const v = d[(yy * w + x2) * 4 + c];
          if (fn === 'max') { if (v > acc) acc = v; } else { acc += v; cnt++; } } }
      o[(y * w + xx) * 4 + c] = fn === 'max' ? acc : acc / cnt;
    }
    d.set(o);
  };
  pass('max', 2); pass('max', 1); pass('avg', 2); pass('avg', 2);
  x.putImageData(id, 0, 0);
  const big = mk(src.width, src.height), bx = ctx2d(big); bx.imageSmoothingEnabled = true; bx.imageSmoothingQuality = 'high';
  bx.drawImage(sm, 0, 0, src.width, src.height);
  return bx.getImageData(0, 0, src.width, src.height).data;
}
function processImg(wc, set) {
  const w = wc.width, h = wc.height, out = mk(w, h), cx = ctx2d(out);
  cx.drawImage(wc, 0, 0);
  if (set.color === 'none' && !set.flat && !set.desp && !set.con) return out;
  const id = cx.getImageData(0, 0, w, h), d = id.data, n = w * h;
  if (set.flat > 0) {
    const bg = background(wc), k = set.flat / 100;
    for (let i = 0; i < n * 4; i += 4) for (let c = 0; c < 3; c++) {
      const v = Math.min(255, d[i + c] / Math.max(bg[i + c], 1) * 255);
      d[i + c] = d[i + c] * (1 - k) + v * k;
    }
  }
  if (set.con > 0) {
    const k = set.con / 100, lo = k * 80, hi = 255 - k * 45, lut = new Uint8ClampedArray(256);
    for (let v = 0; v < 256; v++) { const t = Math.max(0, Math.min(1, (v - lo) / (hi - lo))); lut[v] = 255 * Math.pow(t, 1 + k * 0.6); }
    for (let i = 0; i < n * 4; i += 4) { d[i] = lut[d[i]]; d[i + 1] = lut[d[i + 1]]; d[i + 2] = lut[d[i + 2]]; }
  }
  if (set.color === 'bw') {
    const th = 170 + set.con * 0.4;
    for (let i = 0; i < n * 4; i += 4) { const l = .299 * d[i] + .587 * d[i + 1] + .114 * d[i + 2], v = l < th ? (l < th - 40 ? 0 : (l - th + 40) * 255 / 40 * 0.5) : 255; d[i] = d[i + 1] = d[i + 2] = v; }
  } else if (set.color === 'hl') {
    for (let i = 0; i < n * 4; i += 4) {
      const r = d[i], g = d[i + 1], b = d[i + 2], mx = Math.max(r, g, b), mn = Math.min(r, g, b), sat = mx - mn, l = .299 * r + .587 * g + .114 * b;
      if (sat < 28) { const v = l > 195 ? 255 : l * 0.9; d[i] = d[i + 1] = d[i + 2] = v; }  // 무채색 → 배경 흰색, 글자 진하게
      else { for (let c = 0; c < 3; c++) d[i + c] = Math.max(0, Math.min(255, l + (d[i + c] - l) * 1.35)); } // 펜·형광펜 색 유지/강화
    }
  } else if (set.color === 'color') {
    for (let i = 0; i < n * 4; i += 4) if (d[i] > 232 && d[i + 1] > 232 && d[i + 2] > 232) d[i] = d[i + 1] = d[i + 2] = 255;
  }
  if (set.desp > 0) despeckle(d, w, h, set.desp);
  cx.putImageData(id, 0, 0);
  return out;
}
function despeckle(d, w, h, strength) {
  const r = 1 + Math.floor(strength / 50), area = (2 * r + 1) ** 2, thr = Math.max(1, Math.floor(area * strength / 100 * 0.35));
  const W1 = w + 1, I = new Uint32Array(W1 * (h + 1));
  for (let y = 0; y < h; y++) { let row = 0; for (let x = 0; x < w; x++) { const i = (y * w + x) * 4; row += (.299 * d[i] + .587 * d[i + 1] + .114 * d[i + 2]) < 150 ? 1 : 0; I[(y + 1) * W1 + x + 1] = I[y * W1 + x + 1] + row; } }
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - r), y1 = Math.min(h, y + r + 1);
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4; if ((.299 * d[i] + .587 * d[i + 1] + .114 * d[i + 2]) >= 150) continue;
      const x0 = Math.max(0, x - r), x1 = Math.min(w, x + r + 1);
      const cnt = I[y1 * W1 + x1] - I[y0 * W1 + x1] - I[y1 * W1 + x0] + I[y0 * W1 + x0];
      if (cnt <= thr) d[i] = d[i + 1] = d[i + 2] = 255;
    }
  }
}
function paperColor(c) {
  const s = Math.min(1, 120 / Math.max(c.width, c.height)), w = Math.max(1, Math.round(c.width * s)), h = Math.max(1, Math.round(c.height * s));
  const t = mk(w, h), x = ctx2d(t); x.drawImage(c, 0, 0, w, h); const d = x.getImageData(0, 0, w, h).data, px = [];
  for (let i = 0; i < d.length; i += 4) px.push([.299 * d[i] + .587 * d[i + 1] + .114 * d[i + 2], d[i], d[i + 1], d[i + 2]]);
  px.sort((a, b) => b[0] - a[0]); const top = px.slice(0, Math.max(1, Math.floor(px.length * 0.3))), m = [0, 0, 0];
  for (const p of top) { m[0] += p[1]; m[1] += p[2]; m[2] += p[3]; }
  return `rgb(${m.map(v => Math.round(v / top.length)).join(',')})`;
}

/* ---------- 렌더 파이프라인 ---------- */
function invalidate(page, level) { // level: 'warp' | 'proc' | 'final'
  if (level === 'warp') { page.warped = null; page.paper = null; }
  if (level === 'warp' || level === 'proc') page.proc = null;
  page.final = null;
}
function drawStrokes(cx, page, strokes) {
  cx.save(); cx.lineCap = cx.lineJoin = 'round'; cx.strokeStyle = cx.fillStyle = page.paper;
  for (const st of strokes) {
    cx.lineWidth = st.size; cx.shadowColor = page.paper; cx.shadowBlur = st.size * 0.35;
    cx.beginPath(); cx.moveTo(st.pts[0][0], st.pts[0][1]);
    if (st.pts.length === 1) cx.lineTo(st.pts[0][0] + .1, st.pts[0][1]);
    for (const p of st.pts) cx.lineTo(p[0], p[1]);
    cx.stroke();
  }
  cx.restore();
}
function ensure(page) {
  if (!page.warped) {
    const planar = warp(page); let geo = planar;
    if (page.curveOn && window.Curve) {
      if (!page.curve) page.curve = Curve.analyze(planar);
      geo = Curve.dewarp(planar, page.curve.ct, page.curve.cb);
    }
    page.planar = page.curveOn ? rotate(planar, page.rot) : null;
    page.warped = rotate(geo, page.rot);
  }
  if (!page.proc) { page.proc = processImg(page.warped, page.set); page.paper = paperColor(page.proc); }
  if (!page.final) {
    const f = mk(page.proc.width, page.proc.height), cx = ctx2d(f); cx.drawImage(page.proc, 0, 0);
    drawStrokes(cx, page, page.strokes); page.final = f; makeThumb(page);
  }
  return page.final;
}
function makeThumb(page) {
  const c = page.final || page.src;
  page.thumb = fitCanvas(c, c.width, c.height, 320).toDataURL('image/jpeg', 0.7);
}

/* ---------- 페이지 목록 ---------- */
function renderPages() {
  const g = $('#pageGrid'); g.innerHTML = '';
  S.pages.forEach((p, i) => {
    const card = document.createElement('div'); card.className = 'card';
    card.innerHTML = `<img alt="페이지 ${i + 1}"><span class="num">${i + 1}</span><div class="ops"><button data-a="l" aria-label="앞으로">◀</button><button data-a="d" aria-label="삭제">🗑</button><button data-a="r" aria-label="뒤로">▶</button></div>`;
    card.querySelector('img').src = p.thumb;
    card.querySelector('img').onclick = () => openEditor(i);
    card.querySelectorAll('button').forEach(b => b.onclick = () => {
      const a = b.dataset.a;
      if (a === 'd') { if (confirm(`${i + 1}페이지를 삭제할까요?`)) S.pages.splice(i, 1); }
      else { const j = a === 'l' ? i - 1 : i + 1; if (j < 0 || j >= S.pages.length) return; [S.pages[i], S.pages[j]] = [S.pages[j], S.pages[i]]; }
      renderPages();
    });
    g.appendChild(card);
  });
  $('#pageCount').textContent = `${S.pages.length}페이지`;
  $('#empty').style.display = S.pages.length ? 'none' : '';
}
async function importFiles(files) {
  if (!files.length) return;
  toast(`${files.length}장 불러오는 중…`);
  let ok = 0;
  for (const f of files) { try { addPage(await fileToCanvas(f)); ok++; } catch (e) { console.warn('불러오기 실패', f.name, e); } await sleep(0); }
  renderPages(); toast(`${ok}장 추가됨`);
  if (ok && $('#cameraView').classList.contains('active')) updateCamCount();
}
$('#btnImport').onclick = $('#camImport').onclick = () => $('#fileInput').click();
$('#fileInput').onchange = e => { const f = [...e.target.files]; e.target.value = ''; importFiles(f).then(() => { if ($('#cameraView').classList.contains('active')) return; }); };

/* ---------- 카메라 & 자동 스캔 ---------- */
const cam = { stream: null, prev: null, still: 0, last: 0, armed: true, cool: 0, raf: 0 };
const small = mk(48, 36), smallCx = ctx2d(small);
async function openCamera() {
  if (!navigator.mediaDevices?.getUserMedia) { toast('이 브라우저는 카메라를 지원하지 않아요 (https 필요)'); return; }
  try {
    cam.stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 3840 }, height: { ideal: 2160 } } });
  } catch (e) { console.warn(e); toast('카메라 권한이 필요합니다'); return; }
  const v = $('#video'); v.srcObject = cam.stream; await v.play().catch(() => {});
  show('cameraView'); updateCamCount(); cam.prev = null; cam.still = 0; cam.armed = true; cam.last = performance.now();
  cam.raf = requestAnimationFrame(camLoop);
}
function closeCamera() {
  cancelAnimationFrame(cam.raf); cam.stream?.getTracks().forEach(t => t.stop()); cam.stream = null;
  renderPages(); show('pagesView');
}
function setRing(p) { $('#ring').style.strokeDashoffset = 276.5 * (1 - Math.max(0, Math.min(1, p))); }
function camLoop(now) {
  cam.raf = requestAnimationFrame(camLoop);
  if (now - cam.last < 120) return;
  const dt = now - cam.last; cam.last = now;
  const v = $('#video'); if (!v.videoWidth) return;
  smallCx.drawImage(v, 0, 0, 48, 36);
  const d = smallCx.getImageData(0, 0, 48, 36).data, g = new Uint8Array(48 * 36);
  for (let i = 0; i < g.length; i++) g[i] = (d[i * 4] + d[i * 4 + 1] * 2 + d[i * 4 + 2]) >> 2;
  let diff = 99; if (cam.prev) { diff = 0; for (let i = 0; i < g.length; i++) diff += Math.abs(g[i] - cam.prev[i]); diff /= g.length; }
  cam.prev = g;
  if (!$('#autoToggle').checked) { setRing(0); return; }
  if (diff > 7) cam.armed = true;
  if (now < cam.cool || !cam.armed) { cam.still = 0; setRing(0); $('#camHint').textContent = now < cam.cool ? '촬영됨! 다음 페이지를 준비하세요' : '다음 페이지로 바꾸면 자동 촬영됩니다'; return; }
  if (diff < 3.5) cam.still += dt; else cam.still = Math.max(0, cam.still - dt * 2);
  setRing(cam.still / 1500);
  $('#camHint').textContent = cam.still > 0 ? '그대로 유지하세요…' : '문서를 화면에 맞추고 잠시 멈추세요';
  if (cam.still >= 1500) { capture(); cam.armed = false; }
}
function capture() {
  const v = $('#video'); if (!v.videoWidth) return;
  const c = fitCanvas(v, v.videoWidth, v.videoHeight, 3000);
  addPage(c);
  const f = $('#flash'); f.classList.add('go'); requestAnimationFrame(() => requestAnimationFrame(() => f.classList.remove('go')));
  navigator.vibrate?.(40);
  cam.still = 0; cam.cool = performance.now() + 2000; setRing(0); updateCamCount();
}
function updateCamCount() { $('#camCount').textContent = S.pages.length; }
$('#btnCamera').onclick = openCamera;
$('#shutter').onclick = () => { capture(); cam.armed = false; };
$('#camClose').onclick = $('#camDone').onclick = closeCamera;

/* ---------- 편집기 ---------- */
const page = () => S.pages[S.cur];
function openEditor(i) { S.cur = i; S.compare = false; show('editView'); setMode('adjust'); }
function setMode(m) {
  if (S.mode === 'crop' && m !== 'crop' && page()?._quadDirty) { invalidate(page(), 'warp'); page()._quadDirty = false; }
  S.mode = m;
  $$('.tabs button').forEach(b => b.classList.toggle('sel', b.dataset.m === m));
  $('#panelCrop').classList.toggle('active', m === 'crop');
  $('#panelAdjust').classList.toggle('active', m === 'adjust');
  $('#panelErase').classList.toggle('active', m === 'erase');
  $('#wrap').classList.toggle('crop', m === 'crop');
  syncControls(); render();
}
$$('.tabs button').forEach(b => b.onclick = () => setMode(b.dataset.m));
function fitWrap(w, h) {
  const st = $('#stage').getBoundingClientRect(), pad = 16, s = Math.min((st.width - pad * 2) / w, (st.height - pad * 2) / h);
  const wr = $('#wrap'); wr.style.width = w * s + 'px'; wr.style.height = h * s + 'px';
}
let renderTok = 0;
async function render() {
  const p = page(); if (!p) return;
  $('#edTitle').textContent = `${S.cur + 1} / ${S.pages.length}`;
  const view = $('#view'), tok = ++renderTok;
  if (S.mode === 'crop') {
    view.width = p.src.width; view.height = p.src.height; ctx2d(view).drawImage(p.src, 0, 0);
    fitWrap(p.src.width, p.src.height); $('#quadSvg').setAttribute('viewBox', `0 0 ${p.src.width} ${p.src.height}`); drawQuad();
    return;
  }
  if (!p.final || !p.proc) { $('#busy').textContent = p.curveOn && !p.warped ? '곡면 분석 및 펴기 중...' : '처리 중…'; $('#busy').classList.add('show'); await sleep(30); if (tok !== renderTok) return; }
  try { ensure(p); } catch (e) { console.error(e); toast('처리 오류'); }
  $('#busy').classList.remove('show');
  if (tok !== renderTok) return;
  const img = S.compare ? (p.planar || p.warped) : p.final;
  view.width = img.width; view.height = img.height; ctx2d(view).drawImage(img, 0, 0);
  fitWrap(img.width, img.height);
}
window.addEventListener('resize', () => { if ($('#editView').classList.contains('active')) render(); });
$('#edBack').onclick = () => { if (page()?._quadDirty) { invalidate(page(), 'warp'); page()._quadDirty = false; } renderPages(); show('pagesView'); };

/* 자르기 */
function applyH(H, x, y) { const d = H[6] * x + H[7] * y + 1; return [(H[0] * x + H[1] * y + H[2]) / d, (H[3] * x + H[4] * y + H[5]) / d]; }
function showLoupe(cx, cy, ix, iy) {
  const L = $('#loupe'), p = page(), sz = 120, zoom = 2.5, wr = $('#wrap').getBoundingClientRect();
  const k = p.src.width / wr.width, half = sz / 2 / zoom * k, lx = L.getContext('2d');
  L.width = L.height = sz; L.style.display = 'block';
  L.style.left = Math.max(4, Math.min(innerWidth - sz - 4, cx - sz / 2)) + 'px';
  L.style.top = (cy - sz - 50 < 4 ? cy + 50 : cy - sz - 50) + 'px';
  lx.fillStyle = '#000'; lx.fillRect(0, 0, sz, sz);
  lx.drawImage(p.src, ix - half, iy - half, half * 2, half * 2, 0, 0, sz, sz);
  lx.strokeStyle = '#3b82f6'; lx.lineWidth = 1.5; lx.beginPath(); lx.moveTo(sz / 2, 0); lx.lineTo(sz / 2, sz); lx.moveTo(0, sz / 2); lx.lineTo(sz, sz / 2); lx.stroke();
}
function drawQuad() {
  const p = page(), W = p.src.width, H = p.src.height;
  const curved = p.curveOn && p.curve, Hu = homography([[0, 0], [1, 0], [1, 1], [0, 1]], p.quad), arch = u => 1 - (2 * u - 1) ** 2;
  const ct = curved ? p.curve.ct : 0, cb = curved ? p.curve.cb : 0, pts = [];
  for (let k = 0; k <= 20; k++) { const u = k / 20; pts.push(applyH(Hu, u, ct * arch(u))); }
  for (let k = 20; k >= 0; k--) { const u = k / 20; pts.push(applyH(Hu, u, 1 + cb * arch(u))); }
  $('#quadPoly').setAttribute('points', pts.map(q => q.join(',')).join(' '));
  $$('.handle').forEach(hd => {
    const i = hd.dataset.i, q = i === 't' ? applyH(Hu, .5, ct) : i === 'b' ? applyH(Hu, .5, 1 + cb) : p.quad[+i];
    hd.style.display = (i === 't' || i === 'b') && !curved ? 'none' : '';
    hd.style.left = (q[0] / W * 100) + '%'; hd.style.top = (q[1] / H * 100) + '%';
  });
}
$$('.handle').forEach(hd => {
  hd.addEventListener('pointerdown', e => { e.preventDefault(); hd.setPointerCapture(e.pointerId); hd.dragging = true; });
  hd.addEventListener('pointermove', e => {
    if (!hd.dragging) return; const p = page(), r = $('#wrap').getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * p.src.width, y = Math.max(0, Math.min(1, (e.clientY - r.top) / r.height)) * p.src.height;
    const i = hd.dataset.i;
    if (i === 't' || i === 'b') { const v = applyH(homography(p.quad, [[0, 0], [1, 0], [1, 1], [0, 1]]), x, y)[1]; p.curve[i === 't' ? 'ct' : 'cb'] = Math.max(-0.3, Math.min(0.3, i === 't' ? v : v - 1)); }
    else p.quad[+i] = [x, y];
    p._quadDirty = true; drawQuad(); showLoupe(e.clientX, e.clientY, x, y);
  });
  const end = () => { hd.dragging = false; $('#loupe').style.display = 'none'; };
  hd.addEventListener('pointerup', end); hd.addEventListener('pointercancel', end);
});
$('#cropAuto').onclick = () => { const p = page(); p.quad = detectQuad(p.src); p.curve = null; p._quadDirty = true; drawQuad(); toast('테두리를 다시 감지했어요'); };
$('#cropFull').onclick = () => { const p = page(), W = p.src.width, H = p.src.height; p.quad = [[0, 0], [W, 0], [W, H], [0, H]]; p._quadDirty = true; drawQuad(); };
$('#cropApply').onclick = () => { page()._quadDirty = true; setMode('adjust'); };
$('#rotL').onclick = () => { const p = page(); p.rot = (p.rot + 3) % 4; invalidate(p, 'warp'); if (S.mode === 'crop') setMode('adjust'); else render(); };
$('#rotR').onclick = () => { const p = page(); p.rot = (p.rot + 1) % 4; invalidate(p, 'warp'); if (S.mode === 'crop') setMode('adjust'); else render(); };

/* 보정 */
const sliders = { flat: ['#sFlat', '#oFlat'], desp: ['#sDesp', '#oDesp'], con: ['#sCon', '#oCon'] };
function syncControls() {
  const p = page(); if (!p) return;
  for (const [k, [s, o]] of Object.entries(sliders)) { $(s).value = p.set[k]; $(o).textContent = p.set[k]; }
  $$('.presets button').forEach(b => b.classList.toggle('sel', b.dataset.p === p.set.preset));
  $('#btnCompare').classList.toggle('on', S.compare);
  $('#bookToggle').checked = !!p.curveOn;
  $('#oBrush').textContent = $('#sBrush').value;
}
$$('.presets button').forEach(b => b.onclick = () => {
  const p = page(); p.set = { ...PRESETS[b.dataset.p], preset: b.dataset.p }; invalidate(p, 'proc'); S.compare = false; syncControls(); render();
});
let slT;
for (const [k, [s, o]] of Object.entries(sliders)) {
  $(s).addEventListener('input', () => {
    const p = page(); p.set[k] = +$(s).value; $(o).textContent = p.set[k];
    if (p.set.color === 'none') p.set.color = 'color';
    p.set.preset = 'custom'; $$('.presets button').forEach(b => b.classList.remove('sel'));
    clearTimeout(slT); slT = setTimeout(() => { invalidate(p, 'proc'); render(); }, 180);
  });
}
$('#btnCompare').onclick = () => { S.compare = !S.compare; syncControls(); render(); };
$('#btnApplyAll').onclick = () => { const s = page().set; S.pages.forEach(p => { if (p !== page()) { p.set = { ...s }; invalidate(p, 'proc'); } }); toast(`${S.pages.length}페이지에 적용했어요`); };

/* 책 곡면 펴기 (지연 로딩) */
let curveLoading = null;
function loadCurve() {
  if (window.Curve) return Promise.resolve();
  return curveLoading ||= new Promise((ok, no) => { const sc = document.createElement('script'); sc.src = 'curve.js'; sc.onload = ok; sc.onerror = () => { curveLoading = null; no(new Error('load')); }; document.head.appendChild(sc); });
}
$('#bookToggle').onchange = async e => {
  const on = e.target.checked, p = page();
  if (on) {
    $('#busy').textContent = '곡면 모듈 불러오는 중...'; $('#busy').classList.add('show');
    try { await loadCurve(); } catch { $('#busy').classList.remove('show'); e.target.checked = false; return toast('모듈을 불러오지 못했어요'); }
  }
  S.book = on; p.curveOn = on; S.compare = false; invalidate(p, 'warp'); syncControls();
  if (S.mode === 'crop') setMode('adjust'); else render();
  toast(on ? '책 곡면 펴기 ON' : '책 곡면 펴기 OFF');
};

/* 지우개 */
$('#sBrush').oninput = () => { $('#oBrush').textContent = $('#sBrush').value; };
let curStroke = null;
const view = $('#view');
function toImg(e) { const r = view.getBoundingClientRect(); return [(e.clientX - r.left) / r.width * view.width, (e.clientY - r.top) / r.height * view.height]; }
view.addEventListener('pointerdown', e => {
  if (S.mode !== 'erase' || S.compare) return; const p = page(); if (!p.final) return;
  e.preventDefault(); view.setPointerCapture(e.pointerId);
  const scale = view.width / view.getBoundingClientRect().width;
  curStroke = { size: +$('#sBrush').value * scale, pts: [toImg(e)] };
  drawStrokes(ctx2d(view), p, [curStroke]);
});
view.addEventListener('pointermove', e => {
  if (!curStroke) return; const p = page(), pt = toImg(e), last = curStroke.pts[curStroke.pts.length - 1];
  curStroke.pts.push(pt); drawStrokes(ctx2d(view), p, [{ size: curStroke.size, pts: [last, pt] }]);
});
const endStroke = () => { if (!curStroke) return; const p = page(); p.strokes.push(curStroke); curStroke = null; invalidate(p, 'final'); render(); };
view.addEventListener('pointerup', endStroke); view.addEventListener('pointercancel', endStroke);
$('#eraseUndo').onclick = () => { const p = page(); if (!p.strokes.length) return toast('되돌릴 작업이 없어요'); p.strokes.pop(); invalidate(p, 'final'); render(); };
$('#eraseReset').onclick = () => { const p = page(); p.strokes = []; invalidate(p, 'final'); render(); toast('지우개 작업을 모두 복원했어요'); };

/* ---------- 저장 ---------- */
const stamp = () => { const d = new Date(), z = n => String(n).padStart(2, '0'); return `${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}_${z(d.getHours())}${z(d.getMinutes())}`; };
const toBlob = (c, type, q) => new Promise(r => c.toBlob(r, type, q));
async function saveBlob(blob, name) {
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  const file = new File([blob], name, { type: blob.type });
  if (standalone && /iPhone|iPad|iPod/.test(navigator.userAgent) && navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file], title: name }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}
async function saveImage(type) {
  const p = page(); ensure(p);
  await saveBlob(await toBlob(p.final, type === 'png' ? 'image/png' : 'image/jpeg', 0.92), `스캔_${stamp()}_${S.cur + 1}.${type}`);
  toast('이미지를 저장했어요');
}
$('#savePng').onclick = () => saveImage('png');
$('#saveJpg').onclick = () => saveImage('jpg');

function buildPDF(imgs) { // imgs: [{bytes:Uint8Array, w, h}]
  const enc = new TextEncoder(), parts = [], offs = []; let len = 0;
  const push = x => { const b = typeof x === 'string' ? enc.encode(x) : x; parts.push(b); len += b.length; };
  const obj = (num, fn) => { offs[num] = len; push(`${num} 0 obj\n`); fn(); push('\nendobj\n'); };
  push(new Uint8Array([37, 80, 68, 70, 45, 49, 46, 52, 10, 37, 226, 227, 207, 211, 10])); // %PDF-1.4
  const n = imgs.length, kids = imgs.map((_, i) => `${3 + i * 3} 0 R`).join(' ');
  obj(1, () => push('<< /Type /Catalog /Pages 2 0 R >>'));
  obj(2, () => push(`<< /Type /Pages /Kids [${kids}] /Count ${n} >>`));
  imgs.forEach((im, i) => {
    const pw = 595.28, ph = +(pw * im.h / im.w).toFixed(2), b = 3 + i * 3;
    obj(b, () => push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pw} ${ph}] /Resources << /XObject << /Im0 ${b + 2} 0 R >> >> /Contents ${b + 1} 0 R >>`));
    const cs = `q ${pw} 0 0 ${ph} 0 0 cm /Im0 Do Q`;
    obj(b + 1, () => push(`<< /Length ${cs.length} >>\nstream\n${cs}\nendstream`));
    obj(b + 2, () => { push(`<< /Type /XObject /Subtype /Image /Width ${im.w} /Height ${im.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${im.bytes.length} >>\nstream\n`); push(im.bytes); push('\nendstream'); });
  });
  const total = 3 + n * 3, xref = len;
  let x = `xref\n0 ${total}\n0000000000 65535 f \n`;
  for (let i = 1; i < total; i++) x += String(offs[i]).padStart(10, '0') + ' 00000 n \n';
  push(x + `trailer\n<< /Size ${total} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return new Blob(parts, { type: 'application/pdf' });
}
$('#btnPdf').onclick = async () => {
  if (!S.pages.length) return toast('먼저 페이지를 추가하세요');
  toast('PDF 만드는 중…'); await sleep(30);
  const imgs = [];
  for (const p of S.pages) { ensure(p); const b = await toBlob(p.final, 'image/jpeg', 0.88); imgs.push({ bytes: new Uint8Array(await b.arrayBuffer()), w: p.final.width, h: p.final.height }); await sleep(0); }
  renderPages();
  await saveBlob(buildPDF(imgs), `스캔_${stamp()}.pdf`);
  toast(`${imgs.length}페이지 PDF 저장 완료`);
};

/* ---------- 시작 ---------- */
renderPages();
if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
window.__easyScan = { S, buildPDF, detectQuad, addPage, ensure };
