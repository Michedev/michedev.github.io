// The backdrop: a room at dusk in 3D pixel art.
//
// Everything is drawn in code with no image files. Architecture, city blocks,
// furniture, and desk props are defined in 3D metres, projected through a
// perspective camera with per-object orientation, shaded in crisp cel-shaded
// planes with selective pixel dithering, and finished with 1px dark ink
// outlines, directional cast shadows, and rim highlights.
//
//  Layout of the file:
//    1. Pixel tools ........ packed colours, pixel buffer, raster primitives
//    2. 3D geometry ........ camera, perspective-correct UV quads, oriented boxes
//    3. Palettes ........... twilight city, and room with lamp off / on
//    4. World & layout ..... responsive framing around the hero card
//    5. City & balcony ..... banded sky, 2-point rotated blocks, train, porch
//    6. Room & desk ........ walls, floor-to-ceiling window, 3D desk, props
//    7. Frame .............. animated stars, train, signs, fairy lights, laptop
//    8. Lifecycle .......... integer device-pixel sizing, 12 fps loop
(function () {
  "use strict";

  // =========================================================================
  //  1. Pixel tools
  // =========================================================================
  var BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
  function bayer(x, y) { return (BAYER[(y & 3) * 4 + (x & 3)] + 0.5) / 16; }
  function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }

  var packs = {};
  function ink(hex, alpha) {
    var key = alpha === undefined ? hex : hex + "@" + alpha, c = packs[key];
    if (c === undefined) {
      var n = parseInt(hex.slice(1), 16), a = alpha === undefined ? 255 : alpha;
      c = packs[key] = ((a << 24) | ((n & 255) << 16) | (n & 0xff00) | (n >> 16)) >>> 0;
    }
    return c;
  }
  var GLASS = 1; // sentinel: alpha=0 pixel where window glass lets the city through

  function toward(a, b, t) {
    var p = parseInt(a.slice(1), 16), q = parseInt(b.slice(1), 16), out = 0;
    for (var s = 16; s >= 0; s -= 8) {
      var u = (p >> s) & 255, v = (q >> s) & 255;
      out |= Math.round(u + (v - u) * t) << s;
    }
    return "#" + (0x1000000 + out).toString(16).slice(1);
  }

  //  Clean cel-shaded ramp: mostly solid flat bands with a tight dither seam
  //  so 3D planes stay crisp rather than noisy.
  function cel(ramp, v, x, y, seam) {
    var n = ramp.length - 1;
    if (n <= 0) return ramp[0];
    var k = clamp(v, 0, 1) * n, i = Math.floor(k), frac = k - i;
    if (i >= n) return ramp[n];
    if (!seam) return ramp[i + (frac > 0.5 ? 1 : 0)];
    var s = clamp((frac - (1 - seam)) / seam, 0, 1);
    return ramp[i + (s > bayer(x, y) ? 1 : 0)];
  }
  function tone(ramp, v, x, y) {
    var k = clamp(v, 0, 1) * (ramp.length - 1), i = Math.floor(k);
    return ramp[Math.min(ramp.length - 1, i + (k - i > bayer(x, y) ? 1 : 0))];
  }

  function sheet(w, h) {
    var el = document.createElement("canvas");
    el.width = Math.max(1, w);
    el.height = Math.max(1, h);
    var g = el.getContext("2d"), img = g.createImageData(el.width, el.height);
    return { el: el, g: g, w: el.width, h: el.height, img: img, px: new Uint32Array(img.data.buffer) };
  }
  function flush(s) { s.g.putImageData(s.img, 0, 0); }

  function dot(s, x, y, c) {
    x = Math.floor(x); y = Math.floor(y);
    if (x >= 0 && y >= 0 && x < s.w && y < s.h) s.px[y * s.w + x] = c;
  }
  function rect(s, x, y, w, h, c) {
    var x0 = Math.max(0, Math.round(x)), y0 = Math.max(0, Math.round(y));
    var x1 = Math.min(s.w, Math.round(x + w)), y1 = Math.min(s.h, Math.round(y + h));
    for (var j = y0; j < y1; j++) for (var i = x0; i < x1; i++) s.px[j * s.w + i] = c;
  }
  function line(s, x0, y0, x1, y1, c, t) {
    t = t || 1;
    x0 = Math.round(x0); y0 = Math.round(y0); x1 = Math.round(x1); y1 = Math.round(y1);
    var dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0);
    var sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1, err = dx + dy;
    for (var n = 0; n < 5000; n++) {
      if (t === 1) {
        if (x0 >= 0 && y0 >= 0 && x0 < s.w && y0 < s.h) s.px[y0 * s.w + x0] = c;
      } else {
        rect(s, x0 - (t >> 1), y0 - (t >> 1), t, t, c);
      }
      if (x0 === x1 && y0 === y1) break;
      var e2 = 2 * err;
      if (e2 >= dy) { err += dy; x0 += sx; }
      if (e2 <= dx) { err += dx; y0 += sy; }
    }
  }
  function poly(s, pts, paint) {
    var n = pts.length, top = Infinity, bot = -Infinity, i, xs = [], fn = typeof paint === "function";
    for (i = 0; i < n; i++) { top = Math.min(top, pts[i][1]); bot = Math.max(bot, pts[i][1]); }
    var ya = Math.max(0, Math.ceil(top - 0.5)), yb = Math.min(s.h - 1, Math.floor(bot - 0.5));
    for (var y = ya; y <= yb; y++) {
      var cy = y + 0.5;
      xs.length = 0;
      for (i = 0; i < n; i++) {
        var a = pts[i], b = pts[(i + 1) % n];
        if ((a[1] <= cy) !== (b[1] <= cy)) xs.push(a[0] + (cy - a[1]) / (b[1] - a[1]) * (b[0] - a[0]));
      }
      xs.sort(function (p, q) { return p - q; });
      for (i = 0; i + 1 < xs.length; i += 2) {
        var xa = Math.max(0, Math.ceil(xs[i] - 0.5)), xb = Math.min(s.w - 1, Math.floor(xs[i + 1] - 0.5));
        for (var x = xa, row = y * s.w; x <= xb; x++) {
          var c = fn ? paint(x, y) : paint;
          if (c) s.px[row + x] = c;
        }
      }
    }
  }
  function outlinePoly(s, pts, c) {
    for (var i = 0; i < pts.length; i++) {
      var a = pts[i], b = pts[(i + 1) % pts.length];
      line(s, a[0], a[1], b[0], b[1], c);
    }
  }
  function oval(s, cx, cy, ra, rb, paint, ux, uy) {
    ux = ux === undefined ? 1 : ux; uy = uy || 0;
    var fn = typeof paint === "function", m = Math.max(ra, rb) + 1;
    for (var y = Math.floor(cy - m); y <= cy + m; y++) {
      for (var x = Math.floor(cx - m); x <= cx + m; x++) {
        var dx = x + 0.5 - cx, dy = y + 0.5 - cy, p = (dx * ux + dy * uy) / ra, q = (dy * ux - dx * uy) / rb;
        if (p * p + q * q > 1 || x < 0 || y < 0 || x >= s.w || y >= s.h) continue;
        var c = fn ? paint(x, y) : paint;
        if (c) s.px[y * s.w + x] = c;
      }
    }
  }
  function ovalRing(s, cx, cy, ra, rb, c, half) {
    // half: 0 = full, 1 = bottom arc only, -1 = top arc only
    var steps = Math.max(20, Math.round(Math.max(ra, rb) * 8));
    var a0 = half === 1 ? 0 : half === -1 ? Math.PI : 0;
    var a1 = half === 1 ? Math.PI : half === -1 ? Math.PI * 2 : Math.PI * 2;
    for (var i = 0; i <= steps; i++) {
      var a = a0 + (a1 - a0) * i / steps;
      dot(s, Math.round(cx + Math.cos(a) * ra), Math.round(cy + Math.sin(a) * rb), c);
    }
  }

  //  5x5 pixel letters for neon signs
  var FONT = {
    J: ["..###", "...#.", "...#.", "#..#.", ".##.."],
    A: [".###.", "#...#", "#####", "#...#", "#...#"],
    Z: ["#####", "...#.", "..#..", ".#...", "#####"],
    C: [".####", "#....", "#....", "#....", ".####"],
    F: ["#####", "#....", "####.", "#....", "#...."],
    E: ["#####", "#....", "####.", "#....", "#####"]
  };

  // =========================================================================
  //  2. Vector helpers
  // =========================================================================
  function vsub(a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
  function vdot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
  function vcross(a, b) {
    return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  }
  function vnorm(a) {
    var l = Math.sqrt(vdot(a, a)) || 1;
    return [a[0] / l, a[1] / l, a[2] / l];
  }

  // =========================================================================
  //  3. Palettes (rich dusk coral vs deep cool teal/navy, crisp dark ink)
  // =========================================================================
  var SKY = [
    "#181b3c", "#24224b", "#352a59", "#4b3263", "#673b69",
    "#86456d", "#a6506e", "#c45f6c", "#dc736a", "#ec8a6f", "#f4a27c"
  ];
  var LIT = ["#c2f4ff", "#88dcff", "#e8fbff", "#ffe8ad", "#ffa4bc", "#9fffe0"];

  //  High-contrast architectural palettes: warm sunset face vs cool deep shadow face,
  //  with depth-graded dark outlines so near buildings snap and far ones recede.
  var BLOCKS = {
    near: {
      sun: ["#b65160", "#ce6569", "#e47f76", "#f29c84"],
      front: ["#121f3a", "#182b4c", "#21385e"],
      shade: ["#0b1428", "#101c36", "#162646"],
      roof: ["#202646", "#2c3258", "#3a3e6c"],
      rim: "#f49e84", rimCool: "#3a5b88",
      glass: "#0c152a", sunGlass: "#4d233f",
      ink: "#070c1a"
    },
    mid: {
      sun: ["#be5d6a", "#d67272", "#ea8c7d", "#f5a88c"],
      front: ["#1c2548", "#25315c", "#303f70"],
      shade: ["#141c3a", "#1b264a", "#23315c"],
      roof: ["#36305a", "#453b6b", "#56487c"],
      rim: "#ffb898", rimCool: "#516596",
      glass: "#131936", sunGlass: "#6b3150",
      ink: "#121530"
    }
  };
  BLOCKS.far = {};
  Object.keys(BLOCKS.mid).forEach(function (k) {
    var v = BLOCKS.mid[k];
    var mist = "#7a446d";
    BLOCKS.far[k] = Array.isArray(v)
      ? v.map(function (c) { return toward(c, mist, 0.56); })
      : toward(v, mist, k === "ink" ? 0.42 : 0.54);
  });

  var CITY = {
    star: ["#f8f4ff", "#b4aad8"],
    moon: ["#fff8e2", "#e8d6ad"],
    halo: "#3a2e62",
    leaf: ["#0a1c26", "#132e3b", "#1f4752"],
    bloom: ["#be576b", "#e27a7a", "#fba88d"],
    rail: "#091122", railMid: "#1b2e46", railTop: "#de797e",
    porch: ["#121c30", "#1a2840", "#223450"],
    tower: ["#152448", "#1d315c", "#274172"],
    towerSun: ["#b85d70", "#d4757c", "#eb938a"],
    ink: "#070c1a"
  };

  //  Dark mode (lamp off): moody cool teal studio with crisp dark ink outlines,
  //  cyan screen rim light, and warm coral bounce from the dusk window.
  var LAMP_OFF = {
    ink: "#060e18",
    wall: ["#0a1e28", "#0f2b37", "#153846"],
    side: ["#081822", "#0d2430", "#133140"],
    ceil: ["#06131c", "#0a1c26", "#0f2733"],
    floor: ["#081720", "#0d232e", "#13303d"],
    seam: "#050f16",
    frame: ["#091d27", "#123442", "#1c4a59", "#347b84"],
    rim: "#6df2cb", rimLo: "#379c92", sill: "#df7880",
    desk: ["#143a47", "#1c4d5b", "#266270", "#347c88"],
    deskFront: "#0d2934", deskUnder: "#06141d",
    deskSeam: "#0d2a35", deskEdge: "#e07d84",
    shadow: "#071822", glint: "#9effe0",
    leaf: ["#0c2f30", "#19524a", "#378a68"],
    pot: ["#143648", "#23546b", "#41869c"],
    metal: ["#11303d", "#20505f", "#459298", "#8eead4"],
    inside: "#091820",
    lid: ["#0e222e", "#1d3b4a", "#386878"],
    deck: ["#1c3c49", "#2a5464", "#3d7282"],
    key: "#0d1f2a", keyGlow: "#5ae8cf", pad: "#244857",
    mug: ["#7e2d42", "#b84c58", "#e27270"], coffee: "#24110f",
    wood: ["#0e2833", "#183e4c", "#275d6c"],
    books: ["#943854", "#285c82", "#c4623d", "#236c5a", "#4e4c8a"],
    page: ["#7da8a4", "#a8d2cc"],
    cord: "#061119",
    easel: ["#261c22", "#47312e", "#734e3c"],
    jar: ["#193a46", "#2c5f6b", "#599ba0"], water: "#142f38",
    tower: ["#0b1f2b", "#143242", "#224e60"]
  };

  //  Light mode (lamp on): bright crisp aqua-mint lamplit planes while KEEPING
  //  deep dark ink outlines & grounded shadows so the 3D volume still snaps!
  var LAMP_ON = {
    ink: "#081722",
    wall: ["#17434e", "#205863", "#2b6e78"],
    side: ["#133944", "#1b4d58", "#25636e"],
    ceil: ["#102f39", "#17404b", "#20525e"],
    floor: ["#123540", "#1a4854", "#245d68"],
    seam: "#0d2933",
    frame: ["#133b46", "#225e68", "#347f84", "#72cac0"],
    rim: "#dcfff2", rimLo: "#8cd8c8", sill: "#f2a09c",
    desk: ["#296b6e", "#358080", "#459894", "#62b8ae"],
    deskFront: "#1c4f56", deskUnder: "#0d2832",
    deskSeam: "#1f565c", deskEdge: "#f4a49e",
    shadow: "#143d46", glint: "#eafff7",
    leaf: ["#174b3e", "#297454", "#66be78"],
    pot: ["#1f526a", "#32758e", "#60acc0"],
    metal: ["#16424e", "#286874", "#6ec2c0", "#d4fff4"],
    inside: "#fcfff5",
    lid: ["#163340", "#275060", "#558c9a"],
    deck: ["#497b84", "#74a8ae", "#a8d6d8"],
    key: "#1e404d", keyGlow: "#66c8c8", pad: "#6598a0",
    mug: ["#922e42", "#d04e58", "#f27e74"], coffee: "#331710",
    wood: ["#163e4a", "#225864", "#357882"],
    books: ["#be4258", "#3576a8", "#e28c44", "#349476", "#6860b2"],
    page: ["#bce0d8", "#e8fff8"],
    cord: "#0d2a34",
    easel: ["#4e3226", "#7a5036", "#ad7b4a"],
    jar: ["#36747d", "#62a6aa", "#bceae8"], water: "#2a606a",
    tower: ["#143844", "#225462", "#3a7c88"]
  };

  function packAll(pal) {
    var out = {};
    Object.keys(pal).forEach(function (k) {
      var v = pal[k];
      out[k] = Array.isArray(v) ? v.map(function (c) { return ink(c); }) : ink(v);
    });
    return out;
  }
  var KB = { near: packAll(BLOCKS.near), mid: packAll(BLOCKS.mid), far: packAll(BLOCKS.far) };
  var DAY_SKY = [
    "#4288bf", "#559dce", "#6db1dc", "#89c5e5", "#9dd4eb",
    "#b2e0ef", "#c5e7ee", "#d9ece7", "#f4edd3", "#ffe4ae", "#ffd199"
  ].map(function (c) { return ink(c); });
  var KSKY = SKY.map(function (c) { return ink(c); });

  // =========================================================================
  //  4. World constants
  // =========================================================================
  var ROOM = { floor: 1.56, ceil: -1.52, back: 3.9, left: -2.9, right: 2.5, thick: 0.34 };
  var WIN = { x0: -2.1, x1: 2.15, y0: -1.36, y1: 1.48 };
  var DESK = { y: 0.50, t: 0.058, z0: 1.24, z1: 2.08, x0: -1.15, x1: 1.28 };
  var LAP = { hw: 0.215, deck: 0.27, lid: 0.265, t: 0.018 };
  var STREET = 24;
  var PORCH = 0.95;
  var SLACK = 10;

  // =========================================================================
  //  Main factory
  // =========================================================================
  window.createPixelRoom = function (canvas, opts) {
    var g = canvas.getContext("2d");
    var wrap = canvas.parentNode;
    var W = 0, H = 0, sized = "";
    var L = null;
    var P = LAMP_OFF, K = packAll(LAMP_OFF), dark = true;
    var cam = { cx: 0, cy: 0, f: 1 };
    var skyArt, farArt, midArt, nearArt, porchArt, roomArt;
    var blinks = [], beacons = [], stars = [], bulbs = [], signs = [];
    var parallax = 0;

    var rnd = opts.seededRandom(12.9898, 78.233);
    var seed = 0;
    function r() { return rnd(++seed); }
    function between(a, b) { return a + r() * (b - a); }
    function pick(list) { return list[Math.floor(r() * list.length)]; }
    function hash(a, b, c) { return rnd(a * 3.17 + b * 41.3 + c * 7.91 + 0.5); }

    // =======================================================================
    //  Camera & 3D Primitives
    // =======================================================================
    function pr(x, y, z) {
      if (z < 0.05) z = 0.05;
      return [cam.cx + cam.f * x / z, cam.cy + cam.f * y / z];
    }
    function pr3(p) { return pr(p[0], p[1], p[2]); }
    function atZ(sx, sy, z) { return [(sx + 0.5 - cam.cx) * z / cam.f, (sy + 0.5 - cam.cy) * z / cam.f]; }
    function atY(sx, sy, y) {
      var dy = (sy + 0.5 - cam.cy);
      var z = cam.f * y / (Math.abs(dy) < 1e-4 ? 1e-4 : dy);
      return [(sx + 0.5 - cam.cx) * z / cam.f, z];
    }
    function atX(sx, sy, x) {
      var dx = (sx + 0.5 - cam.cx);
      var z = cam.f * x / (Math.abs(dx) < 1e-4 ? 1e-4 : dx);
      return [(sy + 0.5 - cam.cy) * z / cam.f, z];
    }
    function px(z) { return cam.f / z; }

    //  Perspective-correct UV sampler for ANY 3D quad [p0, p1, p2, p3]
    //  where U = p1 - p0 (horizontal 0..1) and V = p3 - p0 (vertical 0..1).
    function makeUV(p0, p1, p3, shader) {
      var U = vsub(p1, p0), V = vsub(p3, p0);
      var N = vcross(U, V);
      var dON = vdot(p0, N);
      var invU = 1 / (vdot(U, U) || 1e-9);
      var invV = 1 / (vdot(V, V) || 1e-9);
      return function (sx, sy) {
        var dx = (sx + 0.5 - cam.cx) / cam.f;
        var dy = (sy + 0.5 - cam.cy) / cam.f;
        var denom = dx * N[0] + dy * N[1] + N[2];
        if (Math.abs(denom) < 1e-7) return 0;
        var t = dON / denom;
        var rx = t * dx - p0[0], ry = t * dy - p0[1], rz = t - p0[2];
        var u = (rx * U[0] + ry * U[1] + rz * U[2]) * invU;
        var v = (rx * V[0] + ry * V[1] + rz * V[2]) * invV;
        return shader(u, v, sx, sy, t);
      };
    }

    //  Draw a single 3D quad with perspective-correct UV shader & optional outline
    function quad3(s, p0, p1, p2, p3, paint, outlineCol) {
      var pts = [pr3(p0), pr3(p1), pr3(p2), pr3(p3)];
      var fn = typeof paint === "function" ? makeUV(p0, p1, p3, paint) : paint;
      poly(s, pts, fn);
      if (outlineCol) outlinePoly(s, pts, outlineCol);
      return pts;
    }

    //  Oriented 3D Box (`obox`):
    //  Center (cx, cy, cz), half-sizes (hx, hy, hz), yaw (around Y), pitch (around X).
    //  Automatically performs backface culling, renders perspective-correct faces,
    //  and strokes crisp 1px dark outlines on all silhouette & internal corner edges.
    //  Local axes: +X right, +Y down, +Z away from viewer.
    var BOX_FACES = [
      // name, vertex indices [TL, TR, BR, BL], local outward normal
      { k: "front",  v: [0, 1, 2, 3], n: [0, 0, -1] }, // z = -hz
      { k: "back",   v: [5, 4, 7, 6], n: [0, 0,  1] }, // z = +hz
      { k: "left",   v: [4, 0, 3, 7], n: [-1, 0, 0] }, // x = -hx
      { k: "right",  v: [1, 5, 6, 2], n: [1, 0,  0] }, // x = +hx
      { k: "top",    v: [4, 5, 1, 0], n: [0, -1, 0] }, // y = -hy
      { k: "bottom", v: [3, 2, 6, 7], n: [0,  1, 0] }  // y = +hy
    ];

    function obox(s, o) {
      var cx = o.cx, cy = o.cy, cz = o.cz;
      var hx = o.hx, hy = o.hy, hz = o.hz;
      var yaw = o.yaw || 0, pitch = o.pitch || 0;
      var cyw = Math.cos(yaw), syw = Math.sin(yaw);
      var cpi = Math.cos(pitch), spi = Math.sin(pitch);

      // Local-to-world transform: pitch around X, then yaw around Y
      function xf(x, y, z) {
        var y1 = y * cpi - z * spi, z1 = y * spi + z * cpi;
        return [cx + x * cyw + z1 * syw, cy + y1, cz - x * syw + z1 * cyw];
      }
      function xfn(x, y, z) {
        var y1 = y * cpi - z * spi, z1 = y * spi + z * cpi;
        return [x * cyw + z1 * syw, y1, -x * syw + z1 * cyw];
      }

      var verts = [
        xf(-hx, -hy, -hz), xf(hx, -hy, -hz), xf(hx, hy, -hz), xf(-hx, hy, -hz),
        xf(-hx, -hy,  hz), xf(hx, -hy,  hz), xf(hx, hy,  hz), xf(-hx, hy,  hz)
      ];
      var sverts = verts.map(pr3);
      var vis = [], edges = {}, i;

      for (i = 0; i < BOX_FACES.length; i++) {
        var bf = BOX_FACES[i];
        var p0 = verts[bf.v[0]], n = xfn(bf.n[0], bf.n[1], bf.n[2]);
        // Visible if outward normal faces the eye at (0,0,0) -> dot(p0, n) < 0
        if (vdot(p0, n) >= -1e-5) continue;
        var paint = o.faces[bf.k];
        if (paint === undefined && o.faceFn) paint = o.faceFn(bf.k, n, verts[bf.v[0]], verts[bf.v[1]], verts[bf.v[3]]);
        if (!paint) continue;
        vis.push({ k: bf.k, v: bf.v, n: n, paint: paint });
        for (var e = 0; e < 4; e++) {
          var a = bf.v[e], b = bf.v[(e + 1) & 3];
          var ek = a < b ? a + "_" + b : b + "_" + a;
          edges[ek] = (edges[ek] || 0) + 1;
        }
      }

      // Fill visible faces (convex box faces never overlap on screen)
      for (i = 0; i < vis.length; i++) {
        var f = vis[i];
        var pts = [sverts[f.v[0]], sverts[f.v[1]], sverts[f.v[2]], sverts[f.v[3]]];
        var shader = typeof f.paint === "function"
          ? makeUV(verts[f.v[0]], verts[f.v[1]], verts[f.v[3]], f.paint)
          : f.paint;
        poly(s, pts, shader);
      }

      // Crisp 1px outlines: silhouette (count===1) and internal creases (count===2)
      if (o.outline || o.crease) {
        var outC = o.outline || o.crease;
        var crC = o.crease || o.outline;
        var keys = Object.keys(edges);
        for (i = 0; i < keys.length; i++) {
          var parts = keys[i].split("_"), va = sverts[+parts[0]], vb = sverts[+parts[1]];
          var col = edges[keys[i]] === 1 ? outC : crC;
          if (col) line(s, va[0], va[1], vb[0], vb[1], col);
        }
      }
      return { verts: verts, sverts: sverts, vis: vis };
    }

    //  Convenience wrapper for axis-aligned box with optional 1px outlines
    function abox(s, x0, y0, z0, x1, y1, z1, faces, outline, crease) {
      return obox(s, {
        cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, cz: (z0 + z1) / 2,
        hx: (x1 - x0) / 2, hy: (y1 - y0) / 2, hz: (z1 - z0) / 2,
        faces: faces, outline: outline, crease: crease
      });
    }

    //  Cel-shaded vertical 3D cylinder with crisp 1px dark outlines & rim highlight
    function cylinder(s, x, z, rad, y0, y1, ramp, lip, outlineCol, rimSide) {
      var t = pr(x, y0, z), b = pr(x, y1, z), rx = rad * px(z);
      var ryT = Math.max(1.2, (pr(x, y0, z - rad)[1] - pr(x, y0, z + rad)[1]) / 2);
      var ryB = Math.max(1.2, (pr(x, y1, z - rad)[1] - pr(x, y1, z + rad)[1]) / 2);
      var rs = rimSide === undefined ? 1 : rimSide; // +1 = lit on right, -1 = lit on left
      var body = function (sx, sy) {
        var u = ((sx + 0.5 - t[0]) / rx) * rs;
        if (u > 0.68) return rimAt(sx, sy) || ramp[2];
        if (u > 0.18) return ramp[2];
        if (u > -0.35) return cel(ramp, 0.52 + u * 0.25, sx, sy, 0.25);
        return ramp[0];
      };
      oval(s, b[0], b[1], rx, ryB, body);
      poly(s, [[t[0] - rx, t[1]], [t[0] + rx, t[1]], [b[0] + rx, b[1]], [b[0] - rx, b[1]]], body);
      oval(s, t[0], t[1], rx, ryT, lip || ramp[2]);
      if (outlineCol) {
        line(s, t[0] - rx, t[1], b[0] - rx, b[1], outlineCol);
        line(s, t[0] + rx, t[1], b[0] + rx, b[1], outlineCol);
        ovalRing(s, b[0], b[1], rx, ryB, outlineCol, 1);
        ovalRing(s, t[0], t[1], rx, ryT, outlineCol, 0);
      }
      return { x: t[0], y: t[1], rx: rx, ry: ryT, by: b[1], ryB: ryB };
    }

    // =======================================================================
    //  Layout (frames the hero card on desktop and stacks cleanly on mobile)
    // =======================================================================
    function layout() {
      var wide = W >= 240;
      cam.f = wide ? H * 1.04 : Math.min(H * 0.78, W * 1.55);
      // Slight off-center vanishing point on desktop creates natural 3D asymmetry
      cam.cx = W * (wide ? 0.45 : 0.50);
      cam.cy = H * (wide ? 0.40 : 0.48);

      var span = wide ? [0.165, 0.875] : [-0.04, 1.04];
      WIN.x0 = (W * span[0] - cam.cx) * ROOM.back / cam.f;
      WIN.x1 = (W * span[1] - cam.cx) * ROOM.back / cam.f;
      ROOM.left = WIN.x0 - (wide ? 0.72 : 0.4);
      ROOM.right = WIN.x1 + (wide ? 0.56 : 0.4);

      if (wide) {
        DESK.x0 = (W * 0.06 - cam.cx) * DESK.z0 / cam.f;
        DESK.x1 = (W * 0.94 - cam.cx) * DESK.z0 / cam.f;
      } else {
        DESK.x0 = (-W * 0.62) * DESK.z0 / cam.f;
        DESK.x1 = (W * 0.62) * DESK.z0 / cam.f;
      }
      var ww = WIN.x1 - WIN.x0;

      // Laptop sits in the right third on desktop, centered below card on mobile
      var lz = wide ? 1.62 : 1.54;
      var lx = ((wide ? W * 0.72 : W * 0.48) - cam.cx) * lz / cam.f;
      var l = {
        wide: wide,
        lap: { x: lx, z: lz, yaw: wide ? -0.12 : 0 },
        mug: { x: lx - (wide ? 0.35 : 0.27), z: lz - 0.11 },
        lamp: { x: lx + (wide ? 0.34 : 0.35), z: lz + 0.19 },
        books: { x: DESK.x0 + 0.29, z: 1.72 },
        plant: { x: DESK.x0 + 0.13, z: 1.92 },
        note: { x: DESK.x0 + 0.55, z: 1.46 },
        posts: wide ? [WIN.x0 + ww * 0.34, WIN.x0 + ww * 0.69] : [WIN.x0 + ww * 0.18, WIN.x0 + ww * 0.82]
      };

      // Compute exact 3D corners of the tilted & angled laptop screen
      var lapGeom = computeLaptopScreen(l.lap);
      l.screenPts = lapGeom.pts;       // 4 screen-space corners [TL, TR, BR, BL]
      l.screenQuad = lapGeom.quad3;    // 4 3D world corners
      l.screenBox = lapGeom.box;       // bounding box {x, y, w, h}

      var g0 = pr(WIN.x0, WIN.y0, ROOM.back + ROOM.thick), g1 = pr(WIN.x1, WIN.y1, ROOM.back + ROOM.thick);
      l.glass = { x0: g0[0], y0: g0[1], x1: g1[0], y1: g1[1] };
      l.signsAt = wide ? Math.min(W * 0.71, g1[0] - 46) : W * 0.56;
      l.towerAt = wide ? l.signsAt - 34 : W * 0.68;
      l.head = pr(l.lamp.x - 0.24, DESK.y - 0.38, l.lamp.z - 0.12);
      return l;
    }

    function computeLaptopScreen(lap) {
      var yaw = lap.yaw, cyw = Math.cos(yaw), syw = Math.sin(yaw);
      var tilt = 0.18; // lid leans back ~10 deg for unmistakable 3D angle
      var ct = Math.cos(tilt), st = Math.sin(tilt);
      var baseY = DESK.y - LAP.t;
      var hw = LAP.hw - 0.018;
      var padBot = 0.022, padTop = 0.016;
      // Hinge runs along the back of the deck at local z = +LAP.deck * 0.5
      var hz = LAP.deck * 0.5;
      function lidPt(lx, hUp) {
        var ly = -hUp * ct, lz = hz + hUp * st;
        return [lap.x + lx * cyw + lz * syw, baseY + ly, lap.z - lx * syw + lz * cyw];
      }
      var p0 = lidPt(-hw, LAP.lid - padTop);
      var p1 = lidPt( hw, LAP.lid - padTop);
      var p2 = lidPt( hw, padBot);
      var p3 = lidPt(-hw, padBot);
      var pts = [pr3(p0), pr3(p1), pr3(p2), pr3(p3)];
      var minX = Math.floor(Math.min(pts[0][0], pts[3][0]));
      var maxX = Math.ceil(Math.max(pts[1][0], pts[2][0]));
      var minY = Math.floor(Math.min(pts[0][1], pts[1][1]));
      var maxY = Math.ceil(Math.max(pts[2][1], pts[3][1]));
      return {
        quad3: [p0, p1, p2, p3],
        pts: pts,
        box: { x: minX, y: minY, w: Math.max(1, maxX - minX), h: Math.max(1, maxY - minY) }
      };
    }

    function source() {
      var s = L.screenBox;
      if (dark) return { x: s.x + s.w / 2, y: s.y + s.h / 2, reach: W * 0.45 };
      return { x: L.head[0], y: L.head[1] + 8, reach: W * 0.70 };
    }
    function rimAt(x, y) {
      var s = source(), dx = (x - s.x) / s.reach, dy = (y - s.y) / (s.reach * 0.72), d = Math.sqrt(dx * dx + dy * dy);
      return d < 0.85 ? K.rim : d < 1.15 ? K.rimLo : 0;
    }

    // =======================================================================
    //  5. City & Balcony (true 2-point perspective rotated architecture)
    // =======================================================================
    var SUN_DIR = vnorm([-0.78, -0.22, -0.58]); // warm dusk glow from left-horizon

    function bakeExterior() {
      seed = 4;
      blinks = []; beacons = []; stars = []; signs = [];
      skyArt = sheet(W, H);
      farArt = sheet(W, H + SLACK);
      midArt = sheet(W, H + SLACK);
      nearArt = sheet(W, H + SLACK);
      porchArt = sheet(W, H);

      sky(skyArt);
      seed = 12000; // Keep the landscape fixed when daylight hides the stars.
      coast(farArt, midArt);
      track(midArt);
      if (L.wide) tree(nearArt);
      porch(porchArt);
      [skyArt, farArt, midArt, nearArt, porchArt].forEach(flush);
    }

    // ---- Sky: smooth flat bands with crisp 2px dither transitions (sample.png style)
    function sky(s) {
      var palette = dark ? KSKY : DAY_SKY;
      var y0 = L.glass.y0 - 4, y1 = seaLevel(), n = palette.length - 1, x, y;
      for (y = 0; y < s.h; y++) {
        var k = clamp((y - y0) / (y1 - y0), 0, 1) * n, step = Math.floor(k);
        var seam = clamp((k - step - 0.82) / 0.18, 0, 1);
        for (x = 0; x < s.w; x++) s.px[y * s.w + x] = palette[Math.min(n, step + (seam > bayer(x, y) ? 1 : 0))];
      }
      // Broken banks of violet clouds with a peach lower rim.
      for (var bank = 0; bank < 6; bank++) {
        var left = L.glass.x0 + (L.glass.x1 - L.glass.x0) * (bank - 0.3) / 6;
        var base = y0 + (y1 - y0) * (0.32 + hash(bank, 5, 2) * 0.23);
        for (var part = 0; part < 6; part++) {
          var height = 1 + Math.round(hash(bank, part, 3) * 4);
          var start = left + part * 6;
          rect(s, start, base - height, 9, height, palette[3]);
          rect(s, start, base, 3 + height, 1, palette[7]);
        }
      }
      // Subtle horizontal cloud wisps in next band's colour
      for (var c = 0; c < Math.round(W / 24); c++) {
        var u = 0.28 + r() * 0.62, cy = Math.round(y0 + u * (y1 - y0) * 0.92);
        var col = palette[Math.min(n, Math.round(u * n) + 1)], cx = between(-20, W), len = between(16, 48);
        rect(s, cx, cy, len, 1, col);
        if (r() > 0.45) rect(s, cx + between(4, 10), cy + 1, len - between(8, 16), 1, col);
      }
      var gw = L.glass.x1 - L.glass.x0, gh = cam.cy - L.glass.y0;
      drawSunOrMoon(s, L.glass.x0 + gw * (L.wide ? 0.83 : 0.42), L.glass.y0 + gh * (L.wide ? 0.18 : 0.24));
      if (!dark) return;
      for (var i = 0; i < Math.round(gw * gh / 650); i++) {
        var st = {
          x: Math.floor(L.glass.x0 + r() * gw),
          y: Math.floor(L.glass.y0 + Math.pow(r(), 1.65) * gh * 0.72),
          p: r() * 6.28, v: 0.4 + r() * 1.4, big: r() > 0.86
        };
        dot(s, st.x, st.y, ink(r() > 0.55 ? CITY.star[0] : CITY.star[1]));
        if (st.big || r() > 0.62) stars.push(st);
      }
    }

    function drawSunOrMoon(s, x, y) {
      var R = L.wide ? 6 : 4.6, halo = ink(dark ? CITY.halo : "#ffe4a0");
      var lit = ink(dark ? CITY.moon[0] : "#fffbd5"), edge = ink(dark ? CITY.moon[1] : "#ffca60");
      for (var j = -10; j <= 10; j++) {
        for (var i = -10; i <= 10; i++) {
          var d = Math.sqrt(i * i + j * j);
          if (d > R + 1 && 0.36 - (d - R) / 14 > bayer(x + i, y + j)) dot(s, x + i, y + j, halo);
        }
      }
      for (j = -6; j <= 6; j++) {
        for (i = -6; i <= 6; i++) {
          var a = i * i + j * j, b = (i - 2.9) * (i - 2.9) + (j + 1.1) * (j + 1.1);
          if (a <= R * R && (!dark || b > (R - 0.5) * (R - 0.5))) {
            dot(s, x + i, y + j, a > (R - 1.1) * (R - 1.1) ? edge : lit);
          }
        }
      }
    }

    // ---- City layout: 3 depth tiers of rotated 2-point-perspective towers
    function streets() {
      var out = [], gl = L.glass;
      function row(kind, z0, z1, w0, w1, h0, h1, gap, yawMin, yawMax) {
        var z = (z0 + z1) / 2;
        var xa = (gl.x0 - 46 - cam.cx) * z / cam.f, xb = (gl.x1 + 46 - cam.cx) * z / cam.f;
        for (var x = xa; x < xb;) {
          var bw = between(w0, w1), bd = bw * between(0.75, 1.35);
          var cz = between(z0, z1);
          // Rotate every building 18..34 deg so both sunlit and shaded faces show boldly!
          var sign = r() > 0.32 ? 1 : -1;
          var yaw = sign * between(yawMin, yawMax);
          out.push({ kind: kind, cx: x + bw / 2, cz: cz, w: bw, d: bd, h: between(h0, h1), yaw: yaw });
          x += bw + (r() < gap ? between(2, bw * 0.6) : between(0.6, 2.2));
        }
      }
      row("far", 225, 385, 18, 42, 24, 62, 0.22, 0.25, 0.52);
      row("mid", 88, 152, 11, 22, 18, 36, 0.32, 0.28, 0.55);

      // Stepped landmark skyscraper, angled in 2-point perspective, rising cleanly into the sky
      var lx = (L.towerAt - cam.cx) * 128 / cam.f;
      var top = L.glass.y0 + 10, low = cam.cy - 2;
      function tall(rowY, z) { return STREET - (rowY - cam.cy) * z / cam.f; }
      [[9.0, 0.90], [7.0, 0.68], [5.0, 0.48], [3.0, 0.30]].forEach(function (t, i) {
        out.push({
          kind: "mid", tower: true, tier: i,
          cx: lx, cz: 128, w: t[0] * 1.9, d: t[0] * 1.6,
          h: tall(top + (low - top) * t[1], 128), yaw: 0.38
        });
      });
      out.push({
        kind: "mid", spire: true, cx: lx, cz: 128,
        h: tall(top + (low - top) * 0.08, 128),
        foot: tall(top + (low - top) * 0.30, 128)
      });

      // Near landmark block carrying the JAZZ blade sign and CAFE rooftop board
      var mz = 36, mx = (L.signsAt - cam.cx) * mz / cam.f;
      var roofRow = L.glass.y0 + (cam.cy - L.glass.y0) * (L.wide ? 0.50 : 0.46);
      out.push({
        kind: "near", mark: true,
        cx: mx + 3.6, cz: mz + 5, w: 8.6, d: 10.5,
        h: STREET - (roofRow - cam.cy) * mz / cam.f, yaw: 0.30
      });

      // Near street blocks (keep center canyon open to view mid-city & train)
      var nz = 34, xa = (gl.x0 - 38 - cam.cx) * nz / cam.f, xb = (gl.x1 + 38 - cam.cx) * nz / cam.f;
      for (var x = xa; x < xb;) {
        var bw = between(8.5, 15.0), bd = bw * between(0.85, 1.3), cz = between(30, 42);
        var cx = x + bw / 2;
        var clearMark = cx + bw * 0.6 < mx - 2.5 || cx - bw * 0.6 > mx + 9.2;
        if (clearMark && Math.abs(cx) > 4.6) {
          var isVending = cx > 0 && r() > 0.55;
          out.push({
            kind: "near", cx: cx, cz: cz, w: bw, d: bd,
            h: between(16, 29), yaw: cx < 0 ? between(0.24, 0.48) : -between(0.22, 0.44),
            glowShop: isVending
          });
        }
        x += bw + between(2.8, 6.5);
      }
      return out;
    }

    function drawBlock(b) {
      var s = b.kind === "far" ? farArt : b.kind === "mid" ? midArt : nearArt;
      var k = KB[b.kind];
      if (b.spire) {
        var tip = pr(b.cx, STREET - b.h, b.cz), foot = pr(b.cx, STREET - b.foot, b.cz);
        line(s, tip[0], tip[1], foot[0], foot[1], ink("#6e569c"));
        beacons.push({ art: "mid", x: Math.round(tip[0]), y: Math.round(tip[1]), p: 0.2, big: true });
        return;
      }

      b.top = STREET - b.h;
      var bot = STREET + 6;
      b.id = Math.floor(r() * 997);
      b.floorH = b.tower ? 3.2 : b.kind === "near" ? between(2.6, 3.1) : between(3.0, 3.8);
      b.bay = b.tower ? 1.7 : b.kind === "near" ? between(1.4, 2.0) : between(1.8, 3.0);
      // 0: punched office, 1: horizontal louvered ribbons (sample.png coral tower), 2: tall vertical glass
      b.style = b.tower ? 1 : Math.floor(r() * 3);
      b.busy = b.tower ? 0.26 : b.kind === "far" ? between(0.06, 0.14) : b.kind === "near" ? between(0.26, 0.48) : between(0.14, 0.36);
      var tone1 = pick(LIT), tone2 = pick(LIT);
      b.lit = ink(tone1); b.lit2 = ink(tone2); b.litHex = tone1;

      var res = obox(s, {
        cx: b.cx, cy: (b.top + bot) / 2, cz: b.cz,
        hx: b.w / 2, hy: (bot - b.top) / 2, hz: b.d / 2,
        yaw: b.yaw,
        faces: {},
        faceFn: function (faceName, normal) {
          if (faceName === "top") return roofShader(b, k);
          if (faceName === "bottom") return 0;
          var sunDot = vdot(normal, SUN_DIR);
          var isSun = sunDot > 0.22;
          var isDeep = sunDot < -0.25;
          var faceW = (faceName === "front" || faceName === "back") ? b.w : b.d;
          var ramp = b.tower
            ? (isSun ? CITY.towerSun.map(function (c) { return ink(c); }) : CITY.tower.map(function (c) { return ink(c); }))
            : (isSun ? k.sun : isDeep ? k.shade : k.front);
          var glass = isSun ? k.sunGlass : k.glass;
          var rim = isSun ? k.rim : (b.tower ? ink("#ffcf87") : k.rimCool);
          return facadeShader(b, faceName, faceW, ramp, glass, rim, isSun);
        },
        outline: k.ink,
        crease: k.ink
      });

      // Sunlit roof parapet highlight on landmark tiers
      if (b.tower) {
        var sv = res.sverts;
        var hl = ink(b.tier > 1 ? "#ffcf87" : "#ffb79c");
        line(s, sv[0][0], sv[0][1] + 1, sv[1][0], sv[1][1] + 1, hl);
        line(s, sv[4][0], sv[4][1] + 1, sv[0][0], sv[0][1] + 1, hl);
        return;
      }
      if (b.mark) { signsFor(b, res); return; }
      if (b.kind !== "far") rooftop(s, b);
    }

    function roofShader(b, k) {
      return function (u, v, sx, sy) {
        if (u < 0.08 || u > 0.92 || v < 0.08 || v > 0.92) return (u < 0.08 || v > 0.92) ? k.rim : k.roof[0];
        return cel(k.roof, 0.25 + (1 - v) * 0.65, sx, sy, 0.22);
      };
    }

    var PANES = [
      [0.18, 0.82, 0.26, 0.74], // punched office
      [0.06, 0.94, 0.34, 0.68], // horizontal ribbon / louvers
      [0.26, 0.74, 0.12, 0.88]  // tall architectural windows
    ];

    function facadeShader(b, faceName, faceW, ramp, glass, rim, isSun) {
      var faceSalt = faceName === "front" ? 0 : faceName === "left" ? 311 : faceName === "right" ? 619 : 911;
      var totalH = STREET + 6 - b.top;
      return function (u, v, sx, sy, z) {
        var um = u * faceW, vm = v * totalH;
        // Parapet / roof cornice catches bright edge light
        if (vm < 0.55) return rim;
        // Occasional bright lower storefront/vending block like sample.png
        if (b.glowShop && !isSun && vm > b.h * 0.58 && vm < b.h * 0.88 && u > 0.1 && u < 0.9) {
          var row = Math.floor((vm - b.h * 0.58) / 1.6), col = Math.floor(u * 10);
          if ((vm - b.h * 0.58) % 1.6 < 0.35) return ink("#52a8d8");
          return ((col + row) & 1) ? ink("#d8fbff") : ink("#a2e6ff");
        }
        // Horizontal architectural band every few floors on tall towers
        var w = windowAt(b, faceSalt, um, vm, z, sx, sy, isSun);
        if (w) return w === 1 ? glass : w;
        // Clean flat cel shading vertically along the tower (lighter toward sky)
        return cel(ramp, clamp(1 - vm / (b.h * 1.05), 0, 1), sx, sy, 0.20);
      };
    }

    function windowAt(b, faceSalt, u, v, z, sx, sy, isSun) {
      var fl, bay, inside, wu = 0, wv = 0;
      if (px(z) * b.floorH < 3.0) {
        if ((sy & 1) || ((sx + (sy >> 1)) % 3)) return 0;
        fl = sy >> 1; bay = Math.floor(sx / 3);
        inside = true;
      } else {
        var fv = v / b.floorH, fu = u / b.bay;
        fl = Math.floor(fv); fv -= fl;
        bay = Math.floor(fu); fu -= bay;
        var box = PANES[b.style];
        inside = fu > box[0] && fu < box[1] && fv > box[2] && fv < box[3];
        wu = (fu - box[0]) / (box[1] - box[0]);
        wv = (fv - box[2]) / (box[3] - box[2]);
      }
      if (!inside) return 0;
      var h = hash(b.id + faceSalt, fl, bay);
      if (h < b.busy) {
        if (px(z) * b.floorH > 11) {
          if (b.style !== 1 && Math.abs(wu - 0.5) < 0.08) return 1;
          if (wv < 0.18 + hash(b.id, fl, bay + 4) * 0.35) return (sy & 1) ? 1 : b.lit2;
        }
        return hash(b.id + 3, fl, bay) > 0.78 ? b.lit2 : b.lit;
      }
      if (h > 0.986 && !isSun && blinks.length < 1200) {
        blinks.push({
          art: b.kind, x: sx, y: sy, c: b.litHex,
          p: hash(b.id, fl, bay + 9) * 40, v: 7 + hash(b.id, bay, fl) * 16
        });
      }
      return 1;
    }

    //  3D rooftop structures: water towers, penthouses, AC boxes, aerials (all outlined!)
    function rooftop(s, b) {
      var k = KB[b.kind], roll = r();
      var ox = b.cx + between(-b.w * 0.16, b.w * 0.16);
      var oz = b.cz + between(-b.d * 0.14, b.d * 0.14);
      if (roll > 0.56 && b.w > 7) {
        var legs = b.top - 1.9;
        [-1.0, 0, 1.0].forEach(function (dx) {
          var a = pr(ox + dx, b.top, oz), c = pr(ox + dx, legs, oz);
          line(s, a[0], a[1], c[0], c[1], k.ink);
        });
        obox(s, {
          cx: ox, cy: legs - 1.3, cz: oz, hx: 1.3, hy: 1.3, hz: 1.3, yaw: b.yaw,
          faces: { front: k.front[2], left: k.sun[1], right: k.shade[1], top: k.roof[2] },
          outline: k.ink, crease: k.ink
        });
        var cap = pr(ox, legs - 3.6, oz), l0 = pr(ox - 1.6, legs - 2.5, oz), l1 = pr(ox + 1.6, legs - 2.5, oz);
        poly(s, [cap, l1, l0], k.roof[1]);
        outlinePoly(s, [cap, l1, l0], k.ink);
        line(s, cap[0], cap[1], l0[0], l0[1], k.rim);
      } else if (roll > 0.24) {
        obox(s, {
          cx: ox, cy: b.top - 1.2, cz: oz, hx: between(1.3, 2.3), hy: 1.2, hz: between(1.2, 2.0), yaw: b.yaw,
          faces: { front: k.front[2], left: k.sun[1], right: k.shade[0], top: k.roof[2] },
          outline: k.ink, crease: k.ink
        });
      } else {
        var bottom = pr(ox, b.top, oz), tip = pr(ox, b.top - between(6, 13), oz);
        line(s, bottom[0], bottom[1], tip[0], tip[1], k.ink);
        beacons.push({ art: b.kind, x: Math.round(tip[0]), y: Math.round(tip[1]), p: r() * 2 });
      }
    }

    //  The JAZZ neon blade and CAFE rooftop board on the near landmark block
    function signsFor(b, res) {
      // Anchor the vertical JAZZ blade off the building's near-left corner, clear of the right mullion
      var corner = res.verts[0];
      var blade = pr(corner[0] - 1.4, corner[1] + 2.4, corner[2] - 0.3);
      var bx = Math.round(blade[0]), by = Math.round(blade[1]);
      if (L.wide) {
        var minX = Math.ceil(pr(L.posts[1] + 0.06, 0, ROOM.back)[0]) + 4;
        if (bx < minX) bx = minX;
      }
      // Steel mounting brackets connecting blade to the building wall
      rect(nearArt, bx + 11, by + 6, 4, 2, KB.near.ink);
      rect(nearArt, bx + 11, by + 26, 4, 2, KB.near.ink);
      // 3D extruded housing depth behind the neon sign
      rect(nearArt, bx + 11, by + 1, 2, 34, KB.near.ink);
      signs.push({ word: "JAZZ", x: bx, y: by, w: 11, h: 35, ink: "#ff66ae", edge: "#5cf5e8" });

      // Elevated CAFE rooftop board on outlined steel frame legs
      var w = 29, h = 10;
      var foot = pr(b.cx - 0.6, b.top, b.cz - b.d * 0.2);
      var x = Math.round(foot[0] - w * 0.42), y = Math.round(foot[1]) - h - 5;
      var leg = KB.near.ink;
      rect(nearArt, x + 3, y + h, 2, 6, leg);
      rect(nearArt, x + w - 5, y + h, 2, 6, leg);
      rect(nearArt, x + 3, y + h + 2, w - 6, 1, leg);
      // 3D thickness + dark outline backing
      rect(nearArt, x - 1, y - 1, w + 3, h + 3, leg);
      rect(nearArt, x + w, y + 1, 2, h, ink("#6a2c18"));
      signs.push({ word: "CAFE", x: x, y: y, w: w, h: h, across: true, ink: "#fff4d0", edge: "#ffca7a", fill: "#eb7e38" });
    }

    function seaLevel() {
      return Math.round(cam.cy - (cam.cy - L.glass.y0) * 0.28);
    }

    function coast(sea, land) {
      var horizon = seaLevel(), rail = pr(0, RAIL.y, RAIL.z)[1];
      var gl = L.glass, width = gl.x1 - gl.x0;
      var reflection = gl.x0 + width * (L.wide ? 0.83 : 0.42);
      var water = (dark
        ? ["#ee9194", "#bc789b", "#866fa0", "#526598", "#37628b", "#244e73"]
        : ["#a9e3ed", "#80d9e8", "#55c8de", "#379fc6", "#287da9", "#235a87"]).map(function (c) { return ink(c); });
      var glow = ink(dark ? "#ffdbac" : "#fffdda"), foam = ink(dark ? "#ffa899" : "#d0f9ff");
      var x, y;
      for (y = horizon; y < sea.h; y++) {
        var depth = clamp((y - horizon) / (rail - horizon), 0, 1);
        var band = Math.floor(depth * (water.length - 1));
        rect(sea, 0, y, W, 1, water[band]);
        for (x = 0; x < W; x += between(4, 15)) {
          rect(sea, x, y, between(1, 7), 1, water[Math.max(0, band - 1)]);
        }
        var spread = 3 + depth * 12;
        rect(sea, reflection - spread * r(), y, spread * between(0.3, 1.2), 1, r() < 0.5 ? glow : foam);
      }

      // Distant headlands frame the open water beneath the moon.
      var cape = ink("#745581"), forest = ink("#234859"), meadow = ink("#558765");
      var grass = ink("#a9b866"), shade = ink("#183447"), gold = ink("#ffd281");
      for (x = 0; x < W; x++) {
        var u = (x - reflection) / width;
        var ridge = Math.round(12 * Math.min(1, Math.abs(u) * 7) + 2 * Math.sin(x / 6) + Math.sin(x / 2));
        if (ridge > 4) rect(sea, x, horizon + 5 - ridge, 1, ridge - 3, cape);
        var hill = Math.round(rail - 7 + 7 * Math.cos(u * 33) + 2 * Math.sin(x / 9));
        var field = Math.round(rail + 4 + 4 * Math.sin(x / 14));
        rect(land, x, hill - r() * 2, 1, land.h, forest);
        rect(land, x, hill + 2, 1, land.h, meadow);
        rect(land, x, hill + 2, 1, between(1, 3), grass);
        rect(land, x, field, 1, land.h, shade);
        if (r() < 0.28) dot(land, x, hill + 3, gold);
        // Slender cypresses along the ridge.
        if (r() < 0.055) {
          var h = Math.round(between(5, 12));
          rect(land, x - 1, hill - h + 3, 3, h - 2, forest);
          rect(land, x, hill - h, 1, h, forest);
        }
      }
    }

    //  Elevated concrete train viaduct with outlined piers & sunlit top edge
    var RAIL = { z: 58, y: 1.3 };
    function track(s) {
      var a = pr(-200, RAIL.y, RAIL.z), deck = Math.max(3, Math.round(px(RAIL.z) * 0.85));
      var inkc = KB.mid.ink;
      rect(s, 0, a[1] - 1, s.w, 1, inkc);
      rect(s, 0, a[1], s.w, 1, ink("#d9727c"));
      rect(s, 0, a[1] + 1, s.w, deck, ink("#16213c"));
      rect(s, 0, a[1] + deck + 1, s.w, 1, inkc);
      for (var x = -130; x < 130; x += 15) {
        var p = pr(x, RAIL.y, RAIL.z);
        var pw = Math.max(3, Math.round(px(RAIL.z) * 1.0));
        if (p[0] > -6 && p[0] < s.w + 6) {
          rect(s, p[0] - 1, p[1] + deck + 1, pw + 2, s.h, inkc);
          rect(s, p[0], p[1] + deck + 1, pw, s.h, ink("#182442"));
          rect(s, p[0], p[1] + deck + 1, 1, s.h, ink("#2a3d66"));
        }
      }
    }

    //  Feathery pixel-art sakura/foliage bough at top-left of window (sample.png style!)
    function tree(s) {
      var ox = Math.round(L.glass.x0) - 2, oy = Math.round(L.glass.y0) - 2;
      var w = Math.round((L.glass.x1 - L.glass.x0) * 0.25), h = Math.round((cam.cy - L.glass.y0) * 0.72);
      var x0 = w, y0 = -4, x1 = -4, y1 = h;
      var len = Math.sqrt((x1 - x0) * (x1 - x0) + (y1 - y0) * (y1 - y0));
      var nx = -(y1 - y0) / len, ny = (x1 - x0) / len;
      if (nx + ny < 0) { nx = -nx; ny = -ny; }
      var leaf = CITY.leaf.map(function (c) { return ink(c); });
      var bloom = CITY.bloom.map(function (c) { return ink(c); });
      var outC = ink(CITY.ink);

      // Dark woody bough & twig forks
      line(s, ox - 2, oy + h * 0.86, ox + w * 0.58, oy + h * 0.24, outC, 3);
      line(s, ox + w * 0.22, oy + h * 0.56, ox + w * 0.56, oy + h * 0.48, outC, 2);

      // Two-pass organic pixel foliage: build mask first, then crisp 1px dark outline + sunlit coral tips!
      var mask = new Uint8Array((w + 6) * (h + 6));
      var sunv = new Float32Array((w + 6) * (h + 6));
      var mw = w + 6, mh = h + 6;
      for (var y = 0; y < mh; y++) {
        for (var x = 0; x < mw; x++) {
          var side = (x - x0) * nx + (y - y0) * ny;
          var u = clamp(((x - x0) * (x1 - x0) + (y - y0) * (y1 - y0)) / (len * len), 0, 1);
          var thick = 8.5 + 6.5 * Math.sin(u * 3.14) - u * 2.5;
          var cl = rnd(Math.floor(x / 3) * 17.3 + Math.floor(y / 3) * 91.7 + 401);
          var fl = rnd(x * 7.1 + y * 33.9 + 977);
          var v = 1 - Math.abs(side) / thick + (cl - 0.5) * 0.88 + (fl - 0.5) * 0.38;
          if (v >= 0.30) {
            mask[y * mw + x] = 1;
            sunv[y * mw + x] = side / thick + (fl - 0.5) * 0.55;
          }
        }
      }
      // Subtle outline on bottom/left edges of foliage silhouette, crisp sunlit coral on top/right!
      for (y = 1; y < mh - 1; y++) {
        for (x = 1; x < mw - 1; x++) {
          var idx = y * mw + x;
          if (mask[idx]) {
            var sv = sunv[idx];
            var col = sv > 0.30
              ? bloom[sv > 0.72 ? 2 : sv > 0.48 ? 1 : 0]
              : leaf[clamp(Math.floor((sv + 0.8) * 1.4 + bayer(x, y) * 0.5), 0, 2)];
            dot(s, ox + x, oy + y, col);
          } else if (mask[idx - 1] || mask[idx - mw]) {
            dot(s, ox + x, oy + y, outC);
          }
        }
      }
    }

    //  Chunky 3D balcony just outside the glass: receding tiled deck, sturdy
    //  outlined railing bars, beveled top handrail, and exterior utility boxes.
    function porch(s) {
      var z0 = ROOM.back + ROOM.thick, z1 = z0 + PORCH;
      var y = ROOM.floor, top = y - 0.94;
      var tiles = CITY.porch.map(function (c) { return ink(c); });
      var inkc = ink(CITY.ink);

      // Tiled balcony floor
      poly(s, [pr(WIN.x0 - 1.2, y, z1), pr(WIN.x1 + 1.2, y, z1), pr(WIN.x1 + 1.2, y, z0), pr(WIN.x0 - 1.2, y, z0)], function (sx, sy) {
        var p = atY(sx, sy, y), fu = p[0] / 0.48 - Math.floor(p[0] / 0.48), fz = (p[1] - z0) / 0.48;
        if (fu < 0.09 || fz - Math.floor(fz) < 0.11) return inkc;
        return cel(tiles, 0.25 + (p[1] - z0) / PORCH * 0.65, sx, sy, 0.2);
      });

      // Vertical balusters (chunky 2px bars with dark shadow + midtone edge)
      var rail = ink(CITY.rail), mid = ink(CITY.railMid), rimc = ink(CITY.railTop);
      for (var x = WIN.x0 - 1.0; x < WIN.x1 + 1.0; x += 0.18) {
        var a = pr(x, top, z1), b = pr(x, y, z1);
        rect(s, a[0], a[1], 2, b[1] - a[1], rail);
        rect(s, a[0], a[1], 1, b[1] - a[1], mid);
      }
      // Heavy structural posts
      for (x = WIN.x0 - 0.1; x < WIN.x1 + 1.0; x += 1.45) {
        var pa = pr(x, top - 0.04, z1), pb = pr(x, y, z1);
        rect(s, pa[0] - 1, pa[1], 4, pb[1] - pa[1], rail);
        rect(s, pa[0], pa[1], 2, pb[1] - pa[1], mid);
        rect(s, pa[0], pa[1], 2, 1, rimc);
      }
      // Lower rail
      var b0 = pr(WIN.x0 - 1.2, y - 0.10, z1), b1 = pr(WIN.x1 + 1.2, y - 0.10, z1);
      rect(s, b0[0], b0[1], b1[0] - b0[0], 3, rail);
      rect(s, b0[0], b0[1], b1[0] - b0[0], 1, mid);

      // Chunky 3D top handrail (dark outline + warm sunset top edge + midtone front)
      var t0 = pr(WIN.x0 - 1.2, top - 0.05, z1), t1 = pr(WIN.x1 + 1.2, top + 0.04, z1);
      var th = Math.max(4, Math.round(t1[1] - t0[1]));
      rect(s, t0[0], t0[1] - 1, t1[0] - t0[0], th + 2, inkc);
      rect(s, t0[0], t0[1], t1[0] - t0[0], 1, rimc);
      rect(s, t0[0], t0[1] + 1, t1[0] - t0[0], th - 2, mid);
      rect(s, t0[0], t0[1] + th - 1, t1[0] - t0[0], 1, rail);

      // Exterior utility boxes & vertical conduit pipes tucked neatly at far-right exterior wall
      if (L.wide) {
        var ex = WIN.x1 + 0.16, ez = z0 + 0.26;
        var pTop = pr(ex - 0.08, WIN.y0, ez), pBot = pr(ex - 0.08, y, ez);
        line(s, pTop[0], pTop[1], pBot[0], pBot[1], inkc, 3);
        line(s, pTop[0], pTop[1], pBot[0], pBot[1], ink("#397882"), 1);
        obox(s, {
          cx: ex - 0.08, cy: -0.92, cz: ez, hx: 0.09, hy: 0.16, hz: 0.11, yaw: -0.10,
          faces: { front: ink("#285264"), left: ink("#58a8a8"), top: ink("#7cd2c6"), bottom: ink("#122a38") },
          outline: inkc, crease: inkc
        });
        obox(s, {
          cx: ex - 0.06, cy: -0.34, cz: ez + 0.04, hx: 0.12, hy: 0.13, hz: 0.12, yaw: -0.10,
          faces: {
            front: function (u, v, sx, sy) {
              return (v > 0.2 && v < 0.8 && (sy & 1)) ? ink("#0d2230") : ink("#346e7a");
            },
            left: ink("#6cc2ba"), top: ink("#9ae6d8"), bottom: ink("#14303d")
          },
          outline: inkc, crease: inkc
        });
      }
    }

    // =======================================================================
    //  6. Room & 3D Furniture
    // =======================================================================
    function bakeRoom() {
      seed = 900;
      bulbs = [];
      roomArt = sheet(W, H);
      var s = roomArt;

      shell(s);
      windowWall(s);
      fairyLights();
      if (L.wide) {
        ivy(s, L.glass.x0, 1);
        ivy(s, L.glass.x1, -1);
      }

      if (L.wide) {
        leftWallFrame(s);
        shelf(s);
        painting(s);
      }
      hangingPlant(s, L.wide ? -0.18 : -0.45, 3.05, -0.92, 3);
      if (L.wide) hangingPlant(s, 0.42, 3.18, -0.98, 2);

      if (L.wide) easel(s);

      // Under-desk 3D furniture & floor props (behind/under the freestanding desk)
      if (L.wide) underDeskProps(s);

      // Freestanding 3D desk with thick beveled tabletop, legs, and cross-brace
      desk(s);

      // 3D Desk props (painter's order: back to front)
      if (L.wide) plant(s);
      lamp(s);
      if (L.wide) { bookPile(s); paints(s); notebook(s); brushJar(s); }
      laptop(s);
      mug(s);

      // Targeted cel-stepped directional light cone (clean, never muddy!)
      directionalLight(s);
      if (!dark) bulbOn(s);
      flush(s);
    }

    // ---- Room Shell: clean cel-shaded walls, ceiling beams, recessed floor planks
    function shell(s) {
      var B = ROOM.back, n = 0.16, l = ROOM.left, rt = ROOM.right, c = ROOM.ceil, f = ROOM.floor;
      var bl = pr(l, f, B), br = pr(rt, f, B), tl = pr(l, c, B), tr = pr(rt, c, B);

      // Back wall: crisp flat cel-shaded teal with subtle corner darkening
      poly(s, [tl, tr, br, bl], function (sx, sy) {
        var p = atZ(sx, sy, B);
        if (p[1] > f - 0.10) return K.wall[0];
        var edge = Math.min(p[0] - l, rt - p[0], p[1] - c, f - p[1]);
        return cel(K.wall, 0.2 + clamp(edge / 0.65, 0, 1) * 0.75, sx, sy, 0.18);
      });

      function depthCel(ramp) {
        return function (z, sx, sy) {
          return cel(ramp, clamp((z - 1.0) / (B - 1.0), 0, 1) * 0.85, sx, sy, 0.18);
        };
      }
      var sideC = depthCel(K.side), ceilC = depthCel(K.ceil), floorC = depthCel(K.floor);

      // Left & right walls
      poly(s, [pr(l, c, n), tl, bl, pr(l, f, n)], function (sx, sy) {
        var p = atX(sx, sy, l);
        return p[0] > f - 0.10 ? K.wall[0] : sideC(p[1], sx, sy);
      });
      poly(s, [tr, pr(rt, c, n), pr(rt, f, n), br], function (sx, sy) {
        var p = atX(sx, sy, rt);
        return p[0] > f - 0.10 ? K.wall[0] : sideC(p[1], sx, sy);
      });
      // Ceiling & floor
      poly(s, [pr(l, c, n), pr(rt, c, n), tr, tl], function (sx, sy) { return ceilC(atY(sx, sy, c)[1], sx, sy); });
      poly(s, [bl, br, pr(rt, f, n), pr(l, f, n)], function (sx, sy) { return floorC(atY(sx, sy, f)[1], sx, sy); });

      // Crisp perspective seams: floor planks, ceiling beams, wall corner ink lines
      var x, z;
      for (x = l + 0.34; x < rt; x += 0.34) {
        var fa = pr(x, f, B), fb = pr(x, f, 0.35);
        line(s, fa[0], fa[1], fb[0], fb[1], K.seam);
      }
      for (x = l + 0.65; x < rt; x += 0.65) {
        var ca = pr(x, c, B), cb = pr(x, c, 0.35);
        line(s, ca[0], ca[1], cb[0], cb[1], K.ink);
      }
      for (z = 1.2; z < B; z += 0.85) {
        var la = pr(l, c, z), lb = pr(l, f - 0.1, z);
        line(s, la[0], la[1], lb[0], lb[1], K.seam);
        var ra = pr(rt, c, z), rb = pr(rt, f - 0.1, z);
        line(s, ra[0], ra[1], rb[0], rb[1], K.seam);
      }
      // Crisp dark room corners
      [[l, c], [rt, c], [l, f], [rt, f]].forEach(function (e) {
        var a = pr(e[0], e[1], B), b = pr(e[0], e[1], n);
        line(s, a[0], a[1], b[0], b[1], K.ink);
      });
      line(s, tl[0], tl[1], tr[0], tr[1], K.ink);
      line(s, bl[0], bl[1], br[0], br[1], K.ink);
      line(s, tl[0], tl[1], bl[0], bl[1], K.ink);
      line(s, tr[0], tr[1], br[0], br[1], K.ink);
    }

    // ---- Floor-to-ceiling picture window with chunky 3D outlined mullions
    function windowWall(s) {
      var B = ROOM.back, O = B + ROOM.thick, w = WIN, fr = K.frame;
      var i0 = pr(w.x0, w.y0, B), i1 = pr(w.x1, w.y0, B), i2 = pr(w.x1, w.y1, B), i3 = pr(w.x0, w.y1, B);
      var o0 = pr(w.x0, w.y0, O), o1 = pr(w.x1, w.y0, O), o2 = pr(w.x1, w.y1, O), o3 = pr(w.x0, w.y1, O);

      // Deep architectural reveal (4 faces around the window opening)
      poly(s, [i0, i1, o1, o0], fr[0]);                              // shadow header
      poly(s, [i0, o0, o3, i3], fr[2]);                              // left jamb catching light
      poly(s, [o1, i1, i2, o2], fr[1]);                              // right jamb
      poly(s, [i3, i2, o2, o3], function (sx, sy) {                  // floor threshold/sill
        var p = atY(sx, sy, w.y1);
        return p[1] > O - 0.08 ? K.sill : fr[1];
      });

      // Cut transparent glass opening
      poly(s, [o0, o1, o2, o3], GLASS);

      // Crisp subtle diagonal glass glint streaks (clean pixel art, like sample.png)
      var glint = ink(P.glint, dark ? 16 : 28);
      for (var k = 0; k < 3; k++) {
        var gx = o0[0] + (o1[0] - o0[0]) * (0.18 + k * 0.34);
        for (var j = 0; j < (o3[1] - o0[1]) * 0.36; j++) {
          var gy = o0[1] + (o3[1] - o0[1]) * 0.20 + j;
          rect(s, gx - (j >> 1), gy, 5, 1, glint);
          rect(s, gx - (j >> 1) + 7, gy, 2, 1, glint);
        }
      }

      // Crisp 1px dark outlines & bright inner rim on outer reveal edges
      outlinePoly(s, [i0, i1, i2, i3], K.ink);
      outlinePoly(s, [o0, o1, o2, o3], K.ink);
      line(s, i0[0], i0[1], o0[0], o0[1], K.ink);
      line(s, i1[0], i1[1], o1[0], o1[1], K.ink);
      line(s, i2[0], i2[1], o2[0], o2[1], K.ink);
      line(s, i3[0], i3[1], o3[0], o3[1], K.ink);
      // Bright mint rim on inner left jamb edge
      line(s, i0[0] + 1, i0[1] + 1, i3[0] + 1, i3[1] - 1, fr[3]);
      // Sliding-door aluminum floor track where the glass meets the floor
      line(s, o3[0], o3[1] - 1, o2[0], o2[1] - 1, fr[2]);

      // Chunky 3D vertical steel mullions (no mid-sky transom blocking the moon or CAFE sign!)
      var zf = B + 0.04;
      L.posts.forEach(function (x) {
        abox(s, x - 0.052, w.y0, zf, x + 0.052, w.y1, O, {
          front: function (u) { return u < 0.22 ? fr[3] : fr[1]; },
          left: function (u, v, sx, sy) { return rimAt(sx, sy) || fr[3]; },
          right: function (u, v, sx, sy) { return rimAt(sx, sy) || fr[2]; }
        }, K.ink, K.ink);
      });
    }

    //  Framed poster on the left wall (like sample.png top-left)
    function leftWallFrame(s) {
      var x = ROOM.left + 0.01, z0 = 2.65, z1 = 3.55, y0 = -1.24, y1 = -0.56;
      // Drop shadow on wall
      poly(s, [pr(x, y0 + 0.04, z0 + 0.04), pr(x, y0 + 0.04, z1 + 0.04), pr(x, y1 + 0.04, z1 + 0.04), pr(x, y1 + 0.04, z0 + 0.04)], K.shadow);
      // 3D wooden frame protruding slightly from the left wall
      abox(s, x, y0, z0, x + 0.04, y1, z1, {
        front: K.wood[1],
        right: function (u, v) {
          if (u < 0.09 || u > 0.91 || v < 0.10 || v > 0.90) return K.wood[2];
          // Minimalist geometric night art inside the frame
          if (v > 0.65) return K.wall[0];
          if ((u - 0.5) * (u - 0.5) + (v - 0.36) * (v - 0.36) < 0.03) return K.sill;
          return K.wall[1];
        },
        bottom: K.wood[0], top: K.wood[2]
      }, K.ink, K.ink);
    }

    // Trailing ivy at the jambs. Keep the centre clear for the skyline.
    function ivy(s, edge, dir) {
      var shade = ink("#123442"), leaf = ink(dark ? "#28716b" : "#378273");
      var rim = ink(dark ? "#66b79a" : "#9ed68d");
      for (var j = 0; j < 3; j++) {
        var x = Math.round(edge + dir * (2 + 6 * j));
        var y = Math.round(L.glass.y0) - 3;
        var length = (3 - j) * 10 + (dir > 0 ? 6 : 0);
        for (var i = 0; i < length; i++) {
          dot(s, x, y + i, shade);
          if (i % 5 !== 0) continue;
          var side = (i % 10 ? -1 : 1) * dir;
          var tip = x + side * 3;
          rect(s, tip - 2, y + i, 5, 4, shade);
          rect(s, tip - 1, y + i + 1, 3, 3, leaf);
          rect(s, tip - 1, y + i, 2, 1, rim);
          dot(s, tip + side, y + i + 4, leaf);
          x += side;
        }
      }
    }

    //  Fairy lights slung in 3D catenary arcs under the window header
    function fairyLights() {
      var z = ROOM.back - 0.06, x0 = WIN.x0 + 0.25, x1 = WIN.x1 - 0.25, spans = L.wide ? 4 : 3, step = 0.035;
      for (var sp = 0; sp < spans; sp++) {
        var a = x0 + (x1 - x0) * sp / spans, b = x0 + (x1 - x0) * (sp + 1) / spans, n = 0;
        for (var x = a; x < b; x += step, n++) {
          var u = (x - a) / (b - a), p = pr(x, WIN.y0 + 0.05 + 0.20 * 4 * u * (1 - u), z);
          bulbs.push({ x: Math.round(p[0]), y: Math.round(p[1]), lamp: n % 5 === 2, p: r() * 6.28, k: bulbs.length });
        }
      }
    }

    //  Chunky 3D bookshelf on the right wall with outlined books & cactus
    function shelf(s) {
      var x1 = ROOM.right, x0 = x1 - 0.26, y = -0.82, z0 = 2.95, z1 = 3.85, wood = K.wood;
      // Shelf cast shadow on right wall
      poly(s, [pr(x1 - 0.005, y + 0.04, z0), pr(x1 - 0.005, y + 0.04, z1), pr(x1 - 0.005, y + 0.14, z1), pr(x1 - 0.005, y + 0.14, z0)], K.shadow);
      // Books standing spine-out (far to near)
      var z = z1 - 0.05, n = 0;
      while (z > z0 + 0.16) {
        var bw = between(0.04, 0.065), bh = between(0.20, 0.30), bd = between(0.18, 0.23);
        var c = K.books[n % K.books.length];
        abox(s, x1 - bd, y - bh, z - bw, x1 - 0.02, y, z, {
          front: c,
          left: function (u, v, sx, sy) {
            return v < 0.09 ? K.page[1] : Math.abs(v - 0.30) < 0.06 ? K.page[0] : c;
          },
          top: K.page[1]
        }, K.ink, K.ink);
        z -= bw + (r() > 0.82 ? 0.03 : 0.004); n++;
      }
      // Thick 3D shelf plank
      abox(s, x0, y, z0, x1, y + 0.045, z1, {
        front: wood[2],
        left: function (u, v, sx, sy) { return rimAt(sx, sy) || wood[2]; },
        bottom: wood[0], top: wood[2]
      }, K.ink, K.ink);
      // Outlined little cactus at the near end
      var cz = z0 + 0.09;
      cylinder(s, x0 + 0.12, cz, 0.042, y - 0.075, y, K.pot, K.leaf[0], K.ink, -1);
      cylinder(s, x0 + 0.12, cz, 0.022, y - 0.175, y - 0.065, K.leaf, K.leaf[2], K.ink, -1);
    }

    //  3D framed landscape painting on the right wall with frame thickness & drop shadow
    function painting(s) {
      var x = ROOM.right, z0 = 3.05, z1 = 3.72, y0 = -0.46, y1 = -0.04;
      var sky = (dark ? ["#24224b", "#5c396b", "#a6506e", "#e47b6a"] : ["#3e6ea4", "#7daac4", "#eca886", "#f8d094"]).map(function (c) { return ink(c); });
      var hill = ink(dark ? "#322e58" : "#566892"), near = ink(dark ? "#13343d" : "#276252"), lake = ink(dark ? "#d4727c" : "#96c2dc");
      // Drop shadow on wall
      poly(s, [pr(x - 0.005, y0 + 0.04, z0 - 0.03), pr(x - 0.005, y0 + 0.04, z1 + 0.02), pr(x - 0.005, y1 + 0.05, z1 + 0.02), pr(x - 0.005, y1 + 0.05, z0 - 0.03)], K.shadow);
      abox(s, x - 0.035, y0, z0, x, y1, z1, {
        front: K.wood[2],
        bottom: K.wood[0],
        top: K.wood[2],
        left: function (u, v, sx, sy) {
          if (u < 0.08 || u > 0.92 || v < 0.10 || v > 0.90) return u < 0.08 ? (rimAt(sx, sy) || K.wood[2]) : K.wood[1];
          var su = (u - 0.08) / 0.84, sv = (v - 0.10) / 0.80;
          if (sv > 0.78 && sv < 0.88 && su > 0.18 && su < 0.78) return lake;
          if (sv > 0.62 + 0.08 * Math.sin(su * 9)) return near;
          if (sv > 0.40 + 0.20 * Math.abs(((su * 3 + 0.2) % 1) - 0.5)) return hill;
          return cel(sky, sv * 1.4, sx, sy, 0.2);
        }
      }, K.ink, K.ink);
    }

    //  Chunky outlined 3D hanging planters (straight out of sample.png!)
    function hangingPlant(s, x, z, y, vines) {
      var k = px(z), rim = pr(x, y, z), foot = pr(x, y + 0.21, z), hook = pr(x, ROOM.ceil, z);
      var rw = 0.16 * k, fw = 0.115 * k, cord = K.ink;
      line(s, hook[0], hook[1], rim[0] - rw, rim[1], cord);
      line(s, hook[0], hook[1], rim[0] + rw, rim[1], cord);
      line(s, hook[0], hook[1], rim[0], rim[1] - 0.03 * k, cord);

      // Outlined leafy crown billowing over the rim
      var leaves = [];
      for (var n = 0; n < 18; n++) {
        var u = r() * 2 - 1;
        leaves.push({
          x: rim[0] + u * rw * 1.15,
          y: rim[1] - (0.02 + r() * 0.13) * k * (1 - u * u * 0.65),
          r: between(2.2, 4.2),
          hi: r() > 0.45
        });
      }
      leaves.forEach(function (lf) { oval(s, lf.x, lf.y, lf.r + 1, lf.r * 0.8 + 1, K.ink); });
      leaves.forEach(function (lf) {
        oval(s, lf.x, lf.y, lf.r, lf.r * 0.8, lf.hi ? K.leaf[2] : K.leaf[1]);
      });

      // Faceted/cel-shaded tapered 3D pot with dark underside & crisp 1px ink outline
      var under = Math.max(1.5, Math.abs(pr(x, y + 0.21, z - 0.11)[1] - pr(x, y + 0.21, z + 0.11)[1]) / 2);
      var potPts = [[rim[0] - rw, rim[1]], [rim[0] + rw, rim[1]], [foot[0] + fw, foot[1]], [foot[0] - fw, foot[1]]];
      poly(s, potPts, function (sx, sy) {
        var u = (sx + 0.5 - rim[0]) / rw;
        if (u > 0.55) return rimAt(sx, sy) || K.pot[2];
        if (u > 0.05) return K.pot[2];
        if (u > -0.45) return K.pot[1];
        return K.pot[0];
      });
      oval(s, foot[0], foot[1], fw, under, K.pot[0]);
      // Crisp 1px outlines around pot silhouette, rim lip, and bottom curve
      line(s, rim[0] - rw, rim[1], foot[0] - fw, foot[1], K.ink);
      line(s, rim[0] + rw, rim[1], foot[0] + fw, foot[1], K.ink);
      line(s, rim[0] - rw, rim[1], rim[0] + rw, rim[1], K.ink);
      line(s, rim[0] - rw + 1, rim[1] + 1, rim[0] + rw - 1, rim[1] + 1, K.pot[2]);
      ovalRing(s, foot[0], foot[1], fw, under, K.ink, 1);

      // Trailing outlined vines
      for (n = 0; n < vines; n++) {
        var vx = rim[0] + (n % 2 ? 1 : -1) * rw * between(0.55, 0.95), len = between(0.12, 0.24) * k;
        for (var j = 0; j < len; j++) {
          var sx = Math.round(vx + Math.sin(j * 0.45 + n) * 1.3);
          var sy = Math.round(rim[1] + 2 + j);
          dot(s, sx, sy, K.ink);
          if (j % 3 === 1) {
            var lx = sx + (j % 2 ? 1 : -2);
            rect(s, lx - 1, sy - 1, 4, 3, K.ink);
            rect(s, lx, sy, 2, 1, K.leaf[j % 6 === 1 ? 2 : 1]);
          }
        }
      }
    }

    //  Paint colours (shared between easel, paint tubes, and brush tips)
    var PAINT = ["#e0566f", "#ffd27a", "#4f8fd8", "#6fe3a1", "#f08a3a"];
    function paintInk(c) { return ink(dark ? toward(c, "#0c222c", 0.24) : c); }

    //  Angled 3D studio easel in the left strip (rotated ~22 deg inward so its
    //  thick canvas stretcher edge, angled wooden tray, and 3D A-frame pop!)
    function easel(s) {
      var z = 2.65, x = (W * 0.088 - cam.cx) * z / cam.f, F = ROOM.floor, wood = K.easel;
      var yaw = 0.36; // angled ~20 deg toward the center of the room!
      var cyw = Math.cos(yaw), syw = Math.sin(yaw);
      function ep(lx, ly, lz) {
        return [x + lx * cyw + lz * syw, ly, z - lx * syw + lz * cyw];
      }

      var ledgeY = -0.02, cw = 0.25, ch = 0.56;
      var apex = pr3(ep(0, -0.84, 0.05)), backFoot = pr3(ep(0, F, 0.58));
      var fl = pr3(ep(-0.30, F, -0.10)), fr = pr3(ep(0.30, F, -0.10));
      var mastBot = pr3(ep(0, F - 0.32, 0.02)), mastTop = pr3(ep(0, -0.88, 0.04));

      // Back leg + center mast (outlined wood struts!)
      line(s, backFoot[0], backFoot[1], apex[0], apex[1], K.ink, 4);
      line(s, backFoot[0], backFoot[1], apex[0], apex[1], wood[0], 2);
      line(s, mastBot[0], mastBot[1], mastTop[0], mastTop[1], K.ink, 4);
      line(s, mastBot[0], mastBot[1], mastTop[0], mastTop[1], wood[1], 2);
      line(s, mastBot[0] + 1, mastBot[1], mastTop[0] + 1, mastTop[1], K.sill, 1);

      // Front A-frame legs with crisp dark outlines & lit edges
      [fl, fr].forEach(function (fpt, idx) {
        line(s, fpt[0], fpt[1], apex[0], apex[1], K.ink, 4);
        line(s, fpt[0], fpt[1], apex[0], apex[1], wood[1], 2);
        line(s, fpt[0] + (idx ? 1 : 0), fpt[1], apex[0] + (idx ? 1 : 0), apex[1], idx ? K.sill : wood[2], 1);
      });

      // Angled 3D canvas with visible thick side stretcher & Michele's half-painted cityscape!
      var sky = ["#24224b", "#4b3263", "#86456d", "#c45f6c", "#dc736a", "#f4a27c"].map(paintInk);
      var sun = paintInk("#ffe0a4"), blockInk = paintInk("#152240"), lit = paintInk("#ffe6a6");
      var linen = [paintInk("#bcb6a0"), paintInk("#e6e0ca")], pencil = paintInk("#767064"), edge = paintInk("#a69e88");

      obox(s, {
        cx: x - 0.02, cy: ledgeY - ch / 2, cz: z - 0.04,
        hx: cw, hy: ch / 2, hz: 0.022, yaw: yaw, pitch: 0.08,
        faces: {
          front: function (u, v, sx, sy) {
            if (u < 0.035 || u > 0.965 || v < 0.035 || v > 0.965) return edge;
            var col = Math.floor(u * 9), roofs = 0.56 + 0.2 * hash(col, 5, 1);
            var reach = 0.65 + 0.07 * Math.sin(v * 9) + (hash(Math.floor(v * 30), 1, 2) - 0.5) * 0.07;
            if (u > reach) {
              var gu = u * 9 - col;
              if (Math.abs(v - roofs) < 0.018 || (v > roofs && (gu < 0.07 || gu > 0.93))) return pencil;
              return cel(linen, 0.55 + (u - reach) * 0.8, sx, sy, 0.25);
            }
            if (v > roofs) return hash(Math.floor(u * 40), Math.floor(v * 30), 3) > 0.84 ? lit : blockInk;
            var du = (u - 0.34) * 1.3, dv = v - 0.45;
            if (du * du + dv * dv < 0.007) return sun;
            return cel(sky, v / roofs * 1.05, sx, sy, 0.22);
          },
          right: function (u, v, sx, sy) { return (sy & 1) ? edge : linen[0]; },
          left: edge,
          top: linen[1]
        },
        outline: K.ink, crease: K.ink
      });

      // Angled 3D wooden tray ledge
      obox(s, {
        cx: x - 0.03, cy: ledgeY + 0.022, cz: z - 0.06,
        hx: 0.34, hy: 0.022, hz: 0.055, yaw: yaw,
        faces: { front: wood[1], top: wood[2], right: wood[2], bottom: wood[0] },
        outline: K.ink, crease: K.ink
      });
      // Top clamp
      obox(s, {
        cx: x - 0.01, cy: ledgeY - ch - 0.01, cz: z - 0.02,
        hx: 0.045, hy: 0.03, hz: 0.035, yaw: yaw,
        faces: { front: wood[2], right: K.sill, top: K.sill },
        outline: K.ink, crease: K.ink
      });
    }

    //  Under-desk 3D floor props: chunky PC tower / studio speaker cabinet &
    //  floor book stack on the right (inspired by sample.png bottom-right!)
    function underDeskProps(s) {
      var F = ROOM.floor;
      // Chunky 3D PC tower / studio speaker sitting on the floor at right under/beside desk
      var sx = DESK.x1 - 0.14, sz = DESK.z0 + 0.34;
      obox(s, {
        cx: sx, cy: F - 0.34, cz: sz,
        hx: 0.17, hy: 0.34, hz: 0.22, yaw: -0.14,
        faces: {
          front: function (u, v, px0, py0) {
            // Perforated speaker / PC mesh grille with subtle dither like sample.png
            if (u > 0.14 && u < 0.86 && v > 0.16 && v < 0.86) {
              if (u > 0.72 && v < 0.24) return ink("#5cf5e0"); // glowing power LED!
              return ((px0 + py0) & 1) ? K.tower[0] : K.ink;
            }
            return K.tower[1];
          },
          left: function (u, v, px0, py0) { return u < 0.14 ? (rimAt(px0, py0) || K.tower[2]) : K.tower[2]; },
          top: K.tower[2]
        },
        outline: K.ink, crease: K.ink
      });

      // Curled power cables looping across the floor near the PC tower (like sample.png!)
      var cb0 = pr(sx - 0.24, F, sz + 0.04), cb1 = pr(sx - 0.54, F, sz - 0.12);
      for (var ci = 0; ci < 24; ci++) {
        var cu = ci / 23;
        var cx = cb0[0] + (cb1[0] - cb0[0]) * cu + Math.sin(cu * 7.5) * 4;
        var cy = cb0[1] + (cb1[1] - cb0[1]) * cu + Math.cos(cu * 5.2) * 2;
        rect(s, cx, cy, 2, 1, K.ink);
      }

      // Floor book stack tucked just left of the speaker under the desk
      var bx = sx - 0.29, bz = sz + 0.08, by = F;
      [[0.18, 0.045, 0.16, 0.12, 3], [0.16, 0.04, 0.15, -0.08, 1], [0.17, 0.042, 0.15, 0.22, 0], [0.15, 0.038, 0.14, -0.04, 4]].forEach(function (bk) {
        obox(s, {
          cx: bx, cy: by - bk[1] / 2, cz: bz,
          hx: bk[0] / 2, hy: bk[1] / 2, hz: bk[2] / 2, yaw: bk[3],
          faces: {
            front: K.books[bk[4]],
            left: function (u, v, px0, py0) { return (py0 & 1) ? K.page[0] : K.page[1]; },
            right: K.books[bk[4]],
            top: K.books[bk[4]]
          },
          outline: K.ink, crease: K.ink
        });
        by -= bk[1];
      });
    }

    // ---- Freestanding 3D Desk: thick beveled tabletop + 4 legs + under-desk crossbar
    function desk(s) {
      var y = DESK.y, t = DESK.t, x0 = DESK.x0, x1 = DESK.x1, z0 = DESK.z0, z1 = DESK.z1;
      var F = ROOM.floor;

      // 0. Grounded dark cast shadow on the room floor underneath the desk
      poly(s, [
        pr(x0 + 0.04, F, z1 + 0.08), pr(x1 - 0.04, F, z1 + 0.08),
        pr(x1 - 0.02, F, z0 - 0.05), pr(x0 + 0.02, F, z0 - 0.05)
      ], K.shadow);

      // 1. Back legs & lower crossbar (drawn first so tabletop overhangs them)
      var legW = 0.065, insetX = 0.08, insetZ = 0.09;
      // Back-left & back-right legs
      [x0 + insetX, x1 - insetX - legW].forEach(function (lx, idx) {
        abox(s, lx, y + t, z1 - insetZ - legW, lx + legW, F, z1 - insetZ, {
          front: K.deskUnder,
          left: idx ? K.deskFront : K.deskUnder,
          right: idx ? K.deskUnder : K.deskFront
        }, K.ink, K.ink);
      });
      // Structural steel back stretcher rail connecting the back legs
      abox(s, x0 + insetX + legW, y + t + 0.08, z1 - insetZ - legW, x1 - insetX - legW, y + t + 0.14, z1 - insetZ - 0.02, {
        front: K.deskUnder, top: K.deskFront, bottom: K.ink
      }, K.ink, K.ink);

      // 2. Front legs (sturdy 3D square steel legs with lit inner face & dark outline!)
      [x0 + insetX, x1 - insetX - legW].forEach(function (lx, idx) {
        abox(s, lx, y + t, z0 + insetZ, lx + legW, F, z0 + insetZ + legW, {
          front: K.deskFront,
          left: idx ? (function (u, v, sx, sy) { return rimAt(sx, sy) || K.desk[2]; }) : K.deskUnder,
          right: idx ? K.deskUnder : K.desk[1]
        }, K.ink, K.ink);
      });

      // 3. Thick 3D tabletop slab (top face, front vertical fascia, visible side returns, dark underside!)
      var glow = dark
        ? { x: L.lap.x, z: L.lap.z - 0.16, r: 0.56 }
        : { x: L.lamp.x - 0.34, z: L.lamp.z - 0.16, r: 0.78 };

      abox(s, x0, y, z0, x1, y + t, z1, {
        top: function (u, v, sx, sy) {
          var p = atY(sx, sy, y), wx = p[0], wz = p[1];
          // Far sunset rim catching the dusk glow
          if (wz > z1 - 0.022) return K.deskEdge;
          // Near front bevel catches a crisp highlight line
          if (wz < z0 + 0.016) return K.desk[3];
          // Subtle wood plank seams running in perspective
          var plankPos = (wx - x0) / 0.28;
          if (plankPos - Math.floor(plankPos) < 0.03) return K.deskSeam;
          // Clean cel-shaded light pool on desk top (no heavy muddy noise!)
          var dx = (wx - glow.x) / glow.r, dz = (wz - glow.z) / (glow.r * 0.72);
          var d = Math.sqrt(dx * dx + dz * dz);
          var val = 0.22 + (wz - z0) / (z1 - z0) * 0.25 + clamp(1 - d, 0, 1) * 0.55;
          return cel(K.desk, val, sx, sy, 0.22);
        },
        front: function (u, v, sx, sy) {
          // Top edge of front lip slightly brighter, lower half deep shadow
          if (v < 0.22) return K.desk[1];
          if (v > 0.78) return K.deskUnder;
          return K.deskFront;
        },
        left: K.deskFront,
        right: K.desk[1],
        bottom: K.deskUnder
      }, K.ink, K.ink);
    }

    //  Crisp geometric cast shadow on the desk top (clamped strictly inside the tabletop!)
    function deskShadow(s, x0, z0, x1, z1, ox, oz) {
      var y = DESK.y;
      var sx = ox === undefined ? (dark ? -0.03 : -0.05) : ox;
      var sz = oz === undefined ? -0.06 : oz;
      var loX = DESK.x0 + 0.02, hiX = DESK.x1 - 0.02;
      var loZ = DESK.z0 + 0.02, hiZ = DESK.z1 - 0.02;
      poly(s, [
        pr(clamp(x0, loX, hiX), y, clamp(z1, loZ, hiZ)),
        pr(clamp(x1, loX, hiX), y, clamp(z1, loZ, hiZ)),
        pr(clamp(x1 + sx, loX, hiX), y, clamp(z0 + sz, loZ, hiZ)),
        pr(clamp(x0 + sx, loX, hiX), y, clamp(z0 + sz, loZ, hiZ))
      ], K.shadow);
    }

    //  Desk potted plant: outlined 3D pot + lush arched outlined 3D leaves
    function plant(s) {
      var p = L.plant, k = px(p.z), base = pr(p.x, DESK.y - 0.13, p.z);
      deskShadow(s, p.x - 0.09, p.z - 0.08, p.x + 0.09, p.z + 0.08, -0.04, -0.07);
      // Draw outlined curved fronds (dark ink outline pass, then cel-shaded leaf body)
      var fronds = [];
      for (var n = 0; n < 11; n++) {
        var a = -1.57 + (n - 5) * 0.24 + (r() - 0.5) * 0.14;
        var len = (0.28 + r() * 0.18 - Math.abs(n - 5) * 0.012) * k;
        var droop = (0.11 + Math.abs(n - 5) * 0.03) * k;
        fronds.push({ a: a, len: len, droop: droop, shade: n % 3 });
      }
      fronds.forEach(function (f) {
        for (var j = 0; j <= 18; j++) {
          var u = j / 18;
          var lx = base[0] + Math.cos(f.a) * f.len * u;
          var ly = base[1] + Math.sin(f.a) * f.len * u + f.droop * u * u;
          var w = u < 0.15 ? 2 : u < 0.72 ? 4 : u < 0.90 ? 3 : 2;
          rect(s, Math.round(lx - w / 2) - 1, Math.round(ly) - 1, w + 2, 4, K.ink);
        }
      });
      fronds.forEach(function (f) {
        for (var j = 0; j <= 18; j++) {
          var u = j / 18;
          var lx = base[0] + Math.cos(f.a) * f.len * u;
          var ly = base[1] + Math.sin(f.a) * f.len * u + f.droop * u * u;
          var w = u < 0.15 ? 2 : u < 0.72 ? 4 : u < 0.90 ? 3 : 2;
          rect(s, Math.round(lx - w / 2), Math.round(ly), w, 2, K.leaf[f.shade]);
          if (w >= 3) rect(s, Math.round(lx - w / 2) + 1, Math.round(ly), w - 2, 1, K.leaf[Math.min(2, f.shade + 1)]);
        }
      });
      cylinder(s, p.x, p.z, 0.075, DESK.y - 0.145, DESK.y, K.pot, K.leaf[0], K.ink, 1);
      // Thick rim collar on pot
      cylinder(s, p.x, p.z, 0.082, DESK.y - 0.155, DESK.y - 0.125, K.pot, K.leaf[0], K.ink, 1);
    }

    //  Chunky 3D book stack: each book rotated at its own yaw angle with
    //  crisp dark outlines, recessed striped pages, and inter-book shadows!
    function bookPile(s) {
      var b = L.books, y = DESK.y;
      var pile = [
        { w: 0.25, h: 0.042, d: 0.18, c: 0, dx: 0,     yaw:  0.14 },
        { w: 0.22, h: 0.036, d: 0.16, c: 1, dx: 0.012, yaw: -0.09 },
        { w: 0.24, h: 0.044, d: 0.17, c: 3, dx: -0.01, yaw:  0.22 },
        { w: 0.19, h: 0.035, d: 0.14, c: 2, dx: 0.018, yaw: -0.15 }
      ];
      deskShadow(s, b.x - 0.13, b.z - 0.10, b.x + 0.14, b.z + 0.10, -0.05, -0.07);
      pile.forEach(function (bk) {
        var col = K.books[bk.c];
        obox(s, {
          cx: b.x + bk.dx, cy: y - bk.h / 2, cz: b.z,
          hx: bk.w / 2, hy: bk.h / 2, hz: bk.d / 2, yaw: bk.yaw,
          faces: {
            front: function (u, v) {
              if (u > 0.12 && u < 0.44 && Math.abs(v - 0.5) < 0.16) return K.page[1];
              if (v < 0.16 || v > 0.84) return col;
              return col;
            },
            right: function (u, v, sx, sy) {
              // Recessed creamy pages with horizontal page-line texture
              if (v < 0.15 || v > 0.85) return col;
              return (sy & 1) ? K.page[0] : K.page[1];
            },
            left: col,
            top: function (u, v, sx, sy) {
              if (v > 0.88) return rimAt(sx, sy) || K.page[1];
              return col;
            }
          },
          outline: K.ink, crease: K.ink
        });
        y -= bk.h;
      });
    }

    //  Slightly angled 3D open sketchbook with real page thickness, gutter shadow,
    //  dark outline, and an outlined wooden pencil
    function notebook(s) {
      var n = L.note, y = DESK.y, hw = 0.21, hd = 0.135, th = 0.014, yaw = 0.11;
      deskShadow(s, n.x - hw, n.z - hd, n.x + hw, n.z + hd, -0.03, -0.04);
      obox(s, {
        cx: n.x, cy: y - th / 2, cz: n.z,
        hx: hw, hy: th / 2, hz: hd, yaw: yaw,
        faces: {
          front: function (u, v, sx, sy) { return (sy & 1) ? K.page[0] : K.page[1]; },
          right: K.page[0],
          left: K.wood[1],
          top: function (u, v, sx, sy) {
            if (Math.abs(u - 0.5) < 0.024) return K.wood[0]; // deep binding gutter
            if (Math.abs(u - 0.5) < 0.055) return K.page[0]; // curved page shadow into gutter
            // Sketch lines & ruled notes
            var row = v * 9, fz = row - Math.floor(row);
            if (fz < 0.20 && v > 0.12 && v < 0.88 && u > 0.07 && u < 0.93 && Math.abs(u - 0.5) > 0.07) {
              var side = u < 0.5 ? 1 : 2;
              var len = 0.32 + hash(Math.floor(row), side, 4) * 0.58;
              var lu = u < 0.5 ? (u - 0.07) / 0.36 : (u - 0.57) / 0.36;
              if (lu > 0 && lu < len && hash(Math.floor(row), side, 7) > 0.22) return K.wood[1];
            }
            return dark ? K.page[0] : K.page[1];
          }
        },
        outline: K.ink, crease: K.ink
      });
      // Outlined pencil lying across the right page
      var a = pr(n.x + 0.04, y - th - 0.004, n.z - 0.04);
      var b = pr(n.x + 0.18, y - th - 0.004, n.z + 0.06);
      line(s, a[0], a[1] + 1, b[0], b[1] + 1, K.shadow, 2);
      line(s, a[0], a[1], b[0], b[1], K.ink, 3);
      line(s, a[0], a[1], b[0], b[1], ink(dark ? "#d4725a" : "#f2945a"), 1);
      dot(s, a[0], a[1], K.ink);
    }

    function brush(s, a, b, handle, paint) {
      var p = pr(a[0], a[1], a[2]), q = pr(b[0], b[1], b[2]);
      var lerp = function (t) { return [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]; };
      var f = lerp(0.70), h = lerp(0.84);
      // Dark outline pass
      line(s, p[0], p[1], q[0], q[1], K.ink, 3);
      // Handle, metal ferrule, coloured bristles
      line(s, p[0], p[1], f[0], f[1], handle, 1);
      line(s, f[0], f[1], h[0], h[1], ink(dark ? "#8aaab0" : "#d8e4e8"), 1);
      line(s, h[0], h[1], q[0], q[1], paint, 1);
    }

    //  Angled 3D paint tubes with dark outlines, caps, crimp ends, and paint dab
    function paints(s) {
      var y = DESK.y, d = 0.026, len = 0.095;
      var ox = Math.min(L.note.x + 0.28, L.mug.x - 0.16);
      [[ox - 0.01, 1.72, 2, 0.18], [ox + 0.05, 1.65, 1, -0.22], [ox - 0.04, 1.59, 0, 0.08]].forEach(function (t) {
        var cx = t[0], cz = t[1], c = paintInk(PAINT[t[2]]);
        var cap = ink(dark ? "#162028" : "#26323e"), label = paintInk("#eef4f2");
        var crimp = ink(dark ? "#6d8a92" : "#b8c6ca");
        var tube = function (u, v, sx) {
          if (u < 0.15) return cap;
          if (u > 0.88) return (sx & 1) ? crimp : label;
          if (u > 0.38 && u < 0.68) return label;
          return c;
        };
        deskShadow(s, cx - len / 2, cz - d / 2, cx + len / 2, cz + d / 2, -0.02, -0.03);
        obox(s, {
          cx: cx, cy: y - d / 2, cz: cz, hx: len / 2, hy: d / 2, hz: d / 2, yaw: t[3],
          faces: {
            front: tube,
            top: function (u, v, sx, sy) {
              return v > 0.6 && u > 0.15 && u < 0.88 ? (rimAt(sx, sy) || label) : tube(u, v, sx);
            },
            left: cap, right: crimp
          },
          outline: K.ink, crease: K.ink
        });
      });
      var blob = pr(ox + 0.07, y - 0.002, 1.56);
      oval(s, blob[0], blob[1], 3.5, 2.2, K.ink);
      oval(s, blob[0], blob[1], 2.5, 1.5, paintInk(PAINT[0]));
      dot(s, blob[0] - 1, blob[1] - 1, paintInk("#ffb8c0"));
      brush(s, [ox + 0.02, y - 0.006, 1.54], [ox + 0.06, y - 0.006, 1.38], paintInk("#2a2c3e"), paintInk(PAINT[2]));
    }

    //  Outlined glass brush jar with glossy highlight, water volume & 3D brushes
    function brushJar(s) {
      var x = L.note.x - 0.29, z = 1.46, y = DESK.y, h = 0.115, top = y - h;
      deskShadow(s, x - 0.055, z - 0.055, x + 0.055, z + 0.055, -0.03, -0.05);
      var handles = ["#c84a3a", "#e0b050", "#2a2e42", "#c84a3a"];
      [[-0.065, -0.012], [0.055, 0.012], [-0.015, 0.004], [0.025, -0.008]].forEach(function (lean, i) {
        brush(s, [x + lean[1], top + 0.01, z], [x + lean[0], top - 0.19 + i * 0.015, z - 0.01], paintInk(handles[i]), paintInk(PAINT[i + 1]));
      });
      var c = cylinder(s, x, z, 0.048, top, y, K.jar, K.water, K.ink, 1);
      rect(s, c.x - c.rx + 1, c.y + (c.by - c.y) * 0.44, c.rx * 2 - 2, 1, K.jar[2]);
      // Crisp vertical glass specular streak
      rect(s, c.x + c.rx * 0.45, c.y + 3, 1, (c.by - c.y) - 6, K.rim);
    }

    //  Iconic 3D Architect / Pixar Desk Lamp (chunky outlined double-bar arm,
    //  bolted elbow joint, faceted cel-shaded conical shade, glowing bulb — sample.png!)
    function lamp(s) {
      var b = L.lamp, y = DESK.y, m = K.metal;
      deskShadow(s, b.x - 0.10, b.z - 0.09, b.x + 0.10, b.z + 0.09, -0.04, -0.07);
      // Heavy stepped cylindrical base with crisp dark outline
      cylinder(s, b.x, b.z, 0.092, y - 0.032, y, m, m[2], K.ink, -1);
      cylinder(s, b.x, b.z, 0.048, y - 0.055, y - 0.030, m, m[2], K.ink, -1);

      var hinge = pr(b.x, y - 0.055, b.z);
      var elbow = pr(b.x + (L.wide ? 0.05 : 0.01), y - 0.39, b.z + 0.05);
      var head3 = [b.x - 0.22, y - 0.50, b.z - 0.09];
      var head = pr3(head3);

      // Double-bar parallelogram lower arm (crisp dark outline + bright top strut!)
      line(s, hinge[0] - 2, hinge[1], elbow[0] - 2, elbow[1], K.ink, 3);
      line(s, hinge[0] + 2, hinge[1], elbow[0] + 2, elbow[1], K.ink, 3);
      line(s, hinge[0] - 2, hinge[1], elbow[0] - 2, elbow[1], m[2], 1);
      line(s, hinge[0] + 2, hinge[1], elbow[0] + 2, elbow[1], m[1], 1);

      // Double-bar upper arm reaching over the laptop
      line(s, elbow[0], elbow[1] - 2, head[0], head[1] - 2, K.ink, 3);
      line(s, elbow[0], elbow[1] + 2, head[0], head[1] + 2, K.ink, 3);
      line(s, elbow[0], elbow[1] - 2, head[0], head[1] - 2, m[3], 1);
      line(s, elbow[0], elbow[1] + 2, head[0], head[1] + 2, m[1], 1);

      // Bolted circular elbow joint
      oval(s, elbow[0], elbow[1], 3.4, 3.4, K.ink);
      oval(s, elbow[0], elbow[1], 2.2, 2.2, m[2]);
      dot(s, elbow[0] - 1, elbow[1] - 1, m[3]);

      // Conical 3D shade with crisp dark silhouette outline & cel bands
      var mouth3 = [head3[0] - 0.06, head3[1] + 0.135, head3[2] - 0.05];
      var mouth = pr3(mouth3);
      var ax = mouth[0] - head[0], ay = mouth[1] - head[1], al = Math.sqrt(ax * ax + ay * ay) || 1;
      ax /= al; ay /= al;
      var nx = -ay, ny = ax, R = 0.098 * px(mouth3[2]), ra = 2.6;

      var shadePts = [
        [head[0] + nx * ra, head[1] + ny * ra],
        [mouth[0] + nx * R, mouth[1] + ny * R],
        [mouth[0] - nx * R, mouth[1] - ny * R],
        [head[0] - nx * ra, head[1] - ny * ra]
      ];
      // Cap cylinder at top of shade
      oval(s, head[0], head[1], 3.8, 3.6, K.ink);
      oval(s, head[0], head[1], 2.6, 2.4, m[1]);
      // Shade cone body
      poly(s, shadePts, function (sx, sy) {
        var u = ((sx + 0.5 - head[0]) * nx + (sy + 0.5 - head[1]) * ny) / R;
        if (u < -0.52) return m[3];
        if (u < -0.05) return m[2];
        if (u < 0.45) return m[1];
        return m[0];
      });
      // Crisp 1px outline along cone sides & rim
      line(s, shadePts[0][0], shadePts[0][1], shadePts[1][0], shadePts[1][1], K.ink);
      line(s, shadePts[3][0], shadePts[3][1], shadePts[2][0], shadePts[2][1], K.ink);
      oval(s, mouth[0], mouth[1], R + 1, R * 0.44 + 1, K.ink, nx, ny);
      oval(s, mouth[0], mouth[1], R, R * 0.44, m[2], nx, ny);
      oval(s, mouth[0] + ax * 0.8, mouth[1] + ay * 0.8, R - 1.2, R * 0.44 - 0.9, K.inside, nx, ny);
      // Visible bulb silhouette tucked inside the shade
      oval(s, mouth[0] - ax * 1.2, mouth[1] - ay * 1.2, R * 0.34, R * 0.28, dark ? m[1] : ink("#ffffff"));

      L.head = mouth;
      L.headAxis = [nx, ny, R, ax, ay];
    }

    function bulbOn(s) {
      var m = L.head, n = L.headAxis;
      // Glowing mouth + subtle stepped light rim
      oval(s, m[0], m[1], n[2] - 1, n[2] * 0.44 - 0.8, ink("#fff5cb"), n[0], n[1]);
      oval(s, m[0], m[1] + 2, n[2] + 3, n[2] * 0.44 + 3, function (x, y) {
        return (s.px[y * s.w + x] >>> 24) === 255 && ((x + y) & 1) ? ink("#ffda95") : s.px[y * s.w + x];
      }, n[0], n[1]);
    }

    //  Angled 3D Laptop with tilted screen lid, beveled aluminum deck, recessed
    //  keyboard island, crisp 1px dark outlines, and perspective-mapped live screen!
    function laptop(s) {
      var l = L.lap, y = DESK.y, t = LAP.t, yaw = l.yaw;
      var cyw = Math.cos(yaw), syw = Math.sin(yaw);
      deskShadow(s, l.x - LAP.hw - 0.02, l.z - LAP.deck * 0.55, l.x + LAP.hw + 0.02, l.z + LAP.deck * 0.55, -0.04, -0.06);

      // 1. Thick beveled 3D aluminum base deck (rotated by yaw!)
      obox(s, {
        cx: l.x, cy: y - t / 2, cz: l.z,
        hx: LAP.hw, hy: t / 2, hz: LAP.deck / 2, yaw: yaw,
        faces: {
          front: function (u, v) { return v < 0.35 ? K.deck[2] : K.deck[0]; },
          left: function (u, v, sx, sy) { return rimAt(sx, sy) || K.deck[2]; },
          right: K.deck[0],
          top: function (u, v, sx, sy) {
            // u: 0..1 left-to-right, v: 0..1 back(hinge)-to-front(palmrest)
            if (v > 0.94) return rimAt(sx, sy) || K.deck[2];
            // Recessed keyboard island
            if (v > 0.08 && v < 0.54 && u > 0.07 && u < 0.93) {
              var ku = (u - 0.07) / 0.86 * 13;
              var kv = (v - 0.08) / 0.46 * 5;
              if (ku - Math.floor(ku) > 0.16 && kv - Math.floor(kv) > 0.20) {
                return dark && kv < 1.0 ? K.keyGlow : K.key;
              }
              return K.ink;
            }
            // Recessed glass trackpad
            if (v > 0.60 && v < 0.90 && u > 0.33 && u < 0.67) {
              if (u < 0.345 || u > 0.655 || v < 0.618 || v > 0.882) return K.deck[0];
              return K.pad;
            }
            return cel(K.deck, 0.35 + v * 0.55, sx, sy, 0.2);
          }
        },
        outline: K.ink, crease: K.ink
      });

      // 2. Tilted 3D screen lid (leaning back ~10 deg from the hinge!)
      var tilt = 0.18, ct = Math.cos(tilt), st = Math.sin(tilt);
      var lidMidY = (y - t) - (LAP.lid / 2) * ct;
      var lidLocalZ = LAP.deck / 2 + (LAP.lid / 2) * st + 0.008;
      var lidCx = l.x + lidLocalZ * syw;
      var lidCz = l.z + lidLocalZ * cyw;

      obox(s, {
        cx: lidCx, cy: lidMidY, cz: lidCz,
        hx: LAP.hw, hy: LAP.lid / 2, hz: 0.011, yaw: yaw, pitch: -tilt,
        faces: {
          front: function (u, v) {
            // Crisp dark bezel around the screen inset
            if (u < 0.05 || u > 0.95 || v < 0.05 || v > 0.93) return K.lid[1];
            return ink("#09161d");
          },
          left: function (u, v, sx, sy) { return rimAt(sx, sy) || K.lid[2]; },
          right: K.lid[0],
          top: K.lid[2]
        },
        outline: K.ink, crease: K.ink
      });

      // Dark inner screen border + tiny glowing webcam LED
      var sq = L.screenPts;
      outlinePoly(s, sq, K.ink);
      dot(s, (sq[0][0] + sq[1][0]) / 2, (sq[0][1] + sq[1][1]) / 2 - 1, ink("#7ff0cc"));
    }

    //  Chunky 3D outlined ceramic coffee mug with visible inner wall, coffee
    //  surface, and thick 3D C-handle
    function mug(s) {
      var m = L.mug, y = DESK.y, top = y - 0.115;
      deskShadow(s, m.x - 0.055, m.z - 0.055, m.x + 0.055, m.z + 0.055, -0.035, -0.05);
      // Chunky 3D outlined handle on the left side (away from laptop)
      var cPos = pr(m.x, top, m.z), bPos = pr(m.x, y, m.z), rx = 0.048 * px(m.z);
      var hx = cPos[0] - rx, hy = cPos[1] + (bPos[1] - cPos[1]) * 0.22;
      var hh = (bPos[1] - cPos[1]) * 0.56, hw = Math.max(3, rx * 0.55);
      rect(s, hx - hw - 1, hy - 1, hw + 2, 3, K.ink);
      rect(s, hx - hw - 1, hy - 1, 3, hh + 2, K.ink);
      rect(s, hx - hw - 1, hy + hh - 2, hw + 2, 3, K.ink);
      rect(s, hx - hw, hy, hw, 1, K.mug[2]);
      rect(s, hx - hw, hy, 1, hh, K.mug[1]);
      rect(s, hx - hw, hy + hh - 1, hw, 1, K.mug[0]);

      var c = cylinder(s, m.x, m.z, 0.048, top, y, K.mug, K.mug[2], K.ink, 1);
      oval(s, c.x, c.y + 0.2, Math.max(1.5, c.rx - 1.3), Math.max(1.0, c.ry - 0.7), ink(P.coffee));
      // Tiny coffee specular glint
      dot(s, c.x + c.rx * 0.32, c.y + 0.2, ink("#6a4236"));
      L.steam = { x: c.x, y: c.y };
    }

    //  Targeted directional lighting pass:
    //  Instead of blurring the entire room in noisy Bayer static, this casts a
    //  clean, crisp cel-stepped diagonal lamp cone in Light Mode (like sample.png!)
    //  and a tight cyan screen glow onto the immediate desk/mug in Dark Mode.
    function directionalLight(s) {
      var d8 = new Uint8ClampedArray(s.img.data.buffer);
      var sc = L.screenBox, k = cam.f / 225;
      var hm = L.head;
      // The solid desk tabletop blocks overhead lamp light from spilling onto the floor underneath
      var deskCutY = pr(0, DESK.y + DESK.t * 0.4, DESK.z0)[1];

      for (var y = 0; y < H; y++) {
        for (var x = 0; x < W; x++) {
          var i = (y * W + x) * 4;
          if (d8[i + 3] < 255) continue;
          // Preserve crisp 1px dark ink outlines untouched!
          if (d8[i] < 14 && d8[i + 1] < 26 && d8[i + 2] < 36) continue;

          var boost = 0, cr = 0, cg = 0, cb = 0;
          if (dark) {
            // Focused cyan bounce from the laptop screen onto nearby desk & mug
            var dx = (x - (sc.x + sc.w * 0.45)) / (78 * k);
            var dy = (y - (sc.y + sc.h * 0.85)) / (52 * k);
            var d = Math.sqrt(dx * dx + dy * dy);
            if (d < 1) {
              var v = 1 - d;
              // Clean 3-band cel step with narrow dither seam
              var q = Math.floor(v * 3 + (bayer(x, y) - 0.5) * 0.45) / 3;
              if (q > 0) { boost = q * 0.36; cr = 88; cg = 236; cb = 212; }
            }
          } else if (y <= deskCutY) {
            // Crisp diagonal volumetric light cone pouring down-left from lamp mouth (occluded by desk!)
            var vx = x - hm[0], vy = y - hm[1];
            if (vy > -2) {
              var ax = -0.46, ay = 0.89;
              var along = vx * ax + vy * ay;
              var perp = Math.abs(vx * (-ay) + vy * ax);
              var coneR = 9 * k + along * 0.58;
              if (along > 0 && along < 175 * k && perp < coneR) {
                var edgeSoft = clamp((coneR - perp) / (8 * k), 0, 1);
                var fall = (1 - along / (175 * k) * 0.65) * edgeSoft;
                var q2 = Math.floor(fall * 3 + (bayer(x, y) - 0.5) * 0.28) / 3;
                if (q2 > 0) { boost = q2 * 0.62; cr = 255; cg = 187; cb = 92; }
              }
            }
          }
          if (boost > 0) {
            d8[i]     = Math.min(255, d8[i]     + cr * boost * (0.22 + d8[i] / 255 * 0.78));
            d8[i + 1] = Math.min(255, d8[i + 1] + cg * boost * (0.22 + d8[i + 1] / 255 * 0.78));
            d8[i + 2] = Math.min(255, d8[i + 2] + cb * boost * (0.22 + d8[i + 2] / 255 * 0.78));
          }
        }
      }
    }

    // =======================================================================
    //  7. Frame (12 fps animated elements)
    // =======================================================================
    function fill(x, y, w, h, color) {
      g.fillStyle = color;
      g.fillRect(x | 0, y | 0, w | 0, h | 0);
    }
    function glyph(ch, x, y, color) {
      (FONT[ch] || []).forEach(function (row, j) {
        for (var i = 0; i < row.length; i++) if (row[i] === "#") fill(x + i, y + j, 1, 1, color);
      });
    }
    function shiftOf(kind) {
      return Math.round(parallax * (kind === "near" ? 8 : kind === "mid" ? 5 : 2));
    }

    function paint(t) {
      g.imageSmoothingEnabled = false;
      g.drawImage(skyArt.el, 0, 0);
      paintSky(t);
      layer(farArt, "far", t);
      layer(midArt, "mid", t);
      train(t);
      layer(nearArt, "near", t);
      signs.forEach(function (s) { paintSign(s, t); });
      g.drawImage(porchArt.el, 0, 0);
      g.drawImage(roomArt.el, 0, 0);
      paintFairy(t);
      paintScreen(t);
      paintSteam(t);
      if (!dark) {
        // Amber light around the bulb, in concentric pixel steps.
        var radius = Math.round(L.headAxis[2]);
        g.save();
        g.globalCompositeOperation = "screen";
        g.globalAlpha = 0.075;
        for (var r = radius * 2; r >= radius; r -= 3) {
          for (var y = -r; y <= r; y++) {
            var half = Math.round(Math.sqrt(r * r - y * y));
            fill(L.head[0] - half, L.head[1] + y, half * 2 + 1, 1, "#ff9d45");
          }
        }
        g.restore();
      }
    }

    function paintSky(t) {
      for (var k = 0; k < stars.length; k++) {
        var st = stars[k], on = Math.sin(t * st.v + st.p);
        if (st.big && on > -0.2) {
          fill(st.x - 1, st.y, 3, 1, CITY.star[1]);
          fill(st.x, st.y - 1, 1, 3, CITY.star[1]);
          if (on > 0.5) {
            fill(st.x - 2, st.y, 5, 1, CITY.star[1]);
            fill(st.x, st.y - 2, 1, 5, CITY.star[1]);
          }
          fill(st.x, st.y, 1, 1, "#ffffff");
        } else if (!st.big && on > 0.55) fill(st.x, st.y, 1, 1, "#ffffff");
      }
      var gl = L.glass, w = gl.x1 - gl.x0;
      var px0 = gl.x0 + Math.round((t * 4.2) % (w + 60)) - 30;
      var py = Math.round(gl.y0 + (cam.cy - gl.y0) * 0.36 - (px0 - gl.x0) * 0.04);
      fill(px0, py, 2, 1, "#5a4f8c");
      if (t % 1.4 < 0.17) fill(px0 + 2, py, 1, 1, "#ffffff");
      else if (t % 1.4 > 0.7 && t % 1.4 < 0.95) fill(px0 - 1, py, 1, 1, "#ff5a5a");
    }

    function layer(art, kind, t) {
      var dy = -shiftOf(kind), k;
      g.drawImage(art.el, 0, dy);
      for (k = 0; k < blinks.length; k++) {
        var b = blinks[k];
        if (b.art === kind && Math.sin((t + b.p) * 6.283 / b.v) > 0.1) fill(b.x, b.y + dy, 1, 1, b.c);
      }
      for (k = 0; k < beacons.length; k++) {
        var a = beacons[k];
        if (a.art !== kind || (t + a.p) % 2 > 0.9) continue;
        fill(a.x, a.y + dy, 1, 1, "#ff4d5e");
        if (a.big) {
          g.globalAlpha = 0.35;
          fill(a.x - 1, a.y + dy, 3, 1, "#ff4d5e");
          fill(a.x, a.y + dy - 1, 1, 3, "#ff4d5e");
          g.globalAlpha = 1;
        }
      }
    }

    //  3D outlined elevated train cars with sloped roof, windows, and headlight
    function train(t) {
      var dy = -shiftOf("mid"), z = RAIL.z, yb = RAIL.y, yt = yb - 3.4, len = 14.5, cars = 5;
      var span = 270, head = ((t * 22) % (span + cars * len)) - span / 2;
      for (var k = 0; k < cars; k++) {
        var x0 = head - (k + 1) * len, x1 = x0 + len - 0.7;
        var a = pr(x0, yt, z), b = pr(x1, yb, z), roofBack = pr(x0, yt, z + 3.2);
        if (b[0] < -4 || a[0] > W + 4) continue;
        var cw = Math.max(2, Math.round(b[0] - a[0]));
        var ch = Math.max(3, Math.round(b[1] - a[1]));
        var rh = Math.max(1, Math.round(a[1] - roofBack[1]));
        // Crisp 1px dark outline around car silhouette
        fill(a[0] - 1, roofBack[1] - 1 + dy, cw + 2, rh + ch + 2, "#090f20");
        fill(a[0], roofBack[1] + dy, cw, rh, "#7fd4cc");
        fill(a[0], a[1] + dy, cw, ch, "#234358");
        fill(a[0], b[1] - 2 + dy, cw, 1, "#e65e72");
        for (var wx = x0 + 1.1; wx < x1 - 1.5; wx += 2.6) {
          var wa = pr(wx, yt + 0.9, z), wb = pr(wx + 1.5, yt + 2.1, z);
          fill(wa[0], wa[1] + dy, Math.max(1, wb[0] - wa[0]), Math.max(1, wb[1] - wa[1]), "#ffeba8");
        }
        if (k === 0) fill(b[0] - 1, b[1] - 3 + dy, 2, 1, "#fff8d6");
      }
    }

    function paintSign(s, t) {
      var y = s.y - shiftOf("near"), n;
      var dim = s.across
        ? (t % 13 > 9.3 && t % 13 < 9.42)
        : (t % 9 > 6.1 && t % 9 < 6.25) || (t % 9 > 6.45 && t % 9 < 6.55);
      if (!dim) {
        var glow = s.across ? s.fill : s.ink;
        g.globalAlpha = 0.14; fill(s.x - 3, y - 3, s.w + 6, s.h + 6, glow);
        g.globalAlpha = 0.12; fill(s.x - 1, y - 1, s.w + 2, s.h + 2, glow);
        g.globalAlpha = 1;
      }
      if (s.across) {
        fill(s.x, y, s.w, s.h, dim ? "#6a3424" : s.fill);
        fill(s.x, y, s.w, 1, dim ? "#7a4430" : s.edge);
        fill(s.x, y + s.h - 1, s.w, 1, "#a8481e");
        for (n = 0; n < s.word.length; n++) glyph(s.word[n], s.x + 3 + n * 6, y + 2, dim ? "#a06040" : s.ink);
        return;
      }
      var inkc = dim ? "#6a2a50" : s.ink, edge = dim ? "#1f5a66" : s.edge;
      fill(s.x - 1, y - 1, s.w + 2, s.h + 2, "#070c1a");
      fill(s.x, y, s.w, s.h, "#180b2a");
      fill(s.x, y, s.w, 1, edge);
      fill(s.x, y + s.h - 1, s.w, 1, edge);
      fill(s.x, y, 1, s.h, edge);
      fill(s.x + s.w - 1, y, 1, s.h, edge);
      for (n = 0; n < s.word.length; n++) glyph(s.word[n], s.x + 3, y + 3 + n * 8, inkc);
    }

    var BULB = ["#ffd47a", "#ff9fb8", "#9fe8ff", "#b8ffe0"];
    function paintFairy(t) {
      for (var k = 0; k < bulbs.length; k++) {
        var b = bulbs[k];
        fill(b.x, b.y, 1, 1, P.cord);
        if (!b.lamp) continue;
        var on = Math.sin(t * 1.3 + b.p) > -0.45, col = BULB[(b.k >> 3) % BULB.length];
        if (on) {
          g.globalAlpha = 0.09;
          fill(b.x - 3, b.y, 7, 4, col);
          fill(b.x - 2, b.y - 1, 5, 6, col);
          g.globalAlpha = 0.32;
          fill(b.x - 2, b.y + 1, 5, 2, col);
          fill(b.x - 1, b.y, 3, 4, col);
          g.globalAlpha = 1;
        }
        fill(b.x, b.y + 1, 1, 2, on ? "#fff6cf" : col);
      }
    }

    function paintSteam(t) {
      var m = L.steam;
      if (!m) return;
      for (var k = 0; k < 7; k++) {
        var u = ((t * 0.22 + k / 7) % 1);
        g.globalAlpha = 0.36 * Math.sin(u * 3.14);
        fill(m.x + Math.round(Math.sin(u * 7 + k) * 2.2), m.y - 3 - Math.round(u * 17), u > 0.5 ? 2 : 1, 1, "#e6fff6");
      }
      g.globalAlpha = 1;
    }

    // ---- Animated Laptop Screen (rendered cleanly into a flat offscreen buffer,
    //      then perspective-mapped onto the angled 3D laptop lid!)
    var INK = ["#ff8fa3", "#ffd27a", "#8be9c1", "#82c8ff", "#c9a6ff", "#7f9aa8"];
    var CODE = (function () {
      var out = [], rc = opts.seededRandom(45.164, 9.21), n = 0, depth = 0;
      for (var l = 0; l < 46; l++) {
        var a = rc(++n);
        depth = a < 0.25 ? 0 : a < 0.7 ? 1 : 2;
        var toks = [], x = 0, words = a > 0.93 ? 0 : 1 + Math.floor(rc(++n) * 4);
        for (var k = 0; k < words; k++) {
          var len = 2 + Math.floor(rc(++n) * 8);
          toks.push({ x: x, w: len, c: INK[Math.floor(rc(++n) * INK.length)] });
          x += len + 1;
        }
        out.push({ pad: depth * 3, toks: toks, w: x });
      }
      return out;
    })();
    var CODE_LEN = CODE.reduce(function (n, l) { return n + l.w + 5; }, 0);

    var screenBuf = null, screenOut = null, screenW = 0, screenH = 0;
    function paintScreen(t) {
      var sb = L.screenBox, sq = L.screenQuad, pts = L.screenPts;
      var sw = Math.max(24, sb.w), sh = Math.max(16, sb.h);
      if (!screenBuf || screenW !== sw || screenH !== sh) {
        screenW = sw; screenH = sh;
        screenBuf = sheet(sw, sh);
        screenOut = sheet(sb.w + 2, sb.h + 2);
      }

      // Draw crisp 2D UI into screenBuf's Uint32 buffer
      var s = screenBuf;
      rect(s, 0, 0, sw, sh, ink("#09161d"));
      rect(s, 0, 0, sw, 4, ink("#142d38"));
      rect(s, 2, 1, 1, 2, ink("#ff6b6b"));
      rect(s, 4, 1, 1, 2, ink("#ffd166"));
      rect(s, 6, 1, 1, 2, ink("#6fe3a1"));
      rect(s, 11, 1, Math.min(14, sw - 14), 3, ink("#09161d"));
      rect(s, 13, 2, Math.min(9, sw - 18), 1, ink("#7f9aa8"));

      var pane = Math.min(26, Math.round(sw * 0.38));
      var ex = 2, ew = sw - pane - 5, ey = 6;
      var rows = Math.floor((sh - 8) / 3);

      var typed = (t * 11 + 260) % CODE_LEN, at = 0, row = 0, left = typed;
      while (row < CODE.length - 1 && left > CODE[row].w + 5) { left -= CODE[row].w + 5; row++; }
      var first = Math.max(0, row - rows + 1);
      for (var k = first; k <= row; k++) {
        var y = ey + (k - first) * 3, ln = CODE[k], limit = k === row ? left : 999;
        rect(s, ex, y, 1, 1, ink("#2f4c58"));
        for (var n = 0; n < ln.toks.length; n++) {
          var tk = ln.toks[n], x0 = 3 + ln.pad + tk.x;
          var w = Math.min(tk.w, Math.floor(limit - tk.x), ew - x0);
          if (w > 0) rect(s, ex + x0, y, w, 1, ink(tk.c));
        }
        if (k === row && t % 1 < 0.55) {
          at = Math.min(ew - 2, 3 + ln.pad + Math.min(Math.floor(left), ln.w));
          rect(s, ex + at, y - 1, 1, 3, ink("#ffffff"));
        }
      }

      // Right pane: denoising diffusion landscape + loss curve
      var rx = sw - pane - 1, size = pane - 2, ry = 6;
      rect(s, rx - 2, 4, 1, sh - 4, ink("#142d38"));
      var cycle = (t + 9) % 14, u = clamp(cycle / 9, 0, 1);
      var step = Math.floor(u * 24), noise = Math.pow(1 - step / 24, 1.25);
      var ph = Math.min(size, sh - 18);
      if (size > 1 && ph > 1) sampleInto(s, rx, ry, size, ph, noise, step);

      var ly = ry + ph + 2, lh = sh - ly - 1;
      if (lh > 4) {
        rect(s, rx, ly, size, lh, ink("#0e222a"));
        for (k = 0; k < size * u; k++) {
          var v = Math.exp(-k / size * 3.1) + 0.12 * (rnd(k * 1.7 + 5) - 0.5);
          rect(s, rx + k, ly + lh - 1 - Math.round(clamp(v, 0, 1) * (lh - 2)), 1, 1, ink("#6fe3a1"));
        }
      }

      // Perspective-map screenBuf onto the angled 3D laptop lid quad!
      var ox = sb.x - 1, oy = sb.y - 1;
      screenOut.px.fill(0);
      var localPts = pts.map(function (pt) { return [pt[0] - ox, pt[1] - oy]; });
      var uv = makeUV(sq[0], sq[1], sq[3], function (uu, vv) {
        var tx = clamp(Math.floor(uu * sw), 0, sw - 1);
        var ty = clamp(Math.floor(vv * sh), 0, sh - 1);
        return s.px[ty * sw + tx];
      });
      poly(screenOut, localPts, function (lx, ly) { return uv(lx + ox, ly + oy); });
      flush(screenOut);
      g.drawImage(screenOut.el, ox, oy);
    }

    var SAMPLE_SKY = [[38, 36, 78], [92, 58, 108], [166, 80, 110], [224, 116, 106], [248, 178, 128]];
    var sampled = { key: "", px: null, w: 0, h: 0 };
    function sampleInto(target, x, y, w, h, noise, step) {
      var key = w + "x" + h + "#" + step;
      if (sampled.key !== key) {
        sampled.key = key; sampled.w = w; sampled.h = h;
        sampled.px = new Uint32Array(w * h);
        for (var j = 0; j < h; j++) {
          for (var i = 0; i < w; i++) {
            var v = j / h, c;
            var ridge = 0.5 - 0.2 * Math.abs(Math.sin(i / w * 4.4 + 0.5));
            var hill = 0.62 - 0.07 * Math.sin(i / w * 5 + 2);
            if (v > 0.74) c = (i + j * 3) % 7 === 0 ? [255, 190, 160] : j % 2 ? [36, 66, 108] : [54, 88, 132];
            else if (v > hill) c = [20, 52, 60];
            else if (v > ridge) c = [54, 48, 92];
            else c = SAMPLE_SKY[clamp(Math.floor(v * 8 + bayer(i, j)), 0, 4)];
            if (noise > 0.02) {
              var q = rnd(i * 3.1 + j * 57.7 + step * 131.3) * 255;
              var q2 = rnd(i * 5.3 + j * 31.1 + step * 77.9) * 255;
              c = [c[0] + (q - c[0]) * noise, c[1] + (q2 - c[1]) * noise, c[2] + (255 - (q + q2) / 2 - c[2]) * noise];
            }
            sampled.px[j * w + i] = ((255 << 24) | ((c[2] & 255) << 16) | ((c[1] & 255) << 8) | (c[0] & 255)) >>> 0;
          }
        }
      }
      for (var jj = 0; jj < h; jj++) {
        var ty = y + jj;
        if (ty < 0 || ty >= target.h) continue;
        for (var ii = 0; ii < w; ii++) {
          var tx = x + ii;
          if (tx >= 0 && tx < target.w) target.px[ty * target.w + tx] = sampled.px[jj * w + ii];
        }
      }
    }

    // =======================================================================
    //  8. Lifecycle
    // =======================================================================
    var raf = 0, t0 = null, last = -1;
    var elapsed = opts.reduceMotion ? 8 : 7.5;
    var FPS = 12;

    function resize() {
      var vw = wrap.clientWidth, vh = wrap.clientHeight;
      if (!vw || !vh) return;
      var dpr = window.devicePixelRatio || 1;
      var want = Math.min(vh / 225, vw / 128);
      var size = Math.max(1, Math.round(want * dpr));
      var key = vw + "x" + vh + "@" + size;
      if (key === sized) return;
      sized = key;
      W = Math.ceil(vw * dpr / size);
      H = Math.ceil(vh * dpr / size);
      canvas.width = W;
      canvas.height = H;
      canvas.style.width = (W * size / dpr) + "px";
      canvas.style.height = (H * size / dpr) + "px";
      L = layout();
      relight();
    }

    function relight() {
      if (!L) return;
      dark = opts.isDark();
      bakeExterior();
      P = dark ? LAMP_OFF : LAMP_ON;
      K = packAll(P);
      bakeRoom();
      paint(elapsed);
    }

    function frame(ts) {
      raf = 0;
      if (t0 === null) t0 = ts - elapsed * 1000;
      var now = (ts - t0) / 1000, tick = Math.floor(now * FPS);
      if (tick !== last && L) { last = tick; elapsed = now; paint(tick / FPS); }
      if (!document.hidden) raf = requestAnimationFrame(frame);
    }

    resize();
    opts.onResizeSettled(resize);
    if (!opts.reduceMotion) {
      raf = requestAnimationFrame(frame);
      document.addEventListener("visibilitychange", function () {
        if (document.hidden) {
          if (raf) cancelAnimationFrame(raf);
          raf = 0;
        } else if (!raf) {
          t0 = null;
          raf = requestAnimationFrame(frame);
        }
      });
    }

    return {
      relight: relight,
      setParallax: function (p) { parallax = p; }
    };
  };
})();
