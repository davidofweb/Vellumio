import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Archive,
  Check,
  Copy,
  Download,
  ExternalTab,
  FileCode,
  Folder,
  Link2,
  Maximize2,
  Minimize2,
  Monitor,
  Pencil,
  RefreshCw,
  RotateCcw,
  SidebarFiles,
  Smartphone,
  Tablet,
  X,
} from './RareIcons';
import { ArtifactItem, ProjectFile, WebsiteProject } from '../types';
import { getFileExtension } from '../utils/artifacts';
import { bundleWebsiteProjectForPreview } from '../utils/websiteBundler';
import {
  coerceArtifactToWebsiteProject,
  downloadWebsiteProjectZip,
} from '../utils/websiteZip';
import {
  fastContentHash,
  getCachedPreviewLink,
  publishWebsitePreviewLink,
  PublishedPreviewLink,
} from '../utils/previewLink';

export type PreviewViewport = 'desktop' | 'tablet' | 'mobile';

interface CanvasDrawerProps {
  artifact: ArtifactItem | null;
  initialTab?: 'preview' | 'code';
  initialFilePath?: string;
  hasLocalEdits?: boolean;
  onUpdateProjectFile?: (projectId: string, filePath: string, content: string) => void;
  onResetProjectEdits?: (projectId: string) => void;
  onClose: () => void;
}

const VIEWPORT_WIDTHS: Record<PreviewViewport, string> = {
  desktop: '100%',
  tablet: '768px',
  mobile: '390px',
};

