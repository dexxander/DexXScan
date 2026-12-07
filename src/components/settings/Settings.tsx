import React, { useEffect, useState } from 'react';
import {
  Settings as SettingsIcon,
  Sliders,
  Server,
  Shield,
  Save,
  RotateCcw,
  RefreshCw,
  CheckCircle2,
  AlertCircle,
  ExternalLink,
  Terminal,
  Activity,
  Lock,
  Trash2,
} from 'lucide-react';
import { SystemSettings } from '../../types';
import { Button } from '../common/Button';
import { DemoNotice } from '../common/DemoNotice';
import { useToast } from '../common/ToastContext';
import { API_BASE_URL, checkBackendConnection, BackendHealthResponse, integrationService, IntegrationHealth, workspaceService } from '../../services/api';
import { AuthSession, WorkspaceMember } from '../../types';

interface SettingsProps {
  settings: SystemSettings;
  onSaveSettings: (settings: SystemSettings) => Promise<void>;
  isBackendConnected: boolean;
  onRefreshBackend: () => void;
  session: AuthSession | null;
  activeWorkspaceId: string;
}

export const Settings: React.FC<SettingsProps> = ({
  settings: initialSettings,
  onSaveSettings,
  isBackendConnected,
  onRefreshBackend,
  session,
  activeWorkspaceId,
}) => {
  const { toast } = useToast();
  const [activeTab, setActiveTab] = useState<'general' | 'scanning' | 'integrations' | 'security'>('integrations');
  const [formData, setFormData] = useState<SystemSettings>(initialSettings);
  const [isSaving, setIsSaving] = useState(false);
  const [isCheckingBackend, setIsCheckingBackend] = useState(false);
  const [backendHealthInfo, setBackendHealthInfo] = useState<BackendHealthResponse | null>(null);
  const [integrationHealth, setIntegrationHealth] = useState<IntegrationHealth | null>(null);
  const [members, setMembers] = useState<WorkspaceMember[]>([]);
  const [memberName, setMemberName] = useState('');
  const [memberEmail, setMemberEmail] = useState('');
  const [memberPassword, setMemberPassword] = useState('');
  const [memberRole, setMemberRole] = useState<WorkspaceMember['role']>('member');
  const [memberBusy, setMemberBusy] = useState(false);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [passwordBusy, setPasswordBusy] = useState(false);
  const currentWorkspace = session?.workspaces.find((workspace) => workspace.id === activeWorkspaceId);

  useEffect(() => { setFormData(initialSettings); }, [initialSettings]);
  useEffect(() => { setIntegrationHealth(null); }, [activeWorkspaceId]);

  useEffect(() => {
    if (activeTab !== 'security' || !session || currentWorkspace?.role !== 'admin') return;
    setMembers([]);
    void workspaceService.listMembers(activeWorkspaceId).then(setMembers).catch((error) => {
      toast({ type: 'error', title: 'Could not load workspace accounts', message: error instanceof Error ? error.message : undefined });
    });
  }, [activeTab, activeWorkspaceId, currentWorkspace?.role, session, toast]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSaving(true);
    try {
      await onSaveSettings(formData);
      setIsSaving(false);
      toast({
        type: 'success',
        title: 'Settings Saved',
        message: 'System configurations updated successfully.',
      });
    } catch {
      setIsSaving(false);
      toast({ type: 'error', title: 'Failed to save settings' });
    }
  };

  const handleTestBackend = async () => {
    setIsCheckingBackend(true);
    try {
      const result = await checkBackendConnection();
      setBackendHealthInfo(result);
      if (result.connected) {
        try { setIntegrationHealth(await integrationService.getStatus()); }
        catch { setIntegrationHealth(null); }
      }
      setIsCheckingBackend(false);
      onRefreshBackend();

      if (result.connected) {
        toast({
          type: 'success',
          title: 'Assessment Backend Connected',
          message: `Connected to ${result.url} (${result.latencyMs}ms)`,
        });
      } else {
        toast({
          type: 'warning',
          title: 'Backend Offline (Demo Mode)',
          message: result.message,
        });
      }
    } catch (err) {
      setIsCheckingBackend(false);
      toast({
        type: 'error',
        title: 'Connection Check Failed',
        message: 'Could not contact backend at specified host.',
      });
    }
  };

  const handleAddMember = async (event: React.FormEvent) => {
    event.preventDefault();
    setMemberBusy(true);
    try {
      const member = await workspaceService.addMember(activeWorkspaceId, { name: memberName, email: memberEmail, password: memberPassword, role: memberRole });
      setMembers((current) => [...current, member]);
      setMemberName(''); setMemberEmail(''); setMemberPassword(''); setMemberRole('member');
      toast({ type: 'success', title: 'Workspace account added', message: `${member.email} can now sign in.` });
    } catch (error) {
      toast({ type: 'error', title: 'Could not add account', message: error instanceof Error ? error.message : undefined });
    } finally { setMemberBusy(false); }
  };

  const handleMemberRole = async (member: WorkspaceMember, role: WorkspaceMember['role']) => {
    try {
      await workspaceService.setMemberRole(activeWorkspaceId, member.id, role);
      setMembers((current) => current.map((item) => item.id === member.id ? { ...item, role } : item));
    } catch (error) { toast({ type: 'error', title: 'Could not update account role', message: error instanceof Error ? error.message : undefined }); }
  };

  const handleRemoveMember = async (member: WorkspaceMember) => {
    try {
      await workspaceService.removeMember(activeWorkspaceId, member.id);
      setMembers((current) => current.filter((item) => item.id !== member.id));
    } catch (error) { toast({ type: 'error', title: 'Could not remove account', message: error instanceof Error ? error.message : undefined }); }
  };

  const handleChangePassword = async (event: React.FormEvent) => {
    event.preventDefault(); setPasswordBusy(true);
    try {
      await workspaceService.changePassword(currentPassword, newPassword);
      setCurrentPassword(''); setNewPassword('');
      toast({ type: 'success', title: 'Password updated', message: 'Other active sessions have been signed out.' });
    } catch (error) { toast({ type: 'error', title: 'Could not update password', message: error instanceof Error ? error.message : undefined }); }
    finally { setPasswordBusy(false); }
  };

  return (
    <div className="space-y-6 max-w-5xl mx-auto">
      {/* Banner */}
      <DemoNotice variant="card" />

      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold tracking-tight text-text-main flex items-center gap-2">
            System & Engine Settings
            <span className="text-xs font-mono font-normal px-2 py-0.5 rounded bg-accent-primary/10 text-accent-primary border border-accent-primary/30">
              v0.1.0
            </span>
          </h2>
          <p className="text-sm text-text-secondary mt-0.5">
            Configure scan execution parameters, external integration endpoints, and workspace preferences.
          </p>
        </div>

        <Button
          variant="primary"
          onClick={handleSave}
          isLoading={isSaving}
          leftIcon={<Save className="w-4 h-4" />}
        >
          Save All Changes
        </Button>
      </div>

      {/* Settings Navigation Tabs */}
      <div className="flex items-center gap-2 border-b border-border pb-px font-mono text-xs">
        {[
          { id: 'integrations', label: 'INTEGRATIONS & ENGINE', icon: Server },
          { id: 'scanning', label: 'SCANNING POLICIES', icon: Sliders },
          { id: 'general', label: 'GENERAL WORKSPACE', icon: SettingsIcon },
          { id: 'security', label: 'SECURITY & AUDIT', icon: Shield },
        ].map((tab) => {
          const Icon = tab.icon;
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id as any)}
              className={`flex items-center gap-2 px-4 py-2.5 border-b-2 font-medium transition-all ${
                isActive
                  ? 'border-accent-primary text-accent-primary bg-card/60 rounded-t-lg'
                  : 'border-transparent text-text-muted hover:text-text-main hover:bg-card/30'
              }`}
            >
              <Icon className="w-4 h-4" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* FORM SECTIONS */}
      <form onSubmit={handleSave} className="space-y-6">
        {/* TAB 1: INTEGRATIONS */}
        {activeTab === 'integrations' && (
          <div className="space-y-4">
            {/* Local assessment API */}
            <div className="bg-card border border-border rounded-xl p-5 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-border">
                <div className="flex items-center gap-3">
                  <div className="p-2.5 rounded-lg bg-sidebar border border-border text-accent-primary">
                    <Server className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="text-sm font-semibold text-text-main">
                      DexXScan Local Backend
                    </h3>
                    <p className="text-xs text-text-secondary">
                      Single-workspace API with passive assessment modules
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-3">
                  <span
                    className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-mono font-medium border ${
                      isBackendConnected
                        ? 'bg-emerald-950 text-emerald-400 border-emerald-800'
                        : 'bg-amber-950/60 text-amber-300 border-amber-800/80'
                    }`}
                  >
                    <span
                      className={`w-2 h-2 rounded-full ${
                        isBackendConnected ? 'bg-emerald-400 animate-pulse' : 'bg-amber-400'
                      }`}
                    />
                    {isBackendConnected ? 'Connected' : 'Disconnected'}
                  </span>

                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    isLoading={isCheckingBackend}
                    onClick={handleTestBackend}
                    leftIcon={<RefreshCw className="w-3.5 h-3.5" />}
                  >
                    Test Tools
                  </Button>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
                <div>
                  <label className="block font-semibold text-text-main mb-1.5">
                    Configured Backend URL
                  </label>
                  <input
                    type="text"
                    value={API_BASE_URL}
                    readOnly
                    className="w-full px-3 py-2 bg-sidebar border border-border rounded-lg text-text-main font-mono text-xs outline-none"
                  />
                  <p className="text-[11px] text-text-muted mt-1">
                    Standard local development port is <code>http://127.0.0.1:8000</code>.
                  </p>
                </div>

                <div>
                  <label className="block font-semibold text-text-main mb-1.5">
                    Current Connection Status
                  </label>
                  <div className="p-2.5 rounded-lg bg-sidebar border border-border text-[11px] font-mono text-text-secondary leading-normal">
                    {backendHealthInfo ? (
                      backendHealthInfo.message
                    ) : (
                    <>Backend unavailable. Sample data is shown; target verification and real assessment features are disabled.</>
                    )}
                  </div>
                </div>
              </div>

              {/* Local backend instructions */}
              <div className="p-3.5 rounded-xl border border-border bg-sidebar/70 text-xs space-y-2">
                <span className="font-mono text-text-main font-bold flex items-center gap-1.5">
                  <Terminal className="w-3.5 h-3.5 text-accent-primary" /> Start the local backend:
                </span>
                <pre className="bg-black/80 text-emerald-400 p-2.5 rounded-lg font-mono text-[11px] overflow-x-auto">
                  npm run backend
                </pre>
              </div>
              {integrationHealth && <div className="grid md:grid-cols-2 gap-3 text-[11px]">
                <div className="p-3 rounded-lg border border-border bg-sidebar"><span className="text-text-muted">Nmap: </span><span className="text-text-main">{integrationHealth.nmap.status}</span>{integrationHealth.nmap.version && <p className="text-text-muted mt-1 font-mono">{integrationHealth.nmap.version}</p>}</div>
                <div className="p-3 rounded-lg border border-border bg-sidebar"><span className="text-text-muted">OWASP ZAP: </span><span className="text-text-main">{integrationHealth.zap.status}</span>{integrationHealth.zap.version && <p className="text-text-muted mt-1 font-mono">{integrationHealth.zap.version}</p>}</div>
              </div>}
            </div>

            <div className="bg-card border border-border rounded-xl p-5 text-xs text-text-secondary space-y-2">
              <h3 className="font-semibold text-text-main">Available assessment modules</h3>
              <p>HTTP security headers, TLS certificate validity, cookie flags, and DNS CAA/SPF/DMARC checks run locally. Network checks use Nmap when configured and otherwise use built-in TCP connects on the same fixed port list.</p>
              <p>OWASP ZAP is optional and limited to its same-origin passive spider; form processing is disabled and active scan is never invoked. DexXScan’s built-in crawler fetches at most 10 same-origin pages.</p>
            </div>
            <div className="bg-card border border-border rounded-xl p-5 space-y-4 text-xs">
              <h3 className="font-semibold text-text-main">Optional local security tools</h3>
              <p className="text-text-secondary">Nmap uses TCP connect checks on the same fixed port list. ZAP is limited to a same-origin passive spider (depth 3, one child per page); form processing and active scan are disabled. ZAP must listen on loopback.</p>
              <div className="grid md:grid-cols-2 gap-4">
                <label className="space-y-1.5"><span className="block font-semibold text-text-main">Nmap executable path</span><input value={formData.integrations.nmapPath} onChange={(event) => setFormData({ ...formData, integrations: { ...formData.integrations, nmapPath: event.target.value } })} placeholder="/usr/bin/nmap" className="w-full px-3 py-2 bg-sidebar border border-border rounded-lg font-mono outline-none focus:border-accent-primary" /><span className="block text-[11px] text-text-muted">Leave blank to use the built-in TCP checks only.</span></label>
                <label className="space-y-1.5"><span className="block font-semibold text-text-main">OWASP ZAP local API URL</span><input value={formData.integrations.owaspZapEndpoint} onChange={(event) => setFormData({ ...formData, integrations: { ...formData.integrations, owaspZapEndpoint: event.target.value } })} placeholder="http://127.0.0.1:8080" className="w-full px-3 py-2 bg-sidebar border border-border rounded-lg font-mono outline-none focus:border-accent-primary" /><span className="block text-[11px] text-text-muted">Loopback URLs only. Leave blank to disable ZAP.</span></label>
                <label className="space-y-1.5 md:col-span-2"><span className="block font-semibold text-text-main">ZAP API key</span><input type="password" autoComplete="new-password" value={formData.integrations.owaspZapApiKey} onChange={(event) => setFormData({ ...formData, integrations: { ...formData.integrations, owaspZapApiKey: event.target.value } })} className="w-full px-3 py-2 bg-sidebar border border-border rounded-lg font-mono outline-none focus:border-accent-primary" /><span className="block text-[11px] text-text-muted">Stored in the local workspace database. Keep the API private.</span></label>
              </div>
            </div>
          </div>
        )}

        {/* TAB 2: SCANNING POLICIES */}
        {activeTab === 'scanning' && (
          <div className="bg-card border border-border rounded-xl p-5 space-y-4 text-xs">
            <h3 className="text-sm font-semibold text-text-main pb-2 border-b border-border">Assessment engine limits</h3>
            <ul className="space-y-2 text-text-secondary">
              <li>One assessment runs at a time.</li>
              <li>HTTPS requests and TLS handshakes have an 8-second timeout.</li>
              <li>HTTP checks make one GET request and do not follow redirects.</li>
              <li>Targets that resolve to private, reserved, or IPv6 addresses are rejected.</li>
              <li>The API binds to the local machine and requires a signed-in account for workspace data.</li>
            </ul>
          </div>
        )}

        {/* TAB 3: GENERAL */}
        {activeTab === 'general' && (
          <div className="bg-card border border-border rounded-xl p-5 space-y-4 text-xs">
            <h3 className="text-sm font-semibold text-text-main pb-2 border-b border-border">
              General Workspace Preferences
            </h3>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block font-semibold text-text-main mb-1.5">
                  Workspace Name
                </label>
                <input
                  type="text"
                  value={formData.general.workspaceName}
                  onChange={(e) =>
                    setFormData({
                      ...formData,
                      general: { ...formData.general, workspaceName: e.target.value },
                    })
                  }
                  className="w-full px-3 py-2 bg-sidebar border border-border rounded-lg text-text-main outline-none"
                />
              </div>

              <div>
                <label className="block font-semibold text-text-main mb-1.5">
                  Administrator Email
                </label>
                <input
                  type="email"
                  value={formData.general.adminEmail}
                  onChange={(e) =>
                    setFormData({
                      ...formData,
                      general: { ...formData.general, adminEmail: e.target.value },
                    })
                  }
                  className="w-full px-3 py-2 bg-sidebar border border-border rounded-lg text-text-main font-mono outline-none"
                />
              </div>
            </div>

            <div className="flex items-center gap-4 pt-2">
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={formData.general.soundAlerts}
                  onChange={(e) =>
                    setFormData({
                      ...formData,
                      general: { ...formData.general, soundAlerts: e.target.checked },
                    })
                  }
                  className="rounded border-border accent-accent-primary"
                />
                <span className="text-text-main">Enable sound alerts on critical findings</span>
              </label>
            </div>
          </div>
        )}

        {/* TAB 4: Security boundaries */}
        {activeTab === 'security' && (
          <div className="space-y-4">
            <div className="bg-card border border-border rounded-xl p-5 space-y-2 text-xs">
              <h3 className="text-sm font-semibold text-text-main pb-2 border-b border-border">Local accounts and workspace access</h3>
              <p className="text-text-secondary">Passwords are stored as scrypt hashes. Sessions expire after 8 hours and password changes revoke other sessions. Workspace roles are admin, member, and read-only viewer.</p>
              <p className="text-text-secondary">Keep the service on a trusted machine and do not expose port 8000 to other devices.</p>
            </div>
            {session && currentWorkspace?.role === 'admin' ? <div className="bg-card border border-border rounded-xl p-5 space-y-4 text-xs">
              <div><h3 className="text-sm font-semibold text-text-main">Manage {currentWorkspace.name} accounts</h3><p className="text-text-secondary mt-1">Adding an email already in DexXScan grants this workspace access to its existing account. For a new account, set its initial password and share it directly with the user; DexXScan does not send email invitations.</p></div>
              <div className="divide-y divide-border border-y border-border">
                {members.map((member) => <div key={member.id} className="py-2.5 flex items-center justify-between gap-3"><div className="min-w-0"><p className="text-text-main font-medium truncate">{member.name}</p><p className="text-text-muted truncate">{member.email}</p></div><select disabled={member.id === session.user.id} aria-label={`Role for ${member.email}`} value={member.role} onChange={(event) => void handleMemberRole(member, event.target.value as WorkspaceMember['role'])} className="px-2 py-1.5 bg-sidebar border border-border rounded text-[10px] disabled:opacity-50"><option value="admin">Admin</option><option value="member">Member</option><option value="viewer">Viewer</option></select>{member.id !== session.user.id && <button aria-label={`Remove ${member.email}`} onClick={() => void handleRemoveMember(member)} className="p-1.5 text-text-muted hover:text-red-300"><Trash2 className="w-3.5 h-3.5" /></button>}</div>)}
              </div>
              <form onSubmit={handleAddMember} className="grid md:grid-cols-2 gap-3">
                <input required value={memberName} onChange={(event) => setMemberName(event.target.value)} placeholder="Name" className="px-3 py-2 bg-sidebar border border-border rounded-lg outline-none" />
                <input required type="email" value={memberEmail} onChange={(event) => setMemberEmail(event.target.value)} placeholder="Email" className="px-3 py-2 bg-sidebar border border-border rounded-lg outline-none" />
                <input minLength={12} type="password" value={memberPassword} onChange={(event) => setMemberPassword(event.target.value)} placeholder="Password for new account (12+ characters)" className="px-3 py-2 bg-sidebar border border-border rounded-lg outline-none" />
                <select value={memberRole} onChange={(event) => setMemberRole(event.target.value as WorkspaceMember['role'])} className="px-3 py-2 bg-sidebar border border-border rounded-lg outline-none"><option value="member">Member</option><option value="viewer">Read-only viewer</option><option value="admin">Administrator</option></select>
                <div className="md:col-span-2 flex justify-end"><Button type="submit" size="sm" isLoading={memberBusy}>Add account to workspace</Button></div>
              </form>
            </div> : <div className="bg-card border border-border rounded-xl p-5 text-xs text-text-secondary">You need the workspace admin role to manage accounts. Current role: {currentWorkspace?.role || 'demo'}.</div>}
            {session && <form onSubmit={handleChangePassword} className="bg-card border border-border rounded-xl p-5 space-y-3 text-xs">
              <div><h3 className="text-sm font-semibold text-text-main">Change your password</h3><p className="text-text-secondary mt-1">Use at least 12 characters. Other active sessions will be revoked.</p></div>
              <div className="grid md:grid-cols-2 gap-3"><input required type="password" autoComplete="current-password" value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} placeholder="Current password" className="px-3 py-2 bg-sidebar border border-border rounded-lg outline-none" /><input required minLength={12} type="password" autoComplete="new-password" value={newPassword} onChange={(event) => setNewPassword(event.target.value)} placeholder="New password (12+ characters)" className="px-3 py-2 bg-sidebar border border-border rounded-lg outline-none" /></div>
              <div className="flex justify-end"><Button type="submit" size="sm" isLoading={passwordBusy}>Update password</Button></div>
            </form>}
          </div>
        )}

        <div className="flex justify-end gap-3 pt-4 border-t border-border">
          <Button
            type="submit"
            variant="primary"
            isLoading={isSaving}
            leftIcon={<Save className="w-4 h-4" />}
          >
            Save Settings
          </Button>
        </div>
      </form>
    </div>
  );
};
