import { onAuthStateChanged } from 'https://www.gstatic.com/firebasejs/11.6.0/firebase-auth.js';
import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  getDoc,
  limit,
  onSnapshot,
  query,
  setDoc,
  updateDoc,
  where,
  writeBatch
} from 'https://www.gstatic.com/firebasejs/11.6.0/firebase-firestore.js';
import {
  auth,
  db,
  handleFirestoreError,
  isEmbeddedIframe,
  isPopupFallbackError,
  normalizeLocalhostUrl,
  OperationType,
  signInWithGoogle,
  signOutUser
} from './firebase.js?v=1.1.0';
import {
  buildAutoMaterialTitle,
  CATEGORIES,
  compressPhotoForFirestore,
  CONDITIONS,
  DEFAULT_LOCATIONS,
  escapeHtml,
  formatCrossSection,
  formatLength,
  GARAGE_TEMPLATES,
  getCategoryLabel,
  getConditionInfo,
  getShapeInfo,
  HEIGHT_PRESETS,
  LENGTH_PRESETS,
  MATERIAL_SUGGESTIONS,
  QTY_PRESETS,
  SHAPES,
  shapeSvg,
  stripDiacritics,
  technicalPreviewHtml,
  WIDTH_PRESETS
} from './schema.js?v=1.3.1';
import {
  CATALOG_SECTIONS,
  findMatchingTemplateForMaterial,
  getListSectionMeta,
  getMergedList,
  mergeCatalogTemplates
} from './catalog.js?v=1.3.1';

const { redirected, standaloneUrl } = normalizeLocalhostUrl();

const state = {
  user: null,
  authReady: false,
  authFallbackUrl: isEmbeddedIframe() ? standaloneUrl.toString() : null,
  garages: [],
  activeGarageId: null,
  items: [],
  locations: [],
  view: 'cards',
  filtersOpen: false,
  filters: {
    search: '',
    category: '',
    condition: '',
    shape: '',
    material: '',
    location: '',
    minLen: '',
    minW: '',
    maxW: '',
    minH: '',
    inStockOnly: true,
    sort: 'updated'
  },
  formPhotos: [],
  catalogDocs: [],
  catalogSection: 'templates',
  catalogTplCategory: 'hranoly',
  page: 1,
  pageSize: (() => {
    try {
      const saved = Number(localStorage.getItem('garaz_page_size'));
      return [25, 50, 100, 200].includes(saved) ? saved : 25;
    } catch {
      return 25;
    }
  })(),
  lastError: null
};

let unsubGarages = null;
let unsubItems = null;
let unsubLocations = null;
let unsubCatalog = null;
let catalogPhotoTarget = null;
let templatePhotoAttached = false;
let ensuringGarage = false;

let toastTimer = null;
function showToast(msg, isError = false) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.style.borderColor = isError ? 'var(--danger)' : 'var(--border)';
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 3500);
}

function getActiveGarage() {
  return state.garages.find((g) => g.id === state.activeGarageId) || null;
}

function getLocationNames() {
  const fromDb = state.locations.map((l) => l.name);
  const fromItems = state.items.map((i) => i.location).filter(Boolean);
  const base = fromDb.length > 0 ? fromDb : DEFAULT_LOCATIONS;
  return Array.from(new Set([...base, ...fromItems]));
}

// ============================================================
// Auth & Firestore Subscriptions (strictly gated on auth state)
// ============================================================
async function requireSignedIn() {
  if (auth.currentUser) {
    if (!state.activeGarageId) {
      await ensureDefaultGarage(auth.currentUser);
    }
    return auth.currentUser;
  }
  try {
    const user = await signInWithGoogle();
    if (!user) return null;
    state.authFallbackUrl = null;
    await ensureDefaultGarage(user);
    return user;
  } catch (err) {
    if (isPopupFallbackError(err)) {
      state.authFallbackUrl = standaloneUrl.toString();
      renderBanners();
      showToast('Otvor stránku priamo v prehliadači pre prihlásenie cez Google.', true);
    } else {
      showToast('Prihlásenie cez Google zlyhalo. Skús znova.', true);
    }
    return null;
  }
}

async function ensureDefaultGarage(user) {
  if (!user || !user.email || ensuringGarage) return;
  if (state.garages.length > 0) return;

  ensuringGarage = true;
  const garageId = `garage-${user.uid}`;
  const garageRef = doc(db, 'garages', garageId);
  const now = Date.now();
  const userEmail = user.email;

  try {
    const existingSnap = await getDoc(garageRef);
    if (!existingSnap.exists()) {
      await setDoc(garageRef, {
        name: 'Moja garáž',
        ownerId: user.uid,
        ownerEmail: userEmail,
        memberEmails: [userEmail],
        createdAt: now,
        updatedAt: now
      });
    }
    state.activeGarageId = garageId;
    attachGarageSubcollections(garageId);
  } catch (err) {
    state.lastError = 'Nepodarilo sa pripraviť pracovný priestor garáže.';
    renderBanners();
    handleFirestoreError(err, OperationType.WRITE, `garages/${garageId}`);
  } finally {
    ensuringGarage = false;
  }
}

function cleanupSubcollections() {
  if (unsubItems) {
    unsubItems();
    unsubItems = null;
  }
  if (unsubLocations) {
    unsubLocations();
    unsubLocations = null;
  }
  if (unsubCatalog) {
    unsubCatalog();
    unsubCatalog = null;
  }
}

function cleanupAllListeners() {
  if (unsubGarages) {
    unsubGarages();
    unsubGarages = null;
  }
  cleanupSubcollections();
}

function attachGarageSubcollections(garageId) {
  cleanupSubcollections();
  if (!garageId || !auth.currentUser) return;

  const itemsPath = `garages/${garageId}/materials`;
  const locsPath = `garages/${garageId}/locations`;

  unsubItems = onSnapshot(
    query(collection(db, 'garages', garageId, 'materials'), limit(500)),
    (snap) => {
      state.items = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      state.lastError = null;
      renderAll();
    },
    (err) => {
      state.lastError = 'Chyba pri načítaní materiálu z garáže.';
      renderBanners();
      try {
        handleFirestoreError(err, OperationType.LIST, itemsPath);
      } catch {
        // Error logged structurally
      }
    }
  );

  unsubLocations = onSnapshot(
    query(collection(db, 'garages', garageId, 'locations'), limit(100)),
    (snap) => {
      state.locations = snap.docs
        .map((d) => ({ id: d.id, ...d.data() }))
        .sort((a, b) => (a.name || '').localeCompare(b.name || '', 'sk'));
      renderAll();
    },
    (err) => {
      try {
        handleFirestoreError(err, OperationType.LIST, locsPath);
      } catch {
        // Error logged structurally
      }
    }
  );

  unsubCatalog = onSnapshot(
    query(collection(db, 'garages', garageId, 'catalog'), limit(300)),
    (snap) => {
      state.catalogDocs = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      syncCatalogToAddForm();
      if (state.view === 'catalog') {
        renderContent();
      }
    },
    (err) => {
      try {
        handleFirestoreError(err, OperationType.LIST, `garages/${garageId}/catalog`);
      } catch {
        // Error logged structurally
      }
    }
  );
}

function startAuthListener() {
  onAuthStateChanged(auth, (user) => {
    cleanupAllListeners();
    state.user = user;
    state.authReady = true;
    state.lastError = null;

    if (!user || !user.email) {
      state.garages = [];
      state.activeGarageId = null;
      state.items = [];
      state.locations = [];
      state.catalogDocs = [];
      syncCatalogToAddForm();
      renderAll();
      return;
    }

    const userEmail = user.email;
    const garagesQuery = query(
      collection(db, 'garages'),
      where('memberEmails', 'array-contains', userEmail)
    );

    unsubGarages = onSnapshot(
      garagesQuery,
      (snap) => {
        state.garages = snap.docs
          .map((d) => ({ id: d.id, ...d.data() }))
          .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));

        if (state.garages.length === 0) {
          ensureDefaultGarage(user).catch(() => {});
          return;
        }

        const stillExists = state.garages.some((g) => g.id === state.activeGarageId);
        if (!stillExists) {
          state.activeGarageId = state.garages[0].id;
          attachGarageSubcollections(state.activeGarageId);
        }
        renderAll();
      },
      (err) => {
        state.lastError = 'Nepodarilo sa načítať zdieľané garáže.';
        renderBanners();
        try {
          handleFirestoreError(err, OperationType.LIST, 'garages');
        } catch {
          // Error logged structurally
        }
      }
    );

    renderAll();
  });
}

// ============================================================
// Filtering & Sorting
// ============================================================
function getFilteredItems() {
  const f = state.filters;
  const q = stripDiacritics(f.search.trim());
  const matTarget = f.material ? stripDiacritics(f.material) : '';

  const list = state.items.filter((item) => {
    if (f.inStockOnly && (Number(item.qty) || 0) <= 0) return false;
    if (f.category && item.category !== f.category) return false;
    if (f.condition && item.condition !== f.condition) return false;
    if (f.shape && item.shape !== f.shape) return false;
    if (matTarget && stripDiacritics(item.material || '') !== matTarget) return false;
    if (f.location && item.location !== f.location) return false;

    if (f.minLen !== '' && (Number(item.lengthCm) || 0) < Number(f.minLen)) return false;
    if (f.minW !== '' && (Number(item.widthMm) || 0) < Number(f.minW)) return false;
    if (f.maxW !== '' && (Number(item.widthMm) || 0) > Number(f.maxW)) return false;
    if (f.minH !== '' && (Number(item.heightMm) || 0) < Number(f.minH)) return false;

    if (q) {
      const hay = stripDiacritics([
        item.title,
        item.material,
        item.location,
        item.locationNote,
        item.notes,
        getCategoryLabel(item.category),
        getConditionInfo(item.condition).label,
        getShapeInfo(item.shape).label,
        formatCrossSection(item),
        `${item.lengthCm}cm`,
        `${item.widthMm}x${item.heightMm || ''}`
      ].join(' '));
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  list.sort((a, b) => {
    switch (f.sort) {
      case 'length-desc': return (b.lengthCm || 0) - (a.lengthCm || 0);
      case 'length-asc': return (a.lengthCm || 0) - (b.lengthCm || 0);
      case 'location': return (a.location || '').localeCompare(b.location || '', 'sk');
      case 'qty-desc': return (b.qty || 0) - (a.qty || 0);
      default: return (b.updatedAt || 0) - (a.updatedAt || 0);
    }
  });

  return list;
}

function countAdvancedFilters() {
  const f = state.filters;
  let c = 0;
  if (f.shape) c++;
  if (f.material) c++;
  if (f.location) c++;
  if (f.minLen !== '') c++;
  if (f.minW !== '') c++;
  if (f.maxW !== '') c++;
  if (f.minH !== '') c++;
  if (!f.inStockOnly) c++;
  return c;
}

// ============================================================
// Rendering
// ============================================================
function renderAll() {
  renderHeader();
  renderBanners();
  renderStats();
  renderPills();
  renderFilterSelects();
  renderViewTabs();
  renderContent();
}

function renderHeader() {
  const authLabel = document.getElementById('btn-auth-label');
  const switcher = document.getElementById('garage-switcher');
  const subtitle = document.getElementById('header-subtitle');

  if (state.user) {
    const shortName = state.user.displayName || state.user.email || 'Účet';
    authLabel.textContent = `Odhlásiť (${shortName.split(' ')[0]})`;
  } else {
    authLabel.textContent = 'Prihlásiť sa cez Google';
  }

  if (state.garages.length > 1) {
    switcher.classList.remove('hidden');
    switcher.innerHTML = state.garages
      .map(
        (g) =>
          `<option value="${escapeHtml(g.id)}" ${g.id === state.activeGarageId ? 'selected' : ''}>${escapeHtml(g.name)}</option>`
      )
      .join('');
    subtitle.textContent = `${getActiveGarage()?.memberEmails?.length || 1} členov`;
  } else {
    switcher.classList.add('hidden');
    const active = getActiveGarage();
    subtitle.textContent = active
      ? `${active.name} · ${active.memberEmails?.length || 1} ${(active.memberEmails?.length || 1) === 1 ? 'člen' : 'členovia'}`
      : 'Drevo, hranoly, profily a dosky';
  }
}

function renderBanners() {
  const area = document.getElementById('banner-area');
  const parts = [];

  if (state.authFallbackUrl && !state.user) {
    parts.push(`
      <div class="banner banner-warn">
        <span>Prihlasovacie okno bolo blokované alebo beží vo vloženom náhľade. Otvor aplikáciu priamo v prehliadači:</span>
        <a class="btn btn-primary btn-sm" href="${escapeHtml(state.authFallbackUrl)}" target="_blank" rel="noopener noreferrer">Open in Browser to Sign In</a>
      </div>
    `);
  }

  if (state.lastError) {
    parts.push(`
      <div class="banner banner-error" role="alert">
        <span>${escapeHtml(state.lastError)}</span>
      </div>
    `);
  }

  area.innerHTML = parts.join('');
}

function renderStats() {
  const active = state.items.filter((i) => (Number(i.qty) || 0) > 0);
  const totalPieces = active.reduce((a, i) => a + (Number(i.qty) || 0), 0);
  const totalMeters = active.reduce((a, i) => a + ((Number(i.lengthCm) || 0) * (Number(i.qty) || 0)) / 100, 0);
  const usedLocs = new Set(active.map((i) => i.location).filter(Boolean)).size;

  document.getElementById('stat-entries').textContent = String(active.length);
  document.getElementById('stat-pieces').textContent = `${totalPieces} ks`;
  document.getElementById('stat-length').textContent = `${totalMeters.toFixed(1).replace('.', ',')} m`;
  document.getElementById('stat-locations').textContent = String(usedLocs);
}

function renderPills() {
  const catWrap = document.getElementById('category-pills');
  const condWrap = document.getElementById('condition-pills');

  const stockItems = state.items.filter((i) => !state.filters.inStockOnly || (Number(i.qty) || 0) > 0);

  const catCounts = {};
  stockItems.forEach((i) => {
    catCounts[i.category] = (catCounts[i.category] || 0) + 1;
  });

  catWrap.innerHTML =
    `<button type="button" data-cat="" class="pill ${state.filters.category === '' ? 'active' : ''}">Všetko <span class="pill-count dim-num">(${stockItems.length})</span></button>` +
    CATEGORIES.map(
      (c) =>
        `<button type="button" data-cat="${c.id}" class="pill ${state.filters.category === c.id ? 'active' : ''}">${escapeHtml(c.label)} <span class="pill-count dim-num">(${catCounts[c.id] || 0})</span></button>`
    ).join('');

  catWrap.querySelectorAll('[data-cat]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.filters.category = btn.dataset.cat;
      renderAll();
    });
  });

  const condCounts = {};
  stockItems.forEach((i) => {
    condCounts[i.condition] = (condCounts[i.condition] || 0) + 1;
  });

  condWrap.innerHTML =
    `<button type="button" data-cond="" class="pill ${state.filters.condition === '' ? 'active' : ''}">Všetky stavy</button>` +
    CONDITIONS.map(
      (c) =>
        `<button type="button" data-cond="${c.id}" class="pill ${state.filters.condition === c.id ? 'active' : ''}">${escapeHtml(c.short)} <span class="pill-count dim-num">(${condCounts[c.id] || 0})</span></button>`
    ).join('');

  condWrap.querySelectorAll('[data-cond]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.filters.condition = btn.dataset.cond;
      renderAll();
    });
  });

  const badge = document.getElementById('active-filter-badge');
  const count = countAdvancedFilters();
  badge.textContent = String(count);
  badge.classList.toggle('hidden', count === 0);
  renderActiveFiltersBar();
}

