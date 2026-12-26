# website

Boshi's public pages: home, privacy and terms. Plain HTML and CSS, with no build step, scripts or outside files. They are served at <https://boshihealth.com> by GitHub Pages: `.github/workflows/website.yml` publishes them after each push to `main` that changes this folder.

When you change `privacy.html` or `terms.html`, update its "Last updated" date.

Keep `privacy.html` true: update it in the same change as anything that alters what Boshi stores, sends or deletes. Usage data in particular must be described there before Boshi sends any.
