<!--
  Copyright (C) 2023 Nethesis S.r.l.
  SPDX-License-Identifier: GPL-3.0-or-later
-->
<template>
  <cv-grid fullWidth>
    <cv-row>
      <cv-column class="page-title">
        <h2>{{ $t("status.title") }}</h2>
      </cv-column>
    </cv-row>
    <cv-row v-if="!isAppConfigured">
      <cv-column>
        <ResumeConfigNotification />
      </cv-column>
    </cv-row>
    <cv-row v-if="portsMigration.length && !portsMigrationSeen">
      <cv-column class="ports-migration-notification">
        <NsInlineNotification
          kind="warning"
          :title="$t('status.ports_changed_title')"
          :description="$t('status.ports_changed_description')"
          :actionLabel="$t('status.view_changed_ports')"
          :showCloseButton="true"
          @action="isPortsMigrationModalShown = true"
          @close="dismissPortsMigration"
        />
      </cv-column>
    </cv-row>
    <cv-row v-if="error.getStatus">
      <cv-column>
        <NsInlineNotification
          kind="error"
          :title="$t('action.get-status')"
          :description="error.getStatus"
          :showCloseButton="false"
        />
      </cv-column>
    </cv-row>
    <cv-row v-if="error.listBackupRepositories">
      <cv-column>
        <NsInlineNotification
          kind="error"
          :title="$t('action.list-backup-repositories')"
          :description="error.listBackupRepositories"
          :showCloseButton="false"
        />
      </cv-column>
    </cv-row>
    <cv-row v-if="error.listBackups">
      <cv-column>
        <NsInlineNotification
          kind="error"
          :title="$t('action.list-backups')"
          :description="error.listBackups"
          :showCloseButton="false"
        />
      </cv-column>
    </cv-row>
    <cv-row>
      <cv-column>
        <!-- card grid -->
        <div
          class="
            card-grid
            grid-cols-1
            md:grid-cols-2
            xl:grid-cols-3
            3xl:grid-cols-4
          "
        >
          <!-- nethvoice host -->
          <NsInfoCard
            light
            :title="$t('status.nethvoice_host')"
            :description="
              configuration && configuration.nethvoice_host
                ? configuration.nethvoice_host
                : $t('status.not_configured')
            "
            :icon="Wikis32"
            :loading="!configuration"
            class="min-height-card"
          >
            <template slot="content">
              <div class="card-rows">
                <div class="card-row">
                  <NsButton
                    kind="ghost"
                    :icon="Launch20"
                    :disabled="!configuration || !configuration.nethvoice_host"
                    @click="goToNethvoiceWebapp"
                  >
                    {{ $t("status.open_nethvoice") }}
                  </NsButton>
                </div>
              </div>
            </template>
          </NsInfoCard>
          <!-- nethcti host -->
          <NsInfoCard
            light
            :title="$t('status.nethvoice_cti_host')"
            :description="
              configuration && configuration.nethcti_ui_host
                ? configuration.nethcti_ui_host
                : $t('status.not_configured')
            "
            :icon="Wikis32"
            :loading="!configuration"
            class="min-height-card"
          >
            <template slot="content">
              <div class="card-rows">
                <div class="card-row">
                  <NsButton
                    kind="ghost"
                    :icon="Launch20"
                    :disabled="!configuration || !configuration.nethcti_ui_host"
                    @click="goToCtiWebapp"
                  >
                    {{ $t("status.open_nethvoice_cti") }}
                  </NsButton>
                </div>
              </div>
            </template>
          </NsInfoCard>
          <!-- application -->
          <NsInfoCard
            light
            :title="status.instance || '-'"
            :description="$t('status.application')"
            :icon="Application32"
            :loading="loading.getStatus"
            class="min-height-card"
          >
            <template slot="content">
              <div class="card-rows">
                <div class="card-row">
                  <NsButton
                    kind="ghost"
                    :icon="Restart20"
                    :disabled="loading.getStatus || !status.node"
                    @click="isShownRestartModuleModal = true"
                  >
                    {{ $t("status.restart_application") }}
                  </NsButton>
                </div>
              </div>
            </template>
          </NsInfoCard>
          <!-- nethvoice proxy -->
          <NsInfoCard
            light
            :title="proxyModuleId || $t('status.not_configured')"
            description="NethVoice Proxy"
            :icon="Application32"
            :loading="loading.getDefaults"
            class="min-height-card"
          >
            <template slot="content">
              <div class="card-rows">
                <div class="card-row">
                  <NsButton
                    kind="ghost"
                    :icon="ArrowRight20"
                    :disabled="!proxyModuleId"
                    @click="goToAppPage(proxyModuleId, 'status')"
                  >
                    {{ $t("status.go_to_nethvoice_proxy") }}
                  </NsButton>
                </div>
              </div>
            </template>
          </NsInfoCard>
          <!-- account provider -->
          <NsInfoCard
            light
            :title="
              configuration && configuration.user_domain
                ? configuration.user_domain
                : $t('status.not_configured')
            "
            :description="$t('settings.user_domain')"
            :icon="Events32"
            :loading="!configuration"
            :wrapTitle="true"
            class="min-height-card"
          >
            <template slot="content">
              <div class="card-rows">
                <div class="card-row">
                  <NsButton
                    kind="ghost"
                    :icon="ArrowRight20"
                    @click="goToDomainsAndUsers"
                  >
                    {{ $t("status.go_to_domains_and_users") }}
                  </NsButton>
                </div>
              </div>
            </template>
          </NsInfoCard>
          <!-- installation node -->
          <NsInfoCard
            light
            :title="installationNodeTitle"
            :titleTooltip="installationNodeTitleTooltip"
            :description="$t('status.installation_node')"
            :icon="Chip32"
            :loading="loading.getStatus"
            class="min-height-card"
          >
            <template slot="content">
              <div class="card-rows">
                <div class="card-row">
                  <NsButton
                    kind="ghost"
                    :icon="ArrowRight20"
                    @click="goToNodeDetails()"
                  >
                    {{ $t("status.go_to_node_details") }}
                  </NsButton>
                </div>
              </div>
            </template>
          </NsInfoCard>
          <!-- recordings storage -->
          <NsInfoCard
            light
            :title="recordingsStorageTitle"
            :titleTooltip="recordingsStorageTitleTooltip"
            :description="$t('status.recordings_storage')"
            :icon="VmdkDisk32"
            :loading="loading.getRecordingsStorage"
            :isErrorShown="!!error.getRecordingsStorage"
            :errorTitle="$t('action.get-recordings-storage')"
            :errorDescription="error.getRecordingsStorage"
            class="min-height-card"
          >
            <template slot="content">
              <!-- keep the root element: NsInfoCard checks the content slot only once -->
              <div class="recordings-storage">
                <template v-if="recordingsStorage">
                  <div class="mg-bottom-sm">
                    {{
                      $t(
                        "status.recordings_storage_usage",
                        recordingsStorageUsage
                      )
                    }}
                  </div>
                  <NsProgressBar
                    :value="recordingsStorageUsage.percentage"
                    :warningThreshold="70"
                    :dangerThreshold="90"
                    :useStatusColors="true"
                    :useHealthyColor="false"
                  />
                </template>
              </div>
            </template>
          </NsInfoCard>
          <!-- backup -->
          <NsBackupCard
            :title="core.$t('backup.title')"
            :noBackupMessage="core.$t('backup.no_backup_configured')"
            :goToBackupLabel="core.$t('backup.go_to_backup')"
            :repositoryLabel="core.$t('backup.repository')"
            :statusLabel="core.$t('common.status')"
            :statusSuccessLabel="core.$t('common.success')"
            :statusNotRunLabel="core.$t('backup.backup_has_not_run_yet')"
            :statusErrorLabel="core.$t('error.error')"
            :completedLabel="core.$t('backup.completed')"
            :durationLabel="core.$t('backup.duration')"
            :totalSizeLabel="core.$t('backup.total_size')"
            :totalFileCountLabel="core.$t('backup.total_file_count')"
            :backupDisabledLabel="core.$t('common.disabled')"
            :showMoreLabel="core.$t('common.show_more')"
            :multipleUncertainStatusLabel="
              core.$t('backup.some_backups_failed_or_are_pending')
            "
            :moduleId="instanceName"
            :moduleUiName="instanceLabel"
            :repositories="backupRepositories"
            :backups="backups"
            :loading="loading.listBackupRepositories || loading.listBackups"
            :coreContext="core"
            light
          />
          <!-- system logs -->
          <NsSystemLogsCard
            :title="core.$t('system_logs.card_title')"
            :description="
              core.$t('system_logs.card_description', {
                name: instanceLabel || instanceName,
              })
            "
            :buttonLabel="core.$t('system_logs.card_button_label')"
            :router="core.$router"
            context="module"
            :moduleId="instanceName"
            light
          />
        </div>
      </cv-column>
    </cv-row>
    <!-- services -->
    <cv-row>
      <cv-column class="page-subtitle">
        <h4>{{ $t("status.failed_services") }}</h4>
      </cv-column>
    </cv-row>
    <cv-row v-if="!loading.getStatus">
      <cv-column v-if="!status.services.length">
        <cv-tile light>
          <NsEmptyState :title="$t('status.no_services')"> </NsEmptyState>
        </cv-tile>
      </cv-column>
      <cv-column v-else-if="!failedServices.length">
        <cv-tile light>
          <NsEmptyState :title="$t('status.all_services_running')">
            <template #pictogram>
              <CircleCheckPictogram />
            </template>
          </NsEmptyState>
        </cv-tile>
      </cv-column>
      <cv-column v-else>
        <div
          class="
            card-grid
            grid-cols-1
            md:grid-cols-2
            xl:grid-cols-3
            3xl:grid-cols-4
          "
        >
          <NsSystemdServiceCard
            v-for="service in failedServices"
            :key="service.name"
            light
            class="min-height-card"
            :serviceName="service.name"
            :active="service.active"
            :failed="service.failed"
            :enabled="service.enabled"
            :icon="Cube32"
          />
        </div>
      </cv-column>
    </cv-row>
    <cv-row v-else>
      <cv-column :md="4" :max="4">
        <cv-tile light>
          <cv-skeleton-text
            :paragraph="true"
            :line-count="4"
          ></cv-skeleton-text>
        </cv-tile>
      </cv-column>
    </cv-row>
    <!-- internal service details -->
    <cv-row>
      <cv-column class="page-subtitle">
        <h4>{{ $t("status.internal_service_details") }}</h4>
      </cv-column>
    </cv-row>
    <cv-row v-if="error.getPortsList">
      <cv-column>
        <NsInlineNotification
          kind="error"
          :title="$t('action.get-ports-list')"
          :description="error.getPortsList"
          :showCloseButton="false"
        />
      </cv-column>
    </cv-row>
    <cv-row>
      <cv-column>
        <cv-tile light>
          <NsDataTable
            :allRows="ports"
            :columns="i18nPortsTableColumns"
            :rawColumns="portsTableColumns"
            :sortable="true"
            :pageSizes="[10, 25, 50]"
            :overflow-menu="false"
            isSearchable
            :searchPlaceholder="$t('status.search_service_details')"
            :searchClearLabel="core.$t('common.clear_search')"
            :noSearchResultsLabel="core.$t('common.no_search_results')"
            :noSearchResultsDescription="
              core.$t('common.no_search_results_description')
            "
            :itemsPerPageLabel="core.$t('pagination.items_per_page')"
            :rangeOfTotalItemsLabel="core.$t('pagination.range_of_total_items')"
            :ofTotalPagesLabel="core.$t('pagination.of_total_pages')"
            :backwardText="core.$t('pagination.previous_page')"
            :forwardText="core.$t('pagination.next_page')"
            :pageNumberLabel="core.$t('pagination.page_number')"
            :isLoading="loading.getPortsList"
            @updatePage="portsTablePage = $event"
          >
            <template slot="data">
              <cv-data-table-row
                v-for="(row, rowIndex) in portsTablePage"
                :key="`${rowIndex}`"
                :value="`${rowIndex}`"
              >
                <cv-data-table-cell>{{ row.name }}</cv-data-table-cell>
                <cv-data-table-cell>{{ row.port }}</cv-data-table-cell>
                <cv-data-table-cell>{{ row.protocol }}</cv-data-table-cell>
              </cv-data-table-row>
            </template>
            <template slot="empty-state">
              <NsEmptyState :title="$t('status.no_service_details')" />
            </template>
          </NsDataTable>
        </cv-tile>
      </cv-column>
    </cv-row>
    <!-- images -->
    <cv-row>
      <cv-column class="page-subtitle">
        <h4>{{ $tc("status.app_images", 2) }}</h4>
      </cv-column>
    </cv-row>
    <cv-row>
      <cv-column>
        <cv-tile light>
          <div v-if="!loading.getStatus">
            <NsEmptyState
              v-if="!status.images.length"
              :title="$t('status.no_images')"
            >
            </NsEmptyState>
            <NsDataTable
              v-else
              :allRows="status.images"
              :columns="i18nImagesTableColumns"
              :rawColumns="imagesTableColumns"
              :sortable="true"
              :pageSizes="[5, 10, 25, 50, 100]"
              :overflow-menu="false"
              isSearchable
              :searchPlaceholder="$t('status.search_images')"
              :searchClearLabel="core.$t('common.clear_search')"
              :noSearchResultsLabel="core.$t('common.no_search_results')"
              :noSearchResultsDescription="
                core.$t('common.no_search_results_description')
              "
              :itemsPerPageLabel="core.$t('pagination.items_per_page')"
              :rangeOfTotalItemsLabel="
                core.$t('pagination.range_of_total_items')
              "
              :ofTotalPagesLabel="core.$t('pagination.of_total_pages')"
              :backwardText="core.$t('pagination.previous_page')"
              :forwardText="core.$t('pagination.next_page')"
              :pageNumberLabel="core.$t('pagination.page_number')"
              @updatePage="imagesTablePage = $event"
            >
              <template slot="data">
                <cv-data-table-row
                  v-for="(row, rowIndex) in imagesTablePage"
                  :key="`${rowIndex}`"
                  :value="`${rowIndex}`"
                >
                  <cv-data-table-cell>
                    <span>
                      {{ row.name }}
                    </span>
                  </cv-data-table-cell>
                  <cv-data-table-cell>
                    <span>{{ row.size }}</span>
                  </cv-data-table-cell>
                  <cv-data-table-cell>
                    <span>{{ row.created }}</span>
                  </cv-data-table-cell>
                </cv-data-table-row>
              </template>
            </NsDataTable>
          </div>
          <cv-skeleton-text
            v-else
            :paragraph="true"
            :line-count="5"
          ></cv-skeleton-text>
        </cv-tile>
      </cv-column>
    </cv-row>
    <!-- volumes -->
    <cv-row>
      <cv-column class="page-subtitle">
        <h4>{{ $tc("status.app_volumes", 2) }}</h4>
      </cv-column>
    </cv-row>
    <cv-row>
      <cv-column>
        <cv-tile light>
          <div v-if="!loading.getStatus">
            <NsEmptyState
              v-if="!status.volumes.length"
              :title="$t('status.no_volumes')"
            >
            </NsEmptyState>
            <NsDataTable
              v-else
              :allRows="status.volumes"
              :columns="i18nVolumesTableColumns"
              :rawColumns="volumesTableColumns"
              :sortable="true"
              :pageSizes="[5, 10, 25, 50, 100]"
              :overflow-menu="false"
              isSearchable
              :searchPlaceholder="$t('status.search_volumes')"
              :searchClearLabel="core.$t('common.clear_search')"
              :noSearchResultsLabel="core.$t('common.no_search_results')"
              :noSearchResultsDescription="
                core.$t('common.no_search_results_description')
              "
              :itemsPerPageLabel="core.$t('pagination.items_per_page')"
              :rangeOfTotalItemsLabel="
                core.$t('pagination.range_of_total_items')
              "
              :ofTotalPagesLabel="core.$t('pagination.of_total_pages')"
              :backwardText="core.$t('pagination.previous_page')"
              :forwardText="core.$t('pagination.next_page')"
              :pageNumberLabel="core.$t('pagination.page_number')"
              @updatePage="volumesTablePage = $event"
            >
              <template slot="data">
                <cv-data-table-row
                  v-for="(row, rowIndex) in volumesTablePage"
                  :key="`${rowIndex}`"
                  :value="`${rowIndex}`"
                >
                  <cv-data-table-cell>
                    <span>
                      {{ row.name }}
                    </span>
                  </cv-data-table-cell>
                  <cv-data-table-cell>
                    <span>{{ row.mount }}</span>
                  </cv-data-table-cell>
                  <cv-data-table-cell>
                    <span>{{ row.created }}</span>
                  </cv-data-table-cell>
                </cv-data-table-row>
              </template>
            </NsDataTable>
          </div>
          <cv-skeleton-text
            v-else
            :paragraph="true"
            :line-count="10"
          ></cv-skeleton-text>
        </cv-tile>
      </cv-column>
    </cv-row>
    <RestartModuleModal
      :visible="isShownRestartModuleModal"
      :node="status.node"
      @hide="isShownRestartModuleModal = false"
      @restart-completed="getRecordingsStorage"
    />
    <NsModal
      size="default"
      :visible="isPortsMigrationModalShown"
      @modal-hidden="isPortsMigrationModalShown = false"
      @primary-click="isPortsMigrationModalShown = false"
    >
      <template slot="title">{{
        $t("status.ports_changed_modal_title")
      }}</template>
      <template slot="content">
        <p class="ports-migration-modal-intro">
          {{ $t("status.ports_changed_modal_description") }}
        </p>
        <table class="ports-migration-table">
          <thead>
            <tr>
              <th>{{ $t("status.service") }}</th>
              <th>{{ $t("status.protocol") }}</th>
              <th>{{ $t("status.old_port") }}</th>
              <th class="arrow-col" aria-hidden="true"></th>
              <th>{{ $t("status.new_port") }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(row, i) in portsMigration" :key="`mig-${i}`">
              <td>{{ row.service }}</td>
              <td class="protocol-cell">{{ row.protocol }}</td>
              <td class="old-port">{{ row.old }}</td>
              <td class="arrow-col" aria-hidden="true">&rarr;</td>
              <td>
                <span class="new-port">{{ row.new }}</span>
              </td>
            </tr>
          </tbody>
        </table>
      </template>
      <template slot="primary-button">{{ $t("status.close") }}</template>
    </NsModal>
  </cv-grid>
</template>

<script>
import to from "await-to-js";
import { mapState, mapActions } from "vuex";
import {
  QueryParamService,
  TaskService,
  IconService,
  UtilService,
  PageTitleService,
} from "@nethserver/ns8-ui-lib";
import ResumeConfigNotification from "@/components/first-configuration/ResumeConfigNotification.vue";
import RestartModuleModal from "@/components/RestartModuleModal.vue";
import Restart20 from "@carbon/icons-vue/es/restart/20";
import VmdkDisk32 from "@carbon/icons-vue/es/vmdk-disk/32";

export default {
  name: "Status",
  components: { ResumeConfigNotification, RestartModuleModal },
  mixins: [
    TaskService,
    QueryParamService,
    IconService,
    UtilService,
    PageTitleService,
  ],
  pageTitle() {
    return this.$t("status.title") + " - " + this.appName;
  },
  data() {
    return {
      q: {
        page: "status",
      },
      urlCheckInterval: null,
      isRedirectChecked: false,
      redirectTimeout: 0,
      status: {
        instance: "",
        services: [],
        images: [],
        volumes: [],
      },
      backupRepositories: [],
      backups: [],
      ports: [],
      Restart20,
      VmdkDisk32,
      recordingsStorage: null,
      isShownRestartModuleModal: false,
      proxyModuleId: "",
      imagesTablePage: [],
      imagesTableColumns: ["name", "size", "created"],
      volumesTablePage: [],
      volumesTableColumns: ["name", "mount", "created"],
      portsTablePage: [],
      portsTableColumns: ["name", "port", "protocol"],
      portsMigration: [],
      portsMigrationSeen: true,
      isPortsMigrationModalShown: false,
      loading: {
        getStatus: false,
        listBackupRepositories: false,
        listBackups: false,
        getDefaults: false,
        getPortsList: false,
        getPortsMigration: false,
        dismissPortsMigration: false,
        getRecordingsStorage: false,
      },
      error: {
        getStatus: "",
        listBackupRepositories: "",
        listBackups: "",
        getDefaults: "",
        getPortsList: "",
        getPortsMigration: "",
        dismissPortsMigration: "",
        getRecordingsStorage: "",
      },
    };
  },
  computed: {
    ...mapState([
      "instanceName",
      "instanceLabel",
      "core",
      "appName",
      "configuration",
      "isAppConfigured",
      "isShownFirstConfigurationModal",
    ]),
    installationNodeTitle() {
      if (this.status && this.status.node) {
        if (this.status.node_ui_name) {
          return this.status.node_ui_name;
        } else {
          return this.$t("status.node") + " " + this.status.node;
        }
      } else {
        return "-";
      }
    },
    installationNodeTitleTooltip() {
      if (this.status && this.status.node_ui_name) {
        return this.$t("status.node") + " " + this.status.node;
      } else {
        return "";
      }
    },
    recordingsStorageTitle() {
      if (!this.recordingsStorage) {
        return "-";
      }
      if (!this.recordingsStorage.additional_disk) {
        return this.$t("status.default_volume");
      }
      return this.recordingsStorage.label || this.recordingsStorage.path;
    },
    recordingsStorageTitleTooltip() {
      // show the mount point when the title is the disk label
      if (
        this.recordingsStorage &&
        this.recordingsStorage.additional_disk &&
        this.recordingsStorage.label
      ) {
        return this.recordingsStorage.path;
      }
      return "";
    },
    recordingsStorageUsage() {
      const storage = this.recordingsStorage || {};
      const size = Number(storage.size);
      const available = Number(storage.available);
      // (size - available) / size, like the volume selector of the core
      const percentage =
        size > 0 && Number.isFinite(available)
          ? Math.round(((size - available) / size) * 100)
          : 0;
      return {
        available: this.$options.filters.byteFormat(storage.available),
        total: this.$options.filters.byteFormat(storage.size),
        percentage,
      };
    },
    i18nPortsTableColumns() {
      return this.portsTableColumns.map((col) => {
        return this.$t(`status.${col}`);
      });
    },
    i18nImagesTableColumns() {
      return this.imagesTableColumns.map((col) => {
        return this.$t(`status.${col}`);
      });
    },
    i18nVolumesTableColumns() {
      return this.volumesTableColumns.map((col) => {
        return this.$t(`status.${col}`);
      });
    },
    failedServices() {
      if (!this.status || !this.status.services) {
        return [];
      }
      return this.status.services.filter((service) => service.failed);
    },
  },
  beforeRouteEnter(to, from, next) {
    next((vm) => {
      vm.watchQueryData(vm);
      vm.urlCheckInterval = vm.initUrlBindingForApp(vm, vm.q.page);
    });
  },
  beforeRouteLeave(to, from, next) {
    clearInterval(this.urlCheckInterval);
    next();
  },
  mounted() {
    this.redirectTimeout = setTimeout(
      () => (this.isRedirectChecked = true),
      200
    );
  },
  beforeUnmount() {
    clearTimeout(this.redirectTimeout);
  },
  created() {
    this.getStatus();
    this.listBackupRepositories();
    this.getDefaults();
    this.getPortsList();
    this.getPortsMigration();
    this.getRecordingsStorage();
  },
  methods: {
    ...mapActions(["setInstanceStatusInStore", "setDefaultsInStore"]),
    async getStatus() {
      this.loading.getStatus = true;
      this.error.getStatus = "";
      const taskAction = "get-status";
      const eventId = this.getUuid();

      // register to task error
      this.core.$root.$once(
        `${taskAction}-aborted-${eventId}`,
        this.getStatusAborted
      );

      // register to task completion
      this.core.$root.$once(
        `${taskAction}-completed-${eventId}`,
        this.getStatusCompleted
      );

      const res = await to(
        this.createModuleTaskForApp(this.instanceName, {
          action: taskAction,
          extra: {
            title: this.$t("action." + taskAction),
            isNotificationHidden: true,
            eventId,
          },
        })
      );
      const err = res[0];

      if (err) {
        console.error(`error creating task ${taskAction}`, err);
        this.error.getStatus = this.getErrorMessage(err);
        this.loading.getStatus = false;
        return;
      }
    },
    getStatusAborted(taskResult, taskContext) {
      console.error(`${taskContext.action} aborted`, taskResult);
      this.error.getStatus = this.$t("error.generic_error");
      this.loading.getStatus = false;
    },
    getStatusCompleted(taskContext, taskResult) {
      this.status = taskResult.output;
      // save status to vuex store: useful for first configuration modal
      this.setInstanceStatusInStore(this.status);
      this.loading.getStatus = false;
    },
    async listBackupRepositories() {
      this.loading.listBackupRepositories = true;
      this.error.listBackupRepositories = "";
      const taskAction = "list-backup-repositories";
      const eventId = this.getUuid();

      // register to task error
      this.core.$root.$once(
        `${taskAction}-aborted-${eventId}`,
        this.listBackupRepositoriesAborted
      );

      // register to task completion
      this.core.$root.$once(
        `${taskAction}-completed-${eventId}`,
        this.listBackupRepositoriesCompleted
      );

      const res = await to(
        this.createClusterTaskForApp({
          action: taskAction,
          extra: {
            title: this.$t("action." + taskAction),
            isNotificationHidden: true,
            eventId,
          },
        })
      );
      const err = res[0];

      if (err) {
        console.error(`error creating task ${taskAction}`, err);
        this.error.listBackupRepositories = this.getErrorMessage(err);
        this.loading.listBackupRepositories = false;
        return;
      }
    },
    listBackupRepositoriesAborted(taskResult, taskContext) {
      console.error(`${taskContext.action} aborted`, taskResult);
      this.error.listBackupRepositories = this.$t("error.generic_error");
      this.loading.listBackupRepositories = false;
    },
    listBackupRepositoriesCompleted(taskContext, taskResult) {
      let backupRepositories = taskResult.output.repositories.sort(
        this.sortByProperty("name")
      );
      this.backupRepositories = backupRepositories;
      this.loading.listBackupRepositories = false;
      this.listBackups();
    },
    async listBackups() {
      this.loading.listBackups = true;
      this.error.listBackups = "";
      const taskAction = "list-backups";
      const eventId = this.getUuid();

      // register to task error
      this.core.$root.$once(
        `${taskAction}-aborted-${eventId}`,
        this.listBackupsAborted
      );

      // register to task completion
      this.core.$root.$once(
        `${taskAction}-completed-${eventId}`,
        this.listBackupsCompleted
      );

      const res = await to(
        this.createClusterTaskForApp({
          action: taskAction,
          extra: {
            title: this.$t("action." + taskAction),
            isNotificationHidden: true,
            eventId,
          },
        })
      );
      const err = res[0];

      if (err) {
        console.error(`error creating task ${taskAction}`, err);
        this.error.listBackups = this.getErrorMessage(err);
        this.loading.listBackups = false;
        return;
      }
    },
    listBackupsAborted(taskResult, taskContext) {
      console.error(`${taskContext.action} aborted`, taskResult);
      this.error.listBackups = this.$t("error.generic_error");
      this.loading.listBackups = false;
    },
    listBackupsCompleted(taskContext, taskResult) {
      let backups = taskResult.output.backups;
      backups.sort(this.sortByProperty("name"));

      // get repository name
      for (const backup of backups) {
        const repo = this.backupRepositories.find(
          (r) => r.id == backup.repository
        );

        if (repo) {
          backup.repoName = repo.name;
        }
      }
      this.backups = backups;
      this.loading.listBackups = false;
    },
    goToNethvoiceWebapp() {
      window.open(`https://${this.configuration.nethvoice_host}`, "_blank");
    },
    goToCtiWebapp() {
      window.open(`https://${this.configuration.nethcti_ui_host}`, "_blank");
    },
    async getDefaults() {
      this.loading.getDefaults = true;
      const taskAction = "get-defaults";
      const eventId = this.getUuid();

      // register to task error
      this.core.$root.$once(
        `${taskAction}-aborted-${eventId}`,
        this.getDefaultsAborted
      );

      // register to task completion
      this.core.$root.$once(
        `${taskAction}-completed-${eventId}`,
        this.getDefaultsCompleted
      );

      const res = await to(
        this.createModuleTaskForApp(this.instanceName, {
          action: taskAction,
          extra: {
            title: this.$t("action." + taskAction),
            isNotificationHidden: true,
            eventId,
          },
        })
      );
      const err = res[0];

      if (err) {
        console.error(`error creating task ${taskAction}`, err);
        this.error.getDefaults = this.getErrorMessage(err);
        this.loading.getDefaults = false;
        return;
      }
    },
    getDefaultsAborted(taskResult, taskContext) {
      console.error(`${taskContext.action} aborted`, taskResult);
      this.error.getDefaults = this.$t("error.generic_error");
      this.loading.getDefaults = false;
    },
    getDefaultsCompleted(taskContext, taskResult) {
      const defaults = taskResult.output;

      // save defaults to vuex store
      this.setDefaultsInStore(defaults);

      if (defaults.proxy_status.proxy_installed) {
        this.proxyModuleId = defaults.proxy_status.module_id;
      }
      this.loading.getDefaults = false;
    },
    async getPortsList() {
      this.loading.getPortsList = true;
      this.error.getPortsList = "";
      const taskAction = "get-ports-list";
      const eventId = this.getUuid();

      this.core.$root.$once(
        `${taskAction}-aborted-${eventId}`,
        this.getPortsListAborted
      );
      this.core.$root.$once(
        `${taskAction}-completed-${eventId}`,
        this.getPortsListCompleted
      );

      const res = await to(
        this.createModuleTaskForApp(this.instanceName, {
          action: taskAction,
          extra: {
            title: this.$t("action." + taskAction),
            isNotificationHidden: true,
            eventId,
          },
        })
      );
      const err = res[0];

      if (err) {
        console.error(`error creating task ${taskAction}`, err);
        this.error.getPortsList = this.getErrorMessage(err);
        this.loading.getPortsList = false;
        return;
      }
    },
    getPortsListAborted(taskResult, taskContext) {
      console.error(`${taskContext.action} aborted`, taskResult);
      this.error.getPortsList = this.$t("error.generic_error");
      this.loading.getPortsList = false;
    },
    getPortsListCompleted(taskContext, taskResult) {
      this.ports = taskResult.output;
      this.loading.getPortsList = false;
    },
    async getPortsMigration() {
      this.loading.getPortsMigration = true;
      this.error.getPortsMigration = "";
      const taskAction = "get-port-migration-status";
      const eventId = this.getUuid();

      this.core.$root.$once(
        `${taskAction}-aborted-${eventId}`,
        this.getPortsMigrationAborted
      );
      this.core.$root.$once(
        `${taskAction}-completed-${eventId}`,
        this.getPortsMigrationCompleted
      );

      const res = await to(
        this.createModuleTaskForApp(this.instanceName, {
          action: taskAction,
          extra: {
            title: this.$t("action." + taskAction),
            isNotificationHidden: true,
            eventId,
          },
        })
      );
      const err = res[0];

      if (err) {
        console.error(`error creating task ${taskAction}`, err);
        this.error.getPortsMigration = this.getErrorMessage(err);
        this.loading.getPortsMigration = false;
        return;
      }
    },
    getPortsMigrationAborted(taskResult, taskContext) {
      console.error(`${taskContext.action} aborted`, taskResult);
      this.error.getPortsMigration = this.$t("error.generic_error");
      this.loading.getPortsMigration = false;
    },
    getPortsMigrationCompleted(taskContext, taskResult) {
      this.portsMigration = taskResult.output.migration || [];
      this.portsMigrationSeen = taskResult.output.seen;
      this.loading.getPortsMigration = false;
    },
    async dismissPortsMigration() {
      // Optimistically hide the banner, then persist the "seen" flag
      this.portsMigrationSeen = true;
      this.loading.dismissPortsMigration = true;
      this.error.dismissPortsMigration = "";
      const taskAction = "set-port-migration-status";
      const eventId = this.getUuid();

      this.core.$root.$once(
        `${taskAction}-completed-${eventId}`,
        this.dismissPortsMigrationCompleted
      );

      const res = await to(
        this.createModuleTaskForApp(this.instanceName, {
          action: taskAction,
          data: {
            seen: true,
          },
          extra: {
            title: this.$t("action." + taskAction),
            isNotificationHidden: true,
            eventId,
          },
        })
      );
      const err = res[0];

      if (err) {
        console.error(`error creating task ${taskAction}`, err);
        this.error.dismissPortsMigration = this.getErrorMessage(err);
        this.loading.dismissPortsMigration = false;
      }
    },
    dismissPortsMigrationCompleted() {
      this.loading.dismissPortsMigration = false;
    },
    async getRecordingsStorage() {
      this.loading.getRecordingsStorage = true;
      this.error.getRecordingsStorage = "";
      const taskAction = "get-recordings-storage";
      const eventId = this.getUuid();

      this.core.$root.$once(
        `${taskAction}-aborted-${eventId}`,
        this.getRecordingsStorageAborted
      );
      this.core.$root.$once(
        `${taskAction}-completed-${eventId}`,
        this.getRecordingsStorageCompleted
      );

      const res = await to(
        this.createModuleTaskForApp(this.instanceName, {
          action: taskAction,
          extra: {
            title: this.$t("action." + taskAction),
            isNotificationHidden: true,
            eventId,
          },
        })
      );
      const err = res[0];

      if (err) {
        console.error(`error creating task ${taskAction}`, err);
        this.error.getRecordingsStorage = this.getErrorMessage(err);
        this.loading.getRecordingsStorage = false;
        return;
      }
    },
    getRecordingsStorageAborted(taskResult, taskContext) {
      console.error(`${taskContext.action} aborted`, taskResult);
      // exit codes of the action: 2 the disk of the volume is not mounted,
      // 3 the disk was mounted after the module started
      const errorMessages = {
        2: "status.recordings_storage_disk_not_found",
        3: "status.recordings_storage_restart_required",
      };
      this.error.getRecordingsStorage = this.$t(
        errorMessages[taskResult.exit_code] || "error.generic_error"
      );
      this.loading.getRecordingsStorage = false;
    },
    getRecordingsStorageCompleted(taskContext, taskResult) {
      this.recordingsStorage = taskResult.output;
      this.loading.getRecordingsStorage = false;
    },
    goToDomainsAndUsers() {
      this.core.$router.push("/domains");
    },
    goToNodeDetails() {
      if (this.status && this.status.node) {
        this.core.$router.push(`/nodes/${this.status.node}`);
      }
    },
  },
};
</script>

<style scoped lang="scss">
@import "../styles/carbon-utils";

.break-word {
  word-wrap: break-word;
  max-width: 30vw;
}

.ports-migration-notification {
  margin-bottom: $spacing-06;
}

.recordings-storage {
  width: 100%;
  text-align: center;
}

// Let the standard inline notification span the full page width (the component
// has a default max-width). Override only from this page, without touching the
// shared NsInlineNotification component.
.ports-migration-notification ::v-deep .bx--inline-notification {
  max-width: 100%;
}

.ports-migration-modal-intro {
  margin-bottom: $spacing-06;
}

.ports-migration-table {
  width: 100%;
  border-collapse: collapse;
}

.ports-migration-table th,
.ports-migration-table td {
  text-align: left;
  padding: $spacing-03 $spacing-06 $spacing-03 0;
  vertical-align: middle;
}

.ports-migration-table thead th {
  font-size: 0.75rem;
  font-weight: 600;
  letter-spacing: 0.32px;
  text-transform: uppercase;
  color: $text-02;
  border-bottom: 1px solid $ui-04;
}

.ports-migration-table tbody tr {
  border-bottom: 1px solid $ui-03;
}

.ports-migration-table tbody tr:last-child {
  border-bottom: none;
}

.ports-migration-table .protocol-cell {
  text-transform: uppercase;
  color: $text-02;
}

.ports-migration-table .old-port {
  color: $text-02;
  text-decoration: line-through;
}

.ports-migration-table .arrow-col {
  width: 1.5rem;
  color: $text-02;
  padding-right: $spacing-04;
}

.ports-migration-table .new-port {
  font-weight: 600;
  color: $support-02;
}
</style>
