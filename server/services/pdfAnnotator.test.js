'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { PDFDocument, StandardFonts, PDFName } = require('pdf-lib');
const { annotatePdfWithIssues, buildReviewIssues, findPhrasePages } = require('./pdfAnnotator');

const makePdf = async (file, pages) => {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const lines of pages) {
    const page = doc.addPage([595, 842]);
    lines.forEach((line, i) => page.drawText(line, { x: 50, y: 780 - i * 18, size: 11, font }));
  }
  fs.writeFileSync(file, await doc.save());
};

const notesByPage = async (file) => {
  const doc = await PDFDocument.load(fs.readFileSync(file));
  return doc.getPages().map((page) => {
    const annots = page.node.lookup(PDFName.of('Annots'));
    if (!annots) return [];
    return annots.asArray()
      .map((ref) => doc.context.lookup(ref))
      .filter((annot) => annot.lookup(PDFName.of('Subtype')).asString() !== '/Popup')
      .map((annot) => annot.lookup(PDFName.of('Contents')).decodeText());
  });
};

const annotationsOf = async (file) => {
  const doc = await PDFDocument.load(fs.readFileSync(file));
  return doc.getPages().flatMap((page, index) => {
    const annots = page.node.lookup(PDFName.of('Annots'));
    return annots ? annots.asArray().map((ref) => ({ page: index + 1, annot: doc.context.lookup(ref) })) : [];
  });
};

test('notes go on the page of their quote (even across line breaks); unfound notes only on page 1', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdf-annot-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const input = path.join(dir, 'thesis.pdf');
  const output = path.join(dir, 'thesis.annotated.pdf');
  await makePdf(input, [
    ['Chapter 1 Introduction', 'This study examines teacher retention.'],
    ['Chapter 2 Literature review', 'Several authors discuss retention in rural', 'schools across the Eastern Cape (Smith, 2019).']
  ]);

  const pages = await findPhrasePages(input, ['retention in rural schools across', 'not in the document anywhere']);
  assert.equal(pages.get('retention in rural schools across'), 2, 'found across a line break');
  assert.equal(pages.has('not in the document anywhere'), false);

  const issues = buildReviewIssues([
    { id: 1, severity: 'major', quote: 'Several authors discuss retention in rural schools across the Eastern Cape', comment: 'Synthesise the sources.' },
    { id: 2, severity: 'minor', quote: 'words that are nowhere in it', comment: 'Unplaced note.' }
  ]);
  await annotatePdfWithIssues(input, output, issues);

  const notes = await notesByPage(output);
  assert.deepEqual(notes[0], ['Comment 2: Unplaced note.']);
  assert.deepEqual(notes[1], ['Comment 1 (major): Synthesise the sources.']);
});

test('found comments are highlights over their words, others margin notes; all signed by the reviewer', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdf-annot-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const input = path.join(dir, 'thesis.pdf');
  const output = path.join(dir, 'thesis.annotated.pdf');
  await makePdf(input, [['Chapter 1 Introduction', 'Several authors discuss retention in rural', 'schools across the Eastern Cape (Smith, 2019).']]);

  const result = await annotatePdfWithIssues(input, output, [
    { anchorPhrases: ['retention in rural schools across the Eastern Cape'], note: 'Literature: Synthesise the sources – don’t list them.' },
    { anchorPhrases: [], note: 'Overall: Clear structure.' }
  ], { author: 'Dr Ada Nkosi' });
  assert.deepEqual([result.highlights, result.notes], [1, 1]);

  const annots = await annotationsOf(output);
  const name = (a, key) => a.lookup(PDFName.of(key));
  const highlight = annots.find(({ annot }) => name(annot, 'Subtype').asString() === '/Highlight').annot;
  assert.equal(name(highlight, 'T').decodeText(), 'Dr Ada Nkosi');
  assert.equal(name(highlight, 'Subj').decodeText(), 'Literature');
  assert.equal(name(highlight, 'Contents').decodeText(), 'Literature: Synthesise the sources – don’t list them.', 'unicode survives');
  const quads = name(highlight, 'QuadPoints').asArray().map((n) => n.asNumber());
  assert.equal(quads.length, 16, 'one box per line: the quote wraps onto a second line');
  // Boxes sit on the text lines (y = 762 and 744, from the bottom of the page: not flipped).
  const ys = [quads[5], quads[13]];
  assert.ok(ys[0] > 755 && ys[0] < 765, `first line at ${ys[0]}`);
  assert.ok(ys[1] > 737 && ys[1] < 747, `second line at ${ys[1]}`);
  assert.ok(name(highlight, 'AP'), 'has its own appearance');
  assert.ok(name(highlight, 'Popup'), 'opens as a pop-up comment');

  const note = annots.find(({ annot }) => name(annot, 'Subtype').asString() === '/Text').annot;
  assert.equal(name(note, 'T').decodeText(), 'Dr Ada Nkosi');
  assert.equal(name(note, 'Contents').decodeText(), 'Overall: Clear structure.');

  const pageContent = (await PDFDocument.load(fs.readFileSync(output))).getPage(0).node.Contents();
  const original = (await PDFDocument.load(fs.readFileSync(input))).getPage(0).node.Contents();
  assert.equal(String(pageContent), String(original), 'the page itself is unchanged (nothing painted over it)');
});
