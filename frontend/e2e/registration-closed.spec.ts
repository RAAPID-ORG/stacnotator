import { test, expect } from './fixtures/annotator-fixture';

const ME = '**/api/auth/me';

/** On an invite-only instance, a person the identity provider knows but nobody
 *  invited has no account: the backend answers 403 registration_closed and the
 *  app has to say so instead of failing to load. */
test.describe('Signing in to an invite-only instance without an invite', () => {
  test('explains that an invite is needed, and lets the person in once they have one', async ({
    appPage,
  }) => {
    let invited = false;
    await appPage.route(ME, async (route) => {
      if (invited) return route.fallback();
      await route.fulfill({ status: 403, json: { detail: 'registration_closed' } });
    });

    await appPage.goto('/projects');

    await expect(
      appPage.getByRole('heading', { name: 'This instance is invite-only' })
    ).toBeVisible();
    await expect(appPage.getByTestId('project-row')).toHaveCount(0);

    invited = true;
    await Promise.all([
      appPage.waitForResponse((response) => response.url().endsWith('/api/auth/me')),
      appPage.getByRole('button', { name: 'Check again' }).click(),
    ]);

    await expect(
      appPage.getByRole('heading', { name: 'This instance is invite-only' })
    ).toHaveCount(0);
    await expect(appPage.getByTestId('project-row').first()).toBeVisible();
  });
});
