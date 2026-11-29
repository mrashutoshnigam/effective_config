import { describe, it, expect } from 'vitest';
import { parseProfileList, matchesProfiles, resolveProfiles, type ProfileInputs } from '../../src/spring/profiles';

/**
 * Builds ProfileInputs with sensible empty defaults.
 * @param over Fields to override.
 * @returns A complete ProfileInputs.
 */
function inputs(over: Partial<ProfileInputs> = {}): ProfileInputs {
  return { selected: [], includes: [], groups: {}, defaultProfiles: ['default'], ...over };
}

/** Validates splitting, trimming, empty removal and de-duplication of profile lists. */
describe('parseProfileList', () => {
  /** A messy list yields trimmed, unique, non-empty names in first-seen order (Review Focus 2). */
  it('drops empties and duplicates and trims: " dev, ,dev ,local" -> dev, local', () => {
    expect(parseProfileList(' dev, ,dev ,local')).toEqual(['dev', 'local']);
  });

  /** Empty or comma-only text produces an empty list without throwing. */
  it('returns [] for empty and comma-only text', () => {
    expect(parseProfileList('')).toEqual([]);
    expect(parseProfileList(' , ,')).toEqual([]);
  });
});

/** Validates the Profiles.of expression grammar (org.springframework.core.env.ProfilesParser). */
describe('matchesProfiles', () => {
  /** A bare name matches when active. */
  it('matches a plain name', () => {
    expect(matchesProfiles('dev', ['dev'])).toBe(true);
    expect(matchesProfiles('dev', ['qa'])).toBe(false);
  });

  /** Negation is true when the profile is not active. */
  it('supports !', () => {
    expect(matchesProfiles('!prod', ['dev'])).toBe(true);
    expect(matchesProfiles('!prod', ['prod'])).toBe(false);
  });

  /** AND requires every operand. */
  it('supports &', () => {
    expect(matchesProfiles('dev & local', ['dev'])).toBe(false);
    expect(matchesProfiles('dev & local', ['dev', 'local'])).toBe(true);
  });

  /** Parentheses group sub-expressions. */
  it('supports parentheses', () => {
    expect(matchesProfiles('(dev | qa) & !prod', ['qa'])).toBe(true);
    expect(matchesProfiles('(dev | qa) & !prod', ['qa', 'prod'])).toBe(false);
  });

  /** A comma list is OR across items. */
  it('treats a comma list as OR', () => {
    expect(matchesProfiles('dev,prod', ['prod'])).toBe(true);
    expect(matchesProfiles('dev,prod', ['qa'])).toBe(false);
  });

  /** Malformed expressions return undefined, never throw. */
  it('returns undefined for malformed expressions', () => {
    for (const bad of ['dev &', '& dev', '()', '(dev', 'dev)', '!', 'a b', 'a && b', '', 'a & b | c']) {
      expect(matchesProfiles(bad, ['dev']), bad).toBeUndefined();
    }
  });

  /** ProfilesParser: `!` binds to the next operand only, so `!a & b` is `(!a) & b`. */
  it('binds ! to the next operand only', () => {
    expect(matchesProfiles('!a & b', ['b'])).toBe(true);
    expect(matchesProfiles('!a & b', ['a', 'b'])).toBe(false);
  });
});

/** Dedicated multi-profile ordering tests (spec acceptance). */
describe('multi-profile ordering', () => {
  /** A group expands right after its owner. */
  it('inserts group members right after the profile', () => {
    const r = resolveProfiles(inputs({ selected: ['dev'], groups: { dev: ['db', 'mq'] } }));
    expect(r.active).toEqual(['dev', 'db', 'mq']);
  });

  /** Nested groups expand depth-first (Profiles.expandProfiles uses a stack). */
  it('expands nested groups depth-first', () => {
    const r = resolveProfiles(inputs({ selected: ['dev', 'x'], groups: { dev: ['a', 'b'], a: ['a1'] } }));
    expect(r.active).toEqual(['dev', 'a', 'a1', 'b', 'x']);
  });

  /** A group cycle terminates, keeps each profile once, and warns. */
  it('ends a group cycle and adds a warning', () => {
    const r = resolveProfiles(inputs({ selected: ['a'], groups: { a: ['b'], b: ['a'] } }));
    expect(r.active).toEqual(['a', 'b']);
    expect(r.diagnostics.some((d) => d.severity === 'warning')).toBe(true);
  });

  /**
   * spring.profiles.include comes BEFORE the selected profiles. Source: Spring Boot
   * ConfigDataEnvironment.withProfiles passes includes as `additionalProfiles` to
   * org.springframework.boot.context.config.Profiles, whose asUniqueItemList adds
   * `additional` before the spring.profiles.active values. Hence ['common', 'dev'].
   */
  it('puts includes before selected profiles, as Spring Boot Profiles does', () => {
    const r = resolveProfiles(inputs({ selected: ['dev'], includes: ['common'] }));
    expect(r.active).toEqual(['common', 'dev']);
  });

  /** Groups of included profiles expand too, and duplicates keep first position. */
  it('expands groups of included profiles and de-duplicates', () => {
    const r = resolveProfiles(inputs({ selected: ['dev', 'common'], includes: ['common'], groups: { common: ['log'] } }));
    expect(r.active).toEqual(['common', 'log', 'dev']);
  });

  /** With nothing selected or included the default profile is used. */
  it('falls back to default profiles', () => {
    expect(resolveProfiles(inputs()).active).toEqual(['default']);
    expect(resolveProfiles(inputs({ defaultProfiles: ['local'] })).active).toEqual(['local']);
  });

  /** An include alone makes the active list non-empty, so the default is not used. */
  it('does not use default when an include exists', () => {
    expect(resolveProfiles(inputs({ includes: ['common'] })).active).toEqual(['common']);
  });

  /** The result is reported as an info diagnostic and never quotes values. */
  it('reports the active list as an info diagnostic', () => {
    const r = resolveProfiles(inputs({ selected: ['dev'] }));
    expect(r.diagnostics).toContainEqual({ severity: 'info', message: 'Active profiles: dev' });
  });

  /**
   * Profile names that could escape the config directory when interpolated into a file name (path
   * separators, `..`, NUL, drive colon) are dropped with one warning that never quotes the name; valid
   * names are kept.
   */
  it('drops path-like profile names with a warning that does not quote them', () => {
    const r = resolveProfiles(inputs({
      selected: ['../../secret', 'a/b', 'a\\b', 'c:d', 'nul\0x', 'ok'],
      groups: { ok: ['..'] },
    }));
    expect(r.active).toEqual(['ok']);
    const warnings = r.diagnostics.filter((d) => d.severity === 'warning');
    expect(warnings).toEqual([{ severity: 'warning', message: 'Ignored an invalid profile name' }]);
  });

  /** A very large group fan-out stays bounded and does not hang. */
  it('bounds expansion', () => {
    const members = Array.from({ length: 5000 }, (_, i) => `p${i}`);
    const r = resolveProfiles(inputs({ selected: ['big'], groups: { big: members } }));
    expect(r.active.length).toBeLessThanOrEqual(1000);
    expect(r.diagnostics.some((d) => d.severity === 'warning')).toBe(true);
  });
});
