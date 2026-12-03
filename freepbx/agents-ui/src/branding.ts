export const WIZARD_BRANDING_URL = "/freepbx/wizard/branding.json";
export const DEFAULT_BRANDING = {
  name: "NethVoice",
  logoUrl: "/freepbx/wizard/images/brandDark.svg",
  logoLightUrl: "",
};

export type Branding = typeof DEFAULT_BRANDING;

function brandingImageUrl(value: unknown) {
  if (typeof value !== "string" || !value) return "";
  try {
    // Relative branding URLs must resolve as they do in the Wizard itself.
    const url = new URL(
      value,
      new URL("/freepbx/wizard/", window.location.origin),
    );
    return ["http:", "https:"].includes(url.protocol) ? url.href : "";
  } catch {
    return "";
  }
}

export async function loadWizardBranding(): Promise<Branding> {
  try {
    const response = await fetch(WIZARD_BRANDING_URL, {
      credentials: "omit",
      cache: "no-store",
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) return { ...DEFAULT_BRANDING };
    const config = await response.json();
    const name =
      typeof config.BRAND_NAME === "string" && config.BRAND_NAME
        ? config.BRAND_NAME
        : DEFAULT_BRANDING.name;
    return {
      name,
      logoUrl:
        brandingImageUrl(config.NAVBAR_LOGO_URL) || DEFAULT_BRANDING.logoUrl,
      logoLightUrl: brandingImageUrl(config.LOGO_LIGHT_URL),
    };
  } catch {
    return { ...DEFAULT_BRANDING };
  }
}

export function brandLogo(
  branding: Branding,
  dark: boolean,
  stockLightLogo: string,
) {
  const customLogo = branding.logoUrl !== DEFAULT_BRANDING.logoUrl;
  if (dark)
    return {
      src:
        customLogo || !branding.logoLightUrl
          ? branding.logoUrl
          : branding.logoLightUrl,
      backdrop: false,
    };
  if (branding.logoLightUrl)
    return { src: branding.logoLightUrl, backdrop: false };
  return customLogo
    ? { src: branding.logoUrl, backdrop: true }
    : { src: stockLightLogo, backdrop: false };
}
