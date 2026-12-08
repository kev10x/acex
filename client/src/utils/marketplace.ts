import type { MarketplaceAddon } from '../services/api';

/** Statuses in which an add-on counts as added. */
export const isAdded = (addon: MarketplaceAddon) => ['installing', 'active', 'needs_attention'].includes(addon.status);

/** Add-ons that adding `id` would also add (its requirements not yet added), requirements first, then `id`. */
export function addonsToAdd(addons: MarketplaceAddon[], id: string): MarketplaceAddon[] {
  const byId = new Map(addons.map((a) => [a.id, a]));
  const order: MarketplaceAddon[] = [];
  const visit = (current: string) => {
    const addon = byId.get(current);
    if (!addon || order.includes(addon)) return;
    addon.requires.forEach(visit);
    if (!isAdded(addon)) order.push(addon);
  };
  visit(id);
  return order;
}

/** Add-ons that removing `id` would also remove (added add-ons that depend on it), then `id`. */
export function addonsToRemove(addons: MarketplaceAddon[], id: string): MarketplaceAddon[] {
  const byId = new Map(addons.map((a) => [a.id, a]));
  const order: MarketplaceAddon[] = [];
  const visit = (current: string) => {
    const addon = byId.get(current);
    if (!addon || order.includes(addon)) return;
    addon.required_by.forEach((dependent) => {
      const other = byId.get(dependent);
      if (other && isAdded(other)) visit(dependent);
    });
    order.push(addon);
  };
  visit(id);
  return order;
}

/** Add-ons grouped by category, categories in first-appearance order. */
export function byCategory(addons: MarketplaceAddon[]): { category: string; addons: MarketplaceAddon[] }[] {
  const groups: { category: string; addons: MarketplaceAddon[] }[] = [];
  for (const addon of addons) {
    const group = groups.find((g) => g.category === addon.category);
    if (group) group.addons.push(addon);
    else groups.push({ category: addon.category, addons: [addon] });
  }
  return groups;
}
