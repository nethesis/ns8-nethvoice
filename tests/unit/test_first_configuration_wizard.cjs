// Run with: node tests/unit/test_first_configuration_wizard.cjs
//
// First configuration wizard of the module UI (ui/src/components/
// first-configuration): account provider, NethVoice application
// (configure-module), then the optional NethVoice administrator of the new
// administration interface (set-admin-user). Every step moves on with
// "Next", the last one ends with "Configure". The ui/ project has no test
// runner: the <script> of each component runs in a vm with a minimal
// stand-in for the Vue instance.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ui = path.resolve(__dirname, '../../ui');
const wizardDir = path.join(ui, 'src/components/first-configuration');

const awaitTo = promise => promise.then(data => [null, data]).catch(err => [err, undefined]);
const stubs = {
  '@nethserver/ns8-ui-lib': { UtilService: {}, TaskService: {}, IconService: {}, LottieService: {} },
  vuex: { mapState: () => ({}), mapActions: () => ({}) },
  'await-to-js': { default: awaitTo }
};

// ES module source of a component or a mixin -> its exports
function load(file) {
  let source = fs.readFileSync(file, 'utf8');
  if (file.endsWith('.vue')) {
    source = source.match(/<script>([\s\S]*?)<\/script>/)[1];
  }
  const names = [];
  const imports = {};
  source = source
    .replace(/^import\s+([\s\S]*?)\s+from\s+"([^"]+)";$/gm, (all, what, from) => {
      // the shared mixin is loaded, the other modules are stand-ins
      imports[from] = from === '@/mixins/domainUsers'
        ? load(path.join(ui, 'src/mixins/domainUsers.js'))
        : stubs[from] || { default: {} };
      const named = what.match(/^\{([\s\S]*)\}$/);
      if (named) {
        return named[1].split(',').map(name => name.trim()).filter(Boolean)
          .map(name => `const ${name} = __imports[${JSON.stringify(from)}].${name};`).join('\n');
      }
      return `const ${what} = __imports[${JSON.stringify(from)}].default;`;
    })
    .replace(/^export (const|function) (\w+)/gm, (all, kind, name) => {
      names.push(name);
      return `${kind} ${name}`;
    })
    .replace(/^export default /m, '__exports.default = ');
  const exports = {};
  source += '\n' + names.map(name => `__exports.${name} = ${name};`).join('\n');
  vm.runInNewContext(source, { __imports: imports, __exports: exports, console, Promise, JSON }, { filename: file });
  return exports;
}

const strings = lang => JSON.parse(fs.readFileSync(path.join(ui, `public/i18n/${lang}/translation.json`), 'utf8'));
const en = strings('en');
// objects made in the vm have the prototypes of another realm
const plain = value => JSON.parse(JSON.stringify(value));
const lookup = (tree, key) => key.split('.').reduce((node, part) => node && node[part], tree);

function bus() {
  const listeners = {};
  return {
    listeners,
    $on(event, handler, once = false) { (listeners[event] = listeners[event] || []).push({ handler, once }); },
    $once(event, handler) { this.$on(event, handler, true); },
    $off(event, handler) {
      listeners[event] = (listeners[event] || []).filter(other => handler && other.handler !== handler);
      if (!listeners[event].length) delete listeners[event];
    },
    $emit(event, ...args) {
      for (const listener of [...(listeners[event] || [])]) {
        if (listener.once) this.$off(event, listener.handler);
        listener.handler(...args);
      }
    },
    count() { return Object.keys(listeners).length; }
  };
}

// a component instance: props, data, computed, methods of the component and
// of its mixins, and the services of ns8-ui-lib it calls
function instantiate(component, props = {}, extra = {}) {
  const emitted = [];
  const instance = {
    emitted,
    $emit(event, value) { emitted.push([event, value]); },
    $t: key => key,
    $te: key => lookup(en, key) !== undefined,
    $nextTick: fn => fn(),
    $refs: {},
    $root: bus(),
    core: { $root: bus(), $router: { push() {} } },
    instanceName: 'nethvoice1',
    defaults: { accepted_timezone_list: ['Europe/Rome'], local_timezone: 'Europe/Rome' },
    getUuid: () => 'uuid',
    getErrorMessage: err => err.message,
    focusElement() {},
    showAdminUserLabel() {},
    tasks: [],
    createModuleTaskForApp(module, task) {
      this.tasks.push({ module, ...task });
      return Promise.resolve();
    },
    ...props
  };
  for (const mixin of component.mixins || []) {
    for (const [name, method] of Object.entries(mixin.methods || {})) instance[name] = method.bind(instance);
  }
  for (const [name, method] of Object.entries(component.methods || {})) instance[name] = method.bind(instance);
  for (const [name, getter] of Object.entries(component.computed || {})) {
    Object.defineProperty(instance, name, { get: getter.bind(instance), configurable: true });
  }
  Object.assign(instance, component.data ? component.data.call(instance) : {});
  // stand-ins for methods of the component or of its mixins
  Object.assign(instance, extra);
  return instance;
}

