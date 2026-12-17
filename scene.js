/* =====================================================================
   scene.js — Hero 3D scene
   Dependency-free WebGL2. Renders a small set of lit, shadow-casting,
   bevelled objects behind the portrait: two layered panels and a
   selection frame with corner handles (an artboard, the designer's
   working surface).

   Behaviour
   - Intro: the pieces fly in from depth and settle (skipped for
     reduced-motion users).
   - Desktop (fine pointer): the scene and the photo respond softly to
     the mouse; a very slow idle drift runs at ~30fps while visible.
   - Touch / mobile: no pointer tracking and no idle drift. The scene
     renders only while it changes (intro, scroll).
   - Scroll: the layers separate in depth as the hero scrolls away.
   - The render loop sleeps when the hero is off-screen, the tab is
     hidden, or nothing is changing.
   - If WebGL2 is unavailable the canvas is removed and the original
     hero is shown unchanged.
   ===================================================================== */
(function () {
  'use strict';

  var canvas = document.getElementById('heroCanvas');
  var img = document.getElementById('heroImg');
  var hero = document.getElementById('home');
  var inner = document.getElementById('heroInner');
  if (!canvas || !img || !hero || !inner) return;

  var mqReduce = window.matchMedia('(prefers-reduced-motion: reduce)');
  var mqMobile = window.matchMedia('(max-width: 768px)');
  var mqFine = window.matchMedia('(hover: hover) and (pointer: fine)');
  var ac = new AbortController();
  var sig = { signal: ac.signal };

  function fallback(reason) {
    canvas.dataset.scene = 'fallback';
    canvas.style.display = 'none';
    document.documentElement.classList.add('no-webgl');
    if (reason && window.console) console.info('[hero scene] ' + reason);
  }

  var gl = null;
  try {
    gl = canvas.getContext('webgl2', {
      alpha: true,
      antialias: true,
      premultipliedAlpha: true,
      powerPreference: 'default',
      preserveDrawingBuffer: false
    });
  } catch (e) { gl = null; }
  if (!gl) { fallback('WebGL2 not available'); return; }

  /* ---------- math (column-major 4x4) ---------- */
  function newM() { var m = new Float32Array(16); m[0] = m[5] = m[10] = m[15] = 1; return m; }
  function mul(a, b, o) {
    for (var c = 0; c < 4; c++) {
      for (var r = 0; r < 4; r++) {
        o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
      }
    }
    return o;
  }
  function perspective(fovy, aspect, n, f, o) {
    var t = 1 / Math.tan(fovy / 2);
    o.fill(0); o[0] = t / aspect; o[5] = t; o[10] = (f + n) / (n - f); o[11] = -1; o[14] = 2 * f * n / (n - f);
    return o;
  }
  function ortho(l, r, b, t, n, f, o) {
    o.fill(0);
    o[0] = 2 / (r - l); o[5] = 2 / (t - b); o[10] = -2 / (f - n);
    o[12] = -(r + l) / (r - l); o[13] = -(t + b) / (t - b); o[14] = -(f + n) / (f - n); o[15] = 1;
    return o;
  }
  function lookAt(e, c, u, o) {
    var zx = e[0] - c[0], zy = e[1] - c[1], zz = e[2] - c[2], zl = Math.sqrt(zx * zx + zy * zy + zz * zz);
    zx /= zl; zy /= zl; zz /= zl;
    var xx = u[1] * zz - u[2] * zy, xy = u[2] * zx - u[0] * zz, xz = u[0] * zy - u[1] * zx, xl = Math.sqrt(xx * xx + xy * xy + xz * xz);
    xx /= xl; xy /= xl; xz /= xl;
    var yx = zy * xz - zz * xy, yy = zz * xx - zx * xz, yz = zx * xy - zy * xx;
    o[0] = xx; o[1] = yx; o[2] = zx; o[3] = 0;
    o[4] = xy; o[5] = yy; o[6] = zy; o[7] = 0;
    o[8] = xz; o[9] = yz; o[10] = zz; o[11] = 0;
    o[12] = -(xx * e[0] + xy * e[1] + xz * e[2]);
    o[13] = -(yx * e[0] + yy * e[1] + yz * e[2]);
    o[14] = -(zx * e[0] + zy * e[1] + zz * e[2]);
    o[15] = 1;
    return o;
  }
  function rotX(a, o) { var c = Math.cos(a), s = Math.sin(a); o.fill(0); o[0] = 1; o[5] = c; o[6] = s; o[9] = -s; o[10] = c; o[15] = 1; return o; }
  function rotY(a, o) { var c = Math.cos(a), s = Math.sin(a); o.fill(0); o[0] = c; o[2] = -s; o[5] = 1; o[8] = s; o[10] = c; o[15] = 1; return o; }
  function rotZ(a, o) { var c = Math.cos(a), s = Math.sin(a); o.fill(0); o[0] = c; o[1] = s; o[4] = -s; o[5] = c; o[10] = 1; o[15] = 1; return o; }
  function trans(x, y, z, o) { o.fill(0); o[0] = o[5] = o[10] = o[15] = 1; o[12] = x; o[13] = y; o[14] = z; return o; }
  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function easeOutExpo(t) { return t >= 1 ? 1 : 1 - Math.pow(2, -10 * t); }
  function lin(hex) {
    var n = parseInt(hex.slice(1), 16);
    return [Math.pow(((n >> 16) & 255) / 255, 2.2), Math.pow(((n >> 8) & 255) / 255, 2.2), Math.pow((n & 255) / 255, 2.2)];
  }

  /* ---------- geometry: bevelled box ---------- */
  function roundedBox(w, h, d, r, seg) {
    var half = [w / 2, h / 2, d / 2];
    function pts(hh) {
      var a = [], i;
      for (i = 0; i <= seg; i++) a.push(-hh + r * i / seg);
      for (i = 0; i <= seg; i++) a.push(hh - r + r * i / seg);
      return a;
    }
    var grids = [pts(half[0]), pts(half[1]), pts(half[2])];
    var verts = [], idx = [], base = 0;
    for (var a = 0; a < 3; a++) {
      for (var s = -1; s <= 1; s += 2) {
        var u = (a + 1) % 3, v = (a + 2) % 3, gu = grids[u], gv = grids[v], nu = gu.length, nv = gv.length, i, j, k;
        for (j = 0; j < nv; j++) {
          for (i = 0; i < nu; i++) {
            var p = [0, 0, 0], q = [0, 0, 0], n = [0, 0, 0], len = 0;
            p[a] = s * half[a]; p[u] = gu[i]; p[v] = gv[j];
            for (k = 0; k < 3; k++) {
              var ih = half[k] - r, c = Math.max(-ih, Math.min(ih, p[k]));
              q[k] = c; n[k] = p[k] - c; len += n[k] * n[k];
            }
            len = Math.sqrt(len) || 1;
            for (k = 0; k < 3; k++) { n[k] /= len; verts.push(q[k] + n[k] * r); }
            verts.push(n[0], n[1], n[2]);
          }
        }
        for (j = 0; j < nv - 1; j++) {
          for (i = 0; i < nu - 1; i++) {
            var i0 = base + j * nu + i, i1 = i0 + 1, i2 = i0 + nu, i3 = i2 + 1;
            if (s > 0) idx.push(i0, i1, i3, i0, i3, i2); else idx.push(i0, i3, i1, i0, i2, i3);
          }
        }
        base += nu * nv;
      }
    }
    return { data: new Float32Array(verts), index: new Uint16Array(idx) };
  }

  /* ---------- scene description (world units; the portrait plane is 3.5 x 3.5) ---------- */
  var THEMES = {
    dark: {
      slabA: '#2b2b2a', slabB: '#5b5a56', frame: '#eeece6', handle: '#ffffff',
      sky: [0.17, 0.17, 0.18], ground: [0.03, 0.03, 0.03], key: [2.0, 1.92, 1.8], rim: [0.26, 0.26, 0.28], shadow: 0.55
    },
    light: {
      slabA: '#ffffff', slabB: '#2a6b6e', frame: '#1a1a1a', handle: '#1a1a1a',
      sky: [0.62, 0.6, 0.57], ground: [0.34, 0.32, 0.3], key: [1.5, 1.45, 1.35], rim: [0.1, 0.1, 0.1], shadow: 0.34
    }
  };

  var groups = {
    slabA: { pos: [-0.35, 0.08, -1.8], rot: [0.05, -0.26, 0.04], delay: 0.0, dir: -1, spread: -0.7 },
    slabB: { pos: [1.7, -1.0, -1.1], rot: [-0.03, -0.32, 0.05], delay: 0.12, dir: 1, spread: -0.45 },
    frame: { pos: [0, -0.02, -0.35], rot: [0, -0.07, 0], delay: 0.26, dir: -1, spread: 0.15 }
  };

  var FW = 3.0, FH = 3.45, FT = 0.05;
  var parts = [
    { g: 'slabA', size: [2.9, 3.6, 0.16, 0.05], off: [0, 0, 0], col: 'slabA', rough: 0.62 },
    { g: 'slabB', size: [1.7, 2.3, 0.12, 0.045], off: [0, 0, 0], col: 'slabB', rough: 0.5 },
    { g: 'frame', size: [FW, FT, 0.06, 0.02], off: [0, FH / 2 - FT / 2, 0], col: 'frame', rough: 0.3 },
    { g: 'frame', size: [FW, FT, 0.06, 0.02], off: [0, -(FH / 2 - FT / 2), 0], col: 'frame', rough: 0.3 },
    { g: 'frame', size: [FT, FH - 2 * FT, 0.06, 0.02], off: [-(FW / 2 - FT / 2), 0, 0], col: 'frame', rough: 0.3 },
    { g: 'frame', size: [FT, FH - 2 * FT, 0.06, 0.02], off: [FW / 2 - FT / 2, 0, 0], col: 'frame', rough: 0.3 },
    { g: 'frame', size: [0.16, 0.16, 0.16, 0.035], off: [-FW / 2, FH / 2, 0.02], col: 'handle', rough: 0.35 },
    { g: 'frame', size: [0.16, 0.16, 0.16, 0.035], off: [FW / 2, FH / 2, 0.02], col: 'handle', rough: 0.35 },
    { g: 'frame', size: [0.16, 0.16, 0.16, 0.035], off: [-FW / 2, -FH / 2, 0.02], col: 'handle', rough: 0.35 },
    { g: 'frame', size: [0.16, 0.16, 0.16, 0.035], off: [FW / 2, -FH / 2, 0.02], col: 'handle', rough: 0.35 }
  ];

  /* ---------- shaders ---------- */
  var VS_MAIN = [
    '#version 300 es',
    'precision highp float;',
    'layout(location=0) in vec3 aPos;',
    'layout(location=1) in vec3 aNor;',
    'uniform mat4 uVP; uniform mat4 uModel; uniform mat4 uLightVP;',
    'out vec3 vN; out vec3 vW; out vec4 vL;',
    'void main(){',
    '  vec4 w = uModel * vec4(aPos, 1.0);',
    '  vec3 n = normalize(mat3(uModel) * aNor);',
    '  vW = w.xyz; vN = n;',
    '  vL = uLightVP * vec4(w.xyz + n * 0.03, 1.0);',
    '  gl_Position = uVP * w;',
    '}'
  ].join('\n');

  var VS_DEPTH = [
    '#version 300 es',
    'precision highp float;',
    'layout(location=0) in vec3 aPos;',
    'uniform mat4 uLightVP; uniform mat4 uModel;',
    'void main(){ gl_Position = uLightVP * uModel * vec4(aPos, 1.0); }'
  ].join('\n');

  var FS_DEPTH = [
    '#version 300 es',
    'precision lowp float;',
    'out vec4 o;',
    'void main(){ o = vec4(1.0); }'
  ].join('\n');

  function fsMain(pcf, step) {
    return [
      '#version 300 es',
      '#define PCF ' + pcf,
      '#define STEP ' + step + '.0',
      'precision highp float;',
      'precision highp sampler2DShadow;',
      'in vec3 vN; in vec3 vW; in vec4 vL;',
      'uniform sampler2DShadow uShadow;',
      'uniform vec3 uColor; uniform vec3 uL; uniform vec3 uCam;',
      'uniform vec3 uKey; uniform vec3 uSky; uniform vec3 uGround; uniform vec3 uRim;',
      'uniform float uRough; uniform float uShadowOn; uniform float uTexel; uniform float uShadowStrength; uniform float uCatcher;',
      'out vec4 o;',
      'float shadowTerm(){',
      '  if (uShadowOn < 0.5) return 1.0;',
      '  vec3 sc = vL.xyz / vL.w * 0.5 + 0.5;',
      '  if (sc.x < 0.0 || sc.x > 1.0 || sc.y < 0.0 || sc.y > 1.0 || sc.z > 1.0) return 1.0;',
      '  float s = 0.0;',
      '  for (int x = -PCF; x <= PCF; x++) {',
      '    for (int y = -PCF; y <= PCF; y++) {',
      '      s += texture(uShadow, vec3(sc.xy + vec2(float(x), float(y)) * uTexel * STEP, sc.z - 0.0006));',
      '    }',
      '  }',
      '  return s / float((2 * PCF + 1) * (2 * PCF + 1));',
      '}',
      'void main(){',
      '  float sh = shadowTerm();',
      '  if (uCatcher > 0.5) { o = vec4(0.0, 0.0, 0.0, (1.0 - sh) * uShadowStrength); return; }',
      '  vec3 N = normalize(vN); vec3 V = normalize(uCam - vW); vec3 L = normalize(uL);',
      '  float ndl = max(dot(N, L), 0.0);',
      '  vec3 hemi = mix(uGround, uSky, N.y * 0.5 + 0.5);',
      '  vec3 H = normalize(L + V);',
      '  float sp = pow(max(dot(N, H), 0.0), mix(10.0, 120.0, 1.0 - uRough)) * (1.0 - uRough) * 0.8;',
      '  float fres = pow(1.0 - max(dot(N, V), 0.0), 4.0);',
      '  vec3 col = uColor * (hemi + uKey * ndl * sh) + uKey * sp * ndl * sh + uRim * fres * (0.4 + 0.6 * ndl);',
      '  col = 1.0 - exp(-col * 1.15);',
      '  col = pow(col, vec3(1.0 / 2.2));',
      '  o = vec4(col, 1.0);',
      '}'
    ].join('\n');
  }

  /* ---------- GL resources ---------- */
  var ok = false, shadowsOn = true;
  var pMain, pDepth, uM = {}, uD = {};
  var geos = [], catcher, sTex, sFbo, SM = 1024;
  var theme = THEMES.dark;
  var colors = {};

  function compile(type, src) {
    var s = gl.createShader(type);
    gl.shaderSource(s, src); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) { var log = gl.getShaderInfoLog(s); gl.deleteShader(s); throw new Error(log); }
    return s;
  }
  function program(vs, fs) {
    var p = gl.createProgram(), a = compile(gl.VERTEX_SHADER, vs), b = compile(gl.FRAGMENT_SHADER, fs);
    gl.attachShader(p, a); gl.attachShader(p, b); gl.linkProgram(p);
    gl.deleteShader(a); gl.deleteShader(b);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    return p;
  }
  function makeVao(data, index) {
    var vao = gl.createVertexArray(), vb = gl.createBuffer(), ib = gl.createBuffer();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vb); gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 24, 0);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 24, 12);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, index, gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    return { vao: vao, vb: vb, ib: ib, count: index.length };
  }
  function uniforms(p, names) {
    var o = {};
    names.forEach(function (n) { o[n] = gl.getUniformLocation(p, n); });
    return o;
  }

  function initGL() {
    ok = false;
    var mobile = mqMobile.matches;
    SM = mobile ? 512 : 1024;
    try {
      pMain = program(VS_MAIN, fsMain(mobile ? 1 : 2, mobile ? 4 : 3));
      pDepth = program(VS_DEPTH, FS_DEPTH);
    } catch (err) { fallback('shader error: ' + err.message); return false; }
    uM = uniforms(pMain, ['uVP', 'uModel', 'uLightVP', 'uShadow', 'uColor', 'uL', 'uCam', 'uKey', 'uSky', 'uGround', 'uRim', 'uRough', 'uShadowOn', 'uTexel', 'uShadowStrength', 'uCatcher']);
    uD = uniforms(pDepth, ['uLightVP', 'uModel']);

    geos = parts.map(function (p) {
      var b = roundedBox(p.size[0], p.size[1], p.size[2], p.size[3], mobile ? 3 : 5);
      return makeVao(b.data, b.index);
    });
    var S = 8;
    var quad = new Float32Array([-S, -S, 0, 0, 0, 1, S, -S, 0, 0, 0, 1, S, S, 0, 0, 0, 1, -S, S, 0, 0, 0, 1]);
    catcher = makeVao(quad, new Uint16Array([0, 1, 2, 0, 2, 3]));

    // shadow map
    sTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, sTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.DEPTH_COMPONENT24, SM, SM, 0, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL);
    sFbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, sFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, sTex, 0);
    gl.drawBuffers([gl.NONE]); gl.readBuffer(gl.NONE);
    shadowsOn = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, null);

    applyTheme();
    ok = true;
    return true;
  }

  function disposeGL() {
    if (!gl) return;
    try {
      geos.concat(catcher ? [catcher] : []).forEach(function (g) { gl.deleteVertexArray(g.vao); gl.deleteBuffer(g.vb); gl.deleteBuffer(g.ib); });
      if (sTex) gl.deleteTexture(sTex);
      if (sFbo) gl.deleteFramebuffer(sFbo);
      if (pMain) gl.deleteProgram(pMain);
      if (pDepth) gl.deleteProgram(pDepth);
    } catch (e) { /* context may already be gone */ }
    geos = []; catcher = sTex = sFbo = pMain = pDepth = null; ok = false;
  }

  function applyTheme() {
    theme = mqMobile.matches ? THEMES.light : THEMES.dark;
    colors = {
      slabA: lin(theme.slabA), slabB: lin(theme.slabB), frame: lin(theme.frame), handle: lin(theme.handle)
    };
  }

  /* ---------- layout: place the canvas over the portrait ---------- */
  var cssW = 0, cssH = 0, bw = 0, bh = 0, camD = 14, FOV = 26 * Math.PI / 180;
  var P = newM(), V = newM(), VP = newM(), LP = newM(), LV = newM(), LVP = newM();
  var LDIR = [-0.45, 0.62, 0.9];

  function setupLight() {
    var l = Math.sqrt(LDIR[0] * LDIR[0] + LDIR[1] * LDIR[1] + LDIR[2] * LDIR[2]);
    LDIR = [LDIR[0] / l, LDIR[1] / l, LDIR[2] / l];
    var eye = [LDIR[0] * 10, LDIR[1] * 10, LDIR[2] * 10];
    lookAt(eye, [0, 0, 0], [0, 1, 0], LV);
    ortho(-4.8, 4.8, -4.8, 4.8, 1, 22, LP);
    mul(LP, LV, LVP);
  }

  function layout() {
    var w = img.offsetWidth, h = img.offsetHeight;
    if (!w || !h) return false;
    var mobile = mqMobile.matches;
    var padX = w * (mobile ? 0.2 : 0.42), padY = h * (mobile ? 0.14 : 0.26);
    cssW = Math.round(w + 2 * padX); cssH = Math.round(h + 2 * padY);
    canvas.style.left = Math.round(img.offsetLeft - padX) + 'px';
    canvas.style.top = Math.round(img.offsetTop - padY) + 'px';
    canvas.style.width = cssW + 'px';
    canvas.style.height = cssH + 'px';

    var dpr = Math.min(window.devicePixelRatio || 1, mobile ? 1.75 : 2);
    var maxPx = mobile ? 1.4e6 : 3.2e6, px = cssW * cssH * dpr * dpr;
    if (px > maxPx) dpr *= Math.sqrt(maxPx / px);
    bw = Math.max(2, Math.round(cssW * dpr)); bh = Math.max(2, Math.round(cssH * dpr));
    if (canvas.width !== bw || canvas.height !== bh) { canvas.width = bw; canvas.height = bh; }

    var unit = h / 3.5;                      // pixels per world unit on the portrait plane
    var visH = cssH / unit;
    camD = visH / (2 * Math.tan(FOV / 2));

    // keep the right-hand panel on screen: limit how far it sits beyond the photo's right edge
    var room = (document.documentElement.clientWidth - img.getBoundingClientRect().right) / unit;
    groups.slabB.px = clamp(0.7 + room, 0.9, 1.7);
    perspective(FOV, cssW / cssH, 0.5, camD + 12, P);
    lookAt([0, 0, camD], [0, 0, 0], [0, 1, 0], V);
    mul(P, V, VP);
    return true;
  }

  /* ---------- state & animation ---------- */
  var yaw = 0, pitch = 0, tyaw = 0, tpitch = 0, spread = 0, tspread = 0;
  var t0 = 0, last = 0, lastDraw = 0, raf = 0, inView = true, started = false;
  var A = newM(), B = newM(), C = newM(), D = newM(), T = newM(), R1 = newM(), R2 = newM(), R3 = newM(), RL = newM(), MODEL = newM(), TMP = newM();

  function reduced() { return mqReduce.matches; }
  function idleDrift() { return mqFine.matches && !reduced(); }

  function partModel(part, tNow, out) {
    var g = groups[part.g];
    var e = reduced() ? 1 : easeOutExpo(clamp((tNow - g.delay - 0.1) / 1.6, 0, 1));
    var inv = 1 - e;
    var drift = idleDrift() ? Math.sin(tNow * 0.7 + g.delay * 9) * 0.035 : 0;
    var px = g.px !== undefined ? g.px : g.pos[0], py = g.pos[1] - 0.7 * inv + drift, pz = g.pos[2] - 5.5 * inv + g.spread * spread;
    var rx = g.rot[0], ry = g.rot[1] + g.dir * 0.85 * inv, rz = g.rot[2] + g.dir * 0.16 * inv;
    var gy = yaw + spread * 0.3;
    mul(rotY(gy, R1), rotX(pitch, R2), A);              // group rotation about the origin
    trans(px, py, pz, T);
    mul(mul(rotY(ry, R1), rotX(rx, R2), TMP), rotZ(rz, R3), RL);
    mul(T, RL, B);
    mul(A, B, C);
    mul(C, trans(part.off[0], part.off[1], part.off[2], D), out);
    return out;
  }

  function drawObjects(program, loc, withMaterial) {
    var tNow = (performance.now() - t0) / 1000;
    for (var i = 0; i < parts.length; i++) {
      partModel(parts[i], tNow, MODEL);
      gl.uniformMatrix4fv(loc.uModel, false, MODEL);
      if (withMaterial) {
        var c = colors[parts[i].col];
        gl.uniform3f(loc.uColor, c[0], c[1], c[2]);
        gl.uniform1f(loc.uRough, parts[i].rough);
      }
      gl.bindVertexArray(geos[i].vao);
      gl.drawElements(gl.TRIANGLES, geos[i].count, gl.UNSIGNED_SHORT, 0);
    }
  }

  function draw() {
    if (!ok || !bw) return;
    gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.depthMask(true);
    gl.enable(gl.CULL_FACE);

    if (shadowsOn) {
      gl.bindTexture(gl.TEXTURE_2D, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, sFbo);
      gl.viewport(0, 0, SM, SM);
      gl.clear(gl.DEPTH_BUFFER_BIT);
      gl.cullFace(gl.FRONT);
      gl.useProgram(pDepth);
      gl.uniformMatrix4fv(uD.uLightVP, false, LVP);
      drawObjects(pDepth, uD, false);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }

    gl.viewport(0, 0, bw, bh);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.cullFace(gl.BACK);
    gl.useProgram(pMain);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, sTex);
    gl.uniform1i(uM.uShadow, 0);
    gl.uniformMatrix4fv(uM.uVP, false, VP);
    gl.uniformMatrix4fv(uM.uLightVP, false, LVP);
    gl.uniform3f(uM.uL, LDIR[0], LDIR[1], LDIR[2]);
    gl.uniform3f(uM.uCam, 0, 0, camD);
    gl.uniform3fv(uM.uKey, theme.key);
    gl.uniform3fv(uM.uSky, theme.sky);
    gl.uniform3fv(uM.uGround, theme.ground);
    gl.uniform3fv(uM.uRim, theme.rim);
    gl.uniform1f(uM.uShadowOn, shadowsOn ? 1 : 0);
    gl.uniform1f(uM.uTexel, 1 / SM);
    gl.uniform1f(uM.uShadowStrength, theme.shadow);

    if (shadowsOn) {
      gl.uniform1f(uM.uCatcher, 1);
      gl.uniform3f(uM.uColor, 0, 0, 0);
      gl.uniform1f(uM.uRough, 1);
      gl.uniformMatrix4fv(uM.uModel, false, trans(0, 0, -2.85 - 0.8 * spread, TMP));
      gl.bindVertexArray(catcher.vao);
      gl.drawElements(gl.TRIANGLES, catcher.count, gl.UNSIGNED_SHORT, 0);
    }
    gl.uniform1f(uM.uCatcher, 0);
    drawObjects(pMain, uM, true);
    gl.bindVertexArray(null);
  }

  function updatePhoto() {
    if (!mqFine.matches || reduced()) {
      if (img.style.getPropertyValue('--ry')) { img.style.removeProperty('--ry'); img.style.removeProperty('--rx'); img.style.removeProperty('--px'); img.style.removeProperty('--py'); }
      return;
    }
    var deg = 180 / Math.PI;
    img.style.setProperty('--ry', (yaw * deg * 0.4).toFixed(3) + 'deg');
    img.style.setProperty('--rx', (-pitch * deg * 0.4).toFixed(3) + 'deg');
    img.style.setProperty('--px', (yaw * 26).toFixed(2) + 'px');
    img.style.setProperty('--py', (pitch * 18).toFixed(2) + 'px');
  }

  function step(now) {
    raf = 0;
    if (!ok) return;
    var dt = last ? Math.min(0.05, (now - last) / 1000) : 0.016;
    last = now;
    var tNow = (now - t0) / 1000;
    var k = 1 - Math.exp(-dt * 5), ks = 1 - Math.exp(-dt * 8);
    yaw += (tyaw - yaw) * k; pitch += (tpitch - pitch) * k; spread += (tspread - spread) * ks;

    var settling = Math.abs(tyaw - yaw) > 0.0006 || Math.abs(tpitch - pitch) > 0.0006 || Math.abs(tspread - spread) > 0.0006;
    var introRunning = !reduced() && tNow < 2.3;
    var drifting = idleDrift();

    // when the only motion is the idle drift, render at roughly half rate
    if (!introRunning && !settling && drifting && now - lastDraw < 32) { schedule(); return; }
    lastDraw = now;
    draw();
    updatePhoto();
    if (!canvas.classList.contains('ready')) { canvas.classList.add('ready'); canvas.dataset.scene = 'ready'; }
    if (introRunning || settling || drifting) schedule(); else last = 0;
  }

  function schedule() {
    if (raf || !ok || !inView || document.hidden || !started) return;
    raf = requestAnimationFrame(step);
  }

  function readScroll() {
    var hh = hero.offsetHeight || 1;
    tspread = reduced() ? 0 : clamp(window.scrollY / (hh * 0.85), 0, 1);
  }

  /* ---------- input ---------- */
  function onPointer(e) {
    if (!mqFine.matches || reduced() || !inView) return;
    var nx = (e.clientX / window.innerWidth) * 2 - 1, ny = (e.clientY / window.innerHeight) * 2 - 1;
    tyaw = nx * 0.2; tpitch = ny * 0.1;
    schedule();
  }
  function onScroll() { readScroll(); schedule(); }

  /* ---------- lifecycle ---------- */
  function relayout() {
    if (!ok) return;
    if (layout()) { draw(); updatePhoto(); schedule(); }
  }

  function start() {
    if (started) return;
    if (!layout()) { requestAnimationFrame(start); return; }
    started = true;
    t0 = performance.now();
    readScroll();
    if (reduced()) { tyaw = tpitch = 0; }
    draw();
    canvas.classList.add('ready'); canvas.dataset.scene = 'ready';
    schedule();
  }

  if (!initGL()) return;
  setupLight();

  window.addEventListener('pointermove', onPointer, { passive: true, signal: ac.signal });
  window.addEventListener('scroll', onScroll, { passive: true, signal: ac.signal });
  window.addEventListener('resize', relayout, sig);
  window.addEventListener('load', relayout, sig);
  document.addEventListener('visibilitychange', function () { last = 0; schedule(); }, sig);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(relayout);

  var ro = ('ResizeObserver' in window) ? new ResizeObserver(relayout) : null;
  if (ro) { ro.observe(inner); ro.observe(img); }

  var io = ('IntersectionObserver' in window) ? new IntersectionObserver(function (entries) {
    inView = entries[0].isIntersecting;
    if (inView) { last = 0; schedule(); }
  }, { rootMargin: '80px 0px' }) : null;
  if (io) io.observe(hero);

  function onMq() { applyTheme(); relayout(); schedule(); }
  [mqMobile, mqReduce].forEach(function (mq) {
    if (mq.addEventListener) mq.addEventListener('change', onMq, sig); else if (mq.addListener) mq.addListener(onMq);
  });
  mqMobile.addEventListener && mqMobile.addEventListener('change', function () {
    // geometry detail and shadow quality differ by breakpoint: rebuild GPU resources
    disposeGL();
    if (initGL()) { setupLight(); relayout(); }
  }, sig);

  canvas.addEventListener('webglcontextlost', function (e) { e.preventDefault(); ok = false; if (raf) { cancelAnimationFrame(raf); raf = 0; } }, sig);
  canvas.addEventListener('webglcontextrestored', function () { if (initGL()) { setupLight(); relayout(); schedule(); } }, sig);

  window.addEventListener('pagehide', function (e) {
    if (e.persisted) return;
    if (raf) cancelAnimationFrame(raf);
    ac.abort();
    if (ro) ro.disconnect();
    if (io) io.disconnect();
    var lose = gl.getExtension('WEBGL_lose_context');
    disposeGL();
    if (lose) lose.loseContext();
  }, { once: true });

  start();
})();
