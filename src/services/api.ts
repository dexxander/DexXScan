import {
  Target,
  Scan,
  Finding,
  SecurityReport,
  SystemSettings,
  User,
  ScanProfile,
  ScanModule,
  FindingStatus,
  VerificationStatus,
} from '../types';
import {
  INITIAL_TARGETS,
  INITIAL_SCANS,
  INITIAL_FINDINGS,
  INITIAL_REPORTS,
  INITIAL_SETTINGS,
  CURRENT_USER,
} from '../data/mockData';

const configuredApiBaseUrl = import.meta.env.VITE_API_BASE_URL?.replace(/\/+$/, '');
export const API_BASE_URL = configuredApiBaseUrl || 'http://127.0.0.1:8000';

async function backendRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${API_BASE_URL}/api/v1${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...init?.headers },
  });
  if (!response.ok) {
    let message = `Backend responded with HTTP status ${response.status}`;
    try { message = (await response.json()).detail || message; } catch { /* keep status message */ }
    throw new Error(message);
  }
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}

async function isBackendOnline(): Promise<boolean> {
  return (await checkBackendConnection()).connected;
}

// Local storage keys for state persistence
const STORAGE_KEYS = {
  TARGETS: 'dexxscan_targets',
  SCANS: 'dexxscan_scans',
  FINDINGS: 'dexxscan_findings',
  REPORTS: 'dexxscan_reports',
  SETTINGS: 'dexxscan_settings',
  USER: 'dexxscan_user',
};

// Helper to initialize local storage data
function getStoredData<T>(key: string, defaultValue: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) {
      localStorage.setItem(key, JSON.stringify(defaultValue));
      return defaultValue;
    }
    return JSON.parse(raw);
  } catch {
    return defaultValue;
  }
}

function setStoredData<T>(key: string, data: T): void {
  try {
    localStorage.setItem(key, JSON.stringify(data));
  } catch (err) {
    console.error('Failed to write to localStorage:', err);
  }
}

export interface BackendHealthResponse {
  connected: boolean;
  url: string;
  latencyMs?: number;
  version?: string;
  zapStatus?: string;
  nmapStatus?: string;
  sslyzeStatus?: string;
  message: string;
}

// Check local assessment backend connection
export async function checkBackendConnection(): Promise<BackendHealthResponse> {
  const startTime = performance.now();
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 2000);
    let res: Response;
    try {
      res = await fetch(`${API_BASE_URL}/api/v1/health`, { method: 'GET', signal: controller.signal });
    } finally {
      clearTimeout(timeoutId);
    }

    const elapsed = Math.round(performance.now() - startTime);

    if (res.ok) {
      const data = await res.json();
      return {
        connected: true,
        url: API_BASE_URL,
        latencyMs: elapsed,
        version: data.version || '1.0.0',
        zapStatus: data.zapStatus,
        nmapStatus: data.nmapStatus,
        sslyzeStatus: data.sslyzeStatus,
        message: 'Connected to the DexXScan local assessment backend',
      };
    } else {
      return {
        connected: false,
        url: API_BASE_URL,
        message: `Backend responded with HTTP status ${res.status}`,
      };
    }
  } catch (err: unknown) {
    const errorMsg = err instanceof Error ? err.message : 'Connection refused';
    return {
      connected: false,
      url: API_BASE_URL,
        message: `Assessment backend unavailable at ${API_BASE_URL} (${errorMsg}). Sample data mode is active.`,
    };
  }
}

// ---------------- AUTH SERVICE ----------------
export const authService = {
  async getCurrentUser(): Promise<User> {
    return getStoredData(STORAGE_KEYS.USER, CURRENT_USER);
  },
  async login(email: string): Promise<User> {
    const user: User = { ...CURRENT_USER, email };
    setStoredData(STORAGE_KEYS.USER, user);
    return user;
  },
  async logout(): Promise<void> {
    // Session reset
  },
};

