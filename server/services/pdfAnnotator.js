const fs = require('fs');
const {
  PDFDocument, PDFName, PDFArray, PDFHexString, PDFNumber, PDFString,
  pushGraphicsState, popGraphicsState, setGraphicsState, setFillingRgbColor, rectangle, fill
} = require('pdf-lib');

/*
 * PDF annotation: comments become real PDF annotations that any viewer shows and that can be
 * replied to, moved or deleted, like comments made in Acrobat:
 * - a comment whose words are found in the document is a highlight over those words (across
 *   lines if needed) carrying the comment, the reviewer as author and a label as subject;
 * - a comment that refers to no particular words (e.g. overall feedback on a criterion) is a
 *   sticky note in the right margin, from the first page on.
 * Nothing is drawn into the page content, so the original document is unchanged underneath.
 */

async function getPdfJs() {
  const mod = await import('pdfjs-dist/legacy/build/pdf.mjs');
  return mod;
}

const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Whitespace-, case- and quote-style-tolerant pattern for a phrase.
function phrasePattern(phrase) {
  const tokens = String(phrase || '').trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return null;
  return tokens
    .map((token) => escapeRegExp(token).replace(/['‘’]/g, "['‘’]").replace(/["“”]/g, '["“”]').replace(/[-–—]/g, '[-–—]'))
    .join('\\s*');
}

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

function normalizePhrase(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Where phrases are in a PDF. Returns [{ pageIndex, phrase, quads: [{ x1, y1, x2, y2 }] }], one
 * box per line the phrase covers, in PDF page coordinates (origin bottom-left, as pdf.js gives
 * them and as annotations use them: no flipping).
 */
async function locatePhrases(pdfPath, anchorPhrases, maxMatchesPerPhrase = 1) {
  const phrases = Array.from(new Set((anchorPhrases || []).filter((p) => typeof p === 'string' && p.trim().length >= 8)));
  if (!phrases.length) return [];
  const pdfjsLib = await getPdfJs();
  const pdfData = new Uint8Array(fs.readFileSync(pdfPath));
  const pdf = await pdfjsLib.getDocument({ data: pdfData, useSystemFonts: true, isEvalSupported: false, verbosity: 0 /* no font warnings in the logs */ }).promise;
  const results = [];
  try {
    for (let pageIndex = 1; pageIndex <= pdf.numPages; pageIndex++) {
      const page = await pdf.getPage(pageIndex);
      const textContent = await page.getTextContent();
      const items = textContent.items.filter((it) => typeof it.str === 'string');
      // Items joined with spaces; phrases are matched token by token so they may span lines.
      const starts = [];
      let joined = '';
      for (const item of items) {
        starts.push(joined.length);
        joined += `${item.str} `;
      }
      for (const phrase of phrases) {
        const pattern = phrasePattern(phrase);
        if (!pattern) continue;
        const regex = new RegExp(pattern, 'gi');
        let found = 0;
        let match;
        while (found < maxMatchesPerPhrase && (match = regex.exec(joined)) !== null) {
          found += 1;
          const quads = quadsForRange(items, starts, match.index, match.index + match[0].length);
          if (quads.length) results.push({ pageIndex: pageIndex - 1, phrase, quads });
        }
      }
      page.cleanup();
    }
  } finally {
    await pdf.destroy().catch(() => {});
  }
  return results;
}

// The boxes covering characters [from, to) of the joined text: part of each item it touches,
// merged per line.
function quadsForRange(items, starts, from, to) {
  const boxes = [];
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const itemStart = starts[i];
    const itemEnd = itemStart + item.str.length;
    if (itemEnd <= from || itemStart >= to || !item.str.length) continue;
    const [a, b, c, d, tx, ty] = item.transform || [1, 0, 0, 1, 0, 0];
    const fontHeight = Math.hypot(c, d) || item.height || 10;
    const width = item.width || fontHeight * 0.5 * item.str.length;
    // Upright text: the covered characters only. Rotated text: the whole item.
    const upright = Math.abs(b) < 0.01 && Math.abs(c) < 0.01 && a > 0;
    const s = upright ? Math.max(0, from - itemStart) / item.str.length : 0;
    const e = upright ? Math.min(item.str.length, to - itemStart) / item.str.length : 1;
    // Character positions inside an item are estimated, so a partly covered item gets a little slack.
    const slack = e < 1 || s > 0 ? fontHeight * 0.3 : 0;
    const box = {
      x1: tx + width * s - (s > 0 ? slack : 0),
      x2: tx + width * e + (e < 1 ? slack : 0),
      y1: ty - fontHeight * 0.22,
      y2: ty + fontHeight * 0.9
    };
    const last = boxes[boxes.length - 1];
    if (last && Math.abs(last.y1 - box.y1) < fontHeight * 0.4 && box.x1 - last.x2 < fontHeight * 2) {
      last.x1 = Math.min(last.x1, box.x1);
      last.x2 = Math.max(last.x2, box.x2);
      last.y1 = Math.min(last.y1, box.y1);
      last.y2 = Math.max(last.y2, box.y2);
    } else {
      boxes.push(box);
    }
  }
  return boxes.filter((q) => q.x2 - q.x1 > 0.5);
}

