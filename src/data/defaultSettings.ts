import { SystemSettings } from '../types';

export const DEFAULT_SETTINGS: SystemSettings = {
  general: {
    workspaceName: 'Test Workspace',
    adminName: '',
    adminEmail: '',
    theme: 'dark',
    soundAlerts: false,
    autoRefreshSeconds: 5,
  },
  scanning: {
    defaultProfile: 'standard',
    scanTimeoutMinutes: 20,
    maxConcurrentScans: 1,
    requestRateLimitRps: 1,
    safeModeDefault: true,
    customUserAgent: 'DexXScan/1.0',
  },
  integrations: {
    fastApiUrl: '',
    owaspZapEndpoint: '',
    owaspZapApiKey: '',
    nmapPath: '',
    sslyzeEnabled: true,
  },
  security: {
    sessionTimeoutMinutes: 480,
    require2FA: false,
    auditLogging: true,
    dataRetentionDays: 0,
  },
};
