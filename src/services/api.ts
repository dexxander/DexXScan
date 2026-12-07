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
  AuthSession,
  Workspace,
  WorkspaceMember,
} from '../types';
import { DEFAULT_SETTINGS } from '../data/defaultSettings';

const configuredApiBaseUrl = import.meta.env.VITE_API_BASE_URL?.replace(/\/+$/, '');
export const API_BASE_URL = configuredApiBaseUrl || (import.meta.env.DEV ? 'http://127.0.0.1:8000' : '');

async function backendRequest<T>(path: string, init?: RequestInit): Promise<T> {
  if (!API_BASE_URL) throw new Error('VITE_API_BASE_URL is missing from this frontend build. Configure it to the deployed DexXScan API URL and redeploy.');
  const token = sessionStorage.getItem('dexxscan_session_token');
  const workspaceId = sessionStorage.getItem('dexxscan_active_workspace');
  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), 20_000);
  let response: Response;
  try {
    response = await fetch(`${API_BASE_URL}/api/v1${path}`, {
      ...init,
      signal: init?.signal || controller.signal,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(workspaceId ? { 'X-Workspace-Id': workspaceId } : {}),
        ...init?.headers,
      },
    });
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') throw new Error(`The DexXScan API request timed out at ${API_BASE_URL}.`);
    throw new Error(`Could not reach the DexXScan API at ${API_BASE_URL}. Check the API URL and backend status.`);
  } finally {
    window.clearTimeout(timeoutId);
  }
  if (!response.ok) {
    let message = `Backend responded with HTTP status ${response.status}`;
    try { message = (await response.json()).detail || message; } catch { /* keep status message */ }
    throw new Error(message);
  }
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}

export interface BackendHealthResponse {
  connected: boolean;
  url: string;
  latencyMs?: number;
  version?: string;
  zapStatus?: string;
  nmapStatus?: string;
  sslyzeStatus?: string;
  authenticationRequired?: boolean;
  defaultWorkspaceId?: string;
  defaultWorkspaceName?: string;
  message: string;
}

export interface IntegrationHealth {
  nmap: { status: string; version: string };
  zap: { status: string; version: string };
}

// Check the configured assessment API connection.
export async function checkBackendConnection(): Promise<BackendHealthResponse> {
  if (!API_BASE_URL) return { connected: false, url: '', message: 'VITE_API_BASE_URL is missing from this frontend build. Configure it to the deployed DexXScan API URL and redeploy.' };
  const startTime = performance.now();
  try {
    const controller = new AbortController();
    const timeoutId = window.setTimeout(() => controller.abort(), 8000);
    let res: Response;
    try {
      res = await fetch(`${API_BASE_URL}/api/v1/health`, { method: 'GET', signal: controller.signal });
    } finally {
      window.clearTimeout(timeoutId);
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
        authenticationRequired: data.authenticationRequired !== false,
        defaultWorkspaceId: data.defaultWorkspaceId,
        defaultWorkspaceName: data.defaultWorkspaceName,
        message: 'Connected to the DexXScan assessment API',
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
      message: `Assessment API unavailable at ${API_BASE_URL} (${errorMsg}).`,
    };
  }
}

// ---------------- AUTH SERVICE ----------------
export const authService = {
  getStoredSession(): AuthSession | null {
    try {
      const token = sessionStorage.getItem('dexxscan_session_token');
      const user = sessionStorage.getItem('dexxscan_session_user');
      const workspaces = sessionStorage.getItem('dexxscan_workspaces');
      if (!token || !user || !workspaces) return null;
      return { token, user: JSON.parse(user), workspaces: JSON.parse(workspaces) };
    } catch { return null; }
  },
  saveSession(session: AuthSession): AuthSession {
    sessionStorage.setItem('dexxscan_session_token', session.token);
    sessionStorage.setItem('dexxscan_session_user', JSON.stringify(session.user));
    sessionStorage.setItem('dexxscan_workspaces', JSON.stringify(session.workspaces));
    if (!sessionStorage.getItem('dexxscan_active_workspace') || !session.workspaces.some((ws) => ws.id === sessionStorage.getItem('dexxscan_active_workspace')))
      sessionStorage.setItem('dexxscan_active_workspace', session.workspaces[0]?.id || '');
    return session;
  },
  async bootstrapStatus(): Promise<boolean> {
    const data = await backendRequest<{ needsBootstrap: boolean }>('/auth/bootstrap-status');
    return data.needsBootstrap;
  },
  async restoreSession(): Promise<AuthSession | null> {
    const stored = this.getStoredSession();
    if (!stored) return null;
    try {
      const data = await backendRequest<{ user: User; workspaces: Workspace[] }>('/auth/me');
      return this.saveSession({ ...stored, user: data.user, workspaces: data.workspaces });
    } catch {
      this.clearSession();
      return null;
    }
  },
  async login(email: string, password: string): Promise<AuthSession> {
    const result = await backendRequest<AuthSession>('/auth/login', { method: 'POST', body: JSON.stringify({ email, password }) });
    return this.saveSession(result);
  },
  async bootstrap(input: { name: string; email: string; password: string; workspaceName: string }): Promise<AuthSession> {
    const result = await backendRequest<AuthSession>('/auth/bootstrap', { method: 'POST', body: JSON.stringify(input) });
    return this.saveSession(result);
  },
  clearSession(): void {
    sessionStorage.removeItem('dexxscan_session_token');
    sessionStorage.removeItem('dexxscan_session_user');
    sessionStorage.removeItem('dexxscan_workspaces');
    sessionStorage.removeItem('dexxscan_active_workspace');
  },
  async logout(): Promise<void> {
    try { await backendRequest<void>('/auth/logout', { method: 'POST' }); } catch { /* Clearing the browser session is sufficient when the API is offline. */ }
    this.clearSession();
  },
};

