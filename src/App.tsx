import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import {
  ArrowDown,
  ArrowDownToLine,
  ArrowRight,
  Boxes,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  Eye,
  EyeOff,
  GitBranch,
  KeyRound,
  Layers,
  Link2,
  Loader2,
  Menu,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  SlidersHorizontal,
  Square,
  Sun,
  User as UserIcon,
  Volume2,
  WifiOff,
  X,
} from './components/RareIcons';
import type { User as FirebaseUser } from 'firebase/auth';
import {
  AgentRole,
  ArtifactItem,
  Attachment,
  BackgroundChatRunState,
  ChatMessage,
  Conversation,
  FullStackSpec,
  InboundAgentTask,
  ManagerTab,
  ModelOption,
  ModelTestResult,
  OfflineOutboxItem,
  SavedUserKey,
  SharedKeyLinkSummary,
  WebsiteProject,
  WorkerConnectionConfig,
  WorkerHealthStatus,
} from './types';
import { BASE_API_PRESETS, BUILT_IN_ROLES, STARTER_PROMPTS } from './constants';
import {
  extractArtifactsFromText,
  extractWebsiteProjectFromText,
} from './utils/artifacts';
import {
  AGENTROUTER_OPENAI_MODELS,
  cancelBackgroundChatRun,
  createBackgroundTask,
  createSharedKeyLink,
  deleteBackgroundTask,
  deleteSharedKeyLink,
  fetchBackgroundChatRun,
  fetchCatalogFallbackModels,
  fetchOwnerSharedLinks,
  fetchPublicSharePass,
  fetchWorkspaceChatRuns,
  fetchWorkspaceTasks,
  isAgentRouterFamilyHost,
  isAgentRouterMainHost,
  isAuthKeyErrorString,
  isFirewallErrorString,
  isLocalOnlyBaseUrl,
  pauseBackgroundTask,
  resumeBackgroundTask,
  runBackgroundTaskNow,
  sanitizeApiKey,
  sanitizeBaseUrlInput,
  sanitizeWafCookie,
  startBackgroundChatRun,
  streamChatFromGateway,
  subscribeToBackgroundChatRun,
  syncModelsFromGateway,
  testModelOnGateway,
  updateSharedKeyLink,
  wipeWorkspaceTaskKeys,
  type TaskAuthInput,
} from './utils/gateway';
import { MarkdownRenderer } from './components/MarkdownRenderer';
import { CanvasDrawer } from './components/CanvasDrawer';
import { WebsiteProjectCard } from './components/WebsiteProjectCard';
import { Sidebar, type ScheduleTaskPayload } from './components/Sidebar';
import { Composer } from './components/Composer';
import {
  FullStackBuilderView,
  type BuildProjectEntry,
} from './components/FullStackBuilderView';
import {
  KeyModelsModal,
  formatShareRemainingTime,
} from './components/KeyModelsModal';
import { InstallAppModal } from './components/InstallAppModal';
import { AuthModal } from './components/AuthModal';
import {
  completePasswordlessEmailLink,
  deleteCloudConversation,
  deleteCloudRole,
  fetchCloudWorkspace,
  formatFirebaseAuthError,
  isIncomingEmailLinkUrl,
  isUserSyncEligible,
  saveCloudConversation,
  saveCloudRole,
  subscribeAuthState,
  subscribeCloudConversations,
  subscribeCloudRoles,
  syncUserProfileToFirestore,
} from './lib/firebase';
import { isSpeechSynthesisSupported, prepareTextForSpeech } from './utils/speech';
import {
  createThinkStreamSplitter,
  withThinkingInstruction,
} from './utils/streamThinkParser';
import { buildSmartSubject } from './utils/subjectTitle';
import { composeFullStackPrompt } from './utils/fullstackBlueprints';
import { useOnlineStatus, usePWAInstall } from './hooks/usePWAInstall';
import {
  fetchWorkerHealth,
  getWorkerConnectionConfig,
  resolveWorkerEventSourceUrl,
  saveWorkerConnectionConfig,
} from './utils/workerConfig';

const STORAGE_CHATS_KEY = 'vellum_conversations_v2';
const STORAGE_ROLES_KEY = 'vellum_custom_roles_v2';
const STORAGE_THEME_KEY = 'vellum_dark_mode_v2';
const STORAGE_MODEL_KEY = 'vellum_selected_model_v2';
const STORAGE_KEYS_LIST = 'vellum_user_keys_v2';
const STORAGE_ACTIVE_KEY_ID = 'vellum_active_key_id_v2';
const STORAGE_WORKSPACE_ID = 'vellum_workspace_id_v2';
const STORAGE_FAST_REPLIES_KEY = 'vellum_fast_replies_v1';
const STORAGE_STICKY_SCROLL_KEY = 'vellum_sticky_scroll_v1';
const STORAGE_ACTIVE_CHAT_ID = 'vellum_active_chat_id_v1';
const STORAGE_DRAFT_INPUT_KEY = 'vellum_draft_input_v1';
const STORAGE_OWNER_TOKEN_KEY = 'vellum_share_owner_token_v1';
const STORAGE_GUEST_SHARE_ID_KEY = 'vellum_guest_share_id_v1';
const STORAGE_GUEST_CUSTOM_MODELS_KEY = 'vellum_guest_custom_models_v1';
const STORAGE_OFFLINE_OUTBOX_KEY = 'vellum_offline_outbox_v1';

function getOrCreateOwnerToken(): string {
  try {
    const existing = localStorage.getItem(STORAGE_OWNER_TOKEN_KEY);
    if (existing && existing.trim().length >= 16) {
      return existing.trim();
    }
    const bytes = new Uint8Array(24);
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      crypto.getRandomValues(bytes);
    } else {
      for (let i = 0; i < bytes.length; i += 1) {
        bytes[i] = Math.floor(Math.random() * 256);
      }
    }
    const token =
      'own_' +
      Array.from(bytes)
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    localStorage.setItem(STORAGE_OWNER_TOKEN_KEY, token);
    return token;
  } catch {
    return `own_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 14)}`;
  }
}

function readInitialGuestShareId(): string {
  if (typeof window === 'undefined') return '';
  try {
    const url = new URL(window.location.href);
    const fromQuery = (url.searchParams.get('share') || '').trim();
    if (fromQuery) {
      localStorage.setItem(STORAGE_GUEST_SHARE_ID_KEY, fromQuery);
      url.searchParams.delete('share');
      const nextRelative =
        url.pathname + (url.searchParams.toString() ? `?${url.searchParams.toString()}` : '') + url.hash;
      window.history.replaceState({}, '', nextRelative);
      return fromQuery;
    }
    return (localStorage.getItem(STORAGE_GUEST_SHARE_ID_KEY) || '').trim();
  } catch {
    return '';
  }
}

function recoverSavedConversations(rawList: unknown): Conversation[] | null {
  if (!Array.isArray(rawList) || rawList.length === 0) return null;
  return rawList.map((conv: Conversation) => ({
    ...conv,
    messages: Array.isArray(conv.messages)
      ? conv.messages.map((m) => {
          if (!m.isStreaming) return m;
          // Keep backend-tracked runs in streaming state so startup sync seamlessly reattaches or loads finished output
          if (m.runId) {
            return {
              ...m,
              isStreaming: true,
              interrupted: false,
            };
          }
          return {
            ...m,
            isStreaming: false,
            interrupted: true,
          };
        })
      : [],
  }));
}

function getOrCreateWorkspaceId(): string {
  try {
    const existing = localStorage.getItem(STORAGE_WORKSPACE_ID);
    if (existing) return existing;
    const created = `ws_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    localStorage.setItem(STORAGE_WORKSPACE_ID, created);
    return created;
  } catch {
    return 'ws_local';
  }
}

function createBlankConversation(model: string, roleId: string): Conversation {
  return {
    id: `chat_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    title: 'New chat',
    roleId,
    model,
    messages: [],
    updatedAt: Date.now(),
  };
}

function countWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).length;
}

function buildConvSyncFingerprint(conv: Conversation): string {
  const lastMsg = conv.messages[conv.messages.length - 1];
  return `${conv.title}|${conv.roleId}|${conv.model}|${conv.messages.length}|${lastMsg?.id || ''}|${lastMsg?.content?.length || 0}|${Boolean(lastMsg?.error)}|${Boolean(lastMsg?.interrupted)}`;
}

function buildRoleSyncFingerprint(role: AgentRole): string {
  return `${role.name}|${role.tagline}|${role.instructions}|${role.temperature}`;
}

function shouldPreferLocalConversation(
  localConv: Conversation,
  cloudConv: Conversation
): boolean {
  if (localConv.messages.some((m) => m.isStreaming)) return true;

  const localFp = buildConvSyncFingerprint(localConv);
  const cloudFp = buildConvSyncFingerprint(cloudConv);
  if (localFp === cloudFp) return false;

  const localLast = localConv.messages[localConv.messages.length - 1];
  const cloudLast = cloudConv.messages[cloudConv.messages.length - 1];

  const localHasCompleteAnswer = Boolean(
    localLast &&
      localLast.role === 'assistant' &&
      !localLast.interrupted &&
      !localLast.error &&
      localLast.content.trim().length > 0
  );
  const cloudHasCompleteAnswer = Boolean(
    cloudLast &&
      cloudLast.role === 'assistant' &&
      !cloudLast.interrupted &&
      !cloudLast.error &&
      cloudLast.content.trim().length > 0
  );

  if (localHasCompleteAnswer && !cloudHasCompleteAnswer) return true;
  if (cloudHasCompleteAnswer && !localHasCompleteAnswer) return false;

  if (localConv.messages.length !== cloudConv.messages.length) {
    return localConv.messages.length > cloudConv.messages.length;
  }

  const localLen = localLast?.content?.length || 0;
  const cloudLen = cloudLast?.content?.length || 0;
  if (localLen !== cloudLen) {
    return localLen > cloudLen;
  }

  return localConv.updatedAt > cloudConv.updatedAt;
}

