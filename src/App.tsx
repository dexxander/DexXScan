import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  Sidebar,
  PageId,
} from './components/layout/Sidebar';
import { Header } from './components/layout/Header';
import { SearchModal } from './components/layout/SearchModal';
import { ToastProvider, useToast } from './components/common/ToastContext';
import { Dashboard } from './components/dashboard/Dashboard';
import { TargetList } from './components/targets/TargetList';
import { NewScan } from './components/scans/NewScan';
import { ScanHistory } from './components/scans/ScanHistory';
import { ScanDetails } from './components/scans/ScanDetails';
import { VulnerabilityList } from './components/vulnerabilities/VulnerabilityList';
import { ReportList } from './components/reports/ReportList';
import { Analytics } from './components/analytics/Analytics';
import { Settings } from './components/settings/Settings';
import { Login } from './components/auth/Login';
import {
  targetService,
  scanService,
  findingService,
  reportService,
  settingsService,
  checkBackendConnection,
  authService,
  workspaceService,
} from './services/api';
import {
  Target,
  Scan,
  Finding,
  SecurityReport,
  SystemSettings,
  ScanProfile,
  ScanModule,
  FindingStatus,
  AuthSession,
} from './types';
import { INITIAL_SETTINGS } from './data/mockData';

interface MainAppProps {
  session: AuthSession | null;
  onLogout: () => void;
  onSessionChange: (session: AuthSession) => void;
}

