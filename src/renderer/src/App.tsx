import { useAccount } from './components/AccountPanel';
import { SignInGate } from './components/SignInGate';
import { useEffect, useState } from 'react';
import type { UpdateDownload, UpdateInfo } from '@shared/domain';
import { Onboarding } from './components/Onboarding';
import { invoke, subscribe } from './lib/api';
import { Icon } from './components/Icon';
import { useUi } from './components/ui';
import { KeoEmblem, STATE_LABEL } from './components/KeoEmblem';
import { useApp, type ViewId } from './state/AppState';
import { CapabilitiesView } from './views/CapabilitiesView';
import { CallView } from './views/CallView';
import { ChatView } from './views/ChatView';
import { DiagnosticsView } from './views/DiagnosticsView';
import { MemoryView } from './views/MemoryView';
import { ProjectsView } from './views/ProjectsView';
import { SettingsView } from './views/SettingsView';
import { TasksView } from './views/TasksView';
import { VisionView } from './views/VisionView';
import { StudioView } from './views/StudioView';
import { BuildsView } from './views/BuildsView';
import { OutreachView } from './views/OutreachView';
import { CreativeGate, useCreativeAccess } from './components/CreativeLock';

const NAV: Array<{ id: ViewId; label: string; icon: string; key: string }> = [
  { id: 'chat', label: 'Chat', icon: 'chat', key: '1' },
  { id: 'call', label: 'Call', icon: 'phone', key: '0' },
  { id: 'tasks', label: 'Tasks', icon: 'tasks', key: '2' },
  { id: 'memory', label: 'Memory', icon: 'memory', key: '3' },
  { id: 'projects', label: 'Projects', icon: 'projects', key: '4' },
  { id: 'vision', label: 'Vision', icon: 'vision', key: '5' },
  { id: 'studio', label: 'Studio', icon: 'film', key: '9' },
  { id: 'builds', label: 'Builds', icon: 'rocket', key: '' },
  { id: 'outreach', label: 'Outreach', icon: 'mail', key: '' },
  { id: 'capabilities', label: 'Access', icon: 'shield', key: '6' },
];

