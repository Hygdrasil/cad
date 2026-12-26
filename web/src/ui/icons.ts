/** Inline SVG icons (no emoji / font dependence, crisp on phones). Constants only, safe for innerHTML. */
const svg = (d: string) =>
  `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;

const badge = (inner: string) =>
  `<svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`;

/** run-status badges for the file tree: filled circle + white glyph, readable on any font setup */
export const STATUS_ICONS = {
  ok: badge('<circle cx="8" cy="8" r="8" fill="#3fae6f" stroke="none"/><path d="M4.5 8.3l2.4 2.4 4.6-5" stroke="#fff"/>'),
  failed: badge('<circle cx="8" cy="8" r="8" fill="#e5484d" stroke="none"/><path d="M5.2 5.2l5.6 5.6M10.8 5.2l-5.6 5.6" stroke="#fff"/>'),
  empty: badge('<circle cx="8" cy="8" r="8" fill="#d9a441" stroke="none"/><path d="M4.8 8h6.4" stroke="#fff"/>'),
} as const;

export const ICONS = {
  plus: svg('<path d="M12 5v14M5 12h14"/>'),
  copy: svg('<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h9"/>'),
  rename: svg('<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/>'),
  trash: svg('<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>'),
} as const;

export type IconName = keyof typeof ICONS;

/** put an icon into a button, keeping the tooltip as the accessible name */
export function setIcon(btn: HTMLElement, name: IconName) {
  btn.innerHTML = ICONS[name];
  btn.setAttribute("aria-label", btn.title);
}
