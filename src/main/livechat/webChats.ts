import path from 'node:path';
import { KeoBrowser, type BrowserChoice } from '../web/keoBrowser';
import { TELEGRAM_SITE, WebChat, WHATSAPP_SITE, type WebChatSite } from './webChat';

export type BgApp = 'whatsapp_bg' | 'telegram_bg';

/** Each background app's own folder name (its browser profile, and `<name>.linked`). */
export const BG_FOLDER: Record<BgApp, string> = { whatsapp_bg: 'whatsapp-web', telegram_bg: 'telegram-web' };

export const linkedFileOf = (userData: string, app: BgApp): string => path.join(userData, `${BG_FOLDER[app]}.linked`);

/**
 * WhatsApp and Telegram in the background: each app's web version in its own copy of Keo's browser
 * (its own profile), with a window only while the user links it, then without one. Used by Keo
 * itself, or by its separate chat process (so a stuck page never freezes Keo).
 */
export function makeWebChats(o: {
  userData: string;
  pick: () => BrowserChoice | null;
  freeProfile?: (dir: string) => Promise<boolean>;
  changed: () => void;
  log: (event: string, detail: Record<string, unknown>) => void;
}): Record<BgApp, WebChat> {
  const one = (site: WebChatSite, app: BgApp): WebChat => {
    let visible = false;
    const dir = path.join(o.userData, BG_FOLDER[app]);
    return new WebChat(site, {
      browser: new KeoBrowser({ profileDir: () => dir, pick: o.pick, headless: () => !visible, log: o.log, freeProfile: o.freeProfile }),
      linkedFile: linkedFileOf(o.userData, app),
      profileDir: dir,
      changed: o.changed,
      setVisible: (v) => (visible = v),
      log: o.log,
    });
  };
  return { whatsapp_bg: one(WHATSAPP_SITE, 'whatsapp_bg'), telegram_bg: one(TELEGRAM_SITE, 'telegram_bg') };
}
