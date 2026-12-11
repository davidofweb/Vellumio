import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Archive,
  ArrowRight,
  ArrowUp,
  Boxes,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Database,
  Download,
  ExternalTab,
  FileCode,
  Globe,
  KeyRound,
  Layers,
  Link2,
  Loader2,
  Monitor,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Server,
  Smartphone,
  Square,
  Tablet,
  Terminal,
} from './RareIcons';
import {
  ChatMessage,
  Conversation,
  FullStackBackend,
  FullStackDatabase,
  FullStackFrontend,
  FullStackSpec,
  ManagerTab,
  ModelOption,
  ProjectFile,
  ProjectLayer,
  WebsiteProject,
} from '../types';
import {
  BACKEND_STACK_OPTIONS,
  DATABASE_STACK_OPTIONS,
  FRONTEND_STACK_OPTIONS,
  FULLSTACK_BLUEPRINTS,
} from '../utils/fullstackBlueprints';
import { extractWebsiteProjectFromText } from '../utils/artifacts';
import { bundleWebsiteProjectForPreview } from '../utils/websiteBundler';
import { downloadWebsiteProjectZip } from '../utils/websiteZip';
import {
  fastContentHash,
  getCachedPreviewLink,
  publishWebsitePreviewLink,
  PublishedPreviewLink,
} from '../utils/previewLink';
import { MarkdownRenderer } from './MarkdownRenderer';

export interface BuildProjectEntry {
  conversation: Conversation;
  project: WebsiteProject | null;
  isStreaming: boolean;
  latestAssistantMsg?: ChatMessage;
}

interface FullStackBuilderViewProps {
  hasActiveConnection: boolean;
  isGuestMode: boolean;
  guestPassBlockedReason: string | null;
  models: ModelOption[];
  selectedModel: string;
  isSyncingModels: boolean;
  onOpenModelsManager: (tab: ManagerTab) => void;
  isOnline: boolean;
  buildEntries: BuildProjectEntry[];
  activeBuildConversation: Conversation | null;
  activeBuildProject: WebsiteProject | null;
  activeBuildIsStreaming: boolean;
  liveThinkingSec: number;
  isCreatingNewBuild: boolean;
  onStartNewBuildForm: () => void;
  onSelectBuildConversation: (convId: string) => void;
  onGenerateFullStackApp: (spec: FullStackSpec) => void;
  onSendFollowUp: (convId: string, prompt: string) => void;
  onStopBuild: (convId: string) => void;
  onRetryBuild: (convId: string, assistantMsgIndex: number) => void;
  onOpenConversationInChat: (convId: string) => void;
  hasLocalEdits: (projectId: string) => boolean;
  onUpdateProjectFile: (projectId: string, filePath: string, content: string) => void;
  onResetProjectEdits: (projectId: string) => void;
}

type StudioTab = 'architecture' | 'files' | 'preview';
type PreviewViewport = 'desktop' | 'tablet' | 'mobile';

const LAYER_ORDER: { id: ProjectLayer; label: string }[] = [
  { id: 'frontend', label: 'Frontend' },
  { id: 'backend', label: 'Backend & API' },
  { id: 'database', label: 'Database' },
  { id: 'config', label: 'Config & Env' },
];

const VIEWPORT_WIDTHS: Record<PreviewViewport, string> = {
  desktop: '100%',
  tablet: '768px',
  mobile: '390px',
};

