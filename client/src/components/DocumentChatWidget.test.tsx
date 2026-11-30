import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import DocumentChatWidget from './DocumentChatWidget';

describe('DocumentChatWidget', () => {
  it('asks questions with the conversation so far, notes excerpt answers, and resets for another document', async () => {
    const calls: Array<{ question: string; history: { role: string; content: string }[] }> = [];
    const send = async (question: string, history: { role: string; content: string }[]) => {
      calls.push({ question, history });
      if (question === 'Break it') throw { response: { data: { error: 'Question is too long' } } };
      return { answer: `Answer to: ${question}`, context: { mode: calls.length === 2 ? 'excerpts' as const : 'full' as const, passages: null } };
    };
    const { rerender } = render(
      <DocumentChatWidget contextKey="result-1" title="thesis.pdf" suggestions={['Summarise it']} send={send} />
    );
    fireEvent.click(screen.getByLabelText('Ask about this document'));
    fireEvent.click(screen.getByText('Summarise it'));
    expect(await screen.findByText('Answer to: Summarise it')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Question about the document'), { target: { value: 'Where is the sample described?' } });
    fireEvent.keyDown(screen.getByLabelText('Question about the document'), { key: 'Enter' });
    expect(await screen.findByText(/Answered from the parts of the document/)).toBeTruthy();
    expect(calls[1].history).toEqual([
      { role: 'user', content: 'Summarise it' },
      { role: 'assistant', content: 'Answer to: Summarise it' }
    ]);

    fireEvent.change(screen.getByLabelText('Question about the document'), { target: { value: 'Break it' } });
    fireEvent.click(screen.getByLabelText('Send question'));
    expect(await screen.findByText('Question is too long')).toBeTruthy();

    rerender(<DocumentChatWidget contextKey="result-2" title="other.pdf" suggestions={['Summarise it']} send={send} />);
    expect(screen.queryByText('Answer to: Summarise it')).toBeNull();
    expect(screen.getByText('Summarise it')).toBeTruthy();
  });
});
