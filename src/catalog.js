import {
  GARAGE_TEMPLATES,
  HEIGHT_PRESETS,
  LENGTH_PRESETS,
  MATERIAL_SUGGESTIONS,
  QTY_PRESETS,
  stripDiacritics,
  WIDTH_PRESETS
} from './schema.js?v=1.3.1';

export const CATALOG_SECTIONS = [
  { id: 'templates', label: 'Šablóny' },
  { id: 'materials', label: 'Materiály / dreviny' },
  { id: 'widths', label: 'Šírky (mm)' },
  { id: 'heights', label: 'Výšky / hr. (mm)' },
  { id: 'lengths', label: 'Dĺžky (cm)' },
  { id: 'qtys', label: 'Množstvá (ks)' }
];

export function makeBuiltinTemplateId(category, idx) {
  return `builtin_${category}_${idx}`;
}

export function getDefaultList(sectionKey) {
  switch (sectionKey) {
    case 'materials':
      return [...MATERIAL_SUGGESTIONS];
    case 'widths':
      return WIDTH_PRESETS.map(String);
    case 'heights':
      return HEIGHT_PRESETS.map(String);
    case 'lengths':
      return LENGTH_PRESETS.map(String);
    case 'qtys':
      return QTY_PRESETS.map(String);
    default:
      return [];
  }
}

export function getListSectionMeta(sectionKey) {
  const map = {
    materials: { label: 'Materiály / dreviny', placeholder: 'napr. Čerešňa, Buk, Hliník' },
    widths: { label: 'Typické šírky / Ø (mm)', placeholder: 'napr. 75, 140, 250' },
    heights: { label: 'Typické výšky / hrúbky (mm)', placeholder: 'napr. 15, 22, 45' },
    lengths: { label: 'Typické dĺžky (cm)', placeholder: 'napr. 180, 260, 350' },
    qtys: { label: 'Množstvá (ks)', placeholder: 'napr. 6, 8, 12' }
  };
  return map[sectionKey] || { label: sectionKey, placeholder: 'Nová položka…' };
}

export function mergeCatalogTemplates(category, catalogDocs = []) {
  const overrides = new Map();
  const customs = [];

  for (const d of catalogDocs) {
    if (d.type !== 'template' || d.category !== category) continue;
    if (String(d.id).startsWith('builtin_')) {
      overrides.set(d.id, d);
    } else if (!d.deleted) {
      customs.push({ ...d, isBuiltin: false });
    }
  }

  const builtins = (GARAGE_TEMPLATES[category] || [])
    .map((tpl, idx) => {
      const id = makeBuiltinTemplateId(category, idx);
      const ov = overrides.get(id);
      if (ov?.deleted) return null;
      if (ov) {
        return {
          ...tpl,
          ...ov,
          id,
          category,
          isBuiltin: true,
          isOverridden: true,
          sortOrder: ov.sortOrder ?? idx
        };
      }
      return {
        ...tpl,
        id,
        category,
        photo: '',
        isBuiltin: true,
        isOverridden: false,
        sortOrder: idx
      };
    })
    .filter(Boolean);

  customs.sort((a, b) => (a.sortOrder ?? 999) - (b.sortOrder ?? 999));
  return [...builtins, ...customs];
}

export function getMergedList(sectionKey, catalogDocs = []) {
  const docId = `list_${sectionKey}`;
  const found = catalogDocs.find((d) => d.id === docId && d.type === 'list' && d.section === sectionKey);
  if (found && Array.isArray(found.values)) {
    return {
      values: found.values.map((v) => String(v).trim()).filter(Boolean),
      isOverridden: true
    };
  }
  return {
    values: getDefaultList(sectionKey),
    isOverridden: false
  };
}

export function findMatchingTemplateForMaterial(item, templatesWithPhotos = []) {
  if (!item || !Array.isArray(templatesWithPhotos) || templatesWithPhotos.length === 0) return null;
  const candidates = templatesWithPhotos.filter((t) => t.category === item.category && t.photo);
  if (candidates.length === 0) return null;

  const itemMat = stripDiacritics(item.material || '');
  const itemTitle = stripDiacritics(item.title || '');

  let best = null;
  let bestScore = 0;

  for (const tpl of candidates) {
    let score = 0;
    if (tpl.shape && item.shape === tpl.shape) score += 4;
    const tplMat = stripDiacritics(tpl.material || '');
    if (tplMat && itemMat && itemMat === tplMat) score += 3;
    const tplLabel = stripDiacritics(tpl.label || '');
    if (tplLabel && tplLabel.length >= 3 && itemTitle.includes(tplLabel)) score += 3;
    if (tpl.widthMm && Number(item.widthMm) === Number(tpl.widthMm)) score += 2;
    if (tpl.heightMm && Number(item.heightMm) === Number(tpl.heightMm)) score += 2;
    if (tpl.condition && item.condition === tpl.condition) score += 1;

    if (score > bestScore) {
      bestScore = score;
      best = tpl;
    }
  }

  if (!best) return null;
  if (bestScore >= 4 || (candidates.length === 1 && bestScore >= 2)) return best;
  return null;
}
