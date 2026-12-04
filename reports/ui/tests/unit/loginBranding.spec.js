import { expect } from "chai";
import {
  brandName,
  customLoginBackgroundUrl,
  customLoginLogoUrl,
  isRebranded,
} from "@/services/loginBranding";

const STOCK = {
  APP_NAME: "NethVoice Reports",
  BRAND_NAME: "NethVoice",
  HELP_URL: "https://docs.example.org/",
  COMPANY_NAME: "Nethesis",
  LOGIN_LOGO_URL: "",
  FAVICON_URL: "",
  LOGIN_BACKGROUND_URL: "",
  LOGIN_BACKGROUND_COLOR: "",
};

describe("loginBranding", () => {
  it("treats the generated defaults as not rebranded", () => {
    expect(isRebranded(STOCK)).to.equal(false);
    expect(isRebranded({ ...STOCK, BRAND_NAME: "NethVoice Reports" })).to.equal(false);
    expect(isRebranded({ ...STOCK, APP_NAME: "", BRAND_NAME: " " })).to.equal(false);
    expect(brandName(STOCK)).to.equal("NethVoice");
  });

  it("treats a custom name as rebranded and shows it", () => {
    const config = { ...STOCK, APP_NAME: "Acme Voice", BRAND_NAME: "Acme Voice" };
    expect(isRebranded(config)).to.equal(true);
    expect(brandName(config)).to.equal("Acme Voice");
    expect(brandName({ ...STOCK, APP_NAME: " Acme Reports " })).to.equal("Acme Reports");
  });

  it("treats any custom asset as rebranded", () => {
    for (const key of ["LOGIN_LOGO_URL", "LOGIN_BACKGROUND_URL", "FAVICON_URL"]) {
      expect(isRebranded({ ...STOCK, [key]: "https://cdn.example.org/a.svg" }), key).to.equal(true);
    }
  });

  it("ignores keys the login page does not use", () => {
    expect(isRebranded({ ...STOCK, HELP_URL: "https://help.example.org/", COMPANY_NAME: "Acme", LOGIN_BACKGROUND_COLOR: "#123456" })).to.equal(false);
  });

  it("treats a missing configuration as rebranded", () => {
    expect(isRebranded(undefined)).to.equal(true);
    expect(brandName(undefined)).to.equal("NethVoice");
  });

  it("returns trimmed custom logo and background urls", () => {
    const config = { ...STOCK, LOGIN_LOGO_URL: " https://cdn.example.org/logo.svg ", LOGIN_BACKGROUND_URL: "https://cdn.example.org/bg.jpg" };
    expect(customLoginLogoUrl(config)).to.equal("https://cdn.example.org/logo.svg");
    expect(customLoginBackgroundUrl(config)).to.equal("https://cdn.example.org/bg.jpg");
    expect(customLoginLogoUrl(STOCK)).to.equal("");
    expect(customLoginBackgroundUrl({ ...STOCK, LOGIN_BACKGROUND_URL: null })).to.equal("");
  });
});
