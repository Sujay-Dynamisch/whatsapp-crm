import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { RAIL_GROUPS, SETTINGS_SECTIONS } from './settings-sections';

// The rail and overview read `Settings.sections.<id>` with a key built at
// runtime, so a new section without a label only fails in the browser
// (MISSING_MESSAGE). Guard every section and group in every locale.
const dir = join(process.cwd(), 'messages');
const locales = readdirSync(dir).filter((f) => f.endsWith('.json'));

describe('settings rail labels', () => {
  it.each(locales)('%s has a label for every section and group', (file) => {
    const settings = JSON.parse(readFileSync(join(dir, file), 'utf8')).Settings;
    const missing = [
      ...SETTINGS_SECTIONS.filter((s) => !settings.sections?.[s]).map((s) => `sections.${s}`),
      ...RAIL_GROUPS.filter((g) => g.label !== null && !settings.groups?.[g.group]).map((g) => `groups.${g.group}`),
    ];
    expect(missing).toEqual([]);
  });
});