export function App() {
  const app = useApp();

  // Ctrl+0..9 navigation.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.ctrlKey || e.altKey || e.shiftKey) return;
      const all = [...NAV, { id: 'settings' as ViewId, key: '7' }, { id: 'diagnostics' as ViewId, key: '8' }];
      const hit = all.find((n) => n.key === e.key);
      if (hit) {
        e.preventDefault();
        app.setView(hit.id);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [app]);

  const provider = app.activeProvider;
  // Studio and Builds after the free day without a Keo account: a lock on their rail buttons.
  const creative = useCreativeAccess(false);
  // Keo opens on the sign-in screen until the user signs in to their Keo account, unless they
  // chose their own API key (Settings → Providers → Advanced) or this is the dev test provider.
  const account = useAccount();
  // Opening another account's data (sign-in, sign-out): the window reloads on it in a moment.
  const [switching, setSwitching] = useState<null | 'account' | 'local' | 'signed-out'>(null);
  useEffect(() => subscribe('app:switching', (p) => setSwitching(p.mode)), []);
  // The window's page stopped and was reopened: say so (nothing saved was lost).
  const ui = useUi();
  useEffect(() => subscribe('app:recovered', (p) => ui.toast(p.message, 'info')), [ui]);
  const settingsLoaded = !!app.settings.data;
  const showSignIn = settingsLoaded && !!account && !account.signedIn && !app.settings.data?.ui.ownKeys && app.settings.data?.activeProvider !== 'test';
  // First run: show the welcome until it is finished or skipped. An installation that already has a
  // working provider of its own (e.g. after an update) is simply marked as set up.
  const onboarded = app.settings.data?.ui.onboarded ?? true;
  const ready = provider?.status.kind === 'ready';
  const setUpBefore = ready && provider?.id !== 'keo';
  const [welcomeClosed, setWelcomeClosed] = useState(false);
  useEffect(() => {
    if (settingsLoaded && !onboarded && setUpBefore) void invoke('settings:update', { patch: { ui: { onboarded: true } } }).catch(() => undefined);
  }, [settingsLoaded, onboarded, setUpBefore]);
  const showWelcome = settingsLoaded && !showSignIn && !onboarded && !setUpBefore && !welcomeClosed;
  const routing = app.settings.data?.routing;
  const routeName = (side: 'fast' | 'strong') => {
    const t = routing?.[side];
    const p = (t?.provider && app.providers.data?.find((x) => x.id === t.provider)) || provider;
    return `${t?.model || p?.selectedModel || '?'}${p ? ` (${p.label})` : ''}`;
  };
  const routingTitle = routing?.enabled ? ` · Smart routing: fast ${routeName('fast')}, strong ${routeName('strong')}` : '';
  const providerChip = !provider ? (
    <button className="chip warn" onClick={() => app.setView('settings')}>
      <span className="dot" /> No model provider configured
    </button>
  ) : provider.status.kind === 'ready' ? (
    <button className={`chip ${provider.id === 'test' ? 'violet' : 'ok'}`} onClick={() => app.setView('settings')} title={`Requests go to ${provider.destination}${routingTitle}`}>
      <span className="dot" /> {provider.id === 'test' ? 'Test provider (not an AI model)' : `${provider.label} · ${provider.selectedModel}`}
      {routing?.enabled && ' · smart routing'}
    </button>
  ) : (
    <button className="chip warn" onClick={() => app.setView('settings')} title={provider.status.reason}>
      <span className="dot" /> {provider.label}: needs setup
    </button>
  );

  return (
    <div className="app">
      <div className="titlebar">
        <div className="brand">
          <KeoEmblem state={app.emblem} size={24} />
          Keo <small>{STATE_LABEL[app.emblem]}</small>
        </div>
        <div className="spacer" />
        <TitleControls />
        {providerChip}
      </div>
      <nav className="rail" aria-label="Main">
        <div className="rail-group" role="group" aria-label="Views">
          {NAV.map((n) => (
            <RailButton key={n.id} id={n.id} label={n.label} icon={n.icon} shortcut={n.key ? `Ctrl+${n.key}` : undefined} badge={badgeFor(n.id, app)} live={n.id === 'call' && !!app.presence?.voiceMode.active} locked={!!creative?.locked && (n.id === 'studio' || n.id === 'builds')} />
          ))}
        </div>
        <div className="rail-group rail-foot" role="group" aria-label="Diagnose and settings">
          <RailButton id="diagnostics" label="Diagnose" icon="pulse" shortcut="Ctrl+8" />
          <RailButton id="settings" label="Settings" icon="settings" shortcut="Ctrl+7" />
        </div>
      </nav>
      <main className="main">
        {app.view === 'chat' && <ChatView />}
        {app.view === 'call' && <CallView />}
        {app.view === 'tasks' && <TasksView />}
        {app.view === 'memory' && <MemoryView />}
        {app.view === 'projects' && <ProjectsView />}
        {app.view === 'builds' && (
          <CreativeGate area="Builds">
            <BuildsView />
          </CreativeGate>
        )}
        {app.view === 'vision' && <VisionView />}
        {app.view === 'outreach' && <OutreachView />}
        {app.view === 'capabilities' && <CapabilitiesView />}
        {app.view === 'studio' && (
          <CreativeGate area="Studio">
            <StudioView />
          </CreativeGate>
        )}
        {app.view === 'settings' && <SettingsView />}
        {app.view === 'diagnostics' && <DiagnosticsView />}
      </main>
      {switching ? (
        <div className="signin switching" role="status" aria-live="polite">
          <div className="switching-box">
            <span className="spinner" />
            <span>{switching === 'signed-out' ? 'Signing out…' : 'Opening your Keo…'}</span>
          </div>
        </div>
      ) : (
        showSignIn && <SignInGate />
      )}
      {showWelcome && <Onboarding onDone={() => setWelcomeClosed(true)} />}
    </div>
  );
}

/**
 * Update chip: checks GitHub Releases at most once a day (installed builds
 * only). The new version downloads in the background and installs when Keo
 * closes, or right away with "Restart to update".
 */