export const CanvasDrawer: React.FC<CanvasDrawerProps> = ({
  artifact,
  initialTab,
  initialFilePath,
  hasLocalEdits = false,
  onUpdateProjectFile,
  onResetProjectEdits,
  onClose,
}) => {
  const project: WebsiteProject | null = artifact?.project || null;

  const [tab, setTab] = useState<'preview' | 'code'>('code');
  const [viewport, setViewport] = useState<PreviewViewport>('desktop');
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [showFileTree, setShowFileTree] = useState(true);
  const [isEditingSource, setIsEditingSource] = useState(false);
  const [activeFilePath, setActiveFilePath] = useState<string>('');
  const [refreshNonce, setRefreshNonce] = useState(0);
  const [copied, setCopied] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [downloadingZip, setDownloadingZip] = useState(false);
  const [downloadedZip, setDownloadedZip] = useState(false);
  const [zipError, setZipError] = useState<string | null>(null);
  const [publishedLink, setPublishedLink] = useState<PublishedPreviewLink | null>(null);
  const [publishingLink, setPublishingLink] = useState(false);

  const fullscreenCloseBtnRef = useRef<HTMLButtonElement>(null);

  const canPreview = Boolean(project ? project.previewable : artifact?.previewable);

  const exportableProject: WebsiteProject | null = useMemo(() => {
    if (!artifact) return null;
    if (project) return project;
    if (
      canPreview ||
      ['html', 'htm', 'css', 'js', 'jsx', 'ts', 'tsx', 'svg'].includes(
        artifact.language.toLowerCase()
      )
    ) {
      return coerceArtifactToWebsiteProject(artifact);
    }
    return null;
  }, [artifact, project, canPreview]);

  // Sync active tab and initial file only when switching artifact ID or explicit initial props
  useEffect(() => {
    if (!artifact) {
      setIsFullscreen(false);
      setIsEditingSource(false);
      setPublishedLink(null);
      return;
    }

    if (project) {
      const preferredTab =
        initialTab || (project.previewable ? 'preview' : 'code');
      setTab(preferredTab);
      const preferredPath =
        initialFilePath ||
        artifact.filePath ||
        project.entryHtmlPath ||
        project.files[0]?.path ||
        '';
      setActiveFilePath(preferredPath);
      setShowFileTree(project.files.length > 1);
    } else {
      setTab(initialTab || (artifact.previewable ? 'preview' : 'code'));
      setActiveFilePath(artifact.filePath || '');
      setShowFileTree(false);
    }
    setIsEditingSource(false);
  }, [artifact?.id, initialTab, initialFilePath]);

  // Escape key to close fullscreen modal
  useEffect(() => {
    if (!isFullscreen) return;
    fullscreenCloseBtnRef.current?.focus();

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setIsFullscreen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isFullscreen]);

  const activeFile: ProjectFile | null = useMemo(() => {
    if (!project) return null;
    return (
      project.files.find((f) => f.path === activeFilePath) ||
      project.files[0] ||
      null
    );
  }, [project, activeFilePath]);

  // Re-bundle preview HTML whenever WebsiteProject state or any file content updates
  const bundleResult = useMemo(() => {
    if (!project || !project.previewable) return null;
    return bundleWebsiteProjectForPreview(project);
  }, [project]);

  const previewHtml = useMemo(() => {
    if (!artifact) return '';
    if (bundleResult) return bundleResult.html;
    if (artifact.language === 'svg') {
      return `<!doctype html><html><body style="margin:0;display:flex;align-items:center;justify-content:center;min-height:100vh;background:#fafaf9;">${artifact.content}</body></html>`;
    }
    return artifact.content;
  }, [artifact, bundleResult]);

  // Deterministic content signature so iframe re-renders whenever WebsiteProject code changes
  const previewContentHash = useMemo(
    () => (previewHtml ? fastContentHash(previewHtml) : 'empty'),
    [previewHtml]
  );

  const [previewBlobUrl, setPreviewBlobUrl] = useState<string>('');

  useEffect(() => {
    if (!canPreview || !previewHtml) {
      setPreviewBlobUrl('');
      return;
    }
    const blob = new Blob([previewHtml], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    setPreviewBlobUrl(url);
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [canPreview, previewHtml]);

  // Auto-publish / update instant hosted preview link whenever compiled HTML updates
  useEffect(() => {
    if (!canPreview || !previewHtml || !artifact || bundleResult?.error) return;
    const projectKey = exportableProject?.id || artifact.id;
    const cached = getCachedPreviewLink(projectKey, previewHtml);
    if (cached) {
      setPublishedLink(cached);
      return;
    }

    let cancelled = false;
    const timer = window.setTimeout(() => {
      setPublishingLink(true);
      publishWebsitePreviewLink({
        projectKey,
        title: exportableProject?.title || artifact.title,
        slug: exportableProject?.slug || 'vellum-preview',
        html: previewHtml,
      })
        .then((res) => {
          if (!cancelled) setPublishedLink(res);
        })
        .catch(() => {
          // Keep Blob fallback active when offline
        })
        .finally(() => {
          if (!cancelled) setPublishingLink(false);
        });
    }, 280);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    canPreview,
    previewHtml,
    artifact?.id,
    artifact?.title,
    exportableProject?.id,
    exportableProject?.title,
    exportableProject?.slug,
    bundleResult?.error,
  ]);

  if (!artifact) return null;

  const displayedContent = activeFile ? activeFile.content : artifact.content;
  const displayedLanguage = activeFile ? activeFile.language : artifact.language;
  const displayedLabel = activeFile ? activeFile.path : artifact.title;
  const lineCount = displayedContent.split('\n').length;
  const externalPreviewHref = publishedLink?.urlPath || previewBlobUrl;

  const handleCopy = async () => {
    await navigator.clipboard.writeText(displayedContent);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const handleCopyPreviewLink = async () => {
    if (!publishedLink?.fullUrl) return;
    await navigator.clipboard.writeText(publishedLink.fullUrl);
    setCopiedLink(true);
    setTimeout(() => setCopiedLink(false), 1800);
  };

  const handleDownloadSingleFile = () => {
    const filename = activeFile
      ? activeFile.name
      : `${artifact.title
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-|-$/g, '') || 'vellum-draft'}.${getFileExtension(artifact.language)}`;
    const blob = new Blob([displayedContent], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const handleDownloadZip = async () => {
    if (!exportableProject || downloadingZip) return;
    setDownloadingZip(true);
    setZipError(null);
    try {
      await downloadWebsiteProjectZip(exportableProject);
      setDownloadedZip(true);
      window.setTimeout(() => setDownloadedZip(false), 2200);
    } catch (err: unknown) {
      setZipError(err instanceof Error ? err.message : 'Unable to package project ZIP.');
    } finally {
      setDownloadingZip(false);
    }
  };

  const renderViewportControls = () => (
    <div className="border-b border-[var(--glass-border)] bg-foreground/[0.02] shrink-0">
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2">
        <div role="tablist" aria-label="Viewport size" className="flex items-center gap-1 p-1 rounded-xl liquid-glass-tab-track">
          {(
            [
              { id: 'desktop', label: 'Desktop', icon: Monitor, width: '100%' },
              { id: 'tablet', label: 'Tablet', icon: Tablet, width: '768px' },
              { id: 'mobile', label: 'Mobile', icon: Smartphone, width: '390px' },
            ] as const
          ).map((item) => {
            const Icon = item.icon;
            const active = viewport === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setViewport(item.id)}
                className={`min-h-[30px] px-2.5 rounded-lg text-xs font-mono flex items-center gap-1.5 whitespace-nowrap ${
                  active
                    ? 'liquid-glass-tab-active'
                    : 'liquid-glass-tab'
                }`}
                title={`${item.label} (${item.width})`}
              >
                <Icon className="w-3.5 h-3.5 shrink-0" />
                <span className="hidden sm:inline">{item.label}</span>
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-1.5">
          <span className="font-mono text-[11px] text-muted-foreground tabular-nums hidden sm:inline">
            {VIEWPORT_WIDTHS[viewport]}
          </span>
          <button
            type="button"
            onClick={() => setRefreshNonce((n) => n + 1)}
            title="Reload preview"
            className="min-h-[34px] min-w-[34px] rounded-full liquid-glass-subtle hover:bg-foreground/10 text-muted-foreground hover:text-foreground flex items-center justify-center transition-colors"
          >
            <RefreshCw className="w-3.5 h-3.5" />
          </button>
          {exportableProject && (
            <button
              type="button"
              onClick={handleDownloadZip}
              disabled={downloadingZip}
              className="min-h-[34px] px-3 rounded-full bg-foreground hover:bg-foreground/90 text-background text-xs font-mono font-medium flex items-center gap-1.5 transition-colors disabled:opacity-50 whitespace-nowrap"
            >
              {downloadedZip ? (
                <Check className="w-3.5 h-3.5" />
              ) : (
                <Archive className="w-3.5 h-3.5" />
              )}
              <span>
                {downloadingZip
                  ? 'Packing...'
                  : downloadedZip
                    ? 'Project Saved'
                    : 'Download Full Project'}
              </span>
            </button>
          )}
        </div>
      </div>

      {/* Live Preview Link Strip */}
      {(publishedLink || publishingLink) && (
        <div className="px-4 py-1.5 border-t border-[var(--glass-border)] flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0 flex items-center gap-1.5 font-mono text-[11px] text-muted-foreground">
            <Link2 className="w-3 h-3 text-foreground shrink-0" />
            {publishedLink ? (
              <a
                href={publishedLink.urlPath}
                target="_blank"
                rel="noopener noreferrer"
                className="text-foreground underline underline-offset-4 decoration-foreground/30 hover:decoration-foreground truncate"
              >
                {publishedLink.fullUrl}
              </a>
            ) : (
              <span>Generating live preview link...</span>
            )}
          </div>
          {publishedLink && (
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={handleCopyPreviewLink}
                className="min-h-[28px] px-2.5 rounded-full liquid-glass-subtle hover:bg-foreground/10 font-mono text-[11px] text-foreground flex items-center gap-1 transition-colors whitespace-nowrap"
              >
                {copiedLink ? (
                  <Check className="w-3 h-3" />
                ) : (
                  <Copy className="w-3 h-3" />
                )}
                <span>{copiedLink ? 'Copied' : 'Copy Link'}</span>
              </button>
              <a
                href={publishedLink.urlPath}
                target="_blank"
                rel="noopener noreferrer"
                className="min-h-[28px] px-2.5 rounded-full liquid-glass-subtle hover:bg-foreground/10 font-mono text-[11px] text-foreground flex items-center gap-1 transition-colors whitespace-nowrap"
              >
                <ExternalTab className="w-3 h-3" />
                <span>Open</span>
              </a>
            </div>
          )}
        </div>
      )}
    </div>
  );

  const renderPreviewFrame = (extraKey: string) => (
    <div className="flex-1 min-h-0 flex flex-col">
      {zipError && (
        <div className="px-4 py-2 border-b border-destructive/30 bg-destructive/10 flex items-center justify-between gap-2 text-xs font-mono text-destructive">
          <span className="truncate">{zipError}</span>
          <button
            type="button"
            onClick={() => setZipError(null)}
            className="underline shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}
      {bundleResult?.error && (
        <div className="px-4 py-2.5 border-b border-destructive/30 bg-destructive/10 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2 text-destructive font-mono min-w-0">
            <AlertCircle className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">
              Error in {bundleResult.error.filePath}: {bundleResult.error.message}
            </span>
          </div>
          <button
            type="button"
            onClick={() => {
              setIsFullscreen(false);
              setActiveFilePath(bundleResult.error!.filePath);
              setTab('code');
            }}
            className="min-h-[30px] px-3 rounded-full liquid-glass-subtle text-foreground font-mono text-[11px] hover:bg-foreground/10 transition-colors whitespace-nowrap"
          >
            Inspect Source
          </button>
        </div>
      )}

      <div
        className={`flex-1 min-h-0 overflow-auto flex justify-center ${
          viewport === 'desktop' ? '' : 'p-4 sm:p-6 optimus-grid'
        }`}
      >
        <div
          style={{
            width: VIEWPORT_WIDTHS[viewport],
          }}
          className={`max-w-full h-full bg-white transition-[width] duration-200 overflow-hidden ${
            viewport === 'desktop'
              ? 'w-full'
              : 'rounded-2xl border border-foreground/20 shadow-2xl shrink-0'
          }`}
        >
          <iframe
            key={`${artifact.id}_${previewContentHash}_${refreshNonce}_${extraKey}`}
            title={project ? project.title : artifact.title}
            srcDoc={previewHtml}
            sandbox="allow-scripts allow-forms allow-modals"
            className="w-full h-full border-0 bg-white block"
          />
        </div>
      </div>
    </div>
  );

  return (
    <>
      <div
        className="fixed inset-0 z-40 bg-black/55 backdrop-blur-sm xl:hidden"
        onClick={onClose}
        aria-hidden="true"
      />

      <aside className="fixed inset-x-0 bottom-0 top-10 z-50 rounded-t-[26px] xl:rounded-[26px] xl:static xl:z-auto xl:w-[540px] 2xl:w-[640px] xl:h-full shrink-0 flex flex-col liquid-glass-strong text-foreground overflow-hidden">
        {/* Mobile grab handle */}
        <div className="w-10 h-1 bg-foreground/20 rounded-full mx-auto mt-3 mb-1 xl:hidden" />

        {/* Liquid Glass Header */}
        <div className="flex items-center justify-between gap-2 px-4 sm:px-5 border-b border-[var(--glass-border)] min-h-[58px]">
          <div className="min-w-0 py-2">
            <h2 className="text-lg font-display tracking-tight text-foreground truncate">
              {project ? project.title : artifact.title}
            </h2>
            <p className="font-mono text-[11px] text-muted-foreground truncate tabular-nums">
              {project ? (
                <>
                  {project.files.length}{' '}
                  {project.files.length === 1 ? 'file' : 'files'}
                  {tab === 'code' && activeFile ? ` · ${activeFile.path}` : ''}
                  {hasLocalEdits ? ' · edited' : ''}
                </>
              ) : (
                <>
                  {displayedLanguage} · {lineCount} lines
                </>
              )}
            </p>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            {canPreview && (
              <div role="tablist" aria-label="Canvas mode" className="flex items-center gap-1 p-1 rounded-full liquid-glass-tab-track mr-1">
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab === 'preview'}
                  onClick={() => setTab('preview')}
                  className={`min-h-[30px] px-3 rounded-full text-xs font-mono whitespace-nowrap shrink-0 ${
                    tab === 'preview'
                      ? 'liquid-glass-tab-active'
                      : 'liquid-glass-tab'
                  }`}
                >
                  Preview
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab === 'code'}
                  onClick={() => setTab('code')}
                  className={`min-h-[30px] px-3 rounded-full text-xs font-mono whitespace-nowrap shrink-0 ${
                    tab === 'code'
                      ? 'liquid-glass-tab-active'
                      : 'liquid-glass-tab'
                  }`}
                >
                  Source
                </button>
              </div>
            )}

            {tab === 'code' && project && project.files.length > 1 && (
              <button
                type="button"
                onClick={() => setShowFileTree((v) => !v)}
                title={showFileTree ? 'Hide project files' : 'Show project files'}
                aria-pressed={showFileTree}
                className={`min-h-[36px] min-w-[36px] rounded-full flex items-center justify-center transition-colors ${
                  showFileTree
                    ? 'text-foreground liquid-glass-subtle'
                    : 'text-muted-foreground hover:text-foreground hover:bg-foreground/[0.08]'
                }`}
              >
                <SidebarFiles className="w-4 h-4" />
              </button>
            )}

            {tab === 'code' && project && activeFile && onUpdateProjectFile && (
              <button
                type="button"
                onClick={() => setIsEditingSource((v) => !v)}
                title={isEditingSource ? 'Done editing' : 'Edit file to update live preview'}
                aria-pressed={isEditingSource}
                className={`min-h-[36px] min-w-[36px] rounded-full flex items-center justify-center transition-colors ${
                  isEditingSource
                    ? 'bg-foreground text-background'
                    : 'text-muted-foreground hover:text-foreground hover:bg-foreground/[0.08]'
                }`}
              >
                <Pencil className="w-3.5 h-3.5" />
              </button>
            )}

            {tab === 'code' && project && hasLocalEdits && onResetProjectEdits && (
              <button
                type="button"
                onClick={() => onResetProjectEdits(project.id)}
                title="Reset edits to AI original"
                className="min-h-[36px] min-w-[36px] rounded-full flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-foreground/[0.08] transition-colors"
              >
                <RotateCcw className="w-3.5 h-3.5" />
              </button>
            )}

            {tab === 'code' && (
              <>
                <button
                  type="button"
                  onClick={handleCopy}
                  title={`Copy ${displayedLabel}`}
                  className="min-h-[36px] min-w-[36px] rounded-full flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-foreground/[0.08] transition-colors"
                >
                  {copied ? (
                    <Check className="w-4 h-4 text-foreground" />
                  ) : (
                    <Copy className="w-4 h-4" />
                  )}
                </button>
                <button
                  type="button"
                  onClick={handleDownloadSingleFile}
                  title="Download active file"
                  className="min-h-[36px] min-w-[36px] rounded-full flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-foreground/[0.08] transition-colors"
                >
                  <Download className="w-4 h-4" />
                </button>
              </>
            )}

            {exportableProject && tab === 'code' && (
              <button
                type="button"
                onClick={handleDownloadZip}
                disabled={downloadingZip}
                title="Download Full Project (ZIP)"
                aria-label="Download Full Project"
                className="min-h-[34px] px-3 rounded-full liquid-glass-subtle hover:bg-foreground/10 text-foreground text-xs font-mono font-medium flex items-center gap-1.5 transition-colors disabled:opacity-50 whitespace-nowrap"
              >
                {downloadedZip ? (
                  <Check className="w-3.5 h-3.5 text-foreground" />
                ) : (
                  <Archive className="w-3.5 h-3.5" />
                )}
                <span className="hidden sm:inline">
                  {downloadedZip ? 'Project Saved' : 'ZIP'}
                </span>
              </button>
            )}

            {canPreview && externalPreviewHref && (
              <a
                href={externalPreviewHref}
                target="_blank"
                rel="noopener noreferrer"
                title={publishedLink ? 'Open hosted preview link in new tab' : 'Open live site in new tab'}
                className="min-h-[36px] min-w-[36px] rounded-full flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-foreground/[0.08] transition-colors"
              >
                <ExternalTab className="w-4 h-4" />
              </a>
            )}

            {canPreview && (
              <button
                type="button"
                onClick={() => {
                  setTab('preview');
                  setIsFullscreen(true);
                }}
                title="Expand full-screen preview"
                className="min-h-[36px] min-w-[36px] rounded-full flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-foreground/[0.08] transition-colors"
              >
                <Maximize2 className="w-4 h-4" />
              </button>
            )}

            <button
              type="button"
              onClick={onClose}
              title="Close canvas"
              className="min-h-[36px] min-w-[36px] rounded-full flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-foreground/[0.08] transition-colors"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Viewport Bar (Preview mode) */}
        {tab === 'preview' && canPreview && renderViewportControls()}

        {/* Body */}
        {tab === 'preview' && canPreview ? (
          renderPreviewFrame('drawer')
        ) : (
          <div className="flex-1 min-h-0 flex flex-col sm:flex-row overflow-hidden pb-safe">
            {project && project.files.length > 1 && showFileTree && (
              <nav
                aria-label="Project files"
                className="sm:w-[196px] shrink-0 border-b sm:border-b-0 sm:border-r border-[var(--glass-border)] bg-foreground/[0.02] overflow-y-auto max-h-[160px] sm:max-h-none p-1.5 space-y-0.5"
              >
                <div className="px-2.5 py-2 flex items-center gap-1.5 font-mono text-[11px] text-muted-foreground">
                  <Folder className="w-3.5 h-3.5 shrink-0" />
                  <span>Files ({project.files.length})</span>
                </div>
                {project.files.map((file) => {
                  const isSelected = file.path === activeFile?.path;
                  return (
                    <button
                      key={file.path}
                      type="button"
                      onClick={() => setActiveFilePath(file.path)}
                      className={`w-full min-h-[36px] px-2.5 py-1.5 rounded-xl text-left flex items-center justify-between gap-2 ${
                        isSelected
                          ? 'liquid-glass-tab-active'
                          : 'liquid-glass-tab'
                      }`}
                    >
                      <span className="min-w-0 flex items-center gap-1.5">
                        <FileCode className="w-3.5 h-3.5 shrink-0 opacity-75" />
                        <span className="font-mono text-[11px] truncate">
                          {file.path}
                        </span>
                      </span>
                      <span className="font-mono text-[10px] opacity-65 tabular-nums shrink-0">
                        {file.lineCount}
                      </span>
                    </button>
                  );
                })}
              </nav>
            )}

            <div className="flex-1 min-w-0 min-h-0 overflow-auto flex flex-col">
              {isEditingSource && project && activeFile && onUpdateProjectFile ? (
                <textarea
                  value={displayedContent}
                  onChange={(e) =>
                    onUpdateProjectFile(project.id, activeFile.path, e.target.value)
                  }
                  spellCheck={false}
                  aria-label={`Edit ${activeFile.path}`}
                  className="flex-1 w-full h-full min-h-[300px] p-4 sm:p-6 bg-transparent text-[13px] leading-relaxed font-mono text-foreground focus:outline-none resize-none"
                />
              ) : (
                <pre className="p-4 sm:p-6 text-[13px] leading-relaxed font-mono text-foreground/90 whitespace-pre overflow-x-auto">
                  <code>{displayedContent}</code>
                </pre>
              )}
            </div>
          </div>
        )}
      </aside>

      {/* Expandable Full-Screen Live Preview Overlay */}
      {isFullscreen && canPreview && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Full-screen preview: ${project ? project.title : artifact.title}`}
          className="fixed inset-0 z-[60] bg-background text-foreground flex flex-col"
        >
          <div className="h-[58px] px-4 sm:px-6 border-b border-[var(--glass-border)] flex items-center justify-between gap-3 liquid-glass shrink-0">
            <div className="min-w-0">
              <h2 className="font-display text-xl tracking-tight text-foreground truncate">
                {project ? project.title : artifact.title}
              </h2>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {exportableProject && (
                <button
                  type="button"
                  onClick={handleDownloadZip}
                  disabled={downloadingZip}
                  className="min-h-[38px] px-4 rounded-full liquid-glass-subtle hover:bg-foreground/10 text-foreground text-xs font-semibold flex items-center gap-1.5 transition-colors whitespace-nowrap"
                >
                  {downloadedZip ? (
                    <Check className="w-3.5 h-3.5" />
                  ) : (
                    <Archive className="w-3.5 h-3.5" />
                  )}
                  <span>{downloadedZip ? 'Project Saved' : 'Download Full Project'}</span>
                </button>
              )}

              {externalPreviewHref && (
                <a
                  href={externalPreviewHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="min-h-[38px] px-3.5 rounded-full liquid-glass-subtle hover:bg-foreground/10 text-foreground text-xs font-semibold flex items-center gap-1.5 transition-colors whitespace-nowrap"
                >
                  <ExternalTab className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">
                    {publishedLink ? 'Open Live Link' : 'Open in Tab'}
                  </span>
                </a>
              )}

              <button
                ref={fullscreenCloseBtnRef}
                type="button"
                onClick={() => setIsFullscreen(false)}
                className="min-h-[38px] px-4 rounded-full bg-foreground text-background hover:bg-foreground/90 text-xs font-semibold flex items-center gap-1.5 transition-colors whitespace-nowrap"
              >
                <Minimize2 className="w-3.5 h-3.5" />
                <span>Exit Full Screen</span>
              </button>
            </div>
          </div>

          {renderViewportControls()}
          {renderPreviewFrame('fullscreen')}
        </div>
      )}
    </>
  );
};
