// Match saved drafts and published snapshots to the current catalog.
export const LIVE = "gpt-live-1.1";

export function currentModel(model?: string | null) {
  if (model === "gpt-live-1") return LIVE;
  if (model === "gpt-realtime-2") return "gpt-realtime-2.1";
  return model;
}
