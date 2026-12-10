// «Accesibilidad» in Ajustes: text size, contrast and movement. Kept on this device and written as
// attributes of <html>, which styles/_accessibility.scss reads. index.html sets the same attributes
// before the first paint.

export const ACCESSIBILITY_KEY = 'margube-accessibility';

export const TEXT_SIZES = [
  { value: 'normal', label: 'Normal' },
  { value: 'large', label: 'Grande' },
  { value: 'xlarge', label: 'Muy grande' },
];

export const ACCESSIBILITY_DEFAULTS = { textSize: 'normal', contrast: false, reduceMotion: false };

export function normalizeAccessibility(value) {
  return {
    textSize: TEXT_SIZES.some((size) => size.value === value?.textSize) ? value.textSize : 'normal',
    contrast: value?.contrast === true,
    reduceMotion: value?.reduceMotion === true,
  };
}

export function readAccessibility() {
  try { return normalizeAccessibility(JSON.parse(localStorage.getItem(ACCESSIBILITY_KEY) || 'null')); }
  catch { return { ...ACCESSIBILITY_DEFAULTS }; }
}

export function applyAccessibility({ textSize, contrast, reduceMotion }) {
  const { dataset } = document.documentElement;
  if (textSize === 'normal') delete dataset.textSize; else dataset.textSize = textSize;
  if (contrast) dataset.contrast = 'more'; else delete dataset.contrast;
  if (reduceMotion) dataset.motion = 'reduce'; else delete dataset.motion;
}

export function saveAccessibility(prefs) {
  try { localStorage.setItem(ACCESSIBILITY_KEY, JSON.stringify(prefs)); } catch { /* private mode: only for this visit */ }
}
