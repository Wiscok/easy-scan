'use strict';
/* 책 곡면 펴기 모듈 — 토글 ON 시에만 지연 로딩됨
 * 1) 평면 보정된 이미지에서 세로 스트립별 텍스트 줄 투영 프로파일을 만들고
 * 2) 가운데 스트립에서 바깥쪽으로 인접 스트립 상호상관을 누적해 줄의 세로 변위를 추적
 * 3) 상단/하단 밴드 변위를 포물선(아치) 모델로 최소제곱 적합 → 상·하단 곡선 프로파일 추정
 * 4) 상·하단 곡선 사이를 선형 보간(Coons 패치의 세로 스트립 역매핑)으로 펴기
 */
(function () {
  const arch = u => 1 - (2 * u - 1) ** 2;

  function analyze(src) {
    const s = Math.min(1, 600 / src.width);
    const w = Math.max(40, Math.round(src.width * s)), h = Math.max(40, Math.round(src.height * s));
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(src, 0, 0, w, h);
    const d = x.getImageData(0, 0, w, h).data, n = w * h, lum = new Float32Array(n), hist = new Uint32Array(256);
    for (let i = 0; i < n; i++) { const l = .299 * d[i * 4] + .587 * d[i * 4 + 1] + .114 * d[i * 4 + 2]; lum[i] = l; hist[l | 0]++; }
    let acc = 0, paper = 255; for (let v = 255; v >= 0; v--) { acc += hist[v]; if (acc > n * 0.3) { paper = v; break; } }
    const th = paper * 0.7;
    const N = 24, sw = w / N, maxStep = Math.max(2, Math.round(h * 0.035));
    const profile = (i, y0, y1) => {
      const p = new Float32Array(y1 - y0), xa = Math.round(i * sw), xb = Math.round((i + 1) * sw);
      for (let y = y0; y < y1; y++) { let k = 0; for (let xx = xa; xx < xb; xx++) if (lum[y * w + xx] < th) k++; p[y - y0] = k; }
      const q = new Float32Array(p.length); // 스무딩
      for (let y = 0; y < p.length; y++) { let s2 = 0, c2 = 0; for (let k = -2; k <= 2; k++) { const yy = y + k; if (yy >= 0 && yy < p.length) { s2 += p[yy]; c2++; } } q[y] = s2 / c2; }
      let m = 0; for (const v of q) m += v; m /= q.length; for (let y = 0; y < q.length; y++) q[y] -= m;
      return q;
    };
    const bestShift = (a, b) => { // b가 a 대비 얼마나 아래로 이동했는지
      let best = 0, bv = -Infinity;
      for (let dd = -maxStep; dd <= maxStep; dd++) {
        let v = 0, cnt = 0; for (let y = maxStep; y < a.length - maxStep; y++) { v += a[y] * b[y + dd]; cnt++; }
        v /= cnt || 1; if (v > bv) { bv = v; best = dd; }
      }
      return best;
    };
    const energy = p => { let e = 0; for (const v of p) e += v * v; return e / p.length; };
    function band(y0, y1) {
      const profs = []; for (let i = 0; i < N; i++) profs.push(profile(i, y0, y1));
      const shifts = new Array(N).fill(null), mid = N >> 1, minE = sw * sw * 0.002;
      shifts[mid] = 0;
      for (const dir of [1, -1]) {
        let cur = 0, prev = mid;
        for (let i = mid + dir; i >= 0 && i < N; i += dir) {
          if (energy(profs[i]) < minE || energy(profs[prev]) < minE) continue;
          cur += bestShift(profs[prev], profs[i]); shifts[i] = cur; prev = i;
        }
      }
      let num = 0, den = 0, cnt = 0;
      shifts.forEach((sh, i) => { if (sh === null) return; const u = (i + .5) / N, t = (2 * u - 1) ** 2; num += sh * t; den += t * t; cnt++; });
      if (cnt < N * 0.4 || !den) return 0;
      return -num / den / h; // 아치 높이(높이 대비 비율): 양수 = 가운데가 아래로 처짐
    }
    const cTop = band(Math.round(h * 0.05), Math.round(h * 0.5)), cBot = band(Math.round(h * 0.5), Math.round(h * 0.95));
    // 밴드 중심(0.275, 0.725)의 값을 상·하단 테두리로 선형 외삽
    const lerp = v => cTop + (cBot - cTop) * (v - 0.275) / 0.45;
    const clamp = v => Math.max(-0.25, Math.min(0.25, v));
    return { ct: clamp(lerp(0)), cb: clamp(lerp(1)) };
  }

  function dewarp(src, ct, cb) {
    const w = src.width, h = src.height;
    if (Math.abs(ct) < 1e-3 && Math.abs(cb) < 1e-3) return src;
    const sx = src.getContext('2d', { willReadFrequently: true }), sd = sx.getImageData(0, 0, w, h).data;
    const out = document.createElement('canvas'); out.width = w; out.height = h;
    const ox = out.getContext('2d'), od = ox.createImageData(w, h), o = od.data;
    for (let x = 0; x < w; x++) {
      const f = arch((x + .5) / w), ot = ct * h * f, ob = cb * h * f;
      for (let y = 0; y < h; y++) {
        const v = y / (h - 1); let yy = y + ot * (1 - v) + ob * v;
        yy = Math.max(0, Math.min(h - 1.001, yy)); const y0 = yy | 0, fy = yy - y0;
        const i0 = (y0 * w + x) * 4, i1 = i0 + w * 4, k = (y * w + x) * 4;
        o[k] = sd[i0] + (sd[i1] - sd[i0]) * fy; o[k + 1] = sd[i0 + 1] + (sd[i1 + 1] - sd[i0 + 1]) * fy;
        o[k + 2] = sd[i0 + 2] + (sd[i1 + 2] - sd[i0 + 2]) * fy; o[k + 3] = 255;
      }
    }
    ox.putImageData(od, 0, 0);
    return out;
  }
  window.Curve = { analyze, dewarp, arch };
})();
