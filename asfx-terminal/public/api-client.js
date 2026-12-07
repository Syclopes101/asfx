const configuredBase = document.querySelector('meta[name="asfx-api-base"]')?.content.trim();
const apiBase = configuredBase ? configuredBase.replace(/\/+$/, '') : '';

// Same-origin by default; a future native shell can set the API origin in HTML config.
export function apiUrl(path) {
  const normalized = path.startsWith('/') ? path : `/${path}`;
  if (!normalized.startsWith('/api/')) throw new TypeError('ASFX API paths must start with /api/.');
  return apiBase ? new URL(normalized, apiBase).href : normalized;
}
