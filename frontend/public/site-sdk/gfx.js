/*
 * Covex graphics kit (runtime stream, increment 2). One plain script for event sites and for card
 * code. It draws nothing by itself: it gives you a sharp canvas, a loop that respects reduced
 * motion, a fit helper that never crops, and a WebGL helper for full screen shaders.
 *
 *   Sites:  <script src="/site-sdk/gfx.js"></script>
 *   Cards:  <script src="{{kit}}/gfx.js"></script>
 *
 *   var c = CovexGfx.canvas('#art');                 // sharp at any screen density, follows resize
 *   CovexGfx.loop(function (t, dt) { c.ctx.clearRect(0, 0, c.width, c.height); ... }, { stillAt: 1.2 });
 *   var g = CovexGfx.gl('#shader', { fragment: 'precision mediump float; uniform float u_time; ...' });
 *   CovexGfx.loop(function (t) { g.set('u_time', t); g.render(); });
 *
 * Nothing here loads a file or talks to a network. Information shown with it is for visitors only.
 */
(function () {
  'use strict';
  if (typeof window === 'undefined' || window.CovexGfx) return;
  var doc = window.document;

  function reduced() {
    try { return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); } catch (e) { return false; }
  }
  function pick(el) {
    if (typeof el === 'string') return doc.querySelector(el);
    return el || null;
  }
  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function lerp(a, b, t) { return a + (b - a) * t; }

  // Where an image of srcW x srcH goes inside dstW x dstH. 'contain' shows all of it (never cropped),
  // 'cover' fills the box and crops the overflow. Returns { x, y, w, h }.
  function fit(srcW, srcH, dstW, dstH, mode) {
    var s = (mode === 'cover' ? Math.max : Math.min)(dstW / srcW, dstH / srcH);
    var w = srcW * s, h = srcH * s;
    return { x: (dstW - w) / 2, y: (dstH - h) / 2, w: w, h: h, scale: s };
  }

  // A canvas that is sharp. Its pixel size is its CSS size times the screen density (at most maxDpr,
  // and never more than maxPixels in all), and it is resized again whenever its box changes.
  // The context is scaled so you draw in CSS pixels: c.width and c.height are CSS pixels.
  function canvas(el, opts) {
    opts = opts || {};
    var cv = pick(el);
    if (!cv || cv.tagName !== 'CANVAS') throw new Error('CovexGfx.canvas needs a <canvas> element or a selector for one.');
    var ctx = cv.getContext('2d', { alpha: opts.alpha !== false, desynchronized: !!opts.desynchronized });
    var maxDpr = opts.maxDpr || 3;
    var maxPixels = opts.maxPixels || 16000000;
    var api = { canvas: cv, ctx: ctx, width: 0, height: 0, dpr: 1 };
    var subs = [];
    function size() {
      var r = cv.getBoundingClientRect();
      var w = Math.max(1, opts.width || r.width || cv.clientWidth || 300);
      var h = Math.max(1, opts.height || r.height || cv.clientHeight || 150);
      var d = clamp(opts.dpr || window.devicePixelRatio || 1, 1, maxDpr);
      while (w * h * d * d > maxPixels && d > 1) d = Math.max(1, d - 0.25);
      var pw = Math.round(w * d), ph = Math.round(h * d);
      if (cv.width !== pw || cv.height !== ph) { cv.width = pw; cv.height = ph; }
      ctx.setTransform(d, 0, 0, d, 0, 0);
      api.width = w; api.height = h; api.dpr = d;
      for (var i = 0; i < subs.length; i++) { try { subs[i](api); } catch (e) { /* keep going */ } }
    }
    var ro = null;
    if (typeof ResizeObserver === 'function') { ro = new ResizeObserver(size); ro.observe(cv); } else { window.addEventListener('resize', size); }
    size();
    api.onResize = function (fn) { subs.push(fn); return function () { subs = subs.filter(function (f) { return f !== fn; }); }; };
    api.resize = size;
    api.destroy = function () { if (ro) ro.disconnect(); else window.removeEventListener('resize', size); subs = []; };
    return api;
  }

  // An animation loop. fn(t, dt, frame): t is seconds since start. It pauses while the page is
  // hidden. With reduced motion on it draws ONE still frame at stillAt seconds (default 0.4) and
  // stops, so a cover stays meaningful without moving. opts.fps limits the rate.
  function loop(fn, opts) {
    opts = opts || {};
    var raf = 0, running = false, last = 0, t0 = 0, frame = 0;
    var minStep = opts.fps ? 1000 / opts.fps : 0;
    var isStill = reduced() && opts.respectReducedMotion !== false;
    function tick(now) {
      if (!running) return;
      raf = window.requestAnimationFrame(tick);
      if (doc.hidden) { last = 0; return; }
      if (minStep && last && now - last < minStep - 1) return;
      if (!t0) t0 = now;
      var dt = last ? (now - last) / 1000 : 0;
      last = now;
      try { fn((now - t0) / 1000, dt, frame++); } catch (e) { api.stop(); throw e; }
    }
    var api = {
      still: isStill,
      start: function () {
        if (running) return api;
        if (isStill) { fn(opts.stillAt === undefined ? 0.4 : opts.stillAt, 0, 0); return api; }
        running = true; last = 0; t0 = 0; raf = window.requestAnimationFrame(tick); return api;
      },
      stop: function () { running = false; if (raf) window.cancelAnimationFrame(raf); raf = 0; return api; },
    };
    if (opts.autostart !== false) api.start();
    return api;
  }

  // Loads an image and waits until it can be drawn.
  function image(url) {
    return new Promise(function (resolve, reject) {
      var im = new Image();
      im.decoding = 'async';
      im.onload = function () { resolve(im); };
      im.onerror = function () { reject(new Error('The image did not load: ' + url)); };
      im.src = url;
    });
  }

  // The largest font size (between min and max) at which text fits in maxWidth on one line.
  // Nothing is cut: if even min does not fit, the text is shortened with an ellipsis at min.
  function fitText(ctx, text, maxWidth, opts) {
    opts = opts || {};
    var max = opts.max || 64, min = opts.min || 10;
    var font = opts.font || '700 {size}px system-ui, sans-serif';
    var size = max;
    for (; size >= min; size -= 1) {
      ctx.font = font.replace('{size}', size);
      if (ctx.measureText(text).width <= maxWidth) return { size: size, text: String(text), font: ctx.font };
    }
    ctx.font = font.replace('{size}', min);
    var t = String(text);
    while (t.length > 1 && ctx.measureText(t + '\u2026').width > maxWidth) t = t.slice(0, -1);
    return { size: min, text: t + '\u2026', font: ctx.font };
  }

  // A small seeded random generator (same numbers every run), and a few easing curves.
  function rng(seed) {
    var s = (seed >>> 0) || 1;
    return function () { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
  }
  var ease = {
    linear: function (t) { return t; },
    inOut: function (t) { return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2; },
    out: function (t) { return 1 - Math.pow(1 - t, 3); },
    in: function (t) { return t * t * t; },
    pulse: function (t) { return 0.5 - 0.5 * Math.cos(t * Math.PI * 2); },
  };

  // The canvas as a PNG data address, for a still frame or a download.
  function snapshot(cv, type) { return pick(cv).toDataURL(type || 'image/png'); }

  // WebGL: a full screen fragment shader. Built in uniforms: u_time (seconds, set by render),
  // u_resolution (pixels), u_mouse (0 to 1, from the pointer) and u_dpr. set(name, value) sends a
  // number, a boolean or an array of 2 to 4 numbers; texture(name, source) sends an image or canvas.
  var VERT = 'attribute vec2 a_pos; void main() { gl_Position = vec4(a_pos, 0.0, 1.0); }';
  function gl(el, opts) {
    opts = opts || {};
    var cv = pick(el);
    if (!cv || cv.tagName !== 'CANVAS') throw new Error('CovexGfx.gl needs a <canvas> element or a selector for one.');
    var ctxOpts = { antialias: opts.antialias !== false, alpha: !!opts.alpha, preserveDrawingBuffer: !!opts.preserveDrawingBuffer, powerPreference: 'default' };
    var g = cv.getContext('webgl', ctxOpts) || cv.getContext('experimental-webgl', ctxOpts);
    if (!g) throw new Error('WebGL is not available on this device.');
    var frag = String(opts.fragment || '');
    if (!frag) throw new Error('CovexGfx.gl needs a fragment shader in opts.fragment.');
    var maxDpr = opts.maxDpr || 2;
    var program = null, buf = null;
    var values = {}, textures = {}, locs = {};
    var mouse = [0.5, 0.5];
    var api = { gl: g, canvas: cv, lost: false, width: 0, height: 0, dpr: 1 };
    function shader(type, src) {
      var s = g.createShader(type);
      g.shaderSource(s, src);
      g.compileShader(s);
      if (!g.getShaderParameter(s, g.COMPILE_STATUS)) { var log = g.getShaderInfoLog(s) || 'shader error'; g.deleteShader(s); throw new Error('Shader problem: ' + log); }
      return s;
    }
    function build() {
      var v = shader(g.VERTEX_SHADER, opts.vertex || VERT), f = shader(g.FRAGMENT_SHADER, frag);
      program = g.createProgram();
      g.attachShader(program, v); g.attachShader(program, f);
      g.bindAttribLocation(program, 0, 'a_pos');
      g.linkProgram(program);
      if (!g.getProgramParameter(program, g.LINK_STATUS)) throw new Error('Shader link problem: ' + (g.getProgramInfoLog(program) || ''));
      g.useProgram(program);
      buf = g.createBuffer();
      g.bindBuffer(g.ARRAY_BUFFER, buf);
      g.bufferData(g.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), g.STATIC_DRAW);
      g.enableVertexAttribArray(0);
      g.vertexAttribPointer(0, 2, g.FLOAT, false, 0, 0);
      locs = {};
    }
    function loc(name) { if (!(name in locs)) locs[name] = g.getUniformLocation(program, name); return locs[name]; }
    function send(name, v) {
      var l = loc(name);
      if (l === null || l === undefined) return;
      if (typeof v === 'boolean') g.uniform1i(l, v ? 1 : 0);
      else if (typeof v === 'number') g.uniform1f(l, v);
      else if (v && v.length === 2) g.uniform2f(l, v[0], v[1]);
      else if (v && v.length === 3) g.uniform3f(l, v[0], v[1], v[2]);
      else if (v && v.length === 4) g.uniform4f(l, v[0], v[1], v[2], v[3]);
    }
    function upload(name) {
      var t = textures[name];
      g.activeTexture(g.TEXTURE0 + t.unit);
      if (!t.tex) t.tex = g.createTexture();
      g.bindTexture(g.TEXTURE_2D, t.tex);
      g.pixelStorei(g.UNPACK_FLIP_Y_WEBGL, true);
      g.texImage2D(g.TEXTURE_2D, 0, g.RGBA, g.RGBA, g.UNSIGNED_BYTE, t.src);
      g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MIN_FILTER, g.LINEAR);
      g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MAG_FILTER, g.LINEAR);
      g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_S, g.CLAMP_TO_EDGE);
      g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_T, g.CLAMP_TO_EDGE);
    }
    function resize() {
      var r = cv.getBoundingClientRect();
      var d = clamp(opts.dpr || window.devicePixelRatio || 1, 1, maxDpr);
      var w = Math.max(1, Math.round((opts.width || r.width || 300) * d)), h = Math.max(1, Math.round((opts.height || r.height || 150) * d));
      if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
      g.viewport(0, 0, w, h);
      api.width = w; api.height = h; api.dpr = d;
    }
    api.set = function (name, v) { values[name] = v; if (program && !api.lost) send(name, v); return api; };
    api.texture = function (name, src) {
      var t = textures[name] || (textures[name] = { unit: Object.keys(textures).length, tex: null, src: null });
      t.src = src;
      if (program && !api.lost) { upload(name); send(name, t.unit); }
      return api;
    };
    api.render = function (t) {
      if (api.lost) return api;
      resize();
      g.useProgram(program);
      send('u_resolution', [cv.width, cv.height]);
      send('u_mouse', mouse);
      send('u_dpr', api.dpr);
      if (typeof t === 'number') send('u_time', t);
      for (var k in values) send(k, values[k]);
      for (var n in textures) { if (textures[n].src) { g.activeTexture(g.TEXTURE0 + textures[n].unit); g.bindTexture(g.TEXTURE_2D, textures[n].tex); send(n, textures[n].unit); } }
      g.drawArrays(g.TRIANGLES, 0, 3);
      return api;
    };
    api.resize = resize;
    api.destroy = function () { try { g.deleteProgram(program); g.deleteBuffer(buf); var ext = g.getExtension('WEBGL_lose_context'); if (ext) ext.loseContext(); } catch (e) { /* done */ } };
    cv.addEventListener('webglcontextlost', function (e) { e.preventDefault(); api.lost = true; });
    cv.addEventListener('webglcontextrestored', function () {
      api.lost = false;
      build();
      for (var n in textures) { textures[n].tex = null; upload(n); }
      if (opts.onRestore) opts.onRestore(api);
    });
    var move = function (e) {
      var r = cv.getBoundingClientRect();
      if (!r.width || !r.height) return;
      mouse = [clamp((e.clientX - r.left) / r.width, 0, 1), clamp(1 - (e.clientY - r.top) / r.height, 0, 1)];
    };
    window.addEventListener('pointermove', move, { passive: true });
    build();
    resize();
    return api;
  }

  // Short GLSL pieces to paste into a shader string: noise, a palette and a rotation.
  var glsl = {
    noise: 'float hash(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453123);}\nfloat noise(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.0-2.0*f);return mix(mix(hash(i),hash(i+vec2(1.0,0.0)),f.x),mix(hash(i+vec2(0.0,1.0)),hash(i+vec2(1.0,1.0)),f.x),f.y);}\n',
    palette: 'vec3 palette(float t,vec3 a,vec3 b,vec3 c,vec3 d){return a+b*cos(6.28318*(c*t+d));}\n',
    rotate: 'mat2 rot(float a){float s=sin(a),c=cos(a);return mat2(c,-s,s,c);}\n',
  };

  window.CovexGfx = Object.freeze({
    version: 1, reduced: reduced, canvas: canvas, loop: loop, gl: gl, fit: fit, image: image, fitText: fitText,
    rng: rng, ease: Object.freeze(ease), clamp: clamp, lerp: lerp, snapshot: snapshot, glsl: Object.freeze(glsl),
  });
})();
