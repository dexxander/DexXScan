import React, { useState } from 'react';
import {
  PlayCircle,
  Shield,
  ShieldCheck,
  ShieldAlert,
  Server,
  Lock,
  Globe,
  Sliders,
  AlertTriangle,
  Check,
  Info,
  Terminal,
  Activity,
  Flame,
  Clock,
  ArrowRight,
} from 'lucide-react';
import { Target, ScanProfile, ScanModule, Scan } from '../../types';
import { Button } from '../common/Button';
import { VerificationBadge, RiskBadge } from '../common/Badge';
import { DemoNotice } from '../common/DemoNotice';
import { useToast } from '../common/ToastContext';
import { PageId } from '../layout/Sidebar';

interface NewScanProps {
  targets: Target[];
  isBackendConnected: boolean;
  preselectedTargetId?: string;
  onStartScan: (params: {
    targetId: string;
    profile: ScanProfile;
    modules: ScanModule[];
    notes?: string;
  }) => Promise<Scan>;
  onNavigate: (page: PageId, id?: string) => void;
}

export const NewScan: React.FC<NewScanProps> = ({
  targets,
  isBackendConnected,
  preselectedTargetId,
  onStartScan,
  onNavigate,
}) => {
  const { toast } = useToast();

  const verifiedTargets = targets.filter((t) => t.verificationStatus === 'verified');
  const defaultTargetId =
    preselectedTargetId || (verifiedTargets.length > 0 ? verifiedTargets[0].id : targets[0]?.id || '');

  const [selectedTargetId, setSelectedTargetId] = useState<string>(defaultTargetId);
  const [selectedProfile, setSelectedProfile] = useState<ScanProfile>('standard');
  const [selectedModules, setSelectedModules] = useState<ScanModule[]>([
    'http_headers',
    'ssl_tls',
    'cookie_security',
    'dns_security',
  ]);
  const [responsibleTestingAgreed, setResponsibleTestingAgreed] = useState<boolean>(false);
  const [scanNotes, setScanNotes] = useState<string>('');
  const [isLaunching, setIsLaunching] = useState<boolean>(false);

  const availableModules: ScanModule[] = ['http_headers', 'ssl_tls', 'cookie_security', 'dns_security', 'network_exposure', 'web_vulnerabilities'];

  const selectedTarget = targets.find((t) => t.id === selectedTargetId);

  // Profile presets
  const handleProfileChange = (profile: ScanProfile) => {
    setSelectedProfile(profile);
    const presets: Record<Exclude<ScanProfile, 'custom'>, ScanModule[]> = {
      quick: ['http_headers', 'ssl_tls', 'cookie_security'],
      standard: ['http_headers', 'ssl_tls', 'cookie_security', 'dns_security'],
      comprehensive: [...availableModules],
    };
    if (profile !== 'custom') setSelectedModules(presets[profile]);
  };

  const toggleModule = (mod: ScanModule) => {
    if (!availableModules.includes(mod)) return;
    if (selectedProfile !== 'custom') {
      setSelectedProfile('custom');
    }
    if (selectedModules.includes(mod)) {
      if (selectedModules.length <= 1) {
        toast({ type: 'warning', title: 'At least one module must remain selected' });
        return;
      }
      setSelectedModules(selectedModules.filter((m) => m !== mod));
    } else {
      setSelectedModules([...selectedModules, mod]);
    }
  };

  const moduleDefinitions: {
    id: ScanModule;
    title: string;
    description: string;
    tool: string;
    badge: string;
    isActiveVector: boolean;
  }[] = [
    {
      id: 'http_headers',
      title: 'HTTP Security Headers',
      description: 'Check HSTS, CSP, X-Content-Type-Options, X-Frame-Options, and Referrer-Policy',
      tool: 'Header Inspector',
      badge: 'Passive',
      isActiveVector: false,
    },
    {
      id: 'ssl_tls',
      title: 'TLS Certificate Validation',
      description: 'Check the HTTPS certificate chain, hostname, and expiry.',
      tool: 'Native TLS',
      badge: 'Passive',
      isActiveVector: false,
    },
    {
      id: 'cookie_security',
      title: 'Cookie Security',
      description: 'Check Set-Cookie headers for SameSite, Secure, and HttpOnly attributes.',
      tool: 'Cookie Analyzer',
      badge: 'Passive',
      isActiveVector: false,
    },
    {
      id: 'dns_security',
      title: 'DNS Security & Mail Protection',
      description: 'Inspect CAA, SPF, and DMARC DNS records.',
      tool: 'DNS Inspector',
      badge: 'Passive',
      isActiveVector: false,
    },
    {
      id: 'network_exposure',
      title: 'Network Exposure',
      description: 'Check TCP reachability on five fixed ports. Uses Nmap when configured, otherwise built-in connect checks; no service probes are sent.',
      tool: 'Optional Nmap',
      badge: 'Low impact',
      isActiveVector: false,
    },
    {
      id: 'web_vulnerabilities',
      title: 'Passive Web Assessment',
      description: 'Run a same-origin passive ZAP spider when configured and a built-in crawl capped at 10 pages. Form processing and active scanning are disabled.',
      tool: 'Optional OWASP ZAP',
      badge: 'Low impact',
      isActiveVector: false,
    },
  ];


  const handleLaunchAssessment = async () => {
    if (!selectedTarget) {
      toast({ type: 'error', title: 'Target Selection Required' });
      return;
    }
    if (selectedTarget.verificationStatus !== 'verified') {
      toast({
        type: 'error',
        title: 'Target Unverified',
        message: 'You must verify domain ownership before launching assessments.',
      });
      return;
    }
    if (!responsibleTestingAgreed) {
      toast({
        type: 'warning',
        title: 'Agreement Required',
        message: 'Please review and accept the responsible testing safety agreement.',
      });
      return;
    }
    setIsLaunching(true);

    try {
      const scan = await onStartScan({
        targetId: selectedTarget.id,
        profile: selectedProfile,
        modules: selectedModules,
        notes: scanNotes || undefined,
      });
      toast({ type: 'success', title: 'Assessment queued', message: `The backend is checking ${selectedTarget.domain}.` });
      onNavigate('scan-details', scan.id);
    } catch (error) {
      toast({ type: 'error', title: 'Failed to launch assessment', message: error instanceof Error ? error.message : undefined });
    } finally {
      setIsLaunching(false);
    }
  };

  return (
    <div className="space-y-6 max-w-5xl mx-auto">
      {/* Banner */}
      {isBackendConnected ? (
        <div className="p-4 rounded-xl border border-emerald-800/40 bg-emerald-950/20 text-xs text-emerald-200">
          Local assessment engine connected. Scans run from the backend after DNS ownership verification.
        </div>
      ) : (
        <DemoNotice variant="card" onOpenSettings={() => onNavigate('settings')} />
      )}

      {/* Header */}
      <div>
        <h2 className="text-xl font-bold tracking-tight text-text-main flex items-center gap-2">
          New Security Assessment
          <span className="text-xs font-mono font-normal px-2 py-0.5 rounded bg-accent-primary/10 text-accent-primary border border-accent-primary/30">
            Profile Configurator
          </span>
        </h2>
        <p className="text-sm text-text-secondary mt-1">
          Configure bounded security checks against verified web targets.
        </p>
      </div>

      {/* STEP 1: Select Target */}
      <div className="bg-card border border-border rounded-xl p-5 space-y-4">
        <div className="flex items-center justify-between pb-3 border-b border-border">
          <div className="flex items-center gap-2.5">
            <span className="w-6 h-6 rounded-full bg-accent-primary/20 text-accent-primary border border-accent-primary/40 flex items-center justify-center font-mono text-xs font-bold">
              1
            </span>
            <h3 className="text-sm font-semibold text-text-main">
              Select Authorized Target
            </h3>
          </div>
          <button
            onClick={() => onNavigate('targets')}
            className="text-xs text-accent-primary hover:underline font-mono"
          >
            + Register New Target
          </button>
        </div>

        {targets.length === 0 ? (
          <div className="p-4 rounded-lg bg-sidebar text-center text-xs text-text-muted">
            No targets registered yet.{' '}
            <button
              onClick={() => onNavigate('targets')}
              className="text-accent-primary underline ml-1"
            >
              Add a target
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {targets.map((t) => {
              const isSelected = t.id === selectedTargetId;
              const isVerified = t.verificationStatus === 'verified';

              return (
                <div
                  key={t.id}
                  onClick={() => {
                    if (isVerified) {
                      setSelectedTargetId(t.id);
                    } else {
                      toast({
                        type: 'warning',
                        title: 'Ownership Verification Required',
                        message: `Target ${t.domain} is pending DNS verification.`,
                      });
                    }
                  }}
                  className={`p-3.5 rounded-xl border transition-all cursor-pointer flex flex-col justify-between ${
                    isSelected
                      ? 'border-accent-primary bg-emerald-950/20 shadow-glow-green'
                      : !isVerified
                      ? 'border-border/60 bg-sidebar/50 opacity-60 cursor-not-allowed'
                      : 'border-border bg-sidebar hover:border-slate-600'
                  }`}
                >
                  <div className="flex items-start justify-between">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-mono font-semibold text-xs text-text-main">
                          {t.domain}
                        </span>
                        <VerificationBadge status={t.verificationStatus} />
                      </div>
                      <p className="text-[11px] text-text-secondary mt-1 truncate max-w-xs">
                        {t.description}
                      </p>
                    </div>

                    <div className="flex items-center gap-2">
                      <RiskBadge risk={t.riskLevel} />
                      {isSelected && (
                        <div className="w-4 h-4 rounded-full bg-accent-primary text-black flex items-center justify-center">
                          <Check className="w-3 h-3 stroke-[3]" />
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="mt-3 pt-2 border-t border-border/60 flex items-center justify-between text-[10px] text-text-muted font-mono">
                    <span>Last Scan: {t.lastScanDate || 'None'}</span>
                    <span>{t.totalScans} Audits Completed</span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* STEP 2: Select Assessment Profile */}
      <div className="bg-card border border-border rounded-xl p-5 space-y-4">
        <div className="flex items-center gap-2.5 pb-3 border-b border-border">
          <span className="w-6 h-6 rounded-full bg-accent-primary/20 text-accent-primary border border-accent-primary/40 flex items-center justify-center font-mono text-xs font-bold">
            2
          </span>
          <h3 className="text-sm font-semibold text-text-main">
            Select Assessment Profile
          </h3>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {/* Quick Scan */}
          <div
            onClick={() => handleProfileChange('quick')}
            className={`p-4 rounded-xl border cursor-pointer transition-all ${
              selectedProfile === 'quick'
                ? 'border-accent-primary bg-emerald-950/20 shadow-glow-green'
                : 'border-border bg-sidebar hover:border-slate-600'
            }`}
          >
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs font-bold font-mono text-text-main uppercase">
                Quick Scan
              </span>
              <span className="text-[10px] font-mono text-accent-primary">~2 mins</span>
            </div>
            <p className="text-[11px] text-text-secondary leading-normal mb-3">
              Lightweight inspection of essential perimeter hygiene: HTTP headers, TLS validity, cookie flags.
            </p>
            <ul className="text-[10px] text-text-muted space-y-1 font-mono">
              <li>• HTTP Security Headers</li>
              <li>• SSL/TLS Configuration</li>
              <li>• Cookie Security</li>
              <li>• Basic DNS Checks</li>
            </ul>
          </div>

          {/* Standard Scan */}
          <div
            onClick={() => handleProfileChange('standard')}
            className={`p-4 rounded-xl border cursor-pointer transition-all ${
              selectedProfile === 'standard'
                ? 'border-accent-primary bg-emerald-950/20 shadow-glow-green'
                : 'border-border bg-sidebar hover:border-slate-600'
            }`}
          >
            <div className="flex items-center justify-between mb-2">
              <div className="flex items-center gap-1.5">
                <span className="text-xs font-bold font-mono text-text-main uppercase">
                  Standard Scan
                </span>
                <span className="text-[9px] bg-accent-primary/20 text-accent-primary px-1 rounded">
                  RECOMMENDED
                </span>
              </div>
              <span className="text-[10px] font-mono text-accent-primary">~5 mins</span>
            </div>
            <p className="text-[11px] text-text-secondary leading-normal mb-3">
              Balanced passive audit covering HTTP headers, TLS, cookies, and DNS.
            </p>
            <ul className="text-[10px] text-text-muted space-y-1 font-mono">
              <li>• All Quick Scan checks</li>
              <li>• HTTP security headers</li>
              <li>• TLS certificate</li>
              <li>• Cookie and DNS configuration</li>
            </ul>
          </div>

          {/* Comprehensive Scan */}
          <div
            onClick={() => handleProfileChange('comprehensive')}
            className={`p-4 rounded-xl border cursor-pointer transition-all ${
              selectedProfile === 'comprehensive'
                ? 'border-accent-primary bg-emerald-950/20 shadow-glow-green'
                : 'border-border bg-sidebar hover:border-slate-600'
            }`}
          >
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs font-bold font-mono text-text-main uppercase">
                Comprehensive
              </span>
              <span className="text-[10px] font-mono text-amber-400">~15 mins</span>
            </div>
            <p className="text-[11px] text-text-secondary leading-normal mb-3">
              Includes the fixed-port TCP connect checks and bounded same-origin web review. ZAP, when configured, runs passive rules only.
            </p>
            <ul className="text-[10px] text-text-muted space-y-1 font-mono">
              <li>• All Standard Scan checks</li>
              <li>• HTTP headers and cookies</li>
              <li>• TLS certificate validity</li>
              <li>• Public DNS mail and CAA records</li>
              <li>• Five fixed TCP ports</li>
              <li>• Same-origin web checks</li>
            </ul>
          </div>

          {/* Custom Scan */}
          <div
            onClick={() => handleProfileChange('custom')}
            className={`p-4 rounded-xl border cursor-pointer transition-all ${
              selectedProfile === 'custom'
                ? 'border-accent-primary bg-emerald-950/20 shadow-glow-green'
                : 'border-border bg-sidebar hover:border-slate-600'
            }`}
          >
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs font-bold font-mono text-text-main uppercase">
                Custom Scan
              </span>
              <Sliders className="w-3.5 h-3.5 text-accent-primary" />
            </div>
            <p className="text-[11px] text-text-secondary leading-normal mb-3">
              Select specific security assessment modules manually in Step 3 below.
            </p>
            <ul className="text-[10px] text-text-muted space-y-1 font-mono">
              <li>• Custom module selection</li>
              <li>• Fine-grained rate limits</li>
              <li>• Tailored test scope</li>
            </ul>
          </div>
        </div>
      </div>

      {/* STEP 3: Assessment Modules */}
      <div className="bg-card border border-border rounded-xl p-5 space-y-4">
        <div className="flex items-center justify-between pb-3 border-b border-border">
          <div className="flex items-center gap-2.5">
            <span className="w-6 h-6 rounded-full bg-accent-primary/20 text-accent-primary border border-accent-primary/40 flex items-center justify-center font-mono text-xs font-bold">
              3
            </span>
            <h3 className="text-sm font-semibold text-text-main">
              Assessment Modules ({selectedModules.length} Active)
            </h3>
          </div>
          <span className="text-xs font-mono text-text-muted">
            Click any module card to toggle
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
          {moduleDefinitions.map((mod) => {
            const isSelected = selectedModules.includes(mod.id);

            return (
              <div
                key={mod.id}
                onClick={() => toggleModule(mod.id)}
                aria-disabled={!availableModules.includes(mod.id)}
                className={`p-3.5 rounded-xl border transition-all flex flex-col justify-between select-none ${availableModules.includes(mod.id) ? 'cursor-pointer' : 'cursor-not-allowed opacity-50'} ${
                  isSelected
                    ? 'border-accent-primary bg-emerald-950/20'
                    : 'border-border bg-sidebar/50 opacity-60 hover:opacity-100 hover:border-slate-600'
                }`}
              >
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <span className="font-semibold text-xs text-text-main">
                      {mod.title}
                    </span>
                    <input
                      type="checkbox"
                      checked={isSelected}
                      onChange={() => {}}
                      disabled={!availableModules.includes(mod.id)}
                      className="rounded border-border accent-accent-primary mt-0.5"
                    />
                  </div>
                  <p className="text-[11px] text-text-secondary mt-1.5 leading-normal">
                    {mod.description}
                  </p>
                </div>

                <div className="mt-3 pt-2 border-t border-border/50 flex items-center justify-between text-[10px] font-mono">
                  <span className="text-text-muted">{mod.tool}</span>
                  <span
                    className={`px-1.5 py-0.2 rounded border ${
                      mod.isActiveVector
                        ? 'bg-amber-950/40 text-amber-300 border-amber-900/60'
                        : 'bg-elevated text-text-muted border-border'
                    }`}
                  >
                    {mod.badge}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* STEP 4: Safety & Authorization Controls */}
      <div className="bg-card border border-border rounded-xl p-5 space-y-4">
        <div className="flex items-center gap-2.5 pb-3 border-b border-border">
          <span className="w-6 h-6 rounded-full bg-accent-primary/20 text-accent-primary border border-accent-primary/40 flex items-center justify-center font-mono text-xs font-bold">
            4
          </span>
          <h3 className="text-sm font-semibold text-text-main">
            Safety Controls & Operational Restrictions
          </h3>
        </div>

        <p className="text-[11px] text-text-muted">The backend makes one HTTPS request for header and cookie checks, performs a TLS handshake, and queries public DNS records. Active probes and crawls are not run.</p>

        {/* Responsible Testing Agreement */}
        <div className="p-3.5 rounded-xl border border-border bg-sidebar/50 text-xs">
          <label className="flex items-start gap-2.5 cursor-pointer">
            <input
              type="checkbox"
              checked={responsibleTestingAgreed}
              onChange={(e) => setResponsibleTestingAgreed(e.target.checked)}
              className="mt-0.5 rounded border-border accent-accent-primary"
            />
            <span className="text-text-main font-medium leading-relaxed">
              I certify that this assessment complies with our organization's responsible disclosure and authorized penetration testing policy. I understand that testing logic is safe, bounded, and monitored.
            </span>
          </label>
        </div>

        {/* Optional Notes */}
        <div>
          <label className="block text-xs font-semibold text-text-main mb-1.5">
            Audit Ticket / Session Notes (Optional)
          </label>
          <input
            type="text"
            value={scanNotes}
            onChange={(e) => setScanNotes(e.target.value)}
            placeholder="e.g. Sprint 44 Release Verification (JIRA-SEC-891)"
            className="w-full px-3 py-2 bg-sidebar border border-border rounded-lg text-text-main text-xs placeholder:text-text-muted outline-none focus:border-accent-primary font-mono"
          />
        </div>
      </div>

      {/* Final Action Bar */}
      <div className="bg-card border border-border rounded-xl p-4 flex flex-col sm:flex-row items-center justify-between gap-4">
        <div className="text-xs text-text-muted flex items-center gap-2">
          <Terminal className="w-4 h-4 text-accent-primary" />
          <span>
            Target Scope:{' '}
            <strong className="text-text-main font-mono">
              {selectedTarget ? selectedTarget.domain : 'None'}
            </strong>{' '}
            | Mode: <span className="text-accent-primary font-mono">Passive backend assessment</span>
          </span>
        </div>

        <div className="flex items-center gap-3">
          <Button
            variant="ghost"
            onClick={() => onNavigate('dashboard')}
          >
            Cancel
          </Button>

          <Button
            variant="primary"
            size="lg"
            isLoading={isLaunching}
            disabled={
              !selectedTarget ||
              selectedTarget.verificationStatus !== 'verified' ||
              !isBackendConnected ||
              !responsibleTestingAgreed
            }
            onClick={handleLaunchAssessment}
            leftIcon={<PlayCircle className="w-5 h-5" />}
          >
            START SECURITY ASSESSMENT
          </Button>
        </div>
      </div>

    </div>
  );
};
