'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const aiService = require('./aiService');

const fakeAnthropic = (calls) => ({
  messages: {
    create: async () => { throw new Error('non-streaming create should not be used'); },
    stream: (params) => {
      calls.push(params);
      return {
        finalMessage: async () => ({
          content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: '{"ok":true}' }],
          usage: { input_tokens: 10, output_tokens: 5 },
          stop_reason: 'end_turn'
        })
      };
    }
  }
});

test('Anthropic requests are streamed (large max_tokens) and send temperature only to models that take it', async (t) => {
  const original = aiService.anthropic;
  const calls = [];
  aiService.anthropic = fakeAnthropic(calls);
  t.after(() => { aiService.anthropic = original; });

  const messages = [{ role: 'system', content: 'Mark strictly.' }, { role: 'user', content: 'Essay text' }];
  const older = await aiService.createCompletion({ provider: 'anthropic', model: 'claude-sonnet-4-6', messages, temperature: 0.3, maxTokens: 32000 });
  assert.equal(older.content, '{"ok":true}', 'text blocks only, thinking skipped');
  assert.equal(calls[0].temperature, 0.3);
  assert.equal(calls[0].max_tokens, 32000);
  assert.equal(calls[0].system, 'Mark strictly.');

  for (const model of ['claude-opus-4-8', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-opus-5-5']) {
    await aiService.createCompletion({ provider: 'anthropic', model, messages, temperature: 0.3, maxTokens: 32000 });
    assert.equal('temperature' in calls[calls.length - 1], false, `${model} gets no temperature`);
  }
});
