// The address names the tab, the view, the search and the open item, so that reloading and links work.
const PAGES = ['people', 'interactions', 'duplicates', 'settings', 'admin'];
let listener = () => {};

export const onRoute = (render) => { listener = render; };

export function route() {
  const url = new URL(location.href);
  const segment = url.pathname.split('/')[1];
  return { page: PAGES.includes(segment) ? segment : 'people', params: url.searchParams };
}

export function href(page, params = {}) {
  const query = new URLSearchParams(Object.entries(params).filter(([, value]) => value));
  return `/${page}${query.size ? `?${query}` : ''}`;
}

export function navigate(url, { replace = false } = {}) {
  history[replace ? 'replaceState' : 'pushState'](null, '', url);
  listener();
}

/** Changes one part of the address, without rendering. */
export function setParam(name, value) {
  const url = new URL(location.href);
  if (value) url.searchParams.set(name, value);
  else url.searchParams.delete(name);
  history.replaceState(null, '', url);
}
