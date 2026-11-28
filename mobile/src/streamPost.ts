import type { StreamPost } from './lib/chatEngine';

/**
 * A streamed POST on the phone. React Native's fetch gives the body only at the end, so this uses
 * XMLHttpRequest, whose responseText grows as the answer arrives; each new piece goes to onText.
 */
export const streamPost: StreamPost = (url, init, onText, signal) =>
  new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    let seen = 0;
    const flush = () => {
      const t = xhr.responseText ?? '';
      if (t.length > seen) {
        const piece = t.slice(seen);
        seen = t.length;
        if (xhr.status === 200) onText(piece);
      }
    };
    xhr.open('POST', url);
    for (const [k, v] of Object.entries(init.headers)) xhr.setRequestHeader(k, v);
    xhr.onprogress = flush;
    xhr.onload = () => {
      flush();
      resolve({ status: xhr.status, body: xhr.responseText ?? '' });
    };
    xhr.onerror = () => reject(new Error('Keo could not reach Keo Cloud. Check your internet connection.'));
    xhr.ontimeout = () => reject(new Error('Keo Cloud took too long to answer.'));
    const abort = () => {
      xhr.abort();
      reject(new Error('Stopped.'));
    };
    if (signal.aborted) return abort();
    signal.addEventListener('abort', abort, { once: true });
    xhr.send(init.body);
  });