const modal = load(path.join(wizardDir, 'FirstConfigurationModal.vue'));
const Modal = modal.default;
const AdminUserStep = load(path.join(wizardDir, 'AdminUserStep.vue')).default;
const NethvoiceStep = load(path.join(wizardDir, 'NethvoiceStep.vue')).default;
const { ACCOUNT_PROVIDER_STEP, OPENLDAP_STEP, PROXY_STEP, NETHVOICE_STEP, ADMIN_USER_STEP } = modal;

test('the steps are account provider, NethVoice application, then the new interface', () => {
  const wizard = instantiate(Modal);
  const ids = () => plain(wizard.progressSteps.map(step => step.id));
  assert.deepEqual(ids(), [ACCOUNT_PROVIDER_STEP, PROXY_STEP, NETHVOICE_STEP, ADMIN_USER_STEP]);
  wizard.accountProviderType = 'create_openldap';
  assert.deepEqual(ids(), [ACCOUNT_PROVIDER_STEP, OPENLDAP_STEP, PROXY_STEP, NETHVOICE_STEP, ADMIN_USER_STEP]);
  wizard.accountProviderType = '';
  wizard.isProxyAlreadyConfigured = true;
  assert.deepEqual(ids(), [ACCOUNT_PROVIDER_STEP, NETHVOICE_STEP, ADMIN_USER_STEP]);
  assert.equal(wizard.progressSteps.at(-1).label, 'welcome.new_interface');
});

test('the proxy step leads to the NethVoice application step', () => {
  const wizard = instantiate(Modal);
  wizard.isProxyAlreadyConfigured = true;
  wizard.step = PROXY_STEP;
  wizard.skipProxyStepIfConfigured();
  assert.equal(wizard.step, NETHVOICE_STEP);
  const proxy = fs.readFileSync(path.join(wizardDir, 'ProxyStep.vue'), 'utf8');
  assert.equal((proxy.match(/\$emit\("set-step", NETHVOICE_STEP\)/g) || []).length, 2);
  assert.doesNotMatch(proxy, /ADMIN_USER_STEP/);
});

test('previous goes back to the previous step, also from the last one', () => {
  const wizard = instantiate(Modal);
  wizard.step = NETHVOICE_STEP;
  wizard.previousStep();
  assert.equal(wizard.step, PROXY_STEP);
  wizard.isProxyAlreadyConfigured = true;
  wizard.step = NETHVOICE_STEP;
  wizard.previousStep();
  assert.equal(wizard.step, ACCOUNT_PROVIDER_STEP);
  wizard.step = ADMIN_USER_STEP;
  wizard.previousStep();
  assert.equal(wizard.step, NETHVOICE_STEP);
  const template = fs.readFileSync(path.join(wizardDir, 'FirstConfigurationModal.vue'), 'utf8');
  assert.doesNotMatch(template, /isPreviousShown/);
});

test('every step moves on with "Next", only the last one says "Configure"', () => {
  const read = file => fs.readFileSync(path.join(wizardDir, file), 'utf8');
  for (const file of ['AccountProviderStep.vue', 'OpenldapStep.vue', 'ProxyStep.vue', 'NethvoiceStep.vue']) {
    const labels = [...read(file).matchAll(/"set-next-label",\s*this\.\$t\("([\w.]+)"\)/g)].map(match => match[1]);
    assert.ok(labels.length, file);
    assert.deepEqual([...new Set(labels)], ['common.next'], file);
  }
  assert.match(read('AdminUserStep.vue'), /"set-next-label", this\.\$t\("welcome\.configure"\)/);
  assert.match(read('FirstConfigurationModal.vue'), /:cancelLabel="core\.\$t\('common\.cancel'\)"/);
});

test('coming back from the last step, the same values do not configure again', async () => {
  const step = instantiate(NethvoiceStep, { accountProvider: { domain: 'prova.test' } },
    { validateConfigureModule: () => true, setAdminPassword() {} });
  Object.assign(step, { nethvoice_host: 'voice.prova.test', nethcti_ui_host: 'cti.prova.test', timezone: 'Europe/Rome',
    nethvoice_admin_password: 'Nethesis,1234' });
  step.next();
  await new Promise(setImmediate);
  assert.equal(step.tasks.length, 1);
  step.configureModuleCompleted({ action: 'configure-module', extra: { eventId: 'uuid' } });
  assert.equal(step.emitted.filter(([event]) => event === 'finish').length, 1);

  step.next();
  await new Promise(setImmediate);
  assert.equal(step.tasks.length, 1);
  assert.equal(step.emitted.filter(([event]) => event === 'finish').length, 2);

  step.nethvoice_host = 'pbx.prova.test';
  step.next();
  await new Promise(setImmediate);
  assert.equal(step.tasks.length, 2);
});

