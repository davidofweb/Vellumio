import React, { useEffect, useState } from 'react';
import {
  ArrowDownToLine,
  ArrowUpRight,
  Boxes,
  Check,
  Clock,
  Cloud,
  Copy,
  Download,
  KeyRound,
  Link2,
  Loader2,
  Moon,
  Pause,
  Play,
  Plus,
  Search,
  Server,
  ShieldOff,
  Sun,
  Trash2,
  User as UserIcon,
  WifiOff,
  X,
} from './RareIcons';
import type { User as FirebaseUser } from 'firebase/auth';
import {
  AgentRole,
  BackgroundTaskMode,
  Conversation,
  InboundAgentTask,
  ManagerTab,
  OfflineOutboxItem,
  SavedUserKey,
  SharedKeyLinkSummary,
  WorkerConnectionConfig,
  WorkerHealthStatus,
} from '../types';
import type { BuildProjectEntry } from './FullStackBuilderView';
import { getActiveWorkerOrigin } from '../utils/workerConfig';

export interface ScheduleTaskPayload {
  prompt: string;
  mode: BackgroundTaskMode;
  delayMinutes?: number;
  intervalMinutes?: number;
  maxRuns?: number | null;
}

interface SidebarProps {
  isOpen: boolean;
  onClose: () => void;
  workspaceId: string;
  activeKey: SavedUserKey | null;
  onOpenKeyManager: (tab: ManagerTab) => void;
  isGuestMode?: boolean;
  guestShareId?: string;
  guestSharePass?: SharedKeyLinkSummary | null;
  sharedLinksCount?: number;
  conversations: Conversation[];
  activeId: string;
  onSelectConversation: (id: string) => void;
  onNewChat: () => void;
  onDeleteConversation: (id: string) => void;
  roles: AgentRole[];
  selectedRoleId: string;
  onSelectRole: (roleId: string) => void;
  onCreateRole: (role: Omit<AgentRole, 'id'>) => void;
  onDeleteRole: (roleId: string) => void;
  inboxTasks: InboundAgentTask[];
  offlineOutbox: OfflineOutboxItem[];
  isOnline: boolean;
  onOpenInboxTaskInChat: (task: InboundAgentTask) => void;
  onDeleteInboxTask: (id: string) => void;
  onScheduleTask: (payload: ScheduleTaskPayload) => Promise<void>;
  onPauseTask: (id: string) => Promise<void>;
  onResumeTask: (id: string) => Promise<void>;
  onRunTaskNow: (id: string) => Promise<void>;
  onWipeActiveTaskKeys: () => Promise<void>;
  onRemoveOutboxItem: (id: string) => void;
  darkMode: boolean;
  onToggleDarkMode: () => void;
  stickyScroll: boolean;
  onToggleStickyScroll: () => void;
  showInstallButton: boolean;
  onInstallApp: () => void;
  selectedModel: string;
  workerConfig?: WorkerConnectionConfig;
  workerHealth?: WorkerHealthStatus | null;
  buildEntries?: BuildProjectEntry[];
  activeBuildConversationId?: string;
  isBuildViewActive?: boolean;
  onStartNewBuild?: () => void;
  onSelectBuildEntry?: (convId: string) => void;
  authUser?: FirebaseUser | null;
  isSyncingCloud?: boolean;
  onOpenAuthModal?: () => void;
}

function formatCountdown(targetTs: number | null | undefined, nowTs: number): string {
  if (!targetTs) return '';
  const diffMs = targetTs - nowTs;
  if (diffMs <= 3000) return 'Due now';
  const totalSec = Math.ceil(diffMs / 1000);
  if (totalSec < 60) return `in ${totalSec}s`;
  const totalMin = Math.ceil(diffMs / 60000);
  if (totalMin < 60) return `in ${totalMin}m`;
  const hours = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  return mins > 0 ? `in ${hours}h ${mins}m` : `in ${hours}h`;
}

function formatCadenceLabel(task: InboundAgentTask): string {
  if (task.mode === 'queued') return 'Queued';
  if (task.mode === 'delayed') return 'Delayed';
  if (task.mode === 'recurring') {
    const mins = task.intervalMinutes || 60;
    if (mins % 60 === 0) {
      const hrs = mins / 60;
      return `Every ${hrs}h`;
    }
    return `Every ${mins}m`;
  }
  return 'Immediate';
}