function renderActiveFiltersBar() {
  const bar = document.getElementById('active-filters-bar');
  if (!bar) return;
  const f = state.filters;
  const chips = [];
  if (f.search.trim()) chips.push({ key: 'search', label: `Hľadať: „${f.search.trim()}“` });
  if (f.category) chips.push({ key: 'category', label: `Druh: ${getCategoryLabel(f.category)}` });
  if (f.condition) chips.push({ key: 'condition', label: `Stav: ${getConditionInfo(f.condition).short}` });
  if (f.shape) chips.push({ key: 'shape', label: `Tvar: ${getShapeInfo(f.shape).short}` });
  if (f.material) chips.push({ key: 'material', label: `Materiál: ${f.material}` });
  if (f.location) chips.push({ key: 'location', label: `Miesto: ${f.location}` });
  if (f.minLen !== '') chips.push({ key: 'minLen', label: `Dĺžka ≥ ${f.minLen} cm` });
  if (f.minW !== '') chips.push({ key: 'minW', label: `Šírka ≥ ${f.minW} mm` });
  if (f.maxW !== '') chips.push({ key: 'maxW', label: `Šírka ≤ ${f.maxW} mm` });
  if (f.minH !== '') chips.push({ key: 'minH', label: `Hrúbka ≥ ${f.minH} mm` });
  if (!f.inStockOnly) chips.push({ key: 'inStockOnly', label: 'Vrátane minutých (0 ks)' });

  if (chips.length === 0) {
    bar.innerHTML = '';
    bar.classList.add('hidden');
    return;
  }

  bar.classList.remove('hidden');
  bar.innerHTML =
    chips
      .map(
        (c) => `<button type="button" class="active-filter-chip" data-clear-filter="${c.key}">${escapeHtml(c.label)} <span aria-hidden="true">✕</span></button>`
      )
      .join('') +
    (chips.length > 1
      ? `<button type="button" id="btn-clear-all-chips" class="active-filter-clear">Zrušiť všetky</button>`
      : '');

  bar.querySelectorAll('[data-clear-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const k = btn.dataset.clearFilter;
      if (k === 'inStockOnly') {
        state.filters.inStockOnly = true;
        const cb = document.getElementById('filter-in-stock');
        if (cb) cb.checked = true;
      } else {
        state.filters[k] = '';
        if (k === 'search') {
          const el = document.getElementById('search-input');
          if (el) el.value = '';
        } else if (k === 'minLen') {
          const el = document.getElementById('filter-min-len');
          if (el) el.value = '';
        } else if (k === 'minW') {
          const el = document.getElementById('filter-min-w');
          if (el) el.value = '';
        } else if (k === 'maxW') {
          const el = document.getElementById('filter-max-w');
          if (el) el.value = '';
        } else if (k === 'minH') {
          const el = document.getElementById('filter-min-h');
          if (el) el.value = '';
        }
      }
      renderAll();
    });
  });

  bar.querySelector('#btn-clear-all-chips')?.addEventListener('click', resetFilters);
}

function renderFilterSelects() {
  const shapeSel = document.getElementById('filter-shape');
  const matSel = document.getElementById('filter-material');
  const locSel = document.getElementById('filter-location');

  shapeSel.innerHTML =
    '<option value="">Všetky tvary</option>' +
    SHAPES.map(
      (s) => `<option value="${s.id}" ${state.filters.shape === s.id ? 'selected' : ''}>${escapeHtml(s.label)}</option>`
    ).join('');

  const mats = Array.from(new Set(state.items.map((i) => i.material).filter(Boolean))).sort((a, b) =>
    a.localeCompare(b, 'sk')
  );
  matSel.innerHTML =
    '<option value="">Všetky materiály</option>' +
    mats
      .map(
        (m) =>
          `<option value="${escapeHtml(m)}" ${state.filters.material === m ? 'selected' : ''}>${escapeHtml(m)}</option>`
      )
      .join('');

  const locs = getLocationNames();
  locSel.innerHTML =
    '<option value="">Všetky miesta</option>' +
    locs
      .map(
        (l) =>
          `<option value="${escapeHtml(l)}" ${state.filters.location === l ? 'selected' : ''}>${escapeHtml(l)}</option>`
      )
      .join('');
}

function renderViewTabs() {
  ['cards', 'locations', 'table', 'catalog'].forEach((v) => {
    const btn = document.getElementById(`view-${v}`);
    if (!btn) return;
    const active = state.view === v;
    btn.setAttribute('aria-selected', String(active));
    btn.classList.toggle('active', active);
  });
}

function buildPageList(current, total) {
  if (total <= 7) {
    return Array.from({ length: total }, (_, idx) => idx + 1);
  }
  const pages = [1];
  const left = Math.max(2, current - 1);
  const right = Math.min(total - 1, current + 1);
  if (left > 2) pages.push('…');
  for (let p = left; p <= right; p += 1) pages.push(p);
  if (right < total - 1) pages.push('…');
  pages.push(total);
  return pages;
}

function renderPaginationBar(totalItems, totalPages, startIdx, endIdx) {
  const sizes = [25, 50, 100, 200];
  const sizeOpts = sizes
    .map((s) => `<option value="${s}" ${state.pageSize === s ? 'selected' : ''}>${s} / stranu</option>`)
    .join('');
  const pageBtns =
    totalPages > 1
      ? [
          `<button type="button" class="page-btn" data-page="${state.page - 1}" ${state.page <= 1 ? 'disabled' : ''} aria-label="Predošlá strana">‹</button>`,
          ...buildPageList(state.page, totalPages).map((p) =>
            p === '…'
              ? `<span style="padding:0 3px;color:var(--muted)">…</span>`
              : `<button type="button" class="page-btn${p === state.page ? ' active' : ''}" data-page="${p}">${p}</button>`
          ),
          `<button type="button" class="page-btn" data-page="${state.page + 1}" ${state.page >= totalPages ? 'disabled' : ''} aria-label="Ďalšia strana">›</button>`
        ].join('')
      : '';
  return `
    <div class="pagination-bar no-print">
      <div class="pagination-info dim-num">Zobrazené ${totalItems === 0 ? 0 : startIdx + 1}–${endIdx} z ${totalItems} položiek</div>
      <div class="pagination-controls">${pageBtns}</div>
      <div class="page-size-wrap">
        <label for="page-size-select">Na stranu:</label>
        <select id="page-size-select" class="page-size-select">${sizeOpts}</select>
      </div>
    </div>
  `;
}

function renderItemCard(item) {
  const photos = Array.isArray(item.photos) ? item.photos : [];
  const hasPhoto = photos.length > 0;
  const outOfStock = (Number(item.qty) || 0) <= 0;
  const cond = getConditionInfo(item.condition);

  return `
    <article data-open-detail="${escapeHtml(item.id)}" class="item-card ${outOfStock ? 'out-of-stock' : ''}">
      <div class="card-media">
        ${hasPhoto ? `<img src="${escapeHtml(photos[0])}" alt="${escapeHtml(item.title)}" loading="lazy" />` : technicalPreviewHtml(item)}
        <span class="media-tag media-tag-left">${escapeHtml(getCategoryLabel(item.category))}</span>
        <span class="media-tag media-tag-right dim-num ${outOfStock ? 'media-tag-danger' : ''}">${outOfStock ? 'Minuté (0 ks)' : `${item.qty} ks`}</span>
        ${photos.length > 1 ? `<span class="media-tag media-tag-bottom dim-num">${photos.length} fotky</span>` : ''}
      </div>

      <div class="card-body">
        <div>
          <div class="card-title-row">
            <h3 class="card-title">${escapeHtml(item.title)}</h3>
            <span class="cond-chip cond-${escapeHtml(cond.id)}">${escapeHtml(cond.short)}</span>
          </div>
          <div class="card-meta">${escapeHtml(item.material)} · ${escapeHtml(getShapeInfo(item.shape).label)}</div>
        </div>

        <div class="dims-strip">
          <div>
            <div class="dim-label">Prierez</div>
            <div class="dim-val dim-num">${escapeHtml(formatCrossSection(item))}</div>
          </div>
          <div>
            <div class="dim-label">Dĺžka</div>
            <div class="dim-val dim-num">${escapeHtml(formatLength(item.lengthCm))}</div>
          </div>
        </div>

        <div class="loc-row">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/></svg>
          <div>
            <div class="loc-name">${escapeHtml(item.location)}</div>
            ${item.locationNote ? `<div class="loc-note">${escapeHtml(item.locationNote)}</div>` : ''}
          </div>
        </div>

        ${item.notes ? `<p class="card-notes">${escapeHtml(item.notes)}</p>` : ''}

        <div class="card-actions no-print" data-stop-prop="1">
          <div class="qty-group">
            <button type="button" data-qty-delta="-1" data-id="${escapeHtml(item.id)}" class="qty-btn" title="Odpočítať 1 ks">−</button>
            <button type="button" data-qty-delta="1" data-id="${escapeHtml(item.id)}" class="qty-btn" title="Pridať 1 ks">+</button>
            <button type="button" data-open-cut="${escapeHtml(item.id)}" class="btn btn-secondary btn-sm">Odrezať</button>
          </div>
          <button type="button" data-edit-item="${escapeHtml(item.id)}" class="btn btn-secondary btn-sm">Upraviť</button>
        </div>
      </div>
    </article>
  `;
}

