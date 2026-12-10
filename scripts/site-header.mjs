import { readFileSync } from 'node:fs';

const template = new URL('./site-header.html', import.meta.url);
const marker = '  <!-- site-header -->';

export function renderSiteHeader(markup, urlPath) {
  if (!markup.includes(marker)) return markup;
  const currentLink = `href="${urlPath}"`;
  const header = readFileSync(template, 'utf8').trimEnd()
    .replace(currentLink, `${currentLink} aria-current="page"`);
  return markup.replace(marker, header.replace(/^/gm, '  '));
}