const MainApp: React.FC<MainAppProps> = ({ session, onLogout, onSessionChange }) => {
  const { toast } = useToast();

  // Navigation State
  const [activePage, setActivePage] = useState<PageId>('dashboard');
  const [selectedScanId, setSelectedScanId] = useState<string | undefined>(undefined);
  const [selectedFindingId, setSelectedFindingId] = useState<string | undefined>(undefined);
  const [preselectedTargetId, setPreselectedTargetId] = useState<string | undefined>(undefined);

  // Layout State
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(false);
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [isBackendConnected, setIsBackendConnected] = useState(false);
  const [activeWorkspaceId, setActiveWorkspaceId] = useState(() => sessionStorage.getItem('dexxscan_active_workspace') || session?.workspaces[0]?.id || '');
  const loadGeneration = useRef(0);
  const workspaceRef = useRef(activeWorkspaceId);

  // Data State
  const [targets, setTargets] = useState<Target[]>([]);
  const [scans, setScans] = useState<Scan[]>([]);
  const [findings, setFindings] = useState<Finding[]>([]);
  const [reports, setReports] = useState<SecurityReport[]>([]);
  const [settings, setSettings] = useState<SystemSettings>(INITIAL_SETTINGS);
  const [isLoading, setIsLoading] = useState(true);

  // Initial Data Load
  const loadInitialData = useCallback(async () => {
    const generation = ++loadGeneration.current;
    try {
      const [tgtData, scnData, fndData, repData, settsData] = await Promise.all([
        targetService.getTargets(),
        scanService.getScans(),
        findingService.getFindings(),
        reportService.getReports(),
        settingsService.getSettings(),
      ]);

      if (generation !== loadGeneration.current) return;
      setTargets(tgtData);
      setScans(scnData);
      setFindings(fndData);
      setReports(repData);
      const workspaceName = session?.workspaces.find((workspace) => workspace.id === activeWorkspaceId)?.name;
      setSettings(workspaceName ? { ...settsData, general: { ...settsData.general, workspaceName } } : settsData);

      // Check backend ping
      const backendStatus = await checkBackendConnection();
      if (generation === loadGeneration.current) setIsBackendConnected(backendStatus.connected);
    } catch (err) {
      if (generation === loadGeneration.current) console.error('Error loading data:', err);
    } finally {
      if (generation === loadGeneration.current) setIsLoading(false);
    }
  }, [activeWorkspaceId, session]);

  useEffect(() => {
    loadInitialData();
  }, [loadInitialData]);

  useEffect(() => {
    if (!scans.some((scan) => ['queued', 'running', 'processing'].includes(scan.status))) return;
    const timer = window.setInterval(async () => {
      const pollingWorkspaceId = activeWorkspaceId;
      try {
        const [latestScans, latestFindings, latestTargets] = await Promise.all([
          scanService.getScans(), findingService.getFindings(), targetService.getTargets(),
        ]);
        if (workspaceRef.current !== pollingWorkspaceId) return;
        setScans(latestScans);
        setFindings(latestFindings);
        setTargets(latestTargets);
      } catch (error) {
        console.error('Failed to refresh assessment status:', error);
      }
    }, 2000);
    return () => window.clearInterval(timer);
  }, [scans, activeWorkspaceId]);

  // Periodic or manual backend check
  const handleRefreshBackend = async () => {
    const backendStatus = await checkBackendConnection();
    setIsBackendConnected(backendStatus.connected);
    if (backendStatus.connected) {
      toast({
        type: 'success',
        title: 'Assessment Backend Online',
        message: `Endpoint active: ${backendStatus.url}`,
      });
    } else {
      toast({
        type: 'info',
        title: 'Assessment Backend Disconnected',
        message: 'Currently operating in frontend demonstration mode with simulated data.',
      });
    }
  };

  // Navigation router
  const handleNavigate = (page: PageId, id?: string) => {
    if (page === 'scan-details') {
      setSelectedScanId(id || scans[0]?.id);
    } else if (page === 'vulnerabilities') {
      setSelectedFindingId(id);
    } else if (page === 'new-scan') {
      setPreselectedTargetId(id);
    }
    setActivePage(page);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  // Actions
  const handleAddTarget = async (data: {
    domain: string;
    description: string;
    isAuthorized: boolean;
    verificationMethod: 'dns_txt' | 'http_file';
  }) => {
    const newTarget = await targetService.createTarget(data);
    setTargets((prev) => [newTarget, ...prev]);
  };

  const handleDeleteTarget = async (id: string) => {
    await targetService.deleteTarget(id);
    setTargets((prev) => prev.filter((t) => t.id !== id));
  };

  const handleVerifyTarget = async (id: string) => {
    const updated = await targetService.verifyTarget(id);
    setTargets((prev) => prev.map((t) => (t.id === id ? updated : t)));
  };

  const handleStartScan = async (params: {
    targetId: string;
    profile: ScanProfile;
    modules: ScanModule[];
    notes?: string;
  }): Promise<Scan> => {
    const newScan = await scanService.createScan(params);
    setScans((prev) => [newScan, ...prev]);
    // Also update target's last scan
    const updatedTargets = await targetService.getTargets();
    setTargets(updatedTargets);
    return newScan;
  };

  const handleReRunScan = async (scan: Scan) => {
    try {
      const newScan = await handleStartScan({
        targetId: scan.targetId,
        profile: scan.profile,
        modules: scan.modules,
        notes: `Re-run of ${scan.id}`,
      });
      setSelectedScanId(newScan.id);
      setActivePage('scan-details');
    } catch {
      toast({ type: 'error', title: 'Could not re-run assessment' });
    }
  };

  const handleUpdateFindingStatus = async (id: string, status: FindingStatus) => {
    const updated = await findingService.updateFindingStatus(id, status);
    setFindings((prev) => prev.map((f) => (f.id === id ? updated : f)));
  };

  const handleGenerateReport = async (scanId: string) => {
    const newReport = await reportService.generateReport(scanId);
    setReports((prev) => [newReport, ...prev]);
  };

  const handleDeleteReport = async (id: string) => {
    await reportService.deleteReport(id);
    setReports((prev) => prev.filter((r) => r.id !== id));
  };

  const handleSaveSettings = async (newSettings: SystemSettings) => {
    const updated = await settingsService.updateSettings(newSettings);
    setSettings(updated);
    const activeWorkspace = session?.workspaces.find((workspace) => workspace.id === activeWorkspaceId);
    if (session && activeWorkspace?.role === 'admin' && newSettings.general.workspaceName.trim() && newSettings.general.workspaceName.trim() !== activeWorkspace.name) {
      const renamed = await workspaceService.rename(activeWorkspaceId, newSettings.general.workspaceName.trim());
      onSessionChange(authService.saveSession({ ...session, workspaces: session.workspaces.map((workspace) => workspace.id === renamed.id ? renamed : workspace) }));
    }
  };

  const handleSelectWorkspace = (workspaceId: string) => {
    loadGeneration.current++;
    workspaceRef.current = workspaceId;
    sessionStorage.setItem('dexxscan_active_workspace', workspaceId);
    setActiveWorkspaceId(workspaceId);
    setTargets([]); setScans([]); setFindings([]); setReports([]);
    setIsLoading(true);
  };

  // Selected scan for details
  const activeScanDetails = scans.find((s) => s.id === selectedScanId) || scans[0];

  return (
    <div className="flex min-h-screen bg-background text-text-main font-sans antialiased">
      {/* Persistent Collapsible Sidebar */}
      <Sidebar
        activePage={activePage}
        onNavigate={handleNavigate}
        isCollapsed={isSidebarCollapsed}
        onToggleCollapse={() => setIsSidebarCollapsed(!isSidebarCollapsed)}
        isBackendConnected={isBackendConnected}
        session={session}
        activeWorkspaceId={activeWorkspaceId}
      />

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Sticky Header */}
        <Header
          activePage={activePage}
          onNavigate={handleNavigate}
          onOpenSearch={() => setIsSearchOpen(true)}
          isBackendConnected={isBackendConnected}
          session={session}
          activeWorkspaceId={activeWorkspaceId}
          onSelectWorkspace={handleSelectWorkspace}
          onWorkspaceCreated={(workspace) => {
            if (!session) return;
            onSessionChange(authService.saveSession({ ...session, workspaces: [...session.workspaces, workspace] }));
            handleSelectWorkspace(workspace.id);
          }}
          onLogout={onLogout}
          onRefreshBackend={handleRefreshBackend}
        />

        {/* Dynamic Page Views */}
        <main className="flex-1 p-6 overflow-y-auto">
          {isLoading ? (
            <div className="flex flex-col items-center justify-center min-h-[60vh] gap-3">
              <div className="w-8 h-8 border-2 border-accent-primary border-t-transparent rounded-full animate-spin" />
              <p className="text-xs font-mono text-text-muted">Loading DexXScan Security Platform...</p>
            </div>
          ) : (
            <>
              {activePage === 'dashboard' && (
                <Dashboard
                  targets={targets}
                  scans={scans}
                  findings={findings}
                  onNavigate={handleNavigate}
                />
              )}

              {activePage === 'targets' && (
                <TargetList
                  targets={targets}
                  onAddTarget={handleAddTarget}
                  onDeleteTarget={handleDeleteTarget}
                  onVerifyTarget={handleVerifyTarget}
                  onNavigate={handleNavigate}
                />
              )}

              {activePage === 'new-scan' && (
                <NewScan
                  targets={targets}
                  isBackendConnected={isBackendConnected}
                  preselectedTargetId={preselectedTargetId}
                  onStartScan={handleStartScan}
                  onNavigate={handleNavigate}
                />
              )}

              {activePage === 'scan-history' && (
                <ScanHistory
                  scans={scans}
                  onNavigate={handleNavigate}
                  onReRunScan={handleReRunScan}
                />
              )}

              {activePage === 'scan-details' && (
                <ScanDetails
                  scan={activeScanDetails}
                  findings={findings}
                  onNavigate={handleNavigate}
                  onGenerateReport={handleGenerateReport}
                  onReRunScan={handleReRunScan}
                />
              )}

              {activePage === 'vulnerabilities' && (
                <VulnerabilityList
                  findings={findings}
                  initialFindingId={selectedFindingId}
                  onUpdateStatus={handleUpdateFindingStatus}
                  onNavigate={handleNavigate}
                />
              )}

              {activePage === 'reports' && (
                <ReportList
                  reports={reports}
                  scans={scans}
                  findings={findings}
                  onGenerateReport={handleGenerateReport}
                  onDeleteReport={handleDeleteReport}
                  onNavigate={handleNavigate}
                />
              )}

              {activePage === 'analytics' && (
                <Analytics
                  targets={targets}
                  scans={scans}
                  findings={findings}
                  onNavigate={handleNavigate}
                />
              )}

              {activePage === 'settings' && (
                <Settings
                  settings={settings}
                  onSaveSettings={handleSaveSettings}
                  isBackendConnected={isBackendConnected}
                  onRefreshBackend={handleRefreshBackend}
                  session={session}
                  activeWorkspaceId={activeWorkspaceId}
                />
              )}
            </>
          )}
        </main>
      </div>

      {/* Global Search / Command Palette Modal */}
      <SearchModal
        isOpen={isSearchOpen}
        onClose={() => setIsSearchOpen(false)}
        onNavigate={handleNavigate}
        targets={targets}
        scans={scans}
        findings={findings}
      />
    </div>
  );
};

