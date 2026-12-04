import { useEffect } from 'react';
import { invoke } from '../lib/api';

/**
 * While Keo uses the computer: a small tab hanging from the glowing top edge of the screen.
 * Stop (or Esc, or touching the mouse or keyboard) hands the computer back at once. The window
 * never takes focus and is left out of screen pictures.
 */
export function ControlBannerApp() {
  useEffect(() => {
    document.documentElement.classList.add('control-root');
  }, []);
  return (
    <div className="control-tab" role="status" aria-live="polite">
      <span className="control-orb" aria-hidden="true" />
      <span className="control-text">
        <strong>Keo is working here</strong>
        <span className="control-hint">Click Stop to take over at any time</span>
      </span>
      <button className="control-stop" onClick={() => void invoke('presence:stopAll')}>
        Stop
      </button>
    </div>
  );
}

/** One edge of the glowing frame around the screen (click-through, nothing to press). */
export function GlowEdgeApp({ side }: { side: string }) {
  useEffect(() => {
    document.documentElement.classList.add('control-root');
  }, []);
  return <div className={`glow-edge glow-${side}`} aria-hidden="true" />;
}
