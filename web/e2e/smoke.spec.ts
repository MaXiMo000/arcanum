import { expect, test } from "@playwright/test";

test("the page opens a database, splits a leaf, runs SQL and works from the keyboard", async ({ page, isMobile }) => {
  const problems: string[] = []; // console errors include Content Security Policy violations
  page.on("console", (message) => message.type() === "error" && problems.push(message.text()));
  page.on("pageerror", (error) => problems.push(error.message));
  await page.goto("/");

  // The first-minute guide: its first step grows the customers tree until the last leaf splits.
  const guide = page.getByRole("region", { name: "Watch it work." });
  await guide.getByRole("button", { name: "Insert 5 rows" }).click();
  if (isMobile) await page.getByRole("button", { name: "Lesson" }).click(); // on a phone the step showed the stage
  await expect(guide).toContainText(/\d+ splits?/);

  // The classroom dialog is modal: focus starts in it, Tab cannot leave it, and Escape closes it.
  const opener = page.getByTitle("Teach a class, or follow one with its code");
  await opener.click();
  const dialog = page.getByRole("dialog", { name: "Classroom" });
  for (let i = 0; i < 8; i++) {
    await page.keyboard.press(i % 2 ? "Shift+Tab" : "Tab");
    expect(await dialog.evaluate((element) => element.contains(document.activeElement))).toBe(true);
  }
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(opener).toBeFocused();

  // A switch is one Tab stop; the arrow keys move along it. Here they open the playground, whose first
  // example runs on the visitor's own database.
  const learn = page.getByRole("radio", { name: "Learn" });
  await learn.focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("radio", { name: "Play" })).toBeFocused();
  await expect(page.getByRole("radio", { name: "Play" })).toHaveAttribute("aria-checked", "true");
  await expect(learn).toHaveAttribute("tabindex", "-1");
  await page.getByRole("button", { name: "Run", exact: true }).click();
  if (isMobile) await page.getByRole("button", { name: "Details" }).click(); // one pane at a time on a phone
  await expect(page.getByRole("table").first().getByRole("row").nth(1)).toBeVisible();

  // Nothing is wider than the screen.
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  expect(problems).toEqual([]);
});
