import { expect, test } from "@playwright/test";
import { flip, mockApi } from "./agentsMock";

test("published agents can save persistent chat settings", async ({ page }) => {
  const mock = await mockApi(page);
  let profile = {
    chat_enabled: false,
    internal_enabled: false,
    voicemail_enabled: false,
    callback_enabled: false,
    callback_start: "09:00",
    callback_end: "18:00",
    context_messages: 30,
    context_hours: 24,
    chat_model: null,
  };
  let revision = 0;
  mock.intercept = async (route, method, path, body) => {
    if (path !== "/profiles/receptionist/messaging") return false;
    if (method === "PUT") {
      expect(body.expected_revision).toBe(revision);
      expect(body.profile).not.toHaveProperty("audio_configured");
      profile = body.profile;
      revision++;
    }
    await route.fulfill({
      json: {
        ...profile,
        revision,
        audio_configured: false,
        chat_username: "voice-agent.receptionist",
      },
    });
    return true;
  };
  await page.goto("./#/agents/receptionist");
  await page.getByText("Agent messaging", { exact: true }).click();
  await flip(page, "Enable persistent chat");
  await expect(
    page.getByText("Chat username voice-agent.receptionist"),
  ).toBeVisible();
  await page.getByLabel("Text model ID").fill("gpt-4.1-mini");
  await flip(page, "Enable internal messaging");
  await expect(page.getByText(/need a Deepgram API key/)).toBeVisible();
  await flip(page, "Enable synthesized voicemail");
  await page.getByRole("button", { name: "Save messaging settings" }).click();
  await expect(page.getByText("Messaging settings saved.")).toBeVisible();
  expect(profile).toMatchObject({
    chat_enabled: true,
    internal_enabled: true,
    voicemail_enabled: true,
    chat_model: "gpt-4.1-mini",
    context_messages: 30,
    context_hours: 24,
  });
});

test("message activity loads attempt history and schedules a retry", async ({
  page,
}) => {
  const mock = await mockApi(page);
  let retried = false;
  mock.intercept = async (route, method, path, body) => {
    if (path === "/messages") {
      await route.fulfill({
        json: {
          items: [
            {
              id: "01".repeat(16),
              revision: 5,
              agent_id: "receptionist",
              state: retried ? "pending" : "failed",
              kind: "relay",
              channel: "chat",
              attempts: 1,
              created_at: "2026-01-03 14:15:00",
              next_at: null,
              error_code: retried ? null : "delivery_unverified",
            },
          ],
          has_more: false,
        },
      });
    } else if (path.endsWith("/attempts")) {
      await route.fulfill({
        json: {
          items: [
            {
              attempt: 1,
              channel: "chat",
              started_at: "2026-01-03 14:15:01",
              outcome: "uncertain",
              error_code: "delivery_interrupted",
            },
          ],
        },
      });
    } else if (method === "POST" && path.endsWith("/retry-message")) {
      expect(body.expected_revision).toBe(5);
      retried = true;
      await route.fulfill({ json: { scheduled: true } });
    } else return false;
    return true;
  };
  await page.goto("./#/activity");
  await page.getByRole("button", { name: "Message delivery" }).click();
  await expect(
    page.getByRole("cell", { name: "Failed", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Attempt history" }).click();
  await expect(
    page
      .getByRole("listitem")
      .filter({ hasText: /Uncertain.*Delivery interrupted/ }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Retry delivery" }).click();
  await expect(
    page.getByRole("cell", { name: "Pending", exact: true }),
  ).toBeVisible();
});
