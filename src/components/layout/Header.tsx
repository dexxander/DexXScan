import React, { useState } from 'react';
import {
  Bell,
  Search,
  Plus,
  ChevronRight,
  ExternalLink,
} from 'lucide-react';
import { PageId } from './Sidebar';
import { Button } from '../common/Button';
import { AuthSession, Finding, Scan, Target, Workspace } from '../../types';
import { workspaceService } from '../../services/api';

interface HeaderProps {
  activePage: PageId;
  onNavigate: (page: PageId, targetOrScanId?: string) => void;
  onOpenSearch: () => void;
  isBackendConnected: boolean;
  onRefreshBackend: () => void;
  session: AuthSession | null;
  findings: Finding[];
  scans: Scan[];
  targets: Target[];
  testWorkspaceName: string;
  activeWorkspaceId: string;
  onSelectWorkspace: (id: string) => void;
  onWorkspaceCreated: (workspace: Workspace) => void;
  onLogout: () => void;
}

export const Header: React.FC<HeaderProps> = ({
  activePage,
  onNavigate,
  onOpenSearch,
  isBackendConnected,
  onRefreshBackend,
  session,
  findings,
  scans,
  targets,
  testWorkspaceName,
  activeWorkspaceId,
  onSelectWorkspace,
  onWorkspaceCreated,
  onLogout,
}) => {
  const [showNotifications, setShowNotifications] = useState(false);
  const [showProfileMenu, setShowProfileMenu] = useState(false);
  const [showCreateWorkspace, setShowCreateWorkspace] = useState(false);
  const [newWorkspaceName, setNewWorkspaceName] = useState('');
  const [workspaceError, setWorkspaceError] = useState('');
  const [creatingWorkspace, setCreatingWorkspace] = useState(false);
  const [now] = useState(() => Date.now());
  const displayUser = session?.user || { id: 'test-mode', name: 'Test Mode', email: 'Authentication disabled', role: 'admin' as const };
  const notifications = [
    ...findings.map((finding) => ({
      id: `finding-${finding.id}`,
      title: `${finding.severity === 'critical' ? 'Critical' : finding.severity === 'high' ? 'High' : 'New'} finding · ${finding.targetDomain}`,
      detail: `${finding.name} · ${finding.status.replace('_', ' ')}`,
      timestamp: finding.firstDetected,
      page: 'vulnerabilities' as PageId,
      entityId: finding.id,
    })),
    ...scans.filter((scan) => ['completed', 'failed'].includes(scan.status)).map((scan) => ({
      id: `scan-${scan.id}`,
      title: scan.status === 'completed' ? `Assessment completed · ${scan.targetDomain}` : `Assessment failed · ${scan.targetDomain}`,
      detail: `${scan.findingsCount.total} finding${scan.findingsCount.total === 1 ? '' : 's'} · ${scan.id}`,
      timestamp: scan.completedAt || scan.startedAt,
      page: 'scan-details' as PageId,
      entityId: scan.id,
    })),
    ...targets.filter((target) => target.verificationStatus === 'pending').map((target) => ({
      id: `target-${target.id}`,
      title: `Target verification pending · ${target.domain}`,
      detail: `Publish the ${target.verificationMethod === 'http_file' ? 'HTTPS token file' : 'DNS TXT challenge'} to enable assessments.`,
      timestamp: target.createdAt,
      page: 'targets' as PageId,
      entityId: target.id,
    })),
  ].sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp)).slice(0, 6);
  const timeAgo = (timestamp: string) => {
    const elapsedMinutes = Math.max(0, Math.floor((now - Date.parse(timestamp)) / 60_000));
    if (!Number.isFinite(elapsedMinutes) || elapsedMinutes < 1) return 'just now';
    if (elapsedMinutes < 60) return `${elapsedMinutes}m ago`;
    if (elapsedMinutes < 1440) return `${Math.floor(elapsedMinutes / 60)}h ago`;
    return `${Math.floor(elapsedMinutes / 1440)}d ago`;
  };

  const pageTitles: Record<PageId, { title: string; subtitle: string; category: string }> = {
    dashboard: {
      category: 'Overview',
      title: 'Security Overview',
      subtitle: 'Monitor website security assessments and vulnerability posture',
    },
    targets: {
      category: 'Assessment',
      title: 'Registered Targets',
      subtitle: 'Manage and verify authorized target assets for penetration testing',
    },
    'new-scan': {
      category: 'Assessment',
      title: 'New Security Assessment',
      subtitle: 'Configure scope, modules, and initiate authorized vulnerability scans',
    },
    'scan-history': {
      category: 'Assessment',
      title: 'Scan History',
      subtitle: 'Review historical penetration tests, track regressions, and compare audits',
    },
    'scan-details': {
      category: 'Assessment',
      title: 'Assessment Results',
      subtitle: 'In-depth scan telemetry, technical evidence, and security scoring',
    },
    vulnerabilities: {
      category: 'Assessment',
      title: 'Vulnerability Management',
      subtitle: 'Triage, inspect, and track remediation states for detected security findings',
    },
    reports: {
      category: 'Reporting',
      title: 'Security Reports',
      subtitle: 'Generate and review professional executive and technical audit reports',
    },
    analytics: {
      category: 'Reporting',
      title: 'Security Analytics',
      subtitle: 'Macro vulnerability trends, category distributions, and posture metrics',
    },
    settings: {
      category: 'System',
      title: 'System & Engine Settings',
      subtitle: 'Configure scan parameters, rate limits, and external tool integrations',
    },
  };

  const currentInfo = pageTitles[activePage] || {
    category: 'Assessment',
    title: 'Security Dashboard',
    subtitle: 'DexXScan Security Platform',
  };

  return (
    <header className="h-16 bg-sidebar/80 backdrop-blur-md border-b border-border px-6 flex items-center justify-between z-20 sticky top-0">
      {/* Left Title and Breadcrumbs */}
      <div className="flex items-center gap-3">
        <div>
          <div className="flex items-center gap-1.5 text-xs text-text-muted">
            <span>DexXScan</span>
            <ChevronRight className="w-3.5 h-3.5" />
            <span className="text-text-secondary">{currentInfo.category}</span>
            <ChevronRight className="w-3.5 h-3.5" />
            <span className="text-accent-primary font-medium">{currentInfo.title}</span>
          </div>
          <h1 className="text-lg font-bold text-text-main leading-tight tracking-tight">
            {currentInfo.title}
          </h1>
        </div>
      </div>

      {/* Right Controls */}
      <div className="flex items-center gap-3">
        {/* Backend Status indicator */}
        <button
          onClick={onRefreshBackend}
          className={`hidden md:flex items-center gap-2 px-2.5 py-1.5 rounded-lg border text-xs font-mono transition-all ${
            isBackendConnected
              ? 'bg-emerald-950/30 border-emerald-800/60 text-emerald-300 hover:bg-emerald-900/40'
              : 'bg-amber-950/20 border-amber-800/50 text-amber-300 hover:bg-amber-900/30'
          }`}
          title="Click to check backend connectivity"
        >
          <span
            className={`w-2 h-2 rounded-full ${
              isBackendConnected ? 'bg-emerald-400 animate-pulse' : 'bg-amber-400'
            }`}
          />
          <span>API: {isBackendConnected ? 'Connected' : 'Offline'}</span>
        </button>

        {/* Global Search trigger */}
        <button
          onClick={onOpenSearch}
          className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-card/80 border border-border hover:border-slate-600 text-xs text-text-secondary hover:text-text-main transition-all group shadow-sm"
        >
          <Search className="w-3.5 h-3.5 text-text-muted group-hover:text-accent-primary transition-colors" />
          <span className="hidden sm:inline">Search targets, scans, CVEs...</span>
          <kbd className="hidden lg:inline-flex items-center px-1.5 py-0.5 rounded text-[10px] bg-elevated border border-border text-text-muted font-mono">
            Ctrl K
          </kbd>
        </button>

        {/* Primary Action Button */}
        {activePage !== 'new-scan' && (
          <Button
            size="sm"
            variant="primary"
            onClick={() => onNavigate('new-scan')}
            leftIcon={<Plus className="w-3.5 h-3.5" />}
          >
            New Assessment
          </Button>
        )}

        {/* Notifications Dropdown */}
        <div className="relative">
          <button
            onClick={() => {
              setShowNotifications(!showNotifications);
              setShowProfileMenu(false);
            }}
            className="relative p-2 rounded-lg bg-card border border-border hover:border-slate-600 text-text-secondary hover:text-text-main transition-colors"
            aria-label="Notifications"
          >
            <Bell className="w-4 h-4" />
            {notifications.length > 0 && <span className="absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-red-500 ring-2 ring-card" />}
          </button>

          {showNotifications && (
            <div className="absolute right-0 mt-2 w-80 bg-card border border-border rounded-xl shadow-2xl p-3 z-50 animate-in fade-in zoom-in-95">
              <div className="flex items-center justify-between pb-2 border-b border-border">
                <span className="text-xs font-semibold text-text-main uppercase font-mono">
                  Recent activity ({notifications.length})
                </span>
              </div>
              {notifications.length ? <div className="py-2 space-y-2">
                {notifications.map((notification) => <button key={notification.id} className="w-full p-2.5 text-left rounded-lg bg-elevated/50 hover:bg-elevated transition-colors" onClick={() => { setShowNotifications(false); onNavigate(notification.page, notification.entityId); }}>
                  <span className="flex items-center justify-between gap-2 text-xs font-medium text-text-main"><span className="truncate">{notification.title}</span><span className="shrink-0 text-[10px] text-text-muted font-mono">{timeAgo(notification.timestamp)}</span></span>
                  <span className="mt-1 block truncate text-[11px] text-text-secondary">{notification.detail}</span>
                </button>)}
              </div> : <p className="py-4 text-center text-xs text-text-muted">No recent activity.</p>}
            </div>
          )}
        </div>

        {/* User Profile dropdown */}
        <div className="relative">
          <button
            onClick={() => {
              setShowProfileMenu(!showProfileMenu);
              setShowNotifications(false);
            }}
            className="flex items-center gap-2 p-1.5 rounded-lg bg-card border border-border hover:border-slate-600 transition-colors"
          >
            <div className="w-7 h-7 rounded-full bg-accent-primary/20 border border-accent-primary/40 text-accent-primary flex items-center justify-center text-xs font-bold font-mono">
              {displayUser.name.split(/\s+/).map((part) => part[0]).join('').slice(0, 2).toUpperCase()}
            </div>
          </button>

          {showProfileMenu && (
            <div className="absolute right-0 mt-2 w-72 bg-card border border-border rounded-xl shadow-2xl p-3 z-50">
              <div className="pb-3 border-b border-border">
                <p className="text-sm font-semibold text-text-main">{displayUser.name}</p>
                <p className="text-xs text-text-secondary truncate">{displayUser.email}</p>
                {!session && <p className="mt-1 text-[11px] text-text-muted truncate">{testWorkspaceName}</p>}
                <span className="inline-block mt-1 text-[10px] font-mono px-2 py-0.5 rounded bg-elevated border border-border text-accent-primary">
                  {session?.workspaces.find((workspace) => workspace.id === activeWorkspaceId)?.role || displayUser.role}
                </span>
              </div>
              {session && <div className="py-3 border-b border-border space-y-2">
                <label className="block text-[10px] uppercase tracking-wider text-text-muted font-mono">Workspace</label>
                <select value={activeWorkspaceId} onChange={(event) => onSelectWorkspace(event.target.value)} className="w-full px-2.5 py-2 bg-sidebar border border-border rounded-lg text-xs text-text-main outline-none">
                  {session.workspaces.map((workspace) => <option key={workspace.id} value={workspace.id}>{workspace.name} · {workspace.role}</option>)}
                </select>
                <button onClick={() => { setWorkspaceError(''); setNewWorkspaceName(''); setShowCreateWorkspace((visible) => !visible); }} className="text-xs text-accent-primary hover:underline">
                  {showCreateWorkspace ? 'Cancel workspace creation' : '+ Create workspace'}
                </button>
                {showCreateWorkspace && <div className="space-y-2">
                  <input autoFocus value={newWorkspaceName} onChange={(event) => setNewWorkspaceName(event.target.value)} placeholder="Workspace name" className="w-full px-2.5 py-2 bg-sidebar border border-border rounded-lg text-xs outline-none focus:border-accent-primary" />
                  {workspaceError && <p className="text-[11px] text-red-300">{workspaceError}</p>}
                  <Button size="sm" isLoading={creatingWorkspace} disabled={!newWorkspaceName.trim()} onClick={async () => {
                    setCreatingWorkspace(true); setWorkspaceError('');
                    try { const workspace = await workspaceService.create(newWorkspaceName.trim()); onWorkspaceCreated(workspace); setNewWorkspaceName(''); setShowCreateWorkspace(false); }
                    catch (error) { setWorkspaceError(error instanceof Error ? error.message : 'Could not create workspace.'); }
                    finally { setCreatingWorkspace(false); }
                  }}>Create and switch</Button>
                </div>}
              </div>}
              <div className="py-2 space-y-1 text-xs">
                <button
                  onClick={() => {
                    setShowProfileMenu(false);
                    onNavigate('settings');
                  }}
                  className="w-full text-left px-2 py-1.5 rounded hover:bg-elevated text-text-secondary hover:text-text-main flex items-center justify-between"
                >
                  <span>Workspace Settings</span>
                  <ExternalLink className="w-3 h-3 text-text-muted" />
                </button>
                <button
                  onClick={() => {
                    setShowProfileMenu(false);
                    onNavigate('targets');
                  }}
                  className="w-full text-left px-2 py-1.5 rounded hover:bg-elevated text-text-secondary hover:text-text-main"
                >
                  Authorized Targets
                </button>
              </div>
              <div className="pt-2 border-t border-border">
                {session ? <button onClick={onLogout} className="w-full text-left px-2 py-2 rounded text-xs text-text-secondary hover:text-red-300 hover:bg-red-950/30">Sign out</button> : <div className="text-[11px] text-amber-300 bg-amber-950/30 p-2 rounded border border-amber-900/40">Testing mode · no sign-in</div>}
              </div>
            </div>
          )}
        </div>
      </div>
    </header>
  );
};