function renderContent() {
  const container = document.getElementById('content-area');
  const summary = document.getElementById('results-summary');
  const syncStatus = document.getElementById('sync-status');

  if (!state.authReady) {
    summary.textContent = 'Načítavam...';
    syncStatus.innerHTML = '';
    container.innerHTML = '';
    return;
  }

  if (!state.user) {
    summary.textContent = 'Pre uloženie a zdieľanie medzi telefónmi sa prihlás';
    syncStatus.innerHTML = '<span class="status-dot warn"></span><span>Neprihlásený</span>';
    container.innerHTML = `
      <div class="empty-state">
        <div class="empty-icon" aria-hidden="true">
          <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><path d="M3 9.5L12 4l9 5.5V20a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9.5z"/><path d="M7 14h10"/><path d="M7 18h10"/><path d="M12 10v10"/></svg>
        </div>
        <h2>Evidencia dreva, hranolov, profilov a dosiek v garáži</h2>
        <p>Pridávaj nepoužité aj použité drevo s presnými rozmermi, tvarom prierezu, miestom v garáži a fotkou z mobilu. Po prihlásení sa zoznam automaticky synchronizuje medzi tvojím Androidom a bratovým iPhonom.</p>
        <div class="empty-actions">
          <button type="button" id="welcome-signin-btn" class="btn btn-primary">Prihlásiť sa cez Google</button>
          <button type="button" id="welcome-add-btn" class="btn btn-secondary">+ Pridať prvý kus</button>
        </div>
      </div>
    `;
    document.getElementById('welcome-signin-btn').addEventListener('click', () => requireSignedIn());
    document.getElementById('welcome-add-btn').addEventListener('click', () => openItemModal(null));
    return;
  }

  syncStatus.innerHTML = `<span class="status-dot online"></span><span>Zosynchronizované · ${escapeHtml(state.user.email || '')}</span>`;

  if (state.view === 'catalog') {
    renderCatalogView(container, summary);
    return;
  }

  const allItems = getFilteredItems();
  const totalItems = allItems.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / state.pageSize));
  if (state.page > totalPages) state.page = totalPages;
  if (state.page < 1) state.page = 1;
  const startIdx = (state.page - 1) * state.pageSize;
  const endIdx = Math.min(totalItems, startIdx + state.pageSize);
  const items = allItems.slice(startIdx, endIdx);

  summary.textContent =
    totalItems === 0
      ? 'Nájdených 0 položiek'
      : `Zobrazené ${startIdx + 1}–${endIdx} z ${totalItems} položiek${totalPages > 1 ? ` · Strana ${state.page}/${totalPages}` : ''}`;

  if (state.items.length === 0) {
    container.innerHTML = `
      <div class="empty-state">
        <div class="empty-icon" aria-hidden="true">
          <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
        </div>
        <h2>Garáž je zatiaľ prázdna</h2>
        <p>Pridaj prvý hranol, dosku, profil alebo platňu — vrátane fotky a presného miesta uloženia. V tlačidle <strong>Zdieľať</strong> môžeš pridať bratov Google e-mail, aby videl a dopĺňal rovnakú garáž zo svojho iPhonu.</p>
        <div class="empty-actions">
          <button type="button" id="empty-first-add" class="btn btn-primary">+ Pridať prvý kus</button>
          <button type="button" id="empty-share-btn" class="btn btn-secondary">Zdieľať garáž s bratom</button>
        </div>
      </div>
    `;
    document.getElementById('empty-first-add').addEventListener('click', () => openItemModal(null));
    document.getElementById('empty-share-btn').addEventListener('click', () => openShareModal());
    return;
  }

  if (totalItems === 0) {
    container.innerHTML = `
      <div class="empty-state">
        <h2>Žiadny materiál nevyhovuje filtrom</h2>
        <p>Skús uvoľniť filter rozmerov alebo stavu (nepoužité / použité) alebo pridaj nový kus.</p>
        <div class="empty-actions">
          <button type="button" id="empty-reset-btn" class="btn btn-secondary">Zrušiť filtre</button>
          <button type="button" id="empty-add-btn" class="btn btn-primary">+ Pridať kus</button>
        </div>
      </div>
    `;
    document.getElementById('empty-reset-btn').addEventListener('click', resetFilters);
    document.getElementById('empty-add-btn').addEventListener('click', () => openItemModal(null));
    return;
  }

  if (state.view === 'cards') {
    container.innerHTML = `<div class="cards-grid">${items.map(renderItemCard).join('')}</div>`;
  } else if (state.view === 'locations') {
    const grouped = new Map();
    items.forEach((item) => {
      const loc = item.location || 'Nezaradené miesto';
      if (!grouped.has(loc)) grouped.set(loc, []);
      grouped.get(loc).push(item);
    });

    container.innerHTML = `<div class="location-groups">${Array.from(grouped.entries())
      .map(([loc, locItems]) => {
        const pieces = locItems.reduce((a, b) => a + (Number(b.qty) || 0), 0);
        return `
          <section class="location-section">
            <div class="location-header">
              <div class="location-header-left">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="color:var(--primary)"><path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/></svg>
                <h2>${escapeHtml(loc)}</h2>
              </div>
              <span class="subtitle dim-num">${locItems.length} pol. · ${pieces} ks</span>
            </div>
            <div class="cards-grid">${locItems.map(renderItemCard).join('')}</div>
          </section>
        `;
      })
      .join('')}</div>`;
  } else {
    const garage = getActiveGarage();
    const garageName = garage ? garage.name : 'Garáž — Evidencia materiálu';
    const totalPieces = items.reduce((a, b) => a + (Number(b.qty) || 0), 0);
    const totalMeters = items.reduce(
      (a, b) => a + ((Number(b.lengthCm) || 0) * (Number(b.qty) || 0)) / 100,
      0
    );
    const printedAt = new Date().toLocaleString('sk-SK', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    });
    const metersLabel = `${totalMeters.toFixed(1).replace('.', ',')} m`;

    container.innerHTML = `
      <div class="table-toolbar no-print">
        <span class="table-toolbar-meta dim-num">${items.length} pol. · ${totalPieces} ks · ${metersLabel}</span>
        <button id="btn-print-table-inline" type="button" class="btn btn-secondary btn-sm">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 6 2 18 2 18 9"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect width="12" height="8" x="6" y="14"/></svg>
          <span>Vytlačiť tabuľku</span>
        </button>
      </div>
      <div class="table-wrap">
        <div class="print-table-header print-only">
          <h2>${escapeHtml(garageName)}</h2>
          <div class="print-table-meta dim-num">
            Vytlačené: ${escapeHtml(printedAt)} · ${items.length} položiek · ${totalPieces} ks · Celková dĺžka: ${escapeHtml(metersLabel)}
          </div>
        </div>
        <table class="inv-table">
          <thead>
            <tr>
              <th>Materiál / názov</th>
              <th>Stav</th>
              <th>Prierez</th>
              <th>Dĺžka</th>
              <th>Ks</th>
              <th>Miesto v garáži</th>
              <th class="no-print">Akcie</th>
            </tr>
          </thead>
          <tbody>
            ${items
              .map((item) => {
                const photos = Array.isArray(item.photos) ? item.photos : [];
                const cond = getConditionInfo(item.condition);
                return `
                  <tr data-open-detail="${escapeHtml(item.id)}">
                    <td>
                      <div class="table-title-cell">
                        <div class="table-thumb">
                          ${photos[0] ? `<img src="${escapeHtml(photos[0])}" alt="" />` : `<span style="color:var(--primary)">${shapeSvg(item.shape, 24)}</span>`}
                        </div>
                        <div>
                          <div style="font-weight:700">${escapeHtml(item.title)}</div>
                          <div class="subtitle">${escapeHtml(item.material)} · ${escapeHtml(getCategoryLabel(item.category))}</div>
                        </div>
                      </div>
                    </td>
                    <td><span class="cond-chip cond-${escapeHtml(cond.id)}">${escapeHtml(cond.short)}</span></td>
                    <td class="dim-num" style="font-family:ui-monospace,monospace;font-weight:600">${escapeHtml(formatCrossSection(item))}</td>
                    <td class="dim-num" style="font-family:ui-monospace,monospace;font-weight:600">${escapeHtml(formatLength(item.lengthCm))}</td>
                    <td class="dim-num" style="font-weight:700">${item.qty} ks</td>
                    <td>
                      <div style="font-weight:600">${escapeHtml(item.location)}</div>
                      ${item.locationNote ? `<div class="subtitle">${escapeHtml(item.locationNote)}</div>` : ''}
                    </td>
                    <td class="no-print" data-stop-prop="1" style="white-space:nowrap">
                      <button type="button" data-open-cut="${escapeHtml(item.id)}" class="btn btn-secondary btn-sm">Odrezať</button>
                      <button type="button" data-edit-item="${escapeHtml(item.id)}" class="btn btn-secondary btn-sm">Upraviť</button>
                    </td>
                  </tr>
                `;
              })
              .join('')}
          </tbody>
        </table>
      </div>
    `;
  }

  container.innerHTML += renderPaginationBar(totalItems, totalPages, startIdx, endIdx);
  bindContentEvents(container);
}

function bindContentEvents(container) {
  container.querySelectorAll('[data-page]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = Number(btn.dataset.page);
      if (!Number.isFinite(next) || next < 1 || next === state.page) return;
      state.page = next;
      renderContent();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
  });
  const sizeSel = container.querySelector('#page-size-select');
  if (sizeSel) {
    sizeSel.addEventListener('change', (e) => {
      const val = Number(e.target.value);
      if (![25, 50, 100, 200].includes(val)) return;
      state.pageSize = val;
      state.page = 1;
      try {
        localStorage.setItem('garaz_page_size', String(val));
      } catch {}
      renderContent();
    });
  }
  const inlinePrintBtn = container.querySelector('#btn-print-table-inline');
  if (inlinePrintBtn) {
    inlinePrintBtn.addEventListener('click', printTable);
  }

  container.querySelectorAll('[data-stop-prop]').forEach((el) => {
    el.addEventListener('click', (e) => e.stopPropagation());
  });

  container.querySelectorAll('[data-open-detail]').forEach((el) => {
    el.addEventListener('click', () => openDetailModal(el.dataset.openDetail));
  });

  container.querySelectorAll('[data-edit-item]').forEach((el) => {
    el.addEventListener('click', () => {
      const item = state.items.find((i) => i.id === el.dataset.editItem);
      if (item) openItemModal(item);
    });
  });

  container.querySelectorAll('[data-open-cut]').forEach((el) => {
    el.addEventListener('click', () => openCutModal(el.dataset.openCut));
  });

  container.querySelectorAll('[data-qty-delta]').forEach((el) => {
    el.addEventListener('click', async () => {
      const user = await requireSignedIn();
      if (!user || !state.activeGarageId) return;
      const item = state.items.find((i) => i.id === el.dataset.id);
      if (!item) return;
      const nextQty = Math.max(0, (Number(item.qty) || 0) + Number(el.dataset.qtyDelta));
      const itemPath = `garages/${state.activeGarageId}/materials/${item.id}`;
      try {
        await updateDoc(doc(db, 'garages', state.activeGarageId, 'materials', item.id), {
          qty: nextQty,
          updatedByEmail: (user.email || ''),
          updatedAt: Date.now()
        });
      } catch (err) {
        showToast('Nepodarilo sa upraviť počet kusov.', true);
        handleFirestoreError(err, OperationType.UPDATE, itemPath);
      }
    });
  });
}

// ============================================================
// Item Modal (Add / Edit)
// ============================================================
function populateStaticOptions() {
  document.getElementById('field-category').innerHTML = CATEGORIES.map(
    (c) => `<option value="${c.id}">${escapeHtml(c.label)}</option>`
  ).join('');

  document.getElementById('field-condition').innerHTML = CONDITIONS.map(
    (c) => `<option value="${c.id}">${escapeHtml(c.label)}</option>`
  ).join('');

  document.getElementById('materials-datalist').innerHTML = MATERIAL_SUGGESTIONS.map(
    (m) => `<option value="${escapeHtml(m)}"></option>`
  ).join('');
}

function renderLocationSelect(selectedLoc = '') {
  const sel = document.getElementById('field-location');
  const locs = Array.from(new Set([...getLocationNames(), ...(selectedLoc ? [selectedLoc] : [])]));
  sel.innerHTML = locs
    .map((l) => `<option value="${escapeHtml(l)}" ${l === selectedLoc ? 'selected' : ''}>${escapeHtml(l)}</option>`)
    .join('');
}

function renderShapePicker(selectedShape) {
  const picker = document.getElementById('shape-picker');
  document.getElementById('field-shape').value = selectedShape;
  picker.innerHTML = SHAPES.map(
    (s) => `
      <button type="button" data-pick-shape="${s.id}" class="shape-btn ${s.id === selectedShape ? 'active' : ''}">
        <span>${shapeSvg(s.id, 26)}</span>
        <span>${escapeHtml(s.short)}</span>
      </button>
    `
  ).join('');

  picker.querySelectorAll('[data-pick-shape]').forEach((btn) => {
    btn.addEventListener('click', () => {
      renderShapePicker(btn.dataset.pickShape);
      updateShapeDimensionFields();
      syncAutoItemTitle();
      dismissMobileKeyboard();
    });
  });
}

function updateShapeDimensionFields() {
  const shape = getShapeInfo(document.getElementById('field-shape').value);
  document.getElementById('label-width').textContent = `${shape.wLabel} *`;

  const wrapH = document.getElementById('wrap-height');
  const inputH = document.getElementById('field-height');
  const wrapWall = document.getElementById('wrap-wall');

  if (shape.hasHeight) {
    wrapH.classList.remove('hidden');
    document.getElementById('label-height').textContent = shape.hLabel;
    inputH.required = true;
  } else {
    wrapH.classList.add('hidden');
    inputH.required = false;
    inputH.value = '';
  }

  if (shape.hasWall) {
    wrapWall.classList.remove('hidden');
  } else {
    wrapWall.classList.add('hidden');
    document.getElementById('field-wall').value = '';
  }

  updateLiveDimPreview();
}

