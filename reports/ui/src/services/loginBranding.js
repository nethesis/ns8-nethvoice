const DEFAULT_BRAND_NAME = "NethVoice";
const DEFAULT_NAMES = ["NethVoice", "NethVoice Reports"];
const NAME_KEYS = ["BRAND_NAME", "APP_NAME"];
const CUSTOM_ASSET_KEYS = ["LOGIN_LOGO_URL", "LOGIN_BACKGROUND_URL", "FAVICON_URL"];

const configValue = (config, key) => {
  const value = config && config[key];
  return typeof value === "string" ? value.trim() : "";
};

const isCustomName = (name) => name !== "" && !DEFAULT_NAMES.includes(name);

export const isRebranded = (config) =>
  !config ||
  NAME_KEYS.some((key) => isCustomName(configValue(config, key))) ||
  CUSTOM_ASSET_KEYS.some((key) => configValue(config, key) !== "");

export const brandName = (config) =>
  NAME_KEYS.map((key) => configValue(config, key)).find(isCustomName) ||
  DEFAULT_BRAND_NAME;

export const customLoginLogoUrl = (config) =>
  configValue(config, "LOGIN_LOGO_URL");

export const customLoginBackgroundUrl = (config) =>
  configValue(config, "LOGIN_BACKGROUND_URL");
