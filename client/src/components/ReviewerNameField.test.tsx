import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { vi } from 'vitest';

const reviewerAPI = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn() }));
vi.mock('../services/api', () => ({ reviewerAPI, getApiErrorMessage: (_e: unknown, fallback: string) => fallback }));

import ReviewerNameField from './ReviewerNameField';

describe('ReviewerNameField', () => {
  it('shows who annotations are signed as, and changes or resets it', async () => {
    reviewerAPI.get.mockResolvedValue({ data: { reviewer_name: null, default_name: 'Ada Nkosi', effective: 'Ada Nkosi' } });
    reviewerAPI.set.mockResolvedValueOnce({ data: { reviewer_name: 'Dr A. Nkosi', default_name: 'Ada Nkosi', effective: 'Dr A. Nkosi' } });
    render(<ReviewerNameField />);
    expect(await screen.findByText('Ada Nkosi')).toBeTruthy();

    fireEvent.click(screen.getByText('Change'));
    fireEvent.change(screen.getByLabelText('Reviewer name'), { target: { value: '  Dr A. Nkosi ' } });
    fireEvent.click(screen.getByText('Save'));
    await waitFor(() => expect(reviewerAPI.set).toHaveBeenCalledWith('Dr A. Nkosi'));
    expect(await screen.findByText('Dr A. Nkosi')).toBeTruthy();

    reviewerAPI.set.mockResolvedValueOnce({ data: { reviewer_name: null, default_name: 'Ada Nkosi', effective: 'Ada Nkosi' } });
    fireEvent.click(screen.getByText('Change'));
    fireEvent.click(screen.getByText('Use Ada Nkosi'));
    await waitFor(() => expect(reviewerAPI.set).toHaveBeenLastCalledWith(null));
    expect(await screen.findByText('Ada Nkosi')).toBeTruthy();
  });
});
