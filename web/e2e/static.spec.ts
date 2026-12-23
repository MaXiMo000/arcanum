import { expect, test } from "@playwright/test";

// The static site runs the engine in the tab (engine/local.ts): no server, and nothing fetched from elsewhere.
test("the static site runs the engine in the tab, survives a pulled plug and keeps its data across a reload", async ({ page, baseURL }) => {
  const problems: string[] = [];
  page.on("console", (message) => message.type() === "error" && problems.push(message.text()));
  page.on("pageerror", (error) => problems.push(error.message));
  page.on("request", (request) => !request.url().startsWith(new URL(baseURL!).origin) && problems.push(request.url()));
  await page.addInitScript(() => localStorage.setItem("arcanum.intro-seen", "1"));
  const results = page.locator(".results");
  const run = async (sql: string, expected: string) => {
    await page.locator("#sql-editor-A").fill(sql);
    await page.getByRole("button", { name: "Run", exact: true }).click();
    await expect(results).toContainText(expected);
  };

  await page.goto("./");
  await page.getByRole("radio", { name: "Play" }).click();
  await run("INSERT INTO customers VALUES (100, 'Zed', 'Kyoto')", "INSERT 1");

  // The engine stops dead partway into a write transaction; a new worker recovers the database from its log.
  await page.getByRole("button", { name: "Pull the plug" }).click();
  await expect(page.locator(".crash-result")).toContainText("No committed data lost.", { timeout: 60_000 });
  await page.getByRole("button", { name: "Close" }).click();
  await run("SELECT city FROM customers WHERE id = 100", "Kyoto");

  // The database lives in the browser's private file system, so it is still there after a reload.
  await page.reload();
  await run("SELECT city FROM customers WHERE id = 100", "Kyoto");
  expect(problems).toEqual([]);
});
