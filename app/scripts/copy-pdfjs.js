// Copies PDF.js (pdfjs-dist, legacy build for older mobile browsers) into public/pdfjs, so the
// web app can load it at runtime. FourScan Web uses it to show PDFs where the browser has no
// built-in PDF viewer (for example Chrome on Android). Runs after `npm install`.
const fs = require('fs');
const path = require('path');

const from = path.join(path.dirname(require.resolve('pdfjs-dist/package.json')), 'legacy', 'build');
const to = path.join(__dirname, '..', 'public', 'pdfjs');
fs.mkdirSync(to, { recursive: true });
for (const name of ['pdf.min.mjs', 'pdf.worker.min.mjs']) {
  fs.copyFileSync(path.join(from, name), path.join(to, name));
}
console.log('PDF.js copied to public/pdfjs');