// ---------------- TARGETS SERVICE ----------------
export const targetService = {
  async getTargets(): Promise<Target[]> {
    if (await isBackendOnline()) return backendRequest<Target[]>('/targets');
    return getStoredData(STORAGE_KEYS.TARGETS, INITIAL_TARGETS);
  },

  async getTargetById(id: string): Promise<Target | undefined> {
    const targets = await this.getTargets();
    return targets.find((t) => t.id === id);
  },

  async createTarget(data: {
    domain: string;
    description: string;
    isAuthorized: boolean;
    verificationMethod?: 'dns_txt' | 'http_file';
  }): Promise<Target> {
    if (await isBackendOnline()) return backendRequest<Target>('/targets', { method: 'POST', body: JSON.stringify(data) });
    const targets = await this.getTargets();
    
    // Clean domain
    const cleanDomain = data.domain.replace(/^https?:\/\//i, '').replace(/\/+$/, '');
    const cleanUrl = `https://${cleanDomain}`;
    const token = 'dexxscan-verify=' + crypto.randomUUID().replaceAll('-', '');

    const newTarget: Target = {
      id: `tgt-${Date.now().toString(36)}`,
      domain: cleanDomain,
      url: cleanUrl,
      description: data.description || 'Target registered for security audit',
      verificationStatus: 'pending',
      verificationMethod: data.verificationMethod || 'dns_txt',
      verificationToken: token,
      verificationRecordName: `_dexxscan-challenge.${cleanDomain}`,
      lastScanDate: null,
      totalScans: 0,
      riskLevel: 'unassessed',
      createdAt: new Date().toISOString().split('T')[0],
      tags: ['Custom-Target'],
      isAuthorized: data.isAuthorized,
    };

    const updated = [newTarget, ...targets];
    setStoredData(STORAGE_KEYS.TARGETS, updated);
    return newTarget;
  },

  async verifyTarget(id: string): Promise<Target> {
    if (await isBackendOnline()) return backendRequest<Target>(`/targets/${encodeURIComponent(id)}/verify`, { method: 'POST' });
    throw new Error('Ownership verification requires the connected backend; demo mode cannot verify a target.');
  },

  async deleteTarget(id: string): Promise<void> {
    if (await isBackendOnline()) return backendRequest<void>(`/targets/${encodeURIComponent(id)}`, { method: 'DELETE' });
    const targets = await this.getTargets();
    const filtered = targets.filter((t) => t.id !== id);
    setStoredData(STORAGE_KEYS.TARGETS, filtered);
  },

  async updateTarget(id: string, updates: Partial<Target>): Promise<Target> {
    if (await isBackendOnline()) return backendRequest<Target>(`/targets/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(updates) });
    const targets = await this.getTargets();
    const idx = targets.findIndex((t) => t.id === id);
    if (idx === -1) throw new Error('Target not found');
    targets[idx] = { ...targets[idx], ...updates };
    setStoredData(STORAGE_KEYS.TARGETS, targets);
    return targets[idx];
  },
};

// ---------------- SCANS SERVICE ----------------
export const scanService = {
  async getScans(): Promise<Scan[]> {
    if (await isBackendOnline()) return backendRequest<Scan[]>('/scans');
    return getStoredData(STORAGE_KEYS.SCANS, INITIAL_SCANS);
  },

  async getScanDetails(id: string): Promise<Scan | undefined> {
    if (await isBackendOnline()) return backendRequest<Scan>(`/scans/${encodeURIComponent(id)}`).catch(() => undefined);
    const scans = await this.getScans();
    return scans.find((s) => s.id === id);
  },

  async createScan(params: {
    targetId: string;
    profile: ScanProfile;
    modules: ScanModule[];
    notes?: string;
  }): Promise<Scan> {
    if (await isBackendOnline()) return backendRequest<Scan>('/scans', { method: 'POST', body: JSON.stringify(params) });
    throw new Error('The assessment backend is offline. Start the backend to run a real security assessment.');
  },

  async updateScan(id: string, updates: Partial<Scan>): Promise<Scan> {
    const scans = await this.getScans();
    const idx = scans.findIndex((s) => s.id === id);
    if (idx === -1) throw new Error('Scan not found');
    scans[idx] = { ...scans[idx], ...updates };
    setStoredData(STORAGE_KEYS.SCANS, scans);
    return scans[idx];
  },

  async stopScan(id: string): Promise<Scan> {
    return this.updateScan(id, {
      status: 'cancelled',
      completedAt: new Date().toISOString().replace('T', ' ').substring(0, 19),
    });
  },
};

// ---------------- FINDINGS SERVICE ----------------
export const findingService = {
  async getFindings(): Promise<Finding[]> {
    if (await isBackendOnline()) return backendRequest<Finding[]>('/findings');
    return getStoredData(STORAGE_KEYS.FINDINGS, INITIAL_FINDINGS);
  },

  async getFindingDetails(id: string): Promise<Finding | undefined> {
    const findings = await this.getFindings();
    return findings.find((f) => f.id === id);
  },

  async updateFindingStatus(id: string, status: FindingStatus): Promise<Finding> {
    if (await isBackendOnline()) return backendRequest<Finding>(`/findings/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify({ status }) });
    const findings = await this.getFindings();
    const idx = findings.findIndex((f) => f.id === id);
    if (idx === -1) throw new Error('Finding not found');
    findings[idx] = { ...findings[idx], status };
    setStoredData(STORAGE_KEYS.FINDINGS, findings);
    return findings[idx];
  },

  async addFinding(finding: Finding): Promise<void> {
    const findings = await this.getFindings();
    setStoredData(STORAGE_KEYS.FINDINGS, [finding, ...findings]);
  },
};

