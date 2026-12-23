import { defineStore } from "pinia";
import { shallowRef, watch } from "vue";
import { auth } from "../api";

type Option = { id: string; label: string };
export type MonitoringListState = {
  user: string;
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
  // Another account signed in from another tab must not get the search of the
  // previous one. A session that expires and resumes keeps the list.
  watch(
    () => auth.user,
    (user) => {
      if (user && saved.value?.user !== user) saved.value = undefined;
    },
    { flush: "sync" },
  );
  return { saved };
});