function UpdateChip() {
  const [info, setInfo] = useState<UpdateInfo | null>(null);
  const [dl, setDl] = useState<UpdateDownload | null>(null);
  useEffect(() => {
    const t = setTimeout(
      () =>
        void invoke('app:checkUpdate', { force: false })
          .then((u) => {
            setInfo(u);
            if (u?.download) setDl(u.download);
          })
          .catch(() => undefined),
      15_000,
    );
    const off = subscribe('update:changed', setDl);
    return () => {
      clearTimeout(t);
      off();
    };
  }, []);
  if (dl?.state === 'ready' && dl.version) {
    return (
      <button className="chip accent" onClick={() => void invoke('app:installUpdate', {})} title="Keo closes, installs the update (your settings and data are kept) and starts again">
        <Icon name="download" size={12} /> Restart to update to {dl.version}
      </button>
    );
  }
  if (dl?.state === 'downloading') {
    return (
      <span className="chip" title="Downloading in the background; it installs when Keo closes">
        <Icon name="download" size={12} /> Downloading {dl.version ?? 'update'}… {dl.percent ?? 0}%
      </span>
    );
  }
  if (!info?.newer || !info.latest) return null;
  return (
    <button className="chip accent" onClick={() => void invoke('app:openLink', { id: 'releases' })} title={info.notes ?? 'Open the download page'}>
      <Icon name="download" size={12} /> Update {info.latest} available
    </button>
  );
}

/** Command bar shortcut and a stop control that is visible whenever Keo is active. */
function TitleControls() {
  const app = useApp();
  const p = app.presence;
  const s = app.settings.data;
  const busy = !!p && ((p.state !== 'idle' && p.state !== 'cancelled') || p.liveChats.active > 0);
  return (
    <div className="row" style={{ gap: 6, WebkitAppRegion: 'no-drag' } as React.CSSProperties}>
      {busy && (
        <button className="chip danger" onClick={() => void invoke('presence:stopAll')} title="Stop replies, pending actions, live chats and navigation permissions">
          <Icon name="stop" size={12} /> Stop
        </button>
      )}
      {p?.wake.enabled && (
        <button className={`chip ${p.wake.muted ? 'warn' : 'accent'}`} onClick={() => void invoke('wake:setMuted', { muted: !p.wake.muted })} title={p.wake.message ?? 'Wake word'}>
          <Icon name="mic" size={12} /> {p.wake.muted ? 'Mic muted' : p.wake.status === 'listening' ? `“${p.wake.phrase}”` : p.wake.status}
        </button>
      )}
      {p && p.autonomy !== 'always_ask' && (
        <button
          className="chip warn level"
          onClick={() => void invoke('settings:update', { patch: { autonomy: { level: 'always_ask' } } })}
          title="Some actions run without asking (payments, deleting, sensitive buttons and unnamed contacts still ask). Click to ask for everything again."
        >
          <Icon name="shield" size={12} /> {p.autonomy === 'hands_free' ? 'Hands-free' : 'Asks for important only'}
        </button>
      )}
      {s?.permissions.fullControl && (
        <button
          className="chip warn level"
          onClick={() => void invoke('settings:update', { patch: { permissions: { fullControl: false } } })}
          title="Keo may use any app on this computer (sending, paying, deleting and posting still ask). Click to turn Full control off."
        >
          <Icon name="shield" size={12} /> Full control
        </button>
      )}
      <UpdateChip />
      <button className="chip" onClick={() => void invoke('commandBar:show')} title="Open the command bar">
        <Icon name="chat" size={12} /> {s?.shortcuts.commandBarEnabled ? s.shortcuts.commandBar.replace('Control', 'Ctrl') : 'Command bar'}
      </button>
    </div>
  );
}

function badgeFor(id: ViewId, app: ReturnType<typeof useApp>): { n: number; tone: 'warn' | 'info' } | null {
  if (id === 'tasks' && app.pendingApprovals + app.uncertainTasks > 0) return { n: app.pendingApprovals + app.uncertainTasks, tone: 'warn' };
  if (id === 'memory' && app.proposedMemories > 0) return { n: app.proposedMemories, tone: 'info' };
  return null;
}

function RailButton({ id, label, icon, shortcut, badge, live, locked }: { id: ViewId; label: string; icon: string; shortcut?: string; badge?: { n: number; tone: 'warn' | 'info' } | null; live?: boolean; locked?: boolean }) {
  const app = useApp();
  return (
    <button aria-current={app.view === id ? 'page' : undefined} className={live ? 'live' : undefined} onClick={() => app.setView(id)} title={shortcut ? `${label} (${shortcut})` : label}>
      <span className="rail-ico">
        <Icon name={icon} size={19} />
      </span>
      <span className="rail-label">{label}</span>
      {locked && (
        <span className="rail-lock" aria-label="Locked: sign in to use">
          <Icon name="lock" size={10} />
        </span>
      )}
      {badge && (
        <span className={`badge ${badge.tone === 'info' ? 'info' : ''}`} aria-label={`${badge.n} pending`}>
          {badge.n > 99 ? '99+' : badge.n}
        </span>
      )}
    </button>
  );
}
