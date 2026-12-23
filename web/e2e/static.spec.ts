import { expect, test } from "@playwright/test";

// The static site runs the engine in the tab (engine/local.ts): no server, and nothing fetched from elsewhere.
test("the static site's first minute: a split, a pulled plug, every row back, and a database that survives a reload", async ({ page, baseURL }) => {
  const problems: string[] = [];
  page.on("console", (message) => message.type() === "error" && problems.push(message.text()));
  page.on("pageerror", (error) => problems.push(error.message));
  page.on("request", (request) => !request.url().startsWith(new URL(baseURL!).origin) && problems.push(request.url()));
  await page.goto("./");

  // While Python loads, the seeded database is already drawn.
  await expect(page.getByRole("tab", { name: /customers/ })).toBeVisible();

  const guide = page.getByRole("region", { name: "It is running in this tab." });
  await guide.getByRole("button", { name: "Insert 5 rows" }).click();
  await expect(guide).toContainText(/\d+ splits?/);

  // The engine stops dead partway into a write transaction; a new worker recovers the database from its log.
  await guide.getByRole("button", { name: "Pull the plug" }).click();
  await expect(page.locator(".crash-result")).toContainText("No committed data lost.", { timeout: 60_000 });
  await expect(guide).toContainText("Every acknowledged row came back");
  await guide.getByRole("button", { name: "Count them yourself" }).click();
  await expect(guide).toContainText("count(*) says");

  // The database lives in the browser's private file system, so it is still there after a reload.
  await page.reload();
  await page.getByRole("radio", { name: "Play" }).click();
  await page.locator("#sql-editor-A").fill("SELECT count(*) FROM customers");
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expect(page.locator(".results")).toContainText("29"); // 24 seeded rows and 5 inserted
  expect(problems).toEqual([]);
});
