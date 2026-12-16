import { expect, test } from "@playwright/test";

test("the page opens a database, runs SQL and keeps keyboard focus in its dialogs", async ({ page, isMobile }) => {
  const problems: string[] = []; // console errors include Content Security Policy violations
  page.on("console", (message) => message.type() === "error" && problems.push(message.text()));
  page.on("pageerror", (error) => problems.push(error.message));
  await page.goto("/");

  // The intro is a modal dialog: focus starts on its main action and wraps around its controls both ways.
  const intro = page.getByRole("dialog", { name: /See inside a database/ });
  await expect(intro.getByRole("button", { name: "Start the course" })).toBeFocused();
  for (const key of ["Tab", "Tab", "Tab"]) await page.keyboard.press(key);
  await expect(intro.getByRole("button", { name: "Close" })).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(intro.getByRole("button", { name: "Pull the plug" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(intro).toBeHidden();

  // The visitor's own database opens, and the playground's first example runs on it.
  await expect(page.getByText("Opening your database…")).toHaveCount(0);
  await page.getByRole("radio", { name: "Play" }).click();
  await page.getByRole("button", { name: "Run", exact: true }).click();
  if (isMobile) await page.getByRole("button", { name: "Details" }).click(); // one pane at a time on a phone
  await expect(page.getByRole("table").first().getByRole("row").nth(1)).toBeVisible();

  // Nothing is wider than the screen.
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  expect(problems).toEqual([]);
});
