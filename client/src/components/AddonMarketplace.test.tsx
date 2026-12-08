import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { vi } from 'vitest';
import type { MarketplaceAddon, MarketplaceView } from '../services/api';

const api = vi.hoisted(() => ({ get: vi.fn(), install: vi.fn(), remove: vi.fn(), check: vi.fn(), suggest: vi.fn(), configure: vi.fn() }));
const refreshUser = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('../services/api', () => ({ marketplaceAPI: api }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ refreshUser }) }));

import AddonMarketplace from './AddonMarketplace';

const addon = (id: string, extra: Partial<MarketplaceAddon> = {}): MarketplaceAddon => ({
  id, name: id.replace('_', ' '), category: 'Assessments', description: `${id} description`, requires: [], required_by: [],
  setup_note: null, ai_use: null, setup_questions: [], course_plan: false, config: null,
  status: 'available', installed_at: null, health: null, checked_at: null, ...extra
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

    await waitFor(() => expect(api.install).toHaveBeenCalledWith('monitored_assessments', null, undefined));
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

  it('asks the setup questions, lets the AI suggest answers and course levels, and sends them when adding', async () => {
    const question = { id: 'course_rules', label: 'Set monitoring rules for your courses now?', default: 'suggest', options: [{ value: 'suggest', label: 'Yes' }, { value: 'none', label: 'No' }] };
    const monitored = addon('monitored_assessments', { setup_questions: [question], course_plan: true });
    api.get.mockResolvedValue({ data: view([monitored]) });
    const suggestion = (ai: boolean) => ({
      data: {
        addon_ids: ['monitored_assessments'], questions: [question], answers: { course_rules: 'suggest' },
        reasons: ai ? { course_rules: 'You run semester exams.' } : {},
        courses: [{ id: 4, name: 'Auditing', code: 'AUD', assessments: [], level: ai ? 'exam' : 'test', reason: ai ? 'High-stakes exams.' : '' }],
        courses_with_rules: 0, ai, ai_error: null,
        level_labels: { none: 'Not monitored', quiz: 'Quiz', test: 'Test', exam: 'Exam' }
      }
    });
    api.suggest.mockImplementation(async (_id: string, _org: number | null, body: { ai?: boolean }) => suggestion(body.ai === true));
    api.install.mockResolvedValue({ data: view([{ ...monitored, status: 'installing' }]) });

    render(<AddonMarketplace />);
    fireEvent.click(await screen.findByLabelText('Add monitored assessments'));
    const dialog = screen.getByRole('dialog');
    expect(await within(dialog).findByText('Auditing')).toBeTruthy();
    expect((within(dialog).getByLabelText('Monitoring for Auditing') as HTMLSelectElement).value).toBe('test');

    fireEvent.change(within(dialog).getByLabelText(/Let AI suggest the setup/), { target: { value: 'A business school with semester exams' } });
    fireEvent.click(within(dialog).getByText('Suggest answers'));
    expect(await within(dialog).findByText('You run semester exams.')).toBeTruthy();
    expect(api.suggest).toHaveBeenLastCalledWith('monitored_assessments', null, expect.objectContaining({ mode: 'add', ai: true, description: 'A business school with semester exams' }));
    expect((within(dialog).getByLabelText('Monitoring for Auditing') as HTMLSelectElement).value).toBe('exam');

    fireEvent.change(within(dialog).getByLabelText('Monitoring for Auditing'), { target: { value: 'quiz' } });
    fireEvent.click(within(dialog).getByText('Add'));
    await waitFor(() => expect(api.install).toHaveBeenCalledWith('monitored_assessments', null, { answers: { course_rules: 'suggest' }, courses: [{ id: 4, level: 'quiz' }] }));
  });

  it('changes an added add-on\'s settings', async () => {
    const question = { id: 'spelling', label: 'Which spelling?', default: 'british', options: [{ value: 'british', label: 'British' }, { value: 'american', label: 'American' }] };
    const editing = addon('editing_check', { status: 'active', setup_questions: [question], config: { answers: { spelling: 'british' }, summary: 'House style: British spelling.', applied_at: null } });
    api.get.mockResolvedValue({ data: view([editing]) });
    api.suggest.mockResolvedValue({ data: { addon_ids: ['editing_check'], questions: [question], answers: { spelling: 'british' }, reasons: {}, ai: false, ai_error: null, level_labels: {} } });
    api.configure.mockResolvedValue({ data: { ...view([editing]), summary: 'House style: American spelling.' } });

    render(<AddonMarketplace />);
    expect(await screen.findByText('House style: British spelling.')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Settings for editing check'));
    const dialog = screen.getByRole('dialog');
    await within(dialog).findByLabelText('Which spelling?');
    expect(api.suggest).toHaveBeenCalledWith('editing_check', null, expect.objectContaining({ mode: 'configure', current: { spelling: 'british' } }));
    fireEvent.change(within(dialog).getByLabelText('Which spelling?'), { target: { value: 'american' } });
    fireEvent.click(within(dialog).getByText('Save and apply'));
    await waitFor(() => expect(api.configure).toHaveBeenCalledWith('editing_check', null, { answers: { spelling: 'american' } }));
    expect(await screen.findByText('editing check: House style: American spelling.')).toBeTruthy();
  });
});
