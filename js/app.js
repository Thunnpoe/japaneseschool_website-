(function () {
  'use strict';

  var CONTENT = window.HIKARI_CONTENT;
  if (!CONTENT) {
    return;
  }

  var STORAGE_KEY = 'hikari_lang';
  var SVG_NS = 'http://www.w3.org/2000/svg';
  var FOUNDED_YEAR = 2012;
  var FOUNDED_MONTH = 11; // December (0-indexed)
  var MYANMAR_DIGITS = ['၀', '၁', '၂', '၃', '၄', '၅', '၆', '၇', '၈', '၉'];

  var state = {
    lang: loadSavedLang(),
    activeCourseId: null,
    lastCourseTrigger: null,
    lightboxIndex: -1,
    lightboxItems: [],
    lastFocusEl: null,
    aboutExpanded: false,
    galleryAlbum: 'all',
    galleryExpanded: false,
    faqExpanded: false
  };

  var toastTimer = null;

  /* --------------------------------------------------------------------------
     Security & Utility Helpers
     -------------------------------------------------------------------------- */

  function loadSavedLang() {
    try {
      var saved = window.localStorage.getItem(STORAGE_KEY);
      return saved === 'my' || saved === 'ja' ? saved : 'ja';
    } catch (_err) {
      return 'ja';
    }
  }

  function saveLang(lang) {
    try {
      window.localStorage.setItem(STORAGE_KEY, lang);
    } catch (_err) {
      // Ignore storage errors in restricted browsing modes
    }
  }

  function safeHref(url, allowedProtocols) {
    var protocols = allowedProtocols || ['https:', 'http:'];
    if (typeof url !== 'string' || !url.trim()) {
      return '#';
    }
    try {
      var parsed = new URL(url, window.location.href);
      if (protocols.indexOf(parsed.protocol) !== -1) {
        return parsed.href;
      }
    } catch (_err) {
      return '#';
    }
    return '#';
  }

  function safeImagePath(path) {
    if (typeof path !== 'string') {
      return '';
    }
    if (path.indexOf('..') !== -1) {
      return '';
    }
    return /^images\/[a-zA-Z0-9._\/-]+$/.test(path) ? path : '';
  }

  function toMyanmarDigits(value) {
    return String(value).replace(/[0-9]/g, function (d) {
      return MYANMAR_DIGITS[Number(d)];
    });
  }

  function interpolateTokens(str) {
    if (typeof str !== 'string' || str.indexOf('{') === -1) {
      return str;
    }
    var now = new Date();
    var year = Math.max(2026, now.getFullYear());
    var years = Math.max(
      14,
      now.getFullYear() - FOUNDED_YEAR - (now.getMonth() < FOUNDED_MONTH ? 1 : 0)
    );
    var yearsStr = state.lang === 'my' ? toMyanmarDigits(years) : String(years);
    return str
      .replace(/\{year\}/g, String(year))
      .replace(/\{years\}/g, yearsStr);
  }

  function t(val) {
    if (val === null || val === undefined) {
      return '';
    }
    if (typeof val === 'string') {
      return interpolateTokens(val);
    }
    if (typeof val === 'object') {
      if (typeof val[state.lang] === 'string') {
        return interpolateTokens(val[state.lang]);
      }
      if (typeof val.ja === 'string') {
        return interpolateTokens(val.ja);
      }
    }
    return '';
  }

  function getByPath(obj, dotPath) {
    var parts = dotPath.split('.');
    var cur = obj;
    for (var i = 0; i < parts.length; i += 1) {
      if (cur && typeof cur === 'object' && parts[i] in cur) {
        cur = cur[parts[i]];
      } else {
        return undefined;
      }
    }
    return cur;
  }

  function clearEl(el) {
    while (el.firstChild) {
      el.removeChild(el.firstChild);
    }
  }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) {
      node.className = className;
    }
    if (text !== undefined && text !== null) {
      node.textContent = text;
    }
    return node;
  }

  var ICON_PATHS = {
    users: [
      'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2',
      'M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8',
      'M22 21v-2a4 4 0 0 0-3-3.87',
      'M16 3.13a4 4 0 0 1 0 7.75'
    ],
    book: [
      'M4 19.5A2.5 2.5 0 0 1 6.5 17H20',
      'M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z'
    ],
    laptop: [
      'M4 5h16a1 1 0 0 1 1 1v10H3V6a1 1 0 0 1 1-1z',
      'M2 19h20'
    ],
    compass: [
      'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z',
      'M16.24 7.76l-2.12 6.36-6.36 2.12 2.12-6.36 6.36-2.12z'
    ],
    facebook: [
      'M18 2h-3a5 5 0 0 0-5 5v3H7v4h3v8h4v-8h3l1-4h-4V7a1 1 0 0 1 1-1h3z'
    ],
    mail: [
      'M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z',
      'M22 6l-10 7L2 6'
    ],
    phone: [
      'M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z'
    ],
    mapPin: [
      'M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z',
      'M12 13a3 3 0 1 0 0-6 3 3 0 0 0 0 6z'
    ],
    female: [
      'M12 4.5a3.5 3.5 0 1 0 0 7a3.5 3.5 0 1 0 0-7',
      'M8.5 7.5c-1.3 1.5-1.6 4.2-1.2 6.5',
      'M15.5 7.5c1.3 1.5 1.6 4.2 1.2 6.5',
      'M5 20a7 6 0 0 1 14 0'
    ],
    male: [
      'M12 4.5a3.5 3.5 0 1 0 0 7a3.5 3.5 0 1 0 0-7',
      'M5 20.5a7 6.5 0 0 1 14 0',
      'M9.5 14.5L12 17l2.5-2.5'
    ]
  };

  function createIconSvg(name) {
    var paths = ICON_PATHS[name] || ICON_PATHS.compass;
    var svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.65');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    paths.forEach(function (d) {
      var path = document.createElementNS(SVG_NS, 'path');
      path.setAttribute('d', d);
      svg.appendChild(path);
    });
    return svg;
  }

  function showToast(message) {
    var toastEl = document.getElementById('toast');
    if (!toastEl) {
      return;
    }
    toastEl.textContent = message;
    toastEl.hidden = false;
    if (toastTimer) {
      window.clearTimeout(toastTimer);
    }
    toastTimer = window.setTimeout(function () {
      toastEl.hidden = true;
    }, 3400);
  }

  function copyToClipboard(text, successMsg) {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      navigator.clipboard.writeText(text).then(
        function () {
          showToast(successMsg || t(CONTENT.ui.toasts.copied));
        },
        function () {
          fallbackCopy(text, successMsg);
        }
      );
      return;
    }
    fallbackCopy(text, successMsg);
  }

  function fallbackCopy(text, successMsg) {
    var textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.className = 'skip-link';
    document.body.appendChild(textarea);
    textarea.select();
    var ok = false;
    try {
      ok = document.execCommand('copy');
    } catch (_err) {
      ok = false;
    }
    document.body.removeChild(textarea);
    if (ok) {
      showToast(successMsg || t(CONTENT.ui.toasts.copied));
    } else {
      showToast(t(CONTENT.ui.toasts.copyFailed));
    }
  }

  /* --------------------------------------------------------------------------
     Static UI & Language Switcher
     -------------------------------------------------------------------------- */

  function applyStaticTranslations() {
    document.documentElement.lang = state.lang;
    document.title = t(CONTENT.meta.siteTitle);

    var i18nNodes = document.querySelectorAll('[data-i18n]');
    for (var i = 0; i < i18nNodes.length; i += 1) {
      var node = i18nNodes[i];
      var key = node.getAttribute('data-i18n');
      var val = getByPath(CONTENT, key);
      if (val !== undefined) {
        node.textContent = t(val);
      }
    }

    var menuBtn = document.getElementById('mobile-menu-btn');
    if (menuBtn) {
      menuBtn.setAttribute('aria-label', t(CONTENT.ui.menuOpenLabel));
    }

    var langBtns = document.querySelectorAll('.lang-btn[data-lang]');
    for (var j = 0; j < langBtns.length; j += 1) {
      var btn = langBtns[j];
      var isCurrent = btn.getAttribute('data-lang') === state.lang;
      btn.classList.toggle('is-active', isCurrent);
      btn.setAttribute('aria-pressed', isCurrent ? 'true' : 'false');
    }

    var lbPrev = document.getElementById('lightbox-prev');
    var lbNext = document.getElementById('lightbox-next');
    var lbClose = document.getElementById('lightbox-close');
    if (lbPrev) {
      lbPrev.setAttribute('aria-label', t(CONTENT.ui.labels.lightboxPrev));
    }
    if (lbNext) {
      lbNext.setAttribute('aria-label', t(CONTENT.ui.labels.lightboxNext));
    }
    if (lbClose) {
      lbClose.setAttribute('aria-label', t(CONTENT.ui.labels.lightboxClose));
    }

    var heroTrigger = document.getElementById('hero-photo-trigger');
    if (heroTrigger) {
      heroTrigger.setAttribute('aria-label', t(CONTENT.meta.brandLocal) + ' — ' + t(CONTENT.ui.labels.zoomHint));
    }
  }

  function applyBrandImages() {
    var logoSrc = safeImagePath(CONTENT.meta && CONTENT.meta.logoImage);
    if (logoSrc) {
      var headerLogo = document.querySelector('.brand-logo');
      if (headerLogo) {
        headerLogo.src = logoSrc;
      }
      var footerLogo = document.querySelector('.footer-logo-badge img');
      if (footerLogo) {
        footerLogo.src = logoSrc;
      }
      var favicon = document.querySelector('link[rel="icon"]');
      if (favicon) {
        favicon.href = logoSrc;
      }
    }

    var heroSrc = safeImagePath(CONTENT.meta && CONTENT.meta.heroImage);
    if (heroSrc) {
      var heroPhoto = document.querySelector('.hero-photo');
      if (heroPhoto) {
        heroPhoto.src = heroSrc;
      }
    }

    var schoolSrc = safeImagePath(CONTENT.about && CONTENT.about.schoolImage);
    if (schoolSrc) {
      var schoolPhoto = document.getElementById('about-school-photo');
      if (schoolPhoto) {
        schoolPhoto.src = schoolSrc;
      }
    }
  }

  /* --------------------------------------------------------------------------
     Dynamic Section Renderers
     -------------------------------------------------------------------------- */

  function updateToggleControl(wrapEl, btnEl, totalCount, previewLimit, isExpanded, showAllLabel) {
    if (!wrapEl || !btnEl) {
      return;
    }
    if (totalCount <= previewLimit) {
      wrapEl.hidden = true;
      return;
    }
    wrapEl.hidden = false;
    btnEl.setAttribute('aria-expanded', isExpanded ? 'true' : 'false');
    btnEl.textContent = isExpanded
      ? t(CONTENT.ui.labels.showLess)
      : t(showAllLabel) + ' (' + totalCount + ')';
  }

  function renderStats() {
    var container = document.getElementById('hero-stats');
    if (!container) {
      return;
    }
    clearEl(container);
    CONTENT.stats.forEach(function (item) {
      var card = el('div', 'stat-card');
      card.appendChild(el('span', 'stat-value', t(item.value)));
      card.appendChild(el('span', 'stat-label', t(item.label)));
      container.appendChild(card);
    });
  }

  function renderAbout() {
    var labels = CONTENT.ui.labels;
    var missionEl = document.getElementById('about-mission');
    if (missionEl) {
      missionEl.textContent = t(CONTENT.about.mission);
    }

    var storyMoreText = t(CONTENT.about.storyMore).trim();
    var storyMoreEl = document.getElementById('about-story-more');
    var extraPhotoEl = document.getElementById('about-school-extra');
    var readMoreBtn = document.getElementById('about-read-more-btn');
    if (storyMoreEl) {
      storyMoreEl.textContent = storyMoreText;
      storyMoreEl.hidden = !(state.aboutExpanded && storyMoreText);
    }
    if (extraPhotoEl) {
      extraPhotoEl.hidden = !(state.aboutExpanded && storyMoreText);
    }
    if (readMoreBtn) {
      if (!storyMoreText) {
        readMoreBtn.hidden = true;
      } else {
        readMoreBtn.hidden = false;
        readMoreBtn.setAttribute('aria-expanded', state.aboutExpanded ? 'true' : 'false');
        readMoreBtn.textContent = state.aboutExpanded ? t(labels.showLess) : t(labels.readMore);
      }
    }

    var mvGrid = document.getElementById('mission-vision-grid');
    if (mvGrid) {
      clearEl(mvGrid);
      if (CONTENT.about.missionStatement) {
        var mCard = el('div', 'mv-card');
        mCard.appendChild(el('h3', 'mv-label', t(labels.missionLabel)));
        mCard.appendChild(el('p', 'mv-body', t(CONTENT.about.missionStatement)));
        mvGrid.appendChild(mCard);
      }
      if (CONTENT.about.vision) {
        var vCard = el('div', 'mv-card');
        vCard.appendChild(el('h3', 'mv-label', t(labels.visionLabel)));
        vCard.appendChild(el('p', 'mv-body', t(CONTENT.about.vision)));
        mvGrid.appendChild(vCard);
      }
      if (Array.isArray(CONTENT.about.strengths) && CONTENT.about.strengths.length > 0) {
        var valCard = el('div', 'mv-card mv-card-values');
        valCard.appendChild(el('h3', 'mv-label', t(labels.valuesHeading)));

        var itemsGrid = el('div', 'values-items-grid');
        CONTENT.about.strengths.forEach(function (s) {
          var item = el('div', 'value-item');
          item.appendChild(el('h4', 'value-item-title', t(s.title)));
          item.appendChild(el('p', 'value-item-desc', t(s.description)));
          itemsGrid.appendChild(item);
        });
        valCard.appendChild(itemsGrid);
        mvGrid.appendChild(valCard);
      }
    }
  }

  function appendBilingualServiceTitle(headingEl, rawTitle) {
    var text = typeof rawTitle === 'string' ? rawTitle.trim() : '';
    var parts = null;
    if (text.indexOf('\n') !== -1) {
      var splitIdx = text.indexOf('\n');
      parts = [text.slice(0, splitIdx).trim(), text.slice(splitIdx + 1).trim()];
    } else {
      var match = text.match(/^(.+?)\s*([(\uFF08].+)$/);
      if (match) {
        parts = [match[1].trim(), match[2].trim()];
      }
    }
    if (parts && parts[0] && parts[1]) {
      headingEl.appendChild(el('span', 'service-title-en', parts[0]));
      headingEl.appendChild(el('span', 'service-title-local', parts[1]));
    } else {
      headingEl.textContent = text;
    }
  }

  function renderServices() {
    var svc = CONTENT.services;
    if (!svc) {
      return;
    }
    var labels = CONTENT.ui.labels;

    var grid = document.getElementById('services-grid');
    if (grid && Array.isArray(svc.items)) {
      clearEl(grid);
      svc.items.forEach(function (item) {
        var descText = t(item.description).trim();
        if (descText) {
          var card = el('article', 'service-card service-card-featured');
          var split = el('div', 'service-featured-split');

          var mediaBtn = el('button', 'service-photo-trigger');
          mediaBtn.type = 'button';
          mediaBtn.setAttribute('aria-label', t(item.title) + ' — ' + t(labels.zoomHint));
          var mediaImg = document.createElement('img');
          mediaImg.src = 'images/gallery/classroom-writing-1.jpg';
          mediaImg.alt = t(item.title);
          mediaImg.loading = 'lazy';
          mediaImg.width = 640;
          mediaImg.height = 480;
          mediaBtn.appendChild(mediaImg);
          mediaBtn.appendChild(el('span', 'gallery-zoom-chip', t(labels.zoomHint)));
          mediaBtn.addEventListener('click', function () {
            openLightbox([{ src: 'images/gallery/classroom-writing-1.jpg', title: '', caption: '' }], 0, mediaBtn);
          });
          split.appendChild(mediaBtn);

          var body = el('div', 'service-featured-body');
          body.appendChild(el('h3', 'service-title', t(item.title)));
          body.appendChild(el('p', 'service-desc', descText));
          split.appendChild(body);

          card.appendChild(split);
          grid.appendChild(card);
        } else {
          var compact = el('article', 'service-card');
          var heading = el('h3', 'service-title');
          appendBilingualServiceTitle(heading, t(item.title));
          compact.appendChild(heading);
          grid.appendChild(compact);
        }
      });
    }

    var whyGrid = document.getElementById('why-choose-grid');
    if (whyGrid && Array.isArray(svc.whyChoose)) {
      clearEl(whyGrid);
      svc.whyChoose.forEach(function (w) {
        var card = el('article', 'why-card');
        card.appendChild(el('h4', 'why-title', t(w.title)));
        card.appendChild(el('p', 'why-desc', t(w.description)));
        whyGrid.appendChild(card);
      });
    }
  }

  function renderStudyInJapan() {
    var study = CONTENT.studyInJapan;
    if (!study) {
      return;
    }
    var labels = CONTENT.ui.labels;

    var introEl = document.getElementById('study-intro');
    if (introEl) {
      introEl.textContent = t(study.intro);
    }

    var overviewGrid = document.getElementById('study-overview-grid');
    if (overviewGrid) {
      clearEl(overviewGrid);

      // Card 1: Intakes
      var intakesCard = el('article', 'study-card');
      intakesCard.appendChild(el('h3', 'study-card-title', t(labels.studyIntakesHeading)));
      var ul = el('ul', 'study-intakes-list');
      (study.intakes || []).forEach(function (intake) {
        ul.appendChild(el('li', '', t(intake)));
      });
      intakesCard.appendChild(ul);
      if (study.intakeNote) {
        intakesCard.appendChild(el('p', 'study-note', t(study.intakeNote)));
      }
      overviewGrid.appendChild(intakesCard);

      // Card 2: Cities
      var citiesCard = el('article', 'study-card');
      citiesCard.appendChild(el('h3', 'study-card-title', t(labels.studyCitiesHeading)));
      var citiesWrap = el('div', 'study-cities-wrap');
      (study.cities || []).forEach(function (city) {
        citiesWrap.appendChild(el('span', 'city-chip', t(city)));
      });
      citiesCard.appendChild(citiesWrap);
      overviewGrid.appendChild(citiesCard);
    }

    var reqGrid = document.getElementById('study-requirements-grid');
    if (reqGrid) {
      clearEl(reqGrid);

      var eduCard = el('article', 'study-card');
      eduCard.appendChild(el('h3', 'study-card-title', t(labels.studyEducationHeading)));
      eduCard.appendChild(el('p', 'study-card-text', t(study.educationRequirement)));
      reqGrid.appendChild(eduCard);

      var langCard = el('article', 'study-card');
      langCard.appendChild(el('h3', 'study-card-title', t(labels.studyLanguageHeading)));
      langCard.appendChild(el('p', 'study-card-text', t(study.languageRequirement)));
      reqGrid.appendChild(langCard);
    }

    var docsList = document.getElementById('study-documents-list');
    if (docsList) {
      clearEl(docsList);
      (study.documents || []).forEach(function (doc) {
        docsList.appendChild(el('li', '', t(doc)));
      });
    }
  }

  function syncBodyModalClass() {
    var cm = document.getElementById('course-modal');
    var lb = document.getElementById('lightbox');
    var hasOpen = (cm && !cm.hidden) || (lb && !lb.hidden);
    document.body.classList.toggle('modal-open', Boolean(hasOpen));
  }

  function scrollToContact() {
    var contactSec = document.getElementById('contact');
    if (contactSec) {
      contactSec.scrollIntoView({ behavior: 'smooth' });
    }
  }

  function findCourseById(courseId) {
    for (var i = 0; i < CONTENT.courses.length; i += 1) {
      if (CONTENT.courses[i].id === courseId) {
        return CONTENT.courses[i];
      }
    }
    return null;
  }

  function renderCourses() {
    var container = document.getElementById('courses-grid');
    if (!container) {
      return;
    }
    clearEl(container);

    var labels = CONTENT.ui.labels;

    CONTENT.courses.forEach(function (course) {
      var card = el('article', 'course-card');

      var head = el('div', 'course-card-head');
      head.appendChild(el('span', 'course-level-badge', course.level));
      card.appendChild(head);

      var main = el('div', 'course-main');
      main.appendChild(el('h3', 'course-title', t(course.title)));
      var summaryText = t(course.summary).trim();
      if (summaryText) {
        main.appendChild(el('p', 'course-summary', summaryText));
      }
      card.appendChild(main);

      var facts = el('div', 'course-quick-facts');
      facts.appendChild(el('span', 'course-fact-chip', t(course.duration)));
      facts.appendChild(el('span', 'course-fact-chip', t(course.format)));
      var feeText = t(course.fee).trim();
      if (feeText) {
        facts.appendChild(el('span', 'course-fact-chip course-fact-fee', feeText));
      }
      card.appendChild(facts);

      var actions = el('div', 'course-actions');
      var detailBtn = el('button', 'btn btn-sm btn-outline', t(labels.viewDetailsBtn));
      detailBtn.type = 'button';
      detailBtn.addEventListener('click', function () {
        openCourseModal(course.id, detailBtn);
      });
      actions.appendChild(detailBtn);
      card.appendChild(actions);

      container.appendChild(card);
    });
  }

  function renderCourseModal() {
    var course = findCourseById(state.activeCourseId);
    if (!course) {
      return;
    }
    var labels = CONTENT.ui.labels;

    var levelEl = document.getElementById('course-modal-level');
    var titleEl = document.getElementById('course-modal-title');
    var descEl = document.getElementById('course-modal-desc');
    var factsEl = document.getElementById('course-modal-facts');
    var highlightsEl = document.getElementById('course-modal-highlights');
    var booksEl = document.getElementById('course-modal-books');
    var closeBtn = document.getElementById('course-modal-close');

    if (levelEl) {
      levelEl.textContent = course.level;
    }
    if (titleEl) {
      titleEl.textContent = t(course.title);
    }
    if (descEl) {
      descEl.textContent = t(course.description || course.summary);
    }
    if (closeBtn) {
      closeBtn.setAttribute('aria-label', t(labels.courseModalClose));
    }

    if (factsEl) {
      clearEl(factsEl);
      var factRows = [
        [t(labels.duration), t(course.duration)],
        [t(labels.classType), t(course.format)],
        [t(labels.textbook), t(course.textbook)]
      ];
      var modalFeeText = t(course.fee).trim();
      if (modalFeeText) {
        factRows.push([t(labels.feeLabel), modalFeeText]);
      }
      factRows.forEach(function (pair) {
        var box = el('div', 'course-fact-box');
        box.appendChild(el('dt', '', pair[0]));
        box.appendChild(el('dd', '', pair[1]));
        factsEl.appendChild(box);
      });
    }

    if (highlightsEl) {
      clearEl(highlightsEl);
      var highlights = (course.highlights && course.highlights[state.lang]) || [];
      highlights.forEach(function (point) {
        highlightsEl.appendChild(el('li', '', point));
      });
    }

    if (booksEl) {
      clearEl(booksEl);
      var books = Array.isArray(course.books) ? course.books : [];
      var lightboxBookItems = books.map(function (b) {
        return {
          src: b.image,
          title: b.title,
          caption: b.note
        };
      });

      books.forEach(function (book, idx) {
        var safeSrc = safeImagePath(book.image);
        if (!safeSrc) {
          return;
        }
        var fig = el('figure', 'book-card');
        var btn = el('button', 'book-thumb-btn');
        btn.type = 'button';
        btn.setAttribute('aria-label', t(book.title) + ' — ' + t(labels.zoomHint));

        var img = document.createElement('img');
        img.src = safeSrc;
        img.alt = t(book.title);
        img.loading = 'lazy';
        img.width = 450;
        img.height = 600;

        btn.appendChild(img);
        btn.appendChild(el('span', 'gallery-zoom-chip', t(labels.zoomHint)));
        btn.addEventListener('click', function () {
          openLightbox(lightboxBookItems, idx, btn);
        });

        var cap = el('figcaption', 'book-caption');
        cap.appendChild(el('h5', 'book-title', t(book.title)));
        if (book.note) {
          cap.appendChild(el('p', 'book-note', t(book.note)));
        }

        fig.appendChild(btn);
        fig.appendChild(cap);
        booksEl.appendChild(fig);
      });
    }
  }

  function openCourseModal(courseId, triggerEl) {
    var modal = document.getElementById('course-modal');
    var course = findCourseById(courseId);
    if (!modal || !course) {
      return;
    }
    state.lastCourseTrigger = triggerEl || document.activeElement;
    state.activeCourseId = course.id;
    renderCourseModal();
    modal.hidden = false;
    syncBodyModalClass();

    var closeBtn = document.getElementById('course-modal-close');
    if (closeBtn) {
      closeBtn.focus();
    }
  }

  function closeCourseModal() {
    var modal = document.getElementById('course-modal');
    if (!modal || modal.hidden) {
      return;
    }
    modal.hidden = true;
    state.activeCourseId = null;
    syncBodyModalClass();
    if (state.lastCourseTrigger && typeof state.lastCourseTrigger.focus === 'function') {
      state.lastCourseTrigger.focus();
    }
    state.lastCourseTrigger = null;
  }

  /* --------------------------------------------------------------------------
     Gallery & Lightbox
     -------------------------------------------------------------------------- */

  function renderGallerySection() {
    var grid = document.getElementById('gallery-grid');
    if (!grid) {
      return;
    }

    var labels = CONTENT.ui.labels;
    var allGalleryItems = Array.isArray(CONTENT.gallery) ? CONTENT.gallery.slice() : [];

    var albumDefs = [
      { key: 'all', label: labels.albumAll },
      { key: 'classroom', label: labels.albumClassroom },
      { key: 'culture', label: labels.albumCulture },
      { key: 'events', label: labels.albumEvents },
      { key: 'campus', label: labels.albumCampus }
    ];

    var albumsEl = document.getElementById('gallery-albums');
    if (albumsEl) {
      clearEl(albumsEl);
      albumDefs.forEach(function (def) {
        var count = def.key === 'all'
          ? allGalleryItems.length
          : allGalleryItems.filter(function (it) { return it.category === def.key; }).length;
        if (def.key !== 'all' && count === 0) {
          return;
        }
        var isActive = state.galleryAlbum === def.key;
        var tab = el('button', isActive ? 'album-tab is-active' : 'album-tab', t(def.label) + ' (' + count + ')');
        tab.type = 'button';
        tab.setAttribute('role', 'tab');
        tab.setAttribute('aria-selected', isActive ? 'true' : 'false');
        tab.addEventListener('click', function () {
          if (state.galleryAlbum !== def.key) {
            state.galleryAlbum = def.key;
            state.galleryExpanded = false;
            renderGallerySection();
          }
        });
        albumsEl.appendChild(tab);
      });
    }

    var filteredItems = state.galleryAlbum === 'all'
      ? allGalleryItems
      : allGalleryItems.filter(function (it) { return it.category === state.galleryAlbum; });

    clearEl(grid);
    var lightboxGalleryItems = filteredItems.map(function (it) {
      return {
        src: it.src,
        title: '',
        caption: ''
      };
    });
    var visibleGallery = state.galleryExpanded ? filteredItems : filteredItems.slice(0, 3);

    visibleGallery.forEach(function (item, idx) {
      var safeSrc = safeImagePath(item.src);
      if (!safeSrc) {
        return;
      }

      var fig = el('figure', 'gallery-card');
      var trigger = el('button', 'gallery-trigger');
      trigger.type = 'button';
      trigger.setAttribute('aria-label', t(item.title) + ' — ' + t(labels.zoomHint));

      var img = document.createElement('img');
      img.src = safeSrc;
      img.alt = t(item.title);
      img.loading = 'lazy';
      img.width = 800;
      img.height = 600;

      trigger.appendChild(img);
      trigger.appendChild(el('span', 'gallery-zoom-chip', t(labels.zoomHint)));

      trigger.addEventListener('click', function () {
        openLightbox(lightboxGalleryItems, idx, trigger);
      });

      fig.appendChild(trigger);
      grid.appendChild(fig);
    });

    updateToggleControl(
      document.getElementById('gallery-more-wrap'),
      document.getElementById('gallery-toggle-btn'),
      filteredItems.length,
      3,
      state.galleryExpanded,
      labels.showAllPhotos
    );
  }

  function updateLightboxView() {
    var item = state.lightboxItems[state.lightboxIndex];
    if (!item) {
      return;
    }
    var img = document.getElementById('lightbox-img');
    var titleEl = document.getElementById('lightbox-title');
    var descEl = document.getElementById('lightbox-desc');
    var captionWrap = titleEl ? titleEl.parentElement : null;

    var safeSrc = safeImagePath(item.src);
    if (img && safeSrc) {
      img.src = safeSrc;
      img.alt = t(item.title);
    }
    var titleText = t(item.title).trim();
    var descText = t(item.caption).trim();
    if (titleEl) {
      titleEl.textContent = titleText;
    }
    if (descEl) {
      descEl.textContent = descText;
    }
    if (captionWrap) {
      captionWrap.hidden = !(titleText || descText);
    }
  }

  function openLightbox(items, index, triggerEl) {
    var lb = document.getElementById('lightbox');
    if (!lb || !Array.isArray(items) || index < 0 || index >= items.length) {
      return;
    }
    state.lastFocusEl = triggerEl || document.activeElement;
    state.lightboxItems = items;
    state.lightboxIndex = index;
    var prevBtn = document.getElementById('lightbox-prev');
    var nextBtn = document.getElementById('lightbox-next');
    if (prevBtn) {
      prevBtn.hidden = items.length <= 1;
    }
    if (nextBtn) {
      nextBtn.hidden = items.length <= 1;
    }
    updateLightboxView();
    lb.hidden = false;
    syncBodyModalClass();
    var closeBtn = document.getElementById('lightbox-close');
    if (closeBtn) {
      closeBtn.focus();
    }
  }

  function closeLightbox() {
    var lb = document.getElementById('lightbox');
    if (!lb || lb.hidden) {
      return;
    }
    lb.hidden = true;
    state.lightboxIndex = -1;
    state.lightboxItems = [];
    syncBodyModalClass();
    if (state.lastFocusEl && typeof state.lastFocusEl.focus === 'function') {
      state.lastFocusEl.focus();
    }
    state.lastFocusEl = null;
  }

  function stepLightbox(delta) {
    if (state.lightboxItems.length === 0) {
      return;
    }
    var len = state.lightboxItems.length;
    state.lightboxIndex = (state.lightboxIndex + delta + len) % len;
    updateLightboxView();
  }

  /* --------------------------------------------------------------------------
     FAQ
     -------------------------------------------------------------------------- */

  function renderFaqs() {
    var container = document.getElementById('faq-list');
    if (!container) {
      return;
    }
    clearEl(container);

    var visibleFaqs = state.faqExpanded ? CONTENT.faqs : CONTENT.faqs.slice(0, 5);
    visibleFaqs.forEach(function (faq, idx) {
      var details = el('details', 'faq-item');
      if (idx === 0) {
        details.open = true;
      }
      details.appendChild(el('summary', '', t(faq.question)));
      details.appendChild(el('p', 'faq-answer', t(faq.answer)));
      container.appendChild(details);
    });

    updateToggleControl(
      document.getElementById('faq-more-wrap'),
      document.getElementById('faq-toggle-btn'),
      CONTENT.faqs.length,
      5,
      state.faqExpanded,
      CONTENT.ui.labels.showAllFaqs
    );
  }

  /* --------------------------------------------------------------------------
     Contact Cards, Footer Links & Inquiry Builder
     -------------------------------------------------------------------------- */

  function renderContactCards() {
    var container = document.getElementById('contact-cards');
    if (!container) {
      return;
    }
    clearEl(container);

    var c = CONTENT.contact;
    var labels = CONTENT.ui.labels;

    // 1. Facebook Page & Messenger
    var fbCard = el('article', 'contact-card contact-card-featured');
    var fbHead = el('div', 'contact-card-head');
    var fbIcon = el('span', 'contact-icon');
    fbIcon.appendChild(createIconSvg('facebook'));
    fbHead.appendChild(fbIcon);
    fbHead.appendChild(el('h3', 'contact-card-title', t(labels.contactFacebookTitle)));
    fbCard.appendChild(fbHead);
    fbCard.appendChild(el('p', 'contact-value', c.facebookHandle));
    fbCard.appendChild(el('p', 'contact-sub', t(labels.contactFacebookDesc)));

    var fbActions = el('div', 'contact-actions');
    var fbLink = el('a', 'btn btn-sm btn-primary', t(labels.openFacebook));
    fbLink.href = safeHref(c.facebookUrl, ['https:', 'http:']);
    fbLink.target = '_blank';
    fbLink.rel = 'noopener noreferrer';

    var msgLink = el('a', 'btn btn-sm btn-outline', t(labels.openMessenger));
    msgLink.href = safeHref(c.messengerUrl, ['https:', 'http:']);
    msgLink.target = '_blank';
    msgLink.rel = 'noopener noreferrer';

    fbActions.appendChild(fbLink);
    fbActions.appendChild(msgLink);
    if (c.telegramUrl && labels.openTelegram) {
      var tgLink = el('a', 'btn btn-sm btn-outline', t(labels.openTelegram));
      tgLink.href = safeHref(c.telegramUrl, ['https:', 'http:']);
      tgLink.target = '_blank';
      tgLink.rel = 'noopener noreferrer';
      fbActions.appendChild(tgLink);
    }
    if (c.tiktokUrl && labels.openTiktok) {
      var ttLink = el('a', 'btn btn-sm btn-outline', t(labels.openTiktok));
      ttLink.href = safeHref(c.tiktokUrl, ['https:', 'http:']);
      ttLink.target = '_blank';
      ttLink.rel = 'noopener noreferrer';
      fbActions.appendChild(ttLink);
    }
    fbCard.appendChild(fbActions);
    container.appendChild(fbCard);

    // 2. Email Card
    var mailCard = el('article', 'contact-card');
    var mailHead = el('div', 'contact-card-head');
    var mailIcon = el('span', 'contact-icon');
    mailIcon.appendChild(createIconSvg('mail'));
    mailHead.appendChild(mailIcon);
    mailHead.appendChild(el('h3', 'contact-card-title', t(labels.contactEmailTitle)));
    mailCard.appendChild(mailHead);
    mailCard.appendChild(el('p', 'contact-value', c.email));

    var mailActions = el('div', 'contact-actions');
    var mailLink = el('a', 'btn btn-sm btn-outline', t(labels.sendEmail));
    mailLink.href = safeHref('mailto:' + c.email, ['mailto:']);

    var mailCopyBtn = el('button', 'btn btn-sm btn-ghost', t(labels.copyBtn));
    mailCopyBtn.type = 'button';
    mailCopyBtn.addEventListener('click', function () {
      copyToClipboard(c.email);
    });

    mailActions.appendChild(mailLink);
    mailActions.appendChild(mailCopyBtn);
    mailCard.appendChild(mailActions);
    container.appendChild(mailCard);

    // 3. Phone, Viber & Telegram Card
    var phoneCard = el('article', 'contact-card');
    var phoneHead = el('div', 'contact-card-head');
    var phoneIcon = el('span', 'contact-icon');
    phoneIcon.appendChild(createIconSvg('phone'));
    phoneHead.appendChild(phoneIcon);
    phoneHead.appendChild(el('h3', 'contact-card-title', t(labels.contactPhoneTitle)));
    phoneCard.appendChild(phoneHead);
    phoneCard.appendChild(el('p', 'contact-value', c.phone));
    var messagingParts = [];
    if (c.viber) {
      messagingParts.push('Viber: ' + c.viber);
    }
    if (c.telegram) {
      messagingParts.push('Telegram: ' + c.telegram);
    }
    if (messagingParts.length > 0) {
      phoneCard.appendChild(el('p', 'contact-sub', messagingParts.join(' · ')));
    }

    var phoneActions = el('div', 'contact-actions');
    var primaryPhone = String(c.phone).split(/[\/,]/)[0] || '';
    var telDigits = primaryPhone.replace(/[^0-9+]/g, '');
    var telHref = telDigits ? 'tel:' + telDigits : '#';
    var phoneLink = el('a', 'btn btn-sm btn-outline', t(labels.callPhone));
    phoneLink.href = safeHref(telHref, ['tel:']);

    var phoneCopyBtn = el('button', 'btn btn-sm btn-ghost', t(labels.copyBtn));
    phoneCopyBtn.type = 'button';
    phoneCopyBtn.addEventListener('click', function () {
      copyToClipboard(c.phone);
    });

    phoneActions.appendChild(phoneLink);
    phoneActions.appendChild(phoneCopyBtn);
    phoneCard.appendChild(phoneActions);
    container.appendChild(phoneCard);

    // 4. Address & Office Hours Card
    var addrCard = el('article', 'contact-card');
    var addrHead = el('div', 'contact-card-head');
    var addrIcon = el('span', 'contact-icon');
    addrIcon.appendChild(createIconSvg('mapPin'));
    addrHead.appendChild(addrIcon);
    addrHead.appendChild(el('h3', 'contact-card-title', t(labels.contactAddressTitle)));
    addrCard.appendChild(addrHead);
    addrCard.appendChild(el('p', 'contact-value', t(c.address)));
    addrCard.appendChild(el('p', 'contact-sub', t(c.officeHours)));

    var addrActions = el('div', 'contact-actions');
    var mapLink = el('a', 'btn btn-sm btn-outline', t(labels.openMap));
    mapLink.href = safeHref(c.mapUrl, ['https:', 'http:']);
    mapLink.target = '_blank';
    mapLink.rel = 'noopener noreferrer';
    addrActions.appendChild(mapLink);
    addrCard.appendChild(addrActions);
    container.appendChild(addrCard);

    // Footer Contact Links
    var footerLinks = document.getElementById('footer-contact-links');
    if (footerLinks) {
      clearEl(footerLinks);
      var fFb = el('a', '', 'Facebook: ' + c.facebookHandle);
      fFb.href = safeHref(c.facebookUrl, ['https:', 'http:']);
      fFb.target = '_blank';
      fFb.rel = 'noopener noreferrer';

      var fMail = el('a', '', 'Email: ' + c.email);
      fMail.href = safeHref('mailto:' + c.email, ['mailto:']);

      var fPhone = el('a', '', 'Tel / Viber: ' + c.phone);
      fPhone.href = safeHref(telHref, ['tel:']);

      footerLinks.appendChild(fFb);
      footerLinks.appendChild(fMail);
      footerLinks.appendChild(fPhone);

      if (c.telegramUrl) {
        var fTg = el('a', '', 'Telegram: ' + (c.telegram || c.phone));
        fTg.href = safeHref(c.telegramUrl, ['https:', 'http:']);
        fTg.target = '_blank';
        fTg.rel = 'noopener noreferrer';
        footerLinks.appendChild(fTg);
      }
    }
  }

  /* --------------------------------------------------------------------------
     Render All & Event Wiring
     -------------------------------------------------------------------------- */

  function renderAll() {
    applyStaticTranslations();
    applyBrandImages();
    renderStats();
    renderAbout();
    renderServices();
    renderStudyInJapan();
    renderCourses();
    renderGallerySection();
    renderFaqs();
    renderContactCards();
    if (state.activeCourseId) {
      renderCourseModal();
    }
    if (state.lightboxIndex >= 0) {
      updateLightboxView();
    }
  }

  function initEvents() {
    // Language Switchers (Header & Footer)
    var langBtns = document.querySelectorAll('.lang-btn[data-lang]');
    for (var i = 0; i < langBtns.length; i += 1) {
      langBtns[i].addEventListener('click', function (evt) {
        var nextLang = evt.currentTarget.getAttribute('data-lang');
        if (nextLang !== 'ja' && nextLang !== 'my') {
          return;
        }
        if (nextLang !== state.lang) {
          state.lang = nextLang;
          saveLang(nextLang);
          renderAll();
        }
      });
    }

    // Read More / Show All Toggles
    var aboutToggleBtn = document.getElementById('about-read-more-btn');
    if (aboutToggleBtn) {
      aboutToggleBtn.addEventListener('click', function () {
        state.aboutExpanded = !state.aboutExpanded;
        renderAbout();
      });
    }

    var faqToggleBtn = document.getElementById('faq-toggle-btn');
    if (faqToggleBtn) {
      faqToggleBtn.addEventListener('click', function () {
        state.faqExpanded = !state.faqExpanded;
        renderFaqs();
      });
    }

    var galleryToggleBtn = document.getElementById('gallery-toggle-btn');
    if (galleryToggleBtn) {
      galleryToggleBtn.addEventListener('click', function () {
        state.galleryExpanded = !state.galleryExpanded;
        renderGallerySection();
      });
    }

    var heroPhotoTrigger = document.getElementById('hero-photo-trigger');
    if (heroPhotoTrigger) {
      heroPhotoTrigger.addEventListener('click', function () {
        var heroSrc = safeImagePath(CONTENT.meta && CONTENT.meta.heroImage) || 'images/main-classroom.jpg';
        openLightbox([{ src: heroSrc, title: '', caption: '' }], 0, heroPhotoTrigger);
      });
    }

    function getAboutLightboxItems() {
      var schoolSrc = safeImagePath(CONTENT.about && CONTENT.about.schoolImage) || 'images/gallery/school-entrance.jpg';
      if (state.aboutExpanded) {
        return [
          { src: schoolSrc, title: '', caption: '' },
          { src: 'images/gallery/classroom-smiles.jpg', title: '', caption: '' }
        ];
      }
      return [{ src: schoolSrc, title: '', caption: '' }];
    }

    var aboutSchoolTrigger = document.getElementById('about-school-trigger');
    if (aboutSchoolTrigger) {
      aboutSchoolTrigger.addEventListener('click', function () {
        openLightbox(getAboutLightboxItems(), 0, aboutSchoolTrigger);
      });
    }

    var aboutSchoolTrigger2 = document.getElementById('about-school-trigger-2');
    if (aboutSchoolTrigger2) {
      aboutSchoolTrigger2.addEventListener('click', function () {
        openLightbox(getAboutLightboxItems(), 1, aboutSchoolTrigger2);
      });
    }

    var studyGalleryPair = [
      { src: 'images/gallery/graduation-yukata.jpg', title: '', caption: '' },
      { src: 'images/gallery/certificates-group.jpg', title: '', caption: '' }
    ];
    var studyPhotoTrigger = document.getElementById('study-photo-trigger');
    if (studyPhotoTrigger) {
      studyPhotoTrigger.addEventListener('click', function () {
        openLightbox(studyGalleryPair, 0, studyPhotoTrigger);
      });
    }
    var studyPhotoTrigger2 = document.getElementById('study-photo-trigger-2');
    if (studyPhotoTrigger2) {
      studyPhotoTrigger2.addEventListener('click', function () {
        openLightbox(studyGalleryPair, 1, studyPhotoTrigger2);
      });
    }

    var contactPhotoTrigger = document.getElementById('contact-photo-trigger');
    if (contactPhotoTrigger) {
      contactPhotoTrigger.addEventListener('click', function () {
        openLightbox([{ src: 'images/gallery/consultation-desk.jpg', title: '', caption: '' }], 0, contactPhotoTrigger);
      });
    }

    // Mobile Navigation Drawer
    var menuBtn = document.getElementById('mobile-menu-btn');
    var mobileNav = document.getElementById('mobile-nav');
    if (menuBtn && mobileNav) {
      menuBtn.addEventListener('click', function () {
        var willOpen = mobileNav.hidden;
        mobileNav.hidden = !willOpen;
        menuBtn.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
      });

      var mobileLinks = mobileNav.querySelectorAll('a');
      for (var k = 0; k < mobileLinks.length; k += 1) {
        mobileLinks[k].addEventListener('click', function () {
          mobileNav.hidden = true;
          menuBtn.setAttribute('aria-expanded', 'false');
        });
      }
    }

    // Course Detail Modal Controls
    var cm = document.getElementById('course-modal');
    var cmCloseTop = document.getElementById('course-modal-close');
    var cmCloseBottom = document.getElementById('course-modal-close-btn');
    var cmInquire = document.getElementById('course-modal-inquire');

    if (cm) {
      cm.addEventListener('click', function (evt) {
        if (evt.target && evt.target.getAttribute('data-course-modal-close') === 'true') {
          closeCourseModal();
        }
      });
    }
    if (cmCloseTop) {
      cmCloseTop.addEventListener('click', closeCourseModal);
    }
    if (cmCloseBottom) {
      cmCloseBottom.addEventListener('click', closeCourseModal);
    }
    if (cmInquire) {
      cmInquire.addEventListener('click', function () {
        closeCourseModal();
        scrollToContact();
      });
    }

    // Lightbox Controls
    var lb = document.getElementById('lightbox');
    var lbClose = document.getElementById('lightbox-close');
    var lbPrev = document.getElementById('lightbox-prev');
    var lbNext = document.getElementById('lightbox-next');

    if (lb) {
      lb.addEventListener('click', function (evt) {
        if (evt.target && evt.target.getAttribute('data-lightbox-close') === 'true') {
          closeLightbox();
        }
      });
    }
    if (lbClose) {
      lbClose.addEventListener('click', closeLightbox);
    }
    if (lbPrev) {
      lbPrev.addEventListener('click', function () {
        stepLightbox(-1);
      });
    }
    if (lbNext) {
      lbNext.addEventListener('click', function () {
        stepLightbox(1);
      });
    }

    document.addEventListener('keydown', function (evt) {
      if (evt.key === 'Escape') {
        if (lb && !lb.hidden) {
          closeLightbox();
        } else if (cm && !cm.hidden) {
          closeCourseModal();
        } else if (mobileNav && !mobileNav.hidden && menuBtn) {
          mobileNav.hidden = true;
          menuBtn.setAttribute('aria-expanded', 'false');
          menuBtn.focus();
        }
      } else if (lb && !lb.hidden) {
        if (evt.key === 'ArrowLeft') {
          stepLightbox(-1);
        } else if (evt.key === 'ArrowRight') {
          stepLightbox(1);
        }
      }
    });
  }

  function checkInitialCourseHash() {
    var hash = window.location.hash || '';
    if (hash.indexOf('#course=') === 0) {
      var targetId = hash.slice('#course='.length);
      if (findCourseById(targetId)) {
        openCourseModal(targetId, null);
      }
    }
  }

  function initActiveNavSpy() {
    var navLinks = Array.prototype.slice.call(
      document.querySelectorAll('.desktop-nav a[href^="#"], .mobile-nav-links a[href^="#"]')
    );
    if (!navLinks.length) {
      return;
    }

    var seen = {};
    var sections = [];
    navLinks.forEach(function (link) {
      var id = link.getAttribute('href').slice(1);
      if (!id || seen[id]) {
        return;
      }
      var sectionEl = document.getElementById(id);
      if (sectionEl) {
        seen[id] = true;
        sections.push({ id: id, el: sectionEl });
      }
    });
    if (!sections.length) {
      return;
    }

    function setActiveNav(activeId) {
      navLinks.forEach(function (link) {
        var isMatch = activeId && link.getAttribute('href') === '#' + activeId;
        link.classList.toggle('is-active', Boolean(isMatch));
        if (isMatch) {
          link.setAttribute('aria-current', 'location');
        } else {
          link.removeAttribute('aria-current');
        }
      });
    }

    function updateActiveNav() {
      var header = document.querySelector('.site-header');
      var headerH = header ? header.offsetHeight : 68;
      var scrollY = window.scrollY || window.pageYOffset || 0;

      if (window.innerHeight + scrollY >= document.documentElement.scrollHeight - 24) {
        setActiveNav(sections[sections.length - 1].id);
        return;
      }

      var marker = scrollY + headerH + 80;
      var activeId = '';
      for (var i = 0; i < sections.length; i += 1) {
        if (sections[i].el.offsetTop <= marker) {
          activeId = sections[i].id;
        }
      }
      setActiveNav(activeId);
    }

    var ticking = false;
    function onScroll() {
      if (ticking) {
        return;
      }
      ticking = true;
      window.requestAnimationFrame(function () {
        ticking = false;
        updateActiveNav();
      });
    }

    navLinks.forEach(function (link) {
      link.addEventListener('click', function () {
        var id = link.getAttribute('href').slice(1);
        setActiveNav(id);
      });
    });

    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll, { passive: true });
    window.addEventListener('hashchange', updateActiveNav);
    updateActiveNav();
  }

  function initHeroTypewriter() {
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      return;
    }
    var mainEl = document.getElementById('hero-type-main');
    var subEl = document.getElementById('hero-type-sub');
    if (!mainEl || !subEl) {
      return;
    }

    var mainText = mainEl.textContent.trim();
    var subText = subEl.textContent.trim();
    if (!mainText && !subText) {
      return;
    }

    mainEl.textContent = '';
    subEl.textContent = '';
    mainEl.classList.add('is-typing');

    function typeLine(targetEl, text, speedMs, onDone) {
      var idx = 0;
      function tick() {
        idx += 1;
        targetEl.textContent = text.slice(0, idx);
        if (idx < text.length) {
          window.setTimeout(tick, speedMs);
        } else if (typeof onDone === 'function') {
          onDone();
        }
      }
      window.setTimeout(tick, speedMs);
    }

    typeLine(mainEl, mainText, 55, function () {
      window.setTimeout(function () {
        mainEl.classList.remove('is-typing');
        subEl.classList.add('is-typing');
        typeLine(subEl, subText, 38, function () {
          window.setTimeout(function () {
            subEl.classList.remove('is-typing');
          }, 900);
        });
      }, 140);
    });
  }

  renderAll();
  initEvents();
  initActiveNavSpy();
  initHeroTypewriter();
  checkInitialCourseHash();
})();
