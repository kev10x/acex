'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { loadWithMocks } = require('../test-utils/loadWithMocks');
const { openAICompletionTokenLimit } = require('./aiService');

const load = (reply) => loadWithMocks(path.join(__dirname, 'markingService.js'), {
  './aiService': { createCompletionWithRetry: async () => reply }
});

const ASSIGNMENT = 'Assignment 2: Discuss the causes of teacher attrition in 1500 words. '.repeat(30);
const THESIS = `A treatise submitted in partial fulfilment of the requirements for the degree of Master of Education.\n${'Chapter text about retention. '.repeat(3000)}`;

test('an empty or unusable reply no longer turns every document into a treatise', async (t) => {
  const empty = load({ content: '', choices: [{ finish_reason: 'length' }] });
  t.after(empty.restore);
  assert.equal(await empty.module.detectDocumentType(ASSIGNMENT), 'assignment');
  assert.equal(await empty.module.detectDocumentType(THESIS), 'treatise', 'long and calls itself a treatise');
  empty.restore();

  const cutOff = load({ content: '{"document_type": "assi' });
  assert.equal(await cutOff.module.detectDocumentType(ASSIGNMENT), 'assignment');
  cutOff.restore();

  const unknown = load({ content: '{"document_type": "poem"}' });
  assert.equal(await unknown.module.detectDocumentType(ASSIGNMENT), 'assignment');
  unknown.restore();
});

test('a good reply is used as given', async (t) => {
  const ok = load({ content: '```json\n{"document_type": "Report", "confidence": "high"}\n```' });
  t.after(ok.restore);
  assert.equal(await ok.module.detectDocumentType(ASSIGNMENT), 'report');
});

test('the fallback guess', () => {
  const { guessDocumentType } = require('./markingService');
  assert.equal(guessDocumentType('Short essay.'), 'assignment');
  assert.equal(guessDocumentType(`A thesis for the degree of Doctor of Philosophy. ${'x '.repeat(40000)}`), 'thesis');
  assert.equal(guessDocumentType(`Mentions a thesis statement. ${'x '.repeat(1000)}`), 'assignment', 'short documents are not treatises');
  assert.equal(guessDocumentType('y '.repeat(120000)), 'treatise', 'very long documents');
});

test('OpenAI reasoning models always get room for hidden reasoning', () => {
  assert.equal(openAICompletionTokenLimit('gpt-5-mini', 150), 6000);
  assert.equal(openAICompletionTokenLimit('gpt-5.2', 32000), 32000);
  assert.equal(openAICompletionTokenLimit('gpt-6-luna', 150), 6000, 'gpt-6 models reason too');
  assert.equal(openAICompletionTokenLimit('gpt-6.2-sol', 150), 6000);
  assert.equal(openAICompletionTokenLimit('o3-mini', 200), 6000);
  assert.equal(openAICompletionTokenLimit('gpt-4o-mini', 250), 250, 'non-reasoning models keep their limit');
  assert.equal(openAICompletionTokenLimit('gpt-4.1', 800), 800);
});
