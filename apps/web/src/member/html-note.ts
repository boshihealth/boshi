/*
 * Visit notes from a portal are often web pages. They are shown as they were made, in a locked
 * frame (see HtmlNote.tsx). They come from outside, so nothing in one may run, or load anything:
 * a page that could would act as the signed-in parent, or tell another website it was read.
 */

/** Holds even if the web server's own policy is missing: only what is inside the note is shown. */
const POLICY =
  "default-src 'none'; img-src data:; media-src data:; font-src data:; style-src 'unsafe-inline'; form-action 'none'";

/** Only fills in what the note leaves open: `:where` loses to any style of the note's own. */
const DEFAULTS = `:where(html){font:16px/1.5 system-ui,sans-serif;background:#fff;color:#000}
:where(img){max-width:100%}`;

export interface FramedNote {
  html: string;
  /** Pictures the note only links to, which are not in the file and so can't be shown. */
  missingPictures: number;
}

/** A portal's web page, ready for the locked frame. */
export function frameNote(html: string): FramedNote {
  // DOMParser runs no scripts and loads nothing.
  const page = new DOMParser().parseFromString(html, 'text/html');
  // Links to websites open in a tab of their own, which can't reach back to Boshi. Any other link
  // (to a place on the portal, or one that runs code) leads nowhere from here.
  page.querySelectorAll('base, meta[http-equiv]').forEach((el) => {
    el.remove();
  });
  page.querySelectorAll('a, area').forEach((el) => {
    const href = el.getAttribute('href')?.trim() ?? '';
    for (const { name } of Array.from(el.attributes)) {
      if (name.endsWith('href') || name === 'target' || name === 'ping') {
        el.removeAttribute(name);
      }
    }
    if (/^https?:\/\//i.test(href)) {
      el.setAttribute('href', href);
      el.setAttribute('target', '_blank');
      el.setAttribute('rel', 'noopener noreferrer');
    }
  });
  const missingPictures = Array.from(page.querySelectorAll('img')).filter((img) => {
    const src = img.getAttribute('src')?.trim();
    return src && !/^data:/i.test(src);
  }).length;

  const style = page.createElement('style');
  style.textContent = DEFAULTS;
  const policy = page.createElement('meta');
  policy.setAttribute('http-equiv', 'Content-Security-Policy');
  policy.setAttribute('content', POLICY);
  page.head.prepend(policy, style);
  const doctype = page.compatMode === 'CSS1Compat' ? '<!DOCTYPE html>' : '';
  return { html: doctype + page.documentElement.outerHTML, missingPictures };
}
