export interface Attachment {
  id: string;
  name: string;
  content: string;
  size: number;
}

export type ProjectLayer = 'frontend' | 'backend' | 'database' | 'config';

export interface ProjectFile {
  path: string;
  name: string;
  directory: string;
  language: string;
  content: string;
  lineCount: number;
  layer?: ProjectLayer;
}

export interface DetectedApiRoute {
  method: string;
  path: string;
  sourceFile: string;
}

export interface DetectedDbModel {
  name: string;
  kind: string;
  sourceFile: string;
}

export interface WebsiteProject {
  id: string;
  messageId: string;
  title: string;
  slug: string;
  files: ProjectFile[];
  entryHtmlPath?: string;
  hasTypeScript: boolean;
  hasReactTsx: boolean;
  isMultiFile: boolean;
  isFullStack?: boolean;
  previewable: boolean;
  stackLabels: string[];
  layerCounts?: Record<ProjectLayer, number>;
  apiRoutes?: DetectedApiRoute[];
  dbModels?: DetectedDbModel[];
  envVars?: string[];
}

export type FullStackFrontend = 'react-vite' | 'nextjs' | 'vanilla-ts';
export type FullStackBackend = 'express-ts' | 'hono-ts' | 'fastapi-py';
export type FullStackDatabase = 'postgres-drizzle' | 'sqlite-drizzle' | 'prisma-postgres';

export interface FullStackSpec {
  prompt: string;
  frontend: FullStackFrontend;
  backend: FullStackBackend;
  database: FullStackDatabase;
  includeAuth: boolean;
  includeSeedData: boolean;
  includeDocker: boolean;
}

export interface FullStackBlueprint {
  id: string;
  title: string;
  summary: string;
  prompt: string;
  frontend: FullStackFrontend;
  backend: FullStackBackend;
  database: FullStackDatabase;
  includeAuth: boolean;
  includeSeedData: boolean;
  includeDocker: boolean;
}

export interface ArtifactItem {
  id: string;
  title: string;
  language: string;
  content: string;
  previewable: boolean;
  filePath?: string;
  project?: WebsiteProject;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  thinking?: string;
  thinkingSeconds?: number;
  attachments?: Attachment[];
  model?: string;
  createdAt: number;
  error?: string;
  isStreaming?: boolean;
  interrupted?: boolean;
  runId?: string;
}

export interface BackgroundChatRunState {
  runId: string;
  workspaceId: string;
  conversationId: string;
  assistantMsgId: string;
  model: string;
  status: 'running' | 'done' | 'failed' | 'cancelled';
  content: string;
  thinking: string;
  thinkingSeconds: number;
  createdAt: number;
  updatedAt: number;
  error?: string;
}

export interface Conversation {
  id: string;
  title: string;
  roleId: string;
  model: string;
  messages: ChatMessage[];
  updatedAt: number;
}

export interface AgentRole {
  id: string;
  name: string;
  tagline: string;
  instructions: string;
  temperature: number;
  isCustom?: boolean;
}

export interface ModelOption {
  id: string;
  label: string;
  ownedBy: string;
  contextWindow?: number;
}

export interface ModelTestResult {
  status: 'idle' | 'testing' | 'ok' | 'error';
  durationMs?: number;
  reply?: string;
  error?: string;
  testedAt?: number;
}

export interface SavedUserKey {
  id: string;
  label: string;
  apiKey: string;
  baseUrl: string;
  wafCookie?: string;
  customModels?: string[];
}

export type ManagerTab = 'models' | 'keys' | 'shares' | 'worker';

export interface WorkerConnectionConfig {
  mode: 'same-origin' | 'remote';
  workerUrl: string;
  workerToken?: string;
}

export interface WorkerHealthStatus {
  ok: boolean;
  runtimeMode: 'standalone-worker' | 'persistent-node' | 'serverless';
  isAlwaysOnWorker: boolean;
  schedulerActive: boolean;
  uptimeSeconds: number;
  startedAt: number;
  lastTickAt: number | null;
  storageDurable: boolean;
  dataDirConfigured: boolean;
  activeTasksCount: number;
  scheduledTasksCount: number;
  activeKeyCount: number;
  workerAuthRequired?: boolean;
}

export type SharedLinkStatus = 'active' | 'revoked' | 'expired' | 'exhausted';

export interface SharedKeyLinkSummary {
  shareId: string;
  label: string;
  status: 'active' | 'revoked';
  effectiveStatus: SharedLinkStatus;
  hostHint: string;
  customModels: string[];
  createdAt: number;
  expiresAt: number | null;
  maxMessages: number | null;
  usedMessages: number;
  lastUsedAt: number | null;
}

export type BackgroundTaskMode = 'immediate' | 'queued' | 'delayed' | 'recurring';

export type BackgroundTaskStatus =
  | 'pending'
  | 'queued'
  | 'scheduled'
  | 'running'
  | 'paused'
  | 'done'
  | 'failed'
  | 'cancelled';

export interface BackgroundTaskRunEntry {
  id: string;
  runAt: number;
  finishedAt?: number;
  status: 'done' | 'failed';
  output?: string;
  error?: string;
}

export interface InboundAgentTask {
  id: string;
  workspaceId?: string;
  title: string;
  prompt: string;
  sender: string;
  model: string;
  systemPrompt?: string;
  createdAt: number;
  mode?: BackgroundTaskMode;
  status: BackgroundTaskStatus;
  runAt?: number | null;
  nextRunAt?: number | null;
  intervalMinutes?: number | null;
  maxRuns?: number | null;
  runCount?: number;
  lastRunAt?: number | null;
  hasActiveKey?: boolean;
  keyScrubbedAt?: number | null;
  output?: string;
  thinking?: string;
  error?: string;
  history?: BackgroundTaskRunEntry[];
}

export interface OfflineOutboxItem {
  id: string;
  kind: 'chat' | 'task';
  createdAt: number;
  conversationId?: string;
  userMessageId?: string;
  title: string;
  prompt: string;
  model: string;
  roleId?: string;
  systemPrompt?: string;
  mode?: BackgroundTaskMode;
  delayMinutes?: number;
  intervalMinutes?: number;
  maxRuns?: number | null;
}
