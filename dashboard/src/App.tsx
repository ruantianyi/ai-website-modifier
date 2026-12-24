/**
 * AI Website Modifier dashboard — local-first gallery + extension control.
 * Tabs: My Designs (offline) · Discover (top-3 per site, cloud) · Files ·
 * Extension (control the installed extension straight from this page).
 * Account optional: Google + email via Supabase Auth. Publishing shares
 * CSS ONLY — private JS never leaves the device (publish scan enforced).
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { User } from '@supabase/supabase-js';
import type { LocalDesign, LocalFile, Tab } from './lib/types';
import { uid } from './lib/types';
import {
  listLocalDesigns,
  saveLocalDesign,
  deleteLocalDesign,
  listLocalFiles,
  saveLocalFile,
  deleteLocalFile,
  installDedupePrefix,
  downloadText,
  downloadDataUrl,
} from './lib/localStore';
import {
  cloudReady,
  onAuthChange,
  signInWithGoogle,
  signInWithEmail,
  signOut,
  listDesigns,
  discoverTopPerSite,
  listSites,
  publishDesign,
  vote,
  installDesign,
  reportDesign,
  markFreshness,
  type Design,
} from './lib/cloud';
import {
  listExtensionSites,
  listExtensionVersions,
  pingExtension,
  restoreExtensionVersion,
  saveToExtension,
  setExtensionSiteEnabled,
  undoExtensionChange,
  extensionSyncNow,
  extensionSyncState,
  type ExtSiteRow,
  type ExtVersion,
} from './lib/extBridge';
import { scanCssForPublish } from '../../backend/supabase/scan';
import { PublishRejectedError } from '../../backend/supabase/client';

const EMPTY_DESIGN = (): LocalDesign => {
  const now = new Date().toISOString();
  return {
    id: uid('d'), site: '', title: 'Untitled', description: '',
    prompt: '', css: '', js: '', cloudId: null,
    createdAt: now, updatedAt: now,
  };
};

function matchesQuery(d: { site: string; title: string; description: string }, q: string): boolean {
  const needle = q.trim().toLowerCase();
  if (!needle) return true;
  return (d.site + ' ' + d.title + ' ' + d.description).toLowerCase().includes(needle);
}

function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(new Error('Could not read file'));
    r.readAsDataURL(file);
  });
}

function dataUrlToBlob(dataUrl: string): Blob {
  const [head, body] = dataUrl.split(',');
  const mime = /data:(.*?);/.exec(head ?? '')?.[1] ?? 'image/png';
  const bin = atob(body ?? '');
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}

export default function App(): JSX.Element {
  const [tab, setTab] = useState<Tab>('mine');
  const [query, setQuery] = useState('');
  const [user, setUser] = useState<User | null>(null);
  const [locals, setLocals] = useState<LocalDesign[]>(() => listLocalDesigns());
  const [files, setFiles] = useState<LocalFile[]>(() => listLocalFiles());
  const [sites, setSites] = useState<string[]>([]);
  const [discover, setDiscover] = useState<Map<string, Design[]>>(new Map());
  const [cloudResults, setCloudResults] = useState<Design[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [status, setStatus] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [editing, setEditing] = useState<LocalDesign | null>(null);
  const [reporting, setReporting] = useState<Design | null>(null);
  const [email, setEmail] = useState('');
  const [previewFile, setPreviewFile] = useState<LocalFile | null>(null);

  const flash = (kind: 'ok' | 'err', text: string): void => {
    setStatus({ kind, text });
    setTimeout(() => setStatus((s) => (s?.text === text ? null : s)), 5000);
  };

  useEffect(() => onAuthChange(setUser), []);

  const refreshLocals = useCallback(() => setLocals(listLocalDesigns()), []);
  const refreshFiles = useCallback(() => setFiles(listLocalFiles()), []);

  // Discover wall: top-3 per site (cloud). Runs when the tab opens.
  const loadDiscover = useCallback(async () => {
    if (!cloudReady) return;
    setLoading(true);
    try {
      const allSites = await listSites(30);
      setSites(allSites);
      setDiscover(await discoverTopPerSite(allSites.slice(0, 12), 3));
    } catch (e) {
      flash('err', `Discover failed: ${(e as Error).message}`);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (tab === 'discover' && cloudReady && discover.size === 0) void loadDiscover();
  }, [tab, discover.size, loadDiscover]);

  // Cloud search (Discover tab doubles as gallery search when online).
  const runCloudSearch = useCallback(async () => {
    if (!cloudReady || !query.trim()) {
      setCloudResults(null);
      return;
    }
    setLoading(true);
    try {
      setCloudResults(await listDesigns({ query, orderBy: 'rating', limit: 24 }));
    } catch (e) {
      flash('err', `Search failed: ${(e as Error).message}`);
    } finally {
      setLoading(false);
    }
  }, [query]);

  const filteredLocals = useMemo(
    () => locals.filter((d) => matchesQuery(d, query)),
    [locals, query],
  );

  /* ---------------- 1-click actions ---------------- */

  /** Install = save CSS locally + count the install + download the file. */
  const installCloud = useCallback(async (d: Design) => {
    const now = new Date().toISOString();
    try {
      saveLocalDesign({
      id: uid('d'), site: d.site, title: d.title, description: d.description,
      prompt: d.prompt, css: d.css, js: '', cloudId: d.id,
      beforeShot: d.before_url, afterShot: d.after_url,
        createdAt: now, updatedAt: now,
      });
    } catch (e) {
      flash('err', (e as Error).message);
      return;
    }
    refreshLocals();
    try {
      await installDesign(d.id, `${installDedupePrefix()}:${d.id}`);
    } catch { /* counting is best-effort */ }
    downloadText(`${d.site.replace(/[^a-z0-9.-]/gi, '_')}.css`, d.css, 'text/css');
    flash('ok', `Installed "${d.title}" — saved locally + .css downloaded.`);
  }, [refreshLocals]);

  /** Fork = local editable copy (optionally re-published later as fork_of). */
  const forkCloud = useCallback((d: Design) => {
    const now = new Date().toISOString();
    let copy: LocalDesign;
    try {
      copy = saveLocalDesign({
      id: uid('d'), site: d.site, title: `${d.title} (fork)`,
      description: d.description, prompt: d.prompt, css: d.css, js: '',
      cloudId: null, beforeShot: d.before_url, afterShot: d.after_url,
        createdAt: now, updatedAt: now,
      });
    } catch (e) {
      flash('err', (e as Error).message);
      return;
    }
    refreshLocals();
    setEditing(copy);
    setTab('mine');
  }, [refreshLocals]);

  const installLocal = useCallback((d: LocalDesign) => {
    downloadText(`${(d.site || 'style').replace(/[^a-z0-9.-]/gi, '_')}.css`, d.css, 'text/css');
    flash('ok', 'Downloaded .css — load it in the AI Website Modifier extension to apply.');
  }, []);

  const sendToExtension = useCallback(async (d: LocalDesign) => {
    if (!d.site.trim()) {
      flash('err', 'Set a site on this design first.');
      return;
    }
    if (!d.css.trim()) {
      flash('err', 'This design has no CSS to send.');
      return;
    }
    try {
      await saveToExtension({ site: d.site.trim(), prompt: `${d.title} — ${d.prompt}`.slice(0, 200), css: d.css, name: d.title });
      flash('ok', `Sent "${d.title}" to the extension — it now applies on ${d.site.trim()}.`);
    } catch (e) {
      flash('err', (e as Error).message);
    }
  }, []);

  const markDesignFreshness = useCallback(async (d: Design, works: boolean) => {
    if (!user) {
      flash('err', 'Sign in to vote “still works / broken”.');
      return;
    }
    try {
      await markFreshness(d.id, works);
      flash('ok', works ? 'Marked as still working. Thanks!' : 'Marked as broken. Thanks!');
      if (cloudResults) setCloudResults(await listDesigns({ query, orderBy: 'rating', limit: 24 }));
      else await loadDiscover();
    } catch (e) {
      flash('err', `Freshness vote failed: ${(e as Error).message}`);
    }
  }, [user, cloudResults, query, loadDiscover]);

  const doVote = useCallback(async (d: Design, value: 1 | -1) => {
    if (!user) {
      flash('err', 'Sign in to vote (account optional, Google or email).');
      return;
    }
    try {
      await vote(d.id, value);
      flash('ok', value === 1 ? 'Upvoted.' : 'Downvoted.');
      if (cloudResults) setCloudResults(await listDesigns({ query, orderBy: 'rating', limit: 24 }));
      else await loadDiscover();
    } catch (e) {
      flash('err', `Vote failed: ${(e as Error).message}`);
    }
  }, [user, cloudResults, query, loadDiscover]);

  /** Publish = scan CSS, upload CSS ONLY (private JS stays local). */
  const publishLocal = useCallback(async (d: LocalDesign) => {
    if (!user) {
      flash('err', 'Sign in to publish (account optional, Google or email).');
      return;
    }
    const scan = scanCssForPublish(d.css);
    if (!scan.ok) {
      flash('err', `Publish blocked by scan: ${scan.reasons.join('; ')}`);
      return;
    }
    setLoading(true);
    try {
      const toBlob = (s?: string | null): Blob | undefined =>
        s?.startsWith('data:') ? dataUrlToBlob(s) : undefined;
      const published = await publishDesign({
        site: d.site, title: d.title, description: d.description,
        prompt: d.prompt, css: d.css, // NOTE: d.js deliberately never sent
        beforeFile: toBlob(d.beforeShot),
        afterFile: toBlob(d.afterShot),
      });
      saveLocalDesign({ ...d, cloudId: published.id });
      refreshLocals();
      flash('ok', `Published "${d.title}" (CSS only — JS stayed private).`);
    } catch (e) {
      if (e instanceof PublishRejectedError) {
        flash('err', `Publish rejected: ${e.reasons.join('; ')}`);
      } else {
        flash('err', `Publish failed: ${(e as Error).message}`);
      }
    } finally {
      setLoading(false);
    }
  }, [user, refreshLocals]);

  const submitReport = useCallback(async (reason: string) => {
    if (!reporting) return;
    if (!user) {
      flash('err', 'Sign in to report.');
      return;
    }
    try {
      await reportDesign(reporting.id, reason);
      flash('ok', 'Report submitted. Thanks.');
    } catch (e) {
      flash('err', `Report failed: ${(e as Error).message}`);
    } finally {
      setReporting(null);
    }
  }, [reporting, user]);

  /* ---------------- files ---------------- */

  const uploadFiles = useCallback(async (list: FileList | null) => {
    if (!list) return;
    for (const f of Array.from(list)) {
      const isText = /^(text\/|application\/(json|javascript|typescript))/.test(f.type) ||
        /\.(css|js|ts|txt|json|md|html)$/i.test(f.name);
      try {
        if (isText && f.size < 2_000_000) {
          saveLocalFile({
            id: uid('f'), name: f.name, kind: 'text',
            content: await f.text(), mime: f.type || 'text/plain', size: f.size,
            updatedAt: new Date().toISOString(),
          });
        } else {
          const url = await fileToDataUrl(f);
          saveLocalFile({
            id: uid('f'), name: f.name, kind: 'dataUrl', content: url,
            mime: f.type || 'application/octet-stream', size: f.size,
            updatedAt: new Date().toISOString(),
          });
        }
      } catch (e) {
        flash('err', `Could not import ${f.name}: ${(e as Error).message}`);
      }
    }
    refreshFiles();
  }, [refreshFiles]);

  const renameFile = useCallback((f: LocalFile) => {
    const name = prompt('Rename file:', f.name)?.trim();
    if (!name) return;
    try {
      saveLocalFile({ ...f, name: name.slice(0, 120) });
    } catch (e) {
      flash('err', (e as Error).message);
      return;
    }
    refreshFiles();
  }, [refreshFiles]);

  const duplicateFile = useCallback((f: LocalFile) => {
    try {
      saveLocalFile({ ...f, id: uid('f'), name: `copy of ${f.name}`.slice(0, 120) });
    } catch (e) {
      flash('err', (e as Error).message);
      return;
    }
    refreshFiles();
  }, [refreshFiles]);

  const downloadFile = useCallback((f: LocalFile) => {
    if (f.kind === 'text') downloadText(f.name, f.content, f.mime);
    else downloadDataUrl(f.name, f.content);
  }, []);

  /* ---------------- render ---------------- */

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">AI Website <span>Modifier</span></div>
        <input
          className="search"
          placeholder={tab === 'discover' ? 'Search gallery…' : 'Search…'}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && tab === 'discover') void runCloudSearch();
          }}
        />
        {tab === 'discover' && cloudReady && (
          <button className="ghost" onClick={() => void runCloudSearch()}>Search</button>
        )}
        <div className="spacer" />
        <span className={`badge${cloudReady ? ' on' : ''}`} title={cloudReady ? 'Supabase configured' : 'No Supabase env — offline mode'}>
          {cloudReady ? '● cloud' : '○ offline'}
        </span>
        {!user ? (
          <AuthButtons
            email={email} setEmail={setEmail} flash={flash}
            disabled={!cloudReady}
          />
        ) : (
          <span className="row">
            <span className="hint">{user.email}</span>
            <button className="ghost" onClick={() => void signOut().then(() => setUser(null))}>
              Sign out
            </button>
          </span>
        )}
      </header>

      <nav className="tabs">
        <button className={tab === 'mine' ? 'active' : ''} onClick={() => setTab('mine')}>
          My Designs ({locals.length})
        </button>
        <button className={tab === 'discover' ? 'active' : ''} onClick={() => setTab('discover')}>
          Discover
        </button>
        <button className={tab === 'files' ? 'active' : ''} onClick={() => setTab('files')}>
          Files ({files.length})
        </button>
        <button className={tab === 'extension' ? 'active' : ''} onClick={() => setTab('extension')}>
          Extension
        </button>
        <div className="spacer" />
        {tab === 'mine' && (
          <button className="primary" onClick={() => setEditing(EMPTY_DESIGN())}>
            + New design
          </button>
        )}
      </nav>

      {status && <div className={status.kind === 'ok' ? 'ok' : 'error'}>{status.text}</div>}
      {loading && <div className="hint">Working…</div>}

      {tab === 'mine' && (
        filteredLocals.length === 0 ? (
          <div className="notice">
            {locals.length === 0
              ? 'No local designs yet. Create one — everything stays on this device until you publish.'
              : 'No designs match your search.'}
          </div>
        ) : (
          <div className="grid">
            {filteredLocals.map((d) => (
              <div className="card" key={d.id}>
                <h3>{d.title}</h3>
                <div className="site">{d.site || '(no site set)'}</div>
                <div className="desc">{d.description || '—'}</div>
                {(d.beforeShot ?? d.afterShot) && (
                  <div className="shots">
                    {d.beforeShot && <img src={d.beforeShot} alt="before" />}
                    {d.afterShot && <img src={d.afterShot} alt="after" />}
                  </div>
                )}
                <div className="meta">
                  <span>{d.css.length.toLocaleString()} chars CSS</span>
                  {d.js && <span>🔒 +private JS</span>}
                  {d.cloudId && <span title={d.cloudId}>☁ published</span>}
                </div>
                <div className="row">
                  <button onClick={() => installLocal(d)}>Install ↓</button>
                  <button onClick={() => void sendToExtension(d)}>Send to extension</button>
                  <button onClick={() => setEditing({ ...d })}>Edit</button>
                  <button
                    disabled={!cloudReady || !user}
                    title={!cloudReady ? 'Offline' : !user ? 'Sign in to publish' : 'Share CSS only'}
                    onClick={() => void publishLocal(d)}
                  >
                    Publish
                  </button>
                  <button
                    className="danger"
                    onClick={() => {
                      if (confirm(`Delete "${d.title}"?`)) {
                        try {
                          deleteLocalDesign(d.id);
                        } catch (e) {
                          flash('err', (e as Error).message);
                          return;
                        }
                        refreshLocals();
                      }
                    }}
                  >
                    Delete
                  </button>
                </div>
              </div>
            ))}
          </div>
        )
      )}

      {tab === 'discover' && !cloudReady && (
        <div className="notice">
          Discover needs the cloud gallery. Add <code>VITE_SUPABASE_URL</code> and{' '}
          <code>VITE_SUPABASE_ANON_KEY</code> to <code>dashboard/.env</code> (see{' '}
          <code>.env.example</code>) and restart — My Designs and Files work fully offline.
        </div>
      )}

      {tab === 'discover' && cloudReady && cloudResults && (
        <>
          <div className="section-title">
            {cloudResults.length} result{cloudResults.length === 1 ? '' : 's'} for “{query}”{' '}
            <button className="ghost" onClick={() => { setCloudResults(null); setQuery(''); }}>
              clear
            </button>
          </div>
          <div className="grid">
            {cloudResults.map((d) => (
              <CloudCard
                key={d.id} design={d}
                onInstall={() => void installCloud(d)}
                onFork={() => forkCloud(d)}
                onVote={(v) => void doVote(d, v)}
                onReport={() => setReporting(d)}
                onFresh={(w) => void markDesignFreshness(d, w)}
              />
            ))}
          </div>
        </>
      )}

      {tab === 'discover' && cloudReady && !cloudResults && (
        sites.length === 0 && !loading ? (
          <div className="notice">No published designs yet — be the first to publish one.</div>
        ) : (
          [...discover.entries()].map(([site, top]) => (
            <section key={site}>
              <div className="section-title">Top for <b>{site}</b></div>
              <div className="grid">
                {top.map((d) => (
                  <CloudCard
                    key={d.id} design={d}
                    onInstall={() => void installCloud(d)}
                    onFork={() => forkCloud(d)}
                    onVote={(v) => void doVote(d, v)}
                    onReport={() => setReporting(d)}
                    onFresh={(w) => void markDesignFreshness(d, w)}
                  />
                ))}
              </div>
            </section>
          ))
        )
      )}

      {tab === 'files' && (
        <>
          <div className="row">
            <label className="row">
              <input
                type="file" multiple style={{ width: 'auto' }}
                onChange={(e) => { void uploadFiles(e.target.files); e.target.value = ''; }}
              />
            </label>
            <span className="hint">Stored locally in your browser. Text files preview below.</span>
          </div>
          {files.length === 0 ? (
            <div className="notice">No files yet. Import .css / .js / images to keep them with your designs.</div>
          ) : (
            <table className="files">
              <thead>
                <tr><th>Name</th><th>Type</th><th>Size</th><th>Actions</th></tr>
              </thead>
              <tbody>
                {files.map((f) => (
                  <tr key={f.id}>
                    <td><code>{f.name}</code></td>
                    <td className="hint">{f.kind === 'text' ? (f.mime || 'text') : (f.mime || 'file')}</td>
                    <td className="hint">{f.size < 1024 ? `${f.size} B` : `${(f.size / 1024).toFixed(1)} KB`}</td>
                    <td>
                      <span className="row">
                        {f.kind === 'text' && (
                          <button className="ghost" onClick={() => setPreviewFile(previewFile?.id === f.id ? null : f)}>
                            {previewFile?.id === f.id ? 'Hide' : 'View'}
                          </button>
                        )}
                        <button className="ghost" onClick={() => downloadFile(f)}>Download</button>
                        <button className="ghost" onClick={() => renameFile(f)}>Rename</button>
                        <button className="ghost" onClick={() => duplicateFile(f)}>Duplicate</button>
                        <button
                          className="ghost danger"
                          onClick={() => {
                            if (confirm(`Delete "${f.name}"?`)) {
                              try {
                                deleteLocalFile(f.id);
                              } catch (e) {
                                flash('err', (e as Error).message);
                                return;
                              }
                              refreshFiles();
                            }
                          }}
                        >
                          Delete
                        </button>
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {previewFile?.kind === 'text' && (
            <div className="preview">{previewFile.content.slice(0, 8000)}</div>
          )}
        </>
      )}

      {tab === 'extension' && <ExtensionTab flash={flash} />}

      {editing && (
        <EditorModal
          draft={editing}
          onChange={setEditing}
          onClose={() => setEditing(null)}
          onSave={(d) => {
            if (!d.site.trim()) {
              flash('err', 'Set a site (e.g. github.com) before saving.');
              return;
            }
            try {
              saveLocalDesign(d);
            } catch (e) {
              flash('err', (e as Error).message);
              return;
            }
            refreshLocals();
            setEditing(null);
            flash('ok', 'Saved locally.');
          }}
        />
      )}

      {reporting && (
        <ReportModal
          design={reporting}
          onClose={() => setReporting(null)}
          onSubmit={(reason) => void submitReport(reason)}
        />
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ cards */

function CloudCard(props: {
  design: Design;
  onInstall: () => void;
  onFork: () => void;
  onVote: (v: 1 | -1) => void;
  onReport: () => void;
  onFresh: (works: boolean) => void;
}): JSX.Element {
  const { design: d } = props;
  return (
    <div className="card">
      <h3>{d.title}</h3>
      <div className="site">{d.site}</div>
      <div className="desc">{d.description || '—'}</div>
      {(d.before_url ?? d.after_url) && (
        <div className="shots">
          {d.before_url && <img src={d.before_url} alt="before" />}
          {d.after_url && <img src={d.after_url} alt="after" />}
        </div>
      )}
      <div className="meta">
        <span>@{d.author?.handle ?? 'unknown'}</span>
        <span>★ {d.rating}</span>
        <span>↓ {d.installs}</span>
        <span>v{d.version}</span>
        {d.still_works
          ? <span className="fresh">✓ works</span>
          : <span className="stale">✗ broken?</span>}
      </div>
      <div className="row">
        <button className="primary" onClick={props.onInstall}>Install ↓</button>
        <button onClick={props.onFork}>Fork</button>
        <span className="vote">
          <button className="ghost" title="Upvote" onClick={() => props.onVote(1)}>▲</button>
          <button className="ghost" title="Downvote" onClick={() => props.onVote(-1)}>▼</button>
        </span>
        <span className="vote">
          <button className="ghost" title="Still works" onClick={() => props.onFresh(true)}>✓ works</button>
          <button className="ghost" title="Broken" onClick={() => props.onFresh(false)}>✗ broken</button>
        </span>
        <button className="ghost danger" onClick={props.onReport}>Report</button>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------ extension */

function ExtensionTab(props: {
  flash: (kind: 'ok' | 'err', text: string) => void;
}): JSX.Element {
  const [probing, setProbing] = useState(true);
  const [extVersion, setExtVersion] = useState<string | null>(null);
  const [sites, setSites] = useState<ExtSiteRow[]>([]);
  const [sync, setSync] = useState<{
    state: { configured: boolean; signedIn: boolean; email?: string };
    last: { at: number; pushed: number; pulled: number } | null;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [openSite, setOpenSite] = useState<string | null>(null);
  const [versions, setVersions] = useState<ExtVersion[]>([]);

  const refresh = useCallback(async () => {
    setProbing(true);
    try {
      const pong = await pingExtension();
      if (!pong) {
        setExtVersion(null);
        return;
      }
      setExtVersion(pong.version);
      const [rows, syncState] = await Promise.all([listExtensionSites(), extensionSyncState()]);
      setSites(rows);
      setSync(syncState);
    } finally {
      setProbing(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const openVersions = async (domain: string): Promise<void> => {
    if (openSite === domain) {
      setOpenSite(null);
      return;
    }
    try {
      setVersions(await listExtensionVersions(domain));
      setOpenSite(domain);
    } catch (e) {
      props.flash('err', (e as Error).message);
    }
  };

  const toggleSite = async (row: ExtSiteRow): Promise<void> => {
    setBusy(true);
    try {
      await setExtensionSiteEnabled(row.domain, !row.enabled);
      setSites(await listExtensionSites());
    } catch (e) {
      props.flash('err', (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const doUndo = async (domain: string): Promise<void> => {
    setBusy(true);
    try {
      const r = await undoExtensionChange(domain);
      props.flash('ok', r.restored ? 'Undone — previous style restored.' : 'Undone — back to the original site.');
      setSites(await listExtensionSites());
      setVersions(await listExtensionVersions(domain));
    } catch (e) {
      props.flash('err', (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const doRestore = async (domain: string, v: ExtVersion): Promise<void> => {
    setBusy(true);
    try {
      await restoreExtensionVersion(domain, v.id);
      props.flash('ok', `Restored "${v.label}".`);
      setSites(await listExtensionSites());
    } catch (e) {
      props.flash('err', (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const doSync = async (): Promise<void> => {
    setBusy(true);
    try {
      const summary = await extensionSyncNow();
      props.flash(
        'ok',
        `Synced: ${summary.pushed.length} pushed, ${summary.pulled.length} pulled, ${summary.upToDate} up to date.`,
      );
      setSync(await extensionSyncState());
      setSites(await listExtensionSites());
    } catch (e) {
      props.flash('err', (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (probing && !extVersion) {
    return <div className="notice">Looking for the installed extension…</div>;
  }

  if (!extVersion) {
    return (
      <div className="notice">
        No extension detected in this browser. Install AI Website Modifier, then allowlist this page’s
        origin in the extension’s Sharing settings (local dev servers are allowed by default).
        <div className="row" style={{ justifyContent: 'center', marginTop: 12 }}>
          <button onClick={() => void refresh()}>Retry</button>
        </div>
      </div>
    );
  }

  return (
    <>
      <div className="section-title">
        Connected to extension <b>v{extVersion}</b>{' '}
        <button className="ghost" onClick={() => void refresh()}>
          Refresh
        </button>
      </div>
      <div className="card">
        <h3>Cloud sync</h3>
        <div className="hint">
          {sync
            ? sync.state.signedIn
              ? `Signed in${sync.state.email ? ` as ${sync.state.email}` : ''}.${
                  sync.last ? ` Last sync ${new Date(sync.last.at).toLocaleString()} (${sync.last.pushed}↑ ${sync.last.pulled}↓).` : ' Never synced.'
                }`
              : sync.state.configured
                ? 'Cloud configured — sign in from the extension’s Account settings to sync.'
                : 'Not configured — sync is optional; everything works offline.'
            : '…'}
        </div>
        <div className="row">
          <button disabled={busy || !sync?.state.signedIn} onClick={() => void doSync()}>
            Sync now
          </button>
        </div>
      </div>
      {sites.length === 0 ? (
        <div className="notice">The extension has no saved styles yet. Restyle any site to see it here.</div>
      ) : (
        <div className="grid" style={{ marginTop: 14 }}>
          {sites.map((s) => (
            <div className="card" key={s.domain}>
              <h3>{s.domain}</h3>
              <div className="meta">
                <span>{s.ruleCount} rule{s.ruleCount === 1 ? '' : 's'}</span>
                <span>{s.versionCount} version{s.versionCount === 1 ? '' : 's'}</span>
                <span>{s.enabled ? '● enabled' : '○ paused'}</span>
              </div>
              <div className="row">
                <button disabled={busy} onClick={() => void toggleSite(s)}>
                  {s.enabled ? 'Pause' : 'Enable'}
                </button>
                <button className="ghost" onClick={() => void openVersions(s.domain)}>
                  {openSite === s.domain ? 'Hide versions' : 'Versions'}
                </button>
                <button className="ghost" disabled={busy} onClick={() => void doUndo(s.domain)}>
                  Undo
                </button>
              </div>
              {openSite === s.domain && (
                <div>
                  {versions.length === 0 ? (
                    <div className="hint">No versions yet.</div>
                  ) : (
                    <ul style={{ margin: '8px 0 0', paddingLeft: 18 }}>
                      {versions.map((v) => (
                        <li key={v.id} className="hint">
                          {v.label} · {new Date(v.createdAt).toLocaleString()}{' '}
                          <button
                            className="ghost"
                            disabled={busy}
                            onClick={() => void doRestore(s.domain, v)}
                          >
                            Restore
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </>
  );
}

/* ------------------------------------------------------------------ auth */

function AuthButtons(props: {
  email: string;
  setEmail: (v: string) => void;
  flash: (kind: 'ok' | 'err', text: string) => void;
  disabled: boolean;
}): JSX.Element {
  const [showEmail, setShowEmail] = useState(false);
  if (props.disabled) {
    return <span className="hint" title="Configure Supabase to enable accounts">no account (offline)</span>;
  }
  return (
    <span className="row">
      {!showEmail ? (
        <>
          <button onClick={() => void signInWithGoogle().catch((e: Error) => props.flash('err', e.message))}>
            Sign in with Google
          </button>
          <button className="ghost" onClick={() => setShowEmail(true)}>Email</button>
        </>
      ) : (
        <>
          <input
            placeholder="you@example.com"
            value={props.email}
            onChange={(e) => props.setEmail(e.target.value)}
            style={{ width: 190 }}
          />
          <button
            onClick={() => {
              if (!props.email.includes('@')) {
                props.flash('err', 'Enter a valid email.');
                return;
              }
              void signInWithEmail(props.email)
                .then(() => props.flash('ok', 'Magic link sent — check your inbox.'))
                .catch((e: Error) => props.flash('err', e.message));
            }}
          >
            Send link
          </button>
          <button className="ghost" onClick={() => setShowEmail(false)}>Cancel</button>
        </>
      )}
    </span>
  );
}

/* ------------------------------------------------------------------ editor */

function EditorModal(props: {
  draft: LocalDesign;
  onChange: (d: LocalDesign) => void;
  onClose: () => void;
  onSave: (d: LocalDesign) => void;
}): JSX.Element {
  const { draft: d } = props;
  const set = (patch: Partial<LocalDesign>): void => props.onChange({ ...d, ...patch });
  const scan = scanCssForPublish(d.css || '');
  return (
    <div className="modal-back" onClick={(e) => { if (e.target === e.currentTarget) props.onClose(); }}>
      <div className="modal">
        <h2>{d.id ? 'Edit design' : 'New design'}</h2>
        <div className="two">
          <div className="field">
            <label>Site (domain)</label>
            <input placeholder="github.com" value={d.site} onChange={(e) => set({ site: e.target.value })} />
          </div>
          <div className="field">
            <label>Title</label>
            <input value={d.title} onChange={(e) => set({ title: e.target.value })} />
          </div>
        </div>
        <div className="field">
          <label>Description</label>
          <input value={d.description} onChange={(e) => set({ description: e.target.value })} />
        </div>
        <div className="field">
          <label>Original prompt (kept for remix context)</label>
          <textarea rows={2} value={d.prompt} onChange={(e) => set({ prompt: e.target.value })} />
        </div>
        <div className="field">
          <label>CSS — shared when published {!scan.ok && d.css && <span className="error">(scan: {scan.reasons[0]})</span>}</label>
          <textarea
            className="code" rows={9} spellCheck={false}
            value={d.css} onChange={(e) => set({ css: e.target.value })}
          />
        </div>
        <div className="field">
          <label>🔒 Private JS — never uploaded, stays on this device</label>
          <textarea
            className="code" rows={4} spellCheck={false} placeholder="// optional private script"
            value={d.js ?? ''} onChange={(e) => set({ js: e.target.value })}
          />
        </div>
        <div className="two">
          <div className="field">
            <label>Before screenshot</label>
            <input
              type="file" accept="image/*"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void fileToDataUrl(f).then((url) => set({ beforeShot: url }));
              }}
            />
            {d.beforeShot && <div className="hint">✓ attached</div>}
          </div>
          <div className="field">
            <label>After screenshot</label>
            <input
              type="file" accept="image/*"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void fileToDataUrl(f).then((url) => set({ afterShot: url }));
              }}
            />
            {d.afterShot && <div className="hint">✓ attached</div>}
          </div>
        </div>
        <div className="row end">
          <button className="ghost" onClick={props.onClose}>Cancel</button>
          <button className="primary" onClick={() => props.onSave(d)}>Save locally</button>
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ report */

function ReportModal(props: {
  design: Design;
  onClose: () => void;
  onSubmit: (reason: string) => void;
}): JSX.Element {
  const [reason, setReason] = useState('');
  return (
    <div className="modal-back" onClick={(e) => { if (e.target === e.currentTarget) props.onClose(); }}>
      <div className="modal" style={{ width: 460 }}>
        <h2>Report “{props.design.title}”</h2>
        <div className="hint">Tell us what is wrong (broken, spam, stolen, malicious…). Reports go to moderation triage.</div>
        <textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} />
        <div className="row end">
          <button className="ghost" onClick={props.onClose}>Cancel</button>
          <button
            className="danger"
            disabled={!reason.trim()}
            onClick={() => props.onSubmit(reason.trim())}
          >
            Submit report
          </button>
        </div>
      </div>
    </div>
  );
}
