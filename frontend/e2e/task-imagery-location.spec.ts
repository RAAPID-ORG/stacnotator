import { test, expect, waitForNavIdle } from './fixtures/annotator-fixture';
import type { Page } from '@playwright/test';

// Inspect the painted raster, not the task coordinates used to draw the crosshair.
async function panelColor(page: Page, id: string) {
  return page.locator(`[data-panel-id="${id}"] .ol-viewport`).evaluate((viewport) => {
    const box = viewport.getBoundingClientRect();
    for (const canvas of viewport.querySelectorAll('canvas')) {
      const rect = canvas.getBoundingClientRect();
      if (!rect.width || !rect.height) continue;
      const x = ((box.x + box.width / 2 + 12 - rect.x) * canvas.width) / rect.width;
      const y = ((box.y + box.height / 2 + 12 - rect.y) * canvas.height) / rect.height;
      const pixel = canvas.getContext('2d')?.getImageData(x, y, 1, 1).data;
      if (pixel?.[3]) return pixel[0] > pixel[2] ? 'red' : 'blue';
    }
    return 'blank';
  });
}

test('every imagery panel moves to the next task even with view sync off', async ({
  annotationPage: page,
}) => {
  // Task 1 (30.52 E) is a few tiles west of the boundary; task 2 is east.
  await page.route('**/tiles.example.com/**', (route) => {
    const [z, x] = new URL(route.request().url()).pathname.split('/').slice(-3).map(Number);
    const color = (x / 2 ** z) * 360 - 180 < 30.54 ? 'red' : 'blue';
    return route.fulfill({
      contentType: 'image/svg+xml',
      body: `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><rect width="256" height="256" fill="${color}"/></svg>`,
    });
  });
  await page.reload();
  await waitForNavIdle(page);
  const colors = () => Promise.all(['main', '10', '20'].map((id) => panelColor(page, id)));
  await expect.poll(colors).toEqual(['red', 'red', 'red']);
  await page.keyboard.press('s');
  await expect.poll(colors).toEqual(['blue', 'blue', 'blue']);
  await waitForNavIdle(page);
  await page.keyboard.press('w');
  await expect.poll(colors).toEqual(['red', 'red', 'red']);
  await waitForNavIdle(page);
  await page.keyboard.press('l');
  await expect(page.locator('[data-tour="view-sync"]')).toHaveAttribute('aria-pressed', 'false');
  for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowRight');
  await expect.poll(colors).toEqual(['blue', 'blue', 'red']);
  await page.keyboard.press('s');
  await expect.poll(colors).toEqual(['blue', 'blue', 'blue']);
  await waitForNavIdle(page);
  await page.keyboard.press('w');
  await expect.poll(colors).toEqual(['red', 'red', 'red']);
});
