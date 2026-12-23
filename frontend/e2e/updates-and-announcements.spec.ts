import type { Page } from '@playwright/test';
import { test, expect } from './fixtures/annotator-fixture';
import { MOCK_USER } from './fixtures/mock-data';

const LIVE = {
  id: 5,
  message: 'Maintenance on Friday from 14:00 UTC.',
  level: 'warning',
  starts_at: null,
  ends_at: null,
  created_at: '2026-12-01T10:00:00Z',
};

/** Puts the browser back to "acknowledged nothing since" once, so the
 *  acknowledgement itself survives a reload. */
const forgetUpdates = (page: Page, seenThrough: string) =>
  page.addInitScript((date) => {
    if (sessionStorage.getItem('updates-forgotten')) return;
    sessionStorage.setItem('updates-forgotten', '1');
    localStorage.setItem(
      'updates-seen',
      JSON.stringify({ state: { seenThrough: date }, version: 0 })
    );
  }, seenThrough);

test.describe("What's new", () => {
  test('greets a returning user once and stays reachable from Help & guides', async ({
    appPage,
  }) => {
    await forgetUpdates(appPage, '2000-01-01');
    await appPage.goto('/projects');

    const dialog = appPage.getByTestId('whats-new');
    await expect(dialog.locator('[data-update]').first()).toBeVisible();
    await dialog.getByRole('button', { name: 'Got it' }).click();
    await expect(dialog).toHaveCount(0);

    await appPage.reload();
    await appPage.getByRole('link', { name: 'Help & guides' }).click();
    await expect(dialog).toHaveCount(0);

    await appPage.getByRole('link', { name: "What's new" }).click();
    await expect(appPage).toHaveURL(/\/updates$/);
    await expect(appPage.locator('[data-update]').first()).toBeVisible();
  });
});

test.describe('Announcements', () => {
  test('a live announcement shows on every page until it is dismissed', async ({ appPage }) => {
    await appPage.route('**/api/announcements', (route) => route.fulfill({ json: [LIVE] }));
    await appPage.goto('/projects');

    const banner = appPage.locator('[data-announcement="5"]');
    await expect(banner).toHaveText(LIVE.message);
    await expect(banner).toHaveAttribute('data-level', 'warning');

    await appPage.goto('/help');
    await banner.getByRole('button', { name: 'Dismiss announcement' }).click();
    await expect(banner).toHaveCount(0);

    await Promise.all([appPage.waitForResponse('**/api/announcements'), appPage.reload()]);
    await expect(appPage.getByRole('link', { name: 'Help & guides' })).toBeVisible();
    await expect(banner).toHaveCount(0);
  });

  test('a platform admin posts an announcement', async ({ appPage }) => {
    const posted: unknown[] = [];
    let all: unknown[] = [];
    await appPage.route('**/api/auth/me', (route) =>
      route.fulfill({ json: { ...MOCK_USER, is_platform_admin: true } })
    );
    await appPage.route('**/api/announcements/all', (route) => route.fulfill({ json: all }));
    await appPage.route('**/api/announcements', async (route) => {
      if (route.request().method() !== 'POST') return route.fulfill({ json: all });
      posted.push(route.request().postDataJSON());
      all = [{ ...LIVE, level: 'info' }];
      await route.fulfill({ status: 201, json: all[0] });
    });

    await appPage.goto('/admin');
    await appPage.getByRole('tab', { name: 'Announcements' }).click();
    await appPage.getByRole('button', { name: 'New announcement' }).click();
    const editor = appPage.getByTestId('announcement-editor');
    await editor.getByLabel('Message').fill(LIVE.message);
    await editor.getByRole('button', { name: 'Save' }).click();

    await expect(appPage.locator('[data-announcement-row="5"]')).toContainText(LIVE.message);
    await expect(appPage.locator('[data-announcement="5"]')).toHaveText(LIVE.message);
    expect(posted).toEqual([
      { message: LIVE.message, level: 'info', starts_at: null, ends_at: null },
    ]);
  });
});
