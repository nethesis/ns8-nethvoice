import { expect, test } from "@playwright/test";
import { choose, consultationDraft, drawer, flip, mockApi, profile } from "./agentsMock";

const text = {
  en: { transfer: "Transfer calls", attended: /Consult before connecting/, single: "Colleagues are consulted by Private assistant.", save: "Save draft" },
  it: { transfer: "Trasferisci chiamate", attended: /Consulta prima di collegare/, single: "I colleghi vengono consultati da Private assistant.", save: "Salva bozza" },
};
for (const language of ["en", "it"] as const) {
  test(`attended transfer is explicitly enabled and saved per agent (${language})`, async ({ page }) => {
    const mock = await mockApi(page, { assistants: [{ agent_id: "internal", name: "Private assistant", workflow_version: 1 }] }, language);
    const original = structuredClone(mock.profiles.receptionist.draft);
    await page.goto("./#/agents/receptionist");
    const labels = text[language];
    await expect(page.getByRole("radio", { name: labels.attended })).toBeVisible();
    expect(mock.requests).toEqual([]);
    await page.getByRole("radio", { name: labels.attended }).check();
    // The only published assistant is selected by itself.
    await expect(page.getByText(labels.single, { exact: true })).toBeVisible();
    await page.getByRole("button", { name: labels.save, exact: true }).click();
    await expect.poll(() => mock.requests).toEqual(["PUT /profiles/receptionist"]);
    const draft = mock.profiles.receptionist.draft;
    expect(draft).toMatchObject({ contract_version: 9, role: "public", consultation: { mode: "attended", phone: true, chat: false, assistant_id: "internal" } });
    expect(draft.tool_bindings[1].config).toEqual(original.tool_bindings[1].config);
    expect(draft.tool_bindings[1].tool_version).toBe(3);
    // Transfer to people belongs to Transfer calls.
    await flip(page, labels.transfer);
    await expect(page.getByRole("radio", { name: labels.attended })).toHaveCount(0);
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
}

test("internal assistant has its own configuration and no public PBX tools", async ({ page }) => {
  const mock = await mockApi(page, { profiles: { receptionist: profile() } });
  await page.goto("./#/agents");
  await page.getByRole("button", { name: "Create agent", exact: true }).click();
  await choose(page, "Agent type", /^Internal consultation assistant/);
  await page.getByLabel("Name", { exact: true }).fill("Private assistant");
  await drawer(page).getByRole("button", { name: "Next", exact: true }).click();
  await expect(page.getByRole("checkbox", { name: "Transfer calls", exact: true })).toHaveCount(0);
  await page.getByLabel(/^Chat model ID/).fill("synthetic-text-model");
  await drawer(page).getByRole("button", { name: "Cancel", exact: true }).click();
  await page.getByRole("dialog").filter({ hasText: "Unsaved changes" }).getByRole("button", { name: "Save draft", exact: true }).click();
  await expect.poll(() => mock.profiles.agent_new?.draft?.chat_model).toBe("synthetic-text-model");
  const saved = mock.profiles.agent_new.draft;
  expect(saved.role).toBe("consultation");
  expect(saved.tool_bindings.every((binding: { enabled: boolean }) => !binding.enabled)).toBe(true);
  // Its page has no Tools section and explains its role.
  await page.locator("main table").getByRole("link", { name: "Private assistant", exact: true }).click();
  await expect(page.getByText(/It handles private consultations only/)).toBeVisible();
  await expect(page.getByRole("heading", { name: "Tools", exact: true })).toHaveCount(0);
});

test("chat consultation follows the model of the published assistant", async ({ page }) => {
  const published = (model: string, chat_model: string | null) => ({ ...consultationDraft(), workflow_version: 1, chat_model, conversation: { ...consultationDraft().conversation, model } });
  const assistant = profile({ agent_id: "internal", name: "Private assistant", agent_type: "consultation", kind: "custom", workflow_version: 1, enabled: true, published: published("gpt-live-1", null) });
  const mock = await mockApi(page, { assistants: [{ agent_id: "internal", name: "Private assistant", workflow_version: 1 }], profiles: { receptionist: profile(), internal: assistant } });
  await page.goto("./#/agents/receptionist");
  await page.getByRole("radio", { name: /Consult before connecting/ }).check();
  const chat = page.getByRole("checkbox", { name: "Chat message", exact: true });
  // GPT Live 1 answers the chat with its text model.
  await expect(chat).toBeEnabled();
  await expect(page.getByText(/Sends a message to the colleague in the NethVoice CTI chat/)).toBeVisible();
  await expect(page.getByText(/needs a chat model ID or GPT Live 1/)).toHaveCount(0);
  // A SIP Realtime assistant without a chat model cannot.
  mock.profiles.internal = { ...assistant, published: published("gpt-realtime-2.1", null) };
  await page.reload();
  await page.getByRole("radio", { name: /Consult before connecting/ }).check();
  await expect(chat).toBeDisabled();
  await expect(page.getByText("Not available: Private assistant has no text model for chat. Set its Chat model ID, or use GPT Live 1.1 as its voice model.")).toBeVisible();
  // With a chat model it can.
  mock.profiles.internal = { ...assistant, published: published("gpt-realtime-2.1", "synthetic-text-model") };
  await page.reload();
  await page.getByRole("radio", { name: /Consult before connecting/ }).check();
  await expect(chat).toBeEnabled();
});

test("chat consultation uses catalog availability without an assistant profile", async ({ page }) => {
  const mock = await mockApi(page, {
    chatEnabled: false,
    assistants: [{ agent_id: "internal", name: "Private assistant", workflow_version: 1, model: "gpt-live-1", chat_model: null }],
  });
  const attended = page.getByRole("radio", { name: /Consult before connecting/ });
  const chat = page.getByRole("checkbox", { name: "Chat message", exact: true });
  await page.goto("./#/agents/receptionist");
  await attended.check();
  await expect(chat).toBeDisabled();
  await expect(page.getByText("Enable NethVoice chat in Integrations to use chat consultation.")).toBeVisible();
  mock.chatEnabled = true;
  mock.assistants[0].model = "gpt-realtime-2.1";
  await page.reload();
  await attended.check();
  await expect(chat).toBeDisabled();
  await expect(page.getByText(/Private assistant has no text model for chat/)).toBeVisible();
  mock.assistants[0].chat_model = "synthetic-text-model";
  await page.reload();
  await attended.check();
  await expect(chat).toBeEnabled();
});

test("consultation channels explain that chat comes first", async ({ page }) => {
  await mockApi(page, {
    assistants: [{ agent_id: "internal", name: "Private assistant", workflow_version: 1, model: "gpt-live-1", chat_model: null }],
  });
  await page.goto("./#/agents/receptionist");
  await page.getByRole("radio", { name: /Consult before connecting/ }).check();
  const info = page.getByRole("button", { name: "More information about Consult the colleague by" });
  // The explanation is available whatever channels are selected.
  await expect(info).toBeVisible();
  await page.getByRole("checkbox", { name: "Chat message", exact: true }).check();
  await expect(info).toBeVisible();
  await info.hover();
  await expect(page.getByText(/If you select both, the assistant writes to the colleague in the chat first/)).toBeVisible();
});