test('configure-module does not send the administrator', async () => {
  const step = instantiate(NethvoiceStep, {
    accountProvider: { domain: 'prova.test' }
  });
  Object.assign(step, { nethvoice_host: 'voice.prova.test', nethcti_ui_host: 'cti.prova.test', timezone: 'Europe/Rome' });
  await step.configureModule();
  assert.equal(step.tasks.length, 1);
  assert.equal(step.tasks[0].action, 'configure-module');
  assert.equal(step.tasks[0].data.user_domain, 'prova.test');
  assert.equal('admin_user' in step.tasks[0].data, false);
  assert.equal('adminUser' in (NethvoiceStep.props || {}), false);
});

test('a successful configuration marks the instance configured and opens the last step', () => {
  const wizard = instantiate(Modal);
  wizard.step = NETHVOICE_STEP;
  wizard.onNethvoiceConfigured();
  assert.deepEqual(wizard.emitted, [['configured', undefined]]);
  assert.equal(wizard.step, ADMIN_USER_STEP);
  // the parent no longer closes the wizard when it is configured
  const app = fs.readFileSync(path.join(ui, 'src/App.vue'), 'utf8');
  const onConfigured = app.slice(app.indexOf('onConfigured() {'), app.indexOf('},', app.indexOf('onConfigured() {')));
  assert.doesNotMatch(onConfigured, /setShownFirstConfigurationModalInStore/);
});

test('a failed configuration stays on the NethVoice application step', () => {
  const wizard = instantiate(Modal);
  wizard.step = NETHVOICE_STEP;
  const step = instantiate(NethvoiceStep, { accountProvider: { domain: 'prova.test' } });
  step.configureModuleAborted({}, { action: 'configure-module', extra: { eventId: 'uuid' } });
  assert.equal(step.error.configureModule, 'error.generic_error');
  assert.equal(step.emitted.some(([event]) => event === 'finish'), false);
  assert.equal(wizard.step, NETHVOICE_STEP);
});

test('the wizard cannot be closed while a task runs', () => {
  const wizard = instantiate(Modal);
  for (const step of [NETHVOICE_STEP, ADMIN_USER_STEP]) {
    wizard.step = step;
    wizard.isNextLoading = true;
    assert.equal(wizard.isTaskRunning, true, step);
    wizard.isNextLoading = false;
    assert.equal(wizard.isTaskRunning, false, step);
  }
});

function adminStep(options = [{ value: 'mario.rossi', label: 'Mario Rossi (mario.rossi)' }]) {
  return instantiate(AdminUserStep, { accountProvider: { domain: 'prova.test' } }, {
    listAdminUserOptions: domain => {
      assert.equal(domain, 'prova.test');
      return options instanceof Error ? Promise.reject(options) : Promise.resolve(options);
    }
  });
}

test('the last step lists the users of the domain just configured', async () => {
  const step = adminStep();
  AdminUserStep.activated.call(step);
  assert.equal(step.loading.domainUsers, true);
  await new Promise(setImmediate);
  assert.equal(step.loading.domainUsers, false);
  assert.deepEqual(step.options.map(option => option.value), ['mario.rossi']);
  assert.deepEqual(step.emitted.find(([event]) => event === 'set-next-label'), ['set-next-label', 'welcome.configure']);
  assert.deepEqual(step.emitted.find(([event]) => event === 'set-next-enabled'), ['set-next-enabled', true]);
  assert.deepEqual(step.emitted.find(([event]) => event === 'set-previous-enabled'), ['set-previous-enabled', true]);

  // back from the application step: same domain, the list is kept
  step.selected = 'mario.rossi';
  AdminUserStep.activated.call(step);
  assert.equal(step.loading.domainUsers, false);
  assert.equal(step.selected, 'mario.rossi');
  // configured again with another account provider: the list is read again
  step.accountProvider = { domain: 'other.test' };
  step.listAdminUserOptions = () => Promise.resolve([]);
  AdminUserStep.activated.call(step);
  assert.equal(step.selected, '');
  assert.equal(step.loading.domainUsers, true);
});

test('a listing error is shown and the step can still be skipped', async () => {
  const step = adminStep(new Error('cannot list'));
  await step.loadUsers();
  assert.equal(step.error.domainUsers, 'cannot list');
  step.next();
  assert.equal(step.tasks.length, 0);
  assert.deepEqual(step.emitted.filter(([event]) => event === 'finish'), [['finish', undefined]]);
});

