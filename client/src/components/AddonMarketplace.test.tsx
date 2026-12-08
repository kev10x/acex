import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { vi } from 'vitest';
import type { MarketplaceAddon, MarketplaceView } from '../services/api';

const api = vi.hoisted(() => ({ get: vi.fn(), install: vi.fn(), remove: vi.fn(), check: vi.fn() }));
const refreshUser = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('../services/api', () => ({ marketplaceAPI: api }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ refreshUser }) }));

import AddonMarketplace from './AddonMarketplace';

const addon = (id: string, extra: Partial<MarketplaceAddon> = {}): MarketplaceAddon => ({
  id, name: id.replace('_', ' '), category: 'Assessments', description: `${id} description`, requires: [], required_by: [],
  setup_note: null, status: 'available', installed_at: null, health: null, checked_at: null, ...extra
});

const view = (addons: MarketplaceAddon[]): MarketplaceView => ({
  organisation_id: 3,
  core: [{ id: 'marking', name: 'Marking', description: 'Mark work' }],
  addons
});

describe('AddonMarketplace', () => {
  beforeEach(() => vi.clearAllMocks());

  it('adds an add-on with its requirements, and removes one with its dependents', async () => {
    const generator = addon('assessment_generator', { required_by: ['monitored_assessments'] });
    const monitored = addon('monitored_assessments', { requires: ['assessment_generator'], setup_note: 'Tell students first.' });
    api.get.mockResolvedValue({ data: view([generator, monitored]) });
    api.install.mockResolvedValue({ data: view([
      { ...generator, status: 'active' },
      { ...monitored, status: 'active', health: { ok: false, results: [{ id: 'popia', ok: false, message: 'Acknowledge POPIA first.' }] } }
    ]) });
    api.remove.mockResolvedValue({ data: view([generator, monitored]) });

    render(<AddonMarketplace />);
    fireEvent.click(await screen.findByLabelText('Add monitored assessments'));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('assessment generator')).toBeTruthy();
    expect(within(dialog).getByText('Tell students first.')).toBeTruthy();
    fireEvent.click(within(dialog).getByText('Add 2 add-ons'));

    await waitFor(() => expect(api.install).toHaveBeenCalledWith('monitored_assessments', null));
    expect(await screen.findByText('Acknowledge POPIA first.')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();

    fireEvent.click(screen.getByLabelText('Remove assessment generator'));
    const removeDialog = screen.getByRole('dialog');
    expect(within(removeDialog).getByText('monitored assessments')).toBeTruthy();
    fireEvent.click(within(removeDialog).getByText('Remove 2 add-ons'));
    await waitFor(() => expect(api.remove).toHaveBeenCalledWith('assessment_generator', null));
    await waitFor(() => expect(refreshUser).toHaveBeenCalled());
  });

  it('adds an add-on dropped on the organisation and shows server errors', async () => {
    api.get.mockResolvedValue({ data: view([addon('document_chat')]) });
    api.install.mockRejectedValue({ response: { data: { error: 'Only management can add add-ons.' } } });
    render(<AddonMarketplace />);
    await screen.findByLabelText('Add document chat');

    const data = new Map<string, string>([['application/x-acex-addon', 'document_chat']]);
    const dataTransfer = { types: ['application/x-acex-addon'], getData: (type: string) => data.get(type) || '' };
    const zone = screen.getByRole('region', { name: 'Your organisation' });
    fireEvent.dragOver(zone, { dataTransfer });
    fireEvent.drop(zone, { dataTransfer });

    fireEvent.click(within(screen.getByRole('dialog')).getByText('Add'));
    expect(await screen.findByText('Only management can add add-ons.')).toBeTruthy();
  });
});
