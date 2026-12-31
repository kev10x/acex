import { addonsToAdd, addonsToRemove, byCategory } from './marketplace';
import type { MarketplaceAddon } from '../services/api';

const addon = (id: string, extra: Partial<MarketplaceAddon> = {}): MarketplaceAddon => ({
  id, name: id, category: 'Feedback', description: '', requires: [], required_by: [], setup_note: null,
  ai_use: null, setup_questions: [], course_plan: false, config: null,
  status: 'available', installed_at: null, health: null, checked_at: null, ...extra
});

const catalogue = [
  addon('assessment_generator', { category: 'Assessment', required_by: ['monitored_assessments'] }),
  addon('monitored_assessments', { category: 'Integrity', requires: ['assessment_generator'], required_by: ['webcam_monitoring'] }),
  addon('webcam_monitoring', { category: 'Integrity', requires: ['monitored_assessments'] }),
  addon('revision_tracker', { required_by: ['editing_check'], status: 'active' }),
  addon('editing_check', { requires: ['revision_tracker'], status: 'active' })
];

describe('marketplace helpers', () => {
  it('lists what adding an add-on also adds, requirements first', () => {
    expect(addonsToAdd(catalogue, 'webcam_monitoring').map((a) => a.id)).toEqual(['assessment_generator', 'monitored_assessments', 'webcam_monitoring']);
    expect(addonsToAdd(catalogue, 'editing_check').map((a) => a.id)).toEqual([], );
  });

  it('lists what removing an add-on also removes, dependents first', () => {
    expect(addonsToRemove(catalogue, 'revision_tracker').map((a) => a.id)).toEqual(['editing_check', 'revision_tracker']);
    // Dependents not added are ignored.
    expect(addonsToRemove(catalogue, 'assessment_generator').map((a) => a.id)).toEqual(['assessment_generator']);
  });

  it('groups by category in order', () => {
    expect(byCategory(catalogue).map((g) => [g.category, g.addons.length])).toEqual([['Assessment', 1], ['Integrity', 2], ['Feedback', 2]]);
  });
});
