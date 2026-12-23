import { defineStore } from "pinia";
import { shallowRef } from "vue";

type Option = { id: string; label: string };
export type MonitoringListState = {
  periodFilter: Option[];
  from: string;
  to: string;
  windowEnd: Date;
  agentFilter: Option[];
  providerFilter: Option[];
  outcomeFilter: Option[];
  search: string;
  page: number;
  pageSize: number;
  openedRun: string;
  // Distance of the opened row from the top of the window, when it is shown.
  rowTop?: number;
  scrollY: number;
};

// The Monitoring list as it was when a call was opened, for the way back.
// It stays in memory: search terms can be phone numbers, so they are not
// written to the URL or to the browser storage.
export const useMonitoringList = defineStore("monitoringList", () => {
  const saved = shallowRef<MonitoringListState>();
  return { saved };
});