// Kept for callers that want one position per match (first box).
async function extractAnchorsWithPositions(pdfPath, anchorPhrases, maxMatchesPerPhrase = 3) {
  const located = await locatePhrases(pdfPath, anchorPhrases, maxMatchesPerPhrase);
  return located.map(({ pageIndex, phrase, quads }) => ({
    pageIndex, phrase, x: quads[0].x1, y: quads[0].y1, w: quads[0].x2 - quads[0].x1, h: quads[0].y2 - quads[0].y1, quads
  }));
}

const HIGHLIGHT = [1, 0.84, 0.2];
const NOTE = [1, 0.75, 0.1];
const DEFAULT_AUTHOR = 'Reviewer';

// PDF dates look like D:20261208143000Z.
const pdfDate = (date = new Date()) => `D:${date.toISOString().replace(/[-:T]/g, '').slice(0, 14)}Z`;
// Unicode-safe text (literal strings would garble quotes, dashes and accents).
const pdfText = (value) => PDFHexString.fromText(String(value || ''));

function splitNote(note, index) {
  const text = String(note || '').trim().slice(0, 4000);
  const colon = text.indexOf(':');
  const subject = colon > 0 && colon <= 80 ? text.slice(0, colon).trim() : `Comment ${index + 1}`;
  return { text, subject };
}

function commonFields(context, { text, subject, author, color, index, now }) {
  return {
    Type: 'Annot',
    Contents: pdfText(text),
    T: pdfText(author),
    Subj: pdfText(subject),
    M: PDFString.of(now),
    CreationDate: PDFString.of(now),
    NM: PDFString.of(`acex-${Date.now().toString(36)}-${index}`),
    F: 4, // print
    C: color
  };
}

// A highlight over the boxes, drawn by its own appearance (multiply blend, so text stays legible).
function addHighlight(pdfDoc, page, quads, fields) {
  const context = pdfDoc.context;
  const pad = 1;
  const rect = [
    Math.min(...quads.map((q) => q.x1)) - pad,
    Math.min(...quads.map((q) => q.y1)) - pad,
    Math.max(...quads.map((q) => q.x2)) + pad,
    Math.max(...quads.map((q) => q.y2)) + pad
  ];
  const quadPoints = quads.flatMap((q) => [q.x1, q.y2, q.x2, q.y2, q.x1, q.y1, q.x2, q.y1]);
  const appearance = context.formXObject([
    pushGraphicsState(),
    setGraphicsState('GS0'),
    setFillingRgbColor(...HIGHLIGHT),
    ...quads.flatMap((q) => [rectangle(q.x1, q.y1, q.x2 - q.x1, q.y2 - q.y1), fill()]),
    popGraphicsState()
  ], {
    BBox: rect,
    Resources: { ExtGState: { GS0: { Type: 'ExtGState', BM: 'Multiply', ca: 0.55, CA: 0.55 } } }
  });
  const annotation = context.obj({
    ...fields,
    Subtype: 'Highlight',
    Rect: rect,
    QuadPoints: quadPoints,
    CA: 1,
    AP: { N: context.register(appearance) }
  });
  return attach(pdfDoc, page, annotation, rect);
}