function updateLiveDimPreview() {
  const shape = document.getElementById('field-shape').value;
  const w = document.getElementById('field-width').value;
  const h = document.getElementById('field-height').value;
  const wall = document.getElementById('field-wall').value;
  const len = document.getElementById('field-length').value;
  const out = document.getElementById('live-dim-preview');
  if (!w && !len) {
    out.textContent = '';
    return;
  }
  const mock = { shape, widthMm: w || '?', heightMm: h || '', wallMm: wall || null, lengthCm: len || 0 };
  out.textContent = `${formatCrossSection(mock)}${len ? ` · ${formatLength(len)}` : ''}`;
}

function renderFormPhotoPreviews() {
  const wrap = document.getElementById('photo-previews');
  if (state.formPhotos.length === 0) {
    wrap.innerHTML = '';
    return;
  }
  wrap.innerHTML = state.formPhotos
    .map(
      (dataUrl, idx) => `
      <div class="photo-tile">
        <img src="${escapeHtml(dataUrl)}" alt="Fotka ${idx + 1}" />
        <button type="button" data-remove-photo="${idx}" class="photo-remove" aria-label="Odstrániť fotku">×</button>
      </div>
    `
    )
    .join('');

  wrap.querySelectorAll('[data-remove-photo]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.formPhotos.splice(Number(btn.dataset.removePhoto), 1);
      renderFormPhotoPreviews();
    });
  });
}

let titleAutoMode = true;

function dismissMobileKeyboard() {
  const active = document.activeElement;
  if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA')) {
    active.blur();
  }
}

function readTitleSnapshot() {
  return {
    category: document.getElementById('field-category')?.value || 'hranoly',
    shape: document.getElementById('field-shape')?.value || 'square_beam',
    material: document.getElementById('field-material')?.value.trim() || '',
    widthMm: document.getElementById('field-width')?.value || '',
    heightMm: document.getElementById('field-height')?.value || '',
    wallMm: document.getElementById('field-wall')?.value || '',
    lengthCm: document.getElementById('field-length')?.value || ''
  };
}

function setTitleAutoMode(auto) {
  titleAutoMode = Boolean(auto);
  const btn = document.getElementById('btn-auto-title');
  if (btn) btn.classList.toggle('hidden', titleAutoMode);
}

function syncAutoItemTitle(force = false) {
  if (!force && !titleAutoMode) return;
  const titleEl = document.getElementById('field-title');
  if (!titleEl) return;
  const generated = buildAutoMaterialTitle(readTitleSnapshot());
  if (generated) titleEl.value = generated;
}

function syncQuickChipActive(containerId, targetInputId) {
  const container = document.getElementById(containerId);
  const input = document.getElementById(targetInputId);
  if (!container || !input) return;
  const curNorm = stripDiacritics(String(input.value ?? '').trim());
  container.querySelectorAll('[data-chip-val]').forEach((btn) => {
    const valNorm = stripDiacritics(String(btn.dataset.chipVal ?? '').trim());
    btn.classList.toggle('active', curNorm !== '' && valNorm === curNorm);
  });
}

function syncAllQuickChips() {
  syncQuickChipActive('material-quick-chips', 'field-material');
  syncQuickChipActive('width-quick-chips', 'field-width');
  syncQuickChipActive('height-quick-chips', 'field-height');
  syncQuickChipActive('length-quick-chips', 'field-length');
  syncQuickChipActive('qty-quick-chips', 'field-qty');
}

function fillQuickChips(containerId, targetInputId, values, onSelect = null) {
  const container = document.getElementById(containerId);
  if (!container) return;
  container.innerHTML = values
    .map((v) => `<button type="button" class="preset-chip" data-chip-val="${escapeHtml(v)}">${escapeHtml(v)}</button>`)
    .join('');
  container.querySelectorAll('[data-chip-val]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const input = document.getElementById(targetInputId);
      if (input) {
        input.value = btn.dataset.chipVal;
        if (typeof onSelect === 'function') onSelect(btn.dataset.chipVal);
        syncQuickChipActive(containerId, targetInputId);
      }
      dismissMobileKeyboard();
    });
  });
  syncQuickChipActive(containerId, targetInputId);
}

function renderTemplatePresets(category) {
  const container = document.getElementById('template-presets');
  if (!container) return;
  const templates = mergeCatalogTemplates(category, state.catalogDocs);
  container.innerHTML = templates
    .map((t, idx) => {
      const thumbHtml = t.photo
        ? `<img src="${escapeHtml(t.photo)}" alt="" class="tpl-chip-thumb" loading="lazy" />`
        : '';
      return `<button type="button" class="preset-chip${t.photo ? ' tpl-chip-with-photo' : ''}" data-tpl-idx="${idx}">${thumbHtml}<span>${escapeHtml(t.label)}</span></button>`;
    })
    .join('');
  container.querySelectorAll('[data-tpl-idx]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const tpl = templates[Number(btn.dataset.tplIdx)];
      if (!tpl) return;
      if (tpl.material !== undefined) document.getElementById('field-material').value = tpl.material;
      if (tpl.condition !== undefined) document.getElementById('field-condition').value = tpl.condition;
      if (tpl.shape) renderShapePicker(tpl.shape);
      updateShapeDimensionFields();
      if (tpl.widthMm !== undefined && tpl.widthMm !== null && tpl.widthMm !== '') document.getElementById('field-width').value = tpl.widthMm;
      const hInput = document.getElementById('field-height');
      if (tpl.heightMm !== undefined && tpl.heightMm !== null && tpl.heightMm !== '') {
        hInput.value = tpl.heightMm;
        hInput.dataset.touched = '1';
      } else {
        hInput.value = '';
        delete hInput.dataset.touched;
      }
      document.getElementById('field-wall').value = tpl.wallMm !== undefined && tpl.wallMm !== null ? tpl.wallMm : '';
      if (tpl.lengthCm !== undefined && tpl.lengthCm !== null && tpl.lengthCm !== '') document.getElementById('field-length').value = tpl.lengthCm;
      if (tpl.qty !== undefined && tpl.qty !== null && tpl.qty !== '') document.getElementById('field-qty').value = tpl.qty;
      if (tpl.photo && (state.formPhotos.length === 0 || templatePhotoAttached)) {
        state.formPhotos = [tpl.photo];
        templatePhotoAttached = true;
        renderFormPhotoPreviews();
      }
      updateLiveDimPreview();
      setTitleAutoMode(true);
      syncAutoItemTitle(true);
      syncAllQuickChips();
      dismissMobileKeyboard();
      showToast(`Šablóna „${tpl.label}“ aplikovaná.`);
    });
  });
}

function syncCatalogToAddForm() {
  const docs = state.catalogDocs || [];
  const materials = getMergedList('materials', docs).values;
  const widths = getMergedList('widths', docs).values;
  const heights = getMergedList('heights', docs).values;
  const lengths = getMergedList('lengths', docs).values;
  const qtys = getMergedList('qtys', docs).values;

  const dl = document.getElementById('materials-datalist');
  if (dl) dl.innerHTML = materials.map((m) => `<option value="${escapeHtml(m)}"></option>`).join('');

  fillQuickChips('material-quick-chips', 'field-material', materials, () => syncAutoItemTitle());
  fillQuickChips('width-quick-chips', 'field-width', widths, () => {
    if (document.getElementById('field-shape').value === 'square_beam') {
      const hInput = document.getElementById('field-height');
      if (!hInput.dataset.touched) {
        hInput.value = document.getElementById('field-width').value;
        syncQuickChipActive('height-quick-chips', 'field-height');
      }
    }
    updateLiveDimPreview();
    syncAutoItemTitle();
  });
  fillQuickChips('height-quick-chips', 'field-height', heights, () => {
    document.getElementById('field-height').dataset.touched = '1';
    updateLiveDimPreview();
    syncAutoItemTitle();
  });
  fillQuickChips('length-quick-chips', 'field-length', lengths, () => {
    updateLiveDimPreview();
    syncAutoItemTitle();
  });
  fillQuickChips('qty-quick-chips', 'field-qty', qtys);

  const cat = document.getElementById('field-category')?.value || 'hranoly';
  renderTemplatePresets(cat);
}

async function saveCatalogList(sectionKey, values) {
  if (!state.activeGarageId || !state.user) return;
  const clean = Array.from(new Set(values.map((v) => String(v).trim()).filter(Boolean))).slice(0, 120);
  const docId = `list_${sectionKey}`;
  const existing = state.catalogDocs.find((d) => d.id === docId);
  await setDoc(doc(db, 'garages', state.activeGarageId, 'catalog', docId), {
    type: 'list',
    section: sectionKey,
    values: clean,
    createdByUid: existing?.createdByUid || state.user.uid,
    updatedAt: Date.now()
  });
}

async function resetCatalogList(sectionKey) {
  if (!state.activeGarageId || !state.user) return;
  await deleteDoc(doc(db, 'garages', state.activeGarageId, 'catalog', `list_${sectionKey}`));
  showToast('Sekcia bola obnovená na predvolené hodnoty.');
}

