import { expect } from "chai";
import { createLocalVue, mount } from "@vue/test-utils";
import VueI18n from "vue-i18n";
import Login from "@/views/Login.vue";
import enMessages from "@/i18n/locale-en.json";
import itMessages from "@/i18n/locale-it.json";

const localVue = createLocalVue();
localVue.use(VueI18n);

const STOCK = {
  APP_NAME: "NethVoice Reports",
  BRAND_NAME: "NethVoice",
  LOGIN_LOGO_URL: "",
  FAVICON_URL: "",
  LOGIN_BACKGROUND_URL: "",
};

class MemoryStorage {
  constructor() {
    this.items = {};
  }
  getItem(key) {
    return Object.prototype.hasOwnProperty.call(this.items, key) ? this.items[key] : null;
  }
  setItem(key, value) {
    this.items[key] = String(value);
  }
  removeItem(key) {
    delete this.items[key];
  }
  clear() {
    this.items = {};
  }
}

if (typeof global.localStorage === "undefined") {
  global.localStorage = new MemoryStorage();
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function mountLogin({ config = STOCK, login, locale = "en" } = {}) {
  const calls = [];
  const wrapper = mount(Login, {
    localVue,
    i18n: new VueI18n({ locale, messages: { ...enMessages, ...itMessages } }),
    attachTo: document.body,
    parentComponent: {
      created() {
        this.config = config;
      },
      methods: {
        didLogin: () => calls.push("didLogin"),
      },
    },
    methods: {
      execLogin(body, success, error) {
        calls.push(body);
        login(success, error);
      },
    },
  });
  return { wrapper, calls, root: wrapper.vm.$root };
}

describe("Login.vue", () => {
  beforeEach(() => localStorage.clear());

  it("shows the stock logo and the default background without rebranding", () => {
    const { wrapper } = mountLogin();
    expect(wrapper.find("[data-testid=login-logo]").exists()).to.equal(true);
    expect(wrapper.find("[data-testid=login-brand]").exists()).to.equal(false);
    expect(wrapper.findAll("picture source").length).to.equal(2);
    expect(wrapper.find("h1").text()).to.equal("Report");
    wrapper.destroy();
  });

  it("never shows the stock logo when rebranded without a logo", () => {
    const { wrapper } = mountLogin({ config: { ...STOCK, BRAND_NAME: "Acme Voice", APP_NAME: "Acme Voice" } });
    expect(wrapper.find("[data-testid=login-logo]").exists()).to.equal(false);
    expect(wrapper.find("[data-testid=login-brand]").text()).to.equal("Acme Voice");
    wrapper.destroy();
  });

  it("falls back to the brand name when the custom logo fails", async () => {
    const config = { ...STOCK, BRAND_NAME: "Acme Voice", LOGIN_LOGO_URL: "https://cdn.example.org/logo.svg" };
    const { wrapper } = mountLogin({ config });
    const logo = wrapper.find("[data-testid=login-logo]");
    expect(logo.attributes("src")).to.equal("https://cdn.example.org/logo.svg");
    expect(logo.attributes("alt")).to.equal("Acme Voice logo");
    await logo.trigger("error");
    expect(wrapper.find("[data-testid=login-logo]").exists()).to.equal(false);
    expect(wrapper.find("[data-testid=login-brand]").text()).to.equal("Acme Voice");
    wrapper.destroy();
  });

  it("uses the custom background in both themes and falls back to the default", async () => {
    const config = { ...STOCK, LOGIN_BACKGROUND_URL: "https://cdn.example.org/bg.jpg" };
    const { wrapper } = mountLogin({ config });
    const background = wrapper.find("img[data-testid=login-background]");
    expect(background.attributes("src")).to.equal("https://cdn.example.org/bg.jpg");
    expect(wrapper.findAll("picture source").length).to.equal(0);
    await background.trigger("error");
    expect(wrapper.find("img[data-testid=login-background]").attributes("src")).to.not.equal("https://cdn.example.org/bg.jpg");
    expect(wrapper.findAll("picture source").length).to.equal(1);
    wrapper.destroy();
  });

  it("signs in, strips the domain and leaves remember username unchecked by default", async () => {
    const { wrapper, calls } = mountLogin({ login: (success) => success({ body: { token: "t" } }) });
    expect(wrapper.find("#remember-username").element.checked).to.equal(false);
    await wrapper.find("#username").setValue("qa_user@example.org");
    await wrapper.find("#password").setValue("secret");
    await wrapper.find("form").trigger("submit");
    await flush();
    expect(calls[0]).to.deep.equal({ username: "qa_user", password: "secret" });
    expect(calls[1]).to.equal("didLogin");
    expect(JSON.parse(localStorage.getItem("loggedUser"))).to.deep.equal({ token: "t", username: "qa_user" });
    expect(localStorage.getItem("rememberedUsername")).to.equal(null);
    expect(wrapper.find("#username").element.value).to.equal("");
    wrapper.destroy();
  });

  it("remembers the username when asked and restores it", async () => {
    const { wrapper } = mountLogin({ login: (success) => success({ body: { token: "t" } }) });
    await wrapper.find("#username").setValue("qa_user");
    await wrapper.find("#password").setValue("secret");
    await wrapper.find("#remember-username").setChecked(true);
    await wrapper.find("form").trigger("submit");
    await flush();
    expect(JSON.parse(localStorage.getItem("rememberedUsername"))).to.equal("qa_user");
    expect(wrapper.find("#password").element.value).to.equal("");
    wrapper.destroy();
    const second = mountLogin().wrapper;
    expect(second.find("#username").element.value).to.equal("qa_user");
    expect(second.find("#remember-username").element.checked).to.equal(true);
    second.destroy();
  });

  it("forgets the username when the checkbox is cleared", async () => {
    localStorage.setItem("rememberedUsername", JSON.stringify("qa_user"));
    const { wrapper } = mountLogin({ login: (success) => success({ body: { token: "t" } }) });
    await wrapper.find("#password").setValue("secret");
    await wrapper.find("#remember-username").setChecked(false);
    await wrapper.find("form").trigger("submit");
    await flush();
    expect(localStorage.getItem("rememberedUsername")).to.equal(null);
    wrapper.destroy();
  });

  it("shows the invalid credentials error and focuses the password", async () => {
    const { wrapper } = mountLogin({ login: (success, error) => error({ status: 401, body: { message: "incorrect Username or Password" } }) });
    await wrapper.find("form").trigger("submit");
    await flush();
    await wrapper.vm.$nextTick();
    expect(wrapper.find("[data-testid=login-error]").text()).to.contain("Cannot sign in");
    expect(wrapper.find("[data-testid=login-error]").text()).to.contain("Username or password is not correct.");
    expect(document.activeElement).to.equal(wrapper.find("#password").element);
    wrapper.destroy();
  });

  const failures = [
    [{ status: 400, body: { message: "missing Username or Password" } }, "Cannot sign in", "Username or password is not correct."],
    [{ status: 401, body: { message: "Reports available only on Enterprise version" } }, "Cannot sign in", "Reports are available only with NethVoice Enterprise."],
    [{ status: 429, body: { message: "too many requests" } }, "Too many failed attempts", "Wait a few minutes and try again."],
    [{ status: 0, body: "" }, "Cannot sign in", "Check the connection to the server and try again."],
    [{ body: null }, "Cannot sign in", "Check the connection to the server and try again."],
    [{ status: 500, body: "" }, "Cannot sign in", "The server did not answer as expected. Try again in a moment."],
    [{ status: 502, body: "<html></html>" }, "Cannot sign in", "The server did not answer as expected. Try again in a moment."],
    [{ status: 404, body: "" }, "Cannot sign in", "The server did not answer as expected. Try again in a moment."],
  ];

  failures.forEach(([response, title, description]) => {
    it(`shows "${description}" for status ${response.status}`, async () => {
      const { wrapper } = mountLogin({ login: (success, error) => error(response) });
      await wrapper.find("form").trigger("submit");
      await flush();
      const box = wrapper.find("[data-testid=login-error]");
      expect(box.find("h2").text()).to.equal(title);
      expect(box.find("p").text()).to.equal(description);
      wrapper.destroy();
    });
  });

  it("shows the server and enterprise errors in Italian", async () => {
    const { wrapper } = mountLogin({ locale: "it", login: (success, error) => error({ status: 503, body: "" }) });
    await wrapper.find("form").trigger("submit");
    await flush();
    expect(wrapper.find("[data-testid=login-error] h2").text()).to.equal("Impossibile accedere");
    expect(wrapper.find("[data-testid=login-error] p").text()).to.equal("Il server non ha risposto come previsto. Riprova tra poco.");
    wrapper.destroy();
    const other = mountLogin({ locale: "it", login: (success, error) => error({ status: 401, body: { message: "Reports available only on Enterprise version" } }) }).wrapper;
    await other.find("form").trigger("submit");
    await flush();
    expect(other.find("[data-testid=login-error] p").text()).to.equal("I report sono disponibili solo con NethVoice Enterprise.");
    other.destroy();
  });

  it("shows the session expired warning on logout until the next attempt", async () => {
    const { wrapper, root } = mountLogin({ login: (success, error) => error({ status: 401, body: {} }) });
    expect(wrapper.find("[data-testid=login-session-expired]").exists()).to.equal(false);
    root.$emit("logout");
    await wrapper.vm.$nextTick();
    expect(wrapper.find("[data-testid=login-session-expired]").text()).to.contain("Session expired");
    await wrapper.find("form").trigger("submit");
    await flush();
    expect(wrapper.find("[data-testid=login-session-expired]").exists()).to.equal(false);
    wrapper.destroy();
  });

  it("toggles the password visibility with an accessible label", async () => {
    const { wrapper } = mountLogin();
    const toggle = wrapper.find("[data-testid=login-password-toggle]");
    expect(wrapper.find("#password").attributes("type")).to.equal("password");
    expect(toggle.attributes("aria-label")).to.equal("Show password");
    await toggle.trigger("click");
    expect(wrapper.find("#password").attributes("type")).to.equal("text");
    expect(toggle.attributes("aria-label")).to.equal("Hide password");
    wrapper.destroy();
  });

  it("is translated in Italian", () => {
    const { wrapper } = mountLogin({ locale: "it" });
    expect(wrapper.find("label[for=username]").text()).to.equal("Nome utente");
    expect(wrapper.find("label[for=remember-username]").text()).to.equal("Ricorda nome utente");
    expect(wrapper.find("button[type=submit]").text()).to.equal("Accedi");
    wrapper.destroy();
  });
});
