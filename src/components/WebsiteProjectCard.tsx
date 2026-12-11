import React, { useEffect, useMemo, useState } from 'react';
import { Archive, Boxes, Check, Copy, ExternalTab, FileCode, Globe, Link2 } from './RareIcons';
import { WebsiteProject } from '../types';
import { bundleWebsiteProjectForPreview } from '../utils/websiteBundler';
import { downloadWebsiteProjectZip } from '../utils/websiteZip';
import {
  getCachedPreviewLink,
  publishWebsitePreviewLink,
  PublishedPreviewLink,
} from '../utils/previewLink';

interface WebsiteProjectCardProps {
  project: WebsiteProject;
  onOpenPreview: (project: WebsiteProject, initialTab?: 'preview' | 'code', filePath?: string) => void;
  onOpenBuildStudio?: () => void;
}

export const WebsiteProjectCard: React.FC<WebsiteProjectCardProps> = ({
  project,
  onOpenPreview,
  onOpenBuildStudio,
}) => {
  const [downloadingZip, setDownloadingZip] = useState(false);
  const [downloadedZip, setDownloadedZip] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);

  const totalLines = useMemo(
    () => project.files.reduce((sum, f) => sum + f.lineCount, 0),
    [project.files]
  );

  const bundle = useMemo(
    () => (project.previewable ? bundleWebsiteProjectForPreview(project) : null),
    [project]
  );

  const [publishedLink, setPublishedLink] = useState<PublishedPreviewLink | null>(() =>
    bundle?.html ? getCachedPreviewLink(project.id, bundle.html) : null
  );
  const [publishingLink, setPublishingLink] = useState(false);
  const [tabPreviewUrl, setTabPreviewUrl] = useState<string>('');

  useEffect(() => {
    if (!bundle?.html) {
      setTabPreviewUrl('');
      return;
    }
    const blob = new Blob([bundle.html], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    setTabPreviewUrl(url);
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [bundle?.html]);

  useEffect(() => {
    if (!bundle?.html || bundle.error) return;
    let cancelled = false;
    const cached = getCachedPreviewLink(project.id, bundle.html);
    if (cached) {
      setPublishedLink(cached);
      return;
    }

    setPublishingLink(true);
    publishWebsitePreviewLink({
      projectKey: project.id,
      title: project.title,
      slug: project.slug,
      html: bundle.html,
    })
      .then((res) => {
        if (!cancelled) setPublishedLink(res);
      })
      .catch(() => {
        // Fallback to local Blob link if offline or unavailable
      })
      .finally(() => {
        if (!cancelled) setPublishingLink(false);
      });

    return () => {
      cancelled = true;
    };
  }, [project.id, project.title, project.slug, bundle?.html, bundle?.error]);

  const handleDownloadZip = async () => {
    if (downloadingZip) return;
    setDownloadingZip(true);
    try {
      await downloadWebsiteProjectZip(project);
      setDownloadedZip(true);
      window.setTimeout(() => setDownloadedZip(false), 2200);
    } finally {
      setDownloadingZip(false);
    }
  };

  const handleCopyPreviewLink = async () => {
    if (!publishedLink?.fullUrl) return;
    await navigator.clipboard.writeText(publishedLink.fullUrl);
    setCopiedLink(true);
    window.setTimeout(() => setCopiedLink(false), 1800);
  };

  const previewFiles = project.files.slice(0, 4);
  const remainingCount = Math.max(0, project.files.length - previewFiles.length);
  const openHref = publishedLink?.urlPath || tabPreviewUrl;

  return (
    <div className="rounded-[24px] liquid-glass text-card-foreground overflow-hidden">
      {/* Header row */}
      <div className="px-4 sm:px-5 py-4 border-b border-[var(--glass-border)] flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl liquid-glass-subtle flex items-center justify-center shrink-0 text-foreground">
            {project.isFullStack ? <Boxes className="w-4 h-4" /> : <Globe className="w-4 h-4" />}
          </div>
          <div className="min-w-0">
            <div className="font-display text-lg leading-tight text-foreground truncate">
              {project.title}
            </div>
            <div className="font-mono text-[11px] text-muted-foreground tabular-nums mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5">
              {project.isFullStack && (
                <>
                  <span className="text-foreground font-semibold">Full-Stack</span>
                  <span aria-hidden="true">·</span>
                </>
              )}
              <span>
                {project.files.length} {project.files.length === 1 ? 'file' : 'files'} ·{' '}
                {totalLines} lines
              </span>
              {project.stackLabels.length > 0 && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{project.stackLabels.join(' / ')}</span>
                </>
              )}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {project.previewable && (
            <button
              type="button"
              onClick={() => onOpenPreview(project, 'preview')}
              className="min-h-[38px] px-4 rounded-full bg-foreground hover:bg-foreground/90 text-background text-xs font-semibold flex items-center gap-1.5 transition-colors whitespace-nowrap"
            >
              <Globe className="w-3.5 h-3.5" />
              <span>Live Preview</span>
            </button>
          )}

          {onOpenBuildStudio && (
            <button
              type="button"
              onClick={onOpenBuildStudio}
              className="min-h-[38px] px-3.5 rounded-full liquid-glass-subtle hover:bg-foreground/10 text-foreground text-xs font-semibold flex items-center gap-1.5 transition-colors whitespace-nowrap"
            >
              <Boxes className="w-3.5 h-3.5" />
              <span>Build Studio</span>
            </button>
          )}

          <button
            type="button"
            onClick={handleDownloadZip}
            disabled={downloadingZip}
            className="min-h-[38px] px-4 rounded-full liquid-glass-subtle hover:bg-foreground/10 text-foreground text-xs font-semibold flex items-center gap-1.5 transition-colors disabled:opacity-50 whitespace-nowrap"
          >
            {downloadedZip ? (
              <Check className="w-3.5 h-3.5 text-foreground" />
            ) : (
              <Archive className="w-3.5 h-3.5" />
            )}
            <span>
              {downloadingZip ? 'Packing ZIP...' : downloadedZip ? 'ZIP Saved' : 'Download ZIP'}
            </span>
          </button>

          {openHref && (
            <a
              href={openHref}
              target="_blank"
              rel="noopener noreferrer"
              title={publishedLink ? 'Open instant hosted preview link' : 'Open preview in new browser tab'}
              className="min-h-[38px] min-w-[38px] px-2.5 rounded-full liquid-glass-subtle hover:bg-foreground/10 text-muted-foreground hover:text-foreground flex items-center justify-center transition-colors"
            >
              <ExternalTab className="w-3.5 h-3.5" />
            </a>
          )}
        </div>
      </div>

      {/* Instant Hosted Preview Link Bar */}
      {project.previewable && (publishedLink || publishingLink) && (
        <div className="px-4 sm:px-5 py-2 border-b border-[var(--glass-border)] bg-foreground/[0.02] flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0 flex items-center gap-2 font-mono text-[11px] text-muted-foreground">
            <Link2 className="w-3.5 h-3.5 text-foreground shrink-0" />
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
              <span>Creating instant preview link...</span>
            )}
          </div>
          {publishedLink && (
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={handleCopyPreviewLink}
                className="min-h-[28px] px-2.5 rounded-full liquid-glass-subtle hover:bg-foreground/10 font-mono text-[11px] text-foreground flex items-center gap-1.5 transition-colors whitespace-nowrap"
              >
                {copiedLink ? (
                  <Check className="w-3 h-3 text-foreground" />
                ) : (
                  <Copy className="w-3 h-3" />
                )}
                <span>{copiedLink ? 'Link Copied' : 'Copy Link'}</span>
              </button>
              <a
                href={publishedLink.urlPath}
                target="_blank"
                rel="noopener noreferrer"
                className="min-h-[28px] px-2.5 rounded-full liquid-glass-subtle hover:bg-foreground/10 font-mono text-[11px] text-foreground flex items-center gap-1.5 transition-colors whitespace-nowrap"
              >
                <ExternalTab className="w-3 h-3" />
                <span>Open Link</span>
              </a>
            </div>
          )}
        </div>
      )}

      {/* Compact file roster */}
      <div className="px-4 sm:px-5 py-2.5 flex flex-wrap items-center gap-1.5">
        {previewFiles.map((file) => (
          <button
            key={file.path}
            type="button"
            onClick={() => onOpenPreview(project, 'code', file.path)}
            className="min-h-[30px] px-2.5 rounded-lg liquid-glass-subtle hover:border-foreground/30 font-mono text-[11px] text-foreground/85 hover:text-foreground flex items-center gap-1.5 transition-colors"
          >
            <FileCode className="w-3 h-3 text-muted-foreground shrink-0" />
            <span className="truncate max-w-[180px]">{file.path}</span>
          </button>
        ))}
        {remainingCount > 0 && (
          <button
            type="button"
            onClick={() => onOpenPreview(project, 'code')}
            className="min-h-[30px] px-2.5 font-mono text-[11px] text-muted-foreground hover:text-foreground transition-colors"
          >
            +{remainingCount} more
          </button>
        )}
      </div>
    </div>
  );
};