async function saveCatalogTemplateDoc(tplData, docId = null) {
  if (!state.activeGarageId || !state.user) return;
  const targetId = docId || `tpl_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const existing = state.catalogDocs.find((d) => d.id === targetId);
  const numOrNull = (v) => (v !== '' && v !== null && v !== undefined && Number.isFinite(Number(v)) ? Number(v) : null);
  const payload = {
    type: 'template',
    category: tplData.category || 'hranoly',
    label: String(tplData.label || '').trim().slice(0, 80),
    shape: tplData.shape || 'square_beam',
    material: String(tplData.material || '').trim().slice(0, 80),
    condition: tplData.condition || 'unused',
    widthMm: numOrNull(tplData.widthMm),
    heightMm: numOrNull(tplData.heightMm),
    wallMm: numOrNull(tplData.wallMm),
    lengthCm: numOrNull(tplData.lengthCm),
    qty: numOrNull(tplData.qty),
    photo: typeof tplData.photo === 'string' ? tplData.photo : '',
    deleted: Boolean(tplData.deleted),
    sortOrder: Number.isFinite(Number(tplData.sortOrder)) ? Number(tplData.sortOrder) : 50,
    createdByUid: existing?.createdByUid || state.user.uid,
    updatedAt: Date.now()
  };
  await setDoc(doc(db, 'garages', state.activeGarageId, 'catalog', targetId), payload);
}

function updateTplModalPhotoPreview(dataUrl) {
  const wrap = document.getElementById('tpl-photo-preview-wrap');
  const img = document.getElementById('tpl-photo-preview-img');
  const clearBtn = document.getElementById('btn-tpl-clear-photo');
  const hidden = document.getElementById('tpl-field-photo');
  if (hidden) hidden.value = dataUrl || '';
  if (dataUrl) {
    if (img) img.src = dataUrl;
    if (wrap) wrap.classList.remove('hidden');
    if (clearBtn) clearBtn.classList.remove('hidden');
  } else {
    if (img) img.src = '';
    if (wrap) wrap.classList.add('hidden');
    if (clearBtn) clearBtn.classList.add('hidden');
  }
}

function openCatalogTemplateModal(tpl = null, defaultCategory = 'hranoly') {
  document.getElementById('tpl-field-category').innerHTML = CATEGORIES.map((c) => `<option value="${c.id}">${escapeHtml(c.label)}</option>`).join('');
  document.getElementById('tpl-field-shape').innerHTML = SHAPES.map((s) => `<option value="${s.id}">${escapeHtml(s.label)}</option>`).join('');
  document.getElementById('tpl-field-condition').innerHTML = CONDITIONS.map((c) => `<option value="${c.id}">${escapeHtml(c.label)}</option>`).join('');

  document.getElementById('modal-tpl-title').textContent = tpl ? 'Upraviť šablónu' : 'Nová šablóna';
  document.getElementById('tpl-field-id').value = tpl?.id || '';
  document.getElementById('tpl-field-category').value = tpl?.category || defaultCategory;
  document.getElementById('tpl-field-label').value = tpl?.label || '';
  document.getElementById('tpl-field-shape').value = tpl?.shape || 'square_beam';
  document.getElementById('tpl-field-material').value = tpl?.material || '';
  document.getElementById('tpl-field-condition').value = tpl?.condition || 'unused';
  document.getElementById('tpl-field-width').value = tpl?.widthMm ?? '';
  document.getElementById('tpl-field-height').value = tpl?.heightMm ?? '';
  document.getElementById('tpl-field-wall').value = tpl?.wallMm ?? '';
  document.getElementById('tpl-field-length').value = tpl?.lengthCm ?? '';
  updateTplModalPhotoPreview(tpl?.photo || '');
  document.getElementById('btn-tpl-duplicate')?.classList.toggle('hidden', !tpl);
  dismissMobileKeyboard();
  openModal('modal-catalog-template');
}

async function handleCatalogPhotoFile(file) {
  if (!file || !catalogPhotoTarget) return;
  try {
    const dataUrl = await compressPhotoForFirestore(file);
    if (catalogPhotoTarget.mode === 'modal') {
      updateTplModalPhotoPreview(dataUrl);
      showToast('Nová fotka pripravená — klikni Uložiť šablónu.');
    } else if (catalogPhotoTarget.mode === 'card' && catalogPhotoTarget.tpl) {
      const tpl = catalogPhotoTarget.tpl;
      await saveCatalogTemplateDoc({ ...tpl, photo: dataUrl }, tpl.id);
      showToast(`Fotka pre šablónu „${tpl.label}“ bola uložená.`);
    }
  } catch (err) {
    showToast(err?.message || 'Nepodarilo sa spracovať fotografiu.', true);
  } finally {
    catalogPhotoTarget = null;
  }
}

async function syncCatalogPhotosToMaterials(btnEl = null) {
  const user = await requireSignedIn();
  if (!user || !state.activeGarageId) return;

  const allTemplates = CATEGORIES.flatMap((c) => mergeCatalogTemplates(c.id, state.catalogDocs));
  const withPhotos = allTemplates.filter((t) => t.photo);
  if (withPhotos.length === 0) {
    showToast('Najprv priraď fotku aspoň jednej šablóne v Katalógu.', true);
    return;
  }

  const photoless = state.items.filter((i) => !Array.isArray(i.photos) || i.photos.length === 0);
  if (photoless.length === 0) {
    showToast('Všetky zaregistrované položky už majú fotku.');
    return;
  }

  const matches = [];
  for (const item of photoless) {
    const tpl = findMatchingTemplateForMaterial(item, withPhotos);
    if (tpl?.photo) matches.push({ itemId: item.id, photo: tpl.photo });
  }

  if (matches.length === 0) {
    showToast(`Nenašla sa zhoda pre ${photoless.length} položiek bez fotky.`, true);
    return;
  }

  if (btnEl) {
    btnEl.disabled = true;
    btnEl.textContent = 'Synchronizujem…';
  }
  try {
    const now = Date.now();
    const updatedByEmail = user.email;
    for (let i = 0; i < matches.length; i += 400) {
      const batch = writeBatch(db);
      for (const m of matches.slice(i, i + 400)) {
        batch.update(doc(db, 'garages', state.activeGarageId, 'materials', m.itemId), {
          photos: [m.photo],
          updatedByEmail,
          updatedAt: now
        });
      }
      await batch.commit();
    }
    const skipped = photoless.length - matches.length;
    showToast(
      `Synchronizácia hotová: priradené foto k ${matches.length} ${matches.length === 1 ? 'položke' : 'položkám'}${skipped > 0 ? ` (${skipped} bez zhody)` : ''}.`
    );
  } catch (err) {
    showToast(err?.message || 'Synchronizácia fotiek zlyhala.', true);
  } finally {
    if (btnEl) {
      btnEl.disabled = false;
      btnEl.textContent = 'Synchronizovať fotky do položiek';
    }
  }
}

function renderCatalogView(container, summary) {
  summary.textContent = 'Katalóg — úprava šablón a predvolieb pre okno Pridať kus';
  const section = state.catalogSection || 'templates';

  const tabsHtml = CATALOG_SECTIONS.map(
    (s) => `<button type="button" class="catalog-tab-btn${section === s.id ? ' active' : ''}" data-cat-sec="${s.id}">${escapeHtml(s.label)}</button>`
  ).join('');

  let bodyHtml = '';
  if (section === 'templates') {
    const cat = state.catalogTplCategory || 'hranoly';
    const templates = mergeCatalogTemplates(cat, state.catalogDocs);
    const catPills = CATEGORIES.map(
      (c) => `<button type="button" class="preset-chip${cat === c.id ? ' active' : ''}" data-cat-tpl-filter="${c.id}">${escapeHtml(c.label)}</button>`
    ).join('');

    const cardsHtml = templates.map((t) => {
      const specs = [t.material, t.widthMm ? `${t.widthMm}${t.heightMm ? `×${t.heightMm}` : ''} mm` : '', t.lengthCm ? `${t.lengthCm} cm` : ''].filter(Boolean).join(' · ');
      const thumbInner = t.photo
        ? `<img src="${escapeHtml(t.photo)}" alt="${escapeHtml(t.label)}" data-tpl-zoom="${escapeHtml(t.id)}" loading="lazy" />`
        : shapeSvg(t.shape || 'square_beam', 30);
      return `
        <article class="catalog-tpl-card">
          <div class="catalog-tpl-top">
            <div class="catalog-tpl-thumb">${thumbInner}</div>
            <div class="catalog-tpl-meta">
              <div class="catalog-tpl-title">${escapeHtml(t.label)}</div>
              <div class="catalog-tpl-sub">${escapeHtml(specs || getShapeInfo(t.shape).label)}</div>
            </div>
          </div>
          <div class="catalog-tpl-actions">
            <button type="button" class="btn btn-primary btn-sm" data-tpl-camera="${escapeHtml(t.id)}">Odfotiť</button>
            <button type="button" class="btn btn-secondary btn-sm" data-tpl-gallery="${escapeHtml(t.id)}">Galéria</button>
            <button type="button" class="btn btn-secondary btn-sm" data-tpl-edit="${escapeHtml(t.id)}">Upraviť</button>
            ${t.photo ? `<button type="button" class="btn btn-secondary btn-sm" data-tpl-rm-photo="${escapeHtml(t.id)}" title="Odstrániť fotku">✕ foto</button>` : ''}
            <button type="button" class="btn btn-secondary btn-sm" data-tpl-del="${escapeHtml(t.id)}">Zmazať</button>
          </div>
        </article>
      `;
    }).join('');

    bodyHtml = `
      <div class="catalog-panel">
        <div class="catalog-toolbar">
          <div class="preset-row">${catPills}</div>
          <button type="button" id="btn-catalog-new-tpl" class="btn btn-primary btn-sm">+ Nová šablóna</button>
        </div>
        <div class="catalog-tpl-grid">${cardsHtml || '<p class="helper-text">Žiadne šablóny v tejto kategórii.</p>'}</div>
      </div>
    `;
  } else {
    const meta = getListSectionMeta(section);
    const { values, isOverridden } = getMergedList(section, state.catalogDocs);
    const pillsHtml = values
      .map(
        (v, idx) => `
          <span class="catalog-value-pill">
            <span>${escapeHtml(v)}</span>
            <button type="button" class="catalog-value-del" data-cat-del-idx="${idx}" title="Odstrániť">✕</button>
          </span>
        `
      )
      .join('');
    bodyHtml = `
      <div class="catalog-panel">
        <div class="catalog-toolbar">
          <strong>${escapeHtml(meta.label)} (${values.length})</strong>
          ${isOverridden ? `<button type="button" id="btn-catalog-reset-list" class="btn btn-secondary btn-sm">Obnoviť predvolené</button>` : '<span class="helper-text">Predvolené hodnoty</span>'}
        </div>
        <form id="catalog-list-add-form" class="catalog-list-add">
          <input id="catalog-list-new-val" type="text" maxlength="80" class="input" placeholder="${escapeHtml(meta.placeholder)}" />
          <button type="submit" class="btn btn-primary">Pridať</button>
        </form>
        <div class="catalog-values-grid">${pillsHtml || '<p class="helper-text">Zoznam je prázdny.</p>'}</div>
      </div>
    `;
  }

  container.innerHTML = `
    <div class="catalog-wrap">
      <div class="catalog-header">
        <div>
          <h2>Katalóg predvolieb a šablón</h2>
          <span class="helper-text">Zmeny sa okamžite prejavia v okne Pridať kus</span>
        </div>
        <button type="button" id="btn-catalog-sync-photos" class="btn btn-secondary btn-sm">Synchronizovať fotky do položiek</button>
      </div>
      <div class="catalog-section-tabs">${tabsHtml}</div>
      ${bodyHtml}
    </div>
  `;

  container.querySelector('#btn-catalog-sync-photos')?.addEventListener('click', (e) => {
    void syncCatalogPhotosToMaterials(e.currentTarget);
  });
  container.querySelectorAll('[data-cat-sec]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.catalogSection = btn.dataset.catSec;
      renderCatalogView(container, summary);
    });
  });

  if (section === 'templates') {
    const cat = state.catalogTplCategory || 'hranoly';
    const templates = mergeCatalogTemplates(cat, state.catalogDocs);
    const findTpl = (id) => templates.find((t) => t.id === id);

    container.querySelectorAll('[data-cat-tpl-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.catalogTplCategory = btn.dataset.catTplFilter;
        renderCatalogView(container, summary);
      });
    });
    container.querySelector('#btn-catalog-new-tpl')?.addEventListener('click', () => {
      openCatalogTemplateModal(null, cat);
    });
    container.querySelectorAll('[data-tpl-zoom]').forEach((img) => {
      img.addEventListener('click', () => {
        const tpl = findTpl(img.dataset.tplZoom);
        if (!tpl?.photo) return;
        document.getElementById('lightbox-img').src = tpl.photo;
        document.getElementById('lightbox-caption').textContent = tpl.label;
        openModal('modal-lightbox');
      });
    });
    container.querySelectorAll('[data-tpl-camera]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tpl = findTpl(btn.dataset.tplCamera);
        if (!tpl) return;
        catalogPhotoTarget = { mode: 'card', tpl };
        document.getElementById('catalog-photo-camera').click();
      });
    });
    container.querySelectorAll('[data-tpl-gallery]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tpl = findTpl(btn.dataset.tplGallery);
        if (!tpl) return;
        catalogPhotoTarget = { mode: 'card', tpl };
        document.getElementById('catalog-photo-gallery').click();
      });
    });
    container.querySelectorAll('[data-tpl-edit]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tpl = findTpl(btn.dataset.tplEdit);
        if (tpl) openCatalogTemplateModal(tpl, cat);
      });
    });
    container.querySelectorAll('[data-tpl-rm-photo]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const tpl = findTpl(btn.dataset.tplRmPhoto);
        if (!tpl) return;
        await saveCatalogTemplateDoc({ ...tpl, photo: '' }, tpl.id);
        showToast('Fotka šablóny odstránená.');
      });
    });
    container.querySelectorAll('[data-tpl-del]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const tpl = findTpl(btn.dataset.tplDel);
        if (!tpl || !state.activeGarageId) return;
        if (!confirm(`Naozaj chceš zmazať šablónu „${tpl.label}“?`)) return;
        if (tpl.isBuiltin) {
          await saveCatalogTemplateDoc({ ...tpl, deleted: true }, tpl.id);
        } else {
          await deleteDoc(doc(db, 'garages', state.activeGarageId, 'catalog', tpl.id));
        }
        showToast(`Šablóna „${tpl.label}“ odstránená.`);
      });
    });
  } else {
    const { values } = getMergedList(section, state.catalogDocs);
    container.querySelector('#btn-catalog-reset-list')?.addEventListener('click', () => {
      void resetCatalogList(section);
    });
    container.querySelector('#catalog-list-add-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const input = container.querySelector('#catalog-list-new-val');
      const val = input?.value.trim() || '';
      if (!val) return;
      if (values.some((x) => stripDiacritics(x) === stripDiacritics(val))) {
        showToast('Táto hodnota už v zozname existuje.', true);
        return;
      }
      await saveCatalogList(section, [...values, val]);
      showToast(`Pridané: „${val}“.`);
    });
    container.querySelectorAll('[data-cat-del-idx]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const idx = Number(btn.dataset.catDelIdx);
        await saveCatalogList(section, values.filter((_, i) => i !== idx));
      });
    });
  }
}

function openItemModal(item) {
  const isEdit = Boolean(item);
  const cat = isEdit ? item.category : 'hranoly';
  document.getElementById('modal-item-title').textContent = isEdit ? 'Upraviť položku' : 'Pridať materiál do garáže';
  document.getElementById('field-id').value = isEdit ? item.id : '';
  document.getElementById('field-category').value = cat;
  document.getElementById('field-title').value = isEdit ? item.title : '';
  document.getElementById('field-material').value = isEdit ? item.material : '';
  document.getElementById('field-condition').value = isEdit ? item.condition || 'unused' : 'unused';
  document.getElementById('field-width').value = isEdit ? item.widthMm ?? '' : '';

  const hInput = document.getElementById('field-height');
  hInput.value = isEdit ? item.heightMm ?? '' : '';
  if (isEdit) {
    hInput.dataset.touched = '1';
  } else {
    delete hInput.dataset.touched;
  }

  document.getElementById('field-wall').value = isEdit ? item.wallMm ?? '' : '';
  document.getElementById('field-length').value = isEdit ? item.lengthCm ?? '' : '';
  document.getElementById('field-qty').value = isEdit ? item.qty ?? 1 : 1;
  renderLocationSelect(isEdit ? item.location : getLocationNames()[0] || '');
  document.getElementById('field-location-note').value = isEdit ? item.locationNote || '' : '';
  document.getElementById('field-notes').value = isEdit ? item.notes || '' : '';
  document.getElementById('quick-loc-row').classList.add('hidden');
  document.getElementById('quick-loc-input').value = '';

  state.formPhotos = isEdit && Array.isArray(item.photos) ? [...item.photos] : [];
  templatePhotoAttached = false;
  renderFormPhotoPreviews();
  renderShapePicker(isEdit ? item.shape : 'square_beam');
  updateShapeDimensionFields();
  renderTemplatePresets(cat);
  if (!isEdit) {
    setTitleAutoMode(true);
    syncAutoItemTitle(true);
  } else {
    const autoT = buildAutoMaterialTitle(readTitleSnapshot());
    setTitleAutoMode(!item.title || item.title.trim() === autoT);
  }
  syncAllQuickChips();
  document.getElementById('btn-duplicate-item')?.classList.toggle('hidden', !isEdit);
  dismissMobileKeyboard();
  openModal('modal-item');
}

// ============================================================
// Detail Modal
// ============================================================
function openDetailModal(id) {
  const item = state.items.find((i) => i.id === id);
  if (!item) return;

  const photos = Array.isArray(item.photos) ? item.photos : [];
  const cond = getConditionInfo(item.condition);
  document.getElementById('detail-title').textContent = item.title;

  const body = document.getElementById('detail-body');
  body.innerHTML = `
    ${
      photos.length > 0
        ? `<div class="detail-gallery">${photos
            .map(
              (src, idx) =>
                `<button type="button" data-zoom-photo="${idx}" class="detail-photo-btn"><img src="${escapeHtml(src)}" alt="${escapeHtml(item.title)}" /></button>`
            )
            .join('')}</div>`
        : `<div class="card-media" style="border-radius:12px;border:1px solid var(--border)">${technicalPreviewHtml(item)}</div>`
    }

    <div class="stats-grid">
      <div class="stat-card">
        <div class="stat-label">Prierez</div>
        <div class="dim-val dim-num">${escapeHtml(formatCrossSection(item))}</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">Dĺžka</div>
        <div class="dim-val dim-num">${escapeHtml(formatLength(item.lengthCm))}</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">Množstvo</div>
        <div class="dim-val dim-num">${item.qty} ks</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">Stav</div>
        <div class="dim-val" style="font-family:inherit;font-size:12px">${escapeHtml(cond.label)}</div>
      </div>
    </div>

    <div class="subpanel">
      <div class="detail-kv"><span class="detail-kv-label">Druh a tvar</span><strong>${escapeHtml(getCategoryLabel(item.category))} · ${escapeHtml(getShapeInfo(item.shape).label)}</strong></div>
      <div class="detail-kv"><span class="detail-kv-label">Materiál</span><strong>${escapeHtml(item.material)}</strong></div>
      <div class="detail-kv"><span class="detail-kv-label">Miesto v garáži</span><strong style="color:var(--primary)">${escapeHtml(item.location)}</strong></div>
      ${item.locationNote ? `<div class="detail-kv"><span class="detail-kv-label">Upresnenie polohy</span><span>${escapeHtml(item.locationNote)}</span></div>` : ''}
      ${item.updatedByEmail ? `<div class="detail-kv"><span class="detail-kv-label">Naposledy upravil</span><span>${escapeHtml(item.updatedByEmail)}</span></div>` : ''}
      ${item.notes ? `<div style="padding-top:8px;border-top:1px solid var(--border)"><div class="detail-kv-label">Poznámka</div><div style="margin-top:3px;white-space:pre-wrap">${escapeHtml(item.notes)}</div></div>` : ''}
    </div>

    <div class="modal-footer" style="justify-content:space-between">
      <button type="button" id="detail-delete-btn" class="btn btn-danger">Vymazať</button>
      <div class="inline-action">
        <button type="button" id="detail-cut-btn" class="btn btn-secondary">Odrezať dĺžku</button>
        <button type="button" id="detail-edit-btn" class="btn btn-primary">Upraviť</button>
      </div>
    </div>
  `;

  body.querySelectorAll('[data-zoom-photo]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const src = photos[Number(btn.dataset.zoomPhoto)];
      if (!src) return;
      document.getElementById('lightbox-img').src = src;
      document.getElementById('lightbox-caption').textContent = `${item.title} · ${formatCrossSection(item)} · ${formatLength(item.lengthCm)} · ${item.location}`;
      openModal('modal-lightbox');
    });
  });

  document.getElementById('detail-edit-btn').addEventListener('click', () => {
    closeModal('modal-detail');
    openItemModal(item);
  });

  document.getElementById('detail-cut-btn').addEventListener('click', () => {
    closeModal('modal-detail');
    openCutModal(item.id);
  });

  const delBtn = document.getElementById('detail-delete-btn');
  delBtn.addEventListener('click', async () => {
    if (delBtn.dataset.armed !== '1') {
      delBtn.dataset.armed = '1';
      delBtn.textContent = 'Klikni znova pre vymazanie';
      return;
    }
    const user = await requireSignedIn();
    if (!user || !state.activeGarageId) return;
    const itemPath = `garages/${state.activeGarageId}/materials/${item.id}`;
    try {
      await deleteDoc(doc(db, 'garages', state.activeGarageId, 'materials', item.id));
      closeModal('modal-detail');
      showToast('Položka bola vymazaná.');
    } catch (err) {
      showToast('Nepodarilo sa vymazať položku.', true);
      handleFirestoreError(err, OperationType.DELETE, itemPath);
    }
  });

  openModal('modal-detail');
}

// ============================================================
// Cut Piece Modal
// ============================================================
function openCutModal(id) {
  const item = state.items.find((i) => i.id === id);
  if (!item) return;
  if ((Number(item.qty) || 0) <= 0) {
    showToast('Táto položka má 0 kusov na sklade.', true);
    return;
  }
  document.getElementById('cut-item-id').value = item.id;
  document.getElementById('cut-item-info').innerHTML = `
    <strong>${escapeHtml(item.title)}</strong>
    <span class="subtitle dim-num">${escapeHtml(formatCrossSection(item))} · aktuálna dĺžka <strong>${escapeHtml(formatLength(item.lengthCm))}</strong> · ${item.qty} ks</span>
  `;
  const input = document.getElementById('cut-used-len');
  input.max = String(item.lengthCm);
  input.value = '';
  updateCutPreview(item, 0);
  openModal('modal-cut');
  setTimeout(() => input.focus(), 50);
}

function updateCutPreview(item, usedCm) {
  const preview = document.getElementById('cut-preview');
  const total = Number(item.lengthCm) || 0;
  if (!usedCm || usedCm <= 0) {
    preview.textContent = 'Zadaj odrezanú dĺžku v centimetroch.';
    return;
  }
  const rem = Math.round((total - usedCm) * 10) / 10;
  if (rem <= 0) {
    preview.textContent =
      item.qty > 1
        ? `Spotrebuje sa celý 1 kus. Ostane ${item.qty - 1} ks s dĺžkou ${formatLength(total)}.`
        : 'Spotrebuje sa celý kus (ostane 0 ks).';
  } else if (item.qty === 1) {
    preview.textContent = `Dĺžka tejto položky sa skráti na ${formatLength(rem)} (stav sa zmení na Odrezok).`;
  } else {
    preview.textContent = `Pôvodná položka sa zníži na ${item.qty - 1} ks (${formatLength(total)}) a vytvorí sa nový odrezok: 1 ks (${formatLength(rem)}) na rovnakom mieste.`;
  }
}

// ============================================================
// Locations Manager Modal
// ============================================================
function renderLocationsManager() {
  const list = document.getElementById('locations-list');
  const savedNames = new Set(state.locations.map((l) => l.name));
  const combined = [
    ...state.locations,
    ...DEFAULT_LOCATIONS.filter((n) => !savedNames.has(n)).map((name) => ({ id: null, name }))
  ];

  list.innerHTML = combined
    .map((loc) => {
      const count = state.items.filter((i) => i.location === loc.name).length;
      return `
        <div class="list-row">
          <div>
            <div style="font-weight:600">${escapeHtml(loc.name)}</div>
            <div class="subtitle dim-num">${count} položiek</div>
          </div>
          ${loc.id ? `<button type="button" data-del-loc="${escapeHtml(loc.id)}" class="btn btn-danger btn-sm">Odstrániť</button>` : '<span class="subtitle">Predvolené</span>'}
        </div>
      `;
    })
    .join('');

  list.querySelectorAll('[data-del-loc]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const user = await requireSignedIn();
      if (!user || !state.activeGarageId) return;
      const locId = btn.dataset.delLoc;
      const locPath = `garages/${state.activeGarageId}/locations/${locId}`;
      try {
        await deleteDoc(doc(db, 'garages', state.activeGarageId, 'locations', locId));
        showToast('Miesto odstránené.');
      } catch (err) {
        showToast('Nepodarilo sa odstrániť miesto.', true);
        handleFirestoreError(err, OperationType.DELETE, locPath);
      }
    });
  });
}

// ============================================================
// Share Garage Modal (Android + iPhone collaboration)
// ============================================================
async function openShareModal() {
  const user = await requireSignedIn();
  if (!user) return;
  renderShareModalBody();
  openModal('modal-share');
}

function renderShareModalBody() {
  const garage = getActiveGarage();
  const body = document.getElementById('share-body');
  if (!garage || !state.user) {
    body.innerHTML = '<p class="helper-text">Najprv sa prihlás cez Google.</p>';
    return;
  }

  const isOwner = garage.ownerId === state.user.uid;
  const members = Array.isArray(garage.memberEmails) ? garage.memberEmails : [];
  const shareUrl = window.location.origin;

  body.innerHTML = `
    <div class="subpanel">
      <div class="subpanel-head"><span>Odkaz pre iPhone aj Android</span></div>
      <div class="inline-action">
        <input id="share-url-input" type="text" readonly value="${escapeHtml(shareUrl)}" class="input" />
        <button id="btn-copy-url" type="button" class="btn btn-secondary btn-sm">Kopírovať</button>
      </div>
      <p class="helper-text">Pošli tento odkaz bratovi. Na iPhone ho otvorí v Safari (môže dať <em>Pridať na plochu</em>) a prihlási sa svojím Google účtom.</p>
    </div>

    ${
      isOwner
        ? `
      <form id="rename-garage-form" class="field">
        <label for="garage-name-input">Názov garáže</label>
        <div class="inline-action">
          <input id="garage-name-input" type="text" required maxlength="80" value="${escapeHtml(garage.name)}" class="input" />
          <button type="submit" class="btn btn-secondary">Premenovať</button>
        </div>
      </form>

      <form id="invite-member-form" class="field">
        <label for="invite-email-input">Pridať Google e-mail (napr. brata)</label>
        <div class="inline-action">
          <input id="invite-email-input" type="email" required maxlength="254" placeholder="brat@gmail.com" class="input" />
          <button type="submit" class="btn btn-primary">Pridať</button>
        </div>
      </form>
    `
        : '<p class="helper-text">Si členom tejto zdieľanej garáže. Pridávať alebo odoberať členov môže jej vlastník.</p>'
    }

    <div class="field">
      <label>Členovia s prístupom (${members.length}/10)</label>
      <div class="list-stack">
        ${members
          .map((email) => {
            const ownerBadge = email === garage.ownerEmail;
            return `
              <div class="list-row">
                <span>${escapeHtml(email)}</span>
                ${
                  ownerBadge
                    ? '<span class="subtitle">Vlastník</span>'
                    : isOwner
                      ? `<button type="button" data-remove-member="${escapeHtml(email)}" class="btn btn-danger btn-sm">Odobrať</button>`
                      : '<span class="subtitle">Člen</span>'
                }
              </div>
            `;
          })
          .join('')}
      </div>
    </div>
  `;

  document.getElementById('btn-copy-url').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(shareUrl);
      showToast('Odkaz bol skopírovaný do schránky.');
    } catch {
      document.getElementById('share-url-input').select();
      showToast('Skopíruj označený odkaz.');
    }
  });

  if (isOwner) {
    document.getElementById('rename-garage-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const name = document.getElementById('garage-name-input').value.trim();
      if (!name) return;
      const gPath = `garages/${garage.id}`;
      try {
        await updateDoc(doc(db, 'garages', garage.id), { name, updatedAt: Date.now() });
        showToast('Názov garáže bol upravený.');
      } catch (err) {
        showToast('Nepodarilo sa premenovať garáž.', true);
        handleFirestoreError(err, OperationType.UPDATE, gPath);
      }
    });

    document.getElementById('invite-member-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const email = document.getElementById('invite-email-input').value.trim().toLowerCase();
      if (!email) return;
      if (members.includes(email)) {
        showToast('Tento e-mail už má prístup.');
        return;
      }
      if (members.length >= 10) {
        showToast('Maximálny počet členov jednej garáže je 10.', true);
        return;
      }
      const nextMembers = [...members, email];
      const gPath = `garages/${garage.id}`;
      try {
        await updateDoc(doc(db, 'garages', garage.id), {
          memberEmails: nextMembers,
          updatedAt: Date.now()
        });
        document.getElementById('invite-email-input').value = '';
        showToast(`Prístup pre ${email} bol pridaný.`);
        setTimeout(renderShareModalBody, 150);
      } catch (err) {
        showToast('Nepodarilo sa pridať člena.', true);
        handleFirestoreError(err, OperationType.UPDATE, gPath);
      }
    });

    body.querySelectorAll('[data-remove-member]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const target = btn.dataset.removeMember;
        const nextMembers = members.filter((m) => m !== target);
        const gPath = `garages/${garage.id}`;
        try {
          await updateDoc(doc(db, 'garages', garage.id), {
            memberEmails: nextMembers,
            updatedAt: Date.now()
          });
          showToast(`Člen ${target} bol odobratý.`);
          setTimeout(renderShareModalBody, 150);
        } catch (err) {
          showToast('Nepodarilo sa odobrať člena.', true);
          handleFirestoreError(err, OperationType.UPDATE, gPath);
        }
      });
    });
  }
}

// ============================================================
// Export Helpers
// ============================================================
function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function exportJson() {
  const payload = {
    schemaVersion: 1,
    appVersion: '1.1.0',
    garage: getActiveGarage()?.name || 'Garáž',
    exportedAt: new Date().toISOString(),
    locations: getLocationNames(),
    items: state.items
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  downloadBlob(blob, `garaz-drevo-${new Date().toISOString().slice(0, 10)}.json`);
  showToast('Záloha JSON bola stiahnutá.');
}

async function importJsonBackup(file) {
  const user = await requireSignedIn();
  if (!user || !state.activeGarageId) return;

  let parsed;
  try {
    parsed = JSON.parse(await file.text());
  } catch {
    showToast('Vybraný súbor nie je platný JSON.', true);
    return;
  }

  const items = Array.isArray(parsed?.items) ? parsed.items : null;
  if (!items) {
    showToast('Neplatný formát zálohy: chýba pole items.', true);
    return;
  }

  const garageId = state.activeGarageId;
  const now = Date.now();
  const email = user.email || '';
  const ops = [];

  if (Array.isArray(parsed.locations)) {
    const existingLocs = new Set(state.locations.map((l) => l.name));
    for (const locName of parsed.locations) {
      const clean = String(locName || '').trim().slice(0, 100);
      if (clean && !existingLocs.has(clean)) {
        existingLocs.add(clean);
        ops.push({
          ref: doc(collection(db, 'garages', garageId, 'locations')),
          data: { name: clean, createdByUid: user.uid, createdAt: now }
        });
      }
    }
  }

  for (const item of items) {
    if (!item || typeof item !== 'object' || !item.title) continue;
    const itemId = typeof item.id === 'string' && item.id.trim() ? item.id.trim() : null;
    const ref = itemId
      ? doc(db, 'garages', garageId, 'materials', itemId)
      : doc(collection(db, 'garages', garageId, 'materials'));
    const { id: _ignored, ...rest } = item;
    ops.push({
      ref,
      data: {
        ...rest,
        updatedByEmail: email,
        createdByUid: rest.createdByUid || user.uid,
        updatedAt: now,
        createdAt: rest.createdAt || now
      }
    });
  }

  if (ops.length === 0) {
    showToast('Záloha neobsahuje žiadne položky na obnovenie.', true);
    return;
  }

  try {
    const CHUNK = 400;
    for (let i = 0; i < ops.length; i += CHUNK) {
      const batch = writeBatch(db);
      for (const op of ops.slice(i, i + CHUNK)) {
        batch.set(op.ref, op.data, { merge: true });
      }
      await batch.commit();
    }
    closeModal('modal-export');
    showToast(`Záloha obnovená (${items.length} položiek).`);
  } catch (err) {
    showToast('Nepodarilo sa obnoviť zálohu.', true);
    handleFirestoreError(err, OperationType.WRITE, `garages/${garageId}/materials`);
  }
}

function exportCsv() {
  const headers = ['Názov', 'Druh', 'Stav', 'Materiál', 'Tvar', 'Šírka (mm)', 'Výška/Hrúbka (mm)', 'Stena (mm)', 'Dĺžka (cm)', 'Kusy', 'Miesto', 'Upresnenie', 'Poznámka'];
  const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const rows = state.items.map((i) =>
    [
      i.title,
      getCategoryLabel(i.category),
      getConditionInfo(i.condition).label,
      i.material,
      getShapeInfo(i.shape).label,
      i.widthMm ?? '',
      i.heightMm ?? '',
      i.wallMm ?? '',
      i.lengthCm ?? '',
      i.qty ?? 0,
      i.location ?? '',
      i.locationNote ?? '',
      i.notes ?? ''
    ]
      .map(esc)
      .join(';')
  );
  const csv = '\uFEFF' + [headers.map(esc).join(';'), ...rows].join('\r\n');
  downloadBlob(new Blob([csv], { type: 'text/csv;charset=utf-8' }), `garaz-drevo-${new Date().toISOString().slice(0, 10)}.csv`);
  showToast('Tabuľka CSV bola exportovaná.');
}

// ============================================================
// Modal & Filter Helpers
// ============================================================
function openModal(id) {
  document.getElementById(id).classList.remove('hidden');
}

function closeModal(id) {
  document.getElementById(id).classList.add('hidden');
}

function resetFilters() {
  state.filters = {
    search: '',
    category: '',
    condition: '',
    shape: '',
    material: '',
    location: '',
    minLen: '',
    minW: '',
    maxW: '',
    minH: '',
    inStockOnly: true,
    sort: 'updated'
  };
  document.getElementById('search-input').value = '';
  document.getElementById('filter-min-len').value = '';
  document.getElementById('filter-min-w').value = '';
  document.getElementById('filter-max-w').value = '';
  document.getElementById('filter-min-h').value = '';
  document.getElementById('filter-in-stock').checked = true;
  document.getElementById('filter-sort').value = 'updated';
  renderAll();
}

async function handlePhotoFiles(fileList) {
  const files = Array.from(fileList || []).filter((f) => f.type.startsWith('image/'));
  if (files.length === 0) return;

  for (const file of files) {
    if (state.formPhotos.length >= 3) {
      showToast('K jednej položke môžeš pridať najviac 3 fotky.');
      break;
    }
    try {
      const dataUrl = await compressPhotoForFirestore(file);
      state.formPhotos.push(dataUrl);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Fotku sa nepodarilo spracovať.', true);
    }
  }
  renderFormPhotoPreviews();
}

// ============================================================
// Global Event Listeners
// ============================================================
function bindEvents() {
  document.querySelectorAll('[data-close-modal]').forEach((btn) => {
    btn.addEventListener('click', () => closeModal(btn.dataset.closeModal));
  });

  ['modal-item', 'modal-detail', 'modal-cut', 'modal-locations', 'modal-share', 'modal-export', 'modal-lightbox', 'modal-catalog-template'].forEach((id) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.addEventListener('click', (e) => {
      if (e.target === el) closeModal(id);
    });
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      ['modal-lightbox', 'modal-catalog-template', 'modal-cut', 'modal-detail', 'modal-item', 'modal-locations', 'modal-share', 'modal-export'].forEach(closeModal);
    }
  });

  // Topbar actions
  document.getElementById('btn-add-item').addEventListener('click', () => openItemModal(null));
  document.getElementById('btn-share').addEventListener('click', () => openShareModal());
  document.getElementById('btn-locations').addEventListener('click', async () => {
    const user = await requireSignedIn();
    if (!user) return;
    renderLocationsManager();
    openModal('modal-locations');
  });
  document.getElementById('btn-export').addEventListener('click', () => openModal('modal-export'));

  document.getElementById('btn-auth').addEventListener('click', async () => {
    if (state.user) {
      await signOutUser();
      showToast('Odhlásený.');
    } else {
      await requireSignedIn();
    }
  });

  document.getElementById('garage-switcher').addEventListener('change', (e) => {
    state.activeGarageId = e.target.value;
    state.page = 1;
    attachGarageSubcollections(state.activeGarageId);
    renderAll();
  });

  // View tabs
  ['cards', 'locations', 'table', 'catalog'].forEach((v) => {
    const btn = document.getElementById(`view-${v}`);
    if (!btn) return;
    btn.addEventListener('click', () => {
      state.view = v;
      renderAll();
    });
  });

  document.getElementById('catalog-photo-camera')?.addEventListener('change', (e) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (f) void handleCatalogPhotoFile(f);
  });
  document.getElementById('catalog-photo-gallery')?.addEventListener('change', (e) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (f) void handleCatalogPhotoFile(f);
  });
  document.getElementById('btn-tpl-camera')?.addEventListener('click', () => {
    catalogPhotoTarget = { mode: 'modal' };
    document.getElementById('catalog-photo-camera').click();
  });
  document.getElementById('btn-tpl-gallery')?.addEventListener('click', () => {
    catalogPhotoTarget = { mode: 'modal' };
    document.getElementById('catalog-photo-gallery').click();
  });
  document.getElementById('btn-tpl-clear-photo')?.addEventListener('click', () => {
    updateTplModalPhotoPreview('');
  });
  document.getElementById('btn-tpl-duplicate')?.addEventListener('click', () => {
    document.getElementById('tpl-field-id').value = '';
    document.getElementById('modal-tpl-title').textContent = 'Nová šablóna (kópia)';
    const labelEl = document.getElementById('tpl-field-label');
    if (labelEl && labelEl.value.trim() && !labelEl.value.trim().endsWith('(kópia)')) {
      labelEl.value = `${labelEl.value.trim()} (kópia)`;
    }
    document.getElementById('btn-tpl-duplicate').classList.add('hidden');
    dismissMobileKeyboard();
    showToast('Kópia šablóny pripravená — uprav parametre a klikni Uložiť šablónu.');
  });
  document.getElementById('tpl-photo-preview-img')?.addEventListener('click', () => {
    const src = document.getElementById('tpl-field-photo')?.value || '';
    if (!src) return;
    document.getElementById('lightbox-img').src = src;
    document.getElementById('lightbox-caption').textContent = document.getElementById('tpl-field-label')?.value || 'Fotografia šablóny';
    openModal('modal-lightbox');
  });
  document.getElementById('catalog-tpl-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const label = document.getElementById('tpl-field-label').value.trim();
    if (!label) return;
    const id = document.getElementById('tpl-field-id').value.trim() || null;
    await saveCatalogTemplateDoc(
      {
        category: document.getElementById('tpl-field-category').value,
        label,
        shape: document.getElementById('tpl-field-shape').value,
        material: document.getElementById('tpl-field-material').value.trim(),
        condition: document.getElementById('tpl-field-condition').value,
        widthMm: document.getElementById('tpl-field-width').value,
        heightMm: document.getElementById('tpl-field-height').value,
        wallMm: document.getElementById('tpl-field-wall').value,
        lengthCm: document.getElementById('tpl-field-length').value,
        photo: document.getElementById('tpl-field-photo').value || '',
        deleted: false
      },
      id
    );
    closeModal('modal-catalog-template');
    showToast(`Šablóna „${label}“ uložená.`);
  });

  // Filters
  document.getElementById('btn-toggle-filters').addEventListener('click', () => {
    state.filtersOpen = !state.filtersOpen;
    document.getElementById('advanced-filters').classList.toggle('hidden', !state.filtersOpen);
  });
  document.getElementById('btn-reset-filters').addEventListener('click', resetFilters);

  let searchTimer;
  document.getElementById('search-input').addEventListener('input', (e) => {
    state.filters.search = e.target.value;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(renderContent, 120);
  });
  document.getElementById('filter-shape').addEventListener('change', (e) => {
    state.filters.shape = e.target.value;
    renderAll();
  });
  document.getElementById('filter-material').addEventListener('change', (e) => {
    state.filters.material = e.target.value;
    renderAll();
  });
  document.getElementById('filter-location').addEventListener('change', (e) => {
    state.filters.location = e.target.value;
    renderAll();
  });
  document.getElementById('filter-sort').addEventListener('change', (e) => {
    state.filters.sort = e.target.value;
    renderContent();
  });
  document.getElementById('filter-min-len').addEventListener('input', (e) => {
    state.filters.minLen = e.target.value;
    renderAll();
  });
  document.getElementById('filter-min-w').addEventListener('input', (e) => {
    state.filters.minW = e.target.value;
    renderAll();
  });
  document.getElementById('filter-max-w').addEventListener('input', (e) => {
    state.filters.maxW = e.target.value;
    renderAll();
  });
  document.getElementById('filter-min-h').addEventListener('input', (e) => {
    state.filters.minH = e.target.value;
    renderAll();
  });
  document.getElementById('filter-in-stock').addEventListener('change', (e) => {
    state.filters.inStockOnly = e.target.checked;
    renderAll();
  });

  // Dimension sync + Balík A presets, auto-title & duplicate
  fillQuickChips('material-quick-chips', 'field-material', ['Smrek', 'Borovica', 'Dub', 'OSB 3', 'Preglejka breza', 'Oceľ', 'Hliník'], () => {
    syncAutoItemTitle();
  });
  fillQuickChips('width-quick-chips', 'field-width', WIDTH_PRESETS, () => {
    if (document.getElementById('field-shape').value === 'square_beam') {
      const hInput = document.getElementById('field-height');
      if (!hInput.dataset.touched) {
        hInput.value = document.getElementById('field-width').value;
        syncQuickChipActive('height-quick-chips', 'field-height');
      }
    }
    updateLiveDimPreview();
    syncAutoItemTitle();
  });
  fillQuickChips('height-quick-chips', 'field-height', HEIGHT_PRESETS, () => {
    document.getElementById('field-height').dataset.touched = '1';
    updateLiveDimPreview();
    syncAutoItemTitle();
  });
  fillQuickChips('length-quick-chips', 'field-length', LENGTH_PRESETS, () => {
    updateLiveDimPreview();
    syncAutoItemTitle();
  });
  fillQuickChips('qty-quick-chips', 'field-qty', QTY_PRESETS);

  document.getElementById('field-category').addEventListener('change', (e) => {
    renderTemplatePresets(e.target.value);
    syncAutoItemTitle();
  });
  document.getElementById('field-material').addEventListener('input', () => {
    syncQuickChipActive('material-quick-chips', 'field-material');
    syncAutoItemTitle();
  });
  document.getElementById('field-qty').addEventListener('input', () => {
    syncQuickChipActive('qty-quick-chips', 'field-qty');
  });
  document.getElementById('field-title').addEventListener('input', () => {
    const val = document.getElementById('field-title').value.trim();
    if (!val) {
      setTitleAutoMode(true);
    } else {
      const autoT = buildAutoMaterialTitle(readTitleSnapshot());
      setTitleAutoMode(val === autoT);
    }
  });
  document.getElementById('btn-auto-title')?.addEventListener('click', () => {
    setTitleAutoMode(true);
    syncAutoItemTitle(true);
    dismissMobileKeyboard();
  });
  document.getElementById('btn-duplicate-item')?.addEventListener('click', () => {
    document.getElementById('field-id').value = '';
    document.getElementById('modal-item-title').textContent = 'Nová položka (kópia)';
    document.getElementById('btn-duplicate-item').classList.add('hidden');
    dismissMobileKeyboard();
    const lenEl = document.getElementById('field-length');
    if (lenEl) lenEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
    showToast('Kópia pripravená — uprav napr. dĺžku či počet a klikni Uložiť.');
  });

  ['field-width', 'field-height', 'field-wall', 'field-length'].forEach((id) => {
    document.getElementById(id).addEventListener('input', () => {
      if (id === 'field-height') {
        document.getElementById('field-height').dataset.touched = '1';
      }
      if (id === 'field-width' && document.getElementById('field-shape').value === 'square_beam') {
        const hInput = document.getElementById('field-height');
        if (!hInput.dataset.touched) {
          hInput.value = document.getElementById('field-width').value;
        }
      }
      updateLiveDimPreview();
      syncAllQuickChips();
      syncAutoItemTitle();
    });
  });

  // Inline quick-add location
  document.getElementById('btn-quick-add-loc').addEventListener('click', () => {
    const row = document.getElementById('quick-loc-row');
    row.classList.toggle('hidden');
    if (!row.classList.contains('hidden')) {
      document.getElementById('quick-loc-input').focus();
    }
  });

  const saveQuickLocation = async () => {
    const input = document.getElementById('quick-loc-input');
    const name = input.value.trim();
    if (!name) return;
    const user = await requireSignedIn();
    if (!user || !state.activeGarageId) return;
    const locPath = `garages/${state.activeGarageId}/locations`;
    try {
      if (!state.locations.some((l) => l.name === name)) {
        await addDoc(collection(db, 'garages', state.activeGarageId, 'locations'), {
          name,
          createdByUid: user.uid,
          createdAt: Date.now()
        });
      }
      renderLocationSelect(name);
      input.value = '';
      document.getElementById('quick-loc-row').classList.add('hidden');
      showToast(`Miesto „${name}“ pridané.`);
    } catch (err) {
      showToast('Nepodarilo sa uložiť miesto.', true);
      handleFirestoreError(err, OperationType.CREATE, locPath);
    }
  };

  document.getElementById('quick-loc-save').addEventListener('click', saveQuickLocation);
  document.getElementById('quick-loc-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      saveQuickLocation();
    }
  });

  // Photo inputs (camera & gallery)
  document.getElementById('field-photo-camera').addEventListener('change', async (e) => {
    await handlePhotoFiles(e.target.files);
    e.target.value = '';
  });
  document.getElementById('field-photo-gallery').addEventListener('change', async (e) => {
    await handlePhotoFiles(e.target.files);
    e.target.value = '';
  });

  // Item Form Submit (deferred sign-in on first save)
  document.getElementById('item-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const saveBtn = document.getElementById('btn-save-item');
    saveBtn.disabled = true;
    try {
      const user = await requireSignedIn();
      if (!user || !state.activeGarageId) return;

      const id = document.getElementById('field-id').value;
      const shape = document.getElementById('field-shape').value;
      const shapeDef = getShapeInfo(shape);
      const now = Date.now();
      const existing = id ? state.items.find((i) => i.id === id) : null;

      const payload = {
        title: document.getElementById('field-title').value.trim(),
        category: document.getElementById('field-category').value,
        material: document.getElementById('field-material').value.trim(),
        condition: document.getElementById('field-condition').value,
        shape,
        widthMm: Number(document.getElementById('field-width').value),
        lengthCm: Number(document.getElementById('field-length').value),
        qty: Math.max(0, parseInt(document.getElementById('field-qty').value, 10) || 0),
        location: document.getElementById('field-location').value,
        locationNote: document.getElementById('field-location-note').value.trim(),
        notes: document.getElementById('field-notes').value.trim(),
        photos: [...state.formPhotos],
        createdByUid: existing ? existing.createdByUid : user.uid,
        updatedByEmail: (user.email || ''),
        createdAt: existing ? existing.createdAt : now,
        updatedAt: now
      };

      if (shapeDef.hasHeight && document.getElementById('field-height').value !== '') {
        payload.heightMm = Number(document.getElementById('field-height').value);
      }
      if (shapeDef.hasWall && document.getElementById('field-wall').value !== '') {
        payload.wallMm = Number(document.getElementById('field-wall').value);
      }

      if (id) {
        const itemPath = `garages/${state.activeGarageId}/materials/${id}`;
        try {
          await setDoc(doc(db, 'garages', state.activeGarageId, 'materials', id), payload);
        } catch (err) {
          handleFirestoreError(err, OperationType.UPDATE, itemPath);
        }
      } else {
        const collPath = `garages/${state.activeGarageId}/materials`;
        try {
          await addDoc(collection(db, 'garages', state.activeGarageId, 'materials'), payload);
        } catch (err) {
          handleFirestoreError(err, OperationType.CREATE, collPath);
        }
      }

      closeModal('modal-item');
      showToast(id ? 'Položka bola aktualizovaná.' : 'Materiál bol uložený do garáže.');
    } catch {
      showToast('Nepodarilo sa uložiť položku.', true);
    } finally {
      saveBtn.disabled = false;
    }
  });

  // Cut piece form
  document.getElementById('cut-used-len').addEventListener('input', (e) => {
    const item = state.items.find((i) => i.id === document.getElementById('cut-item-id').value);
    if (item) updateCutPreview(item, Number(e.target.value));
  });

  document.getElementById('cut-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const user = await requireSignedIn();
    if (!user || !state.activeGarageId) return;

    const item = state.items.find((i) => i.id === document.getElementById('cut-item-id').value);
    if (!item) return;
    const used = Number(document.getElementById('cut-used-len').value);
    if (!used || used <= 0) return;

    const now = Date.now();
    const email = (user.email || '');
    const rem = Math.round(((Number(item.lengthCm) || 0) - used) * 10) / 10;
    const itemRef = doc(db, 'garages', state.activeGarageId, 'materials', item.id);
    const itemPath = `garages/${state.activeGarageId}/materials/${item.id}`;

    try {
      if (rem <= 0) {
        await updateDoc(itemRef, {
          qty: Math.max(0, (Number(item.qty) || 1) - 1),
          updatedByEmail: email,
          updatedAt: now
        });
      } else if ((Number(item.qty) || 1) === 1) {
        await updateDoc(itemRef, {
          lengthCm: rem,
          condition: 'offcut',
          updatedByEmail: email,
          updatedAt: now
        });
      } else {
        await updateDoc(itemRef, {
          qty: (Number(item.qty) || 1) - 1,
          updatedByEmail: email,
          updatedAt: now
        });
        const offcutPayload = {
          title: item.title,
          category: item.category,
          material: item.material,
          condition: 'offcut',
          shape: item.shape,
          widthMm: item.widthMm,
          lengthCm: rem,
          qty: 1,
          location: item.location,
          locationNote: item.locationNote || '',
          notes: item.notes ? `${item.notes} (odrezok)`.slice(0, 500) : 'Odrezok z dlhšieho kusu',
          photos: Array.isArray(item.photos) ? [...item.photos] : [],
          createdByUid: user.uid,
          updatedByEmail: email,
          createdAt: now,
          updatedAt: now
        };
        if (typeof item.heightMm === 'number') offcutPayload.heightMm = item.heightMm;
        if (typeof item.wallMm === 'number') offcutPayload.wallMm = item.wallMm;
        await addDoc(collection(db, 'garages', state.activeGarageId, 'materials'), offcutPayload);
      }

      closeModal('modal-cut');
      showToast('Dĺžka materiálu bola upravená.');
    } catch (err) {
      showToast('Nepodarilo sa uložiť rez.', true);
      handleFirestoreError(err, OperationType.WRITE, itemPath);
    }
  });

  // Add location modal form
  document.getElementById('add-location-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = document.getElementById('new-location-input');
    const name = input.value.trim();
    if (!name) return;
    const user = await requireSignedIn();
    if (!user || !state.activeGarageId) return;
    const locPath = `garages/${state.activeGarageId}/locations`;
    try {
      if (!state.locations.some((l) => l.name === name)) {
        await addDoc(collection(db, 'garages', state.activeGarageId, 'locations'), {
          name,
          createdByUid: user.uid,
          createdAt: Date.now()
        });
      }
      input.value = '';
      showToast(`Miesto „${name}“ pridané.`);
      setTimeout(renderLocationsManager, 150);
    } catch (err) {
      showToast('Nepodarilo sa pridať miesto.', true);
      handleFirestoreError(err, OperationType.CREATE, locPath);
    }
  });

  // Export modal actions
  document.getElementById('btn-export-json').addEventListener('click', exportJson);
  document.getElementById('input-import-json').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) await importJsonBackup(file);
  });
  document.getElementById('btn-export-csv').addEventListener('click', exportCsv);
}

function printTable() {
  if (!state.user) {
    showToast('Pre tlač tabuľky sa najprv prihlás.', true);
    return;
  }
  const items = getFilteredItems();
  if (items.length === 0) {
    showToast('Nie sú žiadne položky na tlač.', true);
    return;
  }

  const garage = getActiveGarage();
  const garageName = garage ? garage.name : 'Garáž — Evidencia materiálu';
  const totalPieces = items.reduce((a, b) => a + (Number(b.qty) || 0), 0);
  const totalMeters = items.reduce(
    (a, b) => a + ((Number(b.lengthCm) || 0) * (Number(b.qty) || 0)) / 100,
    0
  );
  const printedAt = new Date().toLocaleString('sk-SK', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
  const metersLabel = `${totalMeters.toFixed(1).replace('.', ',')} m`;

  const rowsHtml = items
    .map((item) => {
      const cond = getConditionInfo(item.condition);
      return `<tr>
        <td><strong>${escapeHtml(item.title)}</strong><div class="sub">${escapeHtml(item.material)} · ${escapeHtml(getCategoryLabel(item.category))}</div></td>
        <td>${escapeHtml(cond.short)}</td>
        <td class="mono">${escapeHtml(formatCrossSection(item))}</td>
        <td class="mono">${escapeHtml(formatLength(item.lengthCm))}</td>
        <td class="mono bold">${item.qty} ks</td>
        <td>${escapeHtml(item.location)}${item.locationNote ? `<div class="sub">${escapeHtml(item.locationNote)}</div>` : ''}</td>
        <td>${item.notes ? escapeHtml(item.notes) : ''}</td>
      </tr>`;
    })
    .join('');

  const sheet = document.getElementById('print-sheet');
  if (!sheet) {
    window.print();
    return;
  }

  sheet.innerHTML = `
    <div class="print-table-header">
      <h2>${escapeHtml(garageName)}</h2>
      <div class="print-table-meta dim-num">
        Vytlačené: ${escapeHtml(printedAt)} · ${items.length} položiek · ${totalPieces} ks · Celková dĺžka: ${escapeHtml(metersLabel)}
      </div>
    </div>
    <table class="print-sheet-table">
      <thead>
        <tr>
          <th>Materiál / názov</th>
          <th>Stav</th>
          <th>Prierez</th>
          <th>Dĺžka</th>
          <th>Ks</th>
          <th>Miesto v garáži</th>
          <th>Poznámka</th>
        </tr>
      </thead>
      <tbody>${rowsHtml}</tbody>
    </table>
  `;

  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    window.removeEventListener('afterprint', cleanup);
    document.body.classList.remove('printing-table');
    sheet.innerHTML = '';
  };

  window.addEventListener('afterprint', cleanup);
  document.body.classList.add('printing-table');
  window.print();
}

if (!redirected) {
  populateStaticOptions();
  bindEvents();
  startAuthListener();
}