export const workspaceService = {
  async list(): Promise<Workspace[]> { return backendRequest<Workspace[]>('/workspaces'); },
  async create(name: string): Promise<Workspace> { return backendRequest<Workspace>('/workspaces', { method: 'POST', body: JSON.stringify({ name }) }); },
  async rename(workspaceId: string, name: string): Promise<Workspace> { return backendRequest<Workspace>(`/workspaces/${encodeURIComponent(workspaceId)}`, { method: 'PATCH', body: JSON.stringify({ name }) }); },
  async listMembers(workspaceId: string): Promise<WorkspaceMember[]> { return backendRequest<WorkspaceMember[]>(`/workspaces/${encodeURIComponent(workspaceId)}/members`); },
  async addMember(workspaceId: string, input: { name: string; email: string; password?: string; role: WorkspaceMember['role'] }): Promise<WorkspaceMember> {
    return backendRequest<WorkspaceMember>(`/workspaces/${encodeURIComponent(workspaceId)}/members`, { method: 'POST', body: JSON.stringify(input) });
  },
  async setMemberRole(workspaceId: string, userId: string, role: WorkspaceMember['role']): Promise<void> {
    await backendRequest<void>(`/workspaces/${encodeURIComponent(workspaceId)}/members/${encodeURIComponent(userId)}`, { method: 'PATCH', body: JSON.stringify({ role }) });
  },
  async removeMember(workspaceId: string, userId: string): Promise<void> {
    await backendRequest<void>(`/workspaces/${encodeURIComponent(workspaceId)}/members/${encodeURIComponent(userId)}`, { method: 'DELETE' });
  },
  async changePassword(currentPassword: string, newPassword: string): Promise<void> {
    await backendRequest<void>('/auth/password', { method: 'POST', body: JSON.stringify({ currentPassword, newPassword }) });
  },
};

export const integrationService = {
  async getStatus(): Promise<IntegrationHealth> { return backendRequest<IntegrationHealth>('/integrations/status'); },
};

// ---------------- TARGETS SERVICE ----------------
export const targetService = {
  async getTargets(): Promise<Target[]> { return backendRequest<Target[]>('/targets'); },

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
    return backendRequest<Target>('/targets', { method: 'POST', body: JSON.stringify(data) });
  },

  async verifyTarget(id: string): Promise<Target> { return backendRequest<Target>(`/targets/${encodeURIComponent(id)}/verify`, { method: 'POST' }); },

  async deleteTarget(id: string): Promise<void> { return backendRequest<void>(`/targets/${encodeURIComponent(id)}`, { method: 'DELETE' }); },

  async updateTarget(id: string, updates: Partial<Target>): Promise<Target> { return backendRequest<Target>(`/targets/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(updates) }); },
};

// ---------------- SCANS SERVICE ----------------
export const scanService = {
  async getScans(): Promise<Scan[]> { return backendRequest<Scan[]>('/scans'); },

  async createScan(params: {
    targetId: string;
    profile: ScanProfile;
    modules: ScanModule[];
    notes?: string;
  }): Promise<Scan> {
    return backendRequest<Scan>('/scans', { method: 'POST', body: JSON.stringify(params) });
  },
};

// ---------------- FINDINGS SERVICE ----------------
export const findingService = {
  async getFindings(): Promise<Finding[]> { return backendRequest<Finding[]>('/findings'); },

  async getFindingDetails(id: string): Promise<Finding | undefined> {
    const findings = await this.getFindings();
    return findings.find((f) => f.id === id);
  },

  async updateFindingStatus(id: string, status: FindingStatus): Promise<Finding> {
    return backendRequest<Finding>(`/findings/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify({ status }) });
  },
};

// ---------------- REPORTS SERVICE ----------------
export const reportService = {
  async getReports(): Promise<SecurityReport[]> { return backendRequest<SecurityReport[]>('/reports'); },

  async generateReport(scanId: string): Promise<SecurityReport> {
    return backendRequest<SecurityReport>('/reports', { method: 'POST', body: JSON.stringify({ scanId }) });
  },

  async deleteReport(id: string): Promise<void> { return backendRequest<void>(`/reports/${encodeURIComponent(id)}`, { method: 'DELETE' }); },
};

// ---------------- SETTINGS SERVICE ----------------
export const settingsService = {
  async getSettings(): Promise<SystemSettings> {
    const saved = await backendRequest<Partial<SystemSettings> | null>('/settings');
    if (!saved) return DEFAULT_SETTINGS;
    return {
      general: { ...DEFAULT_SETTINGS.general, ...saved.general },
      scanning: { ...DEFAULT_SETTINGS.scanning, ...saved.scanning },
      integrations: { ...DEFAULT_SETTINGS.integrations, ...saved.integrations },
      security: { ...DEFAULT_SETTINGS.security, ...saved.security },
    };
  },

  async updateSettings(settings: SystemSettings): Promise<SystemSettings> { return backendRequest<SystemSettings>('/settings', { method: 'PUT', body: JSON.stringify(settings) }); },
};