// A sticky note (the viewer draws its icon).
function addNote(pdfDoc, page, x, y, fields) {
  const rect = [x, y - 18, x + 18, y];
  const annotation = pdfDoc.context.obj({ ...fields, Subtype: 'Text', Name: 'Comment', Open: false, Rect: rect });
  return attach(pdfDoc, page, annotation, rect);
}

// Add an annotation (and its pop-up, where the comment opens) to the page.
function attach(pdfDoc, page, annotation, rect) {
  const context = pdfDoc.context;
  const ref = context.register(annotation);
  const box = page.getCropBox();
  const popupWidth = 220;
  const popupRect = [
    clamp(rect[2] + 6, box.x, box.x + box.width - popupWidth),
    clamp(rect[3] - 120, box.y, box.y + box.height - 120),
    0, 0
  ];
  popupRect[2] = popupRect[0] + popupWidth;
  popupRect[3] = popupRect[1] + 120;
  const popupRef = context.register(context.obj({ Type: 'Annot', Subtype: 'Popup', Rect: popupRect, Open: false, Parent: ref, F: 28 }));
  annotation.set(PDFName.of('Popup'), popupRef);
  annotation.set(PDFName.of('P'), page.ref);
  let annots = page.node.lookup(PDFName.of('Annots'));
  if (!(annots instanceof PDFArray)) {
    annots = context.obj([]);
    page.node.set(PDFName.of('Annots'), annots);
  }
  annots.push(ref);
  annots.push(popupRef);
  return ref;
}

/**
 * Write a copy of the PDF with the issues as annotations. Each issue is
 * { anchorPhrases: [words from the document], note: 'Label: comment' }.
 * options.author is the reviewer name shown on every annotation.
 * Returns { highlights, notes }.
 */
async function annotatePdfWithIssues(inputPath, outputPath, issues, options = {}) {
  const author = String(options.author || '').trim().slice(0, 120) || DEFAULT_AUTHOR;
  const list = (issues || []).filter((issue) => String(issue?.note || '').trim());
  const pdfDoc = await PDFDocument.load(fs.readFileSync(inputPath), { updateMetadata: false });
  const pages = pdfDoc.getPages();

  const phrases = list.flatMap((issue) => (issue.anchorPhrases || []).filter((p) => typeof p === 'string' && p.length >= 8 && p.length <= 160));
  let located = [];
  try {
    located = await locatePhrases(inputPath, phrases, 1);
  } catch (error) {
    console.warn('Finding comment positions in the PDF failed; all comments become margin notes:', error.message);
  }
  const byPhrase = new Map();
  for (const hit of located) {
    const key = normalizePhrase(hit.phrase);
    if (!byPhrase.has(key)) byPhrase.set(key, hit);
  }

  const now = pdfDate();
  let highlights = 0;
  const unplaced = [];
  list.forEach((issue, index) => {
    const { text, subject } = splitNote(issue.note, index);
    const hit = (issue.anchorPhrases || []).map((p) => byPhrase.get(normalizePhrase(p))).find(Boolean);
    if (!hit || !pages[hit.pageIndex]) {
      unplaced.push({ text, subject, index });
      return;
    }
    addHighlight(pdfDoc, pages[hit.pageIndex], hit.quads, commonFields(pdfDoc.context, { text, subject, author, color: HIGHLIGHT, index, now }));
    highlights += 1;
  });

  // Margin notes, top to bottom, continuing on the next pages.
  let pageIndex = 0;
  let slot = 0;
  for (const { text, subject, index } of unplaced) {
    let page = pages[pageIndex];
    let box = page.getCropBox();
    let y = box.y + box.height - 30 - slot * 24;
    if (y < box.y + 30 && pageIndex < pages.length - 1) {
      pageIndex += 1;
      slot = 0;
      page = pages[pageIndex];
      box = page.getCropBox();
      y = box.y + box.height - 30;
    }
    addNote(pdfDoc, page, box.x + box.width - 26, Math.max(y, box.y + 20), commonFields(pdfDoc.context, { text, subject, author, color: NOTE, index, now }));
    slot += 1;
  }

  fs.writeFileSync(outputPath, await pdfDoc.save());
  console.log(`PDF annotated: ${highlights} highlighted comment(s), ${unplaced.length} margin note(s) -> ${outputPath}`);
  return { highlights, notes: unplaced.length, outputPath };
}

