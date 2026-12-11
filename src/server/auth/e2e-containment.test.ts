/**
 * Guards for the two containment conditions #698 removed (issue #783).
 *
 * The #783 severity argument named four conditions and claimed three still
 * held. Two did. The other two were absent — one because #698 pointed the
 * fixture at a demo persona, and one (`E2E_IDENTITY_SELECTOR`) because it had
 * never been implemented at all, in this repository, at any point.
 *
 * That is the failure worth guarding against. Both conditions were stated in
 * prose — a doc comment and an issue body — and prose does not fail CI, so a
 * condition could be described as holding for as long as anyone kept reading
 * the description instead of the code. These tests are the structural home
 * those two properties never had.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  DEV_CO_COOK,
  DEV_IDENTITIES,
  DEV_IDENTITY_COOKIE,
  DEV_USER,
  DEV_SIGNED_OUT,
  isE2eIdentity,
  isIdentitySelectorEnabled,
  resolveDevIdentity,
} from '~/server/auth/dev-user';

describe('condition 3: the selector is off unless explicitly enabled', () => {
  it('is disabled when the flag is unset', () => {
    expect(isIdentitySelectorEnabled(undefined)).toBe(false);
  });

  it('is disabled for every value other than exactly "1"', () => {
    const rejected = ['', '0', 'true', 'yes', '2', ' 1', '1 ', 'TRUE'];
    let checked = 0;

    for (const value of rejected) {
      expect(isIdentitySelectorEnabled(value)).toBe(false);
      checked += 1;
    }

    // Hand-written, deliberately not `rejected.length`: comparing the counter to
    // the array it came from is a tautology that passes on an empty array, which
    // is the exact defect this guards (#809).
    expect(checked).toBe(8);
  });

  it('is enabled only by "1"', () => {
    expect(isIdentitySelectorEnabled('1')).toBe(true);
  });

  it('is not readable from a client bundle', () => {
    // NEXT_PUBLIC_ variables are inlined into client JavaScript at build time.
    // Naming this flag that way would ship the switch to every browser, so the
    // prefix is part of the security property rather than a style choice.
    expect('E2E_IDENTITY_SELECTOR'.startsWith('NEXT_PUBLIC_')).toBe(false);
  });
});

describe('condition 4: the fixture identity is not a demo persona', () => {
  it("does not reuse a seeded demo user's id", () => {
    // seed_usr_rosa carries demo ratings, comments and suggestions. Selecting
    // an identity that owns content is impersonation with a history attached,
    // which is strictly worse than an identity that owns nothing.
    expect(DEV_CO_COOK.id).not.toBe('seed_usr_rosa');
    expect(DEV_CO_COOK.id).not.toMatch(/^seed_/);
  });

  it("is marked as E2E-only, which is what the shared seed's guard matches", () => {
    expect(isE2eIdentity(DEV_CO_COOK)).toBe(true);
  });

  it("does not collide with the dev-bypass user's namespace", () => {
    expect(DEV_CO_COOK.id).not.toBe(DEV_USER.id);
    expect(DEV_CO_COOK.slug).not.toBe(DEV_USER.slug);
    expect(DEV_CO_COOK.handle).not.toBe(DEV_USER.handle);
    expect(DEV_CO_COOK.email).not.toBe(DEV_USER.email);
  });

  it('leaves the dev-bypass user seedable by the shared seed', () => {
    // DEV_USER is not an E2E fixture — it is the local dev account, and the
    // demo seed must keep creating it. A guard that swept it up would break
    // `pnpm db:seed` for everyone, so pin the asymmetry.
    expect(isE2eIdentity(DEV_USER)).toBe(false);
  });
});

describe("the E2E specs' restated literals match the real identity", () => {
  // The spec cannot import ~/server/auth/dev-user (Playwright transforms it,
  // and the import would pull the schema barrel into the test process), so it
  // restates the values. #698 restated them too and left only a "must match"
  // comment to hold them together — which is exactly the kind of prose promise
  // that #783 found had quietly stopped being true. Read them back instead.
  const specPaths = [
    join(process.cwd(), 'tests/e2e/co-creator.spec.ts'),
    join(process.cwd(), 'tests/e2e/auth-dev-bypass.spec.ts'),
  ];
  const specs = specPaths.map((path) => ({ path, source: readFileSync(path, 'utf8') }));
  const spec = specs[0]!.source;

  const literal = (name: string, source = spec, path = specPaths[0]!): string => {
    // Quote-agnostic: the spec is read as source text, so pinning this to `"`
    // makes the guard a hostage of the formatter's `singleQuote` setting
    // rather than of the values it is meant to pin.
    const match = new RegExp(`const ${name} = ['"]([^'"]*)['"]`).exec(source);
    // Anti-vacuity: a renamed constant must fail loudly rather than compare
    // undefined against undefined and pass.
    expect(match, `${name} not found in ${path}`).not.toBeNull();
    return match![1]!;
  };

  it('pins the co-cook id', () => {
    expect(literal('CO_COOK_ID')).toBe(DEV_CO_COOK.id);
  });

  it('pins the co-cook name and slug', () => {
    expect(literal('CO_COOK_NAME')).toBe(DEV_CO_COOK.name);
    expect(literal('CO_COOK_SLUG')).toBe(DEV_CO_COOK.slug);
  });

  it('pins the selector cookie', () => {
    expect(literal('DEV_IDENTITY_COOKIE')).toBe(DEV_IDENTITY_COOKIE);
  });

  it('pins the identities and selector cookie used by the ownership E2E spec', () => {
    const { path, source } = specs[1]!;
    expect(literal('DEV_IDENTITY_COOKIE', source, path)).toBe(DEV_IDENTITY_COOKIE);
    expect(literal('CO_COOK_ID', source, path)).toBe(DEV_CO_COOK.id);
    expect(literal('OWNER_ID', source, path)).toBe(DEV_USER.id);
  });

  it('pins the guest sentinel and cookie used by the import regression', () => {
    const path = join(process.cwd(), 'tests/e2e/bug-1209.spec.ts');
    const source = readFileSync(path, 'utf8');
    expect(literal('DEV_IDENTITY_COOKIE', source, path)).toBe(DEV_IDENTITY_COOKIE);
    expect(literal('GUEST_IDENTITY', source, path)).toBe(DEV_SIGNED_OUT);
  });

  it('pins the guest sentinel and cookie used by the print selection regression', () => {
    const path = join(process.cwd(), 'tests/e2e/bug-1215.spec.ts');
    const source = readFileSync(path, 'utf8');
    expect(literal('DEV_IDENTITY_COOKIE', source, path)).toBe(DEV_IDENTITY_COOKIE);
    expect(literal('GUEST_IDENTITY', source, path)).toBe(DEV_SIGNED_OUT);
  });

  it('pins the guest sentinel and cookie used by the Journal regression', () => {
    const path = join(process.cwd(), 'tests/e2e/bug-1200.spec.ts');
    const source = readFileSync(path, 'utf8');
    expect(literal('DEV_IDENTITY_COOKIE', source, path)).toBe(DEV_IDENTITY_COOKIE);
    expect(literal('GUEST_IDENTITY', source, path)).toBe(DEV_SIGNED_OUT);
    expect(literal('CO_COOK_ID', source, path)).toBe(DEV_CO_COOK.id);
  });

  it('pins the guest and authenticated selectors used by the follow regression', () => {
    const path = join(process.cwd(), 'tests/e2e/bug-1202.spec.ts');
    const source = readFileSync(path, 'utf8');
    expect(literal('DEV_IDENTITY_COOKIE', source, path)).toBe(DEV_IDENTITY_COOKIE);
    expect(literal('GUEST_IDENTITY', source, path)).toBe(DEV_SIGNED_OUT);
    expect(literal('OWNER_ID', source, path)).toBe(DEV_USER.id);
  });

  it('leaves no stale reference to the demo persona', () => {
    expect(spec).not.toContain('aunt-rosa');
    expect(spec).not.toContain('seed_usr_rosa');
  });
});

describe('the allowlist stays closed', () => {
  it('serves exactly the two known identities', () => {
    expect(DEV_IDENTITIES).toEqual([DEV_USER, DEV_CO_COOK]);
  });

  it('resolves unknown and hostile values to the default, never an error', () => {
    const hostile = [
      undefined,
      null,
      '',
      'seed_usr_rosa',
      'seed_usr_gran',
      "' OR 1=1 --",
      '../../etc/passwd',
    ];
    let checked = 0;

    for (const value of hostile) {
      expect(resolveDevIdentity(value)).toBe(DEV_USER);
      checked += 1;
    }

    // Hand-written for the same reason as above (#809).
    expect(checked).toBe(7);
  });

  it('still resolves the co-cook by its own id', () => {
    // Anti-vacuity: if this fails, every assertion above passes for the
    // uninteresting reason that resolution is broken for all inputs.
    expect(resolveDevIdentity(DEV_CO_COOK.id)).toBe(DEV_CO_COOK);
  });

  it('denies authentication for the explicit guest fixture without adding an identity', () => {
    expect(resolveDevIdentity(DEV_SIGNED_OUT)).toBeNull();
    expect(DEV_IDENTITIES).toEqual([DEV_USER, DEV_CO_COOK]);
    for (const value of ['E2E_SIGNED_OUT', ' e2e_signed_out ', 'signed-out']) {
      expect(resolveDevIdentity(value)).toBe(DEV_USER);
    }
  });
});
