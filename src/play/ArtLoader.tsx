// BYO-art loader: lets a user supply their own copy of the VASSAL module art
// at runtime. The public build ships no copyrighted art, so this is how players
// see the "real" scans. The canonical way is to pick the VASSAL module file
// itself (a `.vmod`, which is just a ZIP): we unzip it in the browser and index
// every image inside. A whole folder of extracted images still works as a
// fallback. Selections use object URLs, so they last for the current page
// session only — reloading the page clears them and the game falls back to the
// built-in placeholders.
import { useEffect, useMemo, useRef, useState } from 'react';
import { buildArtIndex, matchExpected } from '../data/artMatch';
import { setUserArt, getUserArt, expectedArtNames } from '../data/art';
import { saveArt, clearStoredArt } from '../data/artStore';
import { toast } from './Toast';

interface Props {
  /** Called after a load or clear with (matched, totalExpected). */
  onLoaded?: (matched: number, total: number) => void;
}

const IMAGE_RE = /\.(png|jpe?g|gif|webp|bmp|svg)$/i;

/** Direct download of the Middle-earth Quest VASSAL module (v1.6). */
export const VMOD_URL = 'https://obj.vassalengine.org/images/0/05/Middle_Earth_Quest_1.6.vmod';

export default function ArtLoader({ onLoaded }: Props) {
  const vmodRef = useRef<HTMLInputElement>(null);
  const dirRef = useRef<HTMLInputElement>(null);
  const urlsRef = useRef<string[]>([]);
  // `fromEarlier: true` means we're just reporting art that was already
  // installed (module-level state in data/art.ts survives this component
  // unmounting/remounting, e.g. going start screen → game → start screen) —
  // as opposed to a summary produced by a load/clear action just now in this
  // component instance. Distinguishing the two avoids the confusing "is it
  // loaded or not?" question a player would otherwise have no way to answer
  // without re-picking the file.
  const [summary, setSummary] = useState<{ loaded: number; matched: number; total: number; fromEarlier: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const expectedTotal = useMemo(() => expectedArtNames().length, []);

  // On mount, check whether art is already installed from earlier in this
  // browser tab (it's cleared only on a full page reload) and reflect that
  // immediately instead of showing the "not loaded" hint by default.
  useEffect(() => {
    const existing = getUserArt();
    if (existing) {
      const expected = expectedArtNames();
      const matched = expected.filter((f) => matchExpected(f, existing)).length;
      setSummary({ loaded: existing.size, matched, total: expected.length, fromEarlier: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // `webkitdirectory` isn't in the React input types; set it imperatively so a
  // whole folder (including subfolders) can be picked in one go.
  useEffect(() => {
    dirRef.current?.setAttribute('webkitdirectory', '');
    dirRef.current?.setAttribute('directory', '');
  }, []);

  // NOTE: we deliberately do NOT revoke object URLs when this component
  // unmounts. Starting a game unmounts the start screen (and this control
  // with it), but the hero-select/in-game screens keep using these same
  // blob URLs for art — revoking them here would silently break every
  // loaded image the instant the player leaves the start screen. They're
  // only released explicitly when the user loads a new file/folder or hits
  // "Clear art" (dropOldUrls), or naturally on a full page reload.
  const dropOldUrls = () => {
    for (const u of urlsRef.current) URL.revokeObjectURL(u);
    urlsRef.current = [];
  };

  /** Index a freshly-collected {name, url} set and report the match count. */
  const applyFiles = (files: { name: string; url: string; blob?: Blob }[]) => {
    void saveArt(files.filter((f) => f.blob).map((f) => ({ name: f.name, blob: f.blob! }))).then((ok) => {
      if (!ok) toast('Art loaded, but it could not be cached in this browser — you will need to load it again next visit.', 'error');
    });
    const index = buildArtIndex(files);
    setUserArt(index);
    const expected = expectedArtNames();
    const matched = expected.filter((f) => matchExpected(f, index)).length;
    setSummary({ loaded: files.length, matched, total: expected.length, fromEarlier: false });
    onLoaded?.(matched, expected.length);
  };

  const ingest = (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    setError(null);
    dropOldUrls();
    const files: { name: string; url: string; blob?: Blob }[] = [];
    for (const file of Array.from(fileList)) {
      const name = (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
      if (!IMAGE_RE.test(name)) continue;
      const url = URL.createObjectURL(file);
      urlsRef.current.push(url);
      files.push({ name, url, blob: file });
    }
    applyFiles(files);
  };

  /** Unzip a .vmod (a renamed ZIP) and index every image entry inside it. */
  const ingestVmod = async (file: File | null) => {
    if (!file) return;
    setError(null);
    setBusy(true);
    try {
      const { default: JSZip } = await import('jszip');
      const zip = await JSZip.loadAsync(await file.arrayBuffer());
      dropOldUrls();
      const files: { name: string; url: string; blob?: Blob }[] = [];
      for (const entry of Object.values(zip.files)) {
        if (entry.dir) continue;
        const base = entry.name.replace(/^.*[\\/]/, '');
        if (!IMAGE_RE.test(base)) continue;
        const blob = await entry.async('blob');
        const url = URL.createObjectURL(blob);
        urlsRef.current.push(url);
        files.push({ name: base, url, blob });
      }
      if (!files.length) {
        setError('No images found inside that file — is it the Middle-earth Quest .vmod module?');
        return;
      }
      applyFiles(files);
    } catch {
      setError('Could not read that file as a VASSAL module (.vmod / .zip).');
    } finally {
      setBusy(false);
      if (vmodRef.current) vmodRef.current.value = '';
    }
  };

  const clear = () => {
    void clearStoredArt();
    dropOldUrls();
    setUserArt(null);
    setSummary(null);
    setError(null);
    if (vmodRef.current) vmodRef.current.value = '';
    if (dirRef.current) dirRef.current.value = '';
    onLoaded?.(0, expectedTotal);
  };

  return (
    <div className="art-loader">
      <p className={`art-status ${summary ? 'art-status--on' : 'art-status--off'}`}>
        {summary
          ? <>✅ Art loaded{summary.fromEarlier ? ' (saved in this browser)' : ''} — {summary.matched} / {summary.total} images matched</>
          : <>⚠️ No art loaded — the map will be blank and cards will be plain text. Load the .vmod below first.</>}
      </p>
      <div className="art-loader__actions">
        <button type="button" className="secondary" onClick={() => vmodRef.current?.click()} disabled={busy}>
          {busy ? 'Loading module…' : '📦 Load VASSAL module (.vmod)…'}
        </button>
        {summary && <button type="button" className="ghost" onClick={clear} disabled={busy}>Clear art</button>}
      </div>
      <div className="art-loader__actions art-loader__actions--secondary">
        <span className="muted">or, from extracted files:</span>
        <button type="button" className="ghost" onClick={() => dirRef.current?.click()} disabled={busy}>Load art folder…</button>
      </div>

      <input ref={vmodRef} type="file" accept=".vmod,.zip" hidden onChange={(e) => ingestVmod(e.target.files?.[0] ?? null)} />
      <input ref={dirRef} type="file" multiple hidden onChange={(e) => ingest(e.target.files)} />

      {error && <p className="art-loader__summary art-loader__summary--error">{error}</p>}

      {!summary && (
        <p className="art-loader__summary art-loader__summary--hint">
          Bring your own art: pick the Middle-earth Quest VASSAL module{' '}
          (<a href={VMOD_URL} target="_blank" rel="noreferrer"><code>.vmod</code> download</a>) —
          no need to unzip it; the app reads the images inside and matches them to the cards.
          It is saved in this browser (never uploaded), so you only need to do this once.
        </p>
      )}
    </div>
  );
}
