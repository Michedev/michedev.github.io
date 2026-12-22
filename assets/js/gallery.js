// Vanilla JS for the Fine Art Gallery & Collector Storefront.
// Handles: lighting theme toggle, catalogue filtering/pagination/layout,
// museum viewing-room lightbox (zoom, room preview, keyboard nav, deep-linking),
// and direct collector inquiry helpers.
(function () {
  "use strict";

  var root = document.documentElement;

  // ---- 1. Gallery Lighting Toggle (synced with main site localStorage) ----
  function currentTheme() {
    return root.dataset.theme ||
      (window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
  }
  var themeBtn = document.querySelector("[data-theme-toggle]");
  if (themeBtn) {
    function syncThemeBtn(t) {
      themeBtn.setAttribute("aria-label", t === "dark" ? "Switch to daylight gallery" : "Switch to evening gallery");
      themeBtn.setAttribute("title", t === "dark" ? "Daylight gallery" : "Evening gallery");
    }
    syncThemeBtn(currentTheme());
    themeBtn.addEventListener("click", function () {
      var next = currentTheme() === "dark" ? "light" : "dark";
      root.dataset.theme = next;
      try { localStorage.setItem("theme", next); } catch (e) {}
      syncThemeBtn(next);
    });
  }

  // ---- 2. Catalogue Data & Filtering --------------------------------------
  var grid = document.getElementById("catalogue-grid");
  var cards = grid ? Array.prototype.slice.call(grid.querySelectorAll(".art-card")) : [];
  var countEl = document.getElementById("catalogue-count");
  var emptyEl = document.getElementById("catalogue-empty");
  var pagEl = document.getElementById("catalogue-pagination");
  var pagLabel = document.getElementById("pagination-label");
  var loadMoreBtn = document.getElementById("btn-load-more");
  var showAllBtn = document.getElementById("btn-show-all");
  var resetBtn = document.getElementById("btn-reset-filters");

  var PAGE_SIZE = 24;
  var state = {
    category: "all",
    year: "all",
    limit: PAGE_SIZE
  };

  function isFiltered() {
    return state.category !== "all" || state.year !== "all";
  }

  function applyFilters() {
    if (!grid) return;
    var matched = [];

    cards.forEach(function (card) {
      var cat = card.dataset.category || "";
      var yr = card.dataset.year || "";
      var ok =
        (state.category === "all" || cat === state.category) &&
        (state.year === "all" || yr === state.year);

      if (ok) matched.push(card);
    });

    var limit = isFiltered() ? matched.length : state.limit;
    var visibleCount = 0;

    cards.forEach(function (card) { card.classList.add("is-hidden"); });
    matched.forEach(function (card, idx) {
      if (idx < limit) {
        card.classList.remove("is-hidden");
        visibleCount++;
      }
    });

    if (countEl) {
      if (matched.length === cards.length && visibleCount < cards.length) {
        countEl.textContent = "Showing " + visibleCount + " of " + cards.length + " works";
      } else {
        countEl.textContent = matched.length + (matched.length === 1 ? " work" : " works") +
          (isFiltered() ? " matching filter" : " in catalogue");
      }
    }

    if (emptyEl) emptyEl.hidden = matched.length > 0;

    if (pagEl) {
      var hasMore = visibleCount < matched.length;
      pagEl.hidden = !hasMore;
      if (hasMore && pagLabel) {
        pagLabel.textContent = "Showing " + visibleCount + " of " + matched.length + " original works";
      }
    }
  }

  document.querySelectorAll("[data-filter-cat]").forEach(function (btn) {
    btn.addEventListener("click", function () {
      state.category = btn.dataset.filterCat;
      document.querySelectorAll("[data-filter-cat]").forEach(function (b) {
        var active = b === btn;
        b.classList.toggle("is-active", active);
        b.setAttribute("aria-pressed", active ? "true" : "false");
      });
      applyFilters();
    });
  });

  document.querySelectorAll("[data-filter-year]").forEach(function (btn) {
    btn.addEventListener("click", function () {
      state.year = btn.dataset.filterYear;
      document.querySelectorAll("[data-filter-year]").forEach(function (b) {
        var active = b === btn;
        b.classList.toggle("is-active", active);
        b.setAttribute("aria-pressed", active ? "true" : "false");
      });
      applyFilters();
    });
  });

  if (loadMoreBtn) {
    loadMoreBtn.addEventListener("click", function () {
      state.limit += PAGE_SIZE;
      applyFilters();
    });
  }
  if (showAllBtn) {
    showAllBtn.addEventListener("click", function () {
      state.limit = cards.length;
      applyFilters();
    });
  }
  if (resetBtn) {
    resetBtn.addEventListener("click", function () {
      state.category = "all";
      state.year = "all";
      state.limit = PAGE_SIZE;
      document.querySelectorAll("[data-filter-cat]").forEach(function (b) {
        var active = b.dataset.filterCat === "all";
        b.classList.toggle("is-active", active);
        b.setAttribute("aria-pressed", active ? "true" : "false");
      });
      document.querySelectorAll("[data-filter-year]").forEach(function (b) {
        var active = b.dataset.filterYear === "all";
        b.classList.toggle("is-active", active);
        b.setAttribute("aria-pressed", active ? "true" : "false");
      });
      applyFilters();
    });
  }

  // View density toggle (Museum Wall Grid vs Masonry)
  document.querySelectorAll("[data-view-mode]").forEach(function (btn) {
    btn.addEventListener("click", function () {
      if (!grid) return;
      var mode = btn.dataset.viewMode;
      grid.classList.toggle("is-masonry", mode === "masonry");
      document.querySelectorAll("[data-view-mode]").forEach(function (b) {
        var active = b === btn;
        b.classList.toggle("is-active", active);
        b.setAttribute("aria-pressed", active ? "true" : "false");
      });
    });
  });

  applyFilters();

  // ---- 3. Viewing Room Modal (Studio / Room Preview / Zoom / Inquiry) -----
  var modal = document.getElementById("viewing-room");
  if (!modal) return;

  var studioEmail = modal.dataset.email || "mik3dev@gmail.com";
  var artistName = modal.dataset.artist || "Michele De Vita";

  // Build ordered master catalogue from the catalogue cards (unique IDs)
  function parseViews(raw) {
    if (!raw) return [];
    try { return JSON.parse(raw); } catch (e) { return []; }
  }

  var works = cards.map(function (c) {
    return {
      id: c.dataset.id,
      title: c.dataset.title,
      medium: c.dataset.medium,
      year: c.dataset.year,
      dimensions: c.dataset.dimensions || "",
      price: c.dataset.price || "",
      status: c.dataset.status || "available",
      note: c.dataset.note || "",
      fullSrc: c.dataset.full,
      round: c.dataset.shape === "round",
      views: parseViews(c.dataset.views)
    };
  });

  var byId = {};
  works.forEach(function (w, i) { byId[w.id] = i; });

  var vrImg = document.getElementById("vr-img");
  var vrCanvas = document.getElementById("vr-canvas");
  var vrCounter = document.getElementById("vr-counter");
  var vrStatus = document.getElementById("vr-status");
  var vrTitle = document.getElementById("vr-title");
  var vrSpecId = document.getElementById("vr-spec-id");
  var vrSpecMedium = document.getElementById("vr-spec-medium");
  var vrSpecYear = document.getElementById("vr-spec-year");
  var vrSpecDims = document.getElementById("vr-spec-dims");
  var vrSpecPrice = document.getElementById("vr-spec-price");
  var vrNote = document.getElementById("vr-note");
  var vrPrimaryBtn = document.getElementById("vr-primary-cta");
  var vrInquiryBox = document.getElementById("vr-inquiry-box");
  var vrInquiryMsg = document.getElementById("vr-inquiry-msg");
  var vrMailtoBtn = document.getElementById("vr-mailto-btn");
  var vrCopyInquiryBtn = document.getElementById("vr-copy-inquiry");
  var vrZoomBtn = document.getElementById("vr-zoom-btn");
  var vrCopyLinkBtn = document.getElementById("vr-copy-link");
  var vrPrevBtn = document.getElementById("vr-prev");
  var vrNextBtn = document.getElementById("vr-next");
  var vrCloseBtn = document.getElementById("vr-close");
  var vrViews = document.getElementById("vr-views");

  var activeIdx = 0;
  var roomMode = false;
  var zoomed = false;
  var lastTrigger = null;

  function setZoom(on) {
    zoomed = on && !roomMode;
    vrCanvas.classList.toggle("is-zoomed", zoomed);
    vrZoomBtn.classList.toggle("is-active", zoomed);
    vrZoomBtn.setAttribute("aria-pressed", zoomed ? "true" : "false");
    if (!zoomed) {
      vrImg.style.transformOrigin = "50% 50%";
    }
  }

  function setRoomMode(on) {
    roomMode = on;
    if (roomMode) setZoom(false);
    vrCanvas.classList.toggle("is-room", roomMode);
    vrZoomBtn.disabled = roomMode;
    vrZoomBtn.style.opacity = roomMode ? "0.4" : "";
    modal.querySelectorAll("[data-vr-mode]").forEach(function (b) {
      var active = (b.dataset.vrMode === "room") === roomMode;
      b.classList.toggle("is-active", active);
      b.setAttribute("aria-pressed", active ? "true" : "false");
    });
  }

  function buildInquiryText(w) {
    return "Hello " + artistName + ",\n\n" +
      "I am interested in your original painting \"" + w.title + "\" (Catalogue No. " + w.id + ", " + w.medium + ", " + w.year + ").\n" +
      "Could you please share availability, dimensions, pricing, and shipping details?\n\n" +
      "Best regards,";
  }

  function buildMailto(w, bodyText) {
    var subject = "Artwork Inquiry: " + w.title + " (No. " + w.id + ")";
    return "mailto:" + encodeURIComponent(studioEmail) +
      "?subject=" + encodeURIComponent(subject) +
      "&body=" + encodeURIComponent(bodyText);
  }

  function statusLabel(s) {
    if (s === "sold") return "Sold";
    if (s === "reserved") return "Reserved";
    if (s === "archive") return "Studio Archive";
    return "Available";
  }

  // Show one photo of the active work: 0 is the main image, the rest are
  // studio/in-situ photos listed under "views" in data/paintings.yml.
  function showView(w, viewIdx) {
    var src = viewIdx > 0 && w.views[viewIdx] ? w.views[viewIdx].full : w.fullSrc;
    setZoom(false);
    vrImg.src = src;
    // Only the flattened main image of a round canvas is cropped to a circle.
    vrImg.classList.toggle("is-round", w.round && viewIdx === 0);
    if (vrViews) {
      vrViews.querySelectorAll("button").forEach(function (b, i) {
        var active = i === viewIdx;
        b.classList.toggle("is-active", active);
        b.setAttribute("aria-pressed", active ? "true" : "false");
      });
    }
  }

  function renderViews(w) {
    if (!vrViews) return;
    vrViews.innerHTML = "";
    vrViews.hidden = w.views.length < 2;
    if (vrViews.hidden) return;
    w.views.forEach(function (v, i) {
      var b = document.createElement("button");
      b.type = "button";
      b.className = "vr-views__thumb";
      b.setAttribute("aria-label", i === 0 ? "Painting" : "Studio photo " + i);
      var im = document.createElement("img");
      im.src = v.thumb;
      im.alt = "";
      im.loading = "lazy";
      b.appendChild(im);
      b.addEventListener("click", function () { showView(w, i); });
      vrViews.appendChild(b);
    });
  }

  function renderWork(idx, pushHash) {
    if (!works.length) return;
    activeIdx = ((idx % works.length) + works.length) % works.length;
    var w = works[activeIdx];

    setZoom(false);
    vrInquiryBox.classList.remove("is-visible");

    renderViews(w);
    showView(w, 0);
    vrImg.alt = w.title + ", " + w.medium + ", " + w.year + " by " + artistName;
    vrCounter.textContent = "NO. " + w.id + " / " + works.length;

    vrStatus.className = "gal-status gal-status--" + w.status;
    vrStatus.textContent = statusLabel(w.status);

    vrTitle.textContent = w.title;
    vrSpecId.textContent = "NO. " + w.id;
    vrSpecMedium.textContent = w.medium;
    vrSpecYear.textContent = w.year;
    vrSpecDims.textContent = w.dimensions || "Available on request";
    vrSpecPrice.textContent = w.status === "sold"
      ? "Private Collection"
      : (w.price || "Upon inquiry");
    vrNote.textContent = w.note || "";

    var msg = buildInquiryText(w);
    vrInquiryMsg.value = msg;
    vrMailtoBtn.href = buildMailto(w, msg);

    vrPrimaryBtn.textContent = w.status === "sold"
      ? "Commission a Similar Piece"
      : "Inquire About This Painting";

    if (pushHash && window.history && window.history.replaceState) {
      window.history.replaceState(null, "", "#work-" + w.id);
    }
  }

  function openModal(id, triggerEl, openInquiry) {
    var idx = byId[id];
    if (idx === undefined) idx = 0;
    lastTrigger = triggerEl || document.activeElement;
    renderWork(idx, true);
    modal.classList.add("is-open");
    modal.setAttribute("aria-hidden", "false");
    document.body.classList.add("modal-open");
    if (openInquiry) {
      vrInquiryBox.classList.add("is-visible");
    }
    vrCloseBtn.focus();
  }

  function closeModal() {
    modal.classList.remove("is-open");
    modal.setAttribute("aria-hidden", "true");
    document.body.classList.remove("modal-open");
    setZoom(false);
    if (window.history && window.history.replaceState && window.location.hash.indexOf("#work-") === 0) {
      window.history.replaceState(null, "", window.location.pathname + window.location.search);
    }
    if (lastTrigger && typeof lastTrigger.focus === "function") {
      lastTrigger.focus();
    }
  }

  // Click bindings across Hero and Complete Catalogue
  document.addEventListener("click", function (e) {
    var trigger = e.target.closest("[data-open-work]");
    if (!trigger) return;
    e.preventDefault();
    openModal(trigger.dataset.openWork, trigger, trigger.dataset.openInquiry === "true");
  });

  // Keyboard support for stage elements that act as buttons
  document.addEventListener("keydown", function (e) {
    if (modal.classList.contains("is-open")) {
      if (e.key === "Escape") { e.preventDefault(); closeModal(); }
      else if (e.key === "ArrowLeft") { e.preventDefault(); renderWork(activeIdx - 1, true); }
      else if (e.key === "ArrowRight") { e.preventDefault(); renderWork(activeIdx + 1, true); }
      return;
    }
    if ((e.key === "Enter" || e.key === " ") && e.target.matches("[data-open-work][role='button']")) {
      e.preventDefault();
      openModal(e.target.dataset.openWork, e.target, false);
    }
  });

  vrCloseBtn.addEventListener("click", closeModal);
  modal.addEventListener("click", function (e) {
    if (e.target === modal) closeModal();
  });
  vrPrevBtn.addEventListener("click", function () { renderWork(activeIdx - 1, true); });
  vrNextBtn.addEventListener("click", function () { renderWork(activeIdx + 1, true); });

  modal.querySelectorAll("[data-vr-mode]").forEach(function (btn) {
    btn.addEventListener("click", function () {
      setRoomMode(btn.dataset.vrMode === "room");
    });
  });

  vrZoomBtn.addEventListener("click", function () { setZoom(!zoomed); });
  vrImg.addEventListener("click", function () {
    if (!roomMode) setZoom(!zoomed);
  });
  vrCanvas.addEventListener("mousemove", function (e) {
    if (!zoomed) return;
    var r = vrImg.getBoundingClientRect();
    var x = Math.max(0, Math.min(100, ((e.clientX - r.left) / r.width) * 100));
    var y = Math.max(0, Math.min(100, ((e.clientY - r.top) / r.height) * 100));
    vrImg.style.transformOrigin = x.toFixed(1) + "% " + y.toFixed(1) + "%";
  });

  vrPrimaryBtn.addEventListener("click", function () {
    vrInquiryBox.classList.toggle("is-visible");
    if (vrInquiryBox.classList.contains("is-visible")) {
      vrInquiryMsg.focus();
    }
  });

  vrInquiryMsg.addEventListener("input", function () {
    var w = works[activeIdx];
    if (w) vrMailtoBtn.href = buildMailto(w, vrInquiryMsg.value);
  });

  function copyWithFeedback(btn, text, doneLabel) {
    var orig = btn.textContent;
    function flash() {
      btn.textContent = doneLabel;
      setTimeout(function () { btn.textContent = orig; }, 1800);
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(flash, function () {});
    } else {
      var ta = document.createElement("textarea");
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand("copy"); flash(); } catch (e) {}
      document.body.removeChild(ta);
    }
  }

  vrCopyInquiryBtn.addEventListener("click", function () {
    copyWithFeedback(
      vrCopyInquiryBtn,
      "To: " + studioEmail + "\n\n" + vrInquiryMsg.value,
      "Copied!"
    );
  });

  vrCopyLinkBtn.addEventListener("click", function () {
    var w = works[activeIdx];
    var url = window.location.origin + window.location.pathname + "#work-" + (w ? w.id : "01");
    copyWithFeedback(vrCopyLinkBtn, url, "Copied!");
  });

  // Deep-link support: opening /art-gallery/#work-03 launches directly on work 03
  var hashMatch = window.location.hash.match(/^#work-(\d+)$/);
  if (hashMatch && byId[hashMatch[1]] !== undefined) {
    openModal(hashMatch[1], null, false);
  }
})();
