export const CATEGORIES = [
  { id: 'hranoly', label: 'Hranoly' },
  { id: 'dosky', label: 'Dosky a fošne' },
  { id: 'profily', label: 'Profily' },
  { id: 'platne', label: 'Platne (OSB/Preglejka)' },
  { id: 'gulatina', label: 'Guľatina a tyče' },
  { id: 'ostatne', label: 'Ostatné' }
];

export const CONDITIONS = [
  { id: 'unused', label: 'Nepoužité (nové)', short: 'Nepoužité' },
  { id: 'used', label: 'Použité / demontované', short: 'Použité' },
  { id: 'offcut', label: 'Odrezok', short: 'Odrezok' },
  { id: 'treated', label: 'Ošetrené / natreté', short: 'Ošetrené' }
];

export const SHAPES = [
  { id: 'square_beam', label: 'Štvorcový hranol', short: 'Štvorec', hasHeight: true, hasWall: false, wLabel: 'Šírka (mm)', hLabel: 'Výška (mm)' },
  { id: 'rect_beam', label: 'Obdĺžnikový hranol', short: 'Obdĺžnik', hasHeight: true, hasWall: false, wLabel: 'Šírka (mm)', hLabel: 'Výška (mm)' },
  { id: 'board', label: 'Doska / Fošňa', short: 'Doska', hasHeight: true, hasWall: false, wLabel: 'Šírka (mm)', hLabel: 'Hrúbka (mm)' },
  { id: 'sheet', label: 'Platňa / Tabuľa', short: 'Platňa', hasHeight: true, hasWall: false, wLabel: 'Šírka (mm)', hLabel: 'Hrúbka (mm)' },
  { id: 'l_profile', label: 'L-profil', short: 'L-profil', hasHeight: true, hasWall: true, wLabel: 'Rameno A (mm)', hLabel: 'Rameno B (mm)' },
  { id: 'u_profile', label: 'U-profil', short: 'U-profil', hasHeight: true, hasWall: true, wLabel: 'Šírka (mm)', hLabel: 'Výška (mm)' },
  { id: 'hollow_box', label: 'Jäkl / Dutý profil', short: 'Jäkl', hasHeight: true, hasWall: true, wLabel: 'Šírka (mm)', hLabel: 'Výška (mm)' },
  { id: 't_profile', label: 'T-profil', short: 'T-profil', hasHeight: true, hasWall: true, wLabel: 'Šírka (mm)', hLabel: 'Výška (mm)' },
  { id: 'round', label: 'Guľatina / Rúrka', short: 'Kruh / Ø', hasHeight: false, hasWall: true, wLabel: 'Priemer Ø (mm)', hLabel: '' },
  { id: 'other', label: 'Iný tvar', short: 'Iný', hasHeight: true, hasWall: false, wLabel: 'Šírka (mm)', hLabel: 'Hrúbka (mm)' }
];

export const MATERIAL_SUGGESTIONS = [
  'Smrek', 'Borovica', 'Dub', 'Buk', 'Smrekovec', 'Jaseň', 'Agát',
  'OSB 3', 'Preglejka breza', 'MDF', 'Drevotrieska',
  'Oceľ', 'Oceľ pozink', 'Hliník', 'Nerez', 'PVC / Plast'
];

export const DEFAULT_LOCATIONS = [
  'Pod stropom na nosníkoch',
  'Regál vľavo – horná polica',
  'Regál vľavo – spodná polica',
  'Zadná stena pri ponku',
  'Pod pracovným stolom',
  'Roh pri bráne',
  'Vonkajší prístrešok'
];

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function formatNum(n) {
  if (n === null || n === undefined || n === '' || Number.isNaN(Number(n))) return '';
  const num = Number(n);
  return Number.isInteger(num) ? String(num) : String(num).replace('.', ',');
}

export function formatCrossSection(item) {
  const w = formatNum(item.widthMm);
  const h = formatNum(item.heightMm);
  const wall = formatNum(item.wallMm);
  if (item.shape === 'round') {
    return wall ? `Ø ${w} × ${wall} mm` : `Ø ${w} mm`;
  }
  let base = h ? `${w} × ${h} mm` : `${w} mm`;
  if (wall) base += ` (st. ${wall} mm)`;
  return base;
}

export function formatLength(cm) {
  const val = Number(cm) || 0;
  if (val >= 100) {
    const m = (val / 100).toFixed(2).replace('.', ',').replace(/,00$/, '');
    return `${formatNum(val)} cm (${m} m)`;
  }
  return `${formatNum(val)} cm`;
}

export function getCategoryLabel(id) {
  return (CATEGORIES.find((c) => c.id === id) || { label: 'Ostatné' }).label;
}

