//  Copyright (C) 2026 Nethesis S.r.l.
//  SPDX-License-Identifier: GPL-3.0-or-later

import { createRouter, createWebHistory, type RouteRecordRaw } from 'vue-router'
import i18n from '@/i18n'
import { APP_BASE_PATH } from '@/lib/config'
import { useLoginStore } from '@/stores/login'
import { useNavigationStore } from '@/stores/navigation'
import { useNotificationsStore } from '@/stores/notifications'
import { useRuntimeConfigStore } from '@/stores/runtimeConfig'
import { SETUP_STEPS, type SetupStepId } from '@/lib/setup/steps'
import { getInternalRedirect, SETUP_INBOUND_ROUTE_EDITOR_ROUTE } from '@/lib/setup/guard'
import { loadWizardState } from '@/queries/setup/wizardState'
import {
  AGENTS_SECTION,
  canAccess,
  getAccessRedirect,
  getTwoFactorSetupRoute,
  isDeniedSectionRedirect,
  isSuperadmin,
  NO_ACCESS_ROUTE,
  SETUP_PENDING_ROUTE,
  SUPERADMIN,
  TWO_FACTOR_SETUP_ROUTE,
  type Permission,
  type Section,
} from '@/lib/permissions/permissions'
import { loadMe, useMe } from '@/queries/permissions/me'
import { loadAgentsAvailability } from '@/queries/agents/agents'
import { forgetScrollPositions, rememberScrollPosition, scrollBehavior } from '@/lib/scrollRestore'

declare module 'vue-router' {
  interface RouteMeta {
    layout?: 'app' | 'blank'
    fullBleed?: boolean
    titleKey?: string
    public?: boolean
    section?: Permission
  }
}

const setupStepChildRoutes: Partial<Record<SetupStepId, RouteRecordRaw[]>> = {
  'inbound-routes': [
    {
      path: 'editor',
      name: SETUP_INBOUND_ROUTE_EDITOR_ROUTE,
      component: () => import('@/views/VisualPlanView.vue'),
      props: { variant: 'setup' },
      meta: { layout: 'blank', titleKey: 'visual_plan.title', section: SUPERADMIN },
    },
  ],
}

const setupStepRoutes: RouteRecordRaw[] = SETUP_STEPS.map((step) => ({
  path: step.path,
  name: `setup-${step.id}`,
  component: step.component,
  meta: { layout: 'blank', titleKey: `setup.${step.i18n}.title`, section: SUPERADMIN },
  ...(setupStepChildRoutes[step.id] ? { children: setupStepChildRoutes[step.id] } : {}),
}))

let deniedSectionPending = false

let agentsUnavailablePending = false

const requireAgents = async () => {
  if (await loadAgentsAvailability()) {
    return true
  }
  agentsUnavailablePending = true
  return { name: 'dashboard' }
}

const getUnavailableSections = async (permissions: Permission[] | undefined): Promise<Section[]> =>
  permissions &&
  !isSuperadmin(permissions) &&
  canAccess(permissions, AGENTS_SECTION) &&
  !(await loadAgentsAvailability())
    ? [AGENTS_SECTION]
    : []

let meSession: unknown = null

const cachedMe = () => {
  const loginStore = useLoginStore()
  const { state, asyncStatus } = useMe()
  const me = state.value.data

  return me &&
    state.value.status === 'success' &&
    asyncStatus.value !== 'loading' &&
    !me.twoFactorSetupRequired &&
    !loginStore.leavingForTwoFactorSetup &&
    meSession === loginStore.credentials
    ? me
    : undefined
}

const refreshMe = async () => {
  const refreshed = await loadMe()
  const loginStore = useLoginStore()
  const current = router.currentRoute.value

  if (
    refreshed?.twoFactorSetupRequired &&
    loginStore.isAuthenticated &&
    current.name !== TWO_FACTOR_SETUP_ROUTE &&
    !current.meta.public
  ) {
    await router.replace(getTwoFactorSetupRoute(current))
  }
}

