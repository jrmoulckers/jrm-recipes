import type { APIRequestContext, APIResponse, Locator, Page } from '@playwright/test';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { gotoSeededRecipe, SEEDED_RECIPE_SLUG } from '../../tests/e2e/recipe-paths';

const { headingVisible, browserExpect } = vi.hoisted(() => {
  const headingVisible = vi.fn<() => Promise<void>>();
  return {
    headingVisible,
    browserExpect: vi.fn(() => ({ toBeVisible: headingVisible })),
  };
});

vi.mock('@playwright/test', () => ({ expect: browserExpect }));

const canonicalPath = `/recipes/seed-owner/${SEEDED_RECIPE_SLUG}`;

function response(body: unknown, status = 200) {
  const text = vi.fn<APIResponse['text']>().mockResolvedValue(String(body));
  const json = vi.fn<APIResponse['json']>().mockResolvedValue(body);
  const boundary: Partial<APIResponse> = {
    ok: () => status >= 200 && status < 300,
    status: () => status,
    text,
    json,
  };
  return { value: boundary as APIResponse, text, json };
}

function fixture() {
  const sitemap = response(
    `<urlset><url><loc>http://localhost:3000${canonicalPath}</loc></url></urlset>`,
  );
  const health = response({ db: 'ok' });
  const get = vi.fn<Page['request']['get']>().mockImplementation(async (url) => {
    if (url === '/sitemap.xml') return sitemap.value;
    if (url === '/api/health') return health.value;
    throw new Error(`Unexpected request: ${url}`);
  });
  const heading = {} as Locator;
  const getByRole = vi.fn<Page['getByRole']>().mockReturnValue(heading);
  const goto = vi.fn<Page['goto']>().mockResolvedValue(null);
  const waitForTimeout = vi.fn<Page['waitForTimeout']>().mockResolvedValue();
  const request: Partial<APIRequestContext> = { get };
  const boundary: Partial<Page> = {
    request: request as APIRequestContext,
    getByRole,
    goto,
    waitForTimeout,
    url: () => `http://localhost:3000${canonicalPath}?view=full`,
  };
  return {
    page: boundary as Page,
    get,
    getByRole,
    goto,
    waitForTimeout,
    heading,
    sitemap,
    health,
  };
}

describe('gotoSeededRecipe (#1302)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    headingVisible.mockResolvedValue();
  });

  it('resolves canonical UI without an irrelevant rejecting health request', async () => {
    const f = fixture();
    f.get.mockImplementation(async (url) => {
      if (url === '/api/health') throw new Error('health socket hang up');
      if (url === '/sitemap.xml') return f.sitemap.value;
      throw new Error(`Unexpected request: ${url}`);
    });

    await expect(gotoSeededRecipe(f.page)).resolves.toBe(canonicalPath);

    expect(f.get.mock.calls).toEqual([['/sitemap.xml']]);
    expect(f.goto).toHaveBeenCalledWith(canonicalPath);
    expect(f.getByRole).toHaveBeenCalledWith('heading', { level: 1 });
    expect(browserExpect).toHaveBeenCalledWith(f.heading);
    expect(headingVisible).toHaveBeenCalledExactlyOnceWith();
    expect(f.waitForTimeout).not.toHaveBeenCalled();
  });

  it('returns null only after unresolved navigation and explicit not_configured', async () => {
    const f = fixture();
    f.sitemap.text.mockResolvedValue('<urlset></urlset>');
    f.health.json.mockResolvedValue({ db: 'not_configured' });

    await expect(gotoSeededRecipe(f.page)).resolves.toBeNull();

    expect(f.get.mock.calls).toEqual([
      ['/sitemap.xml'],
      ['/sitemap.xml'],
      ['/sitemap.xml'],
      ['/sitemap.xml'],
      ['/sitemap.xml'],
      ['/api/health'],
    ]);
    expect(f.waitForTimeout.mock.calls).toEqual([[1000], [1000], [1000], [1000]]);
    expect(f.goto).not.toHaveBeenCalled();
  });

  it.each([
    ['configured', { db: 'ok' }, 200],
    ['degraded', { db: 'degraded' }, 503],
    ['ambiguous', {}, 200],
    ['malformed', null, 200],
  ] as const)(
    'does not skip an unresolved recipe with %s diagnosis',
    async (_name, body, status) => {
      const f = fixture();
      f.sitemap.text.mockResolvedValue('<urlset></urlset>');
      const health = response(body, status);
      f.get.mockImplementation(async (url) => {
        if (url === '/sitemap.xml') return f.sitemap.value;
        if (url === '/api/health') return health.value;
        throw new Error(`Unexpected request: ${url}`);
      });

      await expect(gotoSeededRecipe(f.page)).rejects.toThrow(
        'a database IS configured, so this is a real failure',
      );
      expect(f.get).toHaveBeenCalledTimes(6);
    },
  );

  it('does not skip when the unresolved health response cannot be decoded', async () => {
    const f = fixture();
    f.sitemap.text.mockResolvedValue('<urlset></urlset>');
    f.health.json.mockRejectedValue(new SyntaxError('invalid health JSON'));

    await expect(gotoSeededRecipe(f.page)).rejects.toThrow('a database IS configured');
  });

  it.each(['sitemap', 'health', 'navigation', 'heading'] as const)(
    'propagates %s failure instead of skipping',
    async (boundary) => {
      const f = fixture();
      const failure = new Error(`${boundary} failure`);
      if (boundary === 'sitemap') f.get.mockRejectedValue(failure);
      if (boundary === 'health') {
        f.sitemap.text.mockResolvedValue('<urlset></urlset>');
        f.get.mockImplementation(async (url) => {
          if (url === '/api/health') throw failure;
          if (url === '/sitemap.xml') return f.sitemap.value;
          throw new Error(`Unexpected request: ${url}`);
        });
      }
      if (boundary === 'navigation') f.goto.mockRejectedValue(failure);
      if (boundary === 'heading') headingVisible.mockRejectedValue(failure);

      await expect(gotoSeededRecipe(f.page)).rejects.toBe(failure);
      expect(f.get).toHaveBeenCalledTimes(boundary === 'health' ? 6 : 1);
    },
  );
});
