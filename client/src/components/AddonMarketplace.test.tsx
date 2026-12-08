import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { vi } from 'vitest';
import type { MarketplaceAddon, MarketplaceView } from '../services/api';

const api = vi.hoisted(() => ({ get: vi.fn(), install: vi.fn(), remove: vi.fn(), check: vi.fn(), suggest: vi.fn(), configure: vi.fn(), usage: vi.fn(), people: vi.fn(), setAccess: vi.fn() }));
const refreshUser = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('../services/api', () => ({ marketplaceAPI: api, getApiErrorMessage: (e: any, fallback: string) => e?.response?.data?.error || fallback }));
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

  it('limits an add-on to chosen lecturers, and flags add-ons that need attention', async () => {
    const chat = addon('document_chat', { status: 'active' });
    const webcam = addon('webcam_monitoring', { name: 'Webcam monitoring', status: 'needs_attention' });
    api.get.mockResolvedValue({ data: view([chat, webcam]) });
    api.people.mockResolvedValue({ data: { departments: [{ id: 1, name: 'Law' }], lecturers: [{ id: 20, name: 'Ada', department_id: 1 }, { id: 21, name: 'Ben', department_id: null }] } });
    api.setAccess.mockResolvedValue({ data: view([{ ...chat, access: { mode: 'selected', department_ids: [1], user_ids: [21] } }, webcam]) });

    render(<AddonMarketplace />);
    expect(await screen.findByText(/Webcam monitoring needs attention/)).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Who can use document chat'));
    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByLabelText('Only chosen departments and lecturers'));
    fireEvent.click(await within(dialog).findByLabelText('Law'));
    expect((within(dialog).getByRole('checkbox', { name: /Ada/ }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /Ben/ }));
    expect(within(dialog).getByText('2 of 2 lecturers can use it.')).toBeTruthy();
    fireEvent.click(within(dialog).getByText('Save'));
    await waitFor(() => expect(api.setAccess).toHaveBeenCalledWith('document_chat', null, { mode: 'selected', department_ids: [1], user_ids: [21] }));
    expect(await screen.findByText('Limited to 1 department and 1 lecturer')).toBeTruthy();
    expect(refreshUser).toHaveBeenCalled();
  });

  it('shows AI usage by add-on and person', async () => {
    api.get.mockResolvedValue({ data: view([addon('document_chat', { status: 'active' })]) });
    api.usage.mockResolvedValue({
      data: {
        days: 30, since: '', totals: { calls: 12, errors: 1, tokens: 54000, cost_usd: 0.42 },
        by_feature: [{ feature: 'revision_tracker', name: 'Revision tracker', calls: 8, errors: 1, tokens: 50000, cost_usd: 0.4 }, { feature: 'document_chat', name: 'Lecturer document chat', calls: 4, errors: 0, tokens: 4000, cost_usd: 0.004 }],
        by_user: [{ user_id: 7, name: 'Ada', calls: 12, cost_usd: 0.42 }],
        daily: [{ date: '2026-12-07', calls: 4, cost_usd: 0.1 }, { date: '2026-12-08', calls: 8, cost_usd: 0.32 }]
      }
    });
    render(<AddonMarketplace />);
    fireEvent.click(await screen.findByRole('tab', { name: 'Usage' }));
    expect(await screen.findAllByText('$0.42')).toHaveLength(2); // the total and Ada's row
    expect(screen.getByText('54,000')).toBeTruthy();
    expect(screen.getByText('< $0.01')).toBeTruthy();
    expect(screen.getByText('Ada')).toBeTruthy();
    expect(api.usage).toHaveBeenCalledWith(null, 30);
    fireEvent.click(screen.getByText('7 days'));
    await waitFor(() => expect(api.usage).toHaveBeenLastCalledWith(null, 7));
    fireEvent.click(await screen.findByText('Show as table'));
    expect(screen.getByRole('cell', { name: '$0.32' })).toBeTruthy();
  });
});