const resolveMe = async () => {
  const cached = cachedMe()

  if (cached) {
    refreshMe().catch(() => undefined)
    return cached
  }
  const session = useLoginStore().credentials
  const loaded = await loadMe()

  if (loaded) {
    meSession = session
  }
  return loaded
}

const routes: RouteRecordRaw[] = [
  { path: '/', redirect: { name: 'dashboard' } },
  {
    path: '/login',
    name: 'login',
    component: () => import('@/views/LoginView.vue'),
    meta: { layout: 'blank', public: true },
  },
  {
    path: '/setup',
    component: () => import('@/views/SetupView.vue'),
    meta: { layout: 'blank', section: SUPERADMIN },
    children: [
      {
        path: '',
        name: 'setup',
        component: () => import('@/components/setup/SetupWelcome.vue'),
        meta: { layout: 'blank', titleKey: 'setup.welcome.title', section: SUPERADMIN },
      },
      ...setupStepRoutes,
    ],
  },
  {
    path: '/dashboard',
    name: 'dashboard',
    component: () => import('@/views/DashboardView.vue'),
    meta: { titleKey: 'dashboard.title', section: 'dashboard' },
  },
  {
    path: '/users/:tab(overview|users|groups|profiles)?',
    name: 'users',
    component: () => import('@/views/UsersView.vue'),
    meta: { titleKey: 'users.title', section: 'users' },
  },
  {
    path: '/trunks/:tab(voip|physical)?',
    name: 'trunks',
    component: () => import('@/views/TrunksView.vue'),
    meta: { titleKey: 'trunks.title', section: 'trunks' },
  },
  {
    path: '/routes/:tab(inbound|outbound)?',
    name: 'routes',
    component: () => import('@/views/RoutesView.vue'),
    meta: { titleKey: 'routes.title', section: 'routes' },
  },
  {
    path: '/routes/visual-plan',
    name: 'visual-plan',
    component: () => import('@/views/VisualPlanView.vue'),
    meta: { titleKey: 'visual_plan.title', section: 'routes', fullBleed: true },
  },
  {
    path: '/phones/:tab(phones|models|settings)?',
    name: 'phones',
    component: () => import('@/views/PhonesView.vue'),
    meta: { titleKey: 'phones.title', section: 'phones' },
  },
  { path: '/integrations/external-services', redirect: { name: 'integrations' } },
  {
    path: '/integrations/:tab(phonebook|video-sources|parameterized-urls|customer-cards)?',
    name: 'integrations',
    component: () => import('@/views/IntegrationsView.vue'),
    meta: { titleKey: 'integrations.title', section: 'integrations' },
  },
  {
    path: '/agents/:tab(agents|trunks|activity)?',
    name: 'agents',
    component: () => import('@/views/AgentsView.vue'),
    meta: { titleKey: 'agents.title', section: AGENTS_SECTION },
    beforeEnter: requireAgents,
  },
  {
    path: '/agents/agents/:id',
    name: 'agent',
    component: () => import('@/views/AgentView.vue'),
    meta: { titleKey: 'agents.title', section: AGENTS_SECTION },
    beforeEnter: requireAgents,
  },
  {
    path: '/agents/activity/:id',
    name: 'agent-run',
    component: () => import('@/views/AgentRunView.vue'),
    meta: { titleKey: 'agents.title', section: AGENTS_SECTION },
    beforeEnter: requireAgents,
  },
  { path: '/settings/api-keys', redirect: { name: 'account', params: { tab: 'api-keys' } } },
  { path: '/settings/:pathMatch(.*)*', redirect: { name: 'dashboard' } },
  {
    path: '/account/:tab(general|api-keys)?',
    name: 'account',
    component: () => import('@/views/AccountView.vue'),
    meta: { titleKey: 'account.title' },
  },
  {
    path: '/admin-control',
    name: 'admin-control',
    component: () => import('@/views/AdminControlView.vue'),
    meta: { titleKey: 'admin_control.title', section: SUPERADMIN },
  },
  {
    path: '/two-factor-setup',
    name: TWO_FACTOR_SETUP_ROUTE,
    component: () => import('@/views/TwoFactorSetupView.vue'),
    meta: { layout: 'blank', titleKey: 'two_factor_setup.title' },
  },
  {
    path: '/setup-pending',
    name: SETUP_PENDING_ROUTE,
    component: () => import('@/views/SetupPendingView.vue'),
    meta: { layout: 'blank', titleKey: 'permissions.setup_pending_title' },
  },
  {
    path: '/no-access',
    name: NO_ACCESS_ROUTE,
    component: () => import('@/views/NoAccessView.vue'),
    meta: { titleKey: 'permissions.no_access_title' },
  },
  {
    path: '/:pathMatch(.*)*',
    name: 'not-found',
    component: () => import('@/views/NotFoundView.vue'),
    meta: { titleKey: 'not_found.title' },
  },
]

