import React, { useState } from 'react';
import { LockKeyhole, Shield } from 'lucide-react';
import { Button } from '../common/Button';
import { useToast } from '../common/ToastContext';
import { AuthSession } from '../../types';

interface LoginProps {
  needsBootstrap: boolean;
  onLogin: (email: string, password: string) => Promise<AuthSession>;
  onBootstrap: (input: { name: string; email: string; password: string; workspaceName: string }) => Promise<AuthSession>;
}

export const Login: React.FC<LoginProps> = ({ needsBootstrap, onLogin, onBootstrap }) => {
  const { toast } = useToast();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [workspaceName, setWorkspaceName] = useState('My Workspace');
  const [busy, setBusy] = useState(false);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    try {
      if (needsBootstrap) await onBootstrap({ name, email, password, workspaceName });
      else await onLogin(email, password);
    } catch (error) {
      toast({ type: 'error', title: needsBootstrap ? 'Could not create account' : 'Sign-in failed', message: error instanceof Error ? error.message : undefined });
    } finally { setBusy(false); }
  };

  return (
    <div className="min-h-screen bg-background flex items-center justify-center px-4 py-10 text-text-main">
      <form onSubmit={submit} className="w-full max-w-md bg-card border border-border rounded-2xl p-7 shadow-2xl space-y-5">
        <div className="flex items-center gap-3">
          <div className="w-11 h-11 rounded-xl bg-accent-primary/10 border border-accent-primary/30 flex items-center justify-center"><Shield className="w-6 h-6 text-accent-primary" /></div>
          <div><h1 className="text-xl font-bold">DexXScan</h1><p className="text-xs text-text-muted">Local security assessment workspace</p></div>
        </div>
        <div className="border-t border-border pt-4">
          <h2 className="text-base font-semibold">{needsBootstrap ? 'Set up your administrator account' : 'Sign in'}</h2>
          <p className="text-xs text-text-secondary mt-1">{needsBootstrap ? 'Create the first account and workspace for this local installation.' : 'Use your local DexXScan account to continue.'}</p>
        </div>
        <div className="space-y-3 text-xs">
          {needsBootstrap && <>
            <label className="block space-y-1"><span>Your name</span><input required autoComplete="name" value={name} onChange={(event) => setName(event.target.value)} className="w-full px-3 py-2 bg-sidebar border border-border rounded-lg outline-none focus:border-accent-primary" /></label>
            <label className="block space-y-1"><span>Workspace name</span><input required value={workspaceName} onChange={(event) => setWorkspaceName(event.target.value)} className="w-full px-3 py-2 bg-sidebar border border-border rounded-lg outline-none focus:border-accent-primary" /></label>
          </>}
          <label className="block space-y-1"><span>Email</span><input required type="email" autoComplete="username" value={email} onChange={(event) => setEmail(event.target.value)} className="w-full px-3 py-2 bg-sidebar border border-border rounded-lg outline-none focus:border-accent-primary" /></label>
          <label className="block space-y-1"><span>Password {needsBootstrap && <span className="text-text-muted">(at least 12 characters)</span>}</span><input required type="password" minLength={needsBootstrap ? 12 : undefined} autoComplete={needsBootstrap ? 'new-password' : 'current-password'} value={password} onChange={(event) => setPassword(event.target.value)} className="w-full px-3 py-2 bg-sidebar border border-border rounded-lg outline-none focus:border-accent-primary" /></label>
        </div>
        <Button type="submit" variant="primary" isLoading={busy} leftIcon={<LockKeyhole className="w-4 h-4" />} className="w-full justify-center">
          {needsBootstrap ? 'Create Local Account' : 'Sign In'}
        </Button>
        <p className="text-[11px] text-text-muted leading-relaxed">Accounts are stored on this machine. Keep the backend on loopback and protect access to its database file.</p>
      </form>
    </div>
  );
};
