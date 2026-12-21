import { test, expect, waitForNavIdle } from './fixtures/annotator-fixture';
import { MOCK_CAMPAIGN } from './fixtures/mock-data';

const YIELD = {
  id: 1,
  title: 'Yield',
  type: 'number',
  required: false,
  ask_comment: true,
  ask_confidence: true,
};

test('a comment and a confidence on a field are submitted beside its answer', async ({
  annotationPage: page,
}) => {
  await page.route('**/api/campaigns/*/detailed', (route) =>
    route.fulfill({
      json: {
        ...MOCK_CAMPAIGN,
        settings: { ...MOCK_CAMPAIGN.settings, form_fields: [YIELD] },
      },
    })
  );
  await page.reload();
  const field = page.locator('[data-form-field-id="1"]');
  await field.waitFor({ timeout: 15_000 });
  await waitForNavIdle(page);

  await field.locator('input').first().fill('4');
  await field.getByRole('radio', { name: '2' }).click();
  await field.getByRole('button', { name: 'Add comment' }).click();
  await field.getByLabel('Comment on Yield').fill('rough estimate');

  await page.locator('[data-label-id="1"]').first().click();
  const saved = page.waitForRequest(/\/annotate$/);
  await page.getByRole('button', { name: 'Submit', exact: true }).click();
  expect((await saved).postDataJSON().form_values).toEqual({
    '1': 4,
    '1:confidence': 2,
    '1:comment': 'rough estimate',
  });
});
