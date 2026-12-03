// The backdrop: a room at dusk in pixel art, seen in one-point perspective from
// the chair. The desk runs away from us toward a balcony window set deep in the
// back wall; past the railing the city stands in blocks you can see the sides
// and roofs of. It is painted in the lo-fi manner: a cool teal room against a
// warm sunset laid on in flat bands, buildings coral on the face that turns to
// the sun and navy on the one that turns away, and a mint rim of light along
// the edges that face the screen or the lamp.
//
// Everything is drawn in code, there are no image files. Shapes are placed in
// metres and projected through a pinhole camera, so every edge that runs away
// from us meets the others at one vanishing point. script.js starts it and
// owns the theme, the veil and the scroll.
//
//  How it is built, in the order the file goes:
//    1. Pixel tools ........ packed colours, a pixel buffer, scanline polygons
//    2. Palettes ........... the city, and the room with the lamp off / on
//    3. The world .......... the room, the desk and the street, in metres
//    4. Camera ............. projecting a point, and finding one under a pixel
//    5. City ............... banded sky, blocks in three depths, the balcony
//    6. Room ............... walls, window, desk and what is on it, then lit
//    7. Frame .............. what moves: lights, train, plane, screen, steam
//    8. Lifecycle .......... sizing, the 12 fps loop, visibility
//
//  The canvas holds one canvas pixel per art pixel, roughly 360x225 on a laptop,
//  and CSS scales it up by a whole number of *device* pixels, so the grid is
//  even on every screen and a frame costs next to nothing to draw.
(function () {
  "use strict";

  // =========================================================================
  //  1. Pixel tools
  // =========================================================================
  var BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

  //  Ordered-dither threshold in (0, 1) for a pixel: comparing a fraction with
  //  it turns a smooth ramp into the checkered bands pixel art shades with.
  function bayer(x, y) { return (BAYER[(y & 3) * 4 + (x & 3)] + 0.5) / 16; }
  function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }

  //  The baked layers are drawn straight into an RGBA buffer, so colours are
  //  packed once into the 32-bit word that buffer holds (little-endian: ABGR).
  var packs = {};
  function ink(hex, alpha) {
    var key = alpha === undefined ? hex : hex + alpha, c = packs[key];
    if (c === undefined) {
      var n = parseInt(hex.slice(1), 16), a = alpha === undefined ? 255 : alpha;
      c = packs[key] = ((a << 24) | ((n & 255) << 16) | (n & 0xff00) | (n >> 16)) >>> 0;
    }
    return c;
  }
  var GLASS = 1;          // a pixel with no alpha: where the room is see-through

  //  A colour part way to another, for the haze over distant blocks
  function toward(a, b, t) {
    var p = parseInt(a.slice(1), 16), q = parseInt(b.slice(1), 16), out = 0;
    for (var s = 16; s >= 0; s -= 8) {
      var u = (p >> s) & 255, v = (q >> s) & 255;
      out |= Math.round(u + (v - u) * t) << s;
    }
    return "#" + (0x1000000 + out).toString(16).slice(1);
  }
  //  Pick from a ramp of packed colours by v in 0..1, dithered between steps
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
  //  Bresenham, `t` pixels thick
  function line(s, x0, y0, x1, y1, c, t) {
    t = t || 1;
    x0 = Math.round(x0); y0 = Math.round(y0); x1 = Math.round(x1); y1 = Math.round(y1);
    var dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0);
    var sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1, err = dx + dy;
    for (var n = 0; n < 5000; n++) {
      rect(s, x0 - (t >> 1), y0 - (t >> 1), t, t, c);
      if (x0 === x1 && y0 === y1) break;
      var e2 = 2 * err;
      if (e2 >= dy) { err += dy; x0 += sx; }
      if (e2 <= dx) { err += dx; y0 += sy; }
    }
  }
  //  Fill a polygon a row at a time, sampling pixel centres. `paint` is a packed
  //  colour, or a function (x, y) that returns one — 0 leaves the pixel alone.
  //  That function is how surfaces get their texture: it finds the point of
  //  the world under the pixel and shades that.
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
  //  An ellipse; with (ux, uy) its major axis can lean
  function oval(s, cx, cy, ra, rb, paint, ux, uy) {
    ux = ux === undefined ? 1 : ux; uy = uy || 0;
    var fn = typeof paint === "function", m = Math.max(ra, rb);
    for (var y = Math.floor(cy - m); y <= cy + m; y++) {
      for (var x = Math.floor(cx - m); x <= cx + m; x++) {
        var dx = x + 0.5 - cx, dy = y + 0.5 - cy, p = (dx * ux + dy * uy) / ra, q = (dy * ux - dx * uy) / rb;
        if (p * p + q * q > 1 || x < 0 || y < 0 || x >= s.w || y >= s.h) continue;
        var c = fn ? paint(x, y) : paint;
        if (c) s.px[y * s.w + x] = c;
      }
    }
  }

  //  Just the letters on the signs: 5x5, one string per row
  var FONT = {
    J: ["..###", "...#.", "...#.", "#..#.", ".##.."],
    A: [".###.", "#...#", "#####", "#...#", "#...#"],
    Z: ["#####", "...#.", "..#..", ".#...", "#####"],
    C: [".####", "#....", "#....", "#....", ".####"],
    F: ["#####", "#....", "####.", "#....", "#...."],
    E: ["#####", "#....", "####.", "#....", "#####"]
  };

  // =========================================================================
  //  2. Palettes
  // =========================================================================
  //  The city is the same dusk in both themes; the theme switch is the lamp.
  var SKY = ["#1b1b3f", "#272552", "#373062", "#4b386c", "#633f73", "#7e4878", "#9a5179", "#b55a77", "#cc6372", "#df6f6c", "#ee8268"];
  var LIT = ["#bfeaff", "#8fd4ff", "#d9f7ff", "#ffe2a6", "#ff9fb4", "#a8ffdc"];

  //  Per depth: the face to us (front), the face to the sunset on our right
  //  (sun), the face away from it on our left (shade), roofs, the parapet's
  //  line of light, and unlit glass. Some fronts in the middle distance
  //  are washed pink by the afterglow instead (dusk). Distance drains them
  //  all toward the sky.
  var BLOCKS = {
    near: {
      front: ["#141d36", "#19233f", "#1f2a4a"], sun: ["#9a4e68", "#b45a6e", "#cc6672", "#e07a78"],
      shade: ["#0a1022", "#0d1428"], roof: ["#2a2a4c", "#33305a", "#3e3664"],
      rim: "#c25e74", glass: "#1a2442", sunGlass: "#5e2a48"
    },
    mid: {
      front: ["#252850", "#2b2d58", "#333362"], sun: ["#a8546a", "#c4626e", "#dc7276", "#f0907e"],
      shade: ["#1c1d40", "#212247"], roof: ["#4a3a66", "#56406e", "#66487a"],
      rim: "#ffb79c", glass: "#202147", sunGlass: "#83395c",
      dusk: ["#6a385c", "#7a4064", "#8a486a", "#9c5070"], duskGlass: "#46224a"
    }
  };
  BLOCKS.far = {};
  Object.keys(BLOCKS.mid).forEach(function (k) {
    var v = BLOCKS.mid[k];
    BLOCKS.far[k] = Array.isArray(v) ? v.map(function (c) { return toward(c, "#8a4c78", 0.55); }) : toward(v, "#8a4c78", 0.5);
  });
  var CITY = {
    star: ["#f2efff", "#a79fd2"], moon: ["#fff6dc", "#e6d6b0"], halo: "#3d3468",
    leaf: ["#10242e", "#173440", "#21464f"], bloom: ["#b45a72", "#de7a7e", "#f8a48e"],
    rail: "#0b1324", railTop: "#d26e78", porch: ["#141c30", "#1a2338", "#212b42"],
    tower: ["#1c2850", "#213058", "#283864"], towerWin: "#34508c"
  };

  var LAMP_OFF = {
    wall: ["#0e2830", "#13323b", "#183c46"], side: ["#0b2129", "#102b34", "#15353f"],
    ceil: ["#08171d", "#0c2027", "#112930"], floor: ["#0a1b21", "#0f252c", "#143039"], seam: "#0a1d23",
    frame: ["#0b2229", "#123640", "#173f49", "#25606a"], rim: "#55e6bc", rimLo: "#2f9686", sill: "#c86a7a",
    desk: ["#123540", "#17414b", "#1d4d58", "#255c66"], deskSeam: "#0e2a32", deskEdge: "#c86a7a",
    shadow: "#0a222a", glint: "#96ffdc",
    leaf: ["#123a38", "#1d5a4c", "#3a8c66"], pot: ["#173a4a", "#24566a", "#3f8296"],
    metal: ["#133540", "#21535e", "#3f8a90"], inside: "#0b1c22",
    lid: ["#10242d", "#1f3c48", "#3d6a76"], deck: ["#22434e", "#2c5260", "#3a6672"],
    key: "#10242d", keyGlow: "#4fd8c4", pad: "#284c58",
    mug: ["#7c3044", "#b4505a", "#d86c6c"], coffee: "#2a1512",
    wood: ["#0f2a33", "#173a44", "#235460"],
    books: ["#8a3a56", "#2a5878", "#b8603e", "#276656", "#4a4a80"], page: ["#6f9a96", "#8fbab4"],
    cord: "#08161b",
    easel: ["#2a2024", "#45302e", "#6a4838"], jar: ["#1c3c44", "#2c5a62", "#4f8a8c"], water: "#173238"
  };
  var LAMP_ON = {
    wall: ["#225760", "#2b6870", "#31757c"], side: ["#1d4c55", "#245c64", "#2b6a72"],
    ceil: ["#173f47", "#1d4a52", "#23565e"], floor: ["#1a4850", "#225860", "#2a666e"], seam: "#1c4a52",
    frame: ["#1d4e56", "#2f7678", "#3a8688", "#6cbcb4"], rim: "#d8fff0", rimLo: "#94d8c8", sill: "#f0a0a0",
    desk: ["#337472", "#3c8682", "#469690", "#58aaa2"], deskSeam: "#2c6866", deskEdge: "#f0a0a0",
    shadow: "#2c6a6a", glint: "#e6fff5",
    leaf: ["#1f5a46", "#2f8058", "#6cc27a"], pot: ["#28607a", "#3a7e94", "#62aabc"],
    metal: ["#1d4f5a", "#2f7480", "#7cc8c8"], inside: "#fbfff4",
    lid: ["#1c3c48", "#2f5866", "#5f909c"], deck: ["#628f98", "#8cbcc0", "#b4dcdc"],
    key: "#2a4e5a", keyGlow: "#5fb0b4", pad: "#7aa8ae",
    mug: ["#963244", "#d0505a", "#f07a72"], coffee: "#3a1c14",
    wood: ["#1a4a54", "#24606a", "#33787f"],
    books: ["#b8435a", "#3a78a8", "#e09048", "#3a9478", "#6a62b0"], page: ["#c4e4dc", "#eafff8"],
    cord: "#163e46",
    easel: ["#5e3e2c", "#865a3c", "#b0804e"], jar: ["#4a8a90", "#7ab8b8", "#c4ecea"], water: "#3c7880"
  };

  //  Every hex in a palette, packed for the buffer (arrays stay arrays)
  function packAll(pal) {
    var out = {};
    Object.keys(pal).forEach(function (k) {
      var v = pal[k];
      out[k] = Array.isArray(v) ? v.map(function (c) { return ink(c); }) : ink(v);
    });
    return out;
  }
  var KB = { near: packAll(BLOCKS.near), mid: packAll(BLOCKS.mid), far: packAll(BLOCKS.far) };
  var KSKY = SKY.map(function (c) { return ink(c); });

  // =========================================================================
  //  3. The world
  // =========================================================================
  //  Metres, with the eye at the origin: x to the right, y down, z away from
  //  us. We sit at a desk a few floors up, facing a balcony window. Heights
  //  and depths are fixed; the widths (x0, x1, left, right) are set for each
  //  viewport by layout(), so the window keeps its place on any screen shape.
  var ROOM = { floor: 1.15, ceil: -1.55, back: 4.2, left: -2.9, right: 2.5, thick: 0.3 };
  var WIN = { x0: -2.1, x1: 2.15, y0: -1.25, y1: 1.0 };
  var DESK = { y: 0.42, z: 1.45, x0: -2.7, x1: 2.4 };
  var LAP = { hw: 0.17, deck: 0.22, lid: 0.215, t: 0.014 };
  var STREET = 24;          // how far the street is below the eye
  var PORCH = 1.0;          // how deep the balcony is
  var SLACK = 10;           // extra rows under each city layer, for the scroll parallax

  // =========================================================================
  //  The room
  // =========================================================================
  //  opts: reduceMotion, isDark(), seededRandom(mul, add), onResizeSettled(fn)
  window.createPixelRoom = function (canvas, opts) {
    var g = canvas.getContext("2d");
    var wrap = canvas.parentNode;
    var W = 0, H = 0, sized = "";
    var L = null;                                  // layout, see §4
    var P = LAMP_OFF, K = packAll(LAMP_OFF), dark = true;
    var cam = { cx: 0, cy: 0, f: 1 };
    var skyArt, farArt, midArt, nearArt, porchArt, roomArt;   // baked sheets
    var blinks = [], beacons = [], stars = [], bulbs = [], signs = [];
    var parallax = 0;                              // 0 at the hero, 1 past it

    var rnd = opts.seededRandom(12.9898, 78.233);
    //  A private counter over the hash, reset before every bake, so the same
    //  viewport always gets the same city.
    var seed = 0;
    function r() { return rnd(++seed); }
    function between(a, b) { return a + r() * (b - a); }
    function pick(list) { return list[Math.floor(r() * list.length)]; }
    function hash(a, b, c) { return rnd(a * 3.17 + b * 41.3 + c * 7.91 + 0.5); }

    // =======================================================================
    //  4. Camera
    // =======================================================================
    function pr(x, y, z) { return [cam.cx + cam.f * x / z, cam.cy + cam.f * y / z]; }
    //  The point of a plane that a pixel's centre looks at
    function atZ(sx, sy, z) { return [(sx + 0.5 - cam.cx) * z / cam.f, (sy + 0.5 - cam.cy) * z / cam.f]; }
    function atY(sx, sy, y) {
      var z = cam.f * y / (sy + 0.5 - cam.cy);
      return [(sx + 0.5 - cam.cx) * z / cam.f, z];
    }
    function atX(sx, sy, x) {
      var z = cam.f * x / (sx + 0.5 - cam.cx);
      return [(sy + 0.5 - cam.cy) * z / cam.f, z];
    }
    function px(z) { return cam.f / z; }         // screen pixels per metre at depth z

    //  An axis-aligned box: its near face, the side that faces the middle of
    //  the view, its top if it is below the eye or its underside if above.
    //  Those faces never overlap on screen, so their order does not matter.
    function block(s, x0, y0, z0, x1, y1, z1, f) {
      var a = pr(x0, y0, z0), b = pr(x1, y0, z0), c = pr(x1, y1, z0), d = pr(x0, y1, z0);
      if (f.side && x0 > 0) poly(s, [a, pr(x0, y0, z1), pr(x0, y1, z1), d], f.side);
      if (f.side && x1 < 0) poly(s, [b, pr(x1, y0, z1), pr(x1, y1, z1), c], f.side);
      if (f.top && y0 > 0) poly(s, [a, b, pr(x1, y0, z1), pr(x0, y0, z1)], f.top);
      if (f.under && y1 < 0) poly(s, [d, c, pr(x1, y1, z1), pr(x0, y1, z1)], f.under);
      if (f.front) poly(s, [a, b, c, d], f.front);
      return { x: a[0], y: a[1], w: b[0] - a[0], h: d[1] - a[1] };
    }

    //  The hero card floats over the left and middle, so whatever should be
    //  seen — laptop, lamp, landmark tower, the signs — lives in the right-hand
    //  third, the easel in the strip left of the card, and the moon and the
    //  hanging plants in the band above it. A phone has none of that room:
    //  there the laptop sits under the card.
    function layout() {
      var wide = W >= 240;
      cam.f = wide ? H : Math.min(H * 0.74, W * 1.6);
      cam.cx = W / 2;
      cam.cy = H * (wide ? 0.4 : 0.53);
      //  the window spans the middle of a wide screen and all of a phone's
      var span = wide ? [0.2, 0.8] : [-0.04, 1.04];
      WIN.x0 = (W * span[0] - cam.cx) * ROOM.back / cam.f;
      WIN.x1 = (W * span[1] - cam.cx) * ROOM.back / cam.f;
      ROOM.left = WIN.x0 - (wide ? 0.75 : 0.4);
      ROOM.right = WIN.x1 + 0.4;
      DESK.x1 = (W / 2 + 24) * DESK.z / cam.f;
      DESK.x0 = -DESK.x1;
      var ww = WIN.x1 - WIN.x0;

      var lz = 0.92, lx = ((wide ? W * 0.755 : W / 2) - cam.cx) * lz / cam.f;
      var l = {
        wide: wide,
        lap: { x: lx, z: lz },
        mug: { x: lx - (wide ? 0.31 : 0.27), z: lz - 0.1 },
        lamp: { x: lx + (wide ? 0.5 : 0.62), z: lz + 0.32 },
        books: { x: -0.74, z: 1.1 },
        plant: { x: -0.97, z: 1.3 },
        note: { x: -0.47, z: 0.72 },
        posts: wide ? [WIN.x0 + ww / 3, WIN.x0 + ww * 2 / 3] : [WIN.x0 + ww * 0.2, WIN.x0 + ww * 0.8],
        transom: -0.82
      };
      var top = DESK.y - LAP.t - LAP.lid;
      var a = pr(lx - LAP.hw + 0.014, top + 0.013, lz), b = pr(lx + LAP.hw - 0.014, DESK.y - LAP.t - 0.024, lz);
      l.screen = { x: Math.round(a[0]), y: Math.round(a[1]) };
      l.screen.w = Math.round(b[0]) - l.screen.x;
      l.screen.h = Math.round(b[1]) - l.screen.y;
      var g0 = pr(WIN.x0, WIN.y0, ROOM.back + ROOM.thick), g1 = pr(WIN.x1, WIN.y1, ROOM.back + ROOM.thick);
      l.glass = { x0: g0[0], y0: g0[1], x1: g1[0], y1: g1[1] };
      //  across the street: the block with the signs as far right as the glass
      //  lets its roof board show, the landmark just left of it
      l.signsAt = wide ? Math.min(W * 0.722, g1[0] - 38) : W * 0.66;
      //  the mouth of the lamp's shade (see lamp()): the light comes from there
      l.head = pr(l.lamp.x - 0.3, DESK.y - 0.35, l.lamp.z - 0.15);
      l.towerAt = wide ? l.signsAt - 12 : W * 0.7;
      return l;
    }
    //  What the rim light comes from: the screen with the lamp off, the lamp on
    function source() {
      var s = L.screen;
      if (dark) return { x: s.x + s.w / 2, y: s.y + s.h / 2, reach: W * 0.5 };
      return { x: L.head[0], y: L.head[1] + 6, reach: W * 0.75 };
    }
    function rimAt(x, y) {
      var s = source(), dx = (x - s.x) / s.reach, dy = (y - s.y) / (s.reach * 0.7), d = Math.sqrt(dx * dx + dy * dy);
      return d < 0.95 ? K.rim : d < 1.25 ? K.rimLo : 0;
    }

    // =======================================================================
    //  5. City
    // =======================================================================
    function bakeCity() {
      seed = 4;
      blinks = []; beacons = []; stars = []; signs = [];
      skyArt = sheet(W, H);
      farArt = sheet(W, H + SLACK);
      midArt = sheet(W, H + SLACK);
      nearArt = sheet(W, H + SLACK);
      porchArt = sheet(W, H);

      sky(skyArt);
      var blocks = streets();
      blocks.sort(function (a, b) { return b.z0 - a.z0; });     // far to near
      blocks.forEach(drawBlock);
      track(midArt);
      if (L.wide) tree(nearArt);
      porch(porchArt);
      [skyArt, farArt, midArt, nearArt, porchArt].forEach(flush);
    }

    // ---- sky: dusk in flat bands from the top of the glass to the horizon
    function sky(s) {
      var y0 = L.glass.y0 - 4, y1 = cam.cy + 4, n = KSKY.length - 1, x, y;
      for (y = 0; y < s.h; y++) {
        var k = clamp((y - y0) / (y1 - y0), 0, 1) * n, step = Math.floor(k);
        var seam = clamp((k - step - 0.74) / 0.26, 0, 1);
        for (x = 0; x < s.w; x++) s.px[y * s.w + x] = KSKY[Math.min(n, step + (seam > bayer(x, y) ? 1 : 0))];
      }
      // long thin cloud in the next band's colour
      for (var c = 0; c < Math.round(W / 22); c++) {
        var u = 0.3 + r() * 0.6, cy = Math.round(y0 + u * (y1 - y0) * 0.95);
        var col = KSKY[Math.min(n, Math.round(u * n) + 1)], cx = between(-20, W), len = between(14, 46);
        rect(s, cx, cy, len, 1, col);
        if (r() > 0.5) rect(s, cx + between(3, 8), cy + 1, len - between(8, 14), 1, col);
      }
      var gw = L.glass.x1 - L.glass.x0, gh = cam.cy - L.glass.y0;
      moon(s, L.glass.x0 + gw * (L.wide ? 0.62 : 0.22), L.glass.y0 + gh * (L.wide ? 0.12 : 0.22));
      for (var i = 0; i < Math.round(gw * gh / 700); i++) {
        var st = {
          x: Math.floor(L.glass.x0 + r() * gw), y: Math.floor(L.glass.y0 + Math.pow(r(), 1.7) * gh * 0.75),
          p: r() * 6.28, v: 0.4 + r() * 1.4, big: r() > 0.88
        };
        dot(s, st.x, st.y, ink(r() > 0.6 ? CITY.star[0] : CITY.star[1]));
        if (st.big || r() > 0.65) stars.push(st);
      }
    }

    function moon(s, x, y) {
      var R = L.wide ? 6 : 5, halo = ink(CITY.halo), lit = ink(CITY.moon[0]), edge = ink(CITY.moon[1]);
      for (var j = -14; j <= 14; j++) {
        for (var i = -14; i <= 14; i++) {
          var d = Math.sqrt(i * i + j * j);
          if (d > R + 1 && 0.5 - (d - R) / 16 > bayer(x + i, y + j)) dot(s, x + i, y + j, halo);
        }
      }
      for (j = -R; j <= R; j++) {
        for (i = -R; i <= R; i++) {
          var a = i * i + j * j, b = (i - 2.6) * (i - 2.6) + (j + 1.8) * (j + 1.8);
          if (a <= R * R + 1 && b > (R - 0.7) * (R - 0.7)) dot(s, x + i, y + j, a > (R - 1.2) * (R - 1.2) ? edge : lit);
        }
      }
    }

    // ---- the blocks: three rows across the street, and the landmark
    //  Each row is laid along x at its own depth, wide enough to fill the
    //  glass; the near row keeps a gap in the middle to look down.
    function streets() {
      var out = [], gl = L.glass;
      function row(kind, z0, z1, w0, w1, h0, h1, gap) {
        var z = (z0 + z1) / 2, xa = (gl.x0 - 40 - cam.cx) * z / cam.f, xb = (gl.x1 + 40 - cam.cx) * z / cam.f;
        for (var x = xa; x < xb;) {
          var bw = between(w0, w1);
          out.push({ kind: kind, x0: x, x1: x + bw, z0: between(z0, z1), h: between(h0, h1) });
          x += bw + (r() < gap ? between(2, bw * 0.7) : between(0.4, 1.2));
        }
      }
      row("far", 240, 420, 18, 46, 28, 80, 0.15);
      row("mid", 85, 150, 10, 24, 16, 40, 0.3);

      //  The landmark: a stepped glass tower, far enough right to clear the card.
      //  The near block with the signs hides its foot, so its height is set
      //  from the screen: the lit tiers step up the pane above the transom and
      //  the spire tops out just under the head of the window.
      var lx = (L.towerAt - cam.cx) * 135 / cam.f, top = L.glass.y0, low = pr(0, L.transom, ROOM.back)[1];
      function tall(row, z) { return STREET - (row - cam.cy) * z / cam.f; }
      [[9, 0.92], [7, 0.7], [5, 0.5], [3, 0.33]].forEach(function (t, i) {
        var z = 135 + (9 - t[0]) * 0.8;
        out.push({ kind: "mid", tower: true, tier: i, x0: lx - t[0], x1: lx + t[0], z0: z, h: tall(top + (low - top) * t[1], z), d: t[0] * 1.6 });
      });
      out.push({ kind: "mid", spire: true, x0: lx, z0: 140.5, h: tall(top + (low - top) * 0.08, 140.5), foot: tall(top + (low - top) * 0.33, 140.5) });

      //  The near row, with the block that carries the signs at the right
      var mz = 34, mx = (L.signsAt - cam.cx) * mz / cam.f;
      var roofRow = cam.cy + (pr(0, L.transom, ROOM.back)[1] - cam.cy) * 1.0 - 4;
      var mark = { kind: "near", mark: true, x0: mx, x1: mx + 5.2, z0: mz, h: STREET - (roofRow - cam.cy) * mz / cam.f, d: 22 };
      out.push(mark);
      var nz = 32, xa = (gl.x0 - 40 - cam.cx) * nz / cam.f, xb = (gl.x1 + 40 - cam.cx) * nz / cam.f;
      for (var x = xa; x < xb;) {
        var bw = between(7, 16), z0 = between(28, 38);
        var clear = x + bw < mx - 1.5 - (x > 0 ? 6 : 0) || x > mx + 5.2 + 2;
        if (clear && Math.abs(x + bw / 2) > 4) out.push({ kind: "near", x0: x, x1: x + bw, z0: z0, h: between(16, 36) });
        x += bw + between(1.5, 5);
      }
      return out;
    }

    function drawBlock(b) {
      var s = b.kind === "far" ? farArt : b.kind === "mid" ? midArt : nearArt, k = KB[b.kind];
      if (b.spire) {
        var tip = pr(b.x0, STREET - b.h, b.z0), foot = pr(b.x0, STREET - b.foot, b.z0);
        line(s, tip[0], tip[1], foot[0], foot[1], ink("#5b4788"));
        beacons.push({ art: "mid", x: Math.round(tip[0]), y: Math.round(tip[1]), p: 0.2, big: true });
        return;
      }
      b.top = STREET - b.h;
      b.z1 = b.z0 + (b.d || (b.x1 - b.x0) * between(0.8, 1.6));
      b.id = Math.floor(r() * 997);
      b.floorH = b.tower ? 3.2 : b.kind === "near" ? between(2.8, 3.2) : between(3, 3.8);
      b.bay = b.tower ? 1.6 : b.kind === "near" ? between(1.4, 2) : between(1.8, 3.2);
      b.style = b.tower ? 0 : Math.floor(r() * 3);
      b.busy = b.tower ? 0.22 : b.kind === "far" ? between(0.05, 0.14) : b.kind === "near" ? between(0.28, 0.5) : between(0.12, 0.38);
      var tone1 = pick(LIT), tone2 = pick(LIT);
      b.lit = ink(tone1); b.lit2 = ink(tone2); b.litHex = tone1;
      b.dusk = !b.tower && b.kind !== "near" && r() < 0.45;
      var front = b.tower ? CITY.tower.map(function (c) { return ink(c); }) : b.dusk ? k.dusk : k.front;
      block(s, b.x0, b.top, b.z0, b.x1, STREET + 4, b.z1, {
        front: facade(b, front, "front"),
        side: facade(b, b.x0 > 0 ? k.sun : k.shade, b.x0 > 0 ? "sun" : "shade"),
        top: roof(b)
      });
      if (b.tower) {
        var e = pr(b.x0, b.top, b.z0), e2 = pr(b.x1, b.top, b.z0);
        rect(s, e[0], e[1], e2[0] - e[0], 1, ink(b.tier > 1 ? "#ffcf87" : "#ffb79c"));
        return;
      }
      if (b.mark) { signsFor(b); return; }
      if (b.kind !== "far") rooftop(s, b);
    }

    //  The shader for one face of a block. u runs along the face, v down from
    //  the roof, both in metres; windows are worked out from them, so they sit
    //  in perspective on side faces as well as on fronts.
    function facade(b, ramp, face) {
      var k = KB[b.kind], plane = face === "sun" ? b.x0 : b.x1;
      var glass = face === "sun" ? k.sunGlass : face === "front" && b.dusk ? k.duskGlass : k.glass;
      var rim = face === "shade" ? ramp[1] : k.rim;
      return function (sx, sy) {
        var u, v, z, p;
        if (face === "front") { p = atZ(sx, sy, b.z0); u = p[0] - b.x0; v = p[1] - b.top; z = b.z0; }
        else { p = atX(sx, sy, plane); u = p[1] - b.z0; v = p[0] - b.top; z = p[1]; }
        if (v < 0.45) return rim;                               // the parapet catches the light
        var lit = windowAt(b, face, u, v, z, sx, sy);
        if (lit) return lit === 1 ? glass : lit;
        return tone(ramp, 1 - v / (b.h * 0.9), sx, sy);        // a little lighter toward the sky
      };
    }

    //  0 for wall, 1 for unlit glass, or the colour of a lit window
    var PANES = [[0.18, 0.82, 0.3, 0.74], [0.08, 1, 0.34, 0.7], [0.3, 0.7, 0.12, 0.9]];   // punched, ribbon, tall
    function windowAt(b, face, u, v, z, sx, sy) {
      var fl, bay, inside, f = face === "front" ? 0 : 500, wu = 0, wv = 0;
      if (px(z) * b.floorH < 3.2) {                             // too far for real windows: a dotted grid
        if ((sy & 1) || (sx + (sy >> 1)) % 3) return 0;
        fl = sy >> 1; bay = Math.floor(sx / 3);
        inside = true;
      } else {
        var fv = v / b.floorH, fu = u / b.bay;
        fl = Math.floor(fv); fv -= fl;
        bay = Math.floor(fu); fu -= bay;
        var box = PANES[b.style];                               // [u0, u1, v0, v1] within a bay and a floor
        inside = fu > box[0] && fu < box[1] && fv > box[2] && fv < box[3];
        wu = (fu - box[0]) / (box[1] - box[0]);
        wv = (fv - box[2]) / (box[3] - box[2]);
      }
      if (!inside) return 0;
      var h = hash(b.id + f, fl, bay);
      if (h < b.busy) {
        if (px(z) * b.floorH > 12) {                            // close enough to see into
          if (b.style !== 1 && Math.abs(wu - 0.5) < 0.07) return 1;
          if (wv < 0.15 + hash(b.id, fl, bay + 4) * 0.4) return (sy & 1) ? 1 : b.lit2;
        }
        return hash(b.id + 3, fl, bay) > 0.8 ? b.lit2 : b.lit;
      }
      if (h > 0.985 && face !== "sun" && blinks.length < 1500) {
        blinks.push({ art: b.kind, x: sx, y: sy, c: b.litHex, p: hash(b.id, fl, bay + 9) * 40, v: 7 + hash(b.id, bay, fl) * 16 });
      }
      return 1;
    }

    function roof(b) {
      var k = KB[b.kind];
      return function (sx, sy) {
        var p = atY(sx, sy, b.top);
        var edge = Math.min(p[0] - b.x0, b.x1 - p[0], p[1] - b.z0, b.z1 - p[1]);
        if (edge < 0.4) return k.rim;
        return tone(k.roof, 0.3 + (p[1] - b.z0) / (b.z1 - b.z0) * 0.6, sx, sy);
      };
    }

    //  On the roof: a water tower, a plant room, an aerial with a red light
    function rooftop(s, b) {
      var k = KB[b.kind], roll = r(), w = b.x1 - b.x0, d = b.z1 - b.z0;
      var x = b.x0 + between(1, Math.max(1.2, w - 4)), z = b.z0 + between(1, Math.max(1.2, d - 4));
      if (roll > 0.55 && w > 6) {
        var legs = b.top - 1.8;
        [0.2, 1.2, 2.2].forEach(function (lx) {
          var a = pr(x + lx, b.top, z), c = pr(x + lx, legs, z);
          line(s, a[0], a[1], c[0], c[1], k.front[0]);
        });
        block(s, x, legs - 2.4, z, x + 2.4, legs, z + 2.4, { front: tank(x, z, 2.4), side: k.shade[0], top: k.roof[0] });
        var cap = pr(x + 1.2, legs - 3.4, z + 1.2), l0 = pr(x - 0.15, legs - 2.4, z), l1 = pr(x + 2.55, legs - 2.4, z);
        poly(s, [cap, l1, l0], k.roof[1]);
        line(s, cap[0], cap[1], l1[0], l1[1], k.rim);
      } else if (roll > 0.25) {
        block(s, x, b.top - 2, z, x + between(2, 4), b.top, z + 2.5, { front: k.front[2], side: k.shade[1], top: k.roof[2] });
      } else {
        var bottom = pr(x, b.top, z), tip = pr(x, b.top - between(6, 12), z);
        line(s, bottom[0], bottom[1], tip[0], tip[1], k.front[1]);
        beacons.push({ art: b.kind, x: Math.round(tip[0]), y: Math.round(tip[1]), p: r() * 2 });
      }
    }
    //  A round tank: lit on the side to the sunset, banded with hoops
    function tank(x, z, w) {
      var k = KB.near;
      return function (sx, sy) {
        var p = atZ(sx, sy, z), u = (p[0] - x) / w;
        if (sy % 4 === 0) return k.front[0];
        return u > 0.72 ? k.sun[1] : u > 0.5 ? k.sun[0] : tone(k.roof, 0.6 - u, sx, sy);
      };
    }

    //  The block on the right with the signs: a JAZZ blade hung off its
    //  corner and a CAFE board on legs on its roof. The faces are painted per
    //  frame, since they flicker; only what holds them up is baked.
    function signsFor(b) {
      var blade = pr(b.x0 - 1.6, b.top + 1.4 * (34 / b.z0) + 1.2, b.z0 - 0.6);
      signs.push({ word: "JAZZ", x: Math.round(blade[0]), y: Math.round(blade[1]), w: 11, h: 35, ink: "#ff5fa8", edge: "#53f0e4" });
      rect(nearArt, blade[0] + 11, blade[1] + 1, 2, 34, ink("#0a0614"));          // its thickness
      var w = 27, h = 9, foot = pr(b.x0 + 0.4, b.top, b.z0 + 1.2), x = Math.round(foot[0]);
      var y = Math.round(foot[1]) - h - 4, leg = KB.near.front[0];
      rect(nearArt, x + 3, y + h, 1, 4, leg);
      rect(nearArt, x + w - 4, y + h, 1, 4, leg);
      rect(nearArt, x + 3, y + h + 2, w - 6, 1, leg);
      rect(nearArt, x + 1, y + 1, w, h, ink("#3a1c14"));                          // its back, offset
      signs.push({ word: "CAFE", x: x, y: y, w: w, h: h, across: true, ink: "#fff0c8", edge: "#ffc070", fill: "#f0843a" });
    }

    //  The elevated line, between the mid blocks and the near ones
    var RAIL = { z: 55, y: STREET - 17 };
    function track(s) {
      var a = pr(-200, RAIL.y, RAIL.z), deck = Math.max(2, Math.round(px(RAIL.z) * 0.6));
      rect(s, 0, a[1], s.w, 1, ink("#c25e74"));
      rect(s, 0, a[1] + 1, s.w, deck, ink("#121a30"));
      for (var x = -120; x < 120; x += 14) {
        var p = pr(x, RAIL.y, RAIL.z);
        if (p[0] > -4 && p[0] < s.w + 4) rect(s, p[0], p[1] + deck, Math.max(2, px(RAIL.z) * 0.9), s.h, ink("#121a30"));
      }
    }

    //  A street tree reaching in at the top left of the glass: a diagonal
    //  sweep of foliage. Leaves are speckle, not shapes — a coarse noise for
    //  the clusters, a fine one for single leaves — dark teal in the body and
    //  flecked with sunset on the side that faces the sky.
    function tree(s) {
      var ox = Math.round(L.glass.x0) - 2, oy = Math.round(L.glass.y0) - 2;
      var w = Math.round((L.glass.x1 - L.glass.x0) * 0.24), h = Math.round((cam.cy - L.glass.y0) * 0.75);
      var x0 = w, y0 = -3, x1 = -3, y1 = h, len = Math.sqrt((x1 - x0) * (x1 - x0) + (y1 - y0) * (y1 - y0));
      var nx = -(y1 - y0) / len, ny = (x1 - x0) / len;
      if (nx + ny < 0) { nx = -nx; ny = -ny; }
      var leaf = CITY.leaf.map(function (c) { return ink(c); }), bloom = CITY.bloom.map(function (c) { return ink(c); });
      line(s, ox + x1, oy + y1 - 6, ox + w * 0.55, oy + h * 0.3, leaf[0], 2);
      for (var y = 0; y < h + 4; y++) {
        for (var x = 0; x < w + 4; x++) {
          var side = (x - x0) * nx + (y - y0) * ny;
          var u = clamp(((x - x0) * (x1 - x0) + (y - y0) * (y1 - y0)) / (len * len), 0, 1);
          var thick = 9 + 7 * Math.sin(u * 3.14) - u * 3;
          var cluster = rnd(Math.floor(x / 3) * 17.3 + Math.floor(y / 3) * 91.7 + 401);
          var fleck = rnd(x * 7.1 + y * 33.9 + 977);
          var v = 1 - Math.abs(side) / thick + (cluster - 0.5) * 0.9 + (fleck - 0.5) * 0.35;
          if (v < 0.25) continue;
          var sun = side / thick + (fleck - 0.5) * 0.6;
          dot(s, ox + x, oy + y, sun > 0.35 ? bloom[sun > 0.75 ? 2 : sun > 0.52 ? 1 : 0]
            : leaf[clamp(Math.floor(v * 1.6 + bayer(x, y) * 0.8), 0, 2)]);
        }
      }
    }

    //  Our own balcony, just past the glass: a tiled floor running away from us
    //  and a railing at its edge. It is part of our building, so it does not
    //  slide with the parallax.
    function porch(s) {
      var z0 = ROOM.back + ROOM.thick, z1 = z0 + PORCH, y = ROOM.floor, top = y - 1.0;
      var tiles = CITY.porch.map(function (c) { return ink(c); }), seam = ink("#0b1324");
      poly(s, [pr(WIN.x0 - 1, y, z1), pr(WIN.x1 + 1, y, z1), pr(WIN.x1 + 1, y, z0), pr(WIN.x0 - 1, y, z0)], function (sx, sy) {
        var p = atY(sx, sy, y), fu = p[0] / 0.5 - Math.floor(p[0] / 0.5), fz = (p[1] - z0) / 0.5;
        if (fu < 0.08 || fz - Math.floor(fz) < 0.1) return seam;
        return tone(tiles, 0.3 + (p[1] - z0) / PORCH * 0.6, sx, sy);
      });
      var rail = ink(CITY.rail), rimc = ink(CITY.railTop);
      for (var x = WIN.x0 - 1; x < WIN.x1 + 1; x += 0.15) {
        var a = pr(x, top, z1), b = pr(x, y, z1);
        rect(s, a[0], a[1], 1, b[1] - a[1], rail);
      }
      var t0 = pr(WIN.x0 - 1, top - 0.05, z1), t1 = pr(WIN.x1 + 1, top + 0.03, z1);
      rect(s, t0[0], t0[1], t1[0] - t0[0], Math.max(2, t1[1] - t0[1]), rail);
      rect(s, t0[0], t0[1], t1[0] - t0[0], 1, rimc);
      var b0 = pr(WIN.x0 - 1, y - 0.12, z1);
      rect(s, b0[0], b0[1], t1[0] - t0[0], 1, rail);
      for (x = WIN.x0 - 0.2; x < WIN.x1 + 1; x += 1.5) {                // posts
        var pa = pr(x, top - 0.05, z1), pb = pr(x, y, z1);
        rect(s, pa[0], pa[1], 2, pb[1] - pa[1], rail);
        dot(s, pa[0], pa[1], rimc);
      }
    }

    // =======================================================================
    //  6. Room
    // =======================================================================
    function bakeRoom() {
      seed = 900;
      bulbs = [];
      roomArt = sheet(W, H);
      var s = roomArt;
      shell(s);
      windowWall(s);
      fairyLights();
      if (L.wide) { shelf(s); painting(s); }
      hangingPlant(s, L.wide ? -0.05 : -0.42, 3.3, -0.78, 3);
      if (L.wide) hangingPlant(s, -0.75, 3.1, -0.98, 2);
      if (L.wide) easel(s);
      desk(s);
      if (L.wide) { plant(s); }
      lamp(s);
      if (L.wide) { bookPile(s); notebook(s); paints(s); brushJar(s); }
      laptop(s);
      mug(s);
      light(s);
      if (!dark) bulbOn(s);
      flush(s);
    }

    // ---- the walls, ceiling and floor: five planes meeting at the back wall
    function shell(s) {
      var B = ROOM.back, n = 0.15, l = ROOM.left, rt = ROOM.right, c = ROOM.ceil, f = ROOM.floor;
      var bl = pr(l, f, B), br = pr(rt, f, B), tl = pr(l, c, B), tr = pr(rt, c, B);
      //  the back wall is darker toward its corners
      poly(s, [tl, tr, br, bl], function (sx, sy) {
        var p = atZ(sx, sy, B);
        if (p[1] > f - 0.1) return K.wall[0];                    // skirting
        var edge = Math.min(p[0] - l, rt - p[0], p[1] - c, f - p[1]);
        return tone(K.wall, 0.15 + clamp(edge / 0.8, 0, 1) * 0.8, sx, sy);
      });
      //  the side walls, the ceiling and the floor all brighten toward the window
      function depth(ramp) {
        return function (z, sx, sy, near) { return tone(ramp, clamp((z - 1.2) / (B - 1.2), 0, 1) * 0.85 + (near ? 0 : 0.1), sx, sy); };
      }
      var sideTone = depth(K.side), ceilTone = depth(K.ceil), floorTone = depth(K.floor);
      poly(s, [pr(l, c, n), tl, bl, pr(l, f, n)], function (sx, sy) {
        var p = atX(sx, sy, l);
        return p[0] > f - 0.1 ? K.wall[0] : sideTone(p[1], sx, sy);
      });
      poly(s, [tr, pr(rt, c, n), pr(rt, f, n), br], function (sx, sy) {
        var p = atX(sx, sy, rt);
        return p[0] > f - 0.1 ? K.wall[0] : sideTone(p[1], sx, sy);
      });
      poly(s, [pr(l, c, n), pr(rt, c, n), tr, tl], function (sx, sy) { return ceilTone(atY(sx, sy, c)[1], sx, sy); });
      poly(s, [bl, br, pr(rt, f, n), pr(l, f, n)], function (sx, sy) { return floorTone(atY(sx, sy, f)[1], sx, sy, true); });
      //  seams: panels on the walls, boards on the floor and ceiling, all
      //  running to the vanishing point
      var z, x;
      for (z = 0.9; z < B; z += 0.6) {
        var a = pr(l, c, z), b = pr(l, f - 0.1, z);
        line(s, a[0], a[1], b[0], b[1], K.side[0]);
        a = pr(rt, c, z); b = pr(rt, f - 0.1, z);
        line(s, a[0], a[1], b[0], b[1], K.side[0]);
      }
      for (x = l + 0.3; x < rt; x += 0.3) {
        var fa = pr(x, f, B), fb = pr(x, f, 0.3);
        line(s, fa[0], fa[1], fb[0], fb[1], K.seam);
      }
      for (x = l + 0.6; x < rt; x += 0.6) {
        var ca = pr(x, c, B), cb = pr(x, c, 0.3);
        line(s, ca[0], ca[1], cb[0], cb[1], K.ceil[0]);
      }
      //  the corners, a shade darker
      [[l, c], [rt, c], [l, f], [rt, f]].forEach(function (e) {
        var a = pr(e[0], e[1], B), b = pr(e[0], e[1], n);
        line(s, a[0], a[1], b[0], b[1], K.ceil[0]);
      });
    }

    // ---- the window: an opening as deep as the wall, its reveal catching the
    //      light, the glass at the outer face, posts and a transom through it
    function windowWall(s) {
      var B = ROOM.back, O = B + ROOM.thick, w = WIN;
      var i0 = pr(w.x0, w.y0, B), i1 = pr(w.x1, w.y0, B), i2 = pr(w.x1, w.y1, B), i3 = pr(w.x0, w.y1, B);
      var o0 = pr(w.x0, w.y0, O), o1 = pr(w.x1, w.y0, O), o2 = pr(w.x1, w.y1, O), o3 = pr(w.x0, w.y1, O);
      var fr = K.frame;
      poly(s, [i0, i1, o1, o0], fr[0]);                           // head: in its own shadow
      poly(s, [i0, o0, o3, i3], function (sx, sy) {               // left jamb, facing the light
        var p = atX(sx, sy, w.x0);
        return tone(fr, 0.5 + (p[1] - B) / ROOM.thick * 0.4, sx, sy);
      });
      poly(s, [o1, i1, i2, o2], fr[1]);                           // right jamb
      poly(s, [i3, i2, o2, o3], function (sx, sy) {               // sill, the sunset lying on it
        var p = atY(sx, sy, w.y1);
        return p[1] > O - 0.07 ? K.sill : tone(fr, 0.55, sx, sy);
      });
      //  the frame's edge on the room side, and its rim where the screen catches it
      line(s, i0[0], i0[1], i1[0], i1[1], fr[3]);
      line(s, i0[0], i0[1], i3[0], i3[1], fr[3]);
      line(s, i1[0], i1[1], i2[0], i2[1], fr[0]);
      line(s, i3[0], i3[1], i2[0], i2[1], K.sill);

      poly(s, [o0, o1, o2, o3], GLASS);
      //  two long glints across each pane, faint
      var glint = ink(P.glint, dark ? 18 : 34);
      for (var k = 0; k < 3; k++) {
        var gx = o0[0] + (o1[0] - o0[0]) * (0.2 + k * 0.33);
        for (var j = 0; j < (o3[1] - o0[1]) * 0.45; j++) {
          var gy = o0[1] + (o3[1] - o0[1]) * 0.3 + j;
          rect(s, gx - (j >> 1), gy, 6, 1, glint);
          rect(s, gx - (j >> 1) + 9, gy, 2, 1, glint);
        }
      }

      //  the transom, then the posts in front of it, each a box in the reveal
      var ty = L.transom, zf = B + 0.03;
      block(s, w.x0, ty, zf, w.x1, ty + 0.07, O, { front: fr[2], under: fr[0] });
      var t0 = pr(w.x0, ty + 0.07, zf), t1 = pr(w.x1, ty + 0.07, zf);
      poly(s, [[t0[0], t0[1] - 1], [t1[0], t1[1] - 1], [t1[0], t1[1]], [t0[0], t0[1]]], function (sx, sy) { return rimAt(sx, sy) || fr[3]; });
      L.posts.forEach(function (x) {
        block(s, x - 0.05, w.y0, zf, x + 0.05, w.y1, O, {
          front: function (sx, sy) {
            var p = atZ(sx, sy, zf), u = (p[0] - (x - 0.05)) / 0.1;
            return u < 0.2 ? fr[3] : tone(fr, 0.55, sx, sy);
          },
          side: function (sx, sy) { return rimAt(sx, sy) || fr[1]; }
        });
      });
    }

    //  A string of bulbs slung under the head of the window. The wire and the
    //  bulbs are painted per frame, so only their places are worked out here.
    function fairyLights() {
      var z = ROOM.back - 0.06, x0 = WIN.x0 + 0.3, x1 = WIN.x1 - 0.3, spans = L.wide ? 4 : 3, step = 0.035;
      for (var sp = 0; sp < spans; sp++) {
        var a = x0 + (x1 - x0) * sp / spans, b = x0 + (x1 - x0) * (sp + 1) / spans, n = 0;
        for (var x = a; x < b; x += step, n++) {
          var u = (x - a) / (b - a), p = pr(x, WIN.y0 + 0.05 + 0.22 * 4 * u * (1 - u), z);
          bulbs.push({ x: Math.round(p[0]), y: Math.round(p[1]), lamp: n % 5 === 2, p: r() * 6.28, k: bulbs.length });
        }
      }
    }

    //  A shelf on the right-hand wall, with the books standing spine-out
    function shelf(s) {
      var x1 = ROOM.right, x0 = x1 - 0.24, y = -0.86, z0 = 3.15, z1 = 4.15, wood = K.wood;
      var z = z1 - 0.06, n = 0;
      while (z > z0 + 0.12) {                                     // far to near
        var bw = between(0.035, 0.06), bh = between(0.2, 0.3), c = K.books[n % K.books.length];
        block(s, x0 + 0.03, y - bh, z - bw, x1 - 0.02, y, z, {
          front: c,
          side: (function (cc, top) {
            return function (sx, sy) {
              var p = atX(sx, sy, x0 + 0.03);
              return p[0] - top < 0.025 ? (rimAt(sx, sy) || K.page[1]) : Math.abs(p[0] - (top + bh * 0.3)) < 0.012 ? K.page[0] : cc;
            };
          })(c, y - bh)
        });
        z -= bw + (r() > 0.85 ? 0.03 : 0.002); n++;
      }
      block(s, x0, y, z0, x1, y + 0.035, z1, { front: wood[2], side: function (sx, sy) { return rimAt(sx, sy) || wood[2]; }, under: wood[0] });
      // a little cactus at the near end
      var cz = z0 + 0.08, pot = pr(x0 + 0.1, y, cz), k = px(cz);
      rect(s, pot[0] - 0.04 * k, pot[1] - 0.06 * k, 0.08 * k, 0.06 * k, K.pot[1]);
      rect(s, pot[0] - 0.012 * k, pot[1] - 0.16 * k, 0.03 * k, 0.1 * k, K.leaf[1]);
      rect(s, pot[0] - 0.012 * k, pot[1] - 0.16 * k, 1, 0.1 * k, K.leaf[2]);
    }

    //  A small painted landscape on the right-hand wall, hung in perspective:
    //  each pixel looks up its own spot on the canvas
    function painting(s) {
      var x = ROOM.right, z0 = 3.3, z1 = 3.95, y0 = -0.52, y1 = -0.12;
      var sky = (dark ? ["#2d2a59", "#623e71", "#a85477", "#e3776a"] : ["#4a7ab0", "#8ab4c8", "#f0b090", "#f8d098"]).map(function (c) { return ink(c); });
      var hill = ink(dark ? "#3a3560" : "#5d6f96"), near = ink(dark ? "#183a40" : "#2f6a58"), lake = ink(dark ? "#c86a7a" : "#9cc4dc");
      poly(s, [pr(x, y0, z0), pr(x, y0, z1), pr(x, y1, z1), pr(x, y1, z0)], function (sx, sy) {
        var p = atX(sx, sy, x), u = (p[1] - z0) / (z1 - z0), v = (p[0] - y0) / (y1 - y0);
        if (u < 0.07 || u > 0.93 || v < 0.09 || v > 0.91) return u < 0.07 ? (rimAt(sx, sy) || K.wood[2]) : K.wood[1];
        var su = (u - 0.07) / 0.86, sv = (v - 0.09) / 0.82;
        if (sv > 0.78 && sv < 0.86 && su > 0.2 && su < 0.75) return lake;
        if (sv > 0.62 + 0.08 * Math.sin(su * 9)) return near;
        if (sv > 0.4 + 0.22 * Math.abs(((su * 3 + 0.2) % 1) - 0.5)) return hill;
        return tone(sky, sv * 1.5, sx, sy);
      });
    }

    //  A pot on three cords from the ceiling: seen from below, so its underside
    //  shows; leaves heaped over the rim and vines trailing past it
    function hangingPlant(s, x, z, y, vines) {
      var k = px(z), rim = pr(x, y, z), foot = pr(x, y + 0.18, z), hook = pr(x, ROOM.ceil, z);
      var rw = 0.16 * k, fw = 0.1 * k, cord = ink(P.cord);
      line(s, hook[0], hook[1], rim[0] - rw, rim[1], cord);
      line(s, hook[0], hook[1], rim[0] + rw, rim[1], cord);
      line(s, hook[0], hook[1], rim[0], rim[1] - 0.03 * k, cord);
      for (var n = 0; n < 40; n++) {                                 // the heap
        var u = r() * 2 - 1, lx = rim[0] + u * rw * 1.15, ly = rim[1] - r() * 0.12 * k * (1 - u * u);
        rect(s, lx, ly, 2, 1, K.leaf[ly < rim[1] - 0.05 * k ? 2 : r() > 0.5 ? 1 : 0]);
      }
      poly(s, [[rim[0] - rw, rim[1]], [rim[0] + rw, rim[1]], [foot[0] + fw, foot[1]], [foot[0] - fw, foot[1]]], function (sx, sy) {
        var u = (sx + 0.5 - rim[0]) / rw;
        return u > 0.45 ? (rimAt(sx, sy) || K.pot[2]) : tone(K.pot, 0.45 + u * 0.4, sx, sy);
      });
      var under = (pr(x, y + 0.18, z - 0.1)[1] - pr(x, y + 0.18, z + 0.1)[1]) / 2;
      oval(s, foot[0], foot[1], fw, Math.max(1, Math.abs(under)), K.pot[0]);
      rect(s, rim[0] - rw, rim[1], rw * 2, 1, K.pot[2]);
      for (n = 0; n < vines; n++) {                                  // trailing vines
        var vx = rim[0] + (n % 2 ? 1 : -1) * rw * between(0.6, 1), len = between(0.1, 0.24) * k;
        for (var j = 0; j < len; j++) {
          var sx = vx + Math.round(Math.sin(j * 0.45 + n) * 1.2);
          dot(s, sx, rim[1] + 1 + j, K.leaf[0]);
          if (j % 3 === 1) rect(s, sx + (j % 2 ? 1 : -2), rim[1] + 1 + j, 2, 1, K.leaf[j % 6 === 1 ? 2 : 1]);
        }
      }
    }

    // ---- the desk: one plane running away from us, its planks meeting at the
    //      vanishing point, lit by the screen (or the lamp) and the sunset
    function desk(s) {
      var y = DESK.y, B = DESK.z, near = 0.15;
      var glow = dark
        ? { x: L.lap.x, z: L.lap.z - 0.12, r: 0.55 }
        : { x: L.lamp.x - 0.3, z: L.lamp.z - 0.12, r: 0.75 };
      poly(s, [pr(DESK.x0, y, B), pr(DESK.x1, y, B), pr(DESK.x1, y, near), pr(DESK.x0, y, near)], function (sx, sy) {
        var p = atY(sx, sy, y), x = p[0], z = p[1];
        var plank = Math.floor((x - DESK.x0) / 0.24), streak = hash(plank, Math.floor(z * 9), 3);
        var v = 0.2 + (z - 0.6) / (B - 0.6) * 0.35 + (streak > 0.86 ? 0.12 : 0);
        var dx = (x - glow.x) / glow.r, dz = (z - glow.z) / (glow.r * 0.7), d = Math.sqrt(dx * dx + dz * dz);
        v += Math.floor(clamp(1 - d, 0, 1) * 4 + bayer(sx, sy)) / 4 * 0.5;
        return tone(K.desk, v, sx, sy);
      });
      for (var x = DESK.x0 + 0.24; x < DESK.x1; x += 0.24) {
        var a = pr(x, y, B), b = pr(x, y, near);
        line(s, a[0], a[1], b[0], b[1], K.deskSeam);
      }
      //  the far edge, catching the sunset from the window
      var e0 = pr(DESK.x0, y, B), e1 = pr(DESK.x1, y, B);
      rect(s, e0[0], e0[1] - 1, e1[0] - e0[0], 1, K.deskEdge);
      rect(s, e0[0], e0[1], e1[0] - e0[0], 1, K.desk[3]);
    }

    //  A soft shadow on the desk around a footprint, falling toward us: the
    //  light behind everything is the window
    function shadow(s, x0, z0, x1, z1) {
      var y = DESK.y;
      poly(s, [pr(x0 - 0.02, y, z1), pr(x1 + 0.02, y, z1), pr(x1 + 0.05, y, z0 - 0.07), pr(x0 - 0.01, y, z0 - 0.07)], function (sx, sy) {
        return (sx + sy) & 1 ? K.shadow : 0;
      });
    }

    //  A vertical cylinder standing on the desk, shaded round; its top shows
    //  as an ellipse, since everything on the desk is below the eye
    function cylinder(s, x, z, rad, y0, y1, ramp, lip) {
      var t = pr(x, y0, z), b = pr(x, y1, z), rx = rad * px(z);
      var ryT = Math.max(1, (pr(x, y0, z - rad)[1] - pr(x, y0, z + rad)[1]) / 2);
      var ryB = Math.max(1, (pr(x, y1, z - rad)[1] - pr(x, y1, z + rad)[1]) / 2);
      var body = function (sx, sy) {
        var u = (sx + 0.5 - t[0]) / rx;
        return u > 0.62 ? (rimAt(sx, sy) || ramp[2]) : tone(ramp, 0.5 + u * 0.45 - u * u * 0.3, sx, sy);
      };
      oval(s, b[0], b[1], rx, ryB, body);
      poly(s, [[t[0] - rx, t[1]], [t[0] + rx, t[1]], [b[0] + rx, b[1]], [b[0] - rx, b[1]]], body);
      oval(s, t[0], t[1], rx, ryT, lip || ramp[2]);
      return { x: t[0], y: t[1], rx: rx, ry: ryT, by: b[1] };
    }

    function plant(s) {
      var p = L.plant, k = px(p.z), base = pr(p.x, DESK.y - 0.13, p.z);
      shadow(s, p.x - 0.08, p.z - 0.08, p.x + 0.08, p.z + 0.08);
      // leaves: thin arcs thrown out of the pot, back ones darker
      for (var n = 0; n < 15; n++) {
        var a = -1.57 + (n - 7) * 0.2 + (r() - 0.5) * 0.18;
        var len = (0.3 + r() * 0.2 - Math.abs(n - 7) * 0.01) * k, droop = (0.1 + Math.abs(n - 7) * 0.025) * k;
        var shade = K.leaf[(n * 2) % 3];
        for (var j = 0; j <= 24; j++) {
          var u = j / 24, lx = base[0] + Math.cos(a) * len * u, ly = base[1] + Math.sin(a) * len * u + droop * u * u;
          var t = u < 0.2 ? 1 : u < 0.75 ? 3 : u < 0.92 ? 2 : 1;
          rect(s, Math.round(lx - t / 2), Math.round(ly), t, 2, shade);
          if (t === 3) dot(s, lx, ly, K.leaf[Math.min(2, ((n * 2) % 3) + 1)]);
        }
      }
      cylinder(s, p.x, p.z, 0.075, DESK.y - 0.14, DESK.y, K.pot, K.leaf[0]);
    }

    //  Four books in a pile, each a box: the cover on top, the spine to us and
    //  the block of pages on the side that faces the middle of the room
    function bookPile(s) {
      var b = L.books, y = DESK.y;
      var pile = [[0.24, 0.036, 0.17, 0, 0], [0.21, 0.03, 0.15, 1, 0.02], [0.23, 0.04, 0.16, 3, -0.01], [0.18, 0.03, 0.13, 2, 0.03]];
      shadow(s, b.x, b.z, b.x + 0.25, b.z + 0.17);
      pile.forEach(function (bk) {
        var x0 = b.x + bk[4], z0 = b.z + (0.17 - bk[2]) / 2, c = K.books[bk[3]], top = y - bk[1];
        block(s, x0, top, z0, x0 + bk[0], y, z0 + bk[2], {
          front: function (sx, sy) {
            var p = atZ(sx, sy, z0), u = (p[0] - x0) / bk[0];
            return u > 0.12 && u < 0.4 && Math.abs(p[1] - (top + bk[1] / 2)) < 0.006 ? K.page[1] : c;
          },
          side: function (sx, sy) { return (sy & 1) ? K.page[0] : K.page[1]; },
          top: function (sx, sy) {
            var p = atY(sx, sy, top);
            return p[1] - z0 < 0.012 ? (rimAt(sx, sy) || K.page[1]) : c;
          }
        });
        y = top;
      });
    }

    //  An open sketchbook lying flat, and a pencil
    function notebook(s) {
      var n = L.note, y = DESK.y - 0.004, x0 = n.x, x1 = n.x + 0.38, z0 = n.z, z1 = n.z + 0.24, mid = (x0 + x1) / 2;
      shadow(s, x0, z0, x1, z1);
      poly(s, [pr(x0, y, z1), pr(x1, y, z1), pr(x1, y, z0), pr(x0, y, z0)], function (sx, sy) {
        var p = atY(sx, sy, y), u = p[0], z = p[1];
        if (Math.abs(u - mid) < 0.006) return K.wood[1];                 // the gutter
        var fz = (z - z0) / 0.026, ruled = fz - Math.floor(fz) < 0.16 && z > z0 + 0.03 && z < z1 - 0.03;
        var inset = u - x0 > 0.025 && x1 - u > 0.025 && (u < mid - 0.02 || u > mid + 0.02);
        if (ruled && inset && hash(Math.floor(fz), u < mid ? 1 : 2, 7) > 0.25) {
          var len = 0.3 + hash(Math.floor(fz), u < mid ? 3 : 4, 1) * 0.6;
          var lu = u < mid ? (u - x0) / (mid - x0) : (u - mid) / (x1 - mid);
          if (lu < len) return K.wood[1];
        }
        return dark ? K.page[0] : K.page[1];
      });
      var a = pr(mid + 0.04, y, z0 + 0.05), b = pr(x1 - 0.03, y, z0 + 0.16);
      line(s, a[0], a[1], b[0], b[1], ink(dark ? "#c86a5a" : "#f0905a"));
      dot(s, a[0], a[1], K.wood[0]);
    }

    //  Paint colours, the same tubes in both themes; at night they sit in the
    //  dark of the room, so they are drawn a third of the way into it
    var PAINT = ["#e0566f", "#ffd27a", "#4f8fd8", "#6fe3a1", "#f08a3a"];
    function paintInk(c) { return ink(dark ? toward(c, "#0f2830", 0.3) : c); }

    //  A studio easel on the floor in the far left corner: an A-frame with a
    //  mast, a ledge, and on it a canvas half painted with this very view —
    //  the sunset over the roofs on the left, bare linen and pencil on the
    //  right. It stands in the strip the hero card leaves free on its left.
    function easel(s) {
      var z = 2.75, x = (W * 0.076 - cam.cx) * z / cam.f, F = ROOM.floor, wood = K.easel;
      var ledge = -0.16, cw = 0.27, ch = 0.6, cz = z - 0.06, rimc = K.sill;
      var apex = pr(x, F - 1.95, z + 0.03), back = pr(x, F, z + 0.62);
      line(s, back[0], back[1], apex[0], apex[1], wood[0], 2);
      var foot = pr(x, F - 0.3, z), top = pr(x, -0.9, z);
      line(s, foot[0], foot[1], top[0], top[1], wood[1], 2);
      line(s, top[0] + 1, top[1], foot[0] + 1, foot[1], rimc);
      [-0.36, 0.36].forEach(function (dx) {
        var f = pr(x + dx, F, z - 0.12);
        line(s, f[0], f[1], apex[0], apex[1], wood[1], 2);
        line(s, f[0] + (dx > 0 ? 1 : 0), f[1], apex[0] + (dx > 0 ? 1 : 0), apex[1], dx > 0 ? rimc : wood[2]);
      });

      //  the painting: worked out per pixel from where it falls on the canvas
      var sky = ["#272552", "#4b386c", "#7e4878", "#b55a77", "#df6f6c", "#ee8268"].map(paintInk);
      var sun = paintInk("#ffd6a0"), blockInk = paintInk("#1d2846"), lit = paintInk("#ffe2a6");
      var linen = [paintInk("#bdb8a4"), paintInk("#e4dec8")], pencil = paintInk("#7a7468"), edge = paintInk("#a8a08a");
      block(s, x - cw, ledge - ch, cz, x + cw, ledge, cz + 0.03, {
        front: function (sx, sy) {
          var p = atZ(sx, sy, cz), u = (p[0] - (x - cw)) / (2 * cw), v = (p[1] - (ledge - ch)) / ch;
          if (u < 0.03 || u > 0.97 || v < 0.03 || v > 0.97) return edge;
          var col = Math.floor(u * 9), roofs = 0.56 + 0.2 * hash(col, 5, 1);
          var reach = 0.66 + 0.07 * Math.sin(v * 9) + (hash(Math.floor(v * 30), 1, 2) - 0.5) * 0.08;
          if (u > reach) {                                        // not painted yet
            var gu = u * 9 - col;
            if (Math.abs(v - roofs) < 0.014 || (v > roofs && (gu < 0.06 || gu > 0.94))) return pencil;
            return tone(linen, 0.6 + (u - reach) * 0.8, sx, sy);
          }
          if (v > roofs) return hash(Math.floor(u * 40), Math.floor(v * 30), 3) > 0.84 ? lit : blockInk;
          var du = (u - 0.34) * 1.3, dv = v - 0.46;
          if (du * du + dv * dv < 0.006) return sun;
          return tone(sky, v / roofs * 1.05, sx, sy);
        },
        side: function (sx, sy) { return (sy & 1) ? edge : linen[0]; }
      });
      //  the ledge it rests on, and a brush left lying on it
      block(s, x - 0.38, ledge, z - 0.1, x + 0.38, ledge + 0.035, z + 0.01, { front: wood[1], under: wood[0] });
      var l0 = pr(x - 0.38, ledge, z - 0.1), l1 = pr(x + 0.38, ledge, z - 0.1);
      rect(s, l0[0], l0[1], l1[0] - l0[0], 1, wood[2]);
      var b0 = pr(x - 0.05, ledge - 0.012, z - 0.06), b1 = pr(x + 0.22, ledge - 0.012, z - 0.06);
      line(s, b0[0], b0[1], b1[0], b1[1], paintInk("#c84a3a"));
      dot(s, b1[0], b1[1], paintInk("#c0c8cc"));
      dot(s, b1[0] + 1, b1[1], paintInk(PAINT[4]));
      //  the clamp that holds the canvas at the top
      var c0 = pr(x - 0.05, ledge - ch - 0.04, cz), c1 = pr(x + 0.05, ledge - ch + 0.02, cz);
      rect(s, c0[0], c0[1], c1[0] - c0[0], c1[1] - c0[1], wood[1]);
      rect(s, c0[0], c0[1], c1[0] - c0[0], 1, rimc);
    }

    //  One brush: a handle, a band of metal, the bristles, dipped in a colour
    function brush(s, a, b, handle, paint) {
      var p = pr(a[0], a[1], a[2]), q = pr(b[0], b[1], b[2]);
      var lerp = function (t) { return [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]; };
      var f = lerp(0.72), h = lerp(0.84);
      line(s, p[0], p[1], f[0], f[1], handle, 2);
      line(s, f[0], f[1], h[0], h[1], ink(dark ? "#7f9aa0" : "#d0dade"), 2);
      line(s, h[0], h[1], q[0], q[1], paint);
    }

    //  On the desk beside the sketchbook: three tubes of paint lying where
    //  they were dropped, a squeezed-out blob, and two brushes
    function paints(s) {
      var y = DESK.y, d = 0.024, len = 0.09, ox = Math.min(L.note.x + 0.4, L.mug.x - 0.16);   // clear of the mug
      [[ox - 0.02, 1.1, 2], [ox + 0.03, 1.055, 1], [ox - 0.05, 1.0, 0]].forEach(function (t) {
        var x0 = t[0], z0 = t[1], c = paintInk(PAINT[t[2]]), cap = ink(dark ? "#1a2228" : "#2a3440"), label = paintInk("#eef3f2");
        var crimp = ink(dark ? "#6f8a90" : "#b8c4c8");
        var tube = function (u, sx, sy) {
          if (u < 0.14) return cap;
          if (u > 0.9) return (sx & 1) ? crimp : label;
          if (u > 0.4 && u < 0.7) return label;
          return c;
        };
        shadow(s, x0, z0, x0 + len, z0 + d);
        block(s, x0, y - d, z0, x0 + len, y, z0 + d, {
          front: function (sx, sy) { return tube((atZ(sx, sy, z0)[0] - x0) / len, sx, sy); },
          top: function (sx, sy) {
            var p = atY(sx, sy, y - d), u = (p[0] - x0) / len;
            return p[1] - z0 < d * 0.4 && u > 0.14 && u < 0.9 ? (rimAt(sx, sy) || label) : tube(u, sx, sy);
          },
          side: cap
        });
      });
      var blob = pr(ox + 0.07, y, 1.0);
      oval(s, blob[0], blob[1], 2.5, 1.5, paintInk(PAINT[0]));
      dot(s, blob[0] - 1, blob[1] - 1, paintInk("#ffb0b8"));
      brush(s, [ox + 0.03, y - 0.006, 0.93], [ox + 0.06, y - 0.006, 0.76], paintInk("#2a2a3a"), paintInk(PAINT[2]));
      brush(s, [ox - 0.01, y - 0.006, 0.95], [ox + 0.03, y - 0.006, 0.79], paintInk("#e0b050"), paintInk(PAINT[0]));
    }

    //  A glass jar of brushes, bristles up, at the near left of the desk
    function brushJar(s) {
      var x = L.note.x - 0.13, z = 0.86, y = DESK.y, h = 0.11, top = y - h;
      shadow(s, x - 0.05, z - 0.05, x + 0.05, z + 0.05);
      var handles = ["#c84a3a", "#e0b050", "#2a2a3a", "#c84a3a"];
      [[-0.06, -0.012], [0.05, 0.01], [-0.015, 0.004], [0.025, -0.008]].forEach(function (lean, i) {
        brush(s, [x + lean[1], top + 0.01, z], [x + lean[0], top - 0.2 + i * 0.015, z - 0.01], paintInk(handles[i]), paintInk(PAINT[i + 1]));
      });
      var c = cylinder(s, x, z, 0.045, top, y, K.jar, K.water);
      rect(s, c.x - c.rx, c.y + (c.by - c.y) * 0.45, c.rx * 2, 1, K.jar[2]);   // the water line
    }

    function lamp(s) {
      var b = L.lamp, y = DESK.y, m = K.metal;
      shadow(s, b.x - 0.08, b.z - 0.08, b.x + 0.08, b.z + 0.08);
      cylinder(s, b.x, b.z, 0.08, y - 0.025, y, m);
      var hinge = pr(b.x, y - 0.03, b.z), elbow = pr(b.x + 0.05, y - 0.36, b.z + 0.05);
      var head3 = [b.x - 0.25, y - 0.47, b.z - 0.1], head = pr(head3[0], head3[1], head3[2]);
      [[2, m[0]], [1, m[2]]].forEach(function (pass) {
        line(s, hinge[0], hinge[1], elbow[0], elbow[1], pass[1], pass[0]);
        line(s, elbow[0], elbow[1], head[0], head[1], pass[1], pass[0]);
      });
      oval(s, elbow[0], elbow[1], 2, 2, m[0]);
      //  the shade: a cone from the head toward the desk, tipped a little at us
      var mouth3 = [head3[0] - 0.05, head3[1] + 0.12, head3[2] - 0.05], mouth = pr(mouth3[0], mouth3[1], mouth3[2]);
      var ax = mouth[0] - head[0], ay = mouth[1] - head[1], al = Math.sqrt(ax * ax + ay * ay) || 1;
      ax /= al; ay /= al;
      var nx = -ay, ny = ax, R = 0.085 * px(mouth3[2]), ra = 1.6;
      poly(s, [[head[0] + nx * ra, head[1] + ny * ra], [mouth[0] + nx * R, mouth[1] + ny * R], [mouth[0] - nx * R, mouth[1] - ny * R], [head[0] - nx * ra, head[1] - ny * ra]], function (sx, sy) {
        var u = ((sx + 0.5 - head[0]) * nx + (sy + 0.5 - head[1]) * ny) / R;
        return u < -0.55 ? (rimAt(sx, sy) || m[2]) : tone(m, 0.55 - u * 0.4, sx, sy);
      });
      oval(s, head[0], head[1], 2.5, 2.5, m[0]);
      oval(s, mouth[0], mouth[1], R, R * 0.42, m[1], nx, ny);
      oval(s, mouth[0] + ax, mouth[1] + ay, R - 1, R * 0.42 - 0.6, K.inside, nx, ny);
      L.head = mouth;
      L.headAxis = [nx, ny, R];
    }
    //  With the lamp on, the mouth of the shade burns white and haloes
    function bulbOn(s) {
      var m = L.head, n = L.headAxis, halo = ink("#bff5e6");
      oval(s, m[0], m[1] + 2, n[2] + 4, n[2] * 0.42 + 4, function (x, y) {
        return (s.px[y * s.w + x] >>> 24) === 255 && ((x + y) & 1) ? halo : 0;
      }, n[0], n[1]);
      oval(s, m[0], m[1], n[2] - 1, n[2] * 0.42 - 0.6, ink("#ffffff"), n[0], n[1]);
    }

    function laptop(s) {
      var l = L.lap, x0 = l.x - LAP.hw, x1 = l.x + LAP.hw, y = DESK.y, t = LAP.t, zf = l.z - LAP.deck;
      shadow(s, x0, zf, x1, l.z + 0.02);
      //  the deck: a slab with the keyboard laid out on its top in perspective
      block(s, x0, y - t, zf, x1, y, l.z, {
        front: K.deck[0],
        side: function (sx, sy) { return rimAt(sx, sy) || K.deck[0]; },
        top: function (sx, sy) {
          var p = atY(sx, sy, y - t), u = p[0] - x0, w = l.z - p[1];
          if (w > 0.022 && w < 0.112 && u > 0.022 && u < LAP.hw * 2 - 0.022) {
            var ku = (u - 0.022) / 0.0181, kw = (w - 0.022) / 0.0182;
            if (ku - Math.floor(ku) > 0.16 && kw - Math.floor(kw) > 0.18) return dark && kw < 1 ? K.keyGlow : K.key;
          }
          if (w > 0.13 && w < 0.205 && Math.abs(u - LAP.hw) < 0.06) return K.pad;
          if (w > LAP.deck - 0.008) return rimAt(sx, sy) || K.deck[2];
          return tone(K.deck, 0.35 + w * 1.6, sx, sy);
        }
      });
      //  the lid, upright: a thin slab with the screen inset in its face
      var top = y - t - LAP.lid;
      block(s, x0, top, l.z, x1, y - t, l.z + 0.012, {
        front: K.lid[1],
        side: function (sx, sy) { return rimAt(sx, sy) || K.lid[0]; },
        top: K.lid[2]
      });
      var a = pr(x0, top, l.z), b = pr(x1, top, l.z);
      rect(s, a[0], a[1], b[0] - a[0], 1, K.lid[2]);
      var sc = L.screen;
      rect(s, sc.x - 1, sc.y - 1, sc.w + 2, sc.h + 2, K.lid[0]);
      rect(s, sc.x, sc.y, sc.w, sc.h, ink("#0b1a20"));
      dot(s, (a[0] + b[0]) / 2, a[1] + 1, ink("#7fe8c8"));              // webcam light
    }

    function mug(s) {
      var m = L.mug, y = DESK.y, top = y - 0.1;
      shadow(s, m.x - 0.05, m.z - 0.05, m.x + 0.05, m.z + 0.05);
      var c = cylinder(s, m.x, m.z, 0.043, top, y, K.mug, K.mug[2]);
      oval(s, c.x, c.y + 0.5, c.rx - 1, Math.max(0.8, c.ry - 0.8), ink(P.coffee));
      //  the handle, on the side away from the screen
      var hx = c.x - c.rx, hy = c.y + (c.by - c.y) * 0.25, hh = (c.by - c.y) * 0.5, hw = Math.max(2, c.rx * 0.5);
      rect(s, hx - hw, hy, hw, 1, K.mug[1]);
      rect(s, hx - hw, hy, 1, hh, K.mug[1]);
      rect(s, hx - hw, hy + hh - 1, hw, 1, K.mug[0]);
      L.steam = { x: c.x, y: c.y };
    }

    //  Light the baked room. Each lamp is a falloff quantised into steps and
    //  dithered between them, so the pools of light have pixel-art edges rather
    //  than a smooth gradient laid over the top.
    function light(s) {
      var d8 = new Uint8ClampedArray(s.img.data.buffer), sc = L.screen, k = cam.f / 225, lamps = [];
      if (dark) {
        lamps.push({ x: sc.x + sc.w / 2, y: sc.y + sc.h * 0.75, rx: 120 * k, ry: 78 * k, c: [80, 228, 205], k: 0.7 });
        lamps.push({ x: (L.glass.x0 + L.glass.x1) / 2, y: L.glass.y1 + 8, rx: W * 0.6, ry: 40 * k, c: [236, 104, 124], k: 0.4 });
      } else {
        lamps.push({ x: L.head[0], y: L.head[1] + 10, rx: W * 0.95, ry: H, c: [200, 255, 236], k: 0.36 });
        lamps.push({ x: L.head[0], y: L.head[1] + 24 * k, rx: 84 * k, ry: 62 * k, c: [236, 255, 246], k: 0.5 });
      }
      var STEPS = 7;
      for (var y = 0; y < H; y++) {
        for (var x = 0; x < W; x++) {
          var i = (y * W + x) * 4;
          if (d8[i + 3] < 255) continue;                        // glass
          for (var n = 0; n < lamps.length; n++) {
            var l = lamps[n], dx = (x - l.x) / l.rx, dy = (y - l.y) / l.ry;
            var v = 1 - Math.sqrt(dx * dx + dy * dy);
            if (v <= 0) continue;
            v = Math.floor(v * STEPS + bayer(x, y)) / STEPS * l.k;
            for (var ch = 0; ch < 3; ch++) d8[i + ch] = d8[i + ch] + l.c[ch] * v * (0.16 + d8[i + ch] / 255 * 0.84) * 0.8;
          }
        }
      }
    }

    // =======================================================================
    //  7. Frame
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
    }

    function paintSky(t) {
      for (var k = 0; k < stars.length; k++) {
        var st = stars[k], on = Math.sin(t * st.v + st.p);
        if (st.big && on > -0.2) {                             // a four-point glint
          fill(st.x - 1, st.y, 3, 1, CITY.star[1]);
          fill(st.x, st.y - 1, 1, 3, CITY.star[1]);
          if (on > 0.5) {
            fill(st.x - 2, st.y, 5, 1, CITY.star[1]);
            fill(st.x, st.y - 2, 1, 5, CITY.star[1]);
          }
          fill(st.x, st.y, 1, 1, "#ffffff");
        } else if (!st.big && on > 0.55) fill(st.x, st.y, 1, 1, "#ffffff");
      }
      // a plane crossing high up, strobing
      var gl = L.glass, w = gl.x1 - gl.x0;
      var px0 = gl.x0 + Math.round((t * 4.2) % (w + 60)) - 30, py = Math.round(gl.y0 + (cam.cy - gl.y0) * 0.38 - (px0 - gl.x0) * 0.04);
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

    //  The train: five cars, each a box whose roof we look down on
    function train(t) {
      var dy = -shiftOf("mid"), z = RAIL.z, yb = RAIL.y, yt = yb - 3.2, len = 14, cars = 5;
      var span = 260, head = ((t * 22) % (span + cars * len)) - span / 2;
      for (var k = 0; k < cars; k++) {
        var x0 = head - (k + 1) * len, x1 = x0 + len - 0.6;
        var a = pr(x0, yt, z), b = pr(x1, yb, z), roofBack = pr(x0, yt, z + 3);
        if (b[0] < 0 || a[0] > W) continue;
        fill(a[0], roofBack[1] + dy, b[0] - a[0], a[1] - roofBack[1] + 1, "#7fd0c8");
        fill(a[0], a[1] + 1 + dy, b[0] - a[0], b[1] - a[1] - 1, "#2a4a5c");
        fill(a[0], b[1] - 2 + dy, b[0] - a[0], 1, "#e0566f");
        for (var wx = x0 + 1; wx < x1 - 1.5; wx += 2.6) {
          var wa = pr(wx, yt + 0.9, z), wb = pr(wx + 1.4, yt + 2, z);
          fill(wa[0], wa[1] + dy, Math.max(1, wb[0] - wa[0]), Math.max(1, wb[1] - wa[1]), "#ffe6a3");
        }
        if (k === 0) fill(b[0] - 1, b[1] - 3 + dy, 2, 1, "#fff6d0");
      }
    }

    function paintSign(s, t) {
      var y = s.y - shiftOf("near"), n;
      //  a tired tube on the neon, a rarer stutter on the board
      var dim = s.across
        ? (t % 13 > 9.3 && t % 13 < 9.42)
        : (t % 9 > 6.1 && t % 9 < 6.25) || (t % 9 > 6.45 && t % 9 < 6.55);
      if (!dim) {                                              // spill on the wall behind
        var glow = s.across ? s.fill : s.ink;
        g.globalAlpha = 0.13; fill(s.x - 3, y - 3, s.w + 6, s.h + 6, glow);
        g.globalAlpha = 0.12; fill(s.x - 1, y - 1, s.w + 2, s.h + 2, glow);
        g.globalAlpha = 1;
      }
      if (s.across) {
        fill(s.x, y, s.w, s.h, dim ? "#6a3424" : s.fill);
        fill(s.x, y, s.w, 1, dim ? "#7a4430" : s.edge);
        fill(s.x, y + s.h - 1, s.w, 1, "#a8481e");
        for (n = 0; n < s.word.length; n++) glyph(s.word[n], s.x + 2 + n * 6, y + 2, dim ? "#a06040" : s.ink);
        return;
      }
      var inkc = dim ? "#6a2a50" : s.ink, edge = dim ? "#1f5a66" : s.edge;
      fill(s.x, y, s.w, s.h, "#1a0c2c");
      fill(s.x, y, s.w, 1, edge);
      fill(s.x, y + s.h - 1, s.w, 1, edge);
      fill(s.x, y, 1, s.h, edge);
      fill(s.x + s.w - 1, y, 1, s.h, edge);
      for (n = 0; n < s.word.length; n++) glyph(s.word[n], s.x + 3, y + 3 + n * 8, inkc);
    }

    var BULB = ["#ffd27a", "#ff9fb8", "#9fe8ff", "#b8ffe0"];
    function paintFairy(t) {
      for (var k = 0; k < bulbs.length; k++) {
        var b = bulbs[k];
        fill(b.x, b.y, 1, 1, P.cord);
        if (!b.lamp) continue;
        var on = Math.sin(t * 1.3 + b.p) > -0.45, col = BULB[(b.k >> 3) % BULB.length];
        if (on) {
          g.globalAlpha = 0.22;
          fill(b.x - 2, b.y + 1, 5, 2, col);
          fill(b.x - 1, b.y, 3, 4, col);
          g.globalAlpha = 1;
        }
        fill(b.x, b.y + 1, 1, 2, on ? col : "#4a6a70");
      }
    }

    function paintSteam(t) {
      var m = L.steam;
      if (!m) return;
      for (var k = 0; k < 7; k++) {
        var u = ((t * 0.22 + k / 7) % 1);
        g.globalAlpha = 0.34 * Math.sin(u * 3.14);
        fill(m.x + Math.round(Math.sin(u * 7 + k) * 2.2), m.y - 3 - Math.round(u * 17), u > 0.5 ? 2 : 1, 1, "#e6fff6");
      }
      g.globalAlpha = 1;
    }

    // ---- The laptop: code typing itself on the left, a diffusion model
    //      sampling on the right with its loss going down underneath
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

    function paintScreen(t) {
      var s = L.screen, k;
      fill(s.x, s.y, s.w, s.h, "#0b1a20");
      fill(s.x, s.y, s.w, 4, "#16303a");                       // title bar
      fill(s.x + 2, s.y + 1, 1, 2, "#ff6b6b");
      fill(s.x + 4, s.y + 1, 1, 2, "#ffd166");
      fill(s.x + 6, s.y + 1, 1, 2, "#6fe3a1");
      fill(s.x + 12, s.y + 1, 14, 3, "#0b1a20");
      fill(s.x + 14, s.y + 2, 9, 1, "#7f9aa8");

      var pane = Math.min(30, Math.round(s.w * 0.38));
      var ex = s.x + 2, ew = s.w - pane - 5, ey = s.y + 6;
      var rows = Math.floor((s.h - 8) / 3);

      // how far the typing has got, in art pixels of text
      var typed = (t * 11 + 260) % CODE_LEN, at = 0, row = 0, left = typed;
      while (row < CODE.length - 1 && left > CODE[row].w + 5) { left -= CODE[row].w + 5; row++; }
      var first = Math.max(0, row - rows + 1);
      for (k = first; k <= row; k++) {
        var y = ey + (k - first) * 3, ln = CODE[k], limit = k === row ? left : 999;
        fill(ex, y, 1, 1, "#2f4c58");                          // gutter
        for (var n = 0; n < ln.toks.length; n++) {
          var tk = ln.toks[n], x0 = 3 + ln.pad + tk.x;
          var w = Math.min(tk.w, Math.floor(limit - tk.x), ew - x0);
          if (w > 0) fill(ex + x0, y, w, 1, tk.c);
        }
        if (k === row && t % 1 < 0.55) {
          at = Math.min(ew - 2, 3 + ln.pad + Math.min(Math.floor(left), ln.w));
          fill(ex + at, y - 1, 1, 3, "#ffffff");
        }
      }

      // right pane
      var rx = s.x + s.w - pane - 1, size = pane - 2, ry = s.y + 6;
      fill(rx - 2, s.y + 4, 1, s.h - 4, "#16303a");
      var cycle = t % 14, u = clamp(cycle / 9, 0, 1);          // 9 s to denoise, then admire it
      var step = Math.floor(u * 24), noise = Math.pow(1 - step / 24, 1.25);
      var ph = Math.min(size, s.h - 20);
      sample(rx, ry, size, ph, noise, step);

      var ly = ry + ph + 2, lh = s.y + s.h - ly - 1;           // loss curve
      if (lh > 4) {
        fill(rx, ly, size, lh, "#10252c");
        for (k = 0; k < size * u; k++) {
          var v = Math.exp(-k / size * 3.1) + 0.12 * (rnd(k * 1.7 + 5) - 0.5);
          fill(rx + k, ly + lh - 1 - Math.round(clamp(v, 0, 1) * (lh - 2)), 1, 1, "#6fe3a1");
        }
      }
    }

    //  x0 + noise: a little landscape (hills, a lake) that emerges as the noise goes
    //  It only changes when the sampler takes a step, so it is kept between frames.
    var SAMPLE_SKY = [[45, 42, 89], [98, 62, 113], [168, 84, 119], [227, 119, 106], [255, 190, 140]];
    var sampled = { key: "", art: null };
    function sample(x, y, w, h, noise, step) {
      if (w < 1 || h < 1) return;
      var key = w + "x" + h + "#" + step;
      if (sampled.key !== key) {
        sampled.key = key;
        sampled.art = document.createElement("canvas");
        sampled.art.width = w;
        sampled.art.height = h;
        drawSample(sampled.art.getContext("2d"), w, h, noise, step);
      }
      g.drawImage(sampled.art, x, y);
    }
    function drawSample(c2d, w, h, noise, step) {
      var img = c2d.createImageData(w, h), k = 0;
      for (var j = 0; j < h; j++) {
        for (var i = 0; i < w; i++) {
          var v = j / h, c;
          var ridge = 0.5 - 0.2 * Math.abs(Math.sin(i / w * 4.4 + 0.5));
          var hill = 0.62 - 0.07 * Math.sin(i / w * 5 + 2);
          if (v > 0.74) c = (i + j * 3) % 7 === 0 ? [255, 190, 160] : j % 2 ? [40, 70, 110] : [58, 92, 134];
          else if (v > hill) c = [24, 58, 64];
          else if (v > ridge) c = [58, 53, 96];
          else c = SAMPLE_SKY[clamp(Math.floor(v * 8 + bayer(i, j)), 0, 4)];
          if (noise > 0.02) {
            var q = rnd(i * 3.1 + j * 57.7 + step * 131.3) * 255;
            var q2 = rnd(i * 5.3 + j * 31.1 + step * 77.9) * 255;
            c = [c[0] + (q - c[0]) * noise, c[1] + (q2 - c[1]) * noise, c[2] + (255 - (q + q2) / 2 - c[2]) * noise];
          }
          img.data[k++] = c[0]; img.data[k++] = c[1]; img.data[k++] = c[2]; img.data[k++] = 255;
        }
      }
      c2d.putImageData(img, 0, 0);
    }

    // =======================================================================
    //  8. Lifecycle
    // =======================================================================
    var raf = 0, t0 = null, last = -1;
    //  With motion turned down there is one still frame, so start it where the
    //  sampler has finished its picture instead of on pure noise.
    var elapsed = opts.reduceMotion ? 10 : 0;
    var FPS = 12;                     // pixel art wants a low frame rate, and so do batteries

    function resize() {
      var vw = wrap.clientWidth, vh = wrap.clientHeight;
      if (!vw || !vh) return;
      var dpr = window.devicePixelRatio || 1;
      //  Art pixels per CSS pixel, then snapped to whole device pixels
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
      bakeCity();
      relight();
    }

    //  The lamp: repaint the room, leave the city alone
    function relight() {
      if (!L) return;
      dark = opts.isDark();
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
          t0 = null;                  // resume where we paused, no jump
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
