// Vanilla JS (no jQuery) for the portfolio. room.js is bundled ahead of this file.
// Handles: light/dark toggle, hero role rotator, starting the backdrop and
// its veil, scroll reveal, and the post-it wool threads.
(function () {
  "use strict";
  var root = document.documentElement;
  var reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  var syncRoom = null;   // assigned by the backdrop below, if there is one

  // ---- Shared helpers -----------------------------------------------------
  //  Deterministic pseudo-random: a sine hash, so the city and the room look
  //  the same on every redraw instead of reshuffling each time the theme flips.
  //  Each caller takes its own salt so the streams do not correlate.
  function seededRandom(mul, add) {
    return function (n) {
      var x = Math.sin(n * mul + add) * 43758.5453;
      return x - Math.floor(x);
    };
  }

  //  Rebuilding the room or the yarn is expensive; let the drag settle first.
  function onResizeSettled(fn) {
    var timer;
    window.addEventListener("resize", function () {
      clearTimeout(timer);
      timer = setTimeout(fn, 150);
    }, { passive: true });
  }

  function cssVar(styles, name, fallback) {
    var value = styles.getPropertyValue(name).trim();
    return value === "" ? fallback : value;
  }

  // ---- Theme toggle -------------------------------------------------------
  function currentTheme() {
    return root.dataset.theme ||
      (window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
  }
  function toggleLabel(theme) {
    return theme === "dark" ? "Switch to light theme" : "Switch to dark theme";
  }
  var toggle = document.querySelector("[data-theme-toggle]");
  if (toggle) {
    //  The markup ships the light-mode label, but the no-FOUC script in <head>
    //  may already have put us in dark, so correct it before anyone reads it.
    toggle.setAttribute("aria-label", toggleLabel(currentTheme()));
    toggle.addEventListener("click", function () {
      var next = currentTheme() === "dark" ? "light" : "dark";
      root.dataset.theme = next;
      try { localStorage.setItem("theme", next); } catch (e) {}
      toggle.setAttribute("aria-label", toggleLabel(next));
      drawThreads();
      if (syncRoom) syncRoom();   // the room's lamp goes on or off
    });
  }

  // ---- Hero role rotator --------------------------------------------------
  //  One role at a time. When there is nothing to cycle the words with — no JS,
  //  or motion turned down — the stylesheet lays them out as a plain inline
  //  list instead; revealing all of them here would stack three words in the
  //  one grid cell the rotator shares.
  var words = document.querySelectorAll("[data-roles] .occupation");
  if (words.length) {
    var i = 0;
    words[i].classList.add("is-visible");
    if (words.length > 1 && !reduceMotion) {
      setInterval(function () {
        words[i].classList.remove("is-visible");
        i = (i + 1) % words.length;
        words[i].classList.add("is-visible");
      }, 2600);
    }
  }

  // ---- Backdrop -----------------------------------------------------------
  //  The pixel-art room lives in room.js. Here it is only started, relit when
  //  the theme flips (the theme switch is its desk lamp), and veiled.
  var roomCanvas = document.getElementById("room");
  if (roomCanvas && roomCanvas.getContext && window.createPixelRoom) {
    var room = window.createPixelRoom(roomCanvas, {
      reduceMotion: reduceMotion,
      isDark: function () { return currentTheme() === "dark"; },
      seededRandom: seededRandom,
      onResizeSettled: onResizeSettled
    });

    // ---- The veil: thin over the hero, thick over the text ----------------
    //  How thin and how thick is a design decision, so it lives in the
    //  stylesheet as --veil-min/--veil-max and differs between day and night;
    //  we only read it here (once per theme, never per frame). Scroll also
    //  slides the city behind the window frame — except under reduced motion,
    //  where the veil still fades but nothing moves.
    var hero = document.querySelector(".hero");
    var veilMin = 0.05, veilMax = 0.75, queued = false;

    function paintVeil() {
      queued = false;
      var span = (hero ? hero.offsetHeight : window.innerHeight) * 0.7;
      var p = span > 0 ? window.pageYOffset / span : 1;
      p = p < 0 ? 0 : p > 1 ? 1 : p;
      if (!reduceMotion) room.setParallax(p);
      if (hero) root.style.setProperty("--veil", (veilMin + (veilMax - veilMin) * p).toFixed(3));
    }
    function queueVeil() {
      if (!queued) { queued = true; requestAnimationFrame(paintVeil); }
    }

    //  Called on load and whenever the theme flips, since day and night veil
    //  the room by different amounts.
    function readVeil() {
      var cs = getComputedStyle(root);
      var lo = parseFloat(cs.getPropertyValue("--veil-min"));
      var hi = parseFloat(cs.getPropertyValue("--veil-max"));
      if (!isNaN(lo)) veilMin = lo;
      if (!isNaN(hi)) veilMax = hi;
      paintVeil();
    }
    syncRoom = function () {
      readVeil();
      room.relight();
    };

    readVeil();
    window.addEventListener("scroll", queueVeil, { passive: true });
    window.addEventListener("resize", queueVeil);
  }

  // ---- Scroll reveal via IntersectionObserver -----------------------------
  if ("IntersectionObserver" in window) {
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (!entry.isIntersecting) return;
        entry.target.classList.add("is-in");
        io.unobserve(entry.target);
      });
    }, { threshold: 0.25, rootMargin: "0px 0px -40px 0px" });
    document.querySelectorAll(".reveal").forEach(function (el) { io.observe(el); });
  } else {
    document.querySelectorAll(".reveal").forEach(function (el) { el.classList.add("is-in"); });
  }

  // ---- Post-it wool threads ------------------------------------------------
  // Follow the rotated knots on the facing edges of adjacent notes.
  var pixelSize = 2;
  var knotSprite = [
    "...00000...",
    "..0444320..",
    ".045543320.",
    "04443222320",
    "04322344320",
    "03234433210",
    "02343322120",
    "02332213210",
    ".022133210.",
    "..0211110..",
    "...00000..."
  ];

  function knotOf(note, bottom) {
    var cs = getComputedStyle(note);
    var w = note.offsetWidth, h = note.offsetHeight;
    var pin = parseFloat(cs.getPropertyValue("--pin"));      // set per note in the stylesheet
    var lx = w * ((isNaN(pin) ? 50 : pin) / 100 - 0.5), ly = (bottom ? h : -h) / 2;   // from the note's centre
    var m = cs.transform && cs.transform !== "none" ? new DOMMatrixReadOnly(cs.transform) : new DOMMatrixReadOnly();
    return {
      x: note.offsetLeft + w / 2 + m.a * lx + m.c * ly,
      y: note.offsetTop + h / 2 + m.b * lx + m.d * ly
    };
  }

  function drawThreads() {
    var colors = currentTheme() === "dark"
      ? ["#300f27", "#8a193d", "#cd2749", "#ff5059", "#ff9780", "#fff1bd"]
      : ["#40142c", "#851536", "#c52043", "#f63e4e", "#ff896e", "#ffe4ab"];
    document.querySelectorAll(".postits").forEach(function (list) {
      var notes = list.querySelectorAll("li");
      var canvas = list.querySelector(".threads");
      if (!canvas) {
        canvas = document.createElement("canvas");
        canvas.className = "threads";
        canvas.setAttribute("aria-hidden", "true");
        list.appendChild(canvas);
      }
      canvas.width = Math.ceil(list.clientWidth / pixelSize);
      canvas.height = Math.ceil(list.clientHeight / pixelSize);
      canvas.style.width = canvas.width * pixelSize + "px";
      canvas.style.height = canvas.height * pixelSize + "px";
      var ctx = canvas.getContext("2d");
      var shadow = "rgba(35, 10, 29, 0.26)";
      function pixel(x, y, color) {
        ctx.fillStyle = color;
        ctx.fillRect(x, y, 1, 1);
      }
      function pin(note, bottom) {
        var p = knotOf(note, bottom);
        return { x: Math.round(p.x / pixelSize), y: Math.round(p.y / pixelSize) };
      }
      function knot(p) {
        knotSprite.forEach(function (row, y) {
          for (var x = 0; x < row.length; x++) {
            if (row[x] === ".") continue;
            pixel(p.x + x - 4, p.y + y - 3, shadow);
            pixel(p.x + x - 5, p.y + y - 5, colors[row[x]]);
          }
        });
      }

      // Each column advances the diagonal twist one pixel along the cord.
      var rows = ["0000000", "3444321", "2333213", "1222132", "0000000"];
      for (var i = 1; i < notes.length; i++) {
        var a = pin(notes[i - 1], true), b = pin(notes[i], false);
        var dx = b.x - a.x, dy = b.y - a.y;
        var steep = Math.abs(dy) > Math.abs(dx);
        var span = Math.max(1, Math.abs(dx), Math.abs(dy));
        var sag = Math.min(Math.abs(dx) * 0.12, dy * 0.15);
        for (var j = 0; j <= span; j++) {
          var u = j / span;
          var x = Math.round(a.x + dx * u);
          var y = Math.round(a.y + dy * u + 4 * sag * u * (1 - u));
          for (var k = -2; k <= 2; k++) {
            var px = x + (steep ? k : 0), py = y + (steep ? 0 : k);
            pixel(px, py + 2, shadow);
            pixel(px, py, colors[rows[k + 2][j % rows[0].length]]);
          }
        }
        knot(a);
        knot(b);
      }
      if (notes.length) knot(pin(notes[0], false));
    });
  }
  if (document.querySelector(".postits")) {
    //  Once, after the fonts land: note height is what decides where the yarn
    //  ties on, and it moves when Kalam and Permanent Marker arrive. Drawing
    //  eagerly as well only threw away a full set of threads and rebuilt it.
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(drawThreads);
    else drawThreads();
    onResizeSettled(drawThreads);
  }
})();
