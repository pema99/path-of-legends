import { useEffect, useState } from 'react';
import { decodeSetup, encodeSetup, SHARE_KEY, sharedPayload, type SharedSetup } from '../../model/share';
import { useStore } from '../store';
import { Modal, Tip } from './common';

const currentSetup = (): SharedSetup => {
  const s = useStore.getState();
  return { input: s.input, maxOrder: s.maxOrder, autoRanks: s.autoRanks, mode: s.optimizer.mode, metric: s.optimizer.metric };
};

/** Copies a link that reproduces the current setup exactly. */
export function ShareButton() {
  const [copied, setCopied] = useState(false);
  const [link, setLink] = useState<string | null>(null);
  const share = async () => {
    const payload = await encodeSetup(currentSetup());
    const url = `${location.origin}${location.pathname}${location.search}#${SHARE_KEY}=${payload}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setLink(url); // no clipboard access: show it to copy by hand
    }
  };
  return (
    <>
      <Tip tip={<div className="tip-title">{copied ? 'Link copied' : 'Copy link'}</div>}>
        <button className={`share-btn ${copied ? 'done' : ''}`} onClick={share} aria-label="Copy link">
          {copied ? (
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M5 12.5l4.5 4.5L19 7.5" />
            </svg>
          ) : (
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M10 13.5a4.5 4.5 0 0 0 6.4 0l3-3a4.5 4.5 0 0 0-6.4-6.4l-1.2 1.2" />
              <path d="M14 10.5a4.5 4.5 0 0 0-6.4 0l-3 3a4.5 4.5 0 0 0 6.4 6.4l1.2-1.2" />
            </svg>
          )}
        </button>
      </Tip>
      {link && (
        <Modal title="Share link" width={640} onClose={() => setLink(null)}>
          <input readOnly value={link} autoFocus onFocus={(e) => e.target.select()} style={{ width: '100%' }} />
        </Modal>
      )}
    </>
  );
}

/** Loads a setup from the URL (`#b=…`) on start and whenever the hash changes, then clears it. */
export function useSharedLink() {
  const loadShared = useStore((s) => s.loadShared);
  useEffect(() => {
    const load = async () => {
      const payload = sharedPayload(location.hash);
      if (!payload) return;
      const setup = await decodeSetup(payload, currentSetup());
      // Drop the hash either way: edits afterwards shouldn't leave a stale link in the address bar.
      history.replaceState(null, '', location.pathname + location.search);
      if (setup) loadShared(setup);
    };
    load();
    window.addEventListener('hashchange', load);
    return () => window.removeEventListener('hashchange', load);
  }, [loadShared]);
}
