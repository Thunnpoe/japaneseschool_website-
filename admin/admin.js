(function () {
  'use strict';

  var MAX_SINGLE_BYTES = 2 * 1024 * 1024;
  var MAX_TOTAL_BYTES = Math.floor(3.8 * 1024 * 1024);

  var state = {
    authenticated: false,
    configured: true,
    missingEnv: [],
    repo: '',
    branch: '',
    contentSha: '',
    originalSnapshot: '',
    draft: null,
    repoImages: [],
    pendingUploads: new Map(), // path -> { path, base64, dataUrl, bytes }
    pendingDeletes: new Set(), // path
    activeTab: 'brand',
    expandedCourses: new Set(),
    pickerCallback: null,
    busy: false,
  };

  var toastTimer = null;

  /* --------------------------------------------------------------------------
     DOM & Formatting Helpers (zero innerHTML)
     -------------------------------------------------------------------------- */

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) {
      node.className = className;
    }
    if (text !== undefined && text !== null) {
      node.textContent = String(text);
    }
    return node;
  }

  function clearEl(node) {
    while (node.firstChild) {
      node.removeChild(node.firstChild);
    }
  }

  function showToast(message) {
    var toast = document.getElementById('admin-toast');
    if (!toast) return;
    toast.textContent = message;
    toast.hidden = false;
    if (toastTimer) {
      window.clearTimeout(toastTimer);
    }
    toastTimer = window.setTimeout(function () {
      toast.hidden = true;
    }, 3600);
  }

  function formatBytesMB(bytes) {
    return (bytes / (1024 * 1024)).toFixed(2);
  }

  function getTotalUploadBytes() {
    var total = 0;
    state.pendingUploads.forEach(function (item) {
      total += item.bytes;
    });
    return total;
  }

  function hasUnsavedChanges() {
    if (!state.draft) return false;
    var currentSnapshot = JSON.stringify(state.draft);
    return (
      currentSnapshot !== state.originalSnapshot ||
      state.pendingUploads.size > 0 ||
      state.pendingDeletes.size > 0
    );
  }

  function ensureBilingual(obj, key) {
    if (!obj[key] || typeof obj[key] !== 'object' || Array.isArray(obj[key])) {
      obj[key] = { ja: '', my: '' };
    }
    if (typeof obj[key].ja !== 'string') obj[key].ja = '';
    if (typeof obj[key].my !== 'string') obj[key].my = '';
    return obj[key];
  }

  function collectReferencedImages(content) {
    var refs = new Set();
    if (!content || typeof content !== 'object') return refs;
    if (content.meta) {
      if (content.meta.logoImage) refs.add(content.meta.logoImage);
      if (content.meta.heroImage) refs.add(content.meta.heroImage);
    }
    if (Array.isArray(content.gallery)) {
      content.gallery.forEach(function (item) {
        if (item && item.src) refs.add(item.src);
      });
    }
    if (Array.isArray(content.courses)) {
      content.courses.forEach(function (course) {
        if (course && Array.isArray(course.books)) {
          course.books.forEach(function (book) {
            if (book && book.image) refs.add(book.image);
          });
        }
      });
    }
    return refs;
  }

  function previewSrc(imagePath) {
    if (!imagePath) return '/images/logo.jpg';
    if (state.pendingUploads.has(imagePath)) {
      return state.pendingUploads.get(imagePath).dataUrl;
    }
    return '/' + String(imagePath).replace(/^\/+/, '');
  }

  function slugifyName(filename) {
    var base = String(filename || 'image')
      .replace(/\.[^.]+$/, '')
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 32);
    return base || 'photo';
  }

  function buildTargetPath(kind, filename) {
    var now = new Date();
    var stamp =
      String(now.getFullYear()) +
      String(now.getMonth() + 1).padStart(2, '0') +
      String(now.getDate()).padStart(2, '0') +
      '-' +
      String(now.getHours()).padStart(2, '0') +
      String(now.getMinutes()).padStart(2, '0') +
      String(now.getSeconds()).padStart(2, '0') +
      '-' +
      Math.random().toString(36).slice(2, 6);
    var slug = slugifyName(filename);

    if (kind === 'logo') {
      return 'images/logo-' + stamp;
    }
    if (kind === 'hero') {
      return 'images/hero-' + stamp + '.jpg';
    }
    if (kind === 'book') {
      return 'images/books/' + slug + '-' + stamp + '.jpg';
    }
    return 'images/gallery/' + slug + '-' + stamp + '.jpg';
  }

  /* --------------------------------------------------------------------------
     API Client
     -------------------------------------------------------------------------- */

  async function apiFetch(url, options) {
    var timeoutMs = (options && options.timeoutMs) || 25000;
    var controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var timer = controller
      ? window.setTimeout(function () {
          controller.abort();
        }, timeoutMs)
      : null;

    try {
      var res = await fetch(url, {
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          ...((options && options.headers) || {}),
        },
        method: (options && options.method) || 'GET',
        body: options && options.body ? JSON.stringify(options.body) : undefined,
        signal: controller ? controller.signal : undefined,
      });

      var rawText = '';
      try {
        rawText = await res.text();
      } catch (_readErr) {
        rawText = '';
      }

      var data = null;
      if (rawText) {
        try {
          data = JSON.parse(rawText);
        } catch (_parseErr) {
          data = null;
        }
      }

      if (!data || typeof data !== 'object') {
        data = res.ok
          ? {}
          : {
              error: rawText
                ? rawText.slice(0, 200)
                : 'Server returned HTTP ' + res.status + '.',
            };
      } else if (!res.ok && !data.error) {
        data.error = 'Server returned HTTP ' + res.status + '.';
      }

      return { ok: res.ok, status: res.status, data: data };
    } catch (err) {
      var isTimeout = err && err.name === 'AbortError';
      return {
        ok: false,
        status: isTimeout ? 408 : 0,
        data: {
          error: isTimeout
            ? 'Request timed out after ' + Math.round(timeoutMs / 1000) + 's. Please check your connection or Vercel function logs and try again.'
            : (err && err.message) || 'Network error while contacting server.',
        },
      };
    } finally {
      if (timer) {
        window.clearTimeout(timer);
      }
    }
  }

  /* --------------------------------------------------------------------------
     Image Compression & Upload Queue
     -------------------------------------------------------------------------- */

  function compressImageFile(file, kind) {
    return new Promise(function (resolve, reject) {
      if (!file || !file.type || file.type.indexOf('image/') !== 0) {
        reject(new Error('Please choose an image file (JPG, PNG, or WebP).'));
        return;
      }
      if (file.type === 'image/svg+xml') {
        reject(new Error('SVG images are not allowed for security reasons. Please upload JPG, PNG, or WebP.'));
        return;
      }

      var reader = new FileReader();
      reader.onerror = function () {
        reject(new Error('Could not read the selected image file.'));
      };
      reader.onload = function () {
        var img = new Image();
        img.onerror = function () {
          reject(new Error('The selected file could not be decoded as an image.'));
        };
        img.onload = function () {
          var maxDim = kind === 'logo' ? 600 : kind === 'book' ? 900 : 1600;
          var w = img.naturalWidth || img.width;
          var h = img.naturalHeight || img.height;
          if (!w || !h) {
            reject(new Error('Invalid image dimensions.'));
            return;
          }
          var scale = Math.min(1, maxDim / Math.max(w, h));
          var targetW = Math.max(1, Math.round(w * scale));
          var targetH = Math.max(1, Math.round(h * scale));

          var canvas = document.createElement('canvas');
          canvas.width = targetW;
          canvas.height = targetH;
          var ctx = canvas.getContext('2d');
          if (!ctx) {
            reject(new Error('Canvas is unavailable in this browser.'));
            return;
          }

          var usePng = kind === 'logo' && file.type === 'image/png';
          if (!usePng) {
            ctx.fillStyle = '#FFFFFF';
            ctx.fillRect(0, 0, targetW, targetH);
          }
          ctx.drawImage(img, 0, 0, targetW, targetH);

          var mime = usePng ? 'image/png' : 'image/jpeg';
          var quality = kind === 'logo' ? 0.88 : 0.82;
          var dataUrl = usePng ? canvas.toDataURL(mime) : canvas.toDataURL(mime, quality);
          var commaIdx = dataUrl.indexOf(',');
          var base64 = commaIdx !== -1 ? dataUrl.slice(commaIdx + 1) : '';
          var padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
          var bytes = Math.floor((base64.length * 3) / 4) - padding;

          if (bytes <= 0) {
            reject(new Error('Compressed image is empty.'));
            return;
          }
          if (bytes > MAX_SINGLE_BYTES) {
            reject(new Error('Image is still over 2 MB after compression. Please use a smaller image.'));
            return;
          }

          var path = buildTargetPath(kind, file.name);
          if (kind === 'logo') {
            path = path + (usePng ? '.png' : '.jpg');
          }

          resolve({ path: path, base64: base64, dataUrl: dataUrl, bytes: bytes });
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  async function handleImageUpload(file, kind, onAssigned) {
    try {
      var result = await compressImageFile(file, kind);
      var currentBytes = getTotalUploadBytes();
      if (currentBytes + result.bytes > MAX_TOTAL_BYTES) {
        showToast(
          'Pending uploads exceed 3.80 MB (' +
            formatBytesMB(currentBytes + result.bytes) +
            ' MB). Please click Publish Changes first, then upload more.'
        );
        return;
      }
      state.pendingDeletes.delete(result.path);
      state.pendingUploads.set(result.path, result);
      if (typeof onAssigned === 'function') {
        onAssigned(result.path);
      }
      updateStatusBar();
      renderActiveTab();
      showToast('Image ready: ' + result.path + ' (' + Math.round(result.bytes / 1024) + ' KB)');
    } catch (err) {
      showToast(err.message || 'Image upload failed.');
    }
  }

  /* --------------------------------------------------------------------------
     Topbar & Status Helpers
     -------------------------------------------------------------------------- */

  function updateStatusBar() {
    var repoPill = document.getElementById('repo-branch-pill');
    if (repoPill) {
      repoPill.textContent = (state.repo || 'GitHub') + ' · ' + (state.branch || 'main');
    }

    var dirtyBadge = document.getElementById('dirty-badge');
    var dirty = hasUnsavedChanges();
    if (dirtyBadge) {
      dirtyBadge.textContent = dirty ? 'Unsaved changes' : 'No unsaved changes';
      dirtyBadge.className = dirty ? 'pill pill-warning' : 'pill pill-muted';
    }

    var meter = document.getElementById('upload-meter');
    var totalBytes = getTotalUploadBytes();
    if (meter) {
      meter.textContent = 'Uploads: ' + formatBytesMB(totalBytes) + ' / 3.80 MB';
      meter.className = totalBytes > MAX_TOTAL_BYTES * 0.85 ? 'pill pill-warning' : 'pill pill-muted';
    }

    var publishBtn = document.getElementById('publish-btn');
    if (publishBtn) {
      publishBtn.disabled = state.busy || !dirty;
    }

    var reloadBtn = document.getElementById('reload-btn');
    if (reloadBtn) {
      reloadBtn.disabled = state.busy;
    }
  }

  function showPublishBanner(kind, message, linkHref, linkText) {
    var banner = document.getElementById('publish-banner');
    if (!banner) return;
    clearEl(banner);
    banner.className = 'publish-banner alert ' + (kind === 'error' ? 'alert-error' : 'alert-success');
    var left = el('div', '', message);
    banner.appendChild(left);

    var right = el('div', 'item-toolbar');
    if (linkHref) {
      var a = el('a', 'btn btn-outline btn-sm', linkText || 'View Commit ↗');
      a.href = linkHref;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      right.appendChild(a);
    }
    var dismiss = el('button', 'btn btn-ghost btn-sm', 'Dismiss');
    dismiss.type = 'button';
    dismiss.addEventListener('click', function () {
      banner.hidden = true;
    });
    right.appendChild(dismiss);
    banner.appendChild(right);
    banner.hidden = false;
  }

  /* --------------------------------------------------------------------------
     Reusable Form Field Builders
     -------------------------------------------------------------------------- */

  function createSingleField(labelText, value, onChange, options) {
    var opts = options || {};
    var group = el('div', 'field-group');
    var lbl = el('label', 'field-label', labelText);
    var input = opts.multiline ? document.createElement('textarea') : document.createElement('input');
    input.className = opts.multiline ? 'field-textarea' : 'field-input';
    if (!opts.multiline) {
      input.type = opts.type || 'text';
    }
    if (opts.placeholder) {
      input.placeholder = opts.placeholder;
    }
    input.value = typeof value === 'string' ? value : '';
    input.addEventListener('input', function () {
      onChange(input.value);
      updateStatusBar();
    });
    group.appendChild(lbl);
    group.appendChild(input);
    return group;
  }

  function createSelectField(labelText, value, choices, onChange) {
    var group = el('div', 'field-group');
    group.appendChild(el('label', 'field-label', labelText));
    var select = document.createElement('select');
    select.className = 'field-select';
    choices.forEach(function (ch) {
      var opt = document.createElement('option');
      opt.value = ch.value;
      opt.textContent = ch.label;
      if (ch.value === value) {
        opt.selected = true;
      }
      select.appendChild(opt);
    });
    select.addEventListener('change', function () {
      onChange(select.value);
      updateStatusBar();
    });
    group.appendChild(select);
    return group;
  }

  function createBilingualField(labelText, obj, key, options) {
    var opts = options || {};
    var target = ensureBilingual(obj, key);
    var wrap = el('div', 'field-group');
    wrap.appendChild(el('span', 'field-label', labelText));

    var grid = el('div', 'bilingual-grid');

    ['ja', 'my'].forEach(function (lang) {
      var col = el('div', 'field-group');
      var subLabel = el('label', 'field-label');
      subLabel.appendChild(el('span', 'lang-tag', lang.toUpperCase()));
      subLabel.appendChild(
        document.createTextNode(lang === 'ja' ? 'Japanese (日本語)' : 'Myanmar (မြန်မာ)')
      );

      var input = opts.multiline ? document.createElement('textarea') : document.createElement('input');
      input.className = opts.multiline ? 'field-textarea' : 'field-input';
      if (!opts.multiline) {
        input.type = 'text';
      }
      input.value = target[lang] || '';
      input.addEventListener('input', function () {
        target[lang] = input.value;
        updateStatusBar();
      });

      col.appendChild(subLabel);
      col.appendChild(input);
      grid.appendChild(col);
    });

    wrap.appendChild(grid);
    return wrap;
  }

  function createImageField(labelText, currentPath, kind, onChangePath) {
    var wrap = el('div', 'field-group');
    wrap.appendChild(el('span', 'field-label', labelText));

    var box = el('div', 'image-field-card');
    var img = document.createElement('img');
    img.className = 'image-preview-thumb';
    img.src = previewSrc(currentPath);
    img.alt = currentPath || 'Image preview';

    var info = el('div', 'image-field-info');
    var code = el('code', 'image-path-code', currentPath || '(No image selected)');
    info.appendChild(code);

    var actions = el('div', 'image-field-actions');

    var fileInput = document.createElement('input');
    fileInput.type = 'file';
    fileInput.accept = 'image/jpeg,image/png,image/webp';
    fileInput.className = 'hidden-file-input';
    fileInput.addEventListener('change', function () {
      var file = fileInput.files && fileInput.files[0];
      fileInput.value = '';
      if (!file) return;
      handleImageUpload(file, kind, function (newPath) {
        onChangePath(newPath);
      });
    });

    var uploadBtn = el('button', 'btn btn-outline btn-sm', 'Upload New Photo');
    uploadBtn.type = 'button';
    uploadBtn.addEventListener('click', function () {
      fileInput.click();
    });

    var pickBtn = el('button', 'btn btn-ghost btn-sm', 'Choose Existing');
    pickBtn.type = 'button';
    pickBtn.addEventListener('click', function () {
      openImagePicker(function (pickedPath) {
        onChangePath(pickedPath);
        updateStatusBar();
        renderActiveTab();
      });
    });

    actions.appendChild(fileInput);
    actions.appendChild(uploadBtn);
    actions.appendChild(pickBtn);
    info.appendChild(actions);

    box.appendChild(img);
    box.appendChild(info);
    wrap.appendChild(box);
    return wrap;
  }

  function createArrayToolbar(arr, index, onMutate) {
    var bar = el('div', 'item-toolbar');

    var upBtn = el('button', 'btn btn-outline btn-sm', '↑');
    upBtn.type = 'button';
    upBtn.title = 'Move up';
    upBtn.disabled = index === 0;
    upBtn.addEventListener('click', function () {
      if (index > 0) {
        var tmp = arr[index - 1];
        arr[index - 1] = arr[index];
        arr[index] = tmp;
        onMutate();
      }
    });

    var downBtn = el('button', 'btn btn-outline btn-sm', '↓');
    downBtn.type = 'button';
    downBtn.title = 'Move down';
    downBtn.disabled = index === arr.length - 1;
    downBtn.addEventListener('click', function () {
      if (index < arr.length - 1) {
        var tmp = arr[index + 1];
        arr[index + 1] = arr[index];
        arr[index] = tmp;
        onMutate();
      }
    });

    var delBtn = el('button', 'btn btn-danger btn-sm', 'Delete');
    delBtn.type = 'button';
    delBtn.addEventListener('click', function () {
      arr.splice(index, 1);
      onMutate();
    });

    bar.appendChild(upBtn);
    bar.appendChild(downBtn);
    bar.appendChild(delBtn);
    return bar;
  }

  /* --------------------------------------------------------------------------
     Image Picker Modal
     -------------------------------------------------------------------------- */

  function getAvailableImages() {
    var set = new Set();
    state.repoImages.forEach(function (p) {
      if (!state.pendingDeletes.has(p)) {
        set.add(p);
      }
    });
    state.pendingUploads.forEach(function (_val, p) {
      set.add(p);
    });
    return Array.from(set).sort();
  }

  function renderPickerGrid(filterText) {
    var grid = document.getElementById('picker-grid');
    if (!grid) return;
    clearEl(grid);
    var q = String(filterText || '').trim().toLowerCase();
    var items = getAvailableImages().filter(function (p) {
      return !q || p.toLowerCase().indexOf(q) !== -1;
    });

    if (items.length === 0) {
      grid.appendChild(el('p', 'section-hint', 'No matching images found.'));
      return;
    }

    items.forEach(function (imagePath) {
      var btn = el('button', 'picker-item');
      btn.type = 'button';
      var img = document.createElement('img');
      img.src = previewSrc(imagePath);
      img.alt = imagePath;
      img.loading = 'lazy';
      btn.appendChild(img);
      btn.appendChild(el('span', '', imagePath));
      btn.addEventListener('click', function () {
        var cb = state.pickerCallback;
        closeImagePicker();
        if (typeof cb === 'function') {
          cb(imagePath);
        }
      });
      grid.appendChild(btn);
    });
  }

  function openImagePicker(callback) {
    var modal = document.getElementById('image-picker-modal');
    var search = document.getElementById('picker-search');
    if (!modal) return;
    state.pickerCallback = callback;
    if (search) search.value = '';
    renderPickerGrid('');
    modal.hidden = false;
    if (search) search.focus();
  }

  function closeImagePicker() {
    var modal = document.getElementById('image-picker-modal');
    if (modal) modal.hidden = true;
    state.pickerCallback = null;
  }

  /* --------------------------------------------------------------------------
     Tab Renderers (All Sections)
     -------------------------------------------------------------------------- */

  function renderBrandTab(panel) {
    var d = state.draft;
    var head = el('div', 'section-head');
    var headText = el('div');
    headText.appendChild(el('h1', 'section-heading', 'Brand, Hero & Highlights'));
    headText.appendChild(
      el('p', 'section-hint', 'Edit logo, hero classroom photo, main headlines, footer notes, and highlight stats.')
    );
    head.appendChild(headText);
    panel.appendChild(head);

    var imagesCard = el('section', 'admin-card fields-stack');
    imagesCard.appendChild(el('h2', 'card-title', 'Logo & Hero Images'));
    imagesCard.appendChild(
      createImageField('School Logo (images/logo...)', d.meta.logoImage || 'images/logo.jpg', 'logo', function (p) {
        d.meta.logoImage = p;
      })
    );
    imagesCard.appendChild(
      createImageField('Hero Classroom Photo', d.meta.heroImage || 'images/main-classroom.jpg', 'hero', function (p) {
        d.meta.heroImage = p;
      })
    );
    imagesCard.appendChild(createBilingualField('Hero Photo Caption', d.ui, 'heroPhotoCaption'));
    panel.appendChild(imagesCard);

    var metaCard = el('section', 'admin-card fields-stack');
    metaCard.appendChild(el('h2', 'card-title', 'School Identity & Hero Text'));
    metaCard.appendChild(
      createSingleField('English Brand Name', d.meta.brandEn || '', function (val) {
        d.meta.brandEn = val;
      })
    );
    metaCard.appendChild(createBilingualField('Browser Tab Title (siteTitle)', d.meta, 'siteTitle'));
    metaCard.appendChild(createBilingualField('Local Brand Name (brandLocal)', d.meta, 'brandLocal'));
    metaCard.appendChild(createBilingualField('Intake / Enrollment Badge', d.meta, 'intakeBadge'));
    metaCard.appendChild(createBilingualField('Hero Main Title', d.meta, 'heroTitle', { multiline: true }));
    metaCard.appendChild(createBilingualField('Hero Subtitle', d.meta, 'heroSubtitle', { multiline: true }));
    metaCard.appendChild(createBilingualField('Primary Button (View Courses)', d.ui, 'heroPrimaryCta'));
    metaCard.appendChild(createBilingualField('Secondary Button (Contact)', d.ui, 'heroSecondaryCta'));
    metaCard.appendChild(createBilingualField('Footer Copyright', d.meta, 'copyright'));
    metaCard.appendChild(createBilingualField('Footer Privacy Note', d.meta, 'privacyNote', { multiline: true }));
    panel.appendChild(metaCard);

    var statsCard = el('section', 'admin-card fields-stack');
    var statsHead = el('div', 'card-title-row');
    statsHead.appendChild(el('h2', 'card-title', 'Hero Highlight Stats (' + d.stats.length + ')'));
    var addStatBtn = el('button', 'btn btn-outline btn-sm', '+ Add Stat');
    addStatBtn.type = 'button';
    addStatBtn.addEventListener('click', function () {
      d.stats.push({ value: { ja: '', my: '' }, label: { ja: '', my: '' } });
      updateStatusBar();
      renderActiveTab();
    });
    statsHead.appendChild(addStatBtn);
    statsCard.appendChild(statsHead);

    d.stats.forEach(function (stat, idx) {
      var item = el('div', 'nested-card fields-stack');
      var rowHead = el('div', 'card-title-row');
      rowHead.appendChild(el('strong', '', 'Stat #' + (idx + 1)));
      rowHead.appendChild(
        createArrayToolbar(d.stats, idx, function () {
          updateStatusBar();
          renderActiveTab();
        })
      );
      item.appendChild(rowHead);
      item.appendChild(createBilingualField('Highlight Value', stat, 'value'));
      item.appendChild(createBilingualField('Highlight Label', stat, 'label'));
      statsCard.appendChild(item);
    });

    panel.appendChild(statsCard);
  }

  function renderAboutTab(panel) {
    var d = state.draft;
    var head = el('div', 'section-head');
    var headText = el('div');
    headText.appendChild(el('h1', 'section-heading', 'About, Strengths & Instructors'));
    headText.appendChild(el('p', 'section-hint', 'Edit school mission, key strengths, and instructor profiles.'));
    head.appendChild(headText);
    panel.appendChild(head);

    var secCard = el('section', 'admin-card fields-stack');
    secCard.appendChild(el('h2', 'card-title', 'Section Heading & Mission'));
    secCard.appendChild(createBilingualField('About Section Title', d.ui.sections, 'aboutTitle'));
    secCard.appendChild(createBilingualField('About Section Subtitle', d.ui.sections, 'aboutDesc', { multiline: true }));
    secCard.appendChild(createBilingualField('About Overview Narrative', d.about, 'mission', { multiline: true }));
    secCard.appendChild(createBilingualField('About Full Story (Read More)', d.about, 'storyMore', { multiline: true }));
    secCard.appendChild(
      createImageField('About School Entrance Photo', d.about.schoolImage || 'images/gallery/school-entrance.jpg', 'gallery', function (p) {
        d.about.schoolImage = p;
      })
    );
    secCard.appendChild(createBilingualField('Our Mission Statement', d.about, 'missionStatement', { multiline: true }));
    secCard.appendChild(createBilingualField('Our Vision Statement', d.about, 'vision', { multiline: true }));
    secCard.appendChild(createBilingualField('Team Subsection Heading', d.ui.sections, 'teachersHeading'));
    panel.appendChild(secCard);

    var strengthsCard = el('section', 'admin-card fields-stack');
    var sHead = el('div', 'card-title-row');
    sHead.appendChild(el('h2', 'card-title', 'Learning Strengths (' + d.about.strengths.length + ')'));
    var addStrengthBtn = el('button', 'btn btn-outline btn-sm', '+ Add Strength');
    addStrengthBtn.type = 'button';
    addStrengthBtn.addEventListener('click', function () {
      d.about.strengths.push({
        icon: 'users',
        title: { ja: '', my: '' },
        description: { ja: '', my: '' },
      });
      updateStatusBar();
      renderActiveTab();
    });
    sHead.appendChild(addStrengthBtn);
    strengthsCard.appendChild(sHead);

    d.about.strengths.forEach(function (s, idx) {
      var box = el('div', 'nested-card fields-stack');
      var top = el('div', 'card-title-row');
      top.appendChild(el('strong', '', 'Strength #' + (idx + 1)));
      top.appendChild(
        createArrayToolbar(d.about.strengths, idx, function () {
          updateStatusBar();
          renderActiveTab();
        })
      );
      box.appendChild(top);
      box.appendChild(
        createSelectField(
          'Icon',
          s.icon || 'users',
          [
            { value: 'users', label: 'Users / Small Group' },
            { value: 'book', label: 'Book / Textbook' },
            { value: 'laptop', label: 'Laptop / Online' },
            { value: 'compass', label: 'Compass / Guidance' },
          ],
          function (val) {
            s.icon = val;
          }
        )
      );
      box.appendChild(createBilingualField('Title', s, 'title'));
      box.appendChild(createBilingualField('Description', s, 'description', { multiline: true }));
      strengthsCard.appendChild(box);
    });
    panel.appendChild(strengthsCard);

    var instCard = el('section', 'admin-card fields-stack');
    var iHead = el('div', 'card-title-row');
    iHead.appendChild(el('h2', 'card-title', 'Instructors (' + d.about.instructors.length + ')'));
    var addInstBtn = el('button', 'btn btn-outline btn-sm', '+ Add Instructor');
    addInstBtn.type = 'button';
    addInstBtn.addEventListener('click', function () {
      d.about.instructors.push({
        gender: 'female',
        name: { ja: '', my: '' },
        role: { ja: '', my: '' },
        credentials: { ja: '', my: '' },
        bio: { ja: '', my: '' },
      });
      updateStatusBar();
      renderActiveTab();
    });
    iHead.appendChild(addInstBtn);
    instCard.appendChild(iHead);

    d.about.instructors.forEach(function (inst, idx) {
      var box = el('div', 'nested-card fields-stack');
      var top = el('div', 'card-title-row');
      top.appendChild(el('strong', '', (inst.name && inst.name.ja) || 'Instructor #' + (idx + 1)));
      top.appendChild(
        createArrayToolbar(d.about.instructors, idx, function () {
          updateStatusBar();
          renderActiveTab();
        })
      );
      box.appendChild(top);
      box.appendChild(
        createSelectField(
          'Avatar Icon',
          inst.gender === 'female' ? 'female' : 'male',
          [
            { value: 'female', label: 'Female' },
            { value: 'male', label: 'Male' },
          ],
          function (val) {
            inst.gender = val;
          }
        )
      );
      box.appendChild(createBilingualField('Name', inst, 'name'));
      box.appendChild(createBilingualField('Role / Classes', inst, 'role'));
      box.appendChild(createBilingualField('Credentials', inst, 'credentials'));
      box.appendChild(createBilingualField('Bio', inst, 'bio', { multiline: true }));
      instCard.appendChild(box);
    });
    panel.appendChild(instCard);
  }

  function renderServicesTab(panel) {
    var d = state.draft;
    if (!d.services || typeof d.services !== 'object') {
      d.services = { items: [], whyChoose: [] };
    }
    if (!Array.isArray(d.services.items)) d.services.items = [];
    if (!Array.isArray(d.services.whyChoose)) d.services.whyChoose = [];

    var head = el('div', 'section-head');
    var headText = el('div');
    headText.appendChild(el('h1', 'section-heading', 'Our Services & Why Choose Us'));
    headText.appendChild(el('p', 'section-hint', 'Edit school services and reasons to choose Hikari Academy.'));
    head.appendChild(headText);
    panel.appendChild(head);

    var secCard = el('section', 'admin-card fields-stack');
    secCard.appendChild(el('h2', 'card-title', 'Services Section Headings'));
    secCard.appendChild(createBilingualField('Services Section Title', d.ui.sections, 'servicesTitle'));
    secCard.appendChild(createBilingualField('Services Section Description', d.ui.sections, 'servicesDesc', { multiline: true }));
    secCard.appendChild(createBilingualField('Why Choose Heading', d.ui.sections, 'whyChooseHeading'));
    panel.appendChild(secCard);

    var itemsCard = el('section', 'admin-card fields-stack');
    var iHead = el('div', 'card-title-row');
    iHead.appendChild(el('h2', 'card-title', 'Services List (' + d.services.items.length + ')'));
    var addSvcBtn = el('button', 'btn btn-outline btn-sm', '+ Add Service');
    addSvcBtn.type = 'button';
    addSvcBtn.addEventListener('click', function () {
      d.services.items.push({ icon: 'book', title: { ja: '', my: '' }, description: { ja: '', my: '' } });
      updateStatusBar();
      renderActiveTab();
    });
    iHead.appendChild(addSvcBtn);
    itemsCard.appendChild(iHead);

    d.services.items.forEach(function (item, idx) {
      var box = el('div', 'nested-card fields-stack');
      var top = el('div', 'card-title-row');
      top.appendChild(el('strong', '', 'Service #' + (idx + 1)));
      top.appendChild(
        createArrayToolbar(d.services.items, idx, function () {
          updateStatusBar();
          renderActiveTab();
        })
      );
      box.appendChild(top);
      box.appendChild(createBilingualField('Title', item, 'title'));
      box.appendChild(createBilingualField('Description', item, 'description', { multiline: true }));
      itemsCard.appendChild(box);
    });
    panel.appendChild(itemsCard);

    var whyCard = el('section', 'admin-card fields-stack');
    var wHead = el('div', 'card-title-row');
    wHead.appendChild(el('h2', 'card-title', 'Why Choose Us Points (' + d.services.whyChoose.length + ')'));
    var addWhyBtn = el('button', 'btn btn-outline btn-sm', '+ Add Point');
    addWhyBtn.type = 'button';
    addWhyBtn.addEventListener('click', function () {
      d.services.whyChoose.push({ title: { ja: '', my: '' }, description: { ja: '', my: '' } });
      updateStatusBar();
      renderActiveTab();
    });
    wHead.appendChild(addWhyBtn);
    whyCard.appendChild(wHead);

    d.services.whyChoose.forEach(function (w, idx) {
      var box = el('div', 'nested-card fields-stack');
      var top = el('div', 'card-title-row');
      top.appendChild(el('strong', '', 'Point #' + (idx + 1)));
      top.appendChild(
        createArrayToolbar(d.services.whyChoose, idx, function () {
          updateStatusBar();
          renderActiveTab();
        })
      );
      box.appendChild(top);
      box.appendChild(createBilingualField('Title', w, 'title'));
      box.appendChild(createBilingualField('Description', w, 'description', { multiline: true }));
      whyCard.appendChild(box);
    });
    panel.appendChild(whyCard);
  }

  function renderStudyTab(panel) {
    var d = state.draft;
    if (!d.studyInJapan || typeof d.studyInJapan !== 'object') {
      d.studyInJapan = {
        intro: { ja: '', my: '' },
        intakes: [],
        intakeNote: { ja: '', my: '' },
        cities: [],
        educationRequirement: { ja: '', my: '' },
        languageRequirement: { ja: '', my: '' },
        documents: [],
      };
    }
    if (!Array.isArray(d.studyInJapan.intakes)) d.studyInJapan.intakes = [];
    if (!Array.isArray(d.studyInJapan.cities)) d.studyInJapan.cities = [];
    if (!Array.isArray(d.studyInJapan.documents)) d.studyInJapan.documents = [];

    var head = el('div', 'section-head');
    var headText = el('div');
    headText.appendChild(el('h1', 'section-heading', 'Study in Japan'));
    headText.appendChild(el('p', 'section-hint', 'Edit intakes, Japan cities, eligibility requirements, and required document checklist.'));
    head.appendChild(headText);
    panel.appendChild(head);

    var secCard = el('section', 'admin-card fields-stack');
    secCard.appendChild(el('h2', 'card-title', 'Section Headings & Requirements'));
    secCard.appendChild(createBilingualField('Section Title', d.ui.sections, 'studyInJapanTitle'));
    secCard.appendChild(createBilingualField('Section Description', d.ui.sections, 'studyInJapanDesc', { multiline: true }));
    secCard.appendChild(createBilingualField('Intro Banner', d.studyInJapan, 'intro', { multiline: true }));
    secCard.appendChild(createBilingualField('Intake Note', d.studyInJapan, 'intakeNote', { multiline: true }));
    secCard.appendChild(createBilingualField('Education Requirement', d.studyInJapan, 'educationRequirement', { multiline: true }));
    secCard.appendChild(createBilingualField('Japanese Language Requirement', d.studyInJapan, 'languageRequirement', { multiline: true }));
    panel.appendChild(secCard);

    [
      { key: 'intakes', title: 'Intakes', addLabel: '+ Add Intake', multiline: false },
      { key: 'cities', title: 'Available Japan Cities', addLabel: '+ Add City', multiline: false },
      { key: 'documents', title: 'Required Documents Checklist', addLabel: '+ Add Document', multiline: true },
    ].forEach(function (cfg) {
      var list = d.studyInJapan[cfg.key];
      var card = el('section', 'admin-card fields-stack');
      var cHead = el('div', 'card-title-row');
      cHead.appendChild(el('h2', 'card-title', cfg.title + ' (' + list.length + ')'));
      var addBtn = el('button', 'btn btn-outline btn-sm', cfg.addLabel);
      addBtn.type = 'button';
      addBtn.addEventListener('click', function () {
        list.push({ ja: '', my: '' });
        updateStatusBar();
        renderActiveTab();
      });
      cHead.appendChild(addBtn);
      card.appendChild(cHead);

      list.forEach(function (_item, idx) {
        var box = el('div', 'nested-card fields-stack');
        var top = el('div', 'card-title-row');
        top.appendChild(el('strong', '', '#' + (idx + 1)));
        top.appendChild(
          createArrayToolbar(list, idx, function () {
            updateStatusBar();
            renderActiveTab();
          })
        );
        box.appendChild(top);
        box.appendChild(createBilingualField('Text', list, idx, { multiline: cfg.multiline }));
        card.appendChild(box);
      });
      panel.appendChild(card);
    });
  }

  function renderCoursesTab(panel) {
    var d = state.draft;
    var head = el('div', 'section-head');
    var headText = el('div');
    headText.appendChild(el('h1', 'section-heading', 'Courses & Textbooks'));
    headText.appendChild(el('p', 'section-hint', 'Edit course details, highlights, fees, and textbook cover photos.'));
    head.appendChild(headText);

    var addCourseBtn = el('button', 'btn btn-primary btn-sm', '+ Add Course');
    addCourseBtn.type = 'button';
    addCourseBtn.addEventListener('click', function () {
      var newId = 'course-' + Date.now().toString(36);
      d.courses.push({
        id: newId,
        level: 'New',
        title: { ja: '新しいコース', my: 'သင်တန်းအသစ်' },
        duration: { ja: '', my: '' },
        textbook: { ja: '', my: '' },
        format: { ja: '', my: '' },
        fee: { ja: '', my: '' },
        summary: { ja: '', my: '' },
        description: { ja: '', my: '' },
        highlights: { ja: [''], my: [''] },
        books: [],
      });
      state.expandedCourses.add(newId);
      updateStatusBar();
      renderActiveTab();
    });
    head.appendChild(addCourseBtn);
    panel.appendChild(head);

    var secCard = el('section', 'admin-card fields-stack');
    secCard.appendChild(el('h2', 'card-title', 'Courses Section Heading'));
    secCard.appendChild(createBilingualField('Section Title', d.ui.sections, 'coursesTitle'));
    secCard.appendChild(createBilingualField('Section Description', d.ui.sections, 'coursesDesc', { multiline: true }));
    panel.appendChild(secCard);

    d.courses.forEach(function (course, cIdx) {
      if (!course.id) {
        course.id = 'course-' + cIdx;
      }
      if (!course.highlights || typeof course.highlights !== 'object') {
        course.highlights = { ja: [], my: [] };
      }
      if (!Array.isArray(course.highlights.ja)) course.highlights.ja = [];
      if (!Array.isArray(course.highlights.my)) course.highlights.my = [];
      if (!Array.isArray(course.books)) course.books = [];

      var details = document.createElement('details');
      details.className = 'course-details';
      details.open = state.expandedCourses.has(course.id);
      details.addEventListener('toggle', function () {
        if (details.open) {
          state.expandedCourses.add(course.id);
        } else {
          state.expandedCourses.delete(course.id);
        }
      });

      var summary = document.createElement('summary');
      summary.className = 'course-summary';
      var sumLeft = el('div', 'course-summary-left');
      sumLeft.appendChild(el('span', 'pill pill-accent', course.level || 'Course'));
      sumLeft.appendChild(
        el('strong', '', (course.title && course.title.ja) || 'Course #' + (cIdx + 1))
      );
      summary.appendChild(sumLeft);

      var toolbar = createArrayToolbar(d.courses, cIdx, function () {
        updateStatusBar();
        renderActiveTab();
      });
      toolbar.addEventListener('click', function (evt) {
        evt.preventDefault();
        evt.stopPropagation();
      });
      summary.appendChild(toolbar);
      details.appendChild(summary);

      var body = el('div', 'course-details-body fields-stack');

      var topRow = el('div', 'two-col-grid');
      topRow.appendChild(
        createSingleField('Course ID (URL anchor, e.g. course-n5)', course.id, function (val) {
          var oldId = course.id;
          course.id = val;
          if (state.expandedCourses.has(oldId)) {
            state.expandedCourses.delete(oldId);
            state.expandedCourses.add(val);
          }
        })
      );
      topRow.appendChild(
        createSingleField('Level Badge (e.g. N5, N4, Kaiwa)', course.level || '', function (val) {
          course.level = val;
        })
      );
      body.appendChild(topRow);

      body.appendChild(createBilingualField('Course Title', course, 'title'));
      body.appendChild(createBilingualField('Duration', course, 'duration'));
      body.appendChild(createBilingualField('Textbook Summary', course, 'textbook'));
      body.appendChild(createBilingualField('Format (In-person / Online)', course, 'format'));
      body.appendChild(createBilingualField('Fee', course, 'fee'));
      body.appendChild(createBilingualField('Short Card Summary', course, 'summary', { multiline: true }));
      body.appendChild(createBilingualField('Full Popup Description', course, 'description', { multiline: true }));

      // Highlights
      var hlWrap = el('div', 'sub-block fields-stack');
      hlWrap.appendChild(el('strong', '', 'Learning Highlights (Bullet Points)'));
      var hlGrid = el('div', 'bilingual-grid');

      ['ja', 'my'].forEach(function (lang) {
        var col = el('div', 'fields-stack');
        var colHead = el('div', 'sub-block-header');
        var lbl = el('span', 'field-label');
        lbl.appendChild(el('span', 'lang-tag', lang.toUpperCase()));
        lbl.appendChild(document.createTextNode(lang === 'ja' ? 'Japanese Points' : 'Myanmar Points'));
        colHead.appendChild(lbl);

        var addPtBtn = el('button', 'btn btn-outline btn-sm', '+ Point');
        addPtBtn.type = 'button';
        addPtBtn.addEventListener('click', function () {
          course.highlights[lang].push('');
          updateStatusBar();
          renderActiveTab();
        });
        colHead.appendChild(addPtBtn);
        col.appendChild(colHead);

        course.highlights[lang].forEach(function (pt, pIdx) {
          var row = el('div', 'list-item-row');
          var inp = document.createElement('input');
          inp.type = 'text';
          inp.className = 'field-input';
          inp.value = pt || '';
          inp.addEventListener('input', function () {
            course.highlights[lang][pIdx] = inp.value;
            updateStatusBar();
          });
          var rm = el('button', 'btn btn-danger btn-sm', '×');
          rm.type = 'button';
          rm.addEventListener('click', function () {
            course.highlights[lang].splice(pIdx, 1);
            updateStatusBar();
            renderActiveTab();
          });
          row.appendChild(inp);
          row.appendChild(rm);
          col.appendChild(row);
        });

        hlGrid.appendChild(col);
      });
      hlWrap.appendChild(hlGrid);
      body.appendChild(hlWrap);

      // Books
      var booksWrap = el('div', 'sub-block fields-stack');
      var bHead = el('div', 'sub-block-header');
      bHead.appendChild(el('strong', '', 'Textbooks & Cover Photos (' + course.books.length + ')'));
      var addBookBtn = el('button', 'btn btn-outline btn-sm', '+ Add Textbook');
      addBookBtn.type = 'button';
      addBookBtn.addEventListener('click', function () {
        course.books.push({
          image: 'images/books/n5-books.jpg',
          title: { ja: '', my: '' },
          note: { ja: '', my: '' },
        });
        updateStatusBar();
        renderActiveTab();
      });
      bHead.appendChild(addBookBtn);
      booksWrap.appendChild(bHead);

      course.books.forEach(function (book, bIdx) {
        var bCard = el('div', 'nested-card fields-stack');
        var bTop = el('div', 'card-title-row');
        bTop.appendChild(el('strong', '', 'Textbook #' + (bIdx + 1)));
        bTop.appendChild(
          createArrayToolbar(course.books, bIdx, function () {
            updateStatusBar();
            renderActiveTab();
          })
        );
        bCard.appendChild(bTop);
        bCard.appendChild(
          createImageField('Book Cover Photo', book.image || '', 'book', function (newPath) {
            book.image = newPath;
          })
        );
        bCard.appendChild(createBilingualField('Book Title', book, 'title'));
        bCard.appendChild(createBilingualField('Book Note', book, 'note'));
        booksWrap.appendChild(bCard);
      });

      body.appendChild(booksWrap);
      details.appendChild(body);
      panel.appendChild(details);
    });
  }

  function renderGalleryTab(panel) {
    var d = state.draft;
    var head = el('div', 'section-head');
    var headText = el('div');
    headText.appendChild(el('h1', 'section-heading', 'Photo Gallery'));
    headText.appendChild(el('p', 'section-hint', 'Upload classroom/event photos and edit bilingual titles & captions.'));
    head.appendChild(headText);

    var addBtn = el('button', 'btn btn-primary btn-sm', '+ Add Gallery Photo');
    addBtn.type = 'button';
    addBtn.addEventListener('click', function () {
      d.gallery.push({
        id: 'gal-' + Date.now().toString(36),
        src: 'images/main-classroom.jpg',
        category: 'classroom',
        date: new Date().toISOString().slice(0, 7),
        title: { ja: '', my: '' },
        caption: { ja: '', my: '' },
      });
      updateStatusBar();
      renderActiveTab();
    });
    head.appendChild(addBtn);
    panel.appendChild(head);

    var secCard = el('section', 'admin-card fields-stack');
    secCard.appendChild(el('h2', 'card-title', 'Gallery Section Heading'));
    secCard.appendChild(createBilingualField('Section Title', d.ui.sections, 'galleryTitle'));
    secCard.appendChild(createBilingualField('Section Description', d.ui.sections, 'galleryDesc', { multiline: true }));
    panel.appendChild(secCard);

    d.gallery.forEach(function (item, idx) {
      var card = el('section', 'admin-card fields-stack');
      var top = el('div', 'card-title-row');
      top.appendChild(el('h3', 'card-title', (item.title && item.title.ja) || 'Photo #' + (idx + 1)));
      top.appendChild(
        createArrayToolbar(d.gallery, idx, function () {
          updateStatusBar();
          renderActiveTab();
        })
      );
      card.appendChild(top);

      card.appendChild(
        createImageField('Gallery Image', item.src || '', 'gallery', function (newPath) {
          item.src = newPath;
        })
      );

      var metaRow = el('div', 'three-col-grid');
      metaRow.appendChild(
        createSingleField('ID', item.id || '', function (val) {
          item.id = val;
        })
      );
      metaRow.appendChild(
        createSelectField(
          'Category',
          item.category || 'classroom',
          [
            { value: 'classroom', label: 'Classroom' },
            { value: 'culture', label: 'Culture / Event' },
            { value: 'events', label: 'Achievements / Memories' },
            { value: 'campus', label: 'Campus' },
          ],
          function (val) {
            item.category = val;
          }
        )
      );
      metaRow.appendChild(
        createSingleField('Date (YYYY-MM)', item.date || '', function (val) {
          item.date = val;
        })
      );
      card.appendChild(metaRow);

      card.appendChild(createBilingualField('Photo Title', item, 'title'));
      card.appendChild(createBilingualField('Photo Caption', item, 'caption', { multiline: true }));
      panel.appendChild(card);
    });
  }

  function renderFaqsTab(panel) {
    var d = state.draft;
    var head = el('div', 'section-head');
    var headText = el('div');
    headText.appendChild(el('h1', 'section-heading', 'Frequently Asked Questions'));
    headText.appendChild(el('p', 'section-hint', 'Add, reorder, or update bilingual Q&A items.'));
    head.appendChild(headText);

    var addBtn = el('button', 'btn btn-primary btn-sm', '+ Add FAQ');
    addBtn.type = 'button';
    addBtn.addEventListener('click', function () {
      d.faqs.push({ question: { ja: '', my: '' }, answer: { ja: '', my: '' } });
      updateStatusBar();
      renderActiveTab();
    });
    head.appendChild(addBtn);
    panel.appendChild(head);

    var secCard = el('section', 'admin-card fields-stack');
    secCard.appendChild(el('h2', 'card-title', 'FAQ Section Heading'));
    secCard.appendChild(createBilingualField('Section Title', d.ui.sections, 'faqTitle'));
    secCard.appendChild(createBilingualField('Section Description', d.ui.sections, 'faqDesc', { multiline: true }));
    panel.appendChild(secCard);

    d.faqs.forEach(function (faq, idx) {
      var card = el('section', 'admin-card fields-stack');
      var top = el('div', 'card-title-row');
      top.appendChild(el('h3', 'card-title', 'Question #' + (idx + 1)));
      top.appendChild(
        createArrayToolbar(d.faqs, idx, function () {
          updateStatusBar();
          renderActiveTab();
        })
      );
      card.appendChild(top);
      card.appendChild(createBilingualField('Question', faq, 'question'));
      card.appendChild(createBilingualField('Answer', faq, 'answer', { multiline: true }));
      panel.appendChild(card);
    });
  }

  function renderContactTab(panel) {
    var d = state.draft;
    var head = el('div', 'section-head');
    var headText = el('div');
    headText.appendChild(el('h1', 'section-heading', 'Contact & Social Links'));
    headText.appendChild(el('p', 'section-hint', 'Use https:// URLs for Facebook, Messenger, and Google Maps.'));
    head.appendChild(headText);
    panel.appendChild(head);

    var secCard = el('section', 'admin-card fields-stack');
    secCard.appendChild(el('h2', 'card-title', 'Contact Section Heading'));
    secCard.appendChild(createBilingualField('Section Title', d.ui.sections, 'contactTitle'));
    secCard.appendChild(createBilingualField('Section Description', d.ui.sections, 'contactDesc', { multiline: true }));
    panel.appendChild(secCard);

    var infoCard = el('section', 'admin-card fields-stack');
    infoCard.appendChild(el('h2', 'card-title', 'School Contact Details'));

    var grid = el('div', 'two-col-grid');
    grid.appendChild(
      createSingleField('Email Address', d.contact.email || '', function (val) {
        d.contact.email = val;
      }, { type: 'email' })
    );
    grid.appendChild(
      createSingleField('Phone Number', d.contact.phone || '', function (val) {
        d.contact.phone = val;
      })
    );
    grid.appendChild(
      createSingleField('Viber Number', d.contact.viber || '', function (val) {
        d.contact.viber = val;
      })
    );
    grid.appendChild(
      createSingleField('Telegram Number', d.contact.telegram || '', function (val) {
        d.contact.telegram = val;
      })
    );
    grid.appendChild(
      createSingleField('Telegram URL (https://t.me/...)', d.contact.telegramUrl || '', function (val) {
        d.contact.telegramUrl = val;
      }, { type: 'url' })
    );
    grid.appendChild(
      createSingleField('Facebook Handle', d.contact.facebookHandle || '', function (val) {
        d.contact.facebookHandle = val;
      })
    );
    grid.appendChild(
      createSingleField('Facebook Page URL (https://...)', d.contact.facebookUrl || '', function (val) {
        d.contact.facebookUrl = val;
      }, { type: 'url' })
    );
    grid.appendChild(
      createSingleField('Messenger URL (https://...)', d.contact.messengerUrl || '', function (val) {
        d.contact.messengerUrl = val;
      }, { type: 'url' })
    );
    grid.appendChild(
      createSingleField('TikTok URL (https://...)', d.contact.tiktokUrl || '', function (val) {
        d.contact.tiktokUrl = val;
      }, { type: 'url' })
    );
    infoCard.appendChild(grid);

    infoCard.appendChild(
      createSingleField('Google Maps Share URL (https://...)', d.contact.mapUrl || '', function (val) {
        d.contact.mapUrl = val;
      }, { type: 'url' })
    );
    infoCard.appendChild(createBilingualField('Campus Address', d.contact, 'address', { multiline: true }));
    infoCard.appendChild(createBilingualField('Office Hours', d.contact, 'officeHours'));

    panel.appendChild(infoCard);
  }

  function renderLabelsTab(panel) {
    var d = state.draft;
    var head = el('div', 'section-head');
    var headText = el('div');
    headText.appendChild(el('h1', 'section-heading', 'Navigation & UI Labels'));
    headText.appendChild(el('p', 'section-hint', 'Every menu link, button label, and notification message on the website.'));
    head.appendChild(headText);
    panel.appendChild(head);

    var navCard = el('section', 'admin-card fields-stack');
    navCard.appendChild(el('h2', 'card-title', 'Navigation & Accessibility'));
    navCard.appendChild(createBilingualField('Skip to Content Link', d.ui, 'skipToContent'));
    navCard.appendChild(createBilingualField('Mobile Menu Button Label', d.ui, 'menuOpenLabel'));
    if (d.ui.nav && typeof d.ui.nav === 'object') {
      Object.keys(d.ui.nav).forEach(function (k) {
        navCard.appendChild(createBilingualField('Nav: ' + k, d.ui.nav, k));
      });
    }
    panel.appendChild(navCard);

    if (d.ui.labels && typeof d.ui.labels === 'object') {
      var labelsCard = el('section', 'admin-card fields-stack');
      labelsCard.appendChild(el('h2', 'card-title', 'Buttons, Card Labels & Modal Titles'));
      Object.keys(d.ui.labels).forEach(function (k) {
        labelsCard.appendChild(createBilingualField(k, d.ui.labels, k));
      });
      panel.appendChild(labelsCard);
    }

    if (d.ui.toasts && typeof d.ui.toasts === 'object') {
      var toastsCard = el('section', 'admin-card fields-stack');
      toastsCard.appendChild(el('h2', 'card-title', 'Toast Notifications'));
      Object.keys(d.ui.toasts).forEach(function (k) {
        toastsCard.appendChild(createBilingualField(k, d.ui.toasts, k));
      });
      panel.appendChild(toastsCard);
    }
  }

  function renderImagesTab(panel) {
    var d = state.draft;
    var referenced = collectReferencedImages(d);

    var head = el('div', 'section-head');
    var headText = el('div');
    headText.appendChild(el('h1', 'section-heading', 'Images Library'));
    headText.appendChild(
      el(
        'p',
        'section-hint',
        'View all images in the repository. Only unused images can be marked for deletion.'
      )
    );
    head.appendChild(headText);

    var uploadGroup = el('div', 'item-toolbar');
    var uploadInput = document.createElement('input');
    uploadInput.type = 'file';
    uploadInput.accept = 'image/jpeg,image/png,image/webp';
    uploadInput.className = 'hidden-file-input';
    uploadInput.addEventListener('change', function () {
      var file = uploadInput.files && uploadInput.files[0];
      uploadInput.value = '';
      if (file) handleImageUpload(file, 'gallery', null);
    });
    var uploadBtn = el('button', 'btn btn-primary btn-sm', '+ Upload Image to Gallery Folder');
    uploadBtn.type = 'button';
    uploadBtn.addEventListener('click', function () {
      uploadInput.click();
    });
    uploadGroup.appendChild(uploadInput);
    uploadGroup.appendChild(uploadBtn);
    head.appendChild(uploadGroup);
    panel.appendChild(head);

    var allPathsSet = new Set(state.repoImages);
    state.pendingUploads.forEach(function (_v, k) {
      allPathsSet.add(k);
    });
    var allPaths = Array.from(allPathsSet).sort();

    var grid = el('div', 'library-grid');
    allPaths.forEach(function (imagePath) {
      var isInUse = referenced.has(imagePath);
      var isPendingUpload = state.pendingUploads.has(imagePath);
      var isMarkedDelete = state.pendingDeletes.has(imagePath);

      // Automatically unmark delete if it became referenced
      if (isInUse && isMarkedDelete) {
        state.pendingDeletes.delete(imagePath);
        isMarkedDelete = false;
      }

      var card = el('div', 'library-card');
      var img = document.createElement('img');
      img.className = 'library-thumb';
      img.src = previewSrc(imagePath);
      img.alt = imagePath;
      img.loading = 'lazy';
      card.appendChild(img);

      var body = el('div', 'library-body');
      body.appendChild(el('code', 'image-path-code', imagePath));

      var meta = el('div', 'library-meta');
      meta.appendChild(el('span', isInUse ? 'pill pill-accent' : 'pill pill-muted', isInUse ? 'In Use' : 'Unused'));
      if (isPendingUpload) {
        meta.appendChild(el('span', 'pill pill-warning', 'Pending Upload'));
      }
      if (isMarkedDelete) {
        meta.appendChild(el('span', 'pill pill-danger', 'Marked for Delete'));
      }
      body.appendChild(meta);

      if (isPendingUpload && !isInUse) {
        var cancelUp = el('button', 'btn btn-danger btn-sm', 'Remove Pending Upload');
        cancelUp.type = 'button';
        cancelUp.addEventListener('click', function () {
          state.pendingUploads.delete(imagePath);
          updateStatusBar();
          renderActiveTab();
        });
        body.appendChild(cancelUp);
      } else if (!isPendingUpload && !isInUse) {
        var toggleDel = el(
          'button',
          isMarkedDelete ? 'btn btn-outline btn-sm' : 'btn btn-danger btn-sm',
          isMarkedDelete ? 'Keep Image' : 'Mark for Delete'
        );
        toggleDel.type = 'button';
        toggleDel.addEventListener('click', function () {
          if (state.pendingDeletes.has(imagePath)) {
            state.pendingDeletes.delete(imagePath);
          } else {
            state.pendingDeletes.add(imagePath);
          }
          updateStatusBar();
          renderActiveTab();
        });
        body.appendChild(toggleDel);
      }

      card.appendChild(body);
      grid.appendChild(card);
    });

    panel.appendChild(grid);
  }

  function renderActiveTab() {
    var panel = document.getElementById('tab-panel');
    if (!panel || !state.draft) return;
    clearEl(panel);

    var navBtns = document.querySelectorAll('#admin-nav .nav-tab');
    for (var i = 0; i < navBtns.length; i += 1) {
      var btn = navBtns[i];
      btn.classList.toggle('is-active', btn.getAttribute('data-tab') === state.activeTab);
    }

    switch (state.activeTab) {
      case 'brand':
        renderBrandTab(panel);
        break;
      case 'about':
        renderAboutTab(panel);
        break;
      case 'services':
        renderServicesTab(panel);
        break;
      case 'study':
        renderStudyTab(panel);
        break;
      case 'courses':
        renderCoursesTab(panel);
        break;
      case 'gallery':
        renderGalleryTab(panel);
        break;
      case 'faqs':
        renderFaqsTab(panel);
        break;
      case 'contact':
        renderContactTab(panel);
        break;
      case 'labels':
        renderLabelsTab(panel);
        break;
      case 'images':
        renderImagesTab(panel);
        break;
      default:
        renderBrandTab(panel);
    }
  }

  /* --------------------------------------------------------------------------
     Auth & Content Lifecycle
     -------------------------------------------------------------------------- */

  function showView(authenticated) {
    state.authenticated = authenticated;
    var loginView = document.getElementById('login-view');
    var editorView = document.getElementById('editor-view');
    if (loginView) loginView.hidden = authenticated;
    if (editorView) editorView.hidden = !authenticated;
  }

  async function loadContentFromServer() {
    state.busy = true;
    updateStatusBar();
    try {
      var res = await apiFetch('/api/admin-content', { method: 'GET' });
      if (res.status === 401) {
        showView(false);
        return;
      }
      if (!res.ok) {
        var msg = res.data.error || 'Failed to load site content.';
        showPublishBanner('error', msg);
        showToast(msg);
        return;
      }

      state.draft = res.data.content;
      state.contentSha = res.data.sha || '';
      state.originalSnapshot = JSON.stringify(res.data.content);
      state.repoImages = Array.isArray(res.data.images) ? res.data.images : [];
      state.repo = res.data.repo || state.repo;
      state.branch = res.data.branch || state.branch;
      state.pendingUploads.clear();
      state.pendingDeletes.clear();

      renderActiveTab();
    } finally {
      state.busy = false;
      updateStatusBar();
    }
  }

  async function checkSessionOnLoad() {
    var res = await apiFetch('/api/admin-auth', { method: 'GET' });
    var warnEl = document.getElementById('setup-warning');
    var submitBtn = document.getElementById('login-submit');

    if (!res.ok) {
      state.configured = false;
      if (warnEl) {
        warnEl.textContent =
          (res.data && res.data.error) ||
          'Admin backend (/api/admin-auth) is unreachable. Make sure you are accessing /admin on your deployed Vercel/Netlify site.';
        warnEl.hidden = false;
      }
      if (submitBtn) submitBtn.disabled = true;
      showView(false);
      return;
    }

    state.configured = res.data.configured !== false;
    state.missingEnv = Array.isArray(res.data.missingEnv) ? res.data.missingEnv : [];
    state.repo = res.data.repo || '';
    state.branch = res.data.branch || 'main';

    if (warnEl) {
      if (!state.configured) {
        warnEl.textContent =
          'Admin backend is missing environment variables: ' +
          state.missingEnv.join(', ') +
          '. Add them in your Vercel/Netlify project settings and redeploy.';
        warnEl.hidden = false;
        if (submitBtn) submitBtn.disabled = true;
      } else {
        warnEl.hidden = true;
        if (submitBtn) submitBtn.disabled = false;
      }
    }

    if (res.data.authenticated) {
      showView(true);
      await loadContentFromServer();
    } else {
      showView(false);
    }
  }

  async function handlePublishClick() {
    if (state.busy || !state.draft || !hasUnsavedChanges()) return;

    // Strip any deletes that became referenced before sending
    var referenced = collectReferencedImages(state.draft);
    var safeDeletes = [];
    state.pendingDeletes.forEach(function (p) {
      if (!referenced.has(p)) {
        safeDeletes.push(p);
      }
    });

    var uploads = [];
    state.pendingUploads.forEach(function (item) {
      uploads.push({ path: item.path, base64: item.base64 });
    });

    var commitInput = document.getElementById('commit-message-input');
    var commitMessage = commitInput ? commitInput.value.trim() : '';

    state.busy = true;
    var publishBtn = document.getElementById('publish-btn');
    if (publishBtn) publishBtn.textContent = 'Publishing...';
    updateStatusBar();

    try {
      var res = await apiFetch('/api/admin-publish', {
        method: 'POST',
        timeoutMs: 25000,
        body: {
          content: state.draft,
          contentSha: state.contentSha,
          uploads: uploads,
          deletes: safeDeletes,
          commitMessage: commitMessage,
        },
      });

      if (res.status === 401) {
        showView(false);
        showToast('Session expired. Please sign in again.');
        return;
      }

      if (!res.ok) {
        var errMsg = res.data.error || 'Publish failed.';
        showPublishBanner('error', errMsg);
        showToast(errMsg);
        return;
      }

      // Update local state immediately without waiting for an extra GitHub round-trip
      state.originalSnapshot = JSON.stringify(state.draft);
      if (res.data.contentSha) {
        state.contentSha = res.data.contentSha;
      }
      var deleteSet = new Set(safeDeletes);
      var imgSet = new Set(
        state.repoImages.filter(function (p) {
          return !deleteSet.has(p);
        })
      );
      uploads.forEach(function (u) {
        imgSet.add(u.path);
      });
      state.repoImages = Array.from(imgSet).sort();
      state.pendingUploads.clear();
      state.pendingDeletes.clear();

      if (commitInput) commitInput.value = '';
      renderActiveTab();

      var okMsg =
        'Published commit to ' +
        (res.data.branch || state.branch) +
        ' (' +
        res.data.uploadedCount +
        ' image(s) uploaded, ' +
        res.data.deletedCount +
        ' deleted). Live website updates in ~15–30 seconds.';
      showPublishBanner('success', okMsg, res.data.commitUrl, 'View GitHub Commit ↗');
      showToast('Published changes successfully!');
    } finally {
      state.busy = false;
      if (publishBtn) publishBtn.textContent = 'Publish Changes';
      updateStatusBar();
    }
  }

  function initEvents() {
    var togglePwBtn = document.getElementById('toggle-password-btn');
    var pwInput = document.getElementById('login-password');
    if (togglePwBtn && pwInput) {
      togglePwBtn.addEventListener('click', function () {
        var showing = pwInput.type === 'text';
        pwInput.type = showing ? 'password' : 'text';
        togglePwBtn.textContent = showing ? 'Show' : 'Hide';
      });
    }

    if (pwInput) {
      pwInput.addEventListener('input', function () {
        var errBox = document.getElementById('login-error');
        if (errBox && !errBox.hidden) {
          errBox.hidden = true;
        }
      });
    }

    var loginForm = document.getElementById('login-form');
    if (loginForm) {
      loginForm.addEventListener('submit', async function (evt) {
        evt.preventDefault();
        var errBox = document.getElementById('login-error');
        var submitBtn = document.getElementById('login-submit');
        if (errBox) errBox.hidden = true;
        if (submitBtn) {
          submitBtn.disabled = true;
          submitBtn.textContent = 'Signing in...';
        }

        try {
          var res = await apiFetch('/api/admin-auth', {
            method: 'POST',
            body: { password: pwInput ? pwInput.value : '' },
          });

          if (!res.ok) {
            if (errBox) {
              errBox.textContent =
                res.status === 401
                  ? 'Wrong password. Please try again.'
                  : (res.data && res.data.error) || 'Sign in failed.';
              errBox.hidden = false;
            }
            if (pwInput) {
              pwInput.focus();
              if (typeof pwInput.select === 'function') {
                pwInput.select();
              }
            }
            return;
          }

          if (pwInput) pwInput.value = '';
          showView(true);
          await loadContentFromServer();
        } finally {
          if (submitBtn) {
            submitBtn.disabled = false;
            submitBtn.textContent = 'Sign In';
          }
        }
      });
    }

    var nav = document.getElementById('admin-nav');
    if (nav) {
      nav.addEventListener('click', function (evt) {
        var btn = evt.target && evt.target.closest ? evt.target.closest('.nav-tab[data-tab]') : null;
        if (!btn) return;
        state.activeTab = btn.getAttribute('data-tab') || 'brand';
        renderActiveTab();
      });
    }

    var reloadBtn = document.getElementById('reload-btn');
    if (reloadBtn) {
      reloadBtn.addEventListener('click', async function () {
        if (hasUnsavedChanges()) {
          var ok = window.confirm('Discard all unsaved edits and reload from GitHub?');
          if (!ok) return;
        }
        await loadContentFromServer();
        showToast('Reloaded latest content from GitHub.');
      });
    }

    var publishBtn = document.getElementById('publish-btn');
    if (publishBtn) {
      publishBtn.addEventListener('click', handlePublishClick);
    }

    var logoutBtn = document.getElementById('logout-btn');
    if (logoutBtn) {
      logoutBtn.addEventListener('click', async function () {
        if (hasUnsavedChanges()) {
          var ok = window.confirm('You have unsaved changes. Log out anyway?');
          if (!ok) return;
        }
        await apiFetch('/api/admin-auth', { method: 'DELETE' });
        state.draft = null;
        state.pendingUploads.clear();
        state.pendingDeletes.clear();
        showView(false);
      });
    }

    var pickerModal = document.getElementById('image-picker-modal');
    var pickerClose = document.getElementById('picker-close-btn');
    var pickerSearch = document.getElementById('picker-search');
    if (pickerModal) {
      pickerModal.addEventListener('click', function (evt) {
        if (evt.target && evt.target.getAttribute('data-picker-close') === 'true') {
          closeImagePicker();
        }
      });
    }
    if (pickerClose) {
      pickerClose.addEventListener('click', closeImagePicker);
    }
    if (pickerSearch) {
      pickerSearch.addEventListener('input', function () {
        renderPickerGrid(pickerSearch.value);
      });
    }

    document.addEventListener('keydown', function (evt) {
      if (evt.key === 'Escape' && pickerModal && !pickerModal.hidden) {
        closeImagePicker();
      }
    });

    window.addEventListener('beforeunload', function (evt) {
      if (state.authenticated && hasUnsavedChanges()) {
        evt.preventDefault();
        evt.returnValue = '';
      }
    });
  }

  initEvents();
  checkSessionOnLoad();
})();