test('"Configure" without a choice ends the wizard without an administrator', async () => {
  const step = adminStep();
  await step.loadUsers();
  step.next();
  assert.equal(step.tasks.length, 0);
  assert.deepEqual(step.emitted.filter(([event]) => event === 'finish'), [['finish', undefined]]);
  const template = fs.readFileSync(path.join(wizardDir, 'FirstConfigurationModal.vue'), 'utf8');
  assert.match(template, /@cancel="\$emit\('hide'\)"/);
  assert.match(template, /@modal-hidden="\$emit\('hide'\)"/);
});

test('the chosen user is set with set-admin-user, then the wizard ends', async () => {
  const step = adminStep();
  await step.loadUsers();
  step.selected = 'mario.rossi';
  let reloaded = 0;
  step.$root.$once('reloadConfig', () => reloaded++);
  step.next();
  await new Promise(setImmediate);
  assert.equal(step.loading.setAdminUser, true);
  // a second press while the task runs does nothing
  step.next();
  await new Promise(setImmediate);
  assert.equal(step.tasks.length, 1);
  assert.deepEqual(plain(step.tasks.map(task => [task.module, task.action, task.data])),
    [['nethvoice1', 'set-admin-user', { admin_user: 'mario.rossi' }]]);
  // the administrator is stored: no need to wait for the FreePBX restart
  step.core.$root.$emit('set-admin-user-validation-ok-uuid', {});
  assert.equal(step.loading.setAdminUser, false);
  assert.equal(reloaded, 1);
  assert.deepEqual(step.emitted.filter(([event]) => event === 'finish'), [['finish', undefined]]);
  assert.equal(step.core.$root.count(), 0);
});

test('a refused user is shown on the field and the step stays', async () => {
  const step = adminStep();
  await step.loadUsers();
  step.selected = 'mario.rossi';
  await step.setAdminUser();
  step.core.$root.$emit('set-admin-user-validation-failed-uuid',
    [{ field: 'admin_user', parameter: 'admin_user', value: 'mario.rossi', error: 'admin_user_not_found' }]);
  assert.equal(step.error.admin_user, 'settings.admin_user_not_found');
  assert.equal(step.loading.setAdminUser, false);
  assert.equal(step.emitted.some(([event]) => event === 'finish'), false);
  assert.equal(step.core.$root.count(), 0);
});

test('a failure of set-admin-user is shown with its translated code', async () => {
  const step = adminStep();
  await step.loadUsers();
  step.selected = 'mario.rossi';
  await step.setAdminUser();
  step.core.$root.$emit('set-admin-user-aborted-uuid', { output: '{"error": "freepbx_unreachable"}' }, { action: 'set-admin-user' });
  assert.equal(step.error.setAdminUser, 'settings.admin_error_freepbx_unreachable');
  assert.equal(step.emitted.some(([event]) => event === 'finish'), false);

  await step.setAdminUser();
  step.core.$root.$emit('set-admin-user-aborted-uuid', { output: 'Traceback' }, { action: 'set-admin-user' });
  assert.equal(step.error.setAdminUser, 'error.generic_error');
});

test('every wizard string exists in English and Italian, the old ones are gone', () => {
  const sources = fs.readdirSync(wizardDir).filter(file => file.endsWith('.vue'))
    .map(file => fs.readFileSync(path.join(wizardDir, file), 'utf8')).join('\n');
  const keys = new Set([...sources.matchAll(/(?<!core\.)\$t\(\s*["'`]((?:welcome|settings)\.[\w.-]+)["'`]/g)].map(match => match[1])
    // keys built at run time end with a dot
    .filter(key => !key.endsWith('.')));
  for (const key of ['welcome.new_interface', 'welcome.new_interface_title', 'welcome.new_interface_description',
    'welcome.nethvoice_administrator_optional', 'welcome.configuring_new_interface', 'welcome.configure']) {
    assert.ok(keys.has(key), key);
  }
  for (const lang of ['en', 'it']) {
    const tree = strings(lang);
    for (const key of keys) assert.ok(lookup(tree, key), `${lang} ${key}`);
    for (const key of ['welcome.admin_user_step_description', 'welcome.admin_user_skip_description', 'settings.admin_user_optional',
      'welcome.set_admin_user', 'welcome.not_now', 'welcome.nethvoice_administrator', 'welcome.install_openldap',
      'welcome.proxy.install_proxy']) {
      assert.equal(lookup(tree, key), undefined, `${lang} ${key}`);
    }
    for (const text of [tree.welcome.new_interface_title, tree.welcome.new_interface_description]) {
      assert.doesNotMatch(text, /!/);
    }
  }
});
