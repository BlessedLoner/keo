import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { CommandBarApp } from './presence/CommandBarApp';
import { CompanionApp } from './presence/CompanionApp';
import { ResultsApp } from './presence/ResultsApp';
import { VideoApp } from './presence/VideoApp';
import { PencilApp } from './presence/PencilApp';
import { KeoModeApp } from './presence/KeoModeApp';
import { MarksApp } from './presence/MarksApp';
import { ControlBannerApp, GlowEdgeApp } from './presence/ControlBannerApp';
import { RenderApp } from './studio/RenderApp';
import { UiProvider } from './components/ui';
import { invoke, subscribe } from './lib/api';
import { AppStateProvider } from './state/AppState';
import './styles/fonts.css';
import './styles/fonts-more.css';
import './styles/app.css';
import './styles/emblem.css';
import './styles/presence.css';
import './styles/look.css';

// One renderer bundle, four windows: the main app, the floating companion, the command bar and research results.
const route = window.location.hash;

// The look (Noir or Classic) in every window: from settings, and again whenever they change.
const applyTheme = () =>
  void invoke('settings:get', {})
    .then((st) => {
      document.documentElement.dataset.theme = st.ui.theme;
    })
    .catch(() => undefined);
// The glow around the screen has its own fixed look (and no access to settings).
if (!route.startsWith('#glow-')) {
  applyTheme();
  subscribe('settings:changed', applyTheme);
}

createRoot(document.getElementById('root') as HTMLElement).render(
  <StrictMode>
    <UiProvider>
      {route === '#render' ? (
        <RenderApp />
      ) : route === '#companion' ? (
        <CompanionApp />
      ) : route === '#command' ? (
        <CommandBarApp />
      ) : route === '#results' ? (
        <ResultsApp />
      ) : route === '#video' ? (
        <VideoApp />
      ) : route === '#pencil' ? (
        <PencilApp />
      ) : route === '#keomode' ? (
        <KeoModeApp />
      ) : route === '#marks' ? (
        <MarksApp />
      ) : route === '#control' ? (
        <ControlBannerApp />
      ) : route.startsWith('#glow-') ? (
        <GlowEdgeApp side={route.slice('#glow-'.length)} />
      ) : (
        <AppStateProvider>
          <App />
        </AppStateProvider>
      )}
    </UiProvider>
  </StrictMode>,
);