export function getConditionInfo(id) {
  return CONDITIONS.find((c) => c.id === id) || CONDITIONS[0];
}

export function getShapeInfo(id) {
  return SHAPES.find((s) => s.id === id) || SHAPES[0];
}

export function shapeSvg(shapeId, size = 34) {
  const s = `width="${size}" height="${size}" viewBox="0 0 40 40" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"`;
  switch (shapeId) {
    case 'square_beam':
      return `<svg ${s}><rect x="9" y="9" width="22" height="22" rx="1.5" fill="currentColor" fill-opacity="0.14"/><line x1="9" y1="9" x2="31" y2="31" stroke-opacity="0.35"/><line x1="31" y1="9" x2="9" y2="31" stroke-opacity="0.35"/></svg>`;
    case 'rect_beam':
      return `<svg ${s}><rect x="6" y="11" width="28" height="18" rx="1.5" fill="currentColor" fill-opacity="0.14"/><line x1="6" y1="11" x2="34" y2="29" stroke-opacity="0.35"/></svg>`;
    case 'board':
      return `<svg ${s}><rect x="4" y="15" width="32" height="10" rx="1.5" fill="currentColor" fill-opacity="0.16"/><path d="M9 20c4-1.5 8 1.5 12 0s7-1.5 10 0" stroke-opacity="0.45"/></svg>`;
    case 'sheet':
      return `<svg ${s}><rect x="5" y="7" width="30" height="26" rx="1.5" fill="currentColor" fill-opacity="0.12"/><line x1="5" y1="14" x2="35" y2="14" stroke-opacity="0.3"/><line x1="5" y1="26" x2="35" y2="26" stroke-opacity="0.3"/></svg>`;
    case 'l_profile':
      return `<svg ${s}><path d="M10 7v23h23v-6H16V7h-6z" fill="currentColor" fill-opacity="0.18"/></svg>`;
    case 'u_profile':
      return `<svg ${s}><path d="M8 9h6v16h12V9h6v22H8V9z" fill="currentColor" fill-opacity="0.18"/></svg>`;
    case 'hollow_box':
      return `<svg ${s}><rect x="8" y="8" width="24" height="24" rx="1.5" fill="currentColor" fill-opacity="0.16"/><rect x="14" y="14" width="12" height="12" rx="0.5" fill="var(--surface)"/></svg>`;
    case 't_profile':
      return `<svg ${s}><path d="M7 9h26v6H23v16h-6V15H7V9z" fill="currentColor" fill-opacity="0.18"/></svg>`;
    case 'round':
      return `<svg ${s}><circle cx="20" cy="20" r="12" fill="currentColor" fill-opacity="0.14"/><circle cx="20" cy="20" r="5" stroke-opacity="0.45"/></svg>`;
    default:
      return `<svg ${s}><polygon points="20,6 33,14 29,32 11,32 7,14" fill="currentColor" fill-opacity="0.14"/></svg>`;
  }
}

export function technicalPreviewHtml(item) {
  const shape = getShapeInfo(item.shape);
  return `
    <div class="tech-preview">
      <div class="tech-preview-icon">${shapeSvg(item.shape, 50)}</div>
      <div class="tech-preview-dim dim-num">${escapeHtml(formatCrossSection(item))}</div>
      <div class="tech-preview-len dim-num">dĺžka ${escapeHtml(formatLength(item.lengthCm))} · ${escapeHtml(shape.short)}</div>
    </div>
  `;
}

export function compressPhotoForFirestore(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Chyba pri čítaní súboru'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Neplatný obrázok'));
      img.onload = () => {
        const MAX_SIDE = 900;
        let { width, height } = img;
        if (width > MAX_SIDE || height > MAX_SIDE) {
          if (width >= height) {
            height = Math.round((height * MAX_SIDE) / width);
            width = MAX_SIDE;
          } else {
            width = Math.round((width * MAX_SIDE) / height);
            height = MAX_SIDE;
          }
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, width, height);

        let quality = 0.74;
        let dataUrl = canvas.toDataURL('image/webp', quality);
        let mime = 'image/webp';
        if (!dataUrl.startsWith('data:image/webp')) {
          mime = 'image/jpeg';
          quality = 0.72;
          dataUrl = canvas.toDataURL(mime, quality);
        }
        while (dataUrl.length > 220000 && quality > 0.35) {
          quality -= 0.1;
          dataUrl = canvas.toDataURL(mime, quality);
        }
        if (dataUrl.length > 235000) {
          reject(new Error('Fotka je príliš veľká aj po zmenšení.'));
          return;
        }
        resolve(dataUrl);
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}