export default function App() {
  const [workspaceId] = useState<string>(() => getOrCreateWorkspaceId());

  const [darkMode, setDarkMode] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_THEME_KEY);
      if (saved !== null) return saved === 'true';
    } catch {
      // Ignore
    }
    return true;
  });

  const [savedKeys, setSavedKeys] = useState<SavedUserKey[]>(() => {
    try {
      const raw = localStorage.getItem(STORAGE_KEYS_LIST);
      return raw ? JSON.parse(raw) : [];
    } catch {
      return [];
    }
  });

  const [activeKeyId, setActiveKeyId] = useState<string>(() => {
    try {
      return localStorage.getItem(STORAGE_ACTIVE_KEY_ID) || '';
    } catch {
      return '';
    }
  });

  const activeKeyObj =
    savedKeys.find((k) => k.id === activeKeyId) || savedKeys[0] || null;

  const [ownerToken] = useState<string>(() => getOrCreateOwnerToken());
  const [sharedLinks, setSharedLinks] = useState<SharedKeyLinkSummary[]>([]);
  const [isLoadingShares, setIsLoadingShares] = useState<boolean>(false);

  const [guestShareId, setGuestShareId] = useState<string>(() => readInitialGuestShareId());
  const [guestSharePass, setGuestSharePass] = useState<SharedKeyLinkSummary | null>(null);
  const [guestPassError, setGuestPassError] = useState<string | null>(null);
  const [isRefreshingGuestPass, setIsRefreshingGuestPass] = useState<boolean>(false);
  const [guestCustomModels, setGuestCustomModels] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem(STORAGE_GUEST_CUSTOM_MODELS_KEY);
      return raw ? JSON.parse(raw) : [];
    } catch {
      return [];
    }
  });

  const isGuestMode = Boolean(guestShareId);
  const hasActiveConnection = isGuestMode || Boolean(activeKeyObj);

  const guestPassBlockedReason = useMemo(() => {
    if (!isGuestMode) return null;
    if (guestPassError) return guestPassError;
    if (!guestSharePass) return null;
    if (guestSharePass.effectiveStatus === 'revoked') {
      return 'This shared link was turned off by its owner.';
    }
    if (guestSharePass.effectiveStatus === 'expired') {
      return 'This shared link has passed its time limit.';
    }
    if (guestSharePass.effectiveStatus === 'exhausted') {
      return 'This shared link has used all of its allowed messages.';
    }
    return null;
  }, [isGuestMode, guestPassError, guestSharePass]);

  const [models, setModels] = useState<ModelOption[]>([]);
  const [isSyncingModels, setIsSyncingModels] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [syncedSourceUrl, setSyncedSourceUrl] = useState<string | null>(null);
  const [modelTests, setModelTests] = useState<Record<string, ModelTestResult>>({});

  const [selectedModel, setSelectedModel] = useState<string>(() => {
    try {
      return localStorage.getItem(STORAGE_MODEL_KEY) || '';
    } catch {
      return '';
    }
  });

  const [customRoles, setCustomRoles] = useState<AgentRole[]>(() => {
    try {
      const raw = localStorage.getItem(STORAGE_ROLES_KEY);
      return raw ? JSON.parse(raw) : [];
    } catch {
      return [];
    }
  });

  const allRoles = [...BUILT_IN_ROLES, ...customRoles];
  const [selectedRoleId, setSelectedRoleId] = useState<string>(BUILT_IN_ROLES[0].id);

  const [conversations, setConversations] = useState<Conversation[]>(() => {
    try {
      const raw = localStorage.getItem(STORAGE_CHATS_KEY);
      if (raw) {
        const recovered = recoverSavedConversations(JSON.parse(raw));
        if (recovered) return recovered;
      }
    } catch {
      // Ignore
    }
    return [createBlankConversation('', BUILT_IN_ROLES[0].id)];
  });

  const [activeId, setActiveId] = useState<string>(() => {
    try {
      const savedId = localStorage.getItem(STORAGE_ACTIVE_CHAT_ID);
      if (savedId && conversations.some((c) => c.id === savedId)) {
        return savedId;
      }
    } catch {
      // Ignore
    }
    return conversations[0]?.id || '';
  });
  const activeConversation =
    conversations.find((c) => c.id === activeId) || conversations[0];

  const isStreaming = Boolean(
    activeConversation?.messages.some((m) => m.isStreaming)
  );
  const anyConversationStreaming = useMemo(
    () => conversations.some((c) => c.messages.some((m) => m.isStreaming)),
    [conversations]
  );

  const [sidebarOpen, setSidebarOpen] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1280 : false
  );

  const [input, setInput] = useState<string>(() => {
    try {
      return localStorage.getItem(STORAGE_DRAFT_INPUT_KEY) || '';
    } catch {
      return '';
    }
  });
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [liveThinkingSec, setLiveThinkingSec] = useState(0);
  const [activeArtifact, setActiveArtifact] = useState<ArtifactItem | null>(null);
  const [activeArtifactTab, setActiveArtifactTab] = useState<'preview' | 'code' | undefined>(
    undefined
  );
  const [activeArtifactFilePath, setActiveArtifactFilePath] = useState<string | undefined>(
    undefined
  );
  const [projectFileOverrides, setProjectFileOverrides] = useState<
    Record<string, Record<string, string>>
  >({});
  const [copiedMsgId, setCopiedMsgId] = useState<string | null>(null);
  const [speakingMsgId, setSpeakingMsgId] = useState<string | null>(null);
  const [speechSupported] = useState<boolean>(() => isSpeechSynthesisSupported());
  const [expandedThinking, setExpandedThinking] = useState<
    Record<string, boolean | undefined>
  >({});
  const [inboxTasks, setInboxTasks] = useState<InboundAgentTask[]>([]);
  const [offlineOutbox, setOfflineOutbox] = useState<OfflineOutboxItem[]>(() => {
    try {
      const raw = localStorage.getItem(STORAGE_OFFLINE_OUTBOX_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? (parsed as OfflineOutboxItem[]) : [];
    } catch {
      return [];
    }
  });
  const offlineOutboxRef = useRef<OfflineOutboxItem[]>(offlineOutbox);
  const flushingOutboxRef = useRef(false);

  useEffect(() => {
    offlineOutboxRef.current = offlineOutbox;
    try {
      localStorage.setItem(STORAGE_OFFLINE_OUTBOX_KEY, JSON.stringify(offlineOutbox));
    } catch {
      // Ignore storage quota errors
    }
  }, [offlineOutbox]);
  const [fastReplies, setFastReplies] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_FAST_REPLIES_KEY);
      if (saved !== null) return saved === 'true';
    } catch {
      // Ignore
    }
    return true;
  });
  const [stickyScroll, setStickyScroll] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_STICKY_SCROLL_KEY);
      if (saved !== null) return saved === 'true';
    } catch {
      // Ignore
    }
    return true;
  });
  const [showJumpToBottom, setShowJumpToBottom] = useState(false);
  const [installModalOpen, setInstallModalOpen] = useState(false);

  const {
    canPromptDirectly,
    isInstalled: isAppInstalled,
    isIOS,
    isInIframe,
    install: promptInstallApp,
  } = usePWAInstall();
  const isOnline = useOnlineStatus();
  const [workerConfig, setWorkerConfig] = useState<WorkerConnectionConfig>(() =>
    getWorkerConnectionConfig()
  );
  const [workerHealth, setWorkerHealth] = useState<WorkerHealthStatus | null>(null);

  const [authUser, setAuthUser] = useState<FirebaseUser | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [pendingEmailLinkPrompt, setPendingEmailLinkPrompt] = useState(false);
  const [cloudHydratedUid, setCloudHydratedUid] = useState<string | null>(null);
  const [isSyncingCloud, setIsSyncingCloud] = useState(false);
  const [lastCloudSyncAt, setLastCloudSyncAt] = useState<number | null>(null);
  const [cloudSyncError, setCloudSyncError] = useState<string | null>(null);
  const [fatalFirestoreError, setFatalFirestoreError] = useState<Error | null>(null);

  const knownCloudConvIdsRef = useRef<Set<string>>(new Set());
  const knownCloudRoleIdsRef = useRef<Set<string>>(new Set());
  const lastSyncedConvFingerprintsRef = useRef<Map<string, string>>(new Map());
  const lastSyncedRoleFingerprintsRef = useRef<Map<string, string>>(new Map());
  const hydratedUidRef = useRef<string | null>(null);
  const prevAnyStreamingRef = useRef<boolean>(anyConversationStreaming);
  const cloudFlushInFlightRef = useRef<Promise<void> | null>(null);
  const customRolesRef = useRef<AgentRole[]>(customRoles);
  customRolesRef.current = customRoles;

  const [activeView, setActiveView] = useState<'chat' | 'build' | 'sharing' | 'settings'>(() => {
    if (typeof window !== 'undefined') {
      const hash = window.location.hash;
      if (hash === '#build') return 'build';
      if (hash === '#sharing') return 'sharing';
      if (hash === '#settings') return 'settings';
    }
    return 'chat';
  });
  const [workspaceSurface, setWorkspaceSurface] = useState<'chat' | 'build'>(() => {
    if (typeof window !== 'undefined' && window.location.hash === '#build') {
      return 'build';
    }
    return 'chat';
  });
  const [activeBuildId, setActiveBuildId] = useState<string>('');
  const [isCreatingNewBuild, setIsCreatingNewBuild] = useState<boolean>(true);

  const [managerOpen, setManagerOpen] = useState(false);
  const [managerTab, setManagerTab] = useState<ManagerTab>('models');
  const [managerShareKeyId, setManagerShareKeyId] = useState<string | undefined>(undefined);

  useEffect(() => {
    const handleHashChange = () => {
      const hash = window.location.hash;
      if (hash === '#build') {
        setActiveView('build');
        setWorkspaceSurface('build');
        setManagerOpen(false);
      } else if (hash === '#sharing') {
        setActiveView('sharing');
        setManagerTab('shares');
        setManagerOpen(true);
      } else if (hash === '#settings') {
        setActiveView('settings');
        setManagerTab('models');
        setManagerOpen(true);
      } else {
        setActiveView('chat');
        setWorkspaceSurface('chat');
        setManagerOpen(false);
      }
    };
    window.addEventListener('hashchange', handleHashChange);
    return () => window.removeEventListener('hashchange', handleHashChange);
  }, []);

  const navigateToView = useCallback((view: 'chat' | 'build' | 'sharing' | 'settings') => {
    setActiveView(view);
    if (view === 'chat') {
      setWorkspaceSurface('chat');
      if (window.location.hash) {
        window.location.hash = '';
      }
      setManagerOpen(false);
    } else if (view === 'build') {
      setWorkspaceSurface('build');
      window.location.hash = 'build';
      setManagerOpen(false);
    } else if (view === 'sharing') {
      window.location.hash = 'sharing';
      setManagerTab('shares');
      setManagerOpen(true);
    } else if (view === 'settings') {
      window.location.hash = 'settings';
      setManagerTab('models');
      setManagerOpen(true);
    }
  }, []);

  const openKeyModelsModal = useCallback((tab: ManagerTab, shareKeyId?: string) => {
    setManagerTab(tab);
    setManagerShareKeyId(shareKeyId);
    setManagerOpen(true);
    if (tab === 'shares') {
      setActiveView('sharing');
      window.location.hash = 'sharing';
    } else {
      setActiveView('settings');
      window.location.hash = 'settings';
    }
  }, []);

  const [inlineLabel, setInlineLabel] = useState('');
  const [inlineBaseUrl, setInlineBaseUrl] = useState('https://agentrouter.org/v1');
  const [inlineKeyInput, setInlineKeyInput] = useState('');
  const [inlineWafCookie, setInlineWafCookie] = useState('');
  const [showInlineCookieField, setShowInlineCookieField] = useState(false);
  const [showInlineKey, setShowInlineKey] = useState(false);

  const localStreamControllersRef = useRef<Map<string, AbortController>>(new Map());
  const attachedRunStreamsRef = useRef<Map<string, AbortController>>(new Map());
  const reconcilingRunsRef = useRef<boolean>(false);
  const speechSessionRef = useRef<number>(0);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const stickyScrollRef = useRef<boolean>(stickyScroll);
  const userScrolledUpRef = useRef<boolean>(false);
  const lastScrollTopRef = useRef<number>(0);
  const programmaticScrollRef = useRef<boolean>(false);
  const conversationsRef = useRef<Conversation[]>(conversations);
  const activeIdRef = useRef<string>(activeId);
  const draftInputRef = useRef<string>(input);
  const lastSavedChatsAtRef = useRef<number>(0);

  conversationsRef.current = conversations;
  activeIdRef.current = activeId;
  draftInputRef.current = input;

  const stopSpeaking = useCallback(() => {
    speechSessionRef.current += 1;
    if (isSpeechSynthesisSupported()) {
      window.speechSynthesis.cancel();
    }
    setSpeakingMsgId(null);
  }, []);

  useEffect(() => {
    return () => {
      speechSessionRef.current += 1;
      if (isSpeechSynthesisSupported()) {
        window.speechSynthesis.cancel();
      }
      // Detach browser SSE listeners on unmount without cancelling backend runs
      attachedRunStreamsRef.current.forEach((ctrl) => ctrl.abort());
      attachedRunStreamsRef.current.clear();
    };
  }, []);

  const handleFirestoreException = useCallback((err: unknown) => {
    const rawMsg = err instanceof Error ? err.message : String(err);
    setCloudSyncError(rawMsg);
    if (
      rawMsg.includes('"operationType"') &&
      rawMsg.toLowerCase().includes('permission')
    ) {
      setFatalFirestoreError(err instanceof Error ? err : new Error(rawMsg));
    }
  }, []);

  const mergeIncomingCloudConversations = useCallback(
    (
      cloudConvs: Conversation[],
      knownConvIds: Set<string>,
      removedIds?: Set<string>
    ) => {
      knownCloudConvIdsRef.current = knownConvIds;

      const cloudMap = new Map<string, Conversation>();
      for (const c of cloudConvs) {
        cloudMap.set(c.id, c);
      }

      let autoSelectId: string | null = null;
      setConversations((prev) => {
        const merged = new Map<string, Conversation>();

        for (const c of cloudConvs) {
          merged.set(c.id, c);
          lastSyncedConvFingerprintsRef.current.set(
            c.id,
            buildConvSyncFingerprint(c)
          );
        }

        for (const localConv of prev) {
          if (localConv.messages.length === 0) continue;
          const isStreamingLocal = localConv.messages.some((m) => m.isStreaming);
          if (removedIds?.has(localConv.id) && !isStreamingLocal) {
            lastSyncedConvFingerprintsRef.current.delete(localConv.id);
            continue;
          }
          const cloudConv = cloudMap.get(localConv.id);
          if (!cloudConv || shouldPreferLocalConversation(localConv, cloudConv)) {
            merged.set(localConv.id, localConv);
          }
        }

        const nextList = Array.from(merged.values()).sort(
          (a, b) => b.updatedAt - a.updatedAt
        );
        if (nextList.length === 0) return prev;

        const currentActive = prev.find((c) => c.id === activeIdRef.current);
        if (
          nextList[0].messages.length > 0 &&
          (!currentActive || currentActive.messages.length === 0) &&
          nextList[0].id !== activeIdRef.current
        ) {
          autoSelectId = nextList[0].id;
        }

        return nextList;
      });

      if (autoSelectId) {
        setActiveId(autoSelectId);
      }
    },
    []
  );

  const mergeIncomingCloudRoles = useCallback(
    (
      cloudRoles: AgentRole[],
      knownRoleIds: Set<string>,
      removedIds?: Set<string>
    ) => {
      knownCloudRoleIdsRef.current = knownRoleIds;
      for (const r of cloudRoles) {
        lastSyncedRoleFingerprintsRef.current.set(r.id, buildRoleSyncFingerprint(r));
      }

      if (cloudRoles.length === 0 && (!removedIds || removedIds.size === 0)) {
        return;
      }

      setCustomRoles((prev) => {
        const mergedRoles = new Map<string, AgentRole>();
        for (const r of cloudRoles) mergedRoles.set(r.id, r);
        for (const r of prev) {
          if (removedIds?.has(r.id)) {
            lastSyncedRoleFingerprintsRef.current.delete(r.id);
            continue;
          }
          if (!mergedRoles.has(r.id)) mergedRoles.set(r.id, r);
        }
        return Array.from(mergedRoles.values());
      });
    },
    []
  );

  const flushCloudChangesNow = useCallback(
    async (uid: string) => {
      if (cloudFlushInFlightRef.current) {
        await cloudFlushInFlightRef.current;
      }

      const task = (async () => {
        const toSave = conversationsRef.current
          .filter(
            (conv) =>
              conv.messages.length > 0 && !conv.messages.some((m) => m.isStreaming)
          )
          .slice(0, 25)
          .filter((conv) => {
            const fp = buildConvSyncFingerprint(conv);
            return lastSyncedConvFingerprintsRef.current.get(conv.id) !== fp;
          });

        const rolesToSave = customRolesRef.current.filter((role) => {
          const fp = buildRoleSyncFingerprint(role);
          return lastSyncedRoleFingerprintsRef.current.get(role.id) !== fp;
        });

        if (toSave.length === 0 && rolesToSave.length === 0) return;

        setIsSyncingCloud(true);
        try {
          for (const conv of toSave) {
            await saveCloudConversation(uid, conv, knownCloudConvIdsRef.current);
            lastSyncedConvFingerprintsRef.current.set(
              conv.id,
              buildConvSyncFingerprint(conv)
            );
          }
          for (const role of rolesToSave) {
            await saveCloudRole(uid, role, knownCloudRoleIdsRef.current);
            lastSyncedRoleFingerprintsRef.current.set(
              role.id,
              buildRoleSyncFingerprint(role)
            );
          }
          setLastCloudSyncAt(Date.now());
          setCloudSyncError(null);
        } catch (err) {
          handleFirestoreException(err);
        } finally {
          setIsSyncingCloud(false);
        }
      })();

      cloudFlushInFlightRef.current = task;
      try {
        await task;
      } finally {
        if (cloudFlushInFlightRef.current === task) {
          cloudFlushInFlightRef.current = null;
        }
      }
    },
    [handleFirestoreException]
  );

  const runCloudWorkspaceSync = useCallback(
    async (targetUser: FirebaseUser) => {
      if (!isUserSyncEligible(targetUser)) return;
      setIsSyncingCloud(true);
      setCloudSyncError(null);
      try {
        await syncUserProfileToFirestore(targetUser);
        const {
          conversations: cloudConvs,
          roles: cloudRoles,
          knownConvIds,
          knownRoleIds,
        } = await fetchCloudWorkspace(targetUser.uid);

        mergeIncomingCloudConversations(cloudConvs, knownConvIds);
        mergeIncomingCloudRoles(cloudRoles, knownRoleIds);

        hydratedUidRef.current = targetUser.uid;
        setCloudHydratedUid(targetUser.uid);
        setLastCloudSyncAt(Date.now());
      } catch (err) {
        handleFirestoreException(err);
      } finally {
        setIsSyncingCloud(false);
      }
    },
    [
      handleFirestoreException,
      mergeIncomingCloudConversations,
      mergeIncomingCloudRoles,
    ]
  );

  useEffect(() => {
    const unsubscribe = subscribeAuthState((user) => {
      setAuthUser(user);
      setAuthReady(true);
      if (!user) {
        hydratedUidRef.current = null;
        setCloudHydratedUid(null);
        knownCloudConvIdsRef.current = new Set();
        knownCloudRoleIdsRef.current = new Set();
        lastSyncedConvFingerprintsRef.current = new Map();
        lastSyncedRoleFingerprintsRef.current = new Map();
        setLastCloudSyncAt(null);
        setCloudSyncError(null);
      }
    });

    if (isIncomingEmailLinkUrl()) {
      void completePasswordlessEmailLink()
        .then((res) => {
          if (res.needsEmailPrompt) {
            setPendingEmailLinkPrompt(true);
            setAuthModalOpen(true);
          }
        })
        .catch((err) => {
          setCloudSyncError(formatFirebaseAuthError(err));
          setAuthModalOpen(true);
        });
    }

    return unsubscribe;
  }, []);

  useEffect(() => {
    if (!authReady || !authUser || !isUserSyncEligible(authUser)) return;

    const uid = authUser.uid;
    let convReady = false;
    let roleReady = false;
    let cancelled = false;

    setIsSyncingCloud(true);
    setCloudSyncError(null);

    void syncUserProfileToFirestore(authUser).catch((err) => {
      if (!cancelled) handleFirestoreException(err);
    });

    const markHydratedIfReady = () => {
      if (cancelled) return;
      if (convReady && roleReady) {
        hydratedUidRef.current = uid;
        setCloudHydratedUid(uid);
        setLastCloudSyncAt(Date.now());
        setIsSyncingCloud(false);
      }
    };

    const unsubConvs = subscribeCloudConversations(
      uid,
      (cloudConvs, knownIds, removedIds) => {
        if (cancelled) return;
        mergeIncomingCloudConversations(cloudConvs, knownIds, removedIds);
        convReady = true;
        setLastCloudSyncAt(Date.now());
        markHydratedIfReady();
      },
      (err) => {
        if (cancelled) return;
        setIsSyncingCloud(false);
        handleFirestoreException(err);
      }
    );

    const unsubRoles = subscribeCloudRoles(
      uid,
      (cloudRoles, knownIds, removedIds) => {
        if (cancelled) return;
        mergeIncomingCloudRoles(cloudRoles, knownIds, removedIds);
        roleReady = true;
        markHydratedIfReady();
      },
      (err) => {
        if (cancelled) return;
        setIsSyncingCloud(false);
        handleFirestoreException(err);
      }
    );

    return () => {
      cancelled = true;
      unsubConvs();
      unsubRoles();
    };
  }, [
    authReady,
    authUser,
    handleFirestoreException,
    mergeIncomingCloudConversations,
    mergeIncomingCloudRoles,
  ]);

  useEffect(() => {
    const justFinishedStreaming =
      prevAnyStreamingRef.current && !anyConversationStreaming;
    prevAnyStreamingRef.current = anyConversationStreaming;

    if (!authReady || !authUser || !isUserSyncEligible(authUser)) return;
    if (cloudHydratedUid !== authUser.uid) return;
    if (anyConversationStreaming) return;

    if (justFinishedStreaming) {
      void flushCloudChangesNow(authUser.uid);
      return;
    }

    const timer = window.setTimeout(() => {
      void flushCloudChangesNow(authUser.uid);
    }, 350);

    return () => window.clearTimeout(timer);
  }, [
    authReady,
    authUser,
    cloudHydratedUid,
    conversations,
    customRoles,
    anyConversationStreaming,
    flushCloudChangesNow,
  ]);

  useEffect(() => {
    if (!authReady || !authUser || !isUserSyncEligible(authUser)) return;
    if (cloudHydratedUid !== authUser.uid) return;

    const handleBackgroundFlush = () => {
      if (anyConversationStreaming) return;
      void flushCloudChangesNow(authUser.uid);
    };
    const handleVisibility = () => {
      if (document.visibilityState === 'hidden') {
        handleBackgroundFlush();
      }
    };

    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('pagehide', handleBackgroundFlush);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('pagehide', handleBackgroundFlush);
    };
  }, [
    authReady,
    authUser,
    cloudHydratedUid,
    anyConversationStreaming,
    flushCloudChangesNow,
  ]);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode);
    document.documentElement.style.colorScheme = darkMode ? 'dark' : 'light';
    const themeMeta = document.querySelector('meta[name="theme-color"]');
    if (themeMeta) {
      themeMeta.setAttribute('content', darkMode ? '#000000' : '#eef1f6');
    }
    try {
      localStorage.setItem(STORAGE_THEME_KEY, String(darkMode));
    } catch {
      // Ignore
    }
  }, [darkMode]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEYS_LIST, JSON.stringify(savedKeys));
    } catch {
      // Ignore
    }
  }, [savedKeys]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_ACTIVE_KEY_ID, activeKeyObj?.id || '');
    } catch {
      // Ignore
    }
  }, [activeKeyObj?.id]);

  const persistConversationsSnapshot = useCallback((snapshot: Conversation[]) => {
    try {
      localStorage.setItem(STORAGE_CHATS_KEY, JSON.stringify(snapshot));
      lastSavedChatsAtRef.current = Date.now();
    } catch {
      // Ignore
    }
  }, []);

  useEffect(() => {
    const flushNow = () => {
      persistConversationsSnapshot(conversationsRef.current);
    };
    const handleVisibilityFlush = () => {
      if (document.visibilityState === 'hidden') {
        flushNow();
      }
    };
    window.addEventListener('pagehide', flushNow);
    window.addEventListener('beforeunload', flushNow);
    document.addEventListener('visibilitychange', handleVisibilityFlush);
    return () => {
      window.removeEventListener('pagehide', flushNow);
      window.removeEventListener('beforeunload', flushNow);
      document.removeEventListener('visibilitychange', handleVisibilityFlush);
    };
  }, [persistConversationsSnapshot]);

  useEffect(() => {
    if (!anyConversationStreaming) {
      persistConversationsSnapshot(conversations);
      return;
    }

    const elapsed = Date.now() - lastSavedChatsAtRef.current;
    if (elapsed >= 700) {
      persistConversationsSnapshot(conversations);
      return;
    }

    const timer = window.setTimeout(() => {
      persistConversationsSnapshot(conversationsRef.current);
    }, 700 - elapsed);
    return () => window.clearTimeout(timer);
  }, [conversations, anyConversationStreaming, persistConversationsSnapshot]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_ACTIVE_CHAT_ID, activeId);
    } catch {
      // Ignore
    }
  }, [activeId]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_DRAFT_INPUT_KEY, input);
    } catch {
      // Ignore
    }
  }, [input]);

  useEffect(() => {
    const flushAllProgress = () => {
      try {
        localStorage.setItem(STORAGE_CHATS_KEY, JSON.stringify(conversationsRef.current));
        localStorage.setItem(STORAGE_ACTIVE_CHAT_ID, activeIdRef.current);
        localStorage.setItem(STORAGE_DRAFT_INPUT_KEY, draftInputRef.current);
      } catch {
        // Ignore
      }
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        flushAllProgress();
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('pagehide', flushAllProgress);
    window.addEventListener('beforeunload', flushAllProgress);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('pagehide', flushAllProgress);
      window.removeEventListener('beforeunload', flushAllProgress);
    };
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_FAST_REPLIES_KEY, String(fastReplies));
    } catch {
      // Ignore
    }
  }, [fastReplies]);

  useEffect(() => {
    stickyScrollRef.current = stickyScroll;
    try {
      localStorage.setItem(STORAGE_STICKY_SCROLL_KEY, String(stickyScroll));
    } catch {
      // Ignore
    }
  }, [stickyScroll]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_ROLES_KEY, JSON.stringify(customRoles));
    } catch {
      // Ignore
    }
  }, [customRoles]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_MODEL_KEY, selectedModel);
    } catch {
      // Ignore
    }
  }, [selectedModel]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_GUEST_CUSTOM_MODELS_KEY, JSON.stringify(guestCustomModels));
    } catch {
      // Ignore
    }
  }, [guestCustomModels]);

  const refreshOwnerShares = useCallback(async () => {
    if (!ownerToken) return;
    setIsLoadingShares(true);
    try {
      const list = await fetchOwnerSharedLinks(ownerToken);
      setSharedLinks(list);
    } finally {
      setIsLoadingShares(false);
    }
  }, [ownerToken]);

  useEffect(() => {
    if (savedKeys.length > 0) {
      void refreshOwnerShares();
    }
  }, [savedKeys.length, refreshOwnerShares]);

  const handleCreateShareLink = useCallback(
    async (params: {
      keyId: string;
      label: string;
      expiresInHours: number | null;
      maxMessages: number | null;
    }): Promise<SharedKeyLinkSummary> => {
      const targetKey =
        savedKeys.find((k) => k.id === params.keyId) || activeKeyObj;
      if (!targetKey) {
        throw new Error('Pick a saved key first.');
      }
      const created = await createSharedKeyLink({
        ownerToken,
        label: params.label,
        baseUrl: targetKey.baseUrl,
        rawApiKey: targetKey.apiKey,
        rawWafCookie: targetKey.wafCookie,
        customModels: targetKey.customModels,
        expiresInHours: params.expiresInHours,
        maxMessages: params.maxMessages,
      });
      setSharedLinks((prev) => [
        created,
        ...prev.filter((item) => item.shareId !== created.shareId),
      ]);
      return created;
    },
    [savedKeys, activeKeyObj, ownerToken]
  );

  const handleToggleRevokeShareLink = useCallback(
    async (shareId: string, nextStatus: 'active' | 'revoked') => {
      const updated = await updateSharedKeyLink({
        ownerToken,
        shareId,
        status: nextStatus,
      });
      setSharedLinks((prev) =>
        prev.map((item) => (item.shareId === shareId ? updated : item))
      );
      if (guestShareId === shareId) {
        setGuestSharePass(updated);
        if (updated.effectiveStatus === 'active') {
          setGuestPassError(null);
        }
      }
    },
    [ownerToken, guestShareId]
  );

  const handleDeleteShareLink = useCallback(
    async (shareId: string) => {
      await deleteSharedKeyLink(ownerToken, shareId);
      setSharedLinks((prev) => prev.filter((item) => item.shareId !== shareId));
      if (guestShareId === shareId) {
        setGuestSharePass(null);
        setGuestPassError('This shared link was removed by its owner.');
      }
    },
    [ownerToken, guestShareId]
  );

  const handleRefreshGuestPass = useCallback(async () => {
    if (!guestShareId) return;
    setIsRefreshingGuestPass(true);
    try {
      const latestPass = await fetchPublicSharePass(guestShareId);
      setGuestSharePass(latestPass);
      setGuestPassError(null);
    } catch (err: unknown) {
      const msg =
        err instanceof Error ? err.message : 'This shared link is no longer available.';
      setGuestPassError(msg);
    } finally {
      setIsRefreshingGuestPass(false);
    }
  }, [guestShareId]);

  const handleExitGuestMode = useCallback(() => {
    try {
      localStorage.removeItem(STORAGE_GUEST_SHARE_ID_KEY);
    } catch {
      // Ignore
    }
    setGuestShareId('');
    setGuestSharePass(null);
    setGuestPassError(null);
    setModelTests({});
    setSyncError(null);
  }, []);

  const buildCustomModelOptions = useCallback(
    (ids?: string[]): ModelOption[] =>
      (ids || [])
        .map((s) => s.trim())
        .filter(Boolean)
        .map((id) => ({
          id,
          label: id,
          ownedBy: id.includes('/') ? id.split('/')[0] : 'openai',
        })),
    []
  );

  const syncModelsForGuest = useCallback(
    async (shareIdToSync: string, localCustomIds: string[]) => {
      if (!shareIdToSync.trim()) return;
      setIsSyncingModels(true);
      setSyncError(null);
      setGuestPassError(null);

      try {
        let passSummary: SharedKeyLinkSummary | undefined;
        try {
          passSummary = await fetchPublicSharePass(shareIdToSync);
          setGuestSharePass(passSummary);
        } catch (passErr: unknown) {
          const msg =
            passErr instanceof Error
              ? passErr.message
              : 'This shared link was not found or was removed.';
          setGuestSharePass(null);
          setGuestPassError(msg);
          setModels([]);
          setSelectedModel('');
          setSyncedSourceUrl(null);
          return;
        }

        if (
          passSummary.effectiveStatus === 'revoked' ||
          passSummary.effectiveStatus === 'expired'
        ) {
          const customFallback = buildCustomModelOptions([
            ...passSummary.customModels,
            ...localCustomIds,
          ]);
          setModels(customFallback);
          setSelectedModel((prev) =>
            customFallback.some((m) => m.id === prev) ? prev : customFallback[0]?.id || ''
          );
          setSyncedSourceUrl(passSummary.hostHint);
          return;
        }

        let data = await syncModelsFromGateway('', '', undefined, shareIdToSync);
        if (data.share) {
          passSummary = data.share;
          setGuestSharePass(data.share);
        }

        if (data.models.length === 0) {
          const fallbackData = await fetchCatalogFallbackModels(
            '',
            '',
            undefined,
            shareIdToSync
          );
          if (fallbackData.share) {
            passSummary = fallbackData.share;
            setGuestSharePass(fallbackData.share);
          }
          if (fallbackData.models.length > 0) {
            data = {
              ...data,
              models: fallbackData.models,
              sourceUrl: fallbackData.sourceUrl || data.sourceUrl,
              gatewayMessage: fallbackData.gatewayMessage || data.gatewayMessage,
            };
          } else if (
            passSummary?.hostHint === 'agentrouter.org' ||
            passSummary?.hostHint === 'www.agentrouter.org'
          ) {
            data = {
              ...data,
              models: AGENTROUTER_OPENAI_MODELS.map((m) => ({ ...m })),
              sourceUrl: data.sourceUrl || passSummary.hostHint,
            };
          }
        }

        setSyncedSourceUrl(data.sourceUrl || passSummary?.hostHint || null);

        if (data.verifiedResults) {
          const now = Date.now();
          setModelTests((prev) => {
            const next = { ...prev };
            for (const [mId, info] of Object.entries(data.verifiedResults!)) {
              next[mId] = {
                status: 'ok',
                durationMs: info.durationMs,
                reply: info.reply,
                testedAt: now,
              };
            }
            return next;
          });
        }

        const seen = new Set<string>();
        const mergedModels: ModelOption[] = [];
        for (const m of [
          ...data.models,
          ...buildCustomModelOptions(passSummary?.customModels),
          ...buildCustomModelOptions(localCustomIds),
        ]) {
          if (!seen.has(m.id)) {
            seen.add(m.id);
            mergedModels.push(m);
          }
        }

        setModels(mergedModels);
        if (mergedModels.length === 0) {
          setSelectedModel('');
          setSyncError(
            data.gatewayMessage ||
              'Connected via shared link, but 0 models were returned. Add model IDs in Models to continue.'
          );
        } else {
          setSelectedModel((prev) =>
            mergedModels.some((m) => m.id === prev) ? prev : mergedModels[0].id
          );
        }
      } catch (err: unknown) {
        const errWithShare = err as Error & { share?: SharedKeyLinkSummary };
        if (errWithShare?.share) {
          setGuestSharePass(errWithShare.share);
        }
        const errMessage = err instanceof Error ? err.message : 'Unable to sync models.';
        const fallbackCustom = buildCustomModelOptions([
          ...(errWithShare?.share?.customModels || []),
          ...localCustomIds,
        ]);
        setModels(fallbackCustom);
        if (fallbackCustom.length > 0) {
          setSelectedModel((prev) =>
            fallbackCustom.some((m) => m.id === prev) ? prev : fallbackCustom[0].id
          );
        } else {
          setSelectedModel('');
        }
        setSyncError(errMessage);
      } finally {
        setIsSyncingModels(false);
      }
    },
    [buildCustomModelOptions]
  );

  const syncModelsForKey = useCallback(async (keyItem: SavedUserKey | null) => {
    if (!keyItem?.apiKey || !keyItem?.baseUrl) {
      setModels([]);
      setSelectedModel('');
      setSyncError(null);
      setSyncedSourceUrl(null);
      return;
    }

    setIsSyncingModels(true);
    setSyncError(null);

    try {
      let data = await syncModelsFromGateway(
        keyItem.baseUrl,
        keyItem.apiKey,
        keyItem.wafCookie
      );

      // When initial /v1/models returns 0 results, automatically fall back to /api/pricing or /api/available_models
      if (data.models.length === 0) {
        const fallbackData = await fetchCatalogFallbackModels(
          keyItem.baseUrl,
          keyItem.apiKey,
          keyItem.wafCookie
        );

        if (fallbackData.models.length > 0) {
          data = {
            ...data,
            models: fallbackData.models,
            sourceUrl: fallbackData.sourceUrl || data.sourceUrl,
            gatewayMessage: fallbackData.gatewayMessage || data.gatewayMessage,
          };
        } else if (isAgentRouterMainHost(keyItem.baseUrl)) {
          data = {
            ...data,
            models: AGENTROUTER_OPENAI_MODELS.map((m) => ({ ...m })),
            sourceUrl: data.sourceUrl || sanitizeBaseUrlInput(keyItem.baseUrl),
          };
        }
      }

      setSyncedSourceUrl(data.sourceUrl);

      if (data.verifiedResults) {
        const now = Date.now();
        setModelTests((prev) => {
          const next = { ...prev };
          for (const [mId, info] of Object.entries(data.verifiedResults!)) {
            next[mId] = {
              status: 'ok',
              durationMs: info.durationMs,
              reply: info.reply,
              testedAt: now,
            };
          }
          return next;
        });
      }

      const seen = new Set<string>();
      const mergedModels: ModelOption[] = [];
      for (const m of [...data.models, ...buildCustomModelOptions(keyItem.customModels)]) {
        if (!seen.has(m.id)) {
          seen.add(m.id);
          mergedModels.push(m);
        }
      }

      setModels(mergedModels);

      if (mergedModels.length === 0) {
        setSelectedModel('');
        const gwMsg = data.gatewayMessage ? data.gatewayMessage.trim() : '';
        const hostLabel = (data.sourceUrl || keyItem.baseUrl).replace(/^https?:\/\//i, '');
        setSyncError(
          gwMsg
            ? `Gateway notice (${hostLabel}): ${gwMsg}`
            : `Connected to ${hostLabel}, but 0 models were returned from /v1/models, /api/pricing, or /api/available_models. Add your model IDs in API & Models.`
        );
      } else {
        setSelectedModel((prev) =>
          mergedModels.some((m) => m.id === prev) ? prev : mergedModels[0].id
        );
      }
    } catch (err: unknown) {
      const errMessage = err instanceof Error ? err.message : 'Unable to sync models.';
      const isAuthFailure = /invalid api key|incorrect api key|unauthorized|401|enter your/i.test(
        errMessage
      );

      if (!isAuthFailure) {
        const fallbackData = await fetchCatalogFallbackModels(
          keyItem.baseUrl,
          keyItem.apiKey,
          keyItem.wafCookie
        );
        if (fallbackData.models.length > 0) {
          const seen = new Set<string>();
          const mergedModels: ModelOption[] = [];
          for (const m of [...fallbackData.models, ...buildCustomModelOptions(keyItem.customModels)]) {
            if (!seen.has(m.id)) {
              seen.add(m.id);
              mergedModels.push(m);
            }
          }
          setSyncedSourceUrl(fallbackData.sourceUrl || sanitizeBaseUrlInput(keyItem.baseUrl));
          setModels(mergedModels);
          setSelectedModel((prev) =>
            mergedModels.some((m) => m.id === prev) ? prev : mergedModels[0].id
          );
          setSyncError(null);
          return;
        }
      }

      const fallbackCustom = buildCustomModelOptions(keyItem.customModels);
      setModels(fallbackCustom);
      if (fallbackCustom.length > 0) {
        setSelectedModel((prev) =>
          fallbackCustom.some((m) => m.id === prev) ? prev : fallbackCustom[0].id
        );
      } else {
        setSelectedModel('');
      }
      setSyncedSourceUrl(null);
      setSyncError(errMessage);
    } finally {
      setIsSyncingModels(false);
    }
  }, [buildCustomModelOptions]);

  const guestCustomModelsRef = useRef<string[]>(guestCustomModels);
  guestCustomModelsRef.current = guestCustomModels;

  const syncModelsForActiveConnection = useCallback(async () => {
    if (isGuestMode) {
      await syncModelsForGuest(guestShareId, guestCustomModelsRef.current);
      return;
    }
    await syncModelsForKey(activeKeyObj);
  }, [isGuestMode, guestShareId, activeKeyObj, syncModelsForGuest, syncModelsForKey]);

  useEffect(() => {
    if (isGuestMode) {
      void syncModelsForGuest(guestShareId, guestCustomModelsRef.current);
      return;
    }
    void syncModelsForKey(activeKeyObj);
  }, [
    isGuestMode,
    guestShareId,
    activeKeyObj?.id,
    activeKeyObj?.apiKey,
    activeKeyObj?.baseUrl,
    activeKeyObj?.wafCookie,
    syncModelsForGuest,
    syncModelsForKey,
  ]);

  const handleTestModel = useCallback(
    async (modelId: string) => {
      if (!isGuestMode && (!activeKeyObj?.apiKey || !activeKeyObj?.baseUrl)) return;

      setModelTests((prev) => ({
        ...prev,
        [modelId]: { status: 'testing' },
      }));

      const result = isGuestMode
        ? await testModelOnGateway({
            baseUrl: '',
            rawApiKey: '',
            shareId: guestShareId,
            onShareUpdated: (updated) => {
              setGuestSharePass(updated);
              setGuestPassError(null);
            },
            model: modelId,
          })
        : await testModelOnGateway({
            baseUrl: activeKeyObj!.baseUrl,
            rawApiKey: activeKeyObj!.apiKey,
            rawWafCookie: activeKeyObj!.wafCookie,
            model: modelId,
          });

      if (result.ok) {
        setModelTests((prev) => ({
          ...prev,
          [modelId]: {
            status: 'ok',
            durationMs: result.durationMs,
            reply: result.reply,
            testedAt: Date.now(),
          },
        }));
      } else {
        setModelTests((prev) => ({
          ...prev,
          [modelId]: {
            status: 'error',
            durationMs: result.durationMs,
            error: result.error || 'Model did not respond',
            testedAt: Date.now(),
          },
        }));
      }
    },
    [isGuestMode, guestShareId, activeKeyObj]
  );

  const handleAddUserKey = async (
    label: string,
    apiKey: string,
    baseUrl: string,
    wafCookie?: string
  ) => {
    const cleanCookie = sanitizeWafCookie(wafCookie);
    const newEntry: SavedUserKey = {
      id: `key_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      label,
      apiKey: sanitizeApiKey(apiKey),
      baseUrl: sanitizeBaseUrlInput(baseUrl),
      ...(cleanCookie ? { wafCookie: cleanCookie } : {}),
    };
    setModelTests({});
    setSavedKeys((prev) => [newEntry, ...prev]);
    setActiveKeyId(newEntry.id);
  };

  const handleUpdateUserKey = async (
    id: string,
    label: string,
    apiKey: string,
    baseUrl: string,
    wafCookie?: string
  ) => {
    const cleanKey = sanitizeApiKey(apiKey);
    const cleanBase = sanitizeBaseUrlInput(baseUrl);
    const cleanCookie = sanitizeWafCookie(wafCookie);
    setModelTests({});
    setSavedKeys((prev) =>
      prev.map((item) =>
        item.id === id
          ? {
              ...item,
              label,
              apiKey: cleanKey,
              baseUrl: cleanBase,
              wafCookie: cleanCookie || undefined,
            }
          : item
      )
    );
    setActiveKeyId(id);
  };

  const handleRemoveUserKey = (id: string) => {
    setSavedKeys((prev) => {
      const next = prev.filter((k) => k.id !== id);
      if (id === activeKeyObj?.id) {
        setActiveKeyId(next[0]?.id || '');
        setModelTests({});
      }
      return next;
    });
  };

  const handleAddCustomModels = (rawInput: string) => {
    if (!isGuestMode && !activeKeyObj) return;
    const additions = rawInput
      .split(/[,;\n]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (additions.length === 0) return;

    if (isGuestMode) {
      setGuestCustomModels((prev) => Array.from(new Set([...prev, ...additions])));
    } else if (activeKeyObj) {
      setSavedKeys((prev) =>
        prev.map((item) => {
          if (item.id !== activeKeyObj.id) return item;
          const merged = Array.from(new Set([...(item.customModels || []), ...additions]));
          return { ...item, customModels: merged };
        })
      );
    }

    setModels((prev) => {
      const seen = new Set(prev.map((m) => m.id));
      const addedOptions: ModelOption[] = [];
      for (const id of additions) {
        if (!seen.has(id)) {
          seen.add(id);
          addedOptions.push({
            id,
            label: id,
            ownedBy: id.includes('/') ? id.split('/')[0] : 'openai',
          });
        }
      }
      return [...addedOptions, ...prev];
    });

    setSelectedModel((prev) => prev || additions[0]);
    if (syncError && /0 models/i.test(syncError)) {
      setSyncError(null);
    }
  };

  const handleRemoveCustomModel = (modelId: string) => {
    if (!isGuestMode && !activeKeyObj) return;
    if (isGuestMode) {
      setGuestCustomModels((prev) => prev.filter((id) => id !== modelId));
    } else if (activeKeyObj) {
      setSavedKeys((prev) =>
        prev.map((item) => {
          if (item.id !== activeKeyObj.id) return item;
          const nextCustom = (item.customModels || []).filter((id) => id !== modelId);
          return {
            ...item,
            customModels: nextCustom.length > 0 ? nextCustom : undefined,
          };
        })
      );
    }
    setModels((prev) => {
      const next = prev.filter((m) => m.id !== modelId);
      if (selectedModel === modelId) {
        setSelectedModel(next[0]?.id || '');
      }
      return next;
    });
  };

  const handleInlineConnect = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inlineBaseUrl.trim() || !inlineKeyInput.trim()) return;
    await handleAddUserKey(
      inlineLabel.trim() || `Connection ${savedKeys.length + 1}`,
      inlineKeyInput.trim(),
      inlineBaseUrl.trim(),
      inlineWafCookie.trim() || undefined
    );
    setInlineLabel('');
    setInlineKeyInput('');
    setInlineWafCookie('');
    setShowInlineCookieField(false);
  };

  useEffect(() => {
    const source = new EventSource(
      resolveWorkerEventSourceUrl(
        `/api/inbox/stream?workspaceId=${encodeURIComponent(workspaceId)}`,
        workerConfig
      )
    );

    source.addEventListener('snapshot', (e: MessageEvent) => {
      try {
        const data = JSON.parse(e.data);
        if (Array.isArray(data.tasks)) setInboxTasks(data.tasks);
      } catch {
        // Ignore
      }
    });

    source.addEventListener('task_created', (e: MessageEvent) => {
      try {
        const task: InboundAgentTask = JSON.parse(e.data);
        setInboxTasks((prev) => [task, ...prev.filter((t) => t.id !== task.id)]);
      } catch {
        // Ignore
      }
    });

    source.addEventListener('task_delta', (e: MessageEvent) => {
      try {
        const { id, contentDelta, thinkingDelta } = JSON.parse(e.data);
        setInboxTasks((prev) =>
          prev.map((t) =>
            t.id === id
              ? {
                  ...t,
                  output: (t.output || '') + (contentDelta || ''),
                  thinking: (t.thinking || '') + (thinkingDelta || ''),
                }
              : t
          )
        );
      } catch {
        // Ignore
      }
    });

    source.addEventListener('task_updated', (e: MessageEvent) => {
      try {
        const updated: InboundAgentTask = JSON.parse(e.data);
        setInboxTasks((prev) => prev.map((t) => (t.id === updated.id ? updated : t)));
      } catch {
        // Ignore
      }
    });

    source.addEventListener('task_deleted', (e: MessageEvent) => {
      try {
        const { id } = JSON.parse(e.data);
        setInboxTasks((prev) => prev.filter((t) => t.id !== id));
      } catch {
        // Ignore
      }
    });

    return () => {
      source.close();
    };
  }, [workspaceId, workerConfig]);

  const selectedRole =
    allRoles.find((r) => r.id === selectedRoleId) || BUILT_IN_ROLES[0];


  const scrollToBottom = useCallback((behavior: ScrollBehavior = 'smooth') => {
    userScrolledUpRef.current = false;
    setShowJumpToBottom(false);
    const el = scrollContainerRef.current;
    if (el) {
      programmaticScrollRef.current = true;
      el.scrollTo({ top: el.scrollHeight, behavior });
      lastScrollTopRef.current = el.scrollHeight;
      window.setTimeout(() => {
        programmaticScrollRef.current = false;
      }, behavior === 'smooth' ? 320 : 50);
      return;
    }
    messagesEndRef.current?.scrollIntoView({ behavior, block: 'end' });
  }, []);

  const handleStageScroll = useCallback(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const currentScrollTop = el.scrollTop;
    const distanceFromBottom = el.scrollHeight - currentScrollTop - el.clientHeight;
    const hasMessages = Boolean(activeConversation?.messages.length);

    setShowJumpToBottom(hasMessages && distanceFromBottom > 120);

    if (!programmaticScrollRef.current) {
      if (currentScrollTop < lastScrollTopRef.current - 6 && distanceFromBottom > 48) {
        userScrolledUpRef.current = true;
      } else if (distanceFromBottom <= 48) {
        userScrolledUpRef.current = false;
      }
    }

    lastScrollTopRef.current = currentScrollTop;
  }, [activeConversation?.messages.length]);

  const handleToggleStickyScroll = useCallback(() => {
    setStickyScroll((prev) => {
      const next = !prev;
      stickyScrollRef.current = next;
      if (next) {
        userScrolledUpRef.current = false;
        if (isStreaming) {
          requestAnimationFrame(() => scrollToBottom('smooth'));
        }
      }
      return next;
    });
  }, [isStreaming, scrollToBottom]);

  useEffect(() => {
    userScrolledUpRef.current = false;
    requestAnimationFrame(() => {
      const el = scrollContainerRef.current;
      if (!el) return;
      const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
      setShowJumpToBottom(Boolean(activeConversation?.messages.length) && distanceFromBottom > 120);
    });
  }, [activeId, activeConversation?.messages.length]);

  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;

    if (isStreaming && stickyScroll && !userScrolledUpRef.current) {
      programmaticScrollRef.current = true;
      el.scrollTop = el.scrollHeight;
      lastScrollTopRef.current = el.scrollTop;
      setShowJumpToBottom(false);
      const frame = requestAnimationFrame(() => {
        programmaticScrollRef.current = false;
      });
      return () => cancelAnimationFrame(frame);
    }

    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    setShowJumpToBottom(Boolean(activeConversation?.messages.length) && distanceFromBottom > 120);
  }, [activeConversation?.messages, isStreaming, stickyScroll]);

  const handleInstallClick = useCallback(async () => {
    if (canPromptDirectly) {
      const result = await promptInstallApp();
      if (result === 'manual') {
        setInstallModalOpen(true);
      }
      return;
    }
    setInstallModalOpen(true);
  }, [canPromptDirectly, promptInstallApp]);

  const applyRunStateToConversations = useCallback(
    (run: BackgroundChatRunState) => {
      setConversations((prev) => {
        let changed = false;
        const next = prev.map((c) => {
          const hasMatchingMsg =
            c.id === run.conversationId ||
            c.messages.some(
              (m) => m.runId === run.runId || m.id === run.assistantMsgId
            );
          if (!hasMatchingMsg) return c;

          const updatedMessages = c.messages.map((m) => {
            if (m.runId !== run.runId && m.id !== run.assistantMsgId) return m;
            changed = true;
            const nextContent = run.content || m.content;
            const nextThinking = run.thinking || m.thinking;
            const nextSecs = run.thinkingSeconds || m.thinkingSeconds;

            if (run.status === 'running') {
              return {
                ...m,
                runId: run.runId,
                content: nextContent,
                thinking: nextThinking,
                thinkingSeconds: nextSecs || undefined,
                isStreaming: true,
                interrupted: false,
                error: undefined,
              };
            }

            if (run.status === 'done') {
              return {
                ...m,
                runId: run.runId,
                content: nextContent,
                thinking: nextThinking,
                thinkingSeconds: nextSecs || undefined,
                isStreaming: false,
                interrupted: false,
                error: undefined,
              };
            }

            if (run.status === 'cancelled') {
              return {
                ...m,
                runId: run.runId,
                content: nextContent,
                thinking: nextThinking,
                thinkingSeconds: nextSecs || undefined,
                isStreaming: false,
                interrupted: true,
                error: undefined,
              };
            }

            // status === 'failed'
            const hasPartial = Boolean(
              (nextContent || '').trim() || (nextThinking || '').trim()
            );
            return {
              ...m,
              runId: run.runId,
              content: nextContent,
              thinking: nextThinking,
              thinkingSeconds: nextSecs || undefined,
              isStreaming: false,
              interrupted: hasPartial,
              error: run.error || 'Something went wrong.',
            };
          });

          return {
            ...c,
            messages: updatedMessages,
            ...(run.status !== 'running' ? { updatedAt: run.updatedAt || Date.now() } : {}),
          };
        });

        if (!changed) return prev;
        if (run.status !== 'running' || document.visibilityState === 'hidden') {
          persistConversationsSnapshot(next);
        }
        return next;
      });

      if (
        run.status === 'done' &&
        run.conversationId === activeIdRef.current &&
        typeof window !== 'undefined' &&
        window.innerWidth >= 1280
      ) {
        const project = extractWebsiteProjectFromText(run.assistantMsgId, run.content);
        if (project && project.previewable) {
          setActiveArtifact((curr) => {
            if (curr) return curr;
            setActiveArtifactTab('preview');
            setActiveArtifactFilePath(project.entryHtmlPath || project.files[0]?.path);
            return {
              id: project.id,
              title: project.title,
              language: project.hasTypeScript ? 'tsx' : 'html',
              content: project.files[0]?.content || '',
              previewable: true,
              filePath: project.entryHtmlPath || project.files[0]?.path,
              project,
            };
          });
        } else {
          const extracted = extractArtifactsFromText(run.assistantMsgId, run.content);
          const firstPreviewable = extracted.find((a) => a.previewable);
          if (firstPreviewable) {
            setActiveArtifact((curr) => curr || firstPreviewable);
          }
        }
      }
    },
    [persistConversationsSnapshot]
  );

  const runDirectBrowserStreamFallback = useCallback(
    async (params: {
      convId: string;
      assistantMsgId: string;
      payloadMessages: { role: 'system' | 'user' | 'assistant'; content: string }[];
      modelToUse: string;
      roleToUse: AgentRole;
      userKey: SavedUserKey;
      baseContent: string;
      baseThinking: string;
      baseSeconds: number;
    }) => {
      const {
        convId,
        assistantMsgId,
        payloadMessages,
        modelToUse,
        roleToUse,
        userKey,
        baseContent,
        baseThinking,
        baseSeconds,
      } = params;

      localStreamControllersRef.current.get(convId)?.abort();
      const controller = new AbortController();
      localStreamControllersRef.current.set(convId, controller);

      // Clear detached runId immediately so background reconciliation never overwrites active browser fallback
      setConversations((prev) =>
        prev.map((c) =>
          c.id === convId
            ? {
                ...c,
                messages: c.messages.map((m) =>
                  m.id === assistantMsgId
                    ? { ...m, runId: undefined, isStreaming: true, error: undefined }
                    : m
                ),
              }
            : c
        )
      );

      let rafId: number | null = null;
      let bgTimerId: number | null = null;
      let accumulatedContent = baseContent;
      let accumulatedThinking = baseThinking;
      const startedThinkingAt = Date.now();
      let recordedThinkingSec = baseSeconds;
      let hasStartedContent = Boolean(baseContent.trim());

      const tickInterval = window.setInterval(() => {
        if (!hasStartedContent) {
          const sec =
            baseSeconds + Math.max(1, Math.round((Date.now() - startedThinkingAt) / 1000));
          recordedThinkingSec = sec;
          if (convId === activeIdRef.current) {
            setLiveThinkingSec(sec);
          }
        }
      }, 1000);

      const commitLocalState = (done = false, interrupted = false) => {
        setConversations((prev) => {
          const next = prev.map((c) =>
            c.id === convId
              ? {
                  ...c,
                  messages: c.messages.map((m) =>
                    m.id === assistantMsgId
                      ? {
                          ...m,
                          runId: undefined,
                          content: accumulatedContent,
                          thinking: accumulatedThinking,
                          thinkingSeconds: recordedThinkingSec || undefined,
                          ...(done
                            ? {
                                isStreaming: false,
                                interrupted,
                                error: undefined,
                              }
                            : { isStreaming: true, error: undefined }),
                        }
                      : m
                  ),
                  ...(done ? { updatedAt: Date.now() } : {}),
                }
              : c
          );
          if (done || document.visibilityState === 'hidden') {
            persistConversationsSnapshot(next);
          }
          return next;
        });
      };

      const cancelPendingFlush = () => {
        if (rafId !== null) {
          cancelAnimationFrame(rafId);
          rafId = null;
        }
        if (bgTimerId !== null) {
          window.clearTimeout(bgTimerId);
          bgTimerId = null;
        }
      };

      const scheduleStreamFlush = () => {
        if (document.visibilityState === 'hidden') {
          if (bgTimerId !== null) return;
          bgTimerId = window.setTimeout(() => {
            bgTimerId = null;
            commitLocalState(false);
          }, 220);
          return;
        }
        if (rafId !== null) return;
        rafId = requestAnimationFrame(() => {
          rafId = null;
          commitLocalState(false);
        });
      };

      const splitter = createThinkStreamSplitter({
        onContent: (cleanDelta) => {
          if (!hasStartedContent && cleanDelta.trim()) {
            hasStartedContent = true;
            recordedThinkingSec =
              baseSeconds + Math.max(1, Math.round((Date.now() - startedThinkingAt) / 1000));
            if (convId === activeIdRef.current) {
              setLiveThinkingSec(recordedThinkingSec);
            }
          }
          accumulatedContent += cleanDelta;
          scheduleStreamFlush();
        },
        onThinking: (cleanThought) => {
          if (!hasStartedContent) {
            recordedThinkingSec =
              baseSeconds + Math.max(1, Math.round((Date.now() - startedThinkingAt) / 1000));
          }
          accumulatedThinking += cleanThought;
          scheduleStreamFlush();
        },
      });

      try {
        await streamChatFromGateway({
          baseUrl: userKey.baseUrl,
          rawApiKey: userKey.apiKey,
          rawWafCookie: userKey.wafCookie,
          model: modelToUse,
          messages: payloadMessages,
          systemPrompt: withThinkingInstruction(roleToUse.instructions, fastReplies),
          temperature: roleToUse.temperature,
          reasoningEffort: 'low',
          signal: controller.signal,
          onContent: (delta) => splitter.pushContent(delta),
          onThinking: (delta) => {
            if (
              accumulatedThinking &&
              !accumulatedThinking.endsWith('\n') &&
              delta.startsWith('-')
            ) {
              splitter.pushNativeThinking(`\n${delta}`);
            } else {
              splitter.pushNativeThinking(delta);
            }
          },
        });

        splitter.flush();
        cancelPendingFlush();
        commitLocalState(true, false);

        if (convId === activeIdRef.current && window.innerWidth >= 1280) {
          const project = extractWebsiteProjectFromText(assistantMsgId, accumulatedContent);
          if (project && project.previewable) {
            setActiveArtifactTab('preview');
            setActiveArtifactFilePath(project.entryHtmlPath || project.files[0]?.path);
            setActiveArtifact({
              id: project.id,
              title: project.title,
              language: project.hasTypeScript ? 'tsx' : 'html',
              content: project.files[0]?.content || '',
              previewable: true,
              filePath: project.entryHtmlPath || project.files[0]?.path,
              project,
            });
          } else {
            const extracted = extractArtifactsFromText(assistantMsgId, accumulatedContent);
            const firstPreviewable = extracted.find((a) => a.previewable);
            if (firstPreviewable) {
              setActiveArtifactTab(undefined);
              setActiveArtifactFilePath(undefined);
              setActiveArtifact(firstPreviewable);
            }
          }
        }
      } catch (err: unknown) {
        splitter.flush();
        cancelPendingFlush();
        if (controller.signal.aborted) {
          commitLocalState(true, true);
        } else {
          const message = err instanceof Error ? err.message : 'Something went wrong.';
          const hasPartialProgress = Boolean(
            accumulatedContent.trim() || accumulatedThinking.trim()
          );
          setConversations((prev) => {
            const next = prev.map((c) =>
              c.id === convId
                ? {
                    ...c,
                    messages: c.messages.map((m) =>
                      m.id === assistantMsgId
                        ? {
                            ...m,
                            runId: undefined,
                            content: accumulatedContent,
                            thinking: accumulatedThinking,
                            thinkingSeconds: recordedThinkingSec || undefined,
                            isStreaming: false,
                            interrupted: hasPartialProgress,
                            error: message,
                          }
                        : m
                    ),
                    updatedAt: Date.now(),
                  }
                : c
            );
            persistConversationsSnapshot(next);
            return next;
          });
        }
      } finally {
        window.clearInterval(tickInterval);
        if (localStreamControllersRef.current.get(convId) === controller) {
          localStreamControllersRef.current.delete(convId);
        }
      }
    },
    [fastReplies, persistConversationsSnapshot]
  );

  const attachToBackgroundRun = useCallback(
    (
      convId: string,
      assistantMsgId: string,
      runId: string,
      firewallFallback?: () => Promise<void>
    ) => {
      if (attachedRunStreamsRef.current.has(runId)) {
        return;
      }

      const sseController = new AbortController();
      attachedRunStreamsRef.current.set(runId, sseController);

      let rafId: number | null = null;
      let bgTimerId: number | null = null;
      let fallbackPollId: number | null = null;
      let pollInFlight = false;
      let finishedHandled = false;
      let lastSseActivityAt = Date.now();
      let sseContent = '';
      let sseThinking = '';
      let polledContent = '';
      let polledThinking = '';
      let recordedThinkingSec = 0;

      const getMergedContent = () =>
        polledContent.length > sseContent.length ? polledContent : sseContent;
      const getMergedThinking = () =>
        polledThinking.length > sseThinking.length ? polledThinking : sseThinking;

      const cancelPendingFlush = () => {
        if (rafId !== null) {
          cancelAnimationFrame(rafId);
          rafId = null;
        }
        if (bgTimerId !== null) {
          window.clearTimeout(bgTimerId);
          bgTimerId = null;
        }
      };

      const stopFallbackPoller = () => {
        if (fallbackPollId !== null) {
          window.clearInterval(fallbackPollId);
          fallbackPollId = null;
        }
      };

      const commitLiveProgress = () => {
        const nextContent = getMergedContent();
        const nextThinking = getMergedThinking();
        if (convId === activeIdRef.current && recordedThinkingSec > 0) {
          setLiveThinkingSec(recordedThinkingSec);
        }
        setConversations((prev) => {
          const next = prev.map((c) =>
            c.id === convId
              ? {
                  ...c,
                  messages: c.messages.map((m) =>
                    m.runId === runId || m.id === assistantMsgId
                      ? {
                          ...m,
                          runId,
                          content: nextContent,
                          thinking: nextThinking,
                          thinkingSeconds: recordedThinkingSec || m.thinkingSeconds,
                          isStreaming: true,
                          interrupted: false,
                          error: undefined,
                        }
                      : m
                  ),
                }
              : c
          );
          if (document.visibilityState === 'hidden') {
            persistConversationsSnapshot(next);
          }
          return next;
        });
      };

      const scheduleLiveFlush = () => {
        if (document.visibilityState === 'hidden') {
          if (bgTimerId !== null) return;
          bgTimerId = window.setTimeout(() => {
            bgTimerId = null;
            commitLiveProgress();
          }, 250);
          return;
        }
        if (rafId !== null) return;
        rafId = requestAnimationFrame(() => {
          rafId = null;
          commitLiveProgress();
        });
      };

      let usedFirewallFallback = false;

      const handleFinishedRun = (run: BackgroundChatRunState) => {
        if (finishedHandled) return;
        finishedHandled = true;
        cancelPendingFlush();
        stopFallbackPoller();
        const errText = run.error || '';
        const shouldFallbackToBrowser =
          run.status === 'failed' &&
          !run.content.trim() &&
          Boolean(firewallFallback) &&
          (isFirewallErrorString(errText) || isAuthKeyErrorString(errText));

        if (shouldFallbackToBrowser) {
          usedFirewallFallback = true;
          return;
        }
        applyRunStateToConversations(run);
      };

      // Active 1s fallback poller kicks in only if SSE stops delivering frames (e.g. proxy buffering)
      fallbackPollId = window.setInterval(() => {
        if (sseController.signal.aborted || finishedHandled || pollInFlight) return;
        if (Date.now() - lastSseActivityAt < 1100) return;

        pollInFlight = true;
        void (async () => {
          try {
            const latest = await fetchBackgroundChatRun(runId);
            if (!latest || sseController.signal.aborted || finishedHandled) return;
            lastSseActivityAt = Date.now();

            if (latest.status !== 'running') {
              handleFinishedRun(latest);
              sseController.abort();
              return;
            }

            let changed = false;
            if ((latest.content || '').length > polledContent.length) {
              polledContent = latest.content || '';
              changed = true;
            }
            if ((latest.thinking || '').length > polledThinking.length) {
              polledThinking = latest.thinking || '';
              changed = true;
            }
            if ((latest.thinkingSeconds || 0) > recordedThinkingSec) {
              recordedThinkingSec = latest.thinkingSeconds || 0;
              changed = true;
            }

            if (changed) {
              scheduleLiveFlush();
            }
          } catch {
            // Keep silent; SSE or next poll will pick up
          } finally {
            pollInFlight = false;
          }
        })();
      }, 1000);

      void (async () => {
        try {
          const outcome = await subscribeToBackgroundChatRun(
            runId,
            {
              onSnapshot: (run) => {
                lastSseActivityAt = Date.now();
                sseContent = run.content || '';
                sseThinking = run.thinking || '';
                if ((run.thinkingSeconds || 0) > recordedThinkingSec) {
                  recordedThinkingSec = run.thinkingSeconds || 0;
                }
                cancelPendingFlush();
                commitLiveProgress();
              },
              onDelta: ({ contentDelta, thinkingDelta, thinkingSeconds }) => {
                lastSseActivityAt = Date.now();
                if (contentDelta) sseContent += contentDelta;
                if (thinkingDelta) sseThinking += thinkingDelta;
                if (thinkingSeconds > 0 && thinkingSeconds >= recordedThinkingSec) {
                  recordedThinkingSec = thinkingSeconds;
                  if (convId === activeIdRef.current && !contentDelta && !thinkingDelta) {
                    setLiveThinkingSec(thinkingSeconds);
                    return;
                  }
                }
                scheduleLiveFlush();
              },
              onFinished: (run) => {
                lastSseActivityAt = Date.now();
                handleFinishedRun(run);
              },
            },
            sseController.signal
          );

          if (usedFirewallFallback && firewallFallback) {
            await firewallFallback();
            return;
          }

          if (outcome === 'not_found' && !finishedHandled) {
            setConversations((prev) => {
              const next = prev.map((c) =>
                c.id === convId
                  ? {
                      ...c,
                      messages: c.messages.map((m) =>
                        m.runId === runId || m.id === assistantMsgId
                          ? {
                              ...m,
                              isStreaming: false,
                              interrupted: true,
                            }
                          : m
                      ),
                    }
                  : c
              );
              persistConversationsSnapshot(next);
              return next;
            });
          }
        } catch {
          cancelPendingFlush();
          if (finishedHandled) return;
          // If the browser tab went into mobile background suspension or Wi-Fi blipped,
          // the backend job is STILL running! Never mark failed — reconcile when visible.
          if (!sseController.signal.aborted && document.visibilityState === 'visible') {
            window.setTimeout(async () => {
              try {
                const latest = await fetchBackgroundChatRun(runId);
                if (!latest) return;
                if (latest.status === 'running') {
                  attachToBackgroundRun(convId, assistantMsgId, runId);
                } else {
                  applyRunStateToConversations(latest);
                }
              } catch {
                // Will reconcile automatically on focus / online / visibilitychange
              }
            }, 1200);
          }
        } finally {
          stopFallbackPoller();
          if (attachedRunStreamsRef.current.get(runId) === sseController) {
            attachedRunStreamsRef.current.delete(runId);
          }
        }
      })();
    },
    [applyRunStateToConversations, persistConversationsSnapshot]
  );

  const reconcileWorkspaceRuns = useCallback(async () => {
    if (reconcilingRunsRef.current) return;
    if (conversationsRef.current.length === 0) return;

    reconcilingRunsRef.current = true;
    try {
      const serverRuns = await fetchWorkspaceChatRuns(workspaceId);
      const runsById = new Map(serverRuns.map((r) => [r.runId, r]));
      const runsByMsgKey = new Map(
        serverRuns.map((r) => [`${r.conversationId}:${r.assistantMsgId}`, r])
      );

      const missingStreamingTargets: Array<{ convId: string; msgId: string; runId: string }> =
        [];

      for (const conv of conversationsRef.current) {
        if (localStreamControllersRef.current.has(conv.id)) continue;
        for (const msg of conv.messages) {
          if (msg.role !== 'assistant') continue;
          const serverRun =
            (msg.runId ? runsById.get(msg.runId) : undefined) ||
            runsByMsgKey.get(`${conv.id}:${msg.id}`);
          if (serverRun) {
            const shouldApply =
              msg.isStreaming ||
              (serverRun.status === 'done' &&
                (msg.interrupted || serverRun.content.length > msg.content.length)) ||
              serverRun.content.length > msg.content.length;

            if (shouldApply) {
              applyRunStateToConversations(serverRun);
            }
            if (serverRun.status === 'running') {
              attachToBackgroundRun(conv.id, msg.id, serverRun.runId);
            }
          } else if (msg.isStreaming && msg.runId) {
            missingStreamingTargets.push({
              convId: conv.id,
              msgId: msg.id,
              runId: msg.runId,
            });
          }
        }
      }

      for (const missing of missingStreamingTargets) {
        const directCheck = await fetchBackgroundChatRun(missing.runId);
        if (directCheck) {
          applyRunStateToConversations(directCheck);
          if (directCheck.status === 'running') {
            attachToBackgroundRun(missing.convId, missing.msgId, directCheck.runId);
          }
        } else {
          setConversations((prev) => {
            const next = prev.map((c) =>
              c.id === missing.convId
                ? {
                    ...c,
                    messages: c.messages.map((m) =>
                      m.id === missing.msgId
                        ? {
                            ...m,
                            isStreaming: false,
                            interrupted: true,
                          }
                        : m
                    ),
                  }
                : c
            );
            persistConversationsSnapshot(next);
            return next;
          });
        }
      }
      const serverTasks = await fetchWorkspaceTasks(workspaceId);
      if (serverTasks.length > 0) {
        setInboxTasks(serverTasks);
      }
    } catch {
      // Ignore transient offline sync errors; will retry on online / focus
    } finally {
      reconcilingRunsRef.current = false;
    }
  }, [
    workspaceId,
    applyRunStateToConversations,
    attachToBackgroundRun,
    persistConversationsSnapshot,
  ]);

  const reconcileInboxTasks = useCallback(async () => {
    try {
      const serverTasks = await fetchWorkspaceTasks(workspaceId);
      setInboxTasks(serverTasks);
    } catch {
      // Ignore transient offline errors
    }
  }, [workspaceId]);

  const refreshWorkerHealth = useCallback(async (): Promise<WorkerHealthStatus | null> => {
    try {
      const health = await fetchWorkerHealth(workerConfig);
      setWorkerHealth(health);
      return health;
    } catch {
      setWorkerHealth(null);
      return null;
    }
  }, [workerConfig]);

  useEffect(() => {
    if (!isOnline) {
      setWorkerHealth(null);
      return;
    }
    void refreshWorkerHealth();
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void refreshWorkerHealth();
      }
    }, 60000);
    return () => window.clearInterval(timer);
  }, [isOnline, refreshWorkerHealth]);

  const handleSaveWorkerConfig = useCallback(
    (nextCfg: WorkerConnectionConfig, verifiedHealth?: WorkerHealthStatus | null) => {
      const normalized = saveWorkerConnectionConfig(nextCfg);
      setWorkerConfig(normalized);
      if (verifiedHealth !== undefined) {
        setWorkerHealth(verifiedHealth);
      } else {
        void fetchWorkerHealth(normalized)
          .then((health) => setWorkerHealth(health))
          .catch(() => setWorkerHealth(null));
      }
      void reconcileWorkspaceRuns();
      void reconcileInboxTasks();
      if (savedKeys.length > 0) {
        void refreshOwnerShares();
      }
    },
    [reconcileWorkspaceRuns, reconcileInboxTasks, savedKeys.length, refreshOwnerShares]
  );

  useEffect(() => {
    void reconcileWorkspaceRuns();
    void reconcileInboxTasks();

    const handleVisibleSync = () => {
      if (document.visibilityState === 'visible') {
        void reconcileWorkspaceRuns();
        void reconcileInboxTasks();
      }
    };

    const handleResumeSync = () => {
      void reconcileWorkspaceRuns();
      void reconcileInboxTasks();
    };

    document.addEventListener('visibilitychange', handleVisibleSync);
    window.addEventListener('pageshow', handleResumeSync);
    window.addEventListener('focus', handleResumeSync);
    window.addEventListener('online', handleResumeSync);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibleSync);
      window.removeEventListener('pageshow', handleResumeSync);
      window.removeEventListener('focus', handleResumeSync);
      window.removeEventListener('online', handleResumeSync);
    };
  }, [reconcileWorkspaceRuns, reconcileInboxTasks]);

  const anyTaskActive = inboxTasks.some(
    (t) => t.status === 'running' || t.status === 'queued' || t.status === 'scheduled'
  );

  useEffect(() => {
    if (!anyConversationStreaming && !anyTaskActive) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        if (anyConversationStreaming) {
          void reconcileWorkspaceRuns();
        }
        if (anyTaskActive) {
          void reconcileInboxTasks();
        }
      }
    }, 5000);
    return () => window.clearInterval(timer);
  }, [anyConversationStreaming, anyTaskActive, reconcileWorkspaceRuns, reconcileInboxTasks]);

  const streamAgentResponse = useCallback(
    async (
      convId: string,
      historyMessages: ChatMessage[],
      modelToUse: string,
      roleToUse: AgentRole,
      connection:
        | { mode: 'guest'; shareId: string }
        | { mode: 'key'; userKey: SavedUserKey },
      resumeTarget?: {
        msgId: string;
        existingContent: string;
        existingThinking: string;
        existingSeconds: number;
      }
    ) => {
      const assistantMsgId =
        resumeTarget?.msgId || `msg_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const baseSeconds = resumeTarget?.existingSeconds || 0;
      const baseContent = resumeTarget?.existingContent || '';
      const baseThinking = resumeTarget?.existingThinking || '';
      const useLocalOnly =
        connection.mode === 'key' && isLocalOnlyBaseUrl(connection.userKey.baseUrl);
      const runId = useLocalOnly
        ? undefined
        : `run_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

      setLiveThinkingSec(baseSeconds);
      userScrolledUpRef.current = false;

      if (resumeTarget) {
        setConversations((prev) => {
          const next = prev.map((c) =>
            c.id === convId
              ? {
                  ...c,
                  messages: c.messages.map((m) =>
                    m.id === assistantMsgId
                      ? {
                          ...m,
                          runId,
                          isStreaming: true,
                          interrupted: false,
                          error: undefined,
                        }
                      : m
                  ),
                  updatedAt: Date.now(),
                }
              : c
          );
          persistConversationsSnapshot(next);
          return next;
        });
      } else {
        const initialAssistantMessage: ChatMessage = {
          id: assistantMsgId,
          role: 'assistant',
          content: '',
          thinking: '',
          thinkingSeconds: 0,
          model: modelToUse,
          createdAt: Date.now(),
          isStreaming: true,
          interrupted: false,
          runId,
        };

        setConversations((prev) => {
          const next = prev.map((c) =>
            c.id === convId
              ? {
                  ...c,
                  messages: [...historyMessages, initialAssistantMessage],
                  updatedAt: Date.now(),
                }
              : c
          );
          persistConversationsSnapshot(next);
          return next;
        });
      }

      if (stickyScrollRef.current) {
        requestAnimationFrame(() => scrollToBottom('smooth'));
      }

      const payloadMessages: { role: 'system' | 'user' | 'assistant'; content: string }[] =
        historyMessages.map((m) => {
          let fullText = m.content;
          if (m.attachments && m.attachments.length > 0) {
            const attBlocks = m.attachments
              .map((a) => `--- File: ${a.name} ---\n${a.content}\n--- End File ---`)
              .join('\n\n');
            fullText = fullText ? `${attBlocks}\n\n${fullText}` : attBlocks;
          }
          return {
            role: m.role,
            content: fullText,
          };
        });

      if (resumeTarget && baseContent.trim()) {
        payloadMessages.push({
          role: 'assistant',
          content: baseContent,
        });
        payloadMessages.push({
          role: 'user',
          content:
            'Continue directly from the exact character where your previous output stopped. Do not repeat earlier code or text; finish the remaining output cleanly.',
        });
      }

      if (connection.mode === 'guest') {
        try {
          await startBackgroundChatRun({
            runId: runId!,
            workspaceId,
            conversationId: convId,
            assistantMsgId,
            baseUrl: '',
            rawApiKey: '',
            shareId: connection.shareId,
            onShareUpdated: (updated) => {
              setGuestSharePass(updated);
              setGuestPassError(null);
            },
            model: modelToUse,
            messages: payloadMessages,
            systemPrompt: withThinkingInstruction(roleToUse.instructions, fastReplies),
            temperature: roleToUse.temperature,
            reasoningEffort: 'low',
            initialContent: baseContent,
            initialThinking: baseThinking,
            baseThinkingSeconds: baseSeconds,
          });

          // Never fall back to browser-direct streaming in Guest Mode so raw keys never leave the server
          attachToBackgroundRun(convId, assistantMsgId, runId!);
        } catch (err: unknown) {
          const message = err instanceof Error ? err.message : 'Unable to start request.';
          setConversations((prev) => {
            const next = prev.map((c) =>
              c.id === convId
                ? {
                    ...c,
                    messages: c.messages.map((m) =>
                      m.id === assistantMsgId
                        ? {
                            ...m,
                            runId: undefined,
                            isStreaming: false,
                            interrupted: Boolean(baseContent.trim() || baseThinking.trim()),
                            error: message,
                          }
                        : m
                    ),
                    updatedAt: Date.now(),
                  }
                : c
            );
            persistConversationsSnapshot(next);
            return next;
          });
        }
        return;
      }

      const { userKey } = connection;

      if (useLocalOnly || !runId) {
        await runDirectBrowserStreamFallback({
          convId,
          assistantMsgId,
          payloadMessages,
          modelToUse,
          roleToUse,
          userKey,
          baseContent,
          baseThinking,
          baseSeconds,
        });
        return;
      }

      const effectiveBaseUrl =
        syncedSourceUrl &&
        isAgentRouterFamilyHost(userKey.baseUrl) &&
        isAgentRouterFamilyHost(syncedSourceUrl)
          ? syncedSourceUrl
          : userKey.baseUrl;
      const effectiveUserKey: SavedUserKey =
        effectiveBaseUrl !== userKey.baseUrl
          ? { ...userKey, baseUrl: effectiveBaseUrl }
          : userKey;

      try {
        await startBackgroundChatRun({
          runId,
          workspaceId,
          conversationId: convId,
          assistantMsgId,
          baseUrl: effectiveUserKey.baseUrl,
          rawApiKey: effectiveUserKey.apiKey,
          rawWafCookie: effectiveUserKey.wafCookie,
          model: modelToUse,
          messages: payloadMessages,
          systemPrompt: withThinkingInstruction(roleToUse.instructions, fastReplies),
          temperature: roleToUse.temperature,
          reasoningEffort: 'low',
          initialContent: baseContent,
          initialThinking: baseThinking,
          baseThinkingSeconds: baseSeconds,
        });

        attachToBackgroundRun(convId, assistantMsgId, runId, () =>
          runDirectBrowserStreamFallback({
            convId,
            assistantMsgId,
            payloadMessages,
            modelToUse,
            roleToUse,
            userKey: effectiveUserKey,
            baseContent,
            baseThinking,
            baseSeconds,
          })
        );
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : 'Unable to start request.';
        setConversations((prev) => {
          const next = prev.map((c) =>
            c.id === convId
              ? {
                  ...c,
                  messages: c.messages.map((m) =>
                    m.id === assistantMsgId
                      ? {
                          ...m,
                          runId: undefined,
                          isStreaming: false,
                          interrupted: Boolean(baseContent.trim() || baseThinking.trim()),
                          error: message,
                        }
                      : m
                  ),
                  updatedAt: Date.now(),
                }
              : c
          );
          persistConversationsSnapshot(next);
          return next;
        });
      }
    },
    [
      workspaceId,
      fastReplies,
      syncedSourceUrl,
      scrollToBottom,
      persistConversationsSnapshot,
      attachToBackgroundRun,
      runDirectBrowserStreamFallback,
    ]
  );

  const handleSend = useCallback(
    (overridePrompt?: string) => {
      if (isGuestMode) {
        if (guestPassBlockedReason) {
          openKeyModelsModal('shares');
          return;
        }
      } else if (!activeKeyObj) {
        openKeyModelsModal('keys');
        return;
      }

      if (!selectedModel) {
        openKeyModelsModal('models');
        return;
      }

      const text = (overridePrompt !== undefined ? overridePrompt : input).trim();
      if ((!text && attachments.length === 0) || isStreaming || !activeConversation) return;

      const userMessage: ChatMessage = {
        id: `msg_${Date.now()}_u`,
        role: 'user',
        content: text,
        attachments:
          overridePrompt !== undefined
            ? undefined
            : attachments.length
              ? attachments
              : undefined,
        createdAt: Date.now(),
      };

      const nextMessages = [...activeConversation.messages, userMessage];
      const shouldAutoTitle =
        activeConversation.messages.length === 0 ||
        !activeConversation.title ||
        activeConversation.title === 'New chat';
      const nextTitle = shouldAutoTitle
        ? buildSmartSubject(text, attachments[0]?.name)
        : activeConversation.title;

      setConversations((prev) =>
        prev.map((c) =>
          c.id === activeConversation.id
            ? {
                ...c,
                title: nextTitle,
                model: selectedModel,
                roleId: selectedRole.id,
                messages: nextMessages,
                updatedAt: Date.now(),
              }
            : c
        )
      );

      if (overridePrompt === undefined) {
        setInput('');
        setAttachments([]);
      }

      const currentlyOffline =
        !isOnline || (typeof navigator !== 'undefined' && navigator.onLine === false);

      if (currentlyOffline) {
        const queuedChat: OfflineOutboxItem = {
          id: `out_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          kind: 'chat',
          createdAt: Date.now(),
          conversationId: activeConversation.id,
          userMessageId: userMessage.id,
          title: nextTitle,
          prompt: text,
          model: selectedModel,
          roleId: selectedRole.id,
          systemPrompt: selectedRole.instructions,
        };
        setOfflineOutbox((prev) => [...prev, queuedChat]);
        return;
      }

      void streamAgentResponse(
        activeConversation.id,
        nextMessages,
        selectedModel,
        selectedRole,
        isGuestMode
          ? { mode: 'guest', shareId: guestShareId }
          : { mode: 'key', userKey: activeKeyObj! }
      );
    },
    [
      isGuestMode,
      guestShareId,
      guestPassBlockedReason,
      activeKeyObj,
      selectedModel,
      input,
      attachments,
      isStreaming,
      activeConversation,
      selectedRole,
      isOnline,
      openKeyModelsModal,
      streamAgentResponse,
    ]
  );

  const handleStop = () => {
    if (!activeConversation) return;
    localStreamControllersRef.current.get(activeConversation.id)?.abort();

    const runningMessages = activeConversation.messages.filter((m) => m.isStreaming);
    for (const msg of runningMessages) {
      if (msg.runId) {
        attachedRunStreamsRef.current.get(msg.runId)?.abort();
        attachedRunStreamsRef.current.delete(msg.runId);
        void cancelBackgroundChatRun(msg.runId);
      }
    }

    if (runningMessages.length > 0) {
      setConversations((prev) => {
        const next = prev.map((c) =>
          c.id === activeConversation.id
            ? {
                ...c,
                messages: c.messages.map((m) =>
                  m.isStreaming
                    ? {
                        ...m,
                        isStreaming: false,
                        interrupted: true,
                      }
                    : m
                ),
                updatedAt: Date.now(),
              }
            : c
        );
        persistConversationsSnapshot(next);
        return next;
      });
    }
  };

  const handleNewChat = () => {
    stopSpeaking();
    // Existing chats continue running in the backend while you start a new chat
    const blank = createBlankConversation(selectedModel, selectedRoleId);
    setConversations((prev) => [blank, ...prev]);
    setActiveId(blank.id);
    setActiveArtifact(null);
    setInput('');
    setAttachments([]);
    navigateToView('chat');
  };

  const handleDeleteConversation = (id: string) => {
    if (id === activeConversation?.id) {
      stopSpeaking();
    }
    localStreamControllersRef.current.get(id)?.abort();
    const targetConv = conversations.find((c) => c.id === id);
    if (targetConv) {
      for (const m of targetConv.messages) {
        if (m.isStreaming && m.runId) {
          attachedRunStreamsRef.current.get(m.runId)?.abort();
          attachedRunStreamsRef.current.delete(m.runId);
          void cancelBackgroundChatRun(m.runId);
        }
      }
    }
    if (id === activeBuildId) {
      setActiveBuildId('');
      setIsCreatingNewBuild(true);
    }
    if (
      authUser &&
      isUserSyncEligible(authUser) &&
      knownCloudConvIdsRef.current.has(id)
    ) {
      lastSyncedConvFingerprintsRef.current.delete(id);
      void deleteCloudConversation(
        authUser.uid,
        id,
        knownCloudConvIdsRef.current
      ).catch(handleFirestoreException);
    }
    setConversations((prev) => {
      const remaining = prev.filter((c) => c.id !== id);
      if (remaining.length === 0) {
        const fresh = createBlankConversation(selectedModel, selectedRoleId);
        setActiveId(fresh.id);
        return [fresh];
      }
      if (id === activeConversation?.id) {
        setActiveId(remaining[0].id);
      }
      return remaining;
    });
  };

  const handleRetryMessage = (assistantMsgIndex: number) => {
    if (isStreaming || !activeConversation) return;
    if (isGuestMode) {
      if (guestPassBlockedReason) {
        openKeyModelsModal('shares');
        return;
      }
    } else if (!activeKeyObj) {
      openKeyModelsModal('keys');
      return;
    }
    if (!selectedModel) {
      openKeyModelsModal('models');
      return;
    }
    stopSpeaking();
    const historyBefore = activeConversation.messages.slice(0, assistantMsgIndex);
    if (historyBefore.length === 0) return;
    void streamAgentResponse(
      activeConversation.id,
      historyBefore,
      selectedModel,
      selectedRole,
      isGuestMode
        ? { mode: 'guest', shareId: guestShareId }
        : { mode: 'key', userKey: activeKeyObj! }
    );
  };

  const handleContinueInterruptedMessage = (assistantMsgIndex: number) => {
    if (isStreaming || !activeConversation) return;
    if (isGuestMode) {
      if (guestPassBlockedReason) {
        openKeyModelsModal('shares');
        return;
      }
    } else if (!activeKeyObj) {
      openKeyModelsModal('keys');
      return;
    }
    if (!selectedModel) {
      openKeyModelsModal('models');
      return;
    }
    stopSpeaking();
    const targetMsg = activeConversation.messages[assistantMsgIndex];
    if (!targetMsg || targetMsg.role !== 'assistant') return;
    const historyBefore = activeConversation.messages.slice(0, assistantMsgIndex);
    if (historyBefore.length === 0) return;

    const conn = isGuestMode
      ? ({ mode: 'guest', shareId: guestShareId } as const)
      : ({ mode: 'key', userKey: activeKeyObj! } as const);

    if (!targetMsg.content.trim()) {
      void streamAgentResponse(
        activeConversation.id,
        historyBefore,
        targetMsg.model || selectedModel,
        selectedRole,
        conn
      );
      return;
    }

    void streamAgentResponse(
      activeConversation.id,
      historyBefore,
      targetMsg.model || selectedModel,
      selectedRole,
      conn,
      {
        msgId: targetMsg.id,
        existingContent: targetMsg.content,
        existingThinking: targetMsg.thinking || '',
        existingSeconds: targetMsg.thinkingSeconds || 0,
      }
    );
  };

  const handleBranchFromMessage = (msgIndex: number) => {
    if (!activeConversation) return;
    const branchedMessages = activeConversation.messages.slice(0, msgIndex + 1);
    const branch: Conversation = {
      id: `chat_${Date.now()}_br`,
      title: `${activeConversation.title} (Branch)`,
      roleId: activeConversation.roleId,
      model: activeConversation.model,
      messages: branchedMessages,
      updatedAt: Date.now(),
    };
    setConversations((prev) => [branch, ...prev]);
    setActiveId(branch.id);
  };

  const handleCopyMessage = async (msg: ChatMessage) => {
    await navigator.clipboard.writeText(msg.content);
    setCopiedMsgId(msg.id);
    setTimeout(() => setCopiedMsgId(null), 1800);
  };

  const handleToggleSpeakMessage = (msg: ChatMessage) => {
    if (!isSpeechSynthesisSupported()) return;

    if (speakingMsgId === msg.id) {
      stopSpeaking();
      return;
    }

    speechSessionRef.current += 1;
    const sessionId = speechSessionRef.current;
    window.speechSynthesis.cancel();

    const chunks = prepareTextForSpeech(msg.content);
    if (chunks.length === 0) {
      setSpeakingMsgId(null);
      return;
    }

    setSpeakingMsgId(msg.id);

    const speakChunkAt = (idx: number) => {
      if (speechSessionRef.current !== sessionId) return;
      if (idx >= chunks.length) {
        setSpeakingMsgId((curr) => (curr === msg.id ? null : curr));
        return;
      }

      const utterance = new SpeechSynthesisUtterance(chunks[idx]);
      utterance.rate = 1;
      utterance.pitch = 1;

      utterance.onend = () => {
        if (speechSessionRef.current !== sessionId) return;
        speakChunkAt(idx + 1);
      };

      utterance.onerror = () => {
        if (speechSessionRef.current !== sessionId) return;
        setSpeakingMsgId((curr) => (curr === msg.id ? null : curr));
      };

      window.speechSynthesis.speak(utterance);
    };

    speakChunkAt(0);
  };

  const handleOpenInboxTaskInChat = (task: InboundAgentTask) => {
    const importedMessages: ChatMessage[] = [
      {
        id: `${task.id}_u`,
        role: 'user',
        content: task.prompt,
        createdAt: task.createdAt,
      },
    ];
    if (task.output || task.error) {
      importedMessages.push({
        id: `${task.id}_a`,
        role: 'assistant',
        content: task.output || '',
        thinking: task.thinking,
        model: task.model,
        createdAt: Date.now(),
        error: task.error,
      });
    }

    const conv: Conversation = {
      id: `chat_${Date.now()}_in`,
      title: task.title,
      roleId: selectedRoleId,
      model: task.model || selectedModel,
      messages: importedMessages,
      updatedAt: Date.now(),
    };
    setConversations((prev) => [conv, ...prev]);
    setActiveId(conv.id);
  };

  const buildCurrentTaskAuth = useCallback((): TaskAuthInput => {
    if (isGuestMode) {
      return { shareId: guestShareId };
    }
    return {
      baseUrl: activeKeyObj?.baseUrl,
      rawApiKey: activeKeyObj?.apiKey,
      rawWafCookie: activeKeyObj?.wafCookie,
    };
  }, [isGuestMode, guestShareId, activeKeyObj]);

  const handleScheduleTask = useCallback(
    async (payload: ScheduleTaskPayload) => {
      if (!hasActiveConnection || !selectedModel) return;
      const cleanPrompt = payload.prompt.trim();
      if (!cleanPrompt) return;

      const currentlyOffline =
        !isOnline || (typeof navigator !== 'undefined' && navigator.onLine === false);

      if (currentlyOffline) {
        const queuedTask: OfflineOutboxItem = {
          id: `out_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          kind: 'task',
          createdAt: Date.now(),
          title: buildSmartSubject(cleanPrompt),
          prompt: cleanPrompt,
          model: selectedModel,
          roleId: selectedRole.id,
          systemPrompt: selectedRole.instructions,
          mode: payload.mode,
          delayMinutes: payload.delayMinutes,
          intervalMinutes: payload.intervalMinutes,
          maxRuns: payload.maxRuns ?? null,
        };
        setOfflineOutbox((prev) => [...prev, queuedTask]);
        return;
      }

      const result = await createBackgroundTask({
        workspaceId,
        title: buildSmartSubject(cleanPrompt),
        prompt: cleanPrompt,
        sender: isGuestMode ? guestSharePass?.label || 'Shared Pass' : activeKeyObj?.label || 'Workspace Scheduler',
        model: selectedModel,
        systemPrompt: selectedRole.instructions,
        mode: payload.mode,
        delayMinutes: payload.delayMinutes,
        intervalMinutes: payload.intervalMinutes,
        maxRuns: payload.maxRuns,
        auth: buildCurrentTaskAuth(),
      });

      if (result.share) {
        setGuestSharePass(result.share);
      }
      setInboxTasks((prev) => [
        result.task,
        ...prev.filter((t) => t.id !== result.task.id),
      ]);
    },
    [
      hasActiveConnection,
      selectedModel,
      isOnline,
      workspaceId,
      isGuestMode,
      guestSharePass?.label,
      activeKeyObj?.label,
      selectedRole.id,
      selectedRole.instructions,
      buildCurrentTaskAuth,
    ]
  );

  const handlePauseTask = useCallback(
    async (id: string) => {
      const updated = await pauseBackgroundTask(workspaceId, id);
      setInboxTasks((prev) => prev.map((t) => (t.id === updated.id ? updated : t)));
    },
    [workspaceId]
  );

  const handleResumeTask = useCallback(
    async (id: string) => {
      if (!hasActiveConnection) return;
      const result = await resumeBackgroundTask({
        workspaceId,
        taskId: id,
        auth: buildCurrentTaskAuth(),
      });
      if (result.share) {
        setGuestSharePass(result.share);
      }
      setInboxTasks((prev) => prev.map((t) => (t.id === result.task.id ? result.task : t)));
    },
    [workspaceId, hasActiveConnection, buildCurrentTaskAuth]
  );

  const handleRunTaskNow = useCallback(
    async (id: string) => {
      if (!hasActiveConnection) return;
      const result = await runBackgroundTaskNow({
        workspaceId,
        taskId: id,
        auth: buildCurrentTaskAuth(),
      });
      if (result.share) {
        setGuestSharePass(result.share);
      }
      setInboxTasks((prev) => prev.map((t) => (t.id === result.task.id ? result.task : t)));
    },
    [workspaceId, hasActiveConnection, buildCurrentTaskAuth]
  );

  const handleWipeActiveTaskKeys = useCallback(async () => {
    const res = await wipeWorkspaceTaskKeys(workspaceId);
    setInboxTasks(res.tasks);
  }, [workspaceId]);

  const handleDeleteInboxTask = async (id: string) => {
    setInboxTasks((prev) => prev.filter((t) => t.id !== id));
    await deleteBackgroundTask(workspaceId, id);
  };

  const handleRemoveOutboxItem = useCallback((id: string) => {
    setOfflineOutbox((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const handleDiscardAllOutbox = useCallback(() => {
    setOfflineOutbox([]);
  }, []);

  const flushOfflineOutbox = useCallback(async () => {
    if (flushingOutboxRef.current) return;
    if (!hasActiveConnection) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    const queueSnapshot = [...offlineOutboxRef.current];
    if (queueSnapshot.length === 0) return;

    flushingOutboxRef.current = true;
    try {
      const conn = isGuestMode
        ? ({ mode: 'guest', shareId: guestShareId } as const)
        : ({ mode: 'key', userKey: activeKeyObj! } as const);

      for (const item of queueSnapshot) {
        if (typeof navigator !== 'undefined' && navigator.onLine === false) break;

        if (item.kind === 'chat') {
          const targetConv = conversationsRef.current.find(
            (c) => c.id === item.conversationId
          );
          setOfflineOutbox((prev) => prev.filter((q) => q.id !== item.id));
          if (!targetConv) continue;

          const msgIdx = item.userMessageId
            ? targetConv.messages.findIndex((m) => m.id === item.userMessageId)
            : targetConv.messages.length - 1;
          const historySlice =
            msgIdx >= 0 ? targetConv.messages.slice(0, msgIdx + 1) : targetConv.messages;
          const itemRole =
            allRoles.find((r) => r.id === item.roleId) || selectedRole;

          void streamAgentResponse(
            targetConv.id,
            historySlice,
            item.model || selectedModel,
            itemRole,
            conn
          );
        } else {
          try {
            const result = await createBackgroundTask({
              workspaceId,
              title: item.title,
              prompt: item.prompt,
              sender: isGuestMode
                ? guestSharePass?.label || 'Shared Pass'
                : activeKeyObj?.label || 'Workspace Scheduler',
              model: item.model || selectedModel,
              systemPrompt: item.systemPrompt || selectedRole.instructions,
              mode: item.mode || 'queued',
              delayMinutes: item.delayMinutes,
              intervalMinutes: item.intervalMinutes,
              maxRuns: item.maxRuns,
              auth: buildCurrentTaskAuth(),
            });
            setOfflineOutbox((prev) => prev.filter((q) => q.id !== item.id));
            if (result.share) {
              setGuestSharePass(result.share);
            }
            setInboxTasks((prev) => [
              result.task,
              ...prev.filter((t) => t.id !== result.task.id),
            ]);
          } catch {
            // Stop flushing on transient transport/API error; leave item in outbox
            break;
          }
        }
      }
    } finally {
      flushingOutboxRef.current = false;
    }
  }, [
    hasActiveConnection,
    isGuestMode,
    guestShareId,
    activeKeyObj,
    allRoles,
    selectedRole,
    selectedModel,
    workspaceId,
    guestSharePass?.label,
    buildCurrentTaskAuth,
    streamAgentResponse,
  ]);

  useEffect(() => {
    if (!isOnline || offlineOutbox.length === 0 || !hasActiveConnection) return;
    const timer = window.setTimeout(() => {
      void flushOfflineOutbox();
    }, 500);
    return () => window.clearTimeout(timer);
  }, [isOnline, offlineOutbox.length, hasActiveConnection, flushOfflineOutbox]);

  const applyProjectOverrides = useCallback(
    (project: WebsiteProject): WebsiteProject => {
      const overrides = projectFileOverrides[project.id];
      if (!overrides || Object.keys(overrides).length === 0) {
        return project;
      }
      return {
        ...project,
        files: project.files.map((file) => {
          if (!(file.path in overrides)) return file;
          const nextContent = overrides[file.path];
          return {
            ...file,
            content: nextContent,
            lineCount: nextContent.split('\n').length,
          };
        }),
      };
    },
    [projectFileOverrides]
  );

  const handleUpdateProjectFile = useCallback(
    (projectId: string, filePath: string, content: string) => {
      setProjectFileOverrides((prev) => ({
        ...prev,
        [projectId]: {
          ...(prev[projectId] || {}),
          [filePath]: content,
        },
      }));
    },
    []
  );

  const handleResetProjectEdits = useCallback((projectId: string) => {
    setProjectFileOverrides((prev) => {
      if (!prev[projectId]) return prev;
      const next = { ...prev };
      delete next[projectId];
      return next;
    });
  }, []);

  const fullstackRole = useMemo(
    () =>
      allRoles.find((r) => r.id === 'fullstack-builder') ||
      BUILT_IN_ROLES.find((r) => r.id === 'fullstack-builder') ||
      BUILT_IN_ROLES[0],
    [allRoles]
  );

  const buildEntries = useMemo<BuildProjectEntry[]>(() => {
    const entries: BuildProjectEntry[] = [];
    for (const conv of conversations) {
      const assistantMsgs = conv.messages.filter((m) => m.role === 'assistant');
      const latestAssistantMsg = assistantMsgs[assistantMsgs.length - 1];
      let project: WebsiteProject | null = null;
      for (let i = assistantMsgs.length - 1; i >= 0; i -= 1) {
        const msg = assistantMsgs[i];
        if (!msg.content.trim()) continue;
        const parsed = extractWebsiteProjectFromText(msg.id, msg.content);
        if (parsed) {
          project = applyProjectOverrides(parsed);
          break;
        }
      }
      if (conv.roleId === 'fullstack-builder' || project) {
        entries.push({
          conversation: conv,
          project,
          isStreaming: conv.messages.some((m) => m.isStreaming),
          latestAssistantMsg,
        });
      }
    }
    return entries.sort((a, b) => b.conversation.updatedAt - a.conversation.updatedAt);
  }, [conversations, applyProjectOverrides]);

  const activeBuildEntry = useMemo(() => {
    if (isCreatingNewBuild) return null;
    if (activeBuildId) {
      const matched = buildEntries.find((e) => e.conversation.id === activeBuildId);
      if (matched) return matched;
    }
    return buildEntries[0] || null;
  }, [isCreatingNewBuild, activeBuildId, buildEntries]);

  const activeBuildConversation = activeBuildEntry?.conversation || null;
  const activeBuildProject = activeBuildEntry?.project || null;
  const activeBuildIsStreaming = Boolean(activeBuildEntry?.isStreaming);

  const handleOpenNewBuildStudio = useCallback(() => {
    stopSpeaking();
    setIsCreatingNewBuild(true);
    setActiveArtifact(null);
    navigateToView('build');
  }, [stopSpeaking, navigateToView]);

  const handleSelectBuildEntry = useCallback(
    (convId: string) => {
      stopSpeaking();
      setActiveBuildId(convId);
      setIsCreatingNewBuild(false);
      setActiveArtifact(null);
      navigateToView('build');
    },
    [stopSpeaking, navigateToView]
  );

  const handleOpenConversationInChat = useCallback(
    (convId: string) => {
      stopSpeaking();
      setLiveThinkingSec(0);
      setActiveId(convId);
      setActiveArtifact(null);
      navigateToView('chat');
    },
    [stopSpeaking, navigateToView]
  );

  const handleGenerateFullStackApp = useCallback(
    (spec: FullStackSpec) => {
      if (isGuestMode) {
        if (guestPassBlockedReason) {
          openKeyModelsModal('shares');
          return;
        }
      } else if (!activeKeyObj) {
        openKeyModelsModal('keys');
        return;
      }

      if (!selectedModel) {
        openKeyModelsModal('models');
        return;
      }

      const cleanPrompt = spec.prompt.trim();
      if (!cleanPrompt) return;

      const composedPrompt = composeFullStackPrompt(spec);
      const userMessage: ChatMessage = {
        id: `msg_${Date.now()}_u`,
        role: 'user',
        content: composedPrompt,
        createdAt: Date.now(),
      };
      const title = buildSmartSubject(`Build full-stack app: ${cleanPrompt}`);
      const convId = `chat_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const newConversation: Conversation = {
        id: convId,
        title,
        roleId: fullstackRole.id,
        model: selectedModel,
        messages: [userMessage],
        updatedAt: Date.now(),
      };

      setConversations((prev) => {
        const next = [newConversation, ...prev];
        persistConversationsSnapshot(next);
        return next;
      });
      setActiveId(convId);
      setActiveBuildId(convId);
      setIsCreatingNewBuild(false);
      setSelectedRoleId(fullstackRole.id);
      navigateToView('build');

      const currentlyOffline =
        !isOnline || (typeof navigator !== 'undefined' && navigator.onLine === false);
      if (currentlyOffline) {
        const queuedChat: OfflineOutboxItem = {
          id: `out_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          kind: 'chat',
          createdAt: Date.now(),
          conversationId: convId,
          userMessageId: userMessage.id,
          title,
          prompt: composedPrompt,
          model: selectedModel,
          roleId: fullstackRole.id,
          systemPrompt: fullstackRole.instructions,
        };
        setOfflineOutbox((prev) => [...prev, queuedChat]);
        return;
      }

      void streamAgentResponse(
        convId,
        [userMessage],
        selectedModel,
        fullstackRole,
        isGuestMode
          ? { mode: 'guest', shareId: guestShareId }
          : { mode: 'key', userKey: activeKeyObj! }
      );
    },
    [
      isGuestMode,
      guestPassBlockedReason,
      guestShareId,
      activeKeyObj,
      selectedModel,
      fullstackRole,
      isOnline,
      openKeyModelsModal,
      persistConversationsSnapshot,
      navigateToView,
      streamAgentResponse,
    ]
  );

  const handleSendBuildFollowUp = useCallback(
    (convId: string, followUpText: string) => {
      if (isGuestMode) {
        if (guestPassBlockedReason) {
          openKeyModelsModal('shares');
          return;
        }
      } else if (!activeKeyObj) {
        openKeyModelsModal('keys');
        return;
      }

      if (!selectedModel) {
        openKeyModelsModal('models');
        return;
      }

      const targetConv = conversationsRef.current.find((c) => c.id === convId);
      const cleanText = followUpText.trim();
      if (!targetConv || !cleanText || targetConv.messages.some((m) => m.isStreaming)) {
        return;
      }

      const userMessage: ChatMessage = {
        id: `msg_${Date.now()}_u`,
        role: 'user',
        content: cleanText,
        createdAt: Date.now(),
      };
      const nextMessages = [...targetConv.messages, userMessage];

      setConversations((prev) => {
        const next = prev.map((c) =>
          c.id === convId
            ? {
                ...c,
                model: selectedModel,
                roleId: fullstackRole.id,
                messages: nextMessages,
                updatedAt: Date.now(),
              }
            : c
        );
        persistConversationsSnapshot(next);
        return next;
      });

      const currentlyOffline =
        !isOnline || (typeof navigator !== 'undefined' && navigator.onLine === false);
      if (currentlyOffline) {
        const queuedChat: OfflineOutboxItem = {
          id: `out_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          kind: 'chat',
          createdAt: Date.now(),
          conversationId: convId,
          userMessageId: userMessage.id,
          title: targetConv.title,
          prompt: cleanText,
          model: selectedModel,
          roleId: fullstackRole.id,
          systemPrompt: fullstackRole.instructions,
        };
        setOfflineOutbox((prev) => [...prev, queuedChat]);
        return;
      }

      void streamAgentResponse(
        convId,
        nextMessages,
        selectedModel,
        fullstackRole,
        isGuestMode
          ? { mode: 'guest', shareId: guestShareId }
          : { mode: 'key', userKey: activeKeyObj! }
      );
    },
    [
      isGuestMode,
      guestPassBlockedReason,
      guestShareId,
      activeKeyObj,
      selectedModel,
      fullstackRole,
      isOnline,
      openKeyModelsModal,
      persistConversationsSnapshot,
      streamAgentResponse,
    ]
  );

  const handleStopBuild = useCallback(
    (convId: string) => {
      const targetConv = conversationsRef.current.find((c) => c.id === convId);
      if (!targetConv) return;
      localStreamControllersRef.current.get(convId)?.abort();

      const runningMessages = targetConv.messages.filter((m) => m.isStreaming);
      for (const msg of runningMessages) {
        if (msg.runId) {
          attachedRunStreamsRef.current.get(msg.runId)?.abort();
          attachedRunStreamsRef.current.delete(msg.runId);
          void cancelBackgroundChatRun(msg.runId);
        }
      }

      if (runningMessages.length > 0) {
        setConversations((prev) => {
          const next = prev.map((c) =>
            c.id === convId
              ? {
                  ...c,
                  messages: c.messages.map((m) =>
                    m.isStreaming
                      ? {
                          ...m,
                          isStreaming: false,
                          interrupted: true,
                        }
                      : m
                  ),
                  updatedAt: Date.now(),
                }
              : c
          );
          persistConversationsSnapshot(next);
          return next;
        });
      }
    },
    [persistConversationsSnapshot]
  );

  const handleRetryBuild = useCallback(
    (convId: string, assistantMsgIndex: number) => {
      const targetConv = conversationsRef.current.find((c) => c.id === convId);
      if (!targetConv || !hasActiveConnection || !selectedModel) return;
      if (targetConv.messages.some((m) => m.isStreaming)) return;
      if (isGuestMode && guestPassBlockedReason) {
        openKeyModelsModal('shares');
        return;
      }
      stopSpeaking();
      const historyBefore = targetConv.messages.slice(0, assistantMsgIndex);
      if (historyBefore.length === 0) return;

      void streamAgentResponse(
        convId,
        historyBefore,
        selectedModel,
        fullstackRole,
        isGuestMode
          ? { mode: 'guest', shareId: guestShareId }
          : { mode: 'key', userKey: activeKeyObj! }
      );
    },
    [
      hasActiveConnection,
      selectedModel,
      isGuestMode,
      guestPassBlockedReason,
      guestShareId,
      activeKeyObj,
      fullstackRole,
      openKeyModelsModal,
      stopSpeaking,
      streamAgentResponse,
    ]
  );

  const openWebsiteProject = useCallback(
    (project: WebsiteProject, initialTab: 'preview' | 'code' = 'preview', filePath?: string) => {
      const effectiveProject = applyProjectOverrides(project);
      setActiveArtifactTab(initialTab);
      setActiveArtifactFilePath(
        filePath || effectiveProject.entryHtmlPath || effectiveProject.files[0]?.path
      );
      setActiveArtifact({
        id: effectiveProject.id,
        title: effectiveProject.title,
        language: effectiveProject.hasTypeScript ? 'tsx' : 'html',
        content: effectiveProject.files[0]?.content || '',
        previewable: effectiveProject.previewable,
        filePath: filePath || effectiveProject.entryHtmlPath || effectiveProject.files[0]?.path,
        project: effectiveProject,
      });
    },
    [applyProjectOverrides]
  );

  const handleOpenArtifact = useCallback(
    (art: ArtifactItem) => {
      const msgId = art.id.replace(/_art_\d+$/, '');
      const ownerMsg = activeConversation?.messages.find((m) => m.id === msgId);
      if (ownerMsg && !ownerMsg.isStreaming) {
        const project = extractWebsiteProjectFromText(ownerMsg.id, ownerMsg.content);
        if (project) {
          const matchedFile =
            (art.filePath && project.files.find((f) => f.path === art.filePath)) ||
            project.files.find((f) => f.content.trim() === art.content.trim());
          openWebsiteProject(
            project,
            art.previewable ? 'preview' : 'code',
            matchedFile?.path || art.filePath
          );
          return;
        }
      }
      setActiveArtifactTab(art.previewable ? 'preview' : 'code');
      setActiveArtifactFilePath(art.filePath);
      setActiveArtifact(art);
    },
    [activeConversation, openWebsiteProject]
  );

  // Keep active Canvas artifact/project live-synced with conversation state & manual edits
  const resolvedActiveArtifact = useMemo(() => {
    if (!activeArtifact) return null;
    if (!activeArtifact.project) return activeArtifact;

    const ownerMsgId = activeArtifact.project.messageId;
    const ownerMsg = activeConversation?.messages.find((m) => m.id === ownerMsgId);
    const freshProject = ownerMsg
      ? extractWebsiteProjectFromText(ownerMsg.id, ownerMsg.content) || activeArtifact.project
      : activeArtifact.project;
    const effectiveProject = applyProjectOverrides(freshProject);

    return {
      ...activeArtifact,
      title: effectiveProject.title,
      content: effectiveProject.files[0]?.content || activeArtifact.content,
      previewable: effectiveProject.previewable,
      project: effectiveProject,
    };
  }, [activeArtifact, activeConversation, applyProjectOverrides]);

  const allConversationArtifacts = useMemo(() => {
    if (!activeConversation) return [];
    return activeConversation.messages.flatMap((m) =>
      m.role === 'assistant' && !m.isStreaming
        ? extractArtifactsFromText(m.id, m.content)
        : []
    );
  }, [activeConversation]);

  const activeModelDisplay =
    models.find((m) => m.id === selectedModel)?.label || selectedModel;

  if (fatalFirestoreError) {
    throw fatalFirestoreError;
  }

  return (
    <div className="h-dvh w-full flex overflow-hidden bg-background text-foreground oled-ambient-stage lg:p-3 lg:gap-3">
      {/* Left Navigation Drawer / Sidebar */}
      <Sidebar
        isOpen={sidebarOpen}
        onClose={() => setSidebarOpen(false)}
        workspaceId={workspaceId}
        activeKey={activeKeyObj}
        onOpenKeyManager={(tab) => openKeyModelsModal(tab)}
        isGuestMode={isGuestMode}
        guestShareId={guestShareId}
        guestSharePass={guestSharePass}
        sharedLinksCount={sharedLinks.length}
        conversations={conversations}
        activeId={activeConversation?.id || ''}
        onSelectConversation={(id) => {
          stopSpeaking();
          setLiveThinkingSec(0);
          setActiveId(id);
          setActiveArtifact(null);
          navigateToView('chat');
        }}
        onNewChat={handleNewChat}
        onDeleteConversation={handleDeleteConversation}
        roles={allRoles}
        selectedRoleId={selectedRole.id}
        onSelectRole={(roleId) => setSelectedRoleId(roleId)}
        onCreateRole={(roleData) => {
          const created: AgentRole = {
            ...roleData,
            id: `role_${Date.now()}`,
          };
          setCustomRoles((prev) => [...prev, created]);
          setSelectedRoleId(created.id);
        }}
        onDeleteRole={(roleId) => {
          setCustomRoles((prev) => prev.filter((r) => r.id !== roleId));
          if (selectedRoleId === roleId) setSelectedRoleId(BUILT_IN_ROLES[0].id);
          if (
            authUser &&
            isUserSyncEligible(authUser) &&
            knownCloudRoleIdsRef.current.has(roleId)
          ) {
            lastSyncedRoleFingerprintsRef.current.delete(roleId);
            void deleteCloudRole(
              authUser.uid,
              roleId,
              knownCloudRoleIdsRef.current
            ).catch(handleFirestoreException);
          }
        }}
        inboxTasks={inboxTasks}
        offlineOutbox={offlineOutbox}
        isOnline={isOnline}
        onOpenInboxTaskInChat={handleOpenInboxTaskInChat}
        onDeleteInboxTask={handleDeleteInboxTask}
        onScheduleTask={handleScheduleTask}
        onPauseTask={handlePauseTask}
        onResumeTask={handleResumeTask}
        onRunTaskNow={handleRunTaskNow}
        onWipeActiveTaskKeys={handleWipeActiveTaskKeys}
        onRemoveOutboxItem={handleRemoveOutboxItem}
        darkMode={darkMode}
        onToggleDarkMode={() => setDarkMode((d) => !d)}
        stickyScroll={stickyScroll}
        onToggleStickyScroll={handleToggleStickyScroll}
        showInstallButton={!isAppInstalled}
        onInstallApp={handleInstallClick}
        selectedModel={selectedModel}
        workerConfig={workerConfig}
        workerHealth={workerHealth}
        buildEntries={buildEntries}
        activeBuildConversationId={activeBuildConversation?.id || ''}
        isBuildViewActive={workspaceSurface === 'build'}
        onStartNewBuild={handleOpenNewBuildStudio}
        onSelectBuildEntry={handleSelectBuildEntry}
        authUser={authUser}
        isSyncingCloud={isSyncingCloud}
        onOpenAuthModal={() => setAuthModalOpen(true)}
      />

      {/* Main Floating Workspace Stage */}
      <main className="flex-1 min-w-0 flex flex-col h-full overflow-hidden lg:rounded-[26px] lg:border lg:border-[var(--glass-border)] lg:bg-white/35 dark:lg:bg-black/45 lg:backdrop-blur-md">
        {/* Liquid Glass Top Navigation Header */}
        <header className="h-[58px] shrink-0 flex items-center justify-between gap-2 px-3 sm:px-5 liquid-glass border-x-0 border-t-0 lg:mx-2.5 lg:mt-2.5 lg:rounded-2xl lg:border z-20">
          {/* Zone 1: Menu Toggle + Brand Wordmark / Thread Context */}
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={() => setSidebarOpen((v) => !v)}
              aria-label="Toggle navigation"
              className="min-h-[40px] min-w-[40px] rounded-xl flex items-center justify-center text-foreground/80 hover:text-foreground hover:bg-foreground/[0.07] transition-colors shrink-0"
            >
              <Menu className="w-5 h-5 lg:hidden" />
              {sidebarOpen ? (
                <PanelLeftClose className="w-4 h-4 hidden lg:block" />
              ) : (
                <PanelLeftOpen className="w-4 h-4 hidden lg:block" />
              )}
            </button>

            <div className="flex items-baseline gap-2 min-w-0">
              <span className="font-display font-bold tracking-tight text-[22px] text-foreground shrink-0">
                Vellum
              </span>
              {workspaceSurface === 'build' ? (
                <span className="text-xs font-mono text-muted-foreground truncate max-w-[160px] sm:max-w-[240px]">
                  ·{' '}
                  {isCreatingNewBuild || !activeBuildConversation
                    ? 'Build Studio'
                    : activeBuildConversation.title}
                </span>
              ) : activeConversation?.messages.length > 0 ? (
                <span className="text-xs font-mono text-muted-foreground truncate max-w-[150px] sm:max-w-[240px]">
                  · {activeConversation.title}
                </span>
              ) : null}
            </div>
          </div>

          {/* Zone 2: Segmented Glass Workspace Mode Switcher + Quick Keys Trigger */}
          <div className="flex items-center gap-2 shrink-0">
            <div
              role="tablist"
              aria-label="Workspace mode"
              className="p-1 rounded-full liquid-glass-tab-track flex items-center gap-1 shrink-0"
            >
              <button
                type="button"
                role="tab"
                aria-selected={workspaceSurface === 'chat'}
                onClick={() => navigateToView('chat')}
                className={`min-h-[32px] px-3.5 sm:px-4 rounded-full text-xs whitespace-nowrap shrink-0 ${
                  workspaceSurface === 'chat'
                    ? 'liquid-glass-tab-active'
                    : 'liquid-glass-tab'
                }`}
              >
                Chat
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={workspaceSurface === 'build'}
                onClick={() => navigateToView('build')}
                className={`min-h-[32px] px-3.5 sm:px-4 rounded-full text-xs inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
                  workspaceSurface === 'build'
                    ? 'liquid-glass-tab-active'
                    : 'liquid-glass-tab'
                }`}
              >
                <Boxes className="w-3.5 h-3.5 shrink-0" />
                <span>Studio</span>
              </button>
            </div>

            <button
              type="button"
              onClick={() =>
                openKeyModelsModal(
                  !hasActiveConnection ? (isGuestMode ? 'shares' : 'keys') : 'models'
                )
              }
              title={activeModelDisplay ? `Model: ${activeModelDisplay}` : 'Configure keys & models'}
              aria-label="Keys and models"
              className="hidden sm:inline-flex min-h-[38px] px-3 rounded-full liquid-glass-subtle hover:bg-foreground/[0.08] text-xs font-mono text-foreground/85 hover:text-foreground items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 max-w-[180px]"
            >
              <KeyRound className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
              <span className="truncate">
                {activeModelDisplay || (hasActiveConnection ? 'Models' : 'Connect')}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setAuthModalOpen(true)}
              title={
                authUser
                  ? `Signed in as ${authUser.displayName || authUser.email || authUser.phoneNumber || 'Account'}`
                  : 'Sign in with Google, Email, or Phone OTP'
              }
              aria-label={authUser ? 'Account and cloud sync' : 'Sign in'}
              className="min-h-[38px] px-2.5 sm:px-3 rounded-full liquid-glass-subtle hover:bg-foreground/[0.08] text-xs font-medium text-foreground inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 max-w-[140px]"
            >
              {authUser?.photoURL ? (
                <img
                  src={authUser.photoURL}
                  alt={authUser.displayName || 'Account'}
                  referrerPolicy="no-referrer"
                  className="w-5 h-5 rounded-full object-cover border border-[var(--glass-border)] shrink-0"
                />
              ) : (
                <UserIcon className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
              )}
              <span className="truncate">
                {authUser
                  ? authUser.displayName?.split(' ')[0] ||
                    authUser.email?.split('@')[0] ||
                    authUser.phoneNumber ||
                    'Account'
                  : 'Sign in'}
              </span>
            </button>
          </div>
        </header>

        {isGuestMode && (
          <div
            className={`mx-3 sm:mx-5 mt-2 px-3.5 py-2 rounded-2xl flex flex-wrap items-center justify-between gap-2 text-xs font-mono tabular-nums shrink-0 ${
              guestPassBlockedReason
                ? 'border border-destructive/35 bg-destructive/10 text-destructive'
                : 'liquid-glass-subtle text-foreground'
            }`}
          >
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 min-w-0">
              <Link2 className="w-3.5 h-3.5 shrink-0" />
              {guestPassBlockedReason ? (
                <span className="font-semibold">{guestPassBlockedReason}</span>
              ) : guestSharePass ? (
                <>
                  <span className="font-bold truncate max-w-[160px] sm:max-w-[240px]">
                    {guestSharePass.label}
                  </span>
                  <span aria-hidden="true" className="text-muted-foreground">
                    ·
                  </span>
                  <span className="font-semibold">
                    {guestSharePass.maxMessages !== null
                      ? `${guestSharePass.usedMessages}/${guestSharePass.maxMessages} msgs`
                      : `${guestSharePass.usedMessages} msgs`}
                  </span>
                  <span aria-hidden="true" className="text-muted-foreground">
                    ·
                  </span>
                  <span className="text-muted-foreground">
                    {formatShareRemainingTime(guestSharePass.expiresAt)}
                  </span>
                  <span aria-hidden="true" className="hidden sm:inline text-muted-foreground">
                    ·
                  </span>
                  <span className="hidden sm:inline text-muted-foreground">Key hidden</span>
                </>
              ) : (
                <span className="text-muted-foreground">Connecting shared link...</span>
              )}
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => openKeyModelsModal('shares')}
                className="min-h-[34px] px-3 rounded-full liquid-glass-subtle hover:bg-foreground/[0.08] text-[11px] font-mono font-semibold text-foreground transition-colors whitespace-nowrap shrink-0"
              >
                Pass Details
              </button>
              <button
                type="button"
                onClick={handleExitGuestMode}
                className="min-h-[34px] px-3 rounded-full bg-foreground hover:bg-foreground/90 text-background text-[11px] font-sans font-semibold transition-colors whitespace-nowrap shrink-0"
              >
                {savedKeys.length > 0 ? 'Switch to My Key' : 'Use Own Key'}
              </button>
            </div>
          </div>
        )}

        {!isOnline && (
          <div className="mx-3 sm:mx-5 mt-2 px-4 py-2 rounded-2xl liquid-glass-subtle flex items-center justify-center gap-2 text-xs font-medium text-foreground shrink-0">
            <WifiOff className="w-3.5 h-3.5 shrink-0 text-muted-foreground" />
            <span>
              Offline — active server tasks keep running; new prompts queue until reconnect.
            </span>
          </div>
        )}

        {workspaceSurface === 'build' ? (
          <FullStackBuilderView
            hasActiveConnection={hasActiveConnection}
            isGuestMode={isGuestMode}
            guestPassBlockedReason={guestPassBlockedReason}
            models={models}
            selectedModel={selectedModel}
            isSyncingModels={isSyncingModels}
            onOpenModelsManager={(tab) => openKeyModelsModal(tab)}
            isOnline={isOnline}
            buildEntries={buildEntries}
            activeBuildConversation={activeBuildConversation}
            activeBuildProject={activeBuildProject}
            activeBuildIsStreaming={activeBuildIsStreaming}
            liveThinkingSec={liveThinkingSec}
            isCreatingNewBuild={isCreatingNewBuild}
            onStartNewBuildForm={handleOpenNewBuildStudio}
            onSelectBuildConversation={handleSelectBuildEntry}
            onGenerateFullStackApp={handleGenerateFullStackApp}
            onSendFollowUp={handleSendBuildFollowUp}
            onStopBuild={handleStopBuild}
            onRetryBuild={handleRetryBuild}
            onOpenConversationInChat={handleOpenConversationInChat}
            hasLocalEdits={(projectId) =>
              Boolean(
                projectFileOverrides[projectId] &&
                  Object.keys(projectFileOverrides[projectId]).length > 0
              )
            }
            onUpdateProjectFile={handleUpdateProjectFile}
            onResetProjectEdits={handleResetProjectEdits}
          />
        ) : (
          <>
        {/* Scrollable Stage */}
        <div className="relative flex-1 min-h-0 flex flex-col">
        <div
          ref={scrollContainerRef}
          onScroll={handleStageScroll}
          className="flex-1 overflow-y-auto px-4 sm:px-8"
        >
          {!hasActiveConnection &&
          (!activeConversation || activeConversation.messages.length === 0) ? (
            /* Step 1 Onboarding: OLED Liquid Glass Setup Card */
            <div className="max-w-xl mx-auto min-h-full flex flex-col justify-center py-8 sm:py-14 animate-optimus-in">
              <div className="mb-7 sm:mb-8">
                <span className="inline-flex items-center gap-3 text-xs font-mono text-muted-foreground mb-4">
                  <span className="w-8 h-px bg-foreground/30" />
                  API Setup
                </span>

                <h1 className="text-[clamp(2.35rem,8vw,4.25rem)] font-display leading-[0.96] tracking-tight text-foreground balance-text">
                  Save your Base API and personal key.
                </h1>

                <p className="text-sm sm:text-base text-muted-foreground leading-relaxed mt-4 max-w-lg">
                  Enter your Base API URL and personal key to sync live models, benchmark latency, and generate share passes in one calm OLED glass workspace.
                </p>
              </div>

              <form
                onSubmit={handleInlineConnect}
                className="p-5 sm:p-7 rounded-[26px] liquid-glass-strong space-y-4"
              >
                <div className="space-y-1.5">
                  <label className="block font-mono text-xs text-muted-foreground">
                    Label (optional)
                  </label>
                  <input
                    type="text"
                    value={inlineLabel}
                    onChange={(e) => setInlineLabel(e.target.value)}
                    placeholder="Personal or Work"
                    autoComplete="off"
                    className="w-full min-h-[46px] px-4 rounded-xl liquid-glass-subtle text-[16px] sm:text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:border-foreground/45 transition-colors"
                  />
                </div>

                <div className="space-y-2">
                  <label className="block font-mono text-xs font-medium text-muted-foreground">
                    Base API URL
                  </label>
                  <input
                    type="text"
                    value={inlineBaseUrl}
                    onChange={(e) => setInlineBaseUrl(e.target.value)}
                    placeholder="https://agentrouter.org/v1"
                    required
                    autoComplete="off"
                    className="w-full min-h-[46px] px-4 rounded-xl liquid-glass-subtle text-[16px] sm:text-sm font-mono font-medium text-foreground placeholder:font-sans placeholder:text-muted-foreground focus:outline-none focus:border-foreground/45 transition-colors"
                  />
                  <div className="flex flex-wrap items-center gap-1.5">
                    {BASE_API_PRESETS.map((preset) => {
                      const activePreset =
                        inlineBaseUrl.trim().replace(/\/+$/, '') === preset.url;
                      return (
                        <button
                          key={preset.url}
                          type="button"
                          onClick={() => setInlineBaseUrl(preset.url)}
                          className={`min-h-[34px] px-3 rounded-full text-[11px] font-mono font-medium whitespace-nowrap shrink-0 ${
                            activePreset
                              ? 'liquid-glass-tab-active'
                              : 'liquid-glass-subtle text-muted-foreground hover:text-foreground'
                          }`}
                        >
                          {preset.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label className="block font-mono text-xs font-medium text-muted-foreground">
                    API Key
                  </label>
                  <div className="relative">
                    <input
                      type={showInlineKey ? 'text' : 'password'}
                      value={inlineKeyInput}
                      onChange={(e) => setInlineKeyInput(e.target.value)}
                      placeholder="Paste your OpenAI / AgentRouter key (sk-...)"
                      required
                      autoComplete="off"
                      className="w-full min-h-[46px] pl-4 pr-12 rounded-xl liquid-glass-subtle text-[16px] sm:text-sm font-mono font-medium text-foreground placeholder:font-sans placeholder:text-muted-foreground focus:outline-none focus:border-foreground/45 transition-colors"
                    />
                    <button
                      type="button"
                      onClick={() => setShowInlineKey((v) => !v)}
                      aria-label={showInlineKey ? 'Hide key' : 'Show key'}
                      className="absolute right-2 top-1/2 -translate-y-1/2 min-h-[40px] min-w-[40px] rounded-full flex items-center justify-center text-muted-foreground hover:text-foreground"
                    >
                      {showInlineKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                <div className="space-y-2">
                  <button
                    type="button"
                    onClick={() => setShowInlineCookieField((v) => !v)}
                    className="min-h-[36px] inline-flex items-center gap-1.5 text-xs font-mono font-medium text-muted-foreground hover:text-foreground transition-colors"
                  >
                    {showInlineCookieField ? (
                      <ChevronDown className="w-3.5 h-3.5" />
                    ) : (
                      <ChevronRight className="w-3.5 h-3.5" />
                    )}
                    <span>Optional desktop session header</span>
                  </button>

                  {showInlineCookieField && (
                    <div className="space-y-1.5">
                      <input
                        type="text"
                        value={inlineWafCookie}
                        onChange={(e) => setInlineWafCookie(e.target.value)}
                        placeholder="acw_tc=..."
                        autoComplete="off"
                        className="w-full min-h-[44px] px-4 rounded-xl liquid-glass-subtle text-[16px] sm:text-xs font-mono text-foreground placeholder:font-sans placeholder:text-muted-foreground focus:outline-none focus:border-foreground/45 transition-colors"
                      />
                      <p className="text-[11px] text-muted-foreground leading-relaxed">
                        Not needed on mobile for personal use. Useful if you plan to share an agentrouter.org link.
                      </p>
                    </div>
                  )}
                </div>

                <div className="pt-2">
                  <button
                    type="submit"
                    disabled={!inlineBaseUrl.trim() || !inlineKeyInput.trim()}
                    className="w-full h-12 px-8 rounded-full bg-foreground hover:bg-foreground/90 text-background text-sm sm:text-base font-semibold flex items-center justify-center gap-2 disabled:opacity-30 transition-all group"
                  >
                    <span>Save & Sync Models</span>
                    <ArrowRight className="w-4 h-4 group-hover:translate-x-1 transition-transform" />
                  </button>
                </div>

                <p className="font-mono text-[11px] text-muted-foreground text-center pt-1">
                  Both your Base API URL and key are saved locally in this browser.
                </p>
              </form>
            </div>
          ) : !activeConversation || activeConversation.messages.length === 0 ? (
            /* Step 2 Empty Chat Stage: Hero Typography + 2x2 Bento Glass Prompt Grid */
            <div className="max-w-3xl mx-auto min-h-full flex flex-col justify-center py-8 sm:py-12 animate-optimus-in">
              <div className="mb-8 sm:mb-10">
                <div className="inline-flex flex-wrap items-center gap-2.5 text-xs font-mono text-muted-foreground mb-4 tabular-nums">
                  <span className="w-6 h-px bg-foreground/30 shrink-0" />
                  <span>{selectedRole.name}</span>
                  <span aria-hidden="true">·</span>
                  {isSyncingModels ? (
                    <span className="inline-flex items-center gap-1.5 text-foreground">
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      Syncing models...
                    </span>
                  ) : models.length > 0 ? (
                    <button
                      type="button"
                      onClick={() => openKeyModelsModal('models')}
                      className="text-foreground underline underline-offset-4 decoration-foreground/30 hover:decoration-foreground transition-colors"
                    >
                      {activeModelDisplay} ({models.length} synced)
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => openKeyModelsModal(isGuestMode ? 'shares' : 'keys')}
                      className="text-destructive underline underline-offset-4"
                    >
                      {syncError ||
                        guestPassBlockedReason ||
                        (isGuestMode
                          ? 'No models synced — check shared pass'
                          : 'No models synced — check Base API & key')}
                    </button>
                  )}
                </div>

                <h1 className="text-[clamp(2.35rem,7.5vw,4.25rem)] font-display leading-[0.96] tracking-tight text-foreground balance-text">
                  Everything you need.
                  <br />
                  <span className="text-muted-foreground">What shall we create?</span>
                </h1>
              </div>

              {syncError && (
                <div className="mb-6 p-4 rounded-2xl border border-destructive/40 bg-destructive/10 backdrop-blur-md flex flex-wrap items-center justify-between gap-3">
                  <span className="text-xs font-mono text-destructive">{syncError}</span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void syncModelsForActiveConnection()}
                      className="min-h-[40px] px-4 rounded-full liquid-glass-subtle hover:bg-foreground/10 text-xs font-mono font-semibold text-foreground flex items-center gap-1.5 whitespace-nowrap"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      <span>Retry Sync</span>
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        openKeyModelsModal(
                          /0 models/i.test(syncError)
                            ? 'models'
                            : isGuestMode
                              ? 'shares'
                              : 'keys'
                        )
                      }
                      className="min-h-[40px] px-4 rounded-full bg-foreground text-background text-xs font-semibold whitespace-nowrap"
                    >
                      {/0 models/i.test(syncError)
                        ? 'Add Model IDs'
                        : isGuestMode
                          ? 'Pass Details'
                          : 'Edit Base API'}
                    </button>
                  </div>
                </div>
              )}

              {/* 2x2 Bento Liquid Glass Starter Prompts */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {STARTER_PROMPTS.map((item, idx) => (
                  <button
                    key={idx}
                    type="button"
                    disabled={!selectedModel || isSyncingModels}
                    onClick={() => handleSend(item.prompt)}
                    className="group p-5 rounded-[22px] liquid-glass text-left disabled:opacity-40 transition-all duration-200 hover:-translate-y-0.5 hover:border-foreground/25 flex flex-col justify-between gap-3"
                  >
                    <div className="flex items-center justify-between gap-2 w-full">
                      <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                        {String(idx + 1).padStart(2, '0')}
                      </span>
                      <ArrowRight className="w-4 h-4 text-muted-foreground opacity-60 group-hover:opacity-100 group-hover:translate-x-0.5 transition-all shrink-0" />
                    </div>
                    <div>
                      <div className="text-xl font-display text-foreground leading-tight">
                        {item.title}
                      </div>
                      <div className="text-xs sm:text-[13px] text-muted-foreground mt-1.5 line-clamp-2 leading-relaxed">
                        {item.prompt}
                      </div>
                    </div>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            /* Active Conversation Thread */
            <div className="max-w-3xl mx-auto py-6 sm:py-9 space-y-8">
              {activeConversation.messages.map((msg, index) => {
                const isUser = msg.role === 'user';
                const rawWebsiteProject =
                  !isUser && !msg.isStreaming
                    ? extractWebsiteProjectFromText(msg.id, msg.content)
                    : null;
                const msgWebsiteProject = rawWebsiteProject
                  ? applyProjectOverrides(rawWebsiteProject)
                  : null;
                const msgArtifacts =
                  !isUser && !msg.isStreaming && !msgWebsiteProject
                    ? extractArtifactsFromText(msg.id, msg.content)
                    : [];
                const userToggledThinking = expandedThinking[msg.id];
                const thinkingOpen =
                  userToggledThinking !== undefined
                    ? userToggledThinking
                    : Boolean(msg.isStreaming);
                const activeThinkingSecs = msg.isStreaming
                  ? liveThinkingSec || msg.thinkingSeconds || 0
                  : msg.thinkingSeconds || 0;

                if (isUser) {
                  return (
                    <div key={msg.id} className="flex flex-col items-end">
                      <div className="max-w-[90%] sm:max-w-[78%] px-4 sm:px-5 py-3.5 rounded-[22px] rounded-br-md liquid-glass text-foreground">
                        {msg.attachments && msg.attachments.length > 0 && (
                          <div className="mb-2 font-mono text-xs text-muted-foreground">
                            {msg.attachments.map((a) => a.name).join(' · ')}
                          </div>
                        )}
                        <p className="text-[15.5px] sm:text-base leading-relaxed whitespace-pre-wrap break-words">
                          {msg.content}
                        </p>
                      </div>
                    </div>
                  );
                }

                return (
                  <article
                    key={msg.id}
                    className="space-y-3.5 pb-6 border-b border-[var(--glass-border)] last:border-b-0"
                  >
                    {(msg.thinking || msg.isStreaming) && (
                      <div className="rounded-2xl liquid-glass-subtle overflow-hidden">
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedThinking((prev) => ({
                              ...prev,
                              [msg.id]: !thinkingOpen,
                            }))
                          }
                          className="w-full min-h-[42px] px-4 py-2 flex items-center justify-between gap-2 font-mono text-xs font-semibold text-foreground/85 hover:text-foreground transition-colors text-left"
                        >
                          <span className="inline-flex flex-wrap items-center gap-2 min-w-0">
                            {msg.isStreaming ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0 text-muted-foreground" />
                            ) : thinkingOpen ? (
                              <ChevronDown className="w-3.5 h-3.5 shrink-0 text-muted-foreground" />
                            ) : (
                              <ChevronRight className="w-3.5 h-3.5 shrink-0 text-muted-foreground" />
                            )}
                            <span>
                              {msg.isStreaming && !msg.content
                                ? 'Thinking through your request'
                                : 'Thought process'}
                            </span>
                            {activeThinkingSecs > 0 && (
                              <span className="text-muted-foreground font-normal tabular-nums">
                                · {activeThinkingSecs}s
                              </span>
                            )}
                            {msg.isStreaming && msg.runId && (
                              <span className="text-[11px] font-normal text-muted-foreground hidden sm:inline">
                                · Continues in background if closed
                              </span>
                            )}
                          </span>
                          <span className="text-[11px] font-normal text-muted-foreground shrink-0">
                            {thinkingOpen ? 'Hide' : 'Show'}
                          </span>
                        </button>
                        {thinkingOpen && (
                          <div className="px-4 pb-3.5 pt-2 border-t border-[var(--glass-border)] font-mono text-xs leading-relaxed text-muted-foreground whitespace-pre-wrap">
                            {msg.thinking ||
                              (msg.isStreaming && msg.runId
                                ? 'Running in the background — keeps going even if you close the app.'
                                : 'Planning structure and steps...')}
                          </div>
                        )}
                      </div>
                    )}

                    {msg.content ? (
                      <MarkdownRenderer
                        content={msg.content}
                        messageId={msg.id}
                        onOpenArtifact={handleOpenArtifact}
                      />
                    ) : null}

                    {msg.interrupted && !msg.isStreaming && (
                      <div className="p-4 rounded-2xl liquid-glass flex flex-wrap items-center justify-between gap-3">
                        <div className="text-xs font-semibold tracking-tight text-foreground">
                          Paused before finishing — your request and progress were saved.
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() => handleContinueInterruptedMessage(index)}
                            className="min-h-[40px] px-4 rounded-full bg-foreground text-background text-xs font-semibold flex items-center gap-1.5 hover:bg-foreground/90 transition-colors"
                          >
                            <Play className="w-3.5 h-3.5 fill-current" />
                            <span>
                              {msg.content.trim() ? 'Continue building' : 'Run request now'}
                            </span>
                          </button>
                          {msg.content.trim() && (
                            <button
                              type="button"
                              onClick={() => handleRetryMessage(index)}
                              className="min-h-[40px] px-3.5 rounded-full liquid-glass-subtle hover:bg-foreground/10 text-xs font-semibold text-foreground flex items-center gap-1.5 transition-colors"
                            >
                              <RotateCcw className="w-3.5 h-3.5" />
                              <span>Start over</span>
                            </button>
                          )}
                        </div>
                      </div>
                    )}

                    {msg.error && (
                      <div className="p-4 rounded-2xl border border-destructive/40 bg-destructive/10 backdrop-blur-md flex flex-wrap items-center justify-between gap-3">
                        <div className="space-y-1 min-w-0 flex-1">
                          <div className="font-mono text-xs font-semibold text-destructive break-words">
                            {msg.error}
                          </div>
                          {!isGuestMode && isAuthKeyErrorString(msg.error) && (
                            <p className="text-xs text-muted-foreground leading-relaxed">
                              Make sure your API key matches your selected Base API URL (keys from agentrouter.org and co.agentrouter.org are separate) and has no extra characters.
                            </p>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-2 shrink-0">
                          {isGuestMode ? (
                            <button
                              type="button"
                              onClick={() => openKeyModelsModal('shares')}
                              className="min-h-[38px] px-3.5 rounded-full bg-foreground text-background text-xs font-semibold flex items-center gap-1.5 hover:bg-foreground/90 transition-colors whitespace-nowrap"
                            >
                              <Link2 className="w-3.5 h-3.5" />
                              <span>Pass Details</span>
                            </button>
                          ) : (
                            isAuthKeyErrorString(msg.error) && (
                              <button
                                type="button"
                                onClick={() => openKeyModelsModal('keys')}
                                className="min-h-[38px] px-3.5 rounded-full bg-foreground text-background text-xs font-semibold flex items-center gap-1.5 hover:bg-foreground/90 transition-colors whitespace-nowrap"
                              >
                                <KeyRound className="w-3.5 h-3.5" />
                                <span>Check API Key</span>
                              </button>
                            )
                          )}
                          <button
                            type="button"
                            onClick={() => handleRetryMessage(index)}
                            className="min-h-[38px] px-3.5 rounded-full liquid-glass-subtle hover:bg-foreground/10 text-xs font-semibold text-foreground flex items-center gap-1.5 transition-colors whitespace-nowrap"
                          >
                            <RotateCcw className="w-3.5 h-3.5" />
                            <span>Retry</span>
                          </button>
                        </div>
                      </div>
                    )}

                    {msgWebsiteProject && !msg.isStreaming ? (
                      <div className="pt-1">
                        <WebsiteProjectCard
                          project={msgWebsiteProject}
                          onOpenPreview={openWebsiteProject}
                          onOpenBuildStudio={() => handleSelectBuildEntry(activeConversation.id)}
                        />
                      </div>
                    ) : msgArtifacts.length > 0 && !msg.isStreaming ? (
                      <div className="flex flex-wrap gap-2.5 pt-1">
                        {msgArtifacts.map((art) => (
                          <button
                            key={art.id}
                            type="button"
                            onClick={() => {
                              setActiveArtifactTab(art.previewable ? 'preview' : 'code');
                              setActiveArtifactFilePath(art.filePath);
                              setActiveArtifact(art);
                            }}
                            className="min-h-[50px] px-4 py-2.5 rounded-2xl liquid-glass hover:border-foreground/30 text-left flex items-center gap-3 transition-all group"
                          >
                            <Layers className="w-4 h-4 text-foreground shrink-0" />
                            <div>
                              <div className="font-display text-base leading-tight text-foreground group-hover:translate-x-0.5 transition-transform">
                                {art.title}
                              </div>
                              <div className="font-mono text-[11px] text-muted-foreground">
                                {art.previewable
                                  ? 'Interactive preview'
                                  : `${art.language} source`}
                              </div>
                            </div>
                          </button>
                        ))}
                      </div>
                    ) : null}

                    {!msg.isStreaming && (
                      <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                        <div className="font-mono text-xs text-muted-foreground tabular-nums">
                          <span>
                            {models.find((m) => m.id === msg.model)?.label || msg.model}
                          </span>
                          {msg.content && (
                            <>
                              <span aria-hidden="true"> · </span>
                              <span>{countWords(msg.content)} words</span>
                            </>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-1">
                          {speechSupported && msg.content.trim() && (
                            <button
                              type="button"
                              onClick={() => handleToggleSpeakMessage(msg)}
                              aria-label={
                                speakingMsgId === msg.id
                                  ? 'Stop reading response aloud'
                                  : 'Read response aloud'
                              }
                              aria-pressed={speakingMsgId === msg.id}
                              className={`min-h-[38px] px-3 rounded-full font-mono text-xs font-medium flex items-center gap-1.5 transition-colors ${
                                speakingMsgId === msg.id
                                  ? 'bg-foreground text-background'
                                  : 'text-muted-foreground hover:text-foreground hover:bg-foreground/[0.07]'
                              }`}
                            >
                              {speakingMsgId === msg.id ? (
                                <>
                                  <Square className="w-3 h-3 fill-current" />
                                  <span>Stop</span>
                                </>
                              ) : (
                                <>
                                  <Volume2 className="w-3.5 h-3.5" />
                                  <span>Read</span>
                                </>
                              )}
                            </button>
                          )}

                          {msg.content && (
                            <button
                              type="button"
                              onClick={() => handleCopyMessage(msg)}
                              className="min-h-[38px] px-3 rounded-full font-mono text-xs font-medium text-muted-foreground hover:text-foreground hover:bg-foreground/[0.07] flex items-center gap-1.5 transition-colors"
                            >
                              {copiedMsgId === msg.id ? (
                                <Check className="w-3.5 h-3.5 text-foreground" />
                              ) : (
                                <Copy className="w-3.5 h-3.5" />
                              )}
                              <span>{copiedMsgId === msg.id ? 'Copied' : 'Copy'}</span>
                            </button>
                          )}

                          <button
                            type="button"
                            onClick={() => handleRetryMessage(index)}
                            className="min-h-[38px] px-3 rounded-full font-mono text-xs font-medium text-muted-foreground hover:text-foreground hover:bg-foreground/[0.07] flex items-center gap-1.5 transition-colors"
                          >
                            <RotateCcw className="w-3.5 h-3.5" />
                            <span>Retry</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => handleBranchFromMessage(index)}
                            className="min-h-[38px] px-3 rounded-full font-mono text-xs font-medium text-muted-foreground hover:text-foreground hover:bg-foreground/[0.07] flex items-center gap-1.5 transition-colors"
                          >
                            <GitBranch className="w-3.5 h-3.5" />
                            <span>Branch</span>
                          </button>
                        </div>
                      </div>
                    )}
                  </article>
                );
              })}
              <div ref={messagesEndRef} className="h-4" />
            </div>
          )}
        </div>

        {showJumpToBottom && hasActiveConnection && Boolean(activeConversation?.messages.length) && (
          <div className="pointer-events-none absolute bottom-3 left-0 right-0 flex justify-center px-4 z-10">
            <button
              type="button"
              onClick={() => scrollToBottom('smooth')}
              aria-label="Jump to bottom of chat"
              className="pointer-events-auto min-h-[40px] px-4 rounded-full liquid-glass-strong hover:border-foreground/35 text-xs font-semibold tracking-tight text-foreground flex items-center gap-1.5 transition-all"
            >
              <ArrowDown className="w-3.5 h-3.5 shrink-0" />
              <span>{isStreaming ? 'Reply streaming below' : 'Jump to bottom'}</span>
            </button>
          </div>
        )}
        </div>

        {offlineOutbox.length > 0 && (
          <div className="mx-3 sm:mx-6 mb-1.5 px-4 py-2 rounded-2xl liquid-glass-subtle flex flex-wrap items-center justify-between gap-2 text-xs font-mono tabular-nums shrink-0">
            <span className="text-foreground">
              {offlineOutbox.length}{' '}
              {offlineOutbox.length === 1 ? 'queued item' : 'queued items'} ·{' '}
              {isOnline ? 'Syncing with server...' : 'Will auto-send when back online'}
            </span>
            <div className="flex items-center gap-1.5">
              {isOnline && (
                <button
                  type="button"
                  onClick={() => void flushOfflineOutbox()}
                  className="min-h-[32px] px-3 rounded-full bg-foreground text-background text-[11px] font-semibold"
                >
                  Send now
                </button>
              )}
              <button
                type="button"
                onClick={handleDiscardAllOutbox}
                aria-label="Discard queued offline items"
                className="min-h-[32px] min-w-[32px] rounded-full flex items-center justify-center text-muted-foreground hover:text-destructive"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}

        {/* Ergonomic Bottom Thumb-Zone Composer */}
        <Composer
          input={input}
          onChangeInput={setInput}
          onSend={() => handleSend()}
          onStop={handleStop}
          isStreaming={isStreaming}
          hasActiveKey={hasActiveConnection}
          isGuestMode={isGuestMode}
          guestPassBlockedReason={guestPassBlockedReason}
          attachments={attachments}
          onAddAttachments={(added) => setAttachments((prev) => [...prev, ...added])}
          onRemoveAttachment={(id) => setAttachments((prev) => prev.filter((a) => a.id !== id))}
          models={models}
          selectedModel={selectedModel}
          onSelectModel={(modelId) => setSelectedModel(modelId)}
          modelTests={modelTests}
          onTestModel={handleTestModel}
          isSyncingModels={isSyncingModels}
          onSyncModels={syncModelsForActiveConnection}
          onOpenModelsManager={(tab) => openKeyModelsModal(tab)}
          roles={allRoles}
          selectedRole={selectedRole}
          onSelectRole={(roleId) => setSelectedRoleId(roleId)}
          fastReplies={fastReplies}
          onToggleFastReplies={() => setFastReplies((v) => !v)}
        />
          </>
        )}
      </main>

      {/* Right Side / Mobile Sheet Artifact Canvas */}
      <CanvasDrawer
        artifact={resolvedActiveArtifact}
        initialTab={activeArtifactTab}
        initialFilePath={activeArtifactFilePath}
        hasLocalEdits={Boolean(
          resolvedActiveArtifact?.project &&
            projectFileOverrides[resolvedActiveArtifact.project.id] &&
            Object.keys(projectFileOverrides[resolvedActiveArtifact.project.id]).length > 0
        )}
        onUpdateProjectFile={handleUpdateProjectFile}
        onResetProjectEdits={handleResetProjectEdits}
        onClose={() => {
          setActiveArtifact(null);
          setActiveArtifactTab(undefined);
          setActiveArtifactFilePath(undefined);
        }}
      />

      {/* Base API, Keys, Disguised Share Links & Live Synced Models Test Sheet */}
      <KeyModelsModal
        isOpen={managerOpen}
        initialTab={managerTab}
        initialShareKeyId={managerShareKeyId}
        onClose={() => navigateToView(workspaceSurface)}
        savedKeys={savedKeys}
        activeKeyId={activeKeyObj?.id || ''}
        onAddKey={handleAddUserKey}
        onUpdateKey={handleUpdateUserKey}
        onSelectKey={(id) => {
          setModelTests({});
          setActiveKeyId(id);
        }}
        onRemoveKey={handleRemoveUserKey}
        models={models}
        selectedModel={selectedModel}
        onSelectModel={(modelId) => setSelectedModel(modelId)}
        isSyncing={isSyncingModels}
        syncError={syncError}
        syncedSourceUrl={syncedSourceUrl}
        onSyncModels={syncModelsForActiveConnection}
        modelTests={modelTests}
        onTestModel={handleTestModel}
        customModels={isGuestMode ? guestCustomModels : activeKeyObj?.customModels || []}
        onAddCustomModels={handleAddCustomModels}
        onRemoveCustomModel={handleRemoveCustomModel}
        isGuestMode={isGuestMode}
        guestShareId={guestShareId}
        guestSharePass={guestSharePass}
        guestPassError={guestPassError}
        isRefreshingGuestPass={isRefreshingGuestPass}
        onRefreshGuestPass={handleRefreshGuestPass}
        onExitGuestMode={handleExitGuestMode}
        hasPersonalKeys={savedKeys.length > 0}
        sharedLinks={sharedLinks}
        isLoadingShares={isLoadingShares}
        onRefreshShares={refreshOwnerShares}
        onCreateShareLink={handleCreateShareLink}
        onToggleRevokeShareLink={handleToggleRevokeShareLink}
        onDeleteShareLink={handleDeleteShareLink}
        workerConfig={workerConfig}
        workerHealth={workerHealth}
        onRefreshWorkerHealth={refreshWorkerHealth}
        onSaveWorkerConfig={handleSaveWorkerConfig}
      />

      {/* Install App Guide Modal (iOS Safari / Browser Fallback) */}
      <InstallAppModal
        isOpen={installModalOpen}
        onClose={() => setInstallModalOpen(false)}
        isIOS={isIOS}
        isInIframe={isInIframe}
      />

      {/* Google, Email Link/Password, and Phone OTP Sign-In & Cloud Sync Modal */}
      <AuthModal
        isOpen={authModalOpen}
        onClose={() => setAuthModalOpen(false)}
        user={authUser}
        pendingEmailLinkPrompt={pendingEmailLinkPrompt}
        onClearPendingEmailLinkPrompt={() => setPendingEmailLinkPrompt(false)}
        isSyncingCloud={isSyncingCloud}
        lastCloudSyncAt={lastCloudSyncAt}
        cloudSyncError={cloudSyncError}
        onTriggerManualSync={async () => {
          if (authUser) {
            await runCloudWorkspaceSync(authUser);
          }
        }}
      />
    </div>
  );
}
