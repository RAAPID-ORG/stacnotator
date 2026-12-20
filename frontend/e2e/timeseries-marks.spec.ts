import { test, expect, waitForNavIdle } from './fixtures/annotator-fixture';
import { MOCK_CAMPAIGN_WITH_TIMESERIES, SLICE_2024_01, SLICE_2024_06 } from './fixtures/mock-data';

type Page = import('@playwright/test').Page;

const HARVEST = { id: 1, title: 'Harvest', type: 'date', required: true };
const SEASON = { id: 2, title: 'Season', type: 'daterange', required: false };
const PHENOLOGY = {
  id: 3,
  title: 'Phenology',
  type: 'timeline',
  required: false,
  options: [
    { id: 1, name: 'Green-up' },
    { id: 2, name: 'Peak' },
  ],
};
const H1 = { start: '2024-01-01', end: '2024-06-30', name: 'H1' };
const H2 = { start: '2024-07-01', end: '2024-12-31', name: 'H2' };
const LAND_COVER = {
  id: 4,
  title: 'Land cover',
  type: 'timeline',
  required: true,
  options: [
    { id: 1, name: 'Forest' },
    { id: 2, name: 'Cropland' },
  ],
  periods: [H1, H2],
};

async function loadWithFields(page: Page, fields: object[]): Promise<void> {
  await page.route('**/api/campaigns/*/detailed', (route) =>
    route.fulfill({
      json: {
        ...MOCK_CAMPAIGN_WITH_TIMESERIES,
        settings: { ...MOCK_CAMPAIGN_WITH_TIMESERIES.settings, form_fields: fields },
      },
    })
  );
  await page.reload();
  await page.waitForSelector('[data-time-lanes]', { timeout: 15_000 });
  await waitForNavIdle(page);
}

const lane = (page: Page, title: string) => page.locator(`[data-time-lane="${title}"]`);
const option = (page: Page, name: string) => page.getByRole('menuitemradio', { name });
const mainSliceBtn = (page: Page) =>
  page.locator('[data-tour="map-controls"] button[title^="Select time slice"]');

/** Press at one fraction of a lane's width and release at another. */
async function dragLane(page: Page, title: string, from: number, to = from): Promise<void> {
  const track = lane(page, title).locator('[data-time-lane-track]');
  await track.scrollIntoViewIfNeeded();
  const box = await track.boundingBox();
  if (!box) throw new Error(`no lane for ${title}`);
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width * from, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * to, y, { steps: 4 });
  await page.mouse.up();
}

async function turnSnappingOff(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Chart options' }).click();
  await page.getByRole('switch', { name: 'Snap marks to imagery' }).click();
  await page.getByRole('button', { name: 'Chart options' }).click();
}

test.describe('Answering dated questions over the time series', () => {
  test('a click in a date lane answers with the imagery date and shows that imagery', async ({
    annotationPage: page,
  }) => {
    await loadWithFields(page, [HARVEST, SEASON]);
    await dragLane(page, 'Harvest', 0.7);

    await expect(lane(page, 'Harvest').locator('[data-time-mark]')).toHaveCount(1);
    await expect(page.locator('[data-form-field-id="1"] input')).toHaveValue(
      SLICE_2024_06.start_date
    );
    await expect(mainSliceBtn(page)).toContainText(SLICE_2024_06.name);

    await page.getByRole('button', { name: 'Clear Harvest' }).click();
    await expect(page.locator('[data-form-field-id="1"] input')).toHaveValue('');
  });

  test('a drag marks a period, snapped to the imagery it spans', async ({
    annotationPage: page,
  }) => {
    await loadWithFields(page, [HARVEST, SEASON]);
    await dragLane(page, 'Season', 0.1, 0.7);

    const inputs = page.locator('[data-form-field-id="2"] input');
    await expect(inputs.nth(0)).toHaveValue(SLICE_2024_01.start_date);
    await expect(inputs.nth(1)).toHaveValue(SLICE_2024_06.end_date);
  });

  test('timeline marks take an option, can change it, and are submitted with the task', async ({
    annotationPage: page,
  }) => {
    await loadWithFields(page, [PHENOLOGY]);
    await turnSnappingOff(page);

    await dragLane(page, 'Phenology', 0.2, 0.4);
    await option(page, 'Green-up').click();
    await dragLane(page, 'Phenology', 0.6);
    await option(page, 'Green-up').click();
    await dragLane(page, 'Phenology', 0.8);
    await page.keyboard.press('Escape');

    const marks = lane(page, 'Phenology').locator('[data-time-mark]');
    await expect(marks).toHaveCount(2);
    await marks.nth(1).click();
    await option(page, 'Peak').click();
    await expect(page.locator('[data-form-field-id="3"] [data-timeline-summary]')).toHaveText(
      '2 marked'
    );

    await page.locator('[data-label-id="1"]').first().click();
    const saved = page.waitForRequest(/\/annotate$/);
    await page.getByRole('button', { name: 'Submit', exact: true }).click();
    const timeline = (await saved).postDataJSON().form_values['3'];
    expect(timeline.map((entry: { option: number }) => entry.option)).toEqual([1, 2]);
    expect(timeline[0].start < timeline[0].end).toBe(true);
    expect(timeline[1].start).toBe(timeline[1].end);
  });

  test('fixed periods each take one answer, and a required field waits for all of them', async ({
    annotationPage: page,
  }) => {
    await loadWithFields(page, [LAND_COVER]);
    await page.locator('[data-label-id="1"]').first().click();
    const submit = page.getByRole('button', { name: 'Submit', exact: true });

    await page.locator('[data-time-period="H1"]').click();
    await option(page, 'Forest').click();
    await submit.click();
    await expect(page.getByText('Missing required: Land cover')).toBeVisible();
    await expect(page.locator('[data-time-lane="Land cover"] [data-time-lane-status]')).toHaveText(
      '1 of 2'
    );

    await page.locator('[data-time-period="H2"]').click();
    await option(page, 'Forest').click();
    await page.locator('[data-time-period="H2"]').click();
    await option(page, 'Cropland').click();
    await expect(page.locator('[data-form-field-id="4"] [data-timeline-summary]')).toHaveText(
      '2 of 2 periods answered'
    );

    const saved = page.waitForRequest(/\/annotate$/);
    await submit.click();
    expect((await saved).postDataJSON().form_values['4']).toEqual([
      { start: H1.start, end: H1.end, option: 1 },
      { start: H2.start, end: H2.end, option: 2 },
    ]);
  });
});
