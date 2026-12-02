import { useState } from 'react';
import { useUi } from '../components/ui';
import { errText, invoke } from '../lib/api';

type Step = 'start' | 'code' | 'password';

/**
 * Telegram's official login: the user's own app id and hash (from my.telegram.org, once), their
 * number, then the code Telegram sends to their Telegram app (and their password, if they use
 * two-step verification). Every value is typed by the user here; Keo keeps the session encrypted.
 */
export function TelegramLogin({ onDone, onCancel }: { onDone: () => void; onCancel: () => void }) {
  const ui = useUi();
  const [step, setStep] = useState<Step>('start');
  const [apiId, setApiId] = useState('');
  const [apiHash, setApiHash] = useState('');
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);

  const go = async () => {
    setBusy(true);
    try {
      const r =
        step === 'start'
          ? await invoke('chats:telegramLogin', { step: 'start', apiId: Number(apiId.trim()), apiHash: apiHash.trim(), phone })
          : step === 'code'
            ? await invoke('chats:telegramLogin', { step: 'code', code })
            : await invoke('chats:telegramLogin', { step: 'password', password });
      if (r.next === 'code') setStep('code');
      else if (r.next === 'password') setStep('password');
      else if (r.next === 'done') {
        setPassword('');
        ui.toast('Telegram is signed in. Keo can now chat for you there.', 'success');
        onDone();
      }
    } catch (e) {
      ui.error(errText(e));
    } finally {
      setBusy(false);
    }
  };

  const cancel = () => {
    void invoke('chats:telegramLogin', { step: 'cancel' }).catch(() => undefined);
    onCancel();
  };

  const ready = step === 'start' ? /^\d+$/.test(apiId.trim()) && apiHash.trim().length >= 8 && phone.trim().length >= 6 : step === 'code' ? code.trim().length >= 3 : password.length > 0;

  return (
    <div className="auto-setup" style={{ marginTop: 8 }}>
      {step === 'start' && (
        <>
          <p className="small muted" style={{ margin: 0 }}>
            Once only: open{' '}
            <a href="#" onClick={(e) => (e.preventDefault(), void invoke('app:openUrl', { url: 'https://my.telegram.org/apps' }).catch(() => undefined))}>
              my.telegram.org
            </a>
            , sign in with your number, choose <strong>API development tools</strong>, fill in any app name (for example “Keo”), and copy the <strong>App api_id</strong> and <strong>App api_hash</strong> here.
          </p>
          <input className="input" inputMode="numeric" placeholder="App api_id (a number)" value={apiId} onChange={(e) => setApiId(e.target.value)} />
          <input className="input" placeholder="App api_hash (32 letters and digits)" value={apiHash} onChange={(e) => setApiHash(e.target.value)} autoComplete="off" spellCheck={false} />
          <input className="input" inputMode="tel" placeholder="Your number with country code, like +234 812 345 6789" value={phone} onChange={(e) => setPhone(e.target.value)} />
        </>
      )}
      {step === 'code' && (
        <>
          <p className="small muted" style={{ margin: 0 }}>
            Telegram sent you a code — look in your Telegram app (a message from “Telegram”). Type it here.
          </p>
          <input className="input" inputMode="numeric" autoFocus placeholder="The code from Telegram" value={code} onChange={(e) => setCode(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && ready && !busy && void go()} />
        </>
      )}
      {step === 'password' && (
        <>
          <p className="small muted" style={{ margin: 0 }}>
            Your account has two-step verification. Type your Telegram password (Keo does not keep it).
          </p>
          <input className="input" type="password" autoFocus autoComplete="current-password" placeholder="Your Telegram password" value={password} onChange={(e) => setPassword(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && ready && !busy && void go()} />
        </>
      )}
      <div className="row" style={{ gap: 6 }}>
        <button className="btn sm primary" disabled={!ready || busy} onClick={() => void go()}>
          {busy ? <span className="spinner tiny" /> : null} {step === 'start' ? 'Send me the code' : step === 'code' ? 'Sign in' : 'Continue'}
        </button>
        <button className="btn sm ghost" disabled={busy} onClick={cancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}
