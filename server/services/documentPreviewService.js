/**
 * Document preview: a PDF is streamed inline (the browser shows it, with page navigation);
 * Word and text documents are returned as their extracted text, which the preview pane shows
 * with search. Callers check access first.
 */

const fs = require('fs');
const path = require('path');

const MAX_TEXT_CHARS = 400000;

const isPdf = (filename) => path.extname(String(filename || '')).toLowerCase() === '.pdf';

/**
 * Send a preview of an uploaded document. `extractedText` is the stored text (used for non-PDF
 * files); `extract(filePath, filename)` is called when there is none. Responds 404 when the
 * document is gone.
 */
async function sendDocumentPreview(res, { filePath, filename, extractedText = null, extract = null }) {
  const name = path.basename(String(filename || 'document'));
  const exists = Boolean(filePath) && fs.existsSync(filePath);

  if (isPdf(name)) {
    if (!exists) return res.status(404).json({ error: 'The uploaded document is no longer on the server.' });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${name.replace(/"/g, '')}"`);
    res.setHeader('Cache-Control', 'private, no-store');
    const stream = fs.createReadStream(filePath);
    stream.on('error', (error) => {
      console.error('Document preview stream error:', error.message);
      if (!res.headersSent) res.status(500).json({ error: 'Failed to read the document' });
      else res.end();
    });
    return stream.pipe(res);
  }

  let text = typeof extractedText === 'string' ? extractedText : '';
  if (!text.trim() && exists && extract) {
    try {
      text = String(await extract(filePath, name) || '');
    } catch (error) {
      console.warn('Document preview text extraction failed:', error.message);
    }
  }
  if (!text.trim()) {
    return res.status(exists ? 422 : 404).json({
      error: exists ? 'No text could be read from this document to preview.' : 'The uploaded document is no longer on the server.'
    });
  }
  res.setHeader('Cache-Control', 'private, no-store');
  return res.json({
    kind: 'text',
    filename: name,
    text: text.length > MAX_TEXT_CHARS ? text.slice(0, MAX_TEXT_CHARS) : text,
    truncated: text.length > MAX_TEXT_CHARS
  });
}

module.exports = { sendDocumentPreview, isPdf, MAX_TEXT_CHARS };