const AuthGate: React.FC = () => {
  const [mode, setMode] = useState<'checking' | 'setup' | 'login' | 'demo' | 'app'>('checking');
  const [session, setSession] = useState<AuthSession | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const backend = await checkBackendConnection();
      if (cancelled) return;
      if (!backend.connected) { setMode('demo'); return; }
      const restored = await authService.restoreSession();
      if (cancelled) return;
      if (restored) { setSession(restored); setMode('app'); return; }
      try { setMode(await authService.bootstrapStatus() ? 'setup' : 'login'); }
      catch { setMode('login'); }
    })();
    return () => { cancelled = true; };
  }, []);

  if (mode === 'checking') return <div className="min-h-screen bg-background flex items-center justify-center text-xs text-text-muted">Connecting to local backend…</div>;
  if (mode === 'setup' || mode === 'login') return <Login needsBootstrap={mode === 'setup'} onLogin={async (email, password) => { const result = await authService.login(email, password); setSession(result); setMode('app'); return result; }} onBootstrap={async (input) => { const result = await authService.bootstrap(input); setSession(result); setMode('app'); return result; }} />;
  if (mode === 'demo') return <MainApp session={null} onLogout={() => undefined} onSessionChange={() => undefined} />;
  return <MainApp session={session} onLogout={() => { void authService.logout(); setSession(null); setMode('login'); }} onSessionChange={setSession} />;
};

export default function App() {
  return <ToastProvider><AuthGate /></ToastProvider>;
}