// ---------------- REPORTS SERVICE ----------------
export const reportService = {
  async getReports(): Promise<SecurityReport[]> {
    if (await isBackendOnline()) return backendRequest<SecurityReport[]>('/reports');
    return getStoredData(STORAGE_KEYS.REPORTS, INITIAL_REPORTS);
  },

  async getReportDetails(id: string): Promise<SecurityReport | undefined> {
    if (await isBackendOnline()) return backendRequest<SecurityReport>(`/reports/${encodeURIComponent(id)}`).catch(() => undefined);
    const reports = await this.getReports();
    return reports.find((r) => r.id === id);
  },

  async generateReport(scanId: string): Promise<SecurityReport> {
    if (await isBackendOnline()) return backendRequest<SecurityReport>('/reports', { method: 'POST', body: JSON.stringify({ scanId }) });
    throw new Error('The assessment backend is offline. Generated reports require real scan results.');
  },

  async deleteReport(id: string): Promise<void> {
    if (await isBackendOnline()) return backendRequest<void>(`/reports/${encodeURIComponent(id)}`, { method: 'DELETE' });
    const reports = await this.getReports();
    const filtered = reports.filter((r) => r.id !== id);
    setStoredData(STORAGE_KEYS.REPORTS, filtered);
  },
};

// ---------------- SETTINGS SERVICE ----------------
export const settingsService = {
  async getSettings(): Promise<SystemSettings> {
    if (await isBackendOnline()) {
      const settings = await backendRequest<SystemSettings | null>('/settings');
      if (settings) return settings;
    }
    return getStoredData(STORAGE_KEYS.SETTINGS, INITIAL_SETTINGS);
  },

  async updateSettings(settings: SystemSettings): Promise<SystemSettings> {
    if (await isBackendOnline()) return backendRequest<SystemSettings>('/settings', { method: 'PUT', body: JSON.stringify(settings) });
    setStoredData(STORAGE_KEYS.SETTINGS, settings);
    return settings;
  },
};
