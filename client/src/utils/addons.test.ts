import { hasAddon } from './addons';

describe('hasAddon', () => {
  it('treats a missing list as everything (organisations before the marketplace, the super admin)', () => {
    expect(hasAddon(null, 'revision_tracker')).toBe(true);
    expect(hasAddon({}, 'revision_tracker')).toBe(true);
    expect(hasAddon({ addons: null }, 'revision_tracker')).toBe(true);
  });
  it('checks the list otherwise', () => {
    expect(hasAddon({ addons: ['revision_tracker'] }, 'revision_tracker')).toBe(true);
    expect(hasAddon({ addons: [] }, 'revision_tracker')).toBe(false);
  });
});