const router = createRouter({
  history: createWebHistory(APP_BASE_PATH),
  routes,
  scrollBehavior,
})

router.beforeEach((to) => {
  useNavigationStore().start(to.path)
})

router.beforeEach((to, from) => {
  if (to.name === 'login') {
    forgetScrollPositions()
    return
  }
  rememberScrollPosition(from)
})

router.beforeEach(async (to) => {
  const loginStore = useLoginStore()

  if (!to.meta.public && !loginStore.isAuthenticated) {
    return { name: 'login', query: to.fullPath === '/' ? {} : { redirect: to.fullPath } }
  }

  if (to.name === 'login' && loginStore.isAuthenticated) {
    return getInternalRedirect(to.query.redirect) ?? { name: 'dashboard' }
  }

  if (to.meta.public) {
    return true
  }
  const me = await resolveMe()

  if (me?.twoFactorSetupRequired && loginStore.isAuthenticated) {
    if (to.name === TWO_FACTOR_SETUP_ROUTE) {
      return true
    }
    return getTwoFactorSetupRoute(to)
  }
  // No enrollment is pending (any more): show the pages again.
  loginStore.leavingForTwoFactorSetup = false

  if (to.name === TWO_FACTOR_SETUP_ROUTE && loginStore.isAuthenticated) {
    return getInternalRedirect(to.query.redirect) ?? { name: 'dashboard' }
  }
  const permissions = me?.permissions
  const [wizardState, unavailable] = loginStore.isAuthenticated
    ? await Promise.all([loadWizardState(), getUnavailableSections(permissions)])
    : [undefined, []]

  if (!loginStore.isAuthenticated) {
    const requested = to.fullPath === '/' ? null : getInternalRedirect(to.fullPath)
    return { name: 'login', query: requested ? { redirect: requested } : {} }
  }

  const redirect = getAccessRedirect(
    to.name,
    to.meta.section,
    permissions,
    wizardState,
    unavailable,
  )

  if (redirect && isDeniedSectionRedirect(to.name, to.meta.section, permissions, wizardState)) {
    deniedSectionPending = true
  }
  return redirect ?? true
})

router.afterEach((to, _from, failure) => {
  useNavigationStore().finish(to.path)

  if (to.name === TWO_FACTOR_SETUP_ROUTE && !failure) {
    useLoginStore().leavingForTwoFactorSetup = false
  }
  const agentsUnavailable = agentsUnavailablePending

  agentsUnavailablePending = false

  if (agentsUnavailable && !failure) {
    useNotificationsStore().createNotification({
      kind: 'info',
      title: i18n.global.t('agents.unavailable_title'),
      description: i18n.global.t('agents.unavailable_description'),
    })
  }

  if (!deniedSectionPending || failure) {
    return
  }
  deniedSectionPending = false
  useNotificationsStore().createNotification({
    kind: 'info',
    title: i18n.global.t('permissions.section_denied_title'),
    description: i18n.global.t('permissions.section_denied_description', {
      brand: useRuntimeConfigStore().config.brandName,
    }),
  })
})

router.onError(() => {
  useNavigationStore().fail()
})

export default router