export const FullStackBuilderView: React.FC<FullStackBuilderViewProps> = ({
  hasActiveConnection,
  isGuestMode,
  guestPassBlockedReason,
  models,
  selectedModel,
  isSyncingModels,
  onOpenModelsManager,
  isOnline,
  buildEntries,
  activeBuildConversation,
  activeBuildProject,
  activeBuildIsStreaming,
  liveThinkingSec,
  isCreatingNewBuild,
  onStartNewBuildForm,
  onSelectBuildConversation,
  onGenerateFullStackApp,
  onSendFollowUp,
  onStopBuild,
  onRetryBuild,
  onOpenConversationInChat,
  hasLocalEdits,
  onUpdateProjectFile,
  onResetProjectEdits,
}) => {
  const [promptInput, setPromptInput] = useState('');
  const [frontend, setFrontend] = useState<FullStackFrontend>('react-vite');
  const [backend, setBackend] = useState<FullStackBackend>('express-ts');
  const [database, setDatabase] = useState<FullStackDatabase>('postgres-drizzle');
  const [includeAuth, setIncludeAuth] = useState(true);
  const [includeSeedData, setIncludeSeedData] = useState(true);
  const [includeDocker, setIncludeDocker] = useState(false);

  const [studioTab, setStudioTab] = useState<StudioTab>('architecture');
  const [selectedFilePath, setSelectedFilePath] = useState<string>('');
  const [isEditingFile, setIsEditingFile] = useState(false);
  const [copiedFile, setCopiedFile] = useState(false);
  const [followUpInput, setFollowUpInput] = useState('');
  const [showThinking, setShowThinking] = useState(false);
  const [viewport, setViewport] = useState<PreviewViewport>('desktop');
  const [previewNonce, setPreviewNonce] = useState(0);
  const [downloadingZip, setDownloadingZip] = useState(false);
  const [downloadedZip, setDownloadedZip] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [publishedLink, setPublishedLink] = useState<PublishedPreviewLink | null>(null);
  const [publishingLink, setPublishingLink] = useState(false);

  const latestAssistantInfo = useMemo(() => {
    if (!activeBuildConversation) return null;
    for (let i = activeBuildConversation.messages.length - 1; i >= 0; i -= 1) {
      if (activeBuildConversation.messages[i].role === 'assistant') {
        return { msg: activeBuildConversation.messages[i], index: i };
      }
    }
    return null;
  }, [activeBuildConversation]);

  // Parse files live while streaming so the user watches each layer materialize in real time
  const liveStreamingProject = useMemo(() => {
    if (!activeBuildIsStreaming || !latestAssistantInfo?.msg.content) return null;
    return extractWebsiteProjectFromText(
      latestAssistantInfo.msg.id,
      latestAssistantInfo.msg.content
    );
  }, [activeBuildIsStreaming, latestAssistantInfo?.msg.id, latestAssistantInfo?.msg.content]);

  const effectiveProject = activeBuildProject || liveStreamingProject;

  // Keep selected file valid when switching projects
  useEffect(() => {
    if (!effectiveProject || effectiveProject.files.length === 0) {
      setSelectedFilePath('');
      setIsEditingFile(false);
      return;
    }
    setSelectedFilePath((prev) => {
      if (prev && effectiveProject.files.some((f) => f.path === prev)) return prev;
      return (
        effectiveProject.files.find((f) => f.layer === 'backend')?.path ||
        effectiveProject.entryHtmlPath ||
        effectiveProject.files[0].path
      );
    });
    setIsEditingFile(false);
  }, [effectiveProject?.id]);

  const activeFile: ProjectFile | null = useMemo(() => {
    if (!effectiveProject) return null;
    return (
      effectiveProject.files.find((f) => f.path === selectedFilePath) ||
      effectiveProject.files[0] ||
      null
    );
  }, [effectiveProject, selectedFilePath]);

  const filesByLayer = useMemo(() => {
    const groups: Record<ProjectLayer, ProjectFile[]> = {
      frontend: [],
      backend: [],
      database: [],
      config: [],
    };
    if (!effectiveProject) return groups;
    for (const file of effectiveProject.files) {
      groups[file.layer || 'frontend'].push(file);
    }
    return groups;
  }, [effectiveProject]);

  const totalLines = useMemo(() => {
    if (!effectiveProject) return 0;
    return effectiveProject.files.reduce((sum, f) => sum + f.lineCount, 0);
  }, [effectiveProject]);

  const bundleResult = useMemo(() => {
    if (!effectiveProject || !effectiveProject.previewable || activeBuildIsStreaming) return null;
    return bundleWebsiteProjectForPreview(effectiveProject);
  }, [effectiveProject, activeBuildIsStreaming]);

  const previewHtml = bundleResult?.html || '';
  const previewHash = useMemo(
    () => (previewHtml ? fastContentHash(previewHtml) : 'empty'),
    [previewHtml]
  );

  useEffect(() => {
    if (!previewHtml || !effectiveProject || bundleResult?.error || activeBuildIsStreaming) {
      setPublishedLink(null);
      return;
    }
    const cached = getCachedPreviewLink(effectiveProject.id, previewHtml);
    if (cached) {
      setPublishedLink(cached);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      setPublishingLink(true);
      publishWebsitePreviewLink({
        projectKey: effectiveProject.id,
        title: effectiveProject.title,
        slug: effectiveProject.slug,
        html: previewHtml,
      })
        .then((res) => {
          if (!cancelled) setPublishedLink(res);
        })
        .catch(() => {
          // Ignore when offline
        })
        .finally(() => {
          if (!cancelled) setPublishingLink(false);
        });
    }, 320);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    previewHtml,
    effectiveProject?.id,
    effectiveProject?.title,
    effectiveProject?.slug,
    bundleResult?.error,
    activeBuildIsStreaming,
  ]);

  const activeModelLabel =
    models.find((m) => m.id === selectedModel)?.label || selectedModel || 'No model';

  const canBuild =
    hasActiveConnection &&
    !guestPassBlockedReason &&
    Boolean(selectedModel) &&
    Boolean(promptInput.trim());

  const handleSubmitSpec = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canBuild) return;
    onGenerateFullStackApp({
      prompt: promptInput.trim(),
      frontend,
      backend,
      database,
      includeAuth,
      includeSeedData,
      includeDocker,
    });
  };

  const handleLoadBlueprint = (bp: (typeof FULLSTACK_BLUEPRINTS)[number]) => {
    setPromptInput(bp.prompt);
    setFrontend(bp.frontend);
    setBackend(bp.backend);
    setDatabase(bp.database);
    setIncludeAuth(bp.includeAuth);
    setIncludeSeedData(bp.includeSeedData);
    setIncludeDocker(bp.includeDocker);
  };

  const handleSendRevision = (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeBuildConversation || !followUpInput.trim() || activeBuildIsStreaming) return;
    onSendFollowUp(activeBuildConversation.id, followUpInput.trim());
    setFollowUpInput('');
  };

  const handleDownloadZip = async () => {
    if (!effectiveProject || downloadingZip) return;
    setDownloadingZip(true);
    try {
      await downloadWebsiteProjectZip(effectiveProject);
      setDownloadedZip(true);
      window.setTimeout(() => setDownloadedZip(false), 2200);
    } finally {
      setDownloadingZip(false);
    }
  };

  const handleCopyActiveFile = async () => {
    if (!activeFile) return;
    await navigator.clipboard.writeText(activeFile.content);
    setCopiedFile(true);
    window.setTimeout(() => setCopiedFile(false), 1800);
  };

  const handleDownloadSingleFile = () => {
    if (!activeFile) return;
    const blob = new Blob([activeFile.content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = activeFile.name;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const handleCopyPreviewLink = async () => {
    if (!publishedLink?.fullUrl) return;
    await navigator.clipboard.writeText(publishedLink.fullUrl);
    setCopiedLink(true);
    window.setTimeout(() => setCopiedLink(false), 1800);
  };

  const showNewBuilderForm = isCreatingNewBuild || !activeBuildConversation;

  return (
    <div className="flex-1 min-h-0 flex flex-col bg-transparent text-foreground overflow-hidden">
      {/* Studio Sub-Toolbar: Project Switcher + Model Context + New Build */}
      <div className="px-4 sm:px-6 py-2.5 border-b border-[var(--glass-border)] liquid-glass-subtle flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <Boxes className="w-4 h-4 text-foreground shrink-0" />
          <span className="font-mono text-xs font-semibold text-foreground whitespace-nowrap shrink-0">
            Full-Stack Build
          </span>

          {buildEntries.length > 0 && (
            <>
              <span aria-hidden="true" className="text-muted-foreground">
                ·
              </span>
              <select
                aria-label="Select full-stack build"
                value={showNewBuilderForm ? '__new__' : activeBuildConversation?.id || ''}
                onChange={(e) => {
                  if (e.target.value === '__new__') {
                    onStartNewBuildForm();
                  } else if (e.target.value) {
                    onSelectBuildConversation(e.target.value);
                  }
                }}
                className="min-h-[34px] max-w-[240px] px-3 rounded-xl liquid-glass-subtle font-mono text-xs text-foreground focus:outline-none focus:border-foreground/40 truncate"
              >
                <option value="__new__">+ New full-stack build</option>
                {buildEntries.map((entry) => (
                  <option key={entry.conversation.id} value={entry.conversation.id}>
                    {entry.project?.title || entry.conversation.title}
                    {entry.isStreaming ? ' (Building...)' : ''}
                  </option>
                ))}
              </select>
            </>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() =>
              onOpenModelsManager(
                !hasActiveConnection ? (isGuestMode ? 'shares' : 'keys') : 'models'
              )
            }
            className="min-h-[34px] px-3.5 rounded-full liquid-glass-subtle hover:bg-foreground/10 font-mono text-[11px] text-muted-foreground hover:text-foreground transition-colors whitespace-nowrap shrink-0"
          >
            {isSyncingModels
              ? 'Syncing models...'
              : hasActiveConnection
                ? activeModelLabel
                : 'Connect API Key'}
          </button>

          {!showNewBuilderForm && (
            <button
              type="button"
              onClick={onStartNewBuildForm}
              className="min-h-[34px] px-3.5 rounded-full bg-foreground hover:bg-foreground/90 text-background text-xs font-semibold flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 shadow-sm"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>New Build</span>
            </button>
          )}
        </div>
      </div>

      {/* Mode 1: New Full-Stack App Specification & Blueprint Studio */}
      {showNewBuilderForm ? (
        <div className="flex-1 min-h-0 overflow-y-auto px-4 sm:px-8 py-6 sm:py-10">
          <div className="max-w-4xl mx-auto space-y-8 animate-optimus-in">
            <div className="space-y-3">
              <div className="flex items-center gap-3 text-xs font-mono text-muted-foreground">
                <span className="w-8 h-px bg-foreground/30 shrink-0" />
                <span>Full-Stack Studio</span>
                <span aria-hidden="true">·</span>
                <span>Frontend + API Routes + Database Schema</span>
              </div>
              <h1 className="text-[clamp(2rem,5vw,3.25rem)] font-display leading-[0.98] tracking-tight text-foreground balance-text">
                Architect and build full-stack apps in one workspace.
              </h1>
              <p className="text-sm sm:text-base text-muted-foreground max-w-2xl leading-relaxed">
                Choose your frontend, server runtime, and database layer, then describe the application. Vellum streams the complete multi-layer codebase with live frontend preview, route inspection, and downloadable project ZIP.
              </p>
            </div>

            {(!hasActiveConnection || !selectedModel || guestPassBlockedReason) && (
              <div className="p-4 rounded-2xl liquid-glass flex flex-wrap items-center justify-between gap-3">
                <div className="text-xs font-mono text-foreground">
                  {guestPassBlockedReason ||
                    (!hasActiveConnection
                      ? 'Save a Base API URL and personal key to generate full-stack builds.'
                      : 'Sync and select a model before starting a build.')}
                </div>
                <button
                  type="button"
                  onClick={() =>
                    onOpenModelsManager(
                      !hasActiveConnection ? (isGuestMode ? 'shares' : 'keys') : 'models'
                    )
                  }
                  className="min-h-[38px] px-4 rounded-full bg-foreground text-background text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0 shadow-sm"
                >
                  <KeyRound className="w-3.5 h-3.5" />
                  <span>{!hasActiveConnection ? 'Setup API Key' : 'Choose Model'}</span>
                </button>
              </div>
            )}

            <form
              onSubmit={handleSubmitSpec}
              className="rounded-[26px] liquid-glass-strong p-5 sm:p-6 space-y-6"
            >
              {/* Stack Configurator Rows */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div className="space-y-2">
                  <label className="block font-mono text-xs text-muted-foreground">
                    Frontend Layer
                  </label>
                  <div className="space-y-1.5">
                    {FRONTEND_STACK_OPTIONS.map((opt) => {
                      const active = frontend === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setFrontend(opt.id)}
                          className={`w-full min-h-[42px] px-3 py-2 rounded-xl text-left flex items-center justify-between gap-2 ${
                            active
                              ? 'liquid-glass-tab-active'
                              : 'liquid-glass-subtle text-foreground hover:border-foreground/30'
                          }`}
                        >
                          <span className="text-xs font-semibold whitespace-nowrap">
                            {opt.label}
                          </span>
                          <span
                            className={`font-mono text-[10px] truncate ${
                              active ? 'text-foreground/75' : 'text-muted-foreground'
                            }`}
                          >
                            {opt.detail}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="space-y-2">
                  <label className="block font-mono text-xs text-muted-foreground">
                    Backend &amp; API
                  </label>
                  <div className="space-y-1.5">
                    {BACKEND_STACK_OPTIONS.map((opt) => {
                      const active = backend === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setBackend(opt.id)}
                          className={`w-full min-h-[42px] px-3 py-2 rounded-xl text-left flex items-center justify-between gap-2 ${
                            active
                              ? 'liquid-glass-tab-active'
                              : 'liquid-glass-subtle text-foreground hover:border-foreground/30'
                          }`}
                        >
                          <span className="text-xs font-semibold whitespace-nowrap">
                            {opt.label}
                          </span>
                          <span
                            className={`font-mono text-[10px] truncate ${
                              active ? 'text-foreground/75' : 'text-muted-foreground'
                            }`}
                          >
                            {opt.detail}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="space-y-2">
                  <label className="block font-mono text-xs text-muted-foreground">
                    Database &amp; ORM
                  </label>
                  <div className="space-y-1.5">
                    {DATABASE_STACK_OPTIONS.map((opt) => {
                      const active = database === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setDatabase(opt.id)}
                          className={`w-full min-h-[42px] px-3 py-2 rounded-xl text-left flex items-center justify-between gap-2 ${
                            active
                              ? 'liquid-glass-tab-active'
                              : 'liquid-glass-subtle text-foreground hover:border-foreground/30'
                          }`}
                        >
                          <span className="text-xs font-semibold whitespace-nowrap">
                            {opt.label}
                          </span>
                          <span
                            className={`font-mono text-[10px] truncate ${
                              active ? 'text-foreground/75' : 'text-muted-foreground'
                            }`}
                          >
                            {opt.detail}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              {/* Included Capabilities */}
              <div className="flex flex-wrap items-center gap-2 pt-3 border-t border-[var(--glass-border)]">
                <span className="font-mono text-xs text-muted-foreground mr-1">
                  Include:
                </span>
                {[
                  {
                    label: 'Auth & Sessions',
                    checked: includeAuth,
                    toggle: () => setIncludeAuth((v) => !v),
                  },
                  {
                    label: 'Database Seed Data',
                    checked: includeSeedData,
                    toggle: () => setIncludeSeedData((v) => !v),
                  },
                  {
                    label: 'Docker & Compose',
                    checked: includeDocker,
                    toggle: () => setIncludeDocker((v) => !v),
                  },
                ].map((cap) => (
                  <button
                    key={cap.label}
                    type="button"
                    aria-pressed={cap.checked}
                    onClick={cap.toggle}
                    className={`min-h-[36px] px-3.5 rounded-full font-mono text-xs flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
                      cap.checked
                        ? 'liquid-glass-tab-active'
                        : 'liquid-glass-subtle text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    {cap.checked && <Check className="w-3 h-3 shrink-0" />}
                    <span>{cap.label}</span>
                  </button>
                ))}
              </div>

              {/* Prompt Input */}
              <div className="space-y-2">
                <label
                  htmlFor="vellum-fullstack-prompt"
                  className="block font-mono text-xs text-muted-foreground"
                >
                  Application Specification
                </label>
                <textarea
                  id="vellum-fullstack-prompt"
                  rows={4}
                  value={promptInput}
                  onChange={(e) => setPromptInput(e.target.value)}
                  placeholder="Describe your full-stack app: data models, API endpoints, user flows, and dashboard views..."
                  className="w-full p-3.5 rounded-2xl liquid-glass-subtle text-[16px] sm:text-sm leading-relaxed text-foreground placeholder:text-muted-foreground focus:outline-none focus:border-foreground/40 resize-y"
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                <div className="font-mono text-xs text-muted-foreground">
                  {isOnline
                    ? `Streams to ${activeModelLabel} · generates frontend, API, SQL schema & env`
                    : 'Offline — prompt queues automatically until reconnect'}
                </div>

                <button
                  type="submit"
                  disabled={!canBuild}
                  className="min-h-[44px] px-6 rounded-full bg-foreground hover:bg-foreground/90 text-background text-sm font-semibold flex items-center gap-2 disabled:opacity-35 transition-all whitespace-nowrap shrink-0 shadow-sm"
                >
                  <span>Generate Full-Stack App</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              </div>
            </form>

            {/* Starter Blueprints */}
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="font-display text-2xl tracking-tight text-foreground">
                  Starter Blueprints
                </h2>
                <span className="font-mono text-xs text-muted-foreground">
                  Click to load stack and prompt
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {FULLSTACK_BLUEPRINTS.map((bp, idx) => (
                  <button
                    key={bp.id}
                    type="button"
                    onClick={() => handleLoadBlueprint(bp)}
                    className="group p-4 sm:p-5 rounded-[22px] liquid-glass hover:border-foreground/35 text-left transition-all flex flex-col justify-between gap-3"
                  >
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                          {String(idx + 1).padStart(2, '0')}
                        </span>
                        <span className="font-mono text-[11px] text-muted-foreground truncate">
                          {bp.frontend} · {bp.backend} · {bp.database}
                        </span>
                      </div>
                      <div className="font-display text-xl leading-tight text-foreground group-hover:translate-x-0.5 transition-transform">
                        {bp.title}
                      </div>
                      <p className="text-xs text-muted-foreground leading-relaxed">
                        {bp.summary}
                      </p>
                    </div>
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>
      ) : (
        /* Mode 2: Active Full-Stack Project Workspace */
        <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
          {/* Project Header + Actions */}
          <div className="px-4 sm:px-6 py-3.5 border-b border-[var(--glass-border)] liquid-glass-subtle flex flex-wrap items-center justify-between gap-3 shrink-0">
            <div className="min-w-0 space-y-0.5">
              <div className="flex items-center gap-2.5 min-w-0">
                <h1 className="font-display text-2xl tracking-tight text-foreground truncate">
                  {effectiveProject?.title || activeBuildConversation.title}
                </h1>
                {activeBuildIsStreaming && (
                  <span className="inline-flex items-center gap-1.5 font-mono text-xs text-foreground shrink-0">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Building</span>
                    {liveThinkingSec > 0 && (
                      <span className="text-muted-foreground tabular-nums">
                        · {liveThinkingSec}s
                      </span>
                    )}
                  </span>
                )}
              </div>

              <div className="font-mono text-[11px] text-muted-foreground tabular-nums flex flex-wrap items-center gap-x-2 gap-y-0.5">
                {effectiveProject ? (
                  <>
                    <span>{effectiveProject.isFullStack ? 'Full-Stack App' : 'Web App'}</span>
                    <span aria-hidden="true">·</span>
                    <span>
                      {effectiveProject.files.length}{' '}
                      {effectiveProject.files.length === 1 ? 'file' : 'files'} · {totalLines} lines
                    </span>
                    {effectiveProject.stackLabels.length > 0 && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>{effectiveProject.stackLabels.join(' / ')}</span>
                      </>
                    )}
                  </>
                ) : (
                  <span>Preparing project files...</span>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {activeBuildIsStreaming ? (
                <button
                  type="button"
                  onClick={() => onStopBuild(activeBuildConversation.id)}
                  className="min-h-[38px] px-4 rounded-full bg-foreground text-background text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shadow-sm"
                >
                  <Square className="w-3 h-3 fill-current" />
                  <span>Stop Build</span>
                </button>
              ) : (
                <>
                  {effectiveProject && (
                    <button
                      type="button"
                      onClick={handleDownloadZip}
                      disabled={downloadingZip}
                      className="min-h-[38px] px-4 rounded-full bg-foreground hover:bg-foreground/90 text-background text-xs font-semibold flex items-center gap-1.5 transition-colors disabled:opacity-50 whitespace-nowrap shadow-sm"
                    >
                      {downloadedZip ? (
                        <Check className="w-3.5 h-3.5" />
                      ) : (
                        <Archive className="w-3.5 h-3.5" />
                      )}
                      <span>
                        {downloadingZip
                          ? 'Packing ZIP...'
                          : downloadedZip
                            ? 'ZIP Saved'
                            : 'Download Full-Stack ZIP'}
                      </span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => onOpenConversationInChat(activeBuildConversation.id)}
                    className="min-h-[38px] px-3.5 rounded-full liquid-glass-subtle hover:bg-foreground/10 text-xs font-semibold text-foreground whitespace-nowrap"
                  >
                    Open in Chat
                  </button>
                </>
              )}
            </div>
          </div>

          {/* Workspace Navigation Tabs: Architecture | Files & Code | Live Preview */}
          <div className="px-4 sm:px-6 py-2 border-b border-[var(--glass-border)] bg-transparent flex flex-wrap items-center justify-between gap-2 shrink-0">
            <div role="tablist" aria-label="Full-stack studio view" className="inline-flex items-center gap-1 p-1 rounded-full liquid-glass-tab-track overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
              {(
                [
                  { id: 'architecture', label: 'Architecture', icon: Layers },
                  {
                    id: 'files',
                    label: effectiveProject
                      ? `Files & Code (${effectiveProject.files.length})`
                      : 'Files & Code',
                    icon: FileCode,
                  },
                  { id: 'preview', label: 'Live Preview', icon: Globe },
                ] as const
              ).map((item) => {
                const Icon = item.icon;
                const active = studioTab === item.id;
                const disabled = item.id === 'preview' && (!effectiveProject?.previewable || activeBuildIsStreaming);
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    disabled={disabled}
                    onClick={() => setStudioTab(item.id)}
                    className={`min-h-[34px] px-3.5 rounded-full font-mono text-xs flex items-center gap-1.5 whitespace-nowrap shrink-0 disabled:opacity-40 ${
                      active
                        ? 'liquid-glass-tab-active'
                        : 'liquid-glass-tab'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5 shrink-0" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </div>

            {latestAssistantInfo?.msg.thinking && (
              <button
                type="button"
                onClick={() => setShowThinking((v) => !v)}
                className="min-h-[34px] px-3 rounded-full liquid-glass-subtle font-mono text-[11px] text-muted-foreground hover:text-foreground flex items-center gap-1 whitespace-nowrap shrink-0"
              >
                {showThinking ? (
                  <ChevronDown className="w-3.5 h-3.5" />
                ) : (
                  <ChevronRight className="w-3.5 h-3.5" />
                )}
                <span>Thought process</span>
              </button>
            )}
          </div>

          {/* Optional Collapsible Thought Drawer */}
          {showThinking && latestAssistantInfo?.msg.thinking && (
            <div className="mx-4 sm:mx-6 mt-2 px-4 py-3 rounded-2xl liquid-glass-subtle max-h-[180px] overflow-y-auto font-mono text-xs leading-relaxed text-muted-foreground whitespace-pre-wrap shrink-0">
              {latestAssistantInfo.msg.thinking}
            </div>
          )}

          {/* Error Banner if build failed */}
          {latestAssistantInfo?.msg.error && !activeBuildIsStreaming && (
            <div className="mx-4 sm:mx-6 mt-2 px-4 py-3 rounded-2xl border border-destructive/35 bg-destructive/10 backdrop-blur-md flex flex-wrap items-center justify-between gap-2 shrink-0">
              <div className="flex items-center gap-2 text-xs font-mono text-destructive min-w-0">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span className="truncate">{latestAssistantInfo.msg.error}</span>
              </div>
              <button
                type="button"
                onClick={() =>
                  onRetryBuild(activeBuildConversation.id, latestAssistantInfo.index)
                }
                className="min-h-[34px] px-3.5 rounded-full liquid-glass-subtle text-xs font-semibold text-foreground flex items-center gap-1.5 whitespace-nowrap"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Retry Build</span>
              </button>
            </div>
          )}

          {/* Tab Body */}
          <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
            {studioTab === 'architecture' && (
              <div className="flex-1 min-h-0 overflow-y-auto px-4 sm:px-6 py-6">
                <div className="max-w-5xl mx-auto space-y-8">
                  {!effectiveProject ? (
                    <div className="rounded-[24px] liquid-glass p-6 space-y-4">
                      {activeBuildIsStreaming ? (
                        <div className="space-y-3">
                          <div className="flex items-center gap-2 font-mono text-xs text-foreground">
                            <Loader2 className="w-4 h-4 animate-spin" />
                            <span>
                              Streaming full-stack architecture and files...
                            </span>
                            {typeof latestAssistantInfo?.msg.thinkingSeconds === 'number' &&
                              latestAssistantInfo.msg.thinkingSeconds > 0 &&
                              !latestAssistantInfo?.msg.content && (
                                <span className="text-muted-foreground tabular-nums">
                                  ({latestAssistantInfo.msg.thinkingSeconds}s)
                                </span>
                              )}
                          </div>
                          {!latestAssistantInfo?.msg.content &&
                            latestAssistantInfo?.msg.thinking && (
                              <div className="p-3.5 rounded-xl liquid-glass-subtle max-h-[200px] overflow-y-auto font-mono text-xs leading-relaxed text-muted-foreground whitespace-pre-wrap">
                                {latestAssistantInfo.msg.thinking}
                              </div>
                            )}
                          {latestAssistantInfo?.msg.content && (
                            <div className="pt-3 border-t border-[var(--glass-border)]">
                              <MarkdownRenderer
                                content={latestAssistantInfo.msg.content}
                                messageId={latestAssistantInfo.msg.id}
                              />
                            </div>
                          )}
                        </div>
                      ) : (
                        <div className="space-y-3">
                          <p className="font-display text-xl text-foreground">
                            No multi-file project blocks detected yet
                          </p>
                          <p className="text-xs text-muted-foreground">
                            You can open this conversation in Chat or ask a follow-up below requesting complete file blocks (`server.ts`, `src/App.tsx`, `src/db/schema.sql`).
                          </p>
                          {latestAssistantInfo?.msg.content && (
                            <div className="pt-3 border-t border-[var(--glass-border)]">
                              <MarkdownRenderer
                                content={latestAssistantInfo.msg.content}
                                messageId={latestAssistantInfo.msg.id}
                              />
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  ) : (
                    <>
                      {/* Layer Breakdown Grid */}
                      <section className="space-y-3">
                        <div className="flex items-center justify-between">
                          <h2 className="font-display text-2xl text-foreground">
                            Application Layers
                          </h2>
                          <span className="font-mono text-xs text-muted-foreground tabular-nums">
                            {effectiveProject.files.length} total files
                          </span>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                          {LAYER_ORDER.map((layerMeta) => {
                            const layerFiles = filesByLayer[layerMeta.id];
                            return (
                              <div
                                key={layerMeta.id}
                                className="rounded-2xl liquid-glass p-4 flex flex-col gap-3"
                              >
                                <div className="flex items-center justify-between gap-2 border-b border-[var(--glass-border)] pb-2.5">
                                  <span className="font-mono text-xs font-semibold text-foreground flex items-center gap-1.5">
                                    {layerMeta.id === 'frontend' && <Monitor className="w-3.5 h-3.5" />}
                                    {layerMeta.id === 'backend' && <Server className="w-3.5 h-3.5" />}
                                    {layerMeta.id === 'database' && <Database className="w-3.5 h-3.5" />}
                                    {layerMeta.id === 'config' && <Terminal className="w-3.5 h-3.5" />}
                                    <span>{layerMeta.label}</span>
                                  </span>
                                  <span className="font-mono text-xs text-muted-foreground tabular-nums">
                                    {layerFiles.length}
                                  </span>
                                </div>

                                {layerFiles.length === 0 ? (
                                  <p className="font-mono text-[11px] text-muted-foreground">
                                    No files in this layer
                                  </p>
                                ) : (
                                  <div className="space-y-1">
                                    {layerFiles.map((file) => (
                                      <button
                                        key={file.path}
                                        type="button"
                                        onClick={() => {
                                          setSelectedFilePath(file.path);
                                          setStudioTab('files');
                                        }}
                                        className="w-full min-h-[32px] px-2.5 py-1 rounded-lg text-left hover:bg-foreground/[0.06] flex items-center justify-between gap-2 transition-colors"
                                      >
                                        <span className="font-mono text-[11px] text-foreground truncate">
                                          {file.path}
                                        </span>
                                        <span className="font-mono text-[10px] text-muted-foreground tabular-nums shrink-0">
                                          {file.lineCount}L
                                        </span>
                                      </button>
                                    ))}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </section>

                      {/* API Endpoints & Database Models */}
                      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                        <section className="space-y-3">
                          <h2 className="font-display text-2xl text-foreground">
                            API Endpoints
                          </h2>
                          <div className="rounded-2xl liquid-glass overflow-hidden">
                            {!effectiveProject.apiRoutes ||
                            effectiveProject.apiRoutes.length === 0 ? (
                              <div className="p-4 text-xs font-mono text-muted-foreground">
                                No Express, Hono, Next.js, or FastAPI routes detected yet.
                              </div>
                            ) : (
                              <div className="divide-y divide-[var(--glass-border)]">
                                {effectiveProject.apiRoutes.map((route) => (
                                  <button
                                    key={`${route.method}:${route.path}`}
                                    type="button"
                                    onClick={() => {
                                      setSelectedFilePath(route.sourceFile);
                                      setStudioTab('files');
                                    }}
                                    className="w-full min-h-[40px] px-4 py-2 text-left hover:bg-foreground/[0.04] flex items-center justify-between gap-3 transition-colors"
                                  >
                                    <span className="min-w-0 flex items-center gap-3 font-mono text-xs">
                                      <span className="w-14 font-semibold text-foreground shrink-0">
                                        {route.method}
                                      </span>
                                      <span className="text-foreground/90 truncate">
                                        {route.path}
                                      </span>
                                    </span>
                                    <span className="font-mono text-[11px] text-muted-foreground truncate shrink-0 max-w-[140px]">
                                      {route.sourceFile}
                                    </span>
                                  </button>
                                ))}
                              </div>
                            )}
                          </div>
                        </section>

                        <section className="space-y-3">
                          <h2 className="font-display text-2xl text-foreground">
                            Database Schema &amp; Environment
                          </h2>
                          <div className="rounded-2xl liquid-glass divide-y divide-[var(--glass-border)] overflow-hidden">
                            {!effectiveProject.dbModels ||
                            effectiveProject.dbModels.length === 0 ? (
                              <div className="p-4 text-xs font-mono text-muted-foreground">
                                No SQL tables, Drizzle tables, or Prisma models detected yet.
                              </div>
                            ) : (
                              effectiveProject.dbModels.map((model) => (
                                <button
                                  key={`${model.kind}:${model.name}`}
                                  type="button"
                                  onClick={() => {
                                    setSelectedFilePath(model.sourceFile);
                                    setStudioTab('files');
                                  }}
                                  className="w-full min-h-[40px] px-4 py-2 text-left hover:bg-foreground/[0.04] flex items-center justify-between gap-3 transition-colors"
                                >
                                  <span className="font-mono text-xs text-foreground truncate">
                                    {model.name}
                                  </span>
                                  <span className="font-mono text-[11px] text-muted-foreground shrink-0">
                                    {model.kind} · {model.sourceFile}
                                  </span>
                                </button>
                              ))
                            )}

                            {effectiveProject.envVars && effectiveProject.envVars.length > 0 && (
                              <div className="p-4 space-y-1.5 bg-foreground/[0.02]">
                                <div className="font-mono text-[11px] text-muted-foreground">
                                  Environment variables ({effectiveProject.envVars.length})
                                </div>
                                <div className="font-mono text-xs text-foreground break-words">
                                  {effectiveProject.envVars.join(' · ')}
                                </div>
                              </div>
                            )}
                          </div>
                        </section>
                      </div>
                    </>
                  )}
                </div>
              </div>
            )}

            {studioTab === 'files' && (
              <div className="flex-1 min-h-0 flex flex-col sm:flex-row overflow-hidden">
                {/* Layer-grouped File Explorer */}
                <nav
                  aria-label="Full-stack project files"
                  className="sm:w-[250px] shrink-0 border-b sm:border-b-0 sm:border-r border-[var(--glass-border)] liquid-glass-subtle overflow-y-auto max-h-[200px] sm:max-h-none p-2 space-y-2"
                >
                  {!effectiveProject ? (
                    <div className="p-3 font-mono text-xs text-muted-foreground">
                      Waiting for files...
                    </div>
                  ) : (
                    LAYER_ORDER.map((layerMeta) => {
                      const layerFiles = filesByLayer[layerMeta.id];
                      if (layerFiles.length === 0) return null;
                      return (
                        <div key={layerMeta.id} className="space-y-1">
                          <div className="px-2.5 py-1.5 font-mono text-[11px] font-semibold text-muted-foreground flex items-center justify-between">
                            <span>{layerMeta.label}</span>
                            <span className="tabular-nums">{layerFiles.length}</span>
                          </div>
                          <div className="space-y-1">
                            {layerFiles.map((file) => {
                              const selected = file.path === activeFile?.path;
                              return (
                                <button
                                  key={file.path}
                                  type="button"
                                  onClick={() => setSelectedFilePath(file.path)}
                                  className={`w-full min-h-[36px] px-3 py-1.5 rounded-xl text-left flex items-center justify-between gap-2 ${
                                    selected
                                      ? 'liquid-glass-tab-active'
                                      : 'liquid-glass-tab'
                                  }`}
                                >
                                  <span className="font-mono text-[11px] truncate">
                                    {file.path}
                                  </span>
                                  <span className="font-mono text-[10px] opacity-65 tabular-nums shrink-0">
                                    {file.lineCount}L
                                  </span>
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })
                  )}
                </nav>

                {/* Active File Code Viewer / Editor */}
                <div className="flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden bg-transparent">
                  {activeFile ? (
                    <>
                      <div className="px-4 py-2 border-b border-[var(--glass-border)] flex flex-wrap items-center justify-between gap-2 shrink-0 liquid-glass-subtle">
                        <div className="font-mono text-xs text-foreground truncate">
                          {activeFile.path}
                          <span className="text-muted-foreground">
                            {' '}
                            · {activeFile.layer || 'frontend'} · {activeFile.lineCount} lines
                          </span>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          {effectiveProject && !activeBuildIsStreaming && (
                            <button
                              type="button"
                              onClick={() => setIsEditingFile((v) => !v)}
                              className={`min-h-[32px] px-3 rounded-full font-mono text-[11px] flex items-center gap-1 whitespace-nowrap ${
                                isEditingFile
                                  ? 'liquid-glass-tab-active'
                                  : 'liquid-glass-subtle text-foreground hover:bg-foreground/10'
                              }`}
                            >
                              <Pencil className="w-3 h-3" />
                              <span>{isEditingFile ? 'Done Editing' : 'Edit'}</span>
                            </button>
                          )}

                          {effectiveProject && hasLocalEdits(effectiveProject.id) && (
                            <button
                              type="button"
                              onClick={() => onResetProjectEdits(effectiveProject.id)}
                              className="min-h-[32px] px-3 rounded-full liquid-glass-subtle hover:bg-foreground/10 font-mono text-[11px] text-foreground flex items-center gap-1 whitespace-nowrap"
                            >
                              <RotateCcw className="w-3 h-3" />
                              <span>Reset</span>
                            </button>
                          )}

                          <button
                            type="button"
                            onClick={handleCopyActiveFile}
                            className="min-h-[32px] px-3 rounded-full liquid-glass-subtle hover:bg-foreground/10 font-mono text-[11px] text-foreground flex items-center gap-1 whitespace-nowrap"
                          >
                            {copiedFile ? (
                              <Check className="w-3 h-3" />
                            ) : (
                              <Copy className="w-3 h-3" />
                            )}
                            <span>{copiedFile ? 'Copied' : 'Copy'}</span>
                          </button>

                          <button
                            type="button"
                            onClick={handleDownloadSingleFile}
                            title="Download active file"
                            className="min-h-[32px] min-w-[32px] rounded-full liquid-glass-subtle hover:bg-foreground/10 text-foreground flex items-center justify-center"
                          >
                            <Download className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>

                      <div className="flex-1 min-h-0 overflow-auto">
                        {isEditingFile && effectiveProject ? (
                          <textarea
                            value={activeFile.content}
                            onChange={(e) =>
                              onUpdateProjectFile(
                                effectiveProject.id,
                                activeFile.path,
                                e.target.value
                              )
                            }
                            spellCheck={false}
                            aria-label={`Edit ${activeFile.path}`}
                            className="w-full h-full min-h-[320px] p-4 sm:p-6 bg-transparent font-mono text-[13px] leading-relaxed text-foreground focus:outline-none resize-none"
                          />
                        ) : (
                          <pre className="p-4 sm:p-6 font-mono text-[13px] leading-relaxed text-foreground/90 whitespace-pre overflow-x-auto">
                            <code>{activeFile.content}</code>
                          </pre>
                        )}
                      </div>
                    </>
                  ) : (
                    <div className="p-6 font-mono text-xs text-muted-foreground">
                      Select a file to inspect its code.
                    </div>
                  )}
                </div>
              </div>
            )}

            {studioTab === 'preview' && effectiveProject?.previewable && (
              <div className="flex-1 min-h-0 flex flex-col overflow-hidden bg-transparent">
                <div className="px-4 py-2 border-b border-[var(--glass-border)] liquid-glass-subtle flex flex-wrap items-center justify-between gap-2 shrink-0">
                  <div role="tablist" aria-label="Preview viewport" className="flex items-center gap-1 p-1 rounded-xl liquid-glass-tab-track">
                    {(
                      [
                        { id: 'desktop', label: 'Desktop', icon: Monitor },
                        { id: 'tablet', label: 'Tablet', icon: Tablet },
                        { id: 'mobile', label: 'Mobile', icon: Smartphone },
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
                          className={`min-h-[32px] px-2.5 rounded-lg font-mono text-xs flex items-center gap-1.5 whitespace-nowrap ${
                            active
                              ? 'liquid-glass-tab-active'
                              : 'liquid-glass-tab'
                          }`}
                        >
                          <Icon className="w-3.5 h-3.5" />
                          <span className="hidden sm:inline">{item.label}</span>
                        </button>
                      );
                    })}
                  </div>

                  <div className="flex items-center gap-2 font-mono text-[11px] text-muted-foreground">
                    {effectiveProject.isFullStack && (
                      <span className="hidden md:inline">
                        Frontend UI active · /api/* routes bridged in preview sandbox
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() => setPreviewNonce((n) => n + 1)}
                      title="Reload preview"
                      className="min-h-[34px] min-w-[34px] rounded-full liquid-glass-subtle hover:bg-foreground/10 text-foreground flex items-center justify-center"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                    </button>
                    {publishedLink && (
                      <>
                        <button
                          type="button"
                          onClick={handleCopyPreviewLink}
                          className="min-h-[34px] px-3 rounded-full liquid-glass-subtle hover:bg-foreground/10 text-foreground flex items-center gap-1 whitespace-nowrap"
                        >
                          {copiedLink ? (
                            <Check className="w-3 h-3" />
                          ) : (
                            <Link2 className="w-3 h-3" />
                          )}
                          <span>{copiedLink ? 'Copied' : 'Copy Link'}</span>
                        </button>
                        <a
                          href={publishedLink.urlPath}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="min-h-[34px] px-3 rounded-full liquid-glass-subtle hover:bg-foreground/10 text-foreground flex items-center gap-1 whitespace-nowrap"
                        >
                          <ExternalTab className="w-3 h-3" />
                          <span>Open</span>
                        </a>
                      </>
                    )}
                    {!publishedLink && publishingLink && (
                      <span>Creating live link...</span>
                    )}
                  </div>
                </div>

                <div
                  className={`flex-1 min-h-0 overflow-auto flex justify-center ${
                    viewport === 'desktop' ? 'p-2 sm:p-3' : 'p-4 sm:p-6'
                  }`}
                >
                  <div
                    style={{ width: VIEWPORT_WIDTHS[viewport] }}
                    className={`max-w-full h-full bg-white rounded-2xl overflow-hidden transition-[width] duration-200 ${
                      viewport === 'desktop'
                        ? 'w-full border border-[var(--glass-border)] shadow-lg'
                        : 'border border-[var(--glass-border)] shadow-2xl shrink-0'
                    }`}
                  >
                    <iframe
                      key={`${effectiveProject.id}_${previewHash}_${previewNonce}`}
                      title={effectiveProject.title}
                      srcDoc={previewHtml}
                      sandbox="allow-scripts allow-forms allow-modals"
                      className="w-full h-full border-0 bg-white block"
                    />
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Bottom Iterate / Follow-Up Bar */}
          <form
            onSubmit={handleSendRevision}
            className="px-4 sm:px-6 py-3 pb-safe bg-transparent shrink-0"
          >
            <div className="max-w-4xl mx-auto flex items-center gap-2 rounded-full liquid-glass-strong px-4 py-1.5 focus-within:border-foreground/40 transition-colors">
              <input
                type="text"
                value={followUpInput}
                onChange={(e) => setFollowUpInput(e.target.value)}
                disabled={activeBuildIsStreaming || !hasActiveConnection || !selectedModel}
                placeholder={
                  activeBuildIsStreaming
                    ? 'Building full-stack app...'
                    : 'Request a change across frontend, API routes, or database schema...'
                }
                className="flex-1 min-h-[40px] bg-transparent text-[16px] sm:text-sm text-foreground placeholder:text-muted-foreground focus:outline-none disabled:opacity-50"
              />
              <button
                type="submit"
                disabled={
                  activeBuildIsStreaming ||
                  !followUpInput.trim() ||
                  !hasActiveConnection ||
                  !selectedModel
                }
                aria-label="Send revision"
                className="min-h-[38px] px-4 rounded-full bg-foreground hover:bg-foreground/90 text-background text-xs font-semibold flex items-center gap-1.5 disabled:opacity-25 transition-all shrink-0 whitespace-nowrap shadow-sm"
              >
                <ArrowUp className="w-3.5 h-3.5" />
                <span>Update App</span>
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
