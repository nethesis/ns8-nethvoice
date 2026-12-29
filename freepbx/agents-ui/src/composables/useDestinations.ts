import { useQuery } from "@tanstack/vue-query";
import { request } from "../api";
import type { DescriptionOverride, DestinationPage } from "../types";

export type Destination = { id: string; name: string; number: string };
export type DestinationSelection = {
  extensions: Record<string, string>;
  queues: Record<string, string>;
};

export const MAX_ROUTING_DESCRIPTIONS = 100;

export function routingDescriptions(
  selection: DestinationSelection,
): DescriptionOverride[] {
  return Object.entries({ ...selection.extensions, ...selection.queues })
    .filter(([, text]) => text.trim())
    .map(([destination_id, description]) => ({
      destination_id,
      description: description.trim(),
    }));
}

async function inventory(type: string): Promise<Destination[]> {
  const items: Destination[] = [];
  let offset: number | null = 0;
  while (offset !== null) {
    const page: DestinationPage = await request<DestinationPage>(
      "GET",
      "/destinations",
      undefined,
      { query: "", offset, limit: 100, type },
    );
    for (const row of page.items)
      if (row.available)
        items.push({
          id: row.id,
          name: row.name,
          number: row.id.split(":")[1],
        });
    offset = page.next_offset ?? null;
  }
  return items;
}

export function useDestinations(type: "extension" | "queue") {
  return useQuery({
    queryKey: ["destinations", "inventory", type],
    queryFn: () => inventory(type),
  });
}
