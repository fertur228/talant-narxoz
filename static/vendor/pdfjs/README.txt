Mozilla PDF.js — browser distribution from pdfjs-dist 6.5.438
https://github.com/mozilla/pdf.js

The files under 6.5.438 are unchanged copies from the npm release pinned in
edge-site/package-lock.json. pdf.min.mjs and pdf.worker.min.mjs come from build/.
The cmap, font, image decoder and ICC data keep their upstream license files.
The versioned directory lets Django serve these assets without a Node runtime;
Cloudflare Pages uses the same assets. The resume reader loads them on demand.
