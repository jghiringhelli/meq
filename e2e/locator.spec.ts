import { test, expect } from '@playwright/test';
import { trackErrors, startNewGame } from './helpers';

test('locator panel lists tokens and clicking a row highlights the location', async ({ page }) => {
  const errors = trackErrors(page);
  await page.goto('/');
  await startNewGame(page);

  const panel = page.getByTestId('locator');
  await expect(panel).toBeVisible();
  await panel.getByRole('tab', { name: 'Phases' }).click();
  await expect(page.getByTestId('locator-phases')).toBeVisible();

  await panel.getByRole('tab', { name: 'Tokens' }).click();
  const row = panel.getByTestId('locator-row').first();
  await expect(row).toBeVisible();
  const loc = await row.getAttribute('data-loc');
  await row.click();
  await expect(page.locator(`[data-testid="loc-highlight"][data-loc="${loc}"]`)).toHaveCount(1);

  await panel.getByRole('button', { name: 'Minimize locator' }).click();
  await expect(page.getByRole('button', { name: /Locator/ })).toBeVisible();
  expect(errors).toEqual([]);
});
