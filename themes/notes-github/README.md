# notes-github

Layout overrides that turn the github-style theme into a notes site:
topic tabs, a GitHub-like file browser for folders, path headers on notes,
topics as pinned repositories on the home page. Use with:

    theme = ["notes-github", "github-style"]

## PDF versions

Every page with text of its own also gets `print.html` (output format
`print`, layout `layouts/_partials/print-page.html` + `static/css/print-latex.css`):
a LaTeX-style article in Latin Modern with title, author, date and abstract.
`deploy.sh` turns those into `<page>/<name>.pdf` with `pdf/make_pdfs.mjs`
(headless Chrome; "© author · date" at the top of every page). Which pages
get a PDF and what it is called: `layouts/_partials/pdf-file.html` (the PDF
button, `pdf-button.html`, and the site index use the same rule).
Preview the layout with `hugo server` at `<page>/print.html`.

## Search suggestions

`static/js/search-suggest.js` shows the best matches while you type in the
search box (↑/↓, Enter, Esc; `/` jumps to the box). It shares the index that
`search.js` loads (`index.json`, every page with text of its own).

## Encrypt-to-me tool

A note with `pgp_encrypt: true` loads `static/js/pgp-encrypt.js` with
OpenPGP.js 6.3.0 (`static/js/vendor/`, the official npm build, LGPL-3.0, see
openpgp-LICENSE.txt) and turns `<div class="pgp-encrypt" data-key=…
data-fingerprint=… data-email=…>` into a form that encrypts a message or files
to that key in the visitor's browser. Used on the contact page.
