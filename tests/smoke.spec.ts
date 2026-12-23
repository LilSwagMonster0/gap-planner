import { test, expect } from "@playwright/test";

test("root redirects to /map", async ({ page }) => {
  const resp = await page.goto("/");
  expect(resp?.status()).toBe(200);
  await expect(page).toHaveURL(/\/map$/);
});

test("/map loads with the seed plan", async ({ page }) => {
  await page.goto("/map");
  // The MapLibre canvas takes a moment to mount; wait for the add-location bar.
  await expect(page.getByPlaceholder(/Add a location/)).toBeVisible({ timeout: 10_000 });
});

test("/tasks shows seeded tasks", async ({ page }) => {
  await page.goto("/tasks");
  await expect(page.getByText("Pin Tomorrowland Thailand exact dates")).toBeVisible({ timeout: 10_000 });
});

test("/chat shows the empty-state hint", async ({ page }) => {
  await page.goto("/chat");
  await expect(page.getByText(/Compass/)).toBeVisible({ timeout: 10_000 });
});

test("api/trip returns the seeded plan", async ({ request }) => {
  const resp = await request.get("/api/trip");
  expect(resp.ok()).toBeTruthy();
  const data = await resp.json();
  expect(data.trip).toBeDefined();
  expect(data.locations.length).toBeGreaterThan(8);
  expect(data.edges.length).toBeGreaterThan(0);
});

test("api/tasks returns the seeded P0 tasks", async ({ request }) => {
  const resp = await request.get("/api/tasks");
  expect(resp.ok()).toBeTruthy();
  const data = await resp.json();
  const p0 = data.filter((t: any) => t.priority === "P0");
  expect(p0.length).toBeGreaterThanOrEqual(4);
});

test("creating a session via API works", async ({ request }) => {
  const resp = await request.post("/api/sessions", { data: { title: "smoke session" } });
  expect(resp.ok()).toBeTruthy();
  const s = await resp.json();
  expect(s.id).toBeDefined();
  // Cleanup
  await request.delete(`/api/sessions/${s.id}`);
});