export const Sidebar: React.FC<SidebarProps> = ({
  isOpen,
  onClose,
  workspaceId,
  activeKey,
  onOpenKeyManager,
  isGuestMode = false,
  guestShareId = '',
  guestSharePass = null,
  conversations,
  activeId,
  onSelectConversation,
  onNewChat,
  onDeleteConversation,
  roles,
  selectedRoleId,
  onSelectRole,
  onCreateRole,
  onDeleteRole,
  inboxTasks,
  offlineOutbox,
  isOnline,
  onOpenInboxTaskInChat,
  onDeleteInboxTask,
  onScheduleTask,
  onPauseTask,
  onResumeTask,
  onRunTaskNow,
  onWipeActiveTaskKeys,
  onRemoveOutboxItem,
  darkMode,
  onToggleDarkMode,
  stickyScroll,
  onToggleStickyScroll,
  showInstallButton,
  onInstallApp,
  selectedModel,
  workerConfig,
  workerHealth = null,
  buildEntries = [],
  activeBuildConversationId = '',
  isBuildViewActive = false,
  onStartNewBuild,
  onSelectBuildEntry,
  authUser = null,
  isSyncingCloud = false,
  onOpenAuthModal,
}) => {
  const [section, setSection] = useState<'chats' | 'build' | 'inbox' | 'roles'>('chats');
  const [query, setQuery] = useState('');
  const [addingRole, setAddingRole] = useState(false);
  const [roleName, setRoleName] = useState('');
  const [roleTagline, setRoleTagline] = useState('');
  const [roleInstructions, setRoleInstructions] = useState('');
  const [copiedCurl, setCopiedCurl] = useState(false);

  const [taskPrompt, setTaskPrompt] = useState('');
  const [taskMode, setTaskMode] = useState<BackgroundTaskMode>('immediate');
  const [delayMinutes, setDelayMinutes] = useState<number>(15);
  const [intervalMinutes, setIntervalMinutes] = useState<number>(60);
  const [maxRunsInput, setMaxRunsInput] = useState<string>('5');
  const [submittingTask, setSubmittingTask] = useState(false);
  const [taskActionError, setTaskActionError] = useState<string | null>(null);
  const [busyTaskIds, setBusyTaskIds] = useState<Record<string, boolean>>({});
  const [wipingKeys, setWipingKeys] = useState(false);
  const [nowTick, setNowTick] = useState(() => Date.now());

  useEffect(() => {
    if (section !== 'inbox') return;
    setNowTick(Date.now());
    const id = window.setInterval(() => setNowTick(Date.now()), 10000);
    return () => window.clearInterval(id);
  }, [section]);

  const filteredConversations = conversations.filter((c) => {
    if (!query.trim()) return true;
    const q = query.toLowerCase();
    return (
      c.title.toLowerCase().includes(q) ||
      c.messages.some((m) => m.content.toLowerCase().includes(q))
    );
  });

  const handleSaveRole = (e: React.FormEvent) => {
    e.preventDefault();
    if (!roleName.trim() || !roleInstructions.trim()) return;
    onCreateRole({
      name: roleName.trim(),
      tagline: roleTagline.trim() || 'Custom workspace role',
      instructions: roleInstructions.trim(),
      temperature: 0.4,
      isCustom: true,
    });
    setRoleName('');
    setRoleTagline('');
    setRoleInstructions('');
    setAddingRole(false);
  };

  const hasReadyConnection = isGuestMode
    ? Boolean(guestShareId) && (!guestSharePass || guestSharePass.effectiveStatus === 'active')
    : Boolean(activeKey);

  const handleCopyCurl = async () => {
    const origin =
      getActiveWorkerOrigin(workerConfig) ||
      (typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000');
    const modelArg = selectedModel || 'YOUR_SYNCED_MODEL_ID';
    const tokenHeader = workerConfig?.workerToken
      ? ` -H "x-vellum-worker-token: YOUR_WORKER_TOKEN"`
      : '';
    if (isGuestMode && guestShareId) {
      const cmd = `curl -X POST "${origin}/api/inbox?workspaceId=${workspaceId}" -H "Content-Type: application/json"${tokenHeader} -H "x-vellum-share-id: ${guestShareId}" -d '{"title":"Daily Brief","prompt":"Summarize three practical ways to speed up web page loads.","model":"${modelArg}","mode":"queued"}'`;
      await navigator.clipboard.writeText(cmd);
    } else {
      const baseArg = activeKey?.baseUrl || 'YOUR_BASE_API_URL';
      const cmd = `curl -X POST "${origin}/api/inbox?workspaceId=${workspaceId}" -H "Content-Type: application/json"${tokenHeader} -H "x-agentrouter-base-url: ${baseArg}" -H "Authorization: Bearer YOUR_API_KEY" -d '{"title":"Daily Brief","prompt":"Summarize three practical ways to speed up web page loads.","model":"${modelArg}","mode":"queued"}'`;
      await navigator.clipboard.writeText(cmd);
    }
    setCopiedCurl(true);
    setTimeout(() => setCopiedCurl(false), 1800);
  };

  const handleDispatchTask = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!taskPrompt.trim() || submittingTask || !hasReadyConnection || !selectedModel) return;
    setSubmittingTask(true);
    setTaskActionError(null);
    try {
      const parsedMaxRuns = Number(maxRunsInput.trim());
      const cleanMaxRuns =
        taskMode === 'recurring' && Number.isFinite(parsedMaxRuns) && parsedMaxRuns >= 1
          ? Math.min(500, Math.round(parsedMaxRuns))
          : null;

      await onScheduleTask({
        prompt: taskPrompt.trim(),
        mode: taskMode,
        ...(taskMode === 'delayed' ? { delayMinutes: Math.max(1, delayMinutes) } : {}),
        ...(taskMode === 'recurring'
          ? { intervalMinutes: Math.max(1, intervalMinutes), maxRuns: cleanMaxRuns }
          : {}),
      });
      setTaskPrompt('');
    } catch (err: unknown) {
      setTaskActionError(err instanceof Error ? err.message : 'Unable to schedule task.');
    } finally {
      setSubmittingTask(false);
    }
  };

  const runTaskRowAction = async (taskId: string, fn: () => Promise<void>) => {
    setBusyTaskIds((prev) => ({ ...prev, [taskId]: true }));
    setTaskActionError(null);
    try {
      await fn();
    } catch (err: unknown) {
      setTaskActionError(err instanceof Error ? err.message : 'Action failed.');
    } finally {
      setBusyTaskIds((prev) => {
        const next = { ...prev };
        delete next[taskId];
        return next;
      });
    }
  };

  const handleWipeAllKeys = async () => {
    if (wipingKeys) return;
    setWipingKeys(true);
    setTaskActionError(null);
    try {
      await onWipeActiveTaskKeys();
    } catch (err: unknown) {
      setTaskActionError(err instanceof Error ? err.message : 'Could not wipe task keys.');
    } finally {
      setWipingKeys(false);
    }
  };

  const formatShortDate = (ts: number) => {
    const diffMins = Math.floor((Date.now() - ts) / 60000);
    if (diffMins < 1) return 'Now';
    if (diffMins < 60) return `${diffMins}m`;
    const diffHours = Math.floor(diffMins / 60);
    if (diffHours < 24) return `${diffHours}h`;
    return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  };

  const offlineQueuedTasks = offlineOutbox.filter((item) => item.kind === 'task');
  const activeKeyTaskCount = inboxTasks.filter((t) => Boolean(t.hasActiveKey)).length;
  const scheduledOrActiveCount = inboxTasks.filter(
    (t) => t.status === 'running' || t.status === 'queued' || t.status === 'scheduled'
  ).length;

  const submitButtonLabel = !isOnline
    ? 'Queue Offline'
    : taskMode === 'immediate'
      ? 'Run Now'
      : taskMode === 'queued'
        ? 'Add to Queue'
        : taskMode === 'delayed'
          ? `Run in ${delayMinutes}m`
          : `Repeat every ${intervalMinutes >= 60 && intervalMinutes % 60 === 0 ? `${intervalMinutes / 60}h` : `${intervalMinutes}m`}`;

  return (
    <>
      {isOpen && (
        <div
          className="fixed inset-0 z-40 bg-black/55 backdrop-blur-sm lg:hidden"
          onClick={onClose}
          aria-hidden="true"
        />
      )}

      <aside
        className={`fixed inset-y-2 left-2 z-50 w-[86vw] max-w-[312px] lg:w-[298px] rounded-[26px] liquid-glass-strong text-foreground flex flex-col overflow-hidden transition-transform duration-300 ease-out lg:static lg:inset-y-auto lg:left-auto lg:z-auto lg:h-full ${
          isOpen ? 'translate-x-0' : '-translate-x-[110%] lg:hidden'
        }`}
      >
        {/* Brand Wordmark + Primary Capsule Button */}
        <div className="h-[58px] flex items-center justify-between px-4 sm:px-5 border-b border-[var(--glass-border)] shrink-0">
          <div className="flex items-baseline gap-1.5">
            <span className="font-display tracking-tight text-2xl text-foreground whitespace-nowrap shrink-0">
              Vellum
            </span>
            <span className="text-muted-foreground font-mono text-[10px]">Workspace</span>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                onNewChat();
                if (window.innerWidth < 1024) onClose();
              }}
              className="min-h-[36px] px-3.5 rounded-full bg-foreground hover:bg-foreground/90 text-background text-xs font-medium flex items-center gap-1.5 active:scale-[0.98] transition-all whitespace-nowrap shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>New chat</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="lg:hidden min-h-[40px] min-w-[40px] rounded-full flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-foreground/[0.08]"
              aria-label="Close menu"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Segmented Liquid Glass Tabs: Chats | Build | Tasks | Roles */}
        <div className="px-3 pt-3 pb-2 shrink-0">
          <div role="tablist" aria-label="Sidebar sections" className="grid grid-cols-4 gap-1 p-1 rounded-2xl liquid-glass-tab-track">
            <button
              type="button"
              role="tab"
              aria-selected={section === 'chats'}
              onClick={() => setSection('chats')}
              className={`min-h-[36px] px-1 rounded-xl text-xs font-mono whitespace-nowrap shrink-0 ${
                section === 'chats'
                  ? 'liquid-glass-tab-active'
                  : 'liquid-glass-tab'
              }`}
            >
              Chats
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={section === 'build'}
              onClick={() => setSection('build')}
              className={`min-h-[36px] px-1 rounded-xl text-xs font-mono whitespace-nowrap shrink-0 tabular-nums ${
                section === 'build'
                  ? 'liquid-glass-tab-active'
                  : 'liquid-glass-tab'
              }`}
            >
              Build{buildEntries.length > 0 ? ` (${buildEntries.length})` : ''}
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={section === 'inbox'}
              onClick={() => setSection('inbox')}
              className={`min-h-[36px] px-1 rounded-xl text-xs font-mono whitespace-nowrap shrink-0 tabular-nums ${
                section === 'inbox'
                  ? 'liquid-glass-tab-active'
                  : 'liquid-glass-tab'
              }`}
            >
              Tasks
              {scheduledOrActiveCount > 0
                ? ` (${scheduledOrActiveCount})`
                : inboxTasks.length > 0
                  ? ` (${inboxTasks.length})`
                  : ''}
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={section === 'roles'}
              onClick={() => setSection('roles')}
              className={`min-h-[36px] px-1 rounded-xl text-xs font-mono whitespace-nowrap shrink-0 ${
                section === 'roles'
                  ? 'liquid-glass-tab-active'
                  : 'liquid-glass-tab'
              }`}
            >
              Roles
            </button>
          </div>
        </div>

        {/* Section Content */}
        <div className="flex-1 overflow-y-auto px-3 py-2">
          {section === 'chats' && (
            <div className="space-y-2.5">
              <div className="relative">
                <Search className="w-4 h-4 text-muted-foreground absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Find a conversation"
                  className="w-full min-h-[42px] pl-10 pr-3 rounded-xl liquid-glass-subtle text-base sm:text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:border-foreground/40 transition-colors"
                />
              </div>

              {filteredConversations.length === 0 ? (
                <div className="px-3 py-12 text-center">
                  <p className="font-display text-xl text-foreground">
                    {query ? 'No matching chats' : 'No saved chats yet'}
                  </p>
                  <p className="text-xs font-mono text-muted-foreground mt-1.5">
                    Start writing to begin a live session.
                  </p>
                </div>
              ) : (
                <div className="space-y-1">
                  {filteredConversations.map((conv) => {
                    const isActive = conv.id === activeId;
                    const isConvRunning = conv.messages.some((m) => m.isStreaming);
                    return (
                      <div
                        key={conv.id}
                        className={`group flex items-center justify-between rounded-2xl transition-all ${
                          isActive
                            ? 'liquid-glass text-foreground'
                            : 'text-foreground/75 hover:bg-foreground/[0.05] hover:text-foreground border border-transparent'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => {
                            onSelectConversation(conv.id);
                            if (window.innerWidth < 1024) onClose();
                          }}
                          className="flex-1 min-w-0 min-h-[50px] px-3 py-2 text-left"
                        >
                          <div className="text-sm font-medium truncate">
                            {conv.title || 'Untitled chat'}
                          </div>
                          <div className="font-mono text-[11px] text-muted-foreground truncate tabular-nums mt-0.5 flex items-center gap-1.5">
                            {isConvRunning && (
                              <>
                                <span className="inline-flex items-center gap-1 text-foreground font-semibold">
                                  <Loader2 className="w-3 h-3 animate-spin shrink-0" />
                                  Running
                                </span>
                                <span aria-hidden="true">·</span>
                              </>
                            )}
                            <span>
                              {formatShortDate(conv.updatedAt)} · {conv.messages.length}{' '}
                              {conv.messages.length === 1 ? 'msg' : 'msgs'}
                            </span>
                          </div>
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onDeleteConversation(conv.id);
                          }}
                          aria-label="Delete chat"
                          className="min-h-[40px] min-w-[40px] rounded-xl flex items-center justify-center text-muted-foreground hover:text-destructive opacity-100 lg:opacity-0 lg:group-hover:opacity-100 transition-opacity"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {section === 'build' && (
            <div className="space-y-3">
              <button
                type="button"
                onClick={() => {
                  onStartNewBuild?.();
                  if (window.innerWidth < 1024) onClose();
                }}
                className="w-full min-h-[42px] px-4 rounded-full bg-foreground hover:bg-foreground/90 text-background text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap"
              >
                <Boxes className="w-4 h-4 shrink-0" />
                <span>New Full-Stack Build</span>
              </button>

              {buildEntries.length === 0 ? (
                <div className="px-3 py-10 text-center space-y-2">
                  <p className="font-display text-xl text-foreground">
                    No app builds yet
                  </p>
                  <p className="text-xs font-mono text-muted-foreground leading-relaxed">
                    Launch the Full-Stack Studio to generate frontend UI, REST APIs, and database schemas together.
                  </p>
                </div>
              ) : (
                <div className="space-y-1">
                  {buildEntries.map((entry) => {
                    const isActive =
                      isBuildViewActive && entry.conversation.id === activeBuildConversationId;
                    const title = entry.project?.title || entry.conversation.title;
                    const fileCount = entry.project?.files.length || 0;
                    const stackText = entry.project?.stackLabels.join(' / ') || 'Full-Stack';
                    return (
                      <div
                        key={entry.conversation.id}
                        className={`group flex items-center justify-between rounded-2xl transition-all ${
                          isActive
                            ? 'liquid-glass text-foreground'
                            : 'text-foreground/75 hover:bg-foreground/[0.05] hover:text-foreground border border-transparent'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => {
                            onSelectBuildEntry?.(entry.conversation.id);
                            if (window.innerWidth < 1024) onClose();
                          }}
                          className="flex-1 min-w-0 min-h-[52px] px-3 py-2 text-left"
                        >
                          <div className="text-sm font-medium truncate">{title}</div>
                          <div className="font-mono text-[11px] text-muted-foreground truncate tabular-nums mt-0.5 flex items-center gap-1.5">
                            {entry.isStreaming && (
                              <>
                                <span className="inline-flex items-center gap-1 text-foreground font-semibold">
                                  <Loader2 className="w-3 h-3 animate-spin shrink-0" />
                                  Building
                                </span>
                                <span aria-hidden="true">·</span>
                              </>
                            )}
                            <span>
                              {entry.project?.isFullStack ? 'Full-Stack' : 'Web'} ·{' '}
                              {fileCount} {fileCount === 1 ? 'file' : 'files'} · {stackText}
                            </span>
                          </div>
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onDeleteConversation(entry.conversation.id);
                          }}
                          aria-label="Delete build"
                          className="min-h-[40px] min-w-[40px] rounded-xl flex items-center justify-center text-muted-foreground hover:text-destructive opacity-100 lg:opacity-0 lg:group-hover:opacity-100 transition-opacity"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {section === 'inbox' && (
            <div className="space-y-3">
              {/* Worker Runtime Status Strip */}
              <div className="px-3.5 py-2.5 rounded-2xl liquid-glass-subtle flex items-center justify-between gap-2">
                <div className="min-w-0 flex items-center gap-2">
                  <Server className="w-3.5 h-3.5 text-foreground shrink-0" />
                  <div className="min-w-0">
                    <div className="text-[11px] font-mono font-semibold text-foreground truncate">
                      {workerHealth
                        ? workerHealth.isAlwaysOnWorker
                          ? `Always-On Worker${workerConfig?.mode === 'remote' ? ' · Remote' : ''}`
                          : 'Serverless · Cron Tick'
                        : 'Checking worker...'}
                    </div>
                    <div className="text-[10px] font-mono text-muted-foreground truncate">
                      {workerHealth
                        ? workerHealth.isAlwaysOnWorker
                          ? `Runs when closed${workerHealth.storageDurable ? ' · Durable disk' : ''}`
                          : 'Connect worker for 2s loop'
                        : 'Connecting to scheduler'}
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    onOpenKeyManager('worker');
                    if (window.innerWidth < 1024) onClose();
                  }}
                  className="min-h-[32px] px-2.5 rounded-full liquid-glass-subtle hover:bg-foreground/10 text-[11px] font-mono text-foreground transition-colors whitespace-nowrap shrink-0"
                >
                  Host
                </button>
              </div>

              {/* Background Task & Scheduler Composer */}
              <div className="p-3.5 rounded-2xl liquid-glass-subtle space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-2 text-xs font-mono text-muted-foreground">
                    <Clock className="w-3.5 h-3.5" />
                    <span>Offline Task Scheduler</span>
                  </span>
                  <button
                    type="button"
                    onClick={handleCopyCurl}
                    className="min-h-[30px] px-2.5 rounded-full liquid-glass-subtle hover:bg-foreground/10 text-[11px] font-mono text-foreground flex items-center gap-1 transition-colors whitespace-nowrap shrink-0"
                  >
                    {copiedCurl ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                    <span>{copiedCurl ? 'Copied' : 'API curl'}</span>
                  </button>
                </div>

                {/* Cadence Tabs */}
                <div role="tablist" aria-label="Task schedule mode" className="grid grid-cols-4 gap-1 p-1 rounded-xl liquid-glass-tab-track">
                  {(
                    [
                      { id: 'immediate', label: 'Now' },
                      { id: 'queued', label: 'Queue' },
                      { id: 'delayed', label: 'Delay' },
                      { id: 'recurring', label: 'Repeat' },
                    ] as const
                  ).map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      role="tab"
                      aria-selected={taskMode === item.id}
                      onClick={() => setTaskMode(item.id)}
                      className={`min-h-[32px] px-1.5 rounded-lg text-[11px] font-mono ${
                        taskMode === item.id
                          ? 'liquid-glass-tab-active'
                          : 'liquid-glass-tab'
                      }`}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>

                {taskMode === 'delayed' && (
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-[11px] font-mono text-muted-foreground">
                      <span>Delay before running</span>
                      <span className="tabular-nums text-foreground">{delayMinutes}m</span>
                    </div>
                    <div className="flex flex-wrap items-center gap-1">
                      {[5, 15, 60, 360].map((mins) => (
                        <button
                          key={mins}
                          type="button"
                          onClick={() => setDelayMinutes(mins)}
                          className={`min-h-[30px] px-2.5 rounded-lg text-[11px] font-mono tabular-nums ${
                            delayMinutes === mins
                              ? 'liquid-glass-tab-active'
                              : 'liquid-glass-subtle text-muted-foreground hover:text-foreground'
                          }`}
                        >
                          {mins >= 60 ? `${mins / 60}h` : `${mins}m`}
                        </button>
                      ))}
                      <input
                        type="number"
                        min={1}
                        max={10080}
                        value={delayMinutes}
                        onChange={(e) => setDelayMinutes(Math.max(1, Number(e.target.value) || 1))}
                        aria-label="Custom delay minutes"
                        className="w-16 min-h-[30px] px-2 rounded-lg liquid-glass-subtle text-[11px] font-mono tabular-nums text-foreground focus:outline-none focus:border-foreground/40"
                      />
                    </div>
                  </div>
                )}

                {taskMode === 'recurring' && (
                  <div className="space-y-2">
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-[11px] font-mono text-muted-foreground">
                        <span>Repeat interval</span>
                        <span className="tabular-nums text-foreground">{intervalMinutes}m</span>
                      </div>
                      <div className="flex flex-wrap items-center gap-1">
                        {[15, 60, 360, 1440].map((mins) => (
                          <button
                            key={mins}
                            type="button"
                            onClick={() => setIntervalMinutes(mins)}
                            className={`min-h-[30px] px-2.5 rounded-lg text-[11px] font-mono tabular-nums ${
                              intervalMinutes === mins
                                ? 'liquid-glass-tab-active'
                                : 'liquid-glass-subtle text-muted-foreground hover:text-foreground'
                            }`}
                          >
                            {mins === 1440 ? '24h' : mins >= 60 ? `${mins / 60}h` : `${mins}m`}
                          </button>
                        ))}
                        <input
                          type="number"
                          min={1}
                          max={10080}
                          value={intervalMinutes}
                          onChange={(e) =>
                            setIntervalMinutes(Math.max(1, Number(e.target.value) || 1))
                          }
                          aria-label="Custom repeat minutes"
                          className="w-16 min-h-[30px] px-2 rounded-lg liquid-glass-subtle text-[11px] font-mono tabular-nums text-foreground focus:outline-none focus:border-foreground/40"
                        />
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-2">
                      <label
                        htmlFor="vellum-task-max-runs"
                        className="text-[11px] font-mono text-muted-foreground"
                      >
                        Max runs (optional)
                      </label>
                      <input
                        id="vellum-task-max-runs"
                        type="number"
                        min={1}
                        max={500}
                        value={maxRunsInput}
                        onChange={(e) => setMaxRunsInput(e.target.value)}
                        placeholder="∞"
                        className="w-20 min-h-[32px] px-2 rounded-lg liquid-glass-subtle text-[11px] font-mono tabular-nums text-foreground focus:outline-none focus:border-foreground/40"
                      />
                    </div>
                  </div>
                )}

                <form onSubmit={handleDispatchTask} className="space-y-2">
                  <textarea
                    rows={2}
                    value={taskPrompt}
                    onChange={(e) => setTaskPrompt(e.target.value)}
                    placeholder={
                      hasReadyConnection && selectedModel
                        ? 'Prompt to run on server while offline...'
                        : isGuestMode
                          ? 'Sync a model first'
                          : 'Add key & sync model first'
                    }
                    disabled={!hasReadyConnection || !selectedModel}
                    className="w-full p-2.5 rounded-xl liquid-glass-subtle text-base sm:text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:border-foreground/40 disabled:opacity-50 resize-none"
                  />

                  <button
                    type="submit"
                    disabled={
                      !taskPrompt.trim() ||
                      submittingTask ||
                      !hasReadyConnection ||
                      !selectedModel
                    }
                    className="w-full min-h-[40px] px-4 rounded-full bg-foreground text-background text-xs font-semibold disabled:opacity-40 transition-opacity flex items-center justify-center gap-1.5"
                  >
                    {submittingTask ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : !isOnline ? (
                      <WifiOff className="w-3.5 h-3.5" />
                    ) : (
                      <Play className="w-3 h-3 fill-current" />
                    )}
                    <span>{submitButtonLabel}</span>
                  </button>
                </form>

                <p className="text-[11px] text-muted-foreground leading-relaxed">
                  Temporary key stays active only during scheduled/running tasks and is scrubbed automatically on finish or pause.
                </p>

                {taskActionError && (
                  <p className="text-[11px] font-mono text-destructive break-words">
                    {taskActionError}
                  </p>
                )}
              </div>

              {/* Emergency Key Wipe Summary */}
              {activeKeyTaskCount > 0 && (
                <div className="px-3.5 py-2.5 rounded-2xl liquid-glass-subtle flex items-center justify-between gap-2">
                  <span className="text-[11px] font-mono text-foreground tabular-nums leading-snug">
                    {activeKeyTaskCount}{' '}
                    {activeKeyTaskCount === 1 ? 'task holding active key' : 'tasks holding active keys'}
                  </span>
                  <button
                    type="button"
                    onClick={handleWipeAllKeys}
                    disabled={wipingKeys}
                    className="min-h-[34px] px-2.5 rounded-full border border-destructive/40 text-destructive hover:bg-destructive/10 text-[11px] font-mono font-semibold flex items-center gap-1 whitespace-nowrap shrink-0 transition-colors"
                  >
                    <ShieldOff className="w-3 h-3" />
                    <span>{wipingKeys ? 'Wiping...' : 'Wipe Keys'}</span>
                  </button>
                </div>
              )}

              {/* Local Offline Outbox Tasks */}
              {offlineQueuedTasks.length > 0 && (
                <div className="space-y-2">
                  {offlineQueuedTasks.map((item) => (
                    <div
                      key={item.id}
                      className="p-3 rounded-2xl liquid-glass-subtle space-y-1.5"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-xs font-medium text-foreground truncate">
                            {item.title}
                          </div>
                          <div className="text-[11px] font-mono text-muted-foreground">
                            Saved offline · sends automatically on reconnect
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => onRemoveOutboxItem(item.id)}
                          aria-label="Remove offline queued task"
                          className="min-h-[34px] min-w-[34px] rounded-xl flex items-center justify-center text-muted-foreground hover:text-destructive"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* Server Background Tasks */}
              {inboxTasks.length === 0 ? (
                <div className="py-8 text-center">
                  <p className="font-display text-xl text-foreground">No background tasks</p>
                  <p className="font-mono text-[11px] text-muted-foreground mt-1">
                    Queue or schedule prompts to run while offline.
                  </p>
                </div>
              ) : (
                <div className="space-y-2.5">
                  {inboxTasks.map((task) => {
                    const isBusy = Boolean(busyTaskIds[task.id]);
                    const isActiveState =
                      task.status === 'running' ||
                      task.status === 'queued' ||
                      task.status === 'scheduled';
                    const countdownText =
                      task.status === 'scheduled' && task.nextRunAt
                        ? formatCountdown(task.nextRunAt, nowTick)
                        : '';
                    const runStatsText =
                      task.mode === 'recurring'
                        ? task.maxRuns
                          ? `${task.runCount || 0}/${task.maxRuns} runs`
                          : `${task.runCount || 0} runs`
                        : null;

                    return (
                      <div
                        key={task.id}
                        className="p-3.5 rounded-2xl liquid-glass-subtle space-y-2.5"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <h4 className="text-sm font-medium text-foreground truncate">
                              {task.title}
                            </h4>
                            <p className="font-mono text-[11px] text-muted-foreground tabular-nums mt-0.5 leading-snug">
                              {formatCadenceLabel(task)} · {task.status}
                              {runStatsText ? ` · ${runStatsText}` : ''}
                              {countdownText ? ` · Next ${countdownText}` : ''}
                            </p>
                            <p className="font-mono text-[10px] text-muted-foreground tabular-nums mt-0.5">
                              {task.hasActiveKey
                                ? 'Key active for run'
                                : 'Key wiped'}
                              {' · '}
                              {formatShortDate(task.lastRunAt || task.createdAt)}
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() => onDeleteInboxTask(task.id)}
                            aria-label="Remove task"
                            className="min-h-[36px] min-w-[36px] rounded-xl flex items-center justify-center text-muted-foreground hover:text-destructive shrink-0"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>

                        {task.error ? (
                          <p className="text-xs text-destructive break-words">{task.error}</p>
                        ) : (
                          <p className="text-xs text-muted-foreground line-clamp-3 leading-relaxed">
                            {task.output || task.prompt}
                          </p>
                        )}

                        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                          {isActiveState ? (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => runTaskRowAction(task.id, () => onPauseTask(task.id))}
                              className="min-h-[34px] px-3 rounded-full liquid-glass-subtle hover:bg-foreground/10 text-[11px] font-mono text-foreground flex items-center gap-1 disabled:opacity-40 transition-colors"
                            >
                              <Pause className="w-3 h-3" />
                              <span>Pause &amp; wipe key</span>
                            </button>
                          ) : (
                            hasReadyConnection && (
                              <>
                                {(task.mode === 'delayed' || task.mode === 'recurring') &&
                                  task.status === 'paused' && (
                                    <button
                                      type="button"
                                      disabled={isBusy || !isOnline}
                                      onClick={() =>
                                        runTaskRowAction(task.id, () => onResumeTask(task.id))
                                      }
                                      className="min-h-[34px] px-3 rounded-full liquid-glass-subtle hover:bg-foreground/10 text-[11px] font-mono text-foreground flex items-center gap-1 disabled:opacity-40 transition-colors"
                                    >
                                      <Play className="w-3 h-3 fill-current" />
                                      <span>Resume</span>
                                    </button>
                                  )}
                                <button
                                  type="button"
                                  disabled={isBusy || !isOnline}
                                  onClick={() =>
                                    runTaskRowAction(task.id, () => onRunTaskNow(task.id))
                                  }
                                  className="min-h-[34px] px-3 rounded-full liquid-glass-subtle hover:bg-foreground/10 text-[11px] font-mono text-foreground flex items-center gap-1 disabled:opacity-40 transition-colors"
                                >
                                  <Play className="w-3 h-3" />
                                  <span>Run Now</span>
                                </button>
                              </>
                            )
                          )}

                          <button
                            type="button"
                            onClick={() => {
                              onOpenInboxTaskInChat(task);
                              if (window.innerWidth < 1024) onClose();
                            }}
                            className="flex-1 min-h-[34px] px-3 rounded-full liquid-glass-subtle hover:bg-foreground/10 text-xs font-medium text-foreground flex items-center justify-center gap-1 transition-colors whitespace-nowrap"
                          >
                            <span>Open</span>
                            <ArrowUpRight className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {section === 'roles' && (
            <div className="space-y-3">
              {!addingRole ? (
                <button
                  type="button"
                  onClick={() => setAddingRole(true)}
                  className="w-full min-h-[42px] px-4 rounded-full liquid-glass-subtle text-xs font-medium text-foreground hover:bg-foreground/10 transition-colors flex items-center justify-center gap-1.5"
                >
                  <Plus className="w-4 h-4" />
                  <span>Create custom role</span>
                </button>
              ) : (
                <form
                  onSubmit={handleSaveRole}
                  className="p-4 rounded-2xl liquid-glass space-y-3"
                >
                  <input
                    type="text"
                    value={roleName}
                    onChange={(e) => setRoleName(e.target.value)}
                    placeholder="Role name (e.g. Swift Tutor)"
                    className="w-full min-h-[42px] px-3 rounded-xl liquid-glass-subtle text-base sm:text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:border-foreground/40"
                    required
                  />
                  <input
                    type="text"
                    value={roleTagline}
                    onChange={(e) => setRoleTagline(e.target.value)}
                    placeholder="Short description"
                    className="w-full min-h-[42px] px-3 rounded-xl liquid-glass-subtle text-base sm:text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:border-foreground/40"
                  />
                  <textarea
                    rows={3}
                    value={roleInstructions}
                    onChange={(e) => setRoleInstructions(e.target.value)}
                    placeholder="How should this role write and respond?"
                    className="w-full p-3 rounded-xl liquid-glass-subtle text-base sm:text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:border-foreground/40 resize-none"
                    required
                  />
                  <div className="flex items-center justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setAddingRole(false)}
                      className="min-h-[38px] px-3 rounded-full text-xs text-muted-foreground hover:text-foreground"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      className="min-h-[38px] px-4 rounded-full bg-foreground text-background text-xs font-medium"
                    >
                      Save role
                    </button>
                  </div>
                </form>
              )}

              <div className="space-y-1">
                {roles.map((role, index) => {
                  const active = role.id === selectedRoleId;
                  return (
                    <div
                      key={role.id}
                      className={`py-3 px-3 rounded-2xl transition-all ${
                        active
                          ? 'liquid-glass'
                          : 'hover:bg-foreground/[0.05] border border-transparent'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => onSelectRole(role.id)}
                          className="flex-1 text-left min-w-0 flex items-start gap-3"
                        >
                          <span className="font-mono text-xs text-muted-foreground pt-1 shrink-0 tabular-nums">
                            {String(index + 1).padStart(2, '0')}
                          </span>
                          <div className="min-w-0">
                            <div className="font-display text-lg leading-tight text-foreground">
                              {role.name}
                            </div>
                            <div className="text-xs text-muted-foreground mt-1 leading-relaxed">
                              {role.tagline}
                            </div>
                          </div>
                        </button>
                        {role.isCustom && (
                          <button
                            type="button"
                            onClick={() => onDeleteRole(role.id)}
                            aria-label="Delete custom role"
                            className="min-h-[36px] min-w-[36px] rounded-xl flex items-center justify-center text-muted-foreground hover:text-destructive"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* Streamlined Floating Glass Utility Dock */}
        <div className="p-2.5 pb-safe border-t border-[var(--glass-border)] shrink-0">
          <div className="p-1.5 rounded-2xl liquid-glass-subtle space-y-1.5">
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={() => {
                  onOpenKeyManager('models');
                  if (window.innerWidth < 1024) onClose();
                }}
                className="min-h-[36px] px-2.5 rounded-xl hover:bg-foreground/[0.07] flex items-center justify-center gap-1.5 transition-colors text-xs font-medium text-foreground whitespace-nowrap"
              >
                <KeyRound className="w-3.5 h-3.5 shrink-0 text-muted-foreground" />
                <span className="truncate">Keys &amp; Models</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  onOpenKeyManager('shares');
                  if (window.innerWidth < 1024) onClose();
                }}
                className="min-h-[36px] px-2.5 rounded-xl hover:bg-foreground/[0.07] flex items-center justify-center gap-1.5 transition-colors text-xs font-medium text-foreground whitespace-nowrap"
              >
                <Link2 className="w-3.5 h-3.5 shrink-0 text-muted-foreground" />
                <span className="truncate">Share Vault</span>
              </button>
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                role="switch"
                aria-checked={stickyScroll}
                onClick={onToggleStickyScroll}
                title={stickyScroll ? 'Follows new replies at bottom' : 'Stays put while reading'}
                className="flex-1 min-h-[36px] px-2.5 rounded-xl hover:bg-foreground/[0.07] flex items-center justify-between gap-2 transition-colors text-left"
              >
                <span className="flex items-center gap-1.5 min-w-0">
                  <ArrowDownToLine className="w-3.5 h-3.5 shrink-0 text-muted-foreground" />
                  <span className="text-xs font-medium text-foreground truncate">
                    Auto-Scroll
                  </span>
                </span>

                <span
                  className={`w-8 h-4.5 rounded-full p-0.5 transition-colors flex items-center shrink-0 ${
                    stickyScroll ? 'bg-foreground justify-end' : 'bg-foreground/18 justify-start'
                  }`}
                >
                  <span
                    className={`w-3.5 h-3.5 rounded-full transition-transform shadow-xs ${
                      stickyScroll ? 'bg-background' : 'bg-foreground/75'
                    }`}
                  />
                </span>
              </button>

              <button
                type="button"
                onClick={onToggleDarkMode}
                aria-label="Toggle light and dark mode"
                title={darkMode ? 'Switch to Crystal Light theme' : 'Switch to OLED Dark theme'}
                className="min-h-[36px] px-2.5 rounded-xl hover:bg-foreground/[0.07] text-xs font-mono font-medium text-foreground flex items-center justify-center gap-1.5 transition-colors shrink-0"
              >
                {darkMode ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
                <span>{darkMode ? 'Light' : 'OLED'}</span>
              </button>

              {showInstallButton && (
                <button
                  type="button"
                  onClick={onInstallApp}
                  title="Install Vellum App"
                  aria-label="Install Vellum App"
                  className="min-h-[36px] min-w-[36px] px-2.5 rounded-xl bg-foreground text-background hover:bg-foreground/90 flex items-center justify-center transition-colors shrink-0"
                >
                  <Download className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            {onOpenAuthModal && (
              <button
                type="button"
                onClick={() => {
                  onOpenAuthModal();
                  if (window.innerWidth < 1024) onClose();
                }}
                className="w-full min-h-[38px] px-2.5 rounded-xl hover:bg-foreground/[0.07] flex items-center justify-between gap-2 transition-colors text-left"
              >
                <span className="flex items-center gap-2 min-w-0">
                  {authUser?.photoURL ? (
                    <img
                      src={authUser.photoURL}
                      alt={authUser.displayName || 'Account avatar'}
                      referrerPolicy="no-referrer"
                      className="w-5 h-5 rounded-full object-cover border border-[var(--glass-border)] shrink-0"
                    />
                  ) : (
                    <UserIcon className="w-3.5 h-3.5 shrink-0 text-muted-foreground" />
                  )}
                  <span className="text-xs font-medium text-foreground truncate">
                    {authUser
                      ? authUser.displayName ||
                        authUser.email ||
                        authUser.phoneNumber ||
                        'Signed In'
                      : 'Sign In · Google / Email / OTP'}
                  </span>
                </span>
                {authUser ? (
                  isSyncingCloud ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-muted-foreground shrink-0" />
                  ) : (
                    <Cloud className="w-3.5 h-3.5 text-foreground/80 shrink-0" />
                  )
                ) : (
                  <span className="text-[11px] font-mono text-muted-foreground shrink-0">
                    Sync
                  </span>
                )}
              </button>
            )}
          </div>
        </div>
      </aside>
    </>
  );
};
