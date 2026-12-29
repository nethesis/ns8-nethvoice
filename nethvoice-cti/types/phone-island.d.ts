declare module '@nethesis/phone-island' {
  export interface PhoneIslandProps {
    dataConfig: string;
    uaType: 'desktop' | 'mobile';
    preferredSummaryExtensionType?: 'webrtc';
    alertsPresentation?: 'island' | 'toast';
  }

  export const PhoneIsland: React.FC<PhoneIslandProps>;
}