function buildIssuesFromMarking(markingResult) {
  const issues = [];

  for (const score of markingResult.scores || []) {
    const note = `${score.criterion_name}: ${score.feedback}`;
    const anchorPhrases = [];
    const parts = (score.feedback || '').split(/[.;:]/).map((part) => part.trim()).filter(Boolean);
    for (const part of parts) {
      if (part.length >= 20 && part.length <= 140) anchorPhrases.push(part);
      if (anchorPhrases.length >= 3) break;
    }
    if (anchorPhrases.length === 0 && score.feedback) {
      anchorPhrases.push(score.feedback.slice(0, 140));
    }
    issues.push({ anchorPhrases, note });
  }

  for (const correction of markingResult.corrections || []) {
    const locationText = String(correction.location || '').trim();
    const issueText = String(correction.issue || '').trim();
    const correctionText = String(correction.correction || '').trim();
    const note = [correction.criterion_name || 'Correction', issueText || correctionText || locationText]
      .filter(Boolean)
      .join(': ');
    const anchorPhrases = [locationText, issueText, correctionText]
      .filter((value) => typeof value === 'string' && value.length >= 8 && value.length <= 160);
    if (note && anchorPhrases.length > 0) {
      issues.push({ anchorPhrases, note });
    }
  }

  for (const error of markingResult.language_errors || []) {
    const errorText = String(error.error_text || '').trim();
    const locationText = String(error.location || '').trim();
    const correctionText = String(error.correction || '').trim();
    const note = [
      error.error_type ? `Language (${error.error_type})` : 'Language',
      correctionText || errorText || locationText
    ]
      .filter(Boolean)
      .join(': ');
    const anchorPhrases = [errorText, locationText, correctionText]
      .filter((value) => typeof value === 'string' && value.length >= 8 && value.length <= 160);
    if (note && anchorPhrases.length > 0) {
      issues.push({ anchorPhrases, note });
    }
  }

  return issues;
}

// The words of a review comment's quote used to find it in a PDF (short enough to sit on few lines).
const reviewAnchorPhrase = (quote) => String(quote || '').trim().split(/\s+/).slice(0, 10).join(' ').slice(0, 150);

/** Map of phrase -> 1-based page number for the phrases found in the PDF. */
async function findPhrasePages(pdfPath, phrases) {
  const wanted = Array.from(new Set((phrases || []).filter((phrase) => typeof phrase === 'string' && phrase.length >= 8)));
  const pages = new Map();
  if (wanted.length === 0) return pages;
  for (const position of await locatePhrases(pdfPath, wanted, 1)) {
    if (!pages.has(position.phrase)) pages.set(position.phrase, position.pageIndex + 1);
  }
  return pages;
}

/** One PDF note per detailed review comment, anchored on its quote. */
function buildReviewIssues(reviewComments) {
  return (reviewComments || []).map((comment) => {
    const label = `Comment ${comment.id}${comment.severity === 'major' ? ' (major)' : ''}`;
    const phrase = reviewAnchorPhrase(comment.quote);
    return {
      anchorPhrases: phrase.length >= 8 ? [phrase] : [],
      note: `${label}: ${comment.comment}`
    };
  });
}

module.exports = {
  annotatePdfWithIssues,
  locatePhrases,
  extractAnchorsWithPositions,
  buildIssuesFromMarking,
  buildReviewIssues,
  findPhrasePages,
  reviewAnchorPhrase
};
