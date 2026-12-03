import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_BRANDING,
  brandLogo,
  loadWizardBranding,
} from "../src/branding";

const stockLight = "/assets/logo_light.svg";
const origin = window.location.origin;

function serveBranding(body: unknown) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify(body), { status: 200 })),
  );
}

afterEach(() => vi.unstubAllGlobals());

describe("wizard branding", () => {
  it("reads the logo for light backgrounds", async () => {
    serveBranding({
      BRAND_NAME: "Example Voice",
      NAVBAR_LOGO_URL: "images/dark.svg",
      LOGO_LIGHT_URL: "https://cdn.example.test/light.svg",
    });
    expect(await loadWizardBranding()).toEqual({
      name: "Example Voice",
      logoUrl: origin + "/freepbx/wizard/images/dark.svg",
      logoLightUrl: "https://cdn.example.test/light.svg",
    });
  });
  it("ignores a missing or unsafe light logo", async () => {
    serveBranding({ BRAND_NAME: "Example Voice", NAVBAR_LOGO_URL: "" });
    expect((await loadWizardBranding()).logoLightUrl).toBe("");
    serveBranding({
      BRAND_NAME: "Example Voice",
      LOGO_LIGHT_URL: "javascript:alert(1)",
    });
    expect(await loadWizardBranding()).toEqual({
      ...DEFAULT_BRANDING,
      name: "Example Voice",
    });
  });
});

describe("header logo", () => {
  const custom = {
    name: "Example Voice",
    logoUrl: "https://cdn.example.test/dark.svg",
    logoLightUrl: "https://cdn.example.test/light.svg",
  };
  it("shows the light logo in the light theme", () => {
    expect(brandLogo(custom, false, stockLight)).toEqual({
      src: custom.logoLightUrl,
      backdrop: false,
    });
    expect(brandLogo(custom, true, stockLight)).toEqual({
      src: custom.logoUrl,
      backdrop: false,
    });
  });
  it("puts the dark background logo on a dark backdrop without a light logo", () => {
    const branding = { ...custom, logoLightUrl: "" };
    expect(brandLogo(branding, false, stockLight)).toEqual({
      src: custom.logoUrl,
      backdrop: true,
    });
    expect(brandLogo(branding, true, stockLight)).toEqual({
      src: custom.logoUrl,
      backdrop: false,
    });
  });
  it("uses the light logo in both themes when it is the only custom logo", () => {
    const branding = { ...DEFAULT_BRANDING, logoLightUrl: custom.logoLightUrl };
    expect(brandLogo(branding, false, stockLight).src).toBe(
      custom.logoLightUrl,
    );
    expect(brandLogo(branding, true, stockLight).src).toBe(custom.logoLightUrl);
  });
  it("keeps the stock logos without rebranding", () => {
    expect(brandLogo(DEFAULT_BRANDING, false, stockLight)).toEqual({
      src: stockLight,
      backdrop: false,
    });
    expect(brandLogo(DEFAULT_BRANDING, true, stockLight)).toEqual({
      src: DEFAULT_BRANDING.logoUrl,
      backdrop: false,
    });
  });
});
