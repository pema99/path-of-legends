import { useEffect, useState } from 'react';
import { decodeSetup, encodeSetup, SHARE_KEY, sharedPayload, type SharedSetup } from '../../model/share';
import { useStore } from '../store';
import { Modal } from './common';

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
      <button className="btn small" onClick={share} title="Copy a link to this exact setup: champion, level, items, runes, enemy, combo and settings">
        {copied ? 'Link copied ✓' : 'Share'}
      </button>
      {link && (
        <Modal title="Share link" width={640} onClose={() => setLink(null)}>
          <input readOnly value={link} autoFocus onFocus={(e) => e.target.select()} style={{ width: '100%' }} />
          <div className="small dim">Copy this link: opening it loads this exact setup.</div>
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
