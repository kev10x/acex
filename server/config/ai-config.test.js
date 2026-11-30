'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const MODEL_ENV = /^(OPENAI|ANTHROPIC)_MODEL_/;
const configPath = path.join(__dirname, 'ai-config.js');

// Load the config with the given model settings (it reads them when loaded).
const loadWith = (env) => {
  const saved = Object.fromEntries(Object.keys(process.env).filter((k) => MODEL_ENV.test(k)).map((k) => [k, process.env[k]]));
  for (const key of Object.keys(saved)) delete process.env[key];
  Object.assign(process.env, env);
  delete require.cache[configPath];
  try {
    return require(configPath);
  } finally {
    for (const key of Object.keys(env)) delete process.env[key];
    Object.assign(process.env, saved);
    delete require.cache[configPath];
  }
};

test('without settings, the models are the previous defaults', () => {
  const config = loadWith({});
  assert.equal(config.getConfig('assignment', 'openai').model, 'gpt-5-mini');
  assert.equal(config.getConfig('treatise', 'openai').model, 'gpt-5.2');
  assert.equal(config.getConfig('exam', 'anthropic').model, 'claude-opus-4-8');
  assert.equal(config.getConfig('assignment', 'anthropic').model, 'claude-sonnet-4-6');
  assert.equal(config.getTaskConfig('classification', 'anthropic').model, 'claude-haiku-4-5-20251001');
  assert.equal(config.getTaskConfig('documentChat', 'openai').model, 'gpt-5.2');
  assert.equal(config.getTaskConfig('anchorExtraction', 'openai').model, 'gpt-4o-mini');
  assert.equal(config.getTaskConfig('visionOCR', 'anthropic').model, 'claude-haiku-4-5-20251001', 'image text now has a Claude model too');
});

test('tier, document-type and task settings override in that order', () => {
  const config = loadWith({
    OPENAI_MODEL_SMALL: 'small-x',
    OPENAI_MODEL_LARGE: 'large-x',
    OPENAI_MODEL_FAST: 'fast-x',
    OPENAI_MODEL_TREATISE: 'treatise-x',
    OPENAI_MODEL_TASK_DOCUMENT_CHAT: 'chat-x',
    ANTHROPIC_MODEL_SMALL: 'claude-small-x'
  });
  assert.equal(config.getConfig('assignment', 'openai').model, 'small-x');
  assert.equal(config.getConfig('exam', 'openai').model, 'large-x');
  assert.equal(config.getConfig('treatise', 'openai').model, 'treatise-x');
  assert.equal(config.getConfig('project_proposal', 'openai').model, 'small-x');
  assert.equal(config.getTaskConfig('documentChat', 'openai').model, 'chat-x');
  assert.equal(config.getTaskConfig('detailedReview', 'openai').model, 'large-x');
  assert.equal(config.getTaskConfig('assessmentGeneration', 'openai').model, 'small-x');
  assert.equal(config.getTaskConfig('anchorExtraction', 'openai').model, 'fast-x');
  assert.equal(config.getConfig('report', 'anthropic').model, 'claude-small-x');
  assert.equal(config.getTierModel('openai', 'fast'), 'fast-x');
  assert.equal(config.getTierModel('ollama', 'large'), process.env.OLLAMA_MODEL || 'llama3.2');
  assert.throws(() => config.getTierModel('openai', 'huge'));
});
