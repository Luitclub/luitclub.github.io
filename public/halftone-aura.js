'use strict';

/*
 * Luit Club — Aura-style WebGL halftone particles & desktop cursor aura
 * Renders rotated AM halftone dot fields on Hero, /register story, and Join CTA aura:
 * morphs between Luit Club run photographs, parts & swirls cleanly around desktop cursor
 * hover/click without scroll scatter or finger-touch reaction.
 */
(function () {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  if (navigator.connection?.saveData) return;

  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const coarsePointer = window.matchMedia('(pointer: coarse)').matches;
  const finePointer = window.matchMedia('(hover: hover) and (pointer: fine)').matches;
  const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
  const ramp = (x, a, b) => clamp((x - a) / (b - a));

  class Spring {
    constructor(value = 0, response = 0.5, damping = 1) {
      this.x = value;
      this.v = 0;
      this.target = value;
      this.omega = (2 * Math.PI) / response;
      this.damping = damping;
    }
    step(dt) {
      const k = this.omega * this.omega;
      const c = 2 * this.damping * this.omega;
      let left = Math.min(dt, 1 / 30);
      while (left > 0) {
        const h = Math.min(left, 1 / 240);
        this.v += (-k * (this.x - this.target) - c * this.v) * h;
        this.x += this.v * h;
        left -= h;
      }
      return this;
    }
  }

  const tickers = new Set();
  let rafId = 0;
  let lastNow = 0;

  function tickLoop(now) {
    rafId = 0;
    const dt = Math.min((now - lastNow) / 1000, 0.05);
    lastNow = now;
    const sec = now / 1000;
    for (const fn of tickers) fn(dt, sec);
    if (tickers.size && !document.hidden) {
      rafId = requestAnimationFrame(tickLoop);
    }
  }

  function ensureTicker() {
    if (!tickers.size || rafId || document.hidden) return;
    lastNow = performance.now();
    rafId = requestAnimationFrame(tickLoop);
  }

  document.addEventListener('visibilitychange', () => {
    if (document.hidden && rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    } else if (!document.hidden) {
      ensureTicker();
    }
  });

  const VERTEX_SHADER = `
attribute vec2 a_from, a_to, a_size, a_mix;
attribute vec3 a_cfrom, a_cto;
uniform float u_t, u_unit, u_time, u_hover, u_aura_mode, u_ripple;
uniform vec2 u_res, u_mouse, u_vel, u_ripple_pos;
varying float v_r, v_half;
varying vec3 v_color;
void main() {
  float u = clamp((u_t / 0.94 - a_mix.x * 0.46) / 0.54, 0.0, 1.0);
  float e = u * u * (3.0 - 2.0 * u);
  float lift = sin(3.14159265 * e);
  vec2 way = a_to - a_from;
  vec2 c = mix(a_from, a_to, e) + vec2(-way.y, way.x) * lift * (a_mix.y - 0.5) * 0.4;
  c += vec2(
    sin(c.y / (62.0 * u_unit) + a_mix.y * 6.28318 + u_t * 5.0),
    cos(c.x / (54.0 * u_unit) + a_mix.y * 4.0 + u_t * 4.0)
  ) * lift * 11.0 * u_unit;
  float r = mix(a_size.x, a_size.y, e) * (1.0 - 0.36 * lift);

  // Traveling halftone wave; stronger breathing shimmer on aura stages
  float waveSpeed = mix(0.48, 0.72, u_aura_mode);
  float waveAmp = mix(0.08, 0.24, u_aura_mode);
  r *= 1.0 + waveAmp * sin(c.y / (115.0 * u_unit) - u_time * waveSpeed + c.x / (280.0 * u_unit) + a_mix.y * u_aura_mode * 3.14);

  // Cursor & touch liquid wake: radial parting, orbital swirl, and velocity drag
  vec2 d = c - u_mouse;
  float dist = length(d);
  float reach = mix(118.0, 134.0, u_aura_mode) * u_unit;
  float push = u_hover * exp(-dot(d, d) / (2.0 * reach * reach));
  vec2 dir = dist > 0.001 ? d / dist : vec2(0.0, 1.0);
  vec2 swirl = vec2(-dir.y, dir.x);
  c += dir * push * mix(46.0, 52.0, u_aura_mode) * u_unit;
  c += swirl * push * sin(u_time * 2.4 + a_mix.y * 6.28318) * 16.0 * u_unit;
  c += u_vel * push * (0.28 + a_mix.y * 0.35);

  float ring = exp(-pow((dist - reach * 0.72) / (reach * 0.42), 2.0)) * u_hover;
  r = r * (1.0 - push * mix(0.28, 0.14, u_aura_mode)) + ring * 1.15 * u_unit;

  // Expanding concentric pulse ring triggered on tap/touch/click
  if (u_ripple > 0.001 && u_ripple < 0.999) {
    vec2 rd = c - u_ripple_pos;
    float rdist = length(rd);
    float front = u_ripple * max(u_res.x, u_res.y) * 0.72;
    float band = exp(-pow((rdist - front) / (58.0 * u_unit), 2.0)) * (1.0 - u_ripple);
    vec2 rdir = rdist > 0.001 ? rd / rdist : vec2(0.0, 1.0);
    c += rdir * band * 28.0 * u_unit;
    r += band * 1.55 * u_unit;
  }

  v_color = mix(a_cfrom, a_cto, e);

  v_r = r;
  v_half = r + 1.5;
  gl_PointSize = max(1.0, v_half * 2.0);
  gl_Position = vec4(c.x / u_res.x * 2.0 - 1.0, 1.0 - c.y / u_res.y * 2.0, 0.0, 1.0);
}`;

  const FRAGMENT_SHADER = `
precision mediump float;
varying float v_r, v_half;
varying vec3 v_color;
void main() {
  float d = length(gl_PointCoord - 0.5) * 2.0 * v_half;
  float ink = 1.0 - smoothstep(v_r - 0.75, v_r + 0.75, d);
  if (ink < 0.01) discard;
  gl_FragColor = vec4(v_color * ink, ink);
}`;

  const CURVE_SIDE = 1024;
  function along(x0, y0) {
    let x = x0;
    let y = y0;
    let d = 0;
    for (let s = CURVE_SIDE >> 1; s > 0; s >>= 1) {
      const rx = (x & s) ? 1 : 0;
      const ry = (y & s) ? 1 : 0;
      d += s * s * ((3 * rx) ^ ry);
      if (!ry) {
        if (rx) {
          x = CURVE_SIDE - 1 - x;
          y = CURVE_SIDE - 1 - y;
        }
        const t = x;
        x = y;
        y = t;
      }
    }
    return d;
  }

  function ranked(tones, curve) {
    const n = tones.length;
    const byTone = Array.from({ length: n }, (_, i) => i).sort((a, b) => tones[a] - tones[b] || a - b);
    const out = new Int32Array(n);
    const SHARES = 24;
    let start = 0;
    for (let share = 1; share <= SHARES; share++) {
      const end = Math.floor((share * n) / SHARES);
      byTone
        .slice(start, end)
        .sort((a, b) => curve[a] - curve[b])
        .forEach((cell, k) => {
          out[start + k] = cell;
        });
      start = end;
    }
    return out;
  }

  const CLUB_PRINTS = [
    { id: 'hero', src: '/images/hero-poster-640.webp', fallback: '/images/hero-poster.jpg', focalY: 0.42 },
    { id: 'club4', src: '/images/club4-640.webp', fallback: '/images/club4.jpg', focalY: 0.38 },
    { id: 'club3', src: '/images/club3-640.webp', fallback: '/images/club3.jpg', focalY: 0.36 },
    { id: 'rain', src: '/images/rain-run-640.webp', fallback: '/images/rain-run.jpeg', focalY: 0.44 },
    { id: 'club2', src: '/images/club2-640.webp', fallback: '/images/club2.jpg', focalY: 0.44 },
    { id: 'club1', src: '/images/club1-640.webp', fallback: '/images/club1.jpg', focalY: 0.46 },
  ];

  const loadedImages = new Map();

  function loadImageAsset(entry) {
    if (loadedImages.has(entry.id)) return loadedImages.get(entry.id);
    const promise = (async () => {
      const decodeUrl = async (url) => {
        const img = new Image();
        img.decoding = 'async';
        img.fetchPriority = entry.id === 'hero' ? 'high' : 'low';
        img.src = url;
        await img.decode();
        return img;
      };
      let img;
      try {
        img = await decodeUrl(entry.src);
      } catch {
        if (!entry.fallback || entry.fallback === entry.src) throw new Error('decode failed');
        img = await decodeUrl(entry.fallback);
      }
      const nw = Math.max(1, img.naturalWidth);
      const nh = Math.max(1, img.naturalHeight);
      const ratio = nw / nh;
      const maxSide = 256;
      const cw = ratio >= 1 ? maxSide : Math.max(1, Math.round(maxSide * ratio));
      const ch = ratio >= 1 ? Math.max(1, Math.round(maxSide / ratio)) : maxSide;
      const off = document.createElement('canvas');
      off.width = cw;
      off.height = ch;
      const ctx = off.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(img, 0, 0, cw, ch);
      return {
        id: entry.id,
        w: cw,
        h: ch,
        ratio,
        focalY: entry.focalY ?? 0.42,
        data: ctx.getImageData(0, 0, cw, ch).data,
      };
    })();
    loadedImages.set(entry.id, promise);
    promise.catch(() => loadedImages.delete(entry.id));
    return promise;
  }

  class HalftoneDots {
    constructor(canvas, mode) {
      this.canvas = canvas;
      this.mode = mode;
      const isAura = mode === 'aura';
      const gl = canvas.getContext('webgl', {
        alpha: isAura,
        antialias: false,
        powerPreference: 'high-performance',
      });
      if (!gl) throw new Error('WebGL unavailable');
      this.gl = gl;

      const compile = (type, src) => {
        const s = gl.createShader(type);
        gl.shaderSource(s, src);
        gl.compileShader(s);
        if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
          throw new Error(gl.getShaderInfoLog(s) || 'Shader compile error');
        }
        return s;
      };

      const program = gl.createProgram();
      gl.attachShader(program, compile(gl.VERTEX_SHADER, VERTEX_SHADER));
      gl.attachShader(program, compile(gl.FRAGMENT_SHADER, FRAGMENT_SHADER));
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
        throw new Error(gl.getProgramInfoLog(program) || 'Program link error');
      }
      gl.useProgram(program);
      this.program = program;

      this.u = {};
      for (const name of ['u_t', 'u_unit', 'u_time', 'u_hover', 'u_aura_mode', 'u_ripple', 'u_res', 'u_mouse', 'u_vel', 'u_ripple_pos']) {
        this.u[name] = gl.getUniformLocation(program, name);
      }
      this.a = {};
      for (const name of ['a_from', 'a_to', 'a_size', 'a_mix', 'a_cfrom', 'a_cto']) {
        this.a[name] = gl.getAttribLocation(program, name);
        gl.enableVertexAttribArray(this.a[name]);
      }

      this.buffer = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      if (isAura) gl.clearColor(0, 0, 0, 0);
      else gl.clearColor(6 / 255, 6 / 255, 6 / 255, 1);

      this.count = 0;
      this.t = new Spring(0, 3.4, 1);
      this.hover = new Spring(0, 0.22, 0.96);
      this.mx = new Spring(0, 0.14, 0.96);
      this.my = new Spring(0, 0.14, 0.96);
      this.vx = new Spring(0, 0.16, 0.95);
      this.vy = new Spring(0, 0.16, 0.95);
      this.ripple = 0;
      this.rippleX = 0;
      this.rippleY = 0;
      this.prints = new Map();
      this.sampleCache = new Map();
      this.shown = null;
    }

    layout() {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const rect = this.canvas.getBoundingClientRect();
      this.w = Math.max(1, Math.round(rect.width * dpr));
      this.h = Math.max(1, Math.round(rect.height * dpr));
      this.canvas.width = this.w;
      this.canvas.height = this.h;
      this.gl.viewport(0, 0, this.w, this.h);
      this.unit = dpr;

      const side = Math.max(this.w, this.h);
      const density = this.mode === 'aura' ? (coarsePointer ? 78 : 112) : coarsePointer ? 145 : 210;
      const minPitch = this.mode === 'aura' ? 6.4 * dpr : 3.4 * dpr;
      this.pitch = Math.max(side / density, minPitch);

      const s = Math.sin(0.6);
      const k = Math.cos(0.6);
      const pitch = this.pitch;
      const x0 = -pitch;
      const x1 = this.w + pitch;
      const y0 = -pitch;
      const y1 = this.h + pitch;
      const corners = [
        [x0, y0],
        [x1, y0],
        [x0, y1],
        [x1, y1],
      ];
      const xs = corners.map(([px, py]) => k * px - s * py);
      const ys = corners.map(([px, py]) => s * px + k * py);

      const cells = { x: [], y: [], curve: [], seed: [] };
      const iMin = Math.floor(Math.min(...xs) / pitch);
      const iMax = Math.ceil(Math.max(...xs) / pitch);
      const jMin = Math.floor(Math.min(...ys) / pitch);
      const jMax = Math.ceil(Math.max(...ys) / pitch);

      for (let i = iMin; i <= iMax; i++) {
        for (let j = jMin; j <= jMax; j++) {
          const rx = (i + 0.5) * pitch;
          const ry = (j + 0.5) * pitch;
          const x = k * rx + s * ry;
          const y = -s * rx + k * ry;
          if (x < x0 || x > x1 || y < y0 || y > y1) continue;
          cells.x.push(x);
          cells.y.push(y);
          const cu = Math.min(CURVE_SIDE - 1, Math.max(0, Math.floor((x / this.w) * (CURVE_SIDE - 1))));
          const cv = Math.min(CURVE_SIDE - 1, Math.max(0, Math.floor((y / this.h) * (CURVE_SIDE - 1))));
          cells.curve.push(along(cu, cv));
          const h = (Math.imul(i, 73856093) ^ Math.imul(j, 19349663)) >>> 0;
          cells.seed.push(((h ^ (h >>> 13)) & 255) / 255);
        }
      }

      this.cells = cells;
      this.sampleCache.clear();
    }

    samplePhoto(id) {
      if (this.sampleCache.has(id)) return this.sampleCache.get(id);
      const p = this.prints.get(id);
      const d = p.data;
      const { x, y } = this.cells;
      const n = x.length;
      const toneOut = new Float32Array(n);
      const rgbOut = new Float32Array(n * 3);

      const canvasRatio = this.w / this.h;
      let fw;
      let fh;
      if (canvasRatio > p.ratio) {
        fw = this.w;
        fh = this.w / p.ratio;
      } else {
        fh = this.h;
        fw = this.h * p.ratio;
      }
      const fx = (this.w - fw) * 0.5;
      const fy = (this.h - fh) * p.focalY;

      for (let i = 0; i < n; i++) {
        const u = (x[i] - fx) / fw;
        const v = (y[i] - fy) / fh;
        const px = Math.floor(clamp(u, 0, 0.9999) * p.w);
        const py = Math.floor(clamp(v, 0, 0.9999) * p.h);
        const idx = (py * p.w + px) * 4;
        const r = d[idx] / 255;
        const g = d[idx + 1] / 255;
        const b = d[idx + 2] / 255;
        const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        const maxC = Math.max(r, g, b);
        let tone = clamp((Math.max(lum, maxC * 0.84) - 0.02) * 1.14);

        const sy = y[i] / this.h;
        // Soften bright sky highlights slightly under fixed header & bottom chrome
        tone *= 1 - 0.34 * (1 - ramp(sy, 0.0, 0.16));
        tone *= 1 - 0.38 * ramp(sy, 0.84, 1.0);
        toneOut[i] = tone;

        const avg = (r + g + b) / 3;
        rgbOut[i * 3] = clamp(avg + (r - avg) * 1.15);
        rgbOut[i * 3 + 1] = clamp(avg + (g - avg) * 1.15);
        rgbOut[i * 3 + 2] = clamp(avg + (b - avg) * 1.15);
      }

      const out = { tone: toneOut, rgb: rgbOut };
      this.sampleCache.set(id, out);
      return out;
    }

    preparePhotoMorph(fromId, toId) {
      const { x, y, curve, seed } = this.cells;
      const n = x.length;
      const reach = this.pitch * 0.66;
      const b = this.samplePhoto(toId);
      const stars = !fromId;
      const a = stars ? null : this.samplePhoto(fromId);
      const orderA = stars ? null : ranked(a.tone, curve);
      const orderB = ranked(b.tone, curve);
      const v = new Float32Array(n * 14);
      let w = 0;

      for (let q = 0; q < n; q++) {
        const g = orderB[q];
        const c = stars ? q : orderA[q];
        const ra = stars ? 0.55 + seed[q] * this.unit * 0.85 : Math.sqrt(a.tone[c]) * reach;
        const rb = Math.sqrt(b.tone[g]) * reach;
        if (Math.max(ra, rb) < 0.35 || (stars && rb < 0.35)) continue;

        const fromX = stars ? Math.random() * this.w : x[c];
        const fromY = stars ? Math.random() * this.h : y[c];
        let r1 = b.rgb[g * 3];
        let g1 = b.rgb[g * 3 + 1];
        let b1 = b.rgb[g * 3 + 2];
        const isLimeStar = stars && seed[q] > 0.82;
        let r0 = stars ? (isLimeStar ? 0.847 : 0.92) : a.rgb[c * 3];
        let g0 = stars ? (isLimeStar ? 1.0 : 0.91) : a.rgb[c * 3 + 1];
        let b0 = stars ? (isLimeStar ? 0.243 : 0.88) : a.rgb[c * 3 + 2];

        if (!stars) {
          if (ra < 0.08) {
            r0 = r1;
            g0 = g1;
            b0 = b1;
          }
          if (rb < 0.08) {
            r1 = r0;
            g1 = g0;
            b1 = b0;
          }
        }

        v[w++] = fromX;
        v[w++] = fromY;
        v[w++] = x[g];
        v[w++] = y[g];
        v[w++] = ra;
        v[w++] = rb;
        v[w++] = clamp(0.72 * (1 - fromY / this.h) + 0.28 * seed[stars ? q : c]);
        v[w++] = seed[stars ? q : c];
        v[w++] = r0;
        v[w++] = g0;
        v[w++] = b0;
        v[w++] = r1;
        v[w++] = g1;
        v[w++] = b1;
      }

      this.uploadVertices(v.subarray(0, w));
    }

    prepareAuraField() {
      const { x, y, seed } = this.cells;
      const n = x.length;
      const reach = this.pitch * 0.42;
      const v = new Float32Array(n * 14);
      let w = 0;

      for (let i = 0; i < n; i++) {
        const nx = (x[i] / this.w - 0.5) * 2.0;
        const ny = (y[i] / this.h - 0.52) * 2.0;
        const dist = Math.hypot(nx * 0.85, ny * 1.15);
        const halo = Math.exp(-dist * dist * 1.45);
        const wave = 0.55 + 0.45 * Math.sin(nx * 2.8 + ny * 2.1 + seed[i] * 6.283);
        const strength = clamp(halo * wave);
        const r = Math.sqrt(strength) * reach;
        if (r < 0.45) continue;

        const limeBias = halo * (0.28 + 0.52 * seed[i]);
        const cR = 0.94 * (1 - limeBias) + 0.847 * limeBias;
        const cG = 0.93 * (1 - limeBias) + 1.0 * limeBias;
        const cB = 0.90 * (1 - limeBias) + 0.243 * limeBias;
        const glow = clamp(0.22 + halo * 0.58);

        v[w++] = x[i];
        v[w++] = y[i];
        v[w++] = x[i];
        v[w++] = y[i];
        v[w++] = r;
        v[w++] = r;
        v[w++] = seed[i];
        v[w++] = seed[i];
        v[w++] = cR * glow;
        v[w++] = cG * glow;
        v[w++] = cB * glow;
        v[w++] = cR * glow;
        v[w++] = cG * glow;
        v[w++] = cB * glow;
      }

      this.uploadVertices(v.subarray(0, w));
    }

    uploadVertices(subarray) {
      const gl = this.gl;
      gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
      gl.bufferData(gl.ARRAY_BUFFER, subarray, gl.DYNAMIC_DRAW);
      const stride = 56;
      gl.vertexAttribPointer(this.a.a_from, 2, gl.FLOAT, false, stride, 0);
      gl.vertexAttribPointer(this.a.a_to, 2, gl.FLOAT, false, stride, 8);
      gl.vertexAttribPointer(this.a.a_size, 2, gl.FLOAT, false, stride, 16);
      gl.vertexAttribPointer(this.a.a_mix, 2, gl.FLOAT, false, stride, 24);
      gl.vertexAttribPointer(this.a.a_cfrom, 3, gl.FLOAT, false, stride, 32);
      gl.vertexAttribPointer(this.a.a_cto, 3, gl.FLOAT, false, stride, 44);
      this.count = subarray.length / 14;
    }

    draw(time) {
      const { gl, u } = this;
      gl.uniform1f(u.u_t, this.t.x);
      gl.uniform1f(u.u_unit, this.unit);
      gl.uniform1f(u.u_time, time);
      gl.uniform1f(u.u_hover, this.hover.x);
      gl.uniform1f(u.u_aura_mode, this.mode === 'aura' ? 1 : 0);
      gl.uniform1f(u.u_ripple, this.ripple);
      gl.uniform2f(u.u_res, this.w, this.h);
      gl.uniform2f(u.u_mouse, this.mx.x, this.my.x);
      gl.uniform2f(u.u_vel, this.vx.x, this.vy.x);
      gl.uniform2f(u.u_ripple_pos, this.rippleX, this.rippleY);
      gl.clear(gl.COLOR_BUFFER_BIT);
      if (this.count > 0) gl.drawArrays(gl.POINTS, 0, this.count);
    }
  }

  function attachStage(canvas) {
    const mode = canvas.dataset.halftone || 'hero';
    const stage = canvas.closest('.hero, .registration-story, .join-section, .form-page') || canvas.parentElement;
    if (!stage) return;

    // The poster and the first halftone frame share one request. Only create
    // and fetch the larger movie if this particular canvas can't display the photos.
    const mediaWrap = canvas.closest('.hero-media');
    function showFallback() {
      canvas.hidden = true;
      if (!mediaWrap || reduceMotion) return;
      let video = mediaWrap.querySelector('video');
      if (!video) {
        const videoSrc = mediaWrap.dataset.videoSrc;
        if (!videoSrc) return;
        video = document.createElement('video');
        video.src = videoSrc;
        video.poster = '/images/hero-poster-640.webp';
        video.muted = true;
        video.loop = true;
        video.playsInline = true;
        video.setAttribute('aria-hidden', 'true');
        mediaWrap.insertBefore(video, canvas);
      }
      const syncPlayback = () => {
        if (document.hidden) video.pause();
        else video.play().catch(() => {});
      };
      syncPlayback();
      document.addEventListener('visibilitychange', syncPlayback);
    }

    let dots;
    try {
      dots = new HalftoneDots(canvas, mode);
    } catch {
      showFallback();
      return;
    }

    dots.layout();
    let visible = true;
    const HOLD_SECONDS = 6.2;
    let hold = 0;
    let changing = mode !== 'aura';
    let pending = null;

    if ('IntersectionObserver' in window) {
      new IntersectionObserver(([entry]) => {
        visible = entry.isIntersecting;
      }).observe(stage);
    }

    function stepPointerSprings(dt) {
      dots.hover.step(dt);
      dots.mx.step(dt);
      dots.my.step(dt);
      dots.vx.step(dt);
      dots.vy.step(dt);
      dots.vx.target *= Math.pow(0.002, dt);
      dots.vy.target *= Math.pow(0.002, dt);
      if (dots.ripple > 0) {
        dots.ripple += dt / 0.42;
        if (dots.ripple >= 1) dots.ripple = 0;
      }
    }

    function bindPointer() {
      if (!finePointer) return;
      let prevPt = null;

      const clearPointer = () => {
        dots.hover.target = 0;
        prevPt = null;
      };

      const updatePoint = (clientX, clientY) => {
        const r = stage.getBoundingClientRect();
        const k = dots.unit;
        const x = (clientX - r.left) * k;
        const y = (clientY - r.top) * k;
        if (dots.hover.target === 0 || !prevPt) {
          dots.mx.x = x;
          dots.my.x = y;
          prevPt = [x, y];
        } else {
          const dx = clamp(x - prevPt[0], -140 * k, 140 * k);
          const dy = clamp(y - prevPt[1], -140 * k, 140 * k);
          dots.vx.target = dx * 0.72;
          dots.vy.target = dy * 0.72;
          prevPt = [x, y];
        }
        dots.mx.target = x;
        dots.my.target = y;
        dots.hover.target = 1;
        return [x, y];
      };

      let lastRippleTime = 0;
      const triggerRipple = (x, y) => {
        const now = performance.now();
        if (now - lastRippleTime < 80) return;
        lastRippleTime = now;
        dots.rippleX = x;
        dots.rippleY = y;
        dots.ripple = 0.005;
      };

      stage.addEventListener(
        'pointermove',
        (event) => {
          if (event.pointerType !== 'mouse') return;
          updatePoint(event.clientX, event.clientY);
        },
        { passive: true }
      );
      stage.addEventListener('pointerleave', clearPointer);
      stage.addEventListener('pointercancel', clearPointer);

      let clickStart = null;
      stage.addEventListener('pointerdown', (event) => {
        if (event.pointerType !== 'mouse') return;
        const [x, y] = updatePoint(event.clientX, event.clientY);
        triggerRipple(x, y);
        clickStart = event.target.closest('a, button, input, select, label') ? null : [event.clientX, event.clientY];
      });
      stage.addEventListener('pointerup', (event) => {
        if (event.pointerType !== 'mouse') return;
        const startPt = clickStart;
        clickStart = null;
        if (mode === 'aura' || !startPt || reduceMotion || changing) return;
        if (Math.hypot(event.clientX - startPt[0], event.clientY - startPt[1]) < 8) {
          advancePhoto();
        }
      });
    }

    if (mode === 'aura') {
      dots.t.x = 1;
      dots.t.target = 1;
      dots.prepareAuraField();
      canvas.classList.add('is-ready');
      dots.draw(0);
      if (!reduceMotion) {
        bindPointer();
        let resizeTimer;
        if ('ResizeObserver' in window) {
          new ResizeObserver(() => {
            clearTimeout(resizeTimer);
            resizeTimer = setTimeout(() => {
              dots.layout();
              dots.prepareAuraField();
              dots.draw(performance.now() / 1000);
            }, 160);
          }).observe(stage);
        }
        tickers.add((dt, sec) => {
          if (!visible || document.hidden) return;
          stepPointerSprings(dt);
          dots.draw(sec);
        });
        ensureTicker();
      }
      return;
    }

    function advancePhoto() {
      if (dots.shown == null) return;
      let next = -1;
      for (let step = 1; step < CLUB_PRINTS.length; step++) {
        const cand = (dots.shown + step) % CLUB_PRINTS.length;
        if (dots.prints.has(CLUB_PRINTS[cand].id)) {
          next = cand;
          break;
        }
      }
      if (next < 0 || next === dots.shown) {
        hold = HOLD_SECONDS - 1;
        return;
      }
      dots.preparePhotoMorph(CLUB_PRINTS[dots.shown].id, CLUB_PRINTS[next].id);
      dots.t.x = 0;
      dots.t.v = 0;
      dots.t.target = 1;
      changing = true;
      pending = next;
    }

    (async () => {
      try {
        const firstAsset = await loadImageAsset(CLUB_PRINTS[0]);
        dots.prints.set(CLUB_PRINTS[0].id, firstAsset);
      } catch {
        showFallback();
        return;
      }

      dots.preparePhotoMorph(null, CLUB_PRINTS[0].id);
      dots.shown = 0;
      dots.t.target = 1;
      if (reduceMotion) {
        dots.t.x = 1;
        dots.t.v = 0;
      }
      dots.draw(0);
      canvas.classList.add('is-ready');

      mediaWrap?.classList.add('has-halftone');

      if (reduceMotion) return;

      // Stay one photo ahead instead of loading the entire gallery on entry.
      async function preloadNext(current) {
        for (let step = 1; step < CLUB_PRINTS.length; step++) {
          const entry = CLUB_PRINTS[(current + step) % CLUB_PRINTS.length];
          if (dots.prints.has(entry.id)) return;
          try {
            const asset = await loadImageAsset(entry);
            dots.prints.set(entry.id, asset);
            return;
          } catch {}
        }
      }
      preloadNext(0);

      bindPointer();

      let resizeTimer;
      if ('ResizeObserver' in window) {
        new ResizeObserver(() => {
          clearTimeout(resizeTimer);
          resizeTimer = setTimeout(() => {
            dots.layout();
            const currentId = CLUB_PRINTS[pending ?? dots.shown]?.id;
            if (!currentId || !dots.prints.has(currentId)) return;
            dots.preparePhotoMorph(currentId, currentId);
            dots.t.x = 1;
            dots.t.v = 0;
            dots.t.target = 1;
            if (pending != null) {
              dots.shown = pending;
              pending = null;
              preloadNext(dots.shown);
            }
            changing = false;
            hold = 0;
            dots.draw(performance.now() / 1000);
          }, 160);
        }).observe(stage);
      }

      tickers.add((dt, sec) => {
        if (!visible || document.hidden) return;
        dots.t.step(dt);
        stepPointerSprings(dt);
        dots.draw(sec);

        if (changing) {
          if (dots.t.x > 0.999) {
            changing = false;
            hold = 0;
            if (pending != null) {
              dots.shown = pending;
              pending = null;
              preloadNext(dots.shown);
            }
          }
        } else {
          hold += dt;
          if (hold >= HOLD_SECONDS) advancePhoto();
        }
      });

      ensureTicker();
    })();
  }

  document.querySelectorAll('canvas.halftone-dots').forEach(attachStage);
})();
