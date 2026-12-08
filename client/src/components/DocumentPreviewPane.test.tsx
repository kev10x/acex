import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { vi } from 'vitest';
import DocumentPreviewPane from './DocumentPreviewPane';

const textBlob = (body: unknown) => new Blob([JSON.stringify(body)], { type: 'application/json' });

describe('DocumentPreviewPane', () => {
  it('shows a text document with search, and jumps to a comment\'s quote', async () => {
    const load = vi.fn(async () => ({ data: textBlob({ kind: 'text', text: 'Chapter 1 Introduction\nTeachers leave\nrural schools within two years. Rural schools struggle.' }) }));
    const onClose = vi.fn();
    const { rerender } = render(<DocumentPreviewPane title="thesis.docx" load={load} onClose={onClose} />);
    expect(await screen.findByText(/Chapter 1 Introduction/)).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Find in document'), { target: { value: 'rural schools' } });
    expect(screen.getByText('1 of 2')).toBeTruthy();
    expect(document.querySelectorAll('mark')).toHaveLength(2);
    fireEvent.click(screen.getByText('Next'));
    expect(screen.getByText('2 of 2')).toBeTruthy();

    // A quote split across lines in the extracted text is still found.
    rerender(<DocumentPreviewPane title="thesis.docx" load={load} onClose={onClose} target={{ quote: 'Teachers leave rural schools', key: 1 }} />);
    expect((screen.getByLabelText('Find in document') as HTMLInputElement).value).toBe('Teachers leave rural schools');
    expect(screen.getByText('1 of 1')).toBeTruthy();
    expect(load).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
  });

  it('shows a PDF at a comment\'s page, and server errors', async () => {
    const createObjectURL = vi.fn(() => 'blob:doc');
    const revokeObjectURL = vi.fn();
    Object.assign(URL, { createObjectURL, revokeObjectURL });
    const { unmount } = render(
      <DocumentPreviewPane title="thesis.pdf" load={async () => ({ data: new Blob(['%PDF'], { type: 'application/pdf' }) })} target={{ page: 12, key: 1 }} onClose={() => {}} />
    );
    const frame = await screen.findByTitle('thesis.pdf');
    expect(frame.getAttribute('src')).toBe('blob:doc#page=12');
    expect(screen.getByText('Page 12')).toBeTruthy();
    unmount();
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:doc');

    render(
      <DocumentPreviewPane
        title="gone.pdf"
        load={async () => { throw { response: { data: textBlob({ error: 'The uploaded document is no longer on the server.' }) } }; }}
        onClose={() => {}}
      />
    );
    expect(await screen.findByText('The uploaded document is no longer on the server.')).toBeTruthy();
  });
});
