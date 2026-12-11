import {
  ArtifactItem,
  DetectedApiRoute,
  DetectedDbModel,
  ProjectFile,
  ProjectLayer,
  WebsiteProject,
} from '../types';

const PREVIEWABLE_LANGS = new Set(['html', 'htm', 'svg']);
const WEB_LANGS = new Set([
  'html',
  'htm',
  'css',
  'scss',
  'js',
  'javascript',
  'mjs',
  'cjs',
  'jsx',
  'ts',
  'typescript',
  'tsx',
  'json',
  'svg',
]);

const FULLSTACK_LANGS = new Set([
  ...WEB_LANGS,
  'sql',
  'prisma',
  'py',
  'python',
  'env',
  'dotenv',
  'dockerfile',
  'docker',
  'yaml',
  'yml',
  'toml',
  'sh',
  'bash',
  'md',
  'markdown',
]);

const EXTENSION_MAP: Record<string, string> = {
  html: 'html',
  htm: 'html',
  svg: 'svg',
  typescript: 'ts',
  ts: 'ts',
  tsx: 'tsx',
  javascript: 'js',
  js: 'js',
  mjs: 'js',
  cjs: 'cjs',
  jsx: 'jsx',
  python: 'py',
  py: 'py',
  prisma: 'prisma',
  json: 'json',
  css: 'css',
  scss: 'scss',
  sql: 'sql',
  env: 'env',
  dotenv: 'env',
  dockerfile: 'dockerfile',
  bash: 'sh',
  sh: 'sh',
  markdown: 'md',
  md: 'md',
  yaml: 'yml',
  yml: 'yml',
  toml: 'toml',
};

const EXT_TO_LANG: Record<string, string> = {
  html: 'html',
  htm: 'html',
  css: 'css',
  scss: 'scss',
  js: 'js',
  mjs: 'js',
  cjs: 'js',
  jsx: 'jsx',
  ts: 'ts',
  tsx: 'tsx',
  json: 'json',
  svg: 'svg',
  sql: 'sql',
  prisma: 'prisma',
  py: 'py',
  env: 'env',
  example: 'env',
  sh: 'sh',
  md: 'md',
  toml: 'toml',
  yml: 'yaml',
  yaml: 'yaml',
};

export interface ParsedFenceHeader {
  lang: string;
  explicitPath?: string;
}

export function normalizeProjectPath(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/^['"`]+|['"`]+$/g, '')
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/^\/+/, '');

  const parts = cleaned
    .split('/')
    .filter((p) => p && p !== '.' && p !== '..');

  return parts.join('/');
}

function isLikelyFilePath(candidate: string): boolean {
  const clean = normalizeProjectPath(candidate);
  if (!clean || clean.length > 140 || /\s/.test(clean)) return false;
  if (/^(?:dockerfile|makefile|\.env(?:\.[a-z0-9_-]+)?)$/i.test(clean.split('/').pop() || '')) {
    return true;
  }
  return /^[a-zA-Z0-9_.\-/]+\.[a-zA-Z0-9]{1,8}$/.test(clean);
}

export function parseFenceHeader(rawHeader: string): ParsedFenceHeader {
  const header = (rawHeader || '').trim();
  if (!header) return { lang: 'text' };

  // Pattern 1: ```tsx file="src/App.tsx" or title="..." or path="..."
  const attrMatch = header.match(
    /(?:file|filepath|path|filename|title)\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s]+))/i
  );
  let explicitPath = attrMatch?.[1] || attrMatch?.[2] || attrMatch?.[3];

  // Remove attribute tokens to inspect remaining language/path tokens
  const withoutAttrs = header
    .replace(/(?:file|filepath|path|filename|title)\s*=\s*(?:"[^"]+"|'[^']+'|[^\s]+)/gi, ' ')
    .trim();

  // Pattern 2: ```tsx:src/App.tsx
  if (!explicitPath && withoutAttrs.includes(':')) {
    const colonIdx = withoutAttrs.indexOf(':');
    const maybeLang = withoutAttrs.slice(0, colonIdx).trim().toLowerCase();
    const maybePath = withoutAttrs.slice(colonIdx + 1).trim();
    if (isLikelyFilePath(maybePath)) {
      return {
        lang: maybeLang || inferLangFromPath(maybePath),
        explicitPath: normalizeProjectPath(maybePath),
      };
    }
  }

  const tokens = withoutAttrs.split(/\s+/).filter(Boolean);
  let lang = 'text';

  for (const tok of tokens) {
    if (!explicitPath && isLikelyFilePath(tok)) {
      explicitPath = normalizeProjectPath(tok);
    } else if (lang === 'text') {
      lang = tok.toLowerCase();
    }
  }

  if (explicitPath && lang === 'text') {
    lang = inferLangFromPath(explicitPath);
  }

  return {
    lang: lang || 'text',
    explicitPath: explicitPath ? normalizeProjectPath(explicitPath) : undefined,
  };
}

function inferLangFromPath(path: string): string {
  const base = path.split('/').pop()?.toLowerCase() || '';
  if (base === 'dockerfile') return 'dockerfile';
  if (base.startsWith('.env')) return 'env';
  const ext = base.split('.').pop()?.toLowerCase() || '';
  return EXT_TO_LANG[ext] || ext || 'text';
}

function extractPathFromPrecedingContext(precedingText: string): string | undefined {
  const lines = precedingText
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(-2);

  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    const clean = line
      .replace(/^#{1,6}\s+/, '')
      .replace(/^(?:file|path|filename)\s*:\s*/i, '')
      .replace(/^\*\*|\*\*$/g, '')
      .replace(/^`|`$/g, '')
      .replace(/:$/, '')
      .trim();

    if (isLikelyFilePath(clean)) {
      return normalizeProjectPath(clean);
    }

    const backtickMatch = line.match(/`([a-zA-Z0-9_.\-/]+\.[a-zA-Z0-9]{1,8}|Dockerfile|\.env(?:\.[a-zA-Z0-9_-]+)?)`/i);
    if (backtickMatch?.[1] && isLikelyFilePath(backtickMatch[1])) {
      return normalizeProjectPath(backtickMatch[1]);
    }
  }

  return undefined;
}

function extractPathFromFirstLines(content: string): string | undefined {
  const lines = content.split('\n').slice(0, 2);
  for (const line of lines) {
    const trimmed = line.trim();
    const cleaned = trimmed
      .replace(/^\/\/\s*/, '')
      .replace(/^\/\*\*?\s*/, '')
      .replace(/\*\/$/, '')
      .replace(/^<!--\s*/, '')
      .replace(/-->$/, '')
      .replace(/^#\s*/, '')
      .replace(/^(?:file|filepath|path|filename)\s*:\s*/i, '')
      .trim();

    if (isLikelyFilePath(cleaned)) {
      return normalizeProjectPath(cleaned);
    }
  }
  return undefined;
}

function isWebLanguage(lang: string, content: string): boolean {
  const normalized = lang.toLowerCase();
  if (WEB_LANGS.has(normalized)) return true;
  const trimmed = content.trim().toLowerCase();
  return trimmed.startsWith('<!doctype html') || trimmed.startsWith('<html') || trimmed.startsWith('<svg');
}

function isFullStackCandidateBlock(
  lang: string,
  explicitPath: string | undefined,
  content: string
): boolean {
  if (isWebLanguage(lang, content)) return true;
  const normalized = lang.toLowerCase();
  if (!FULLSTACK_LANGS.has(normalized)) return false;
  if (explicitPath) return true;
  return normalized === 'sql' || normalized === 'prisma';
}

export function classifyProjectFileLayer(
  filePath: string,
  language: string,
  content: string
): ProjectLayer {
  const lower = filePath.toLowerCase();
  const base = lower.split('/').pop() || lower;
  const lang = language.toLowerCase();

  if (
    lang === 'sql' ||
    lang === 'prisma' ||
    lower.endsWith('.sql') ||
    lower.endsWith('.prisma') ||
    /(?:^|\/)(?:db|database|prisma|drizzle|migrations?|supabase)\//.test(lower) ||
    /(?:schema|seed|migrate|drizzle\.config)\.(?:ts|js|sql|prisma)$/.test(base)
  ) {
    return 'database';
  }

  if (
    base === 'package.json' ||
    base === 'tsconfig.json' ||
    base === 'dockerfile' ||
    base.startsWith('.env') ||
    base.startsWith('docker-compose') ||
    base.startsWith('vite.config') ||
    base.startsWith('next.config') ||
    base === 'tailwind.config.js' ||
    base === 'tailwind.config.ts' ||
    base === 'vercel.json' ||
    base === 'netlify.toml' ||
    base === 'readme.md' ||
    base === 'requirements.txt' ||
    lang === 'env' ||
    lang === 'dockerfile' ||
    lang === 'yaml' ||
    lang === 'toml' ||
    lang === 'sh' ||
    lang === 'md'
  ) {
    return 'config';
  }

  if (
    lang === 'py' ||
    /(?:^|\/)(?:server|backend|api|routes?|controllers?|middleware|services?)\b/.test(lower) ||
    /\b(?:express\(|new\s+Hono\(|FastAPI\(|app\.listen\(|createServer\(|export\s+async\s+function\s+(?:GET|POST|PUT|PATCH|DELETE)\b)/.test(
      content
    )
  ) {
    return 'backend';
  }

  return 'frontend';
}

function inferFallbackFilePath(
  lang: string,
  content: string,
  usedPaths: Set<string>,
  counter: number
): string {
  const l = lang.toLowerCase();
  const trimmed = content.trim();

  const pickUnique = (preferred: string, prefix: string, ext: string): string => {
    if (!usedPaths.has(preferred)) return preferred;
    let n = 2;
    while (usedPaths.has(`${prefix}-${n}.${ext}`)) n += 1;
    return `${prefix}-${n}.${ext}`;
  };

  if (l === 'html' || l === 'htm' || trimmed.toLowerCase().startsWith('<!doctype html') || trimmed.toLowerCase().startsWith('<html')) {
    return pickUnique('index.html', 'page', 'html');
  }
  if (l === 'css' || l === 'scss') {
    return pickUnique('styles/main.css', 'styles/sheet', l === 'scss' ? 'scss' : 'css');
  }
  if (l === 'sql') {
    return pickUnique('src/db/schema.sql', 'src/db/migration', 'sql');
  }
  if (l === 'prisma') {
    return pickUnique('prisma/schema.prisma', 'prisma/model', 'prisma');
  }
  if (l === 'env' || l === 'dotenv') {
    return usedPaths.has('.env.example') ? '.env.local.example' : '.env.example';
  }
  if (l === 'dockerfile' || l === 'docker') {
    return usedPaths.has('Dockerfile') ? `Dockerfile.${counter}` : 'Dockerfile';
  }
  if (l === 'py' || l === 'python') {
    return pickUnique('backend/main.py', 'backend/module', 'py');
  }
  if (l === 'tsx' || l === 'jsx') {
    const ext = l;
    if (/createRoot|ReactDOM\.render/i.test(content)) {
      return pickUnique(`src/main.${ext}`, 'src/entry', ext);
    }
    if (/export\s+default\s+/i.test(content) || /function\s+App\b|const\s+App\b/.test(content)) {
      return pickUnique(`src/App.${ext}`, 'src/Component', ext);
    }
    return pickUnique(`src/Component${counter}.${ext}`, 'src/Module', ext);
  }
  if (l === 'ts' || l === 'typescript' || l === 'js' || l === 'javascript' || l === 'mjs') {
    const ext = l === 'ts' || l === 'typescript' ? 'ts' : 'js';
    if (/\b(?:express\(|new\s+Hono\(|app\.listen\()/i.test(content)) {
      return pickUnique(`server.${ext}`, 'api/handler', ext);
    }
    if (/\b(?:pgTable|sqliteTable|mysqlTable|drizzle\()/i.test(content)) {
      return pickUnique(`src/db/schema.${ext}`, 'src/db/module', ext);
    }
    return pickUnique(`src/main.${ext}`, 'src/script', ext);
  }
  if (l === 'json') {
    if (/"dependencies"|"scripts"|"devDependencies"/.test(content)) {
      return pickUnique('package.json', 'data/config', 'json');
    }
    if (/"compilerOptions"/.test(content)) {
      return pickUnique('tsconfig.json', 'data/tsconfig', 'json');
    }
    return pickUnique('src/data.json', 'src/data', 'json');
  }
  if (l === 'svg' || trimmed.startsWith('<svg')) {
    return pickUnique('assets/graphic.svg', 'assets/graphic', 'svg');
  }

  const ext = getFileExtension(l);
  return pickUnique(`src/file-${counter}.${ext}`, 'src/file', ext);
}

function getDirectoryAndName(path: string): { directory: string; name: string } {
  const idx = path.lastIndexOf('/');
  if (idx === -1) return { directory: '', name: path };
  return {
    directory: path.slice(0, idx),
    name: path.slice(idx + 1),
  };
}

function getFileSortScore(file: ProjectFile): number {
  const p = file.path.toLowerCase();
  if (p === 'index.html') return 0;
  if (p.endsWith('.html')) return 1;
  if (p.endsWith('.css') || p.endsWith('.scss')) return 2;
  if (p === 'src/main.tsx' || p === 'src/main.ts' || p === 'src/index.tsx' || p === 'src/index.ts') return 3;
  if (p === 'src/app.tsx' || p === 'src/app.jsx') return 4;
  if (file.layer === 'frontend') return 5;
  if (file.layer === 'backend') return 6;
  if (file.layer === 'database') return 7;
  if (p === 'package.json' || p === '.env.example' || p === 'tsconfig.json') return 9;
  return 8;
}

function extractApiRoutesFromFiles(files: ProjectFile[]): DetectedApiRoute[] {
  const routes: DetectedApiRoute[] = [];
  const seen = new Set<string>();

  for (const file of files) {
    if (file.layer !== 'backend' && file.language !== 'ts' && file.language !== 'js' && file.language !== 'py') {
      continue;
    }

    // Express / Hono / Fastify: app.get('/api/...'), router.post('/...')
    const expressRegex =
      /\b(?:app|router|api|server)\.(get|post|put|patch|delete)\s*\(\s*['"`]([^'"`]+)['"`]/gi;
    let m: RegExpExecArray | null;
    while ((m = expressRegex.exec(file.content)) !== null) {
      const method = m[1].toUpperCase();
      const routePath = m[2];
      const key = `${method}:${routePath}`;
      if (!seen.has(key)) {
        seen.add(key);
        routes.push({ method, path: routePath, sourceFile: file.path });
      }
    }

    // FastAPI: @app.get("/api/...")
    const fastApiRegex = /@(?:app|router)\.(get|post|put|patch|delete)\s*\(\s*['"]([^'"]+)['"]/gi;
    while ((m = fastApiRegex.exec(file.content)) !== null) {
      const method = m[1].toUpperCase();
      const routePath = m[2];
      const key = `${method}:${routePath}`;
      if (!seen.has(key)) {
        seen.add(key);
        routes.push({ method, path: routePath, sourceFile: file.path });
      }
    }

    // Next.js App Router route.ts: export async function GET / POST
    if (/route\.(?:ts|js)$/i.test(file.path)) {
      const nextRoutePath =
        '/' +
        file.path
          .replace(/^(?:src\/)?app\//i, '')
          .replace(/\/route\.(?:ts|js)$/i, '');
      const nextMethodRegex = /export\s+(?:async\s+)?function\s+(GET|POST|PUT|PATCH|DELETE)\b/g;
      while ((m = nextMethodRegex.exec(file.content)) !== null) {
        const method = m[1].toUpperCase();
        const key = `${method}:${nextRoutePath}`;
        if (!seen.has(key)) {
          seen.add(key);
          routes.push({ method, path: nextRoutePath, sourceFile: file.path });
        }
      }
    }
  }

  return routes.slice(0, 24);
}

function extractDbModelsFromFiles(files: ProjectFile[]): DetectedDbModel[] {
  const models: DetectedDbModel[] = [];
  const seen = new Set<string>();

  for (const file of files) {
    // SQL CREATE TABLE
    const sqlRegex = /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?[`"']?([a-zA-Z_][a-zA-Z0-9_]*)[`"']?/gi;
    let m: RegExpExecArray | null;
    while ((m = sqlRegex.exec(file.content)) !== null) {
      const name = m[1];
      if (!seen.has(name.toLowerCase())) {
        seen.add(name.toLowerCase());
        models.push({ name, kind: 'SQL Table', sourceFile: file.path });
      }
    }

    // Drizzle pgTable / sqliteTable / mysqlTable
    const drizzleRegex =
      /\b(?:pgTable|sqliteTable|mysqlTable)\s*\(\s*['"]([a-zA-Z_][a-zA-Z0-9_]*)['"]/g;
    while ((m = drizzleRegex.exec(file.content)) !== null) {
      const name = m[1];
      if (!seen.has(name.toLowerCase())) {
        seen.add(name.toLowerCase());
        models.push({ name, kind: 'Drizzle Table', sourceFile: file.path });
      }
    }

    // Prisma model Foo {
    if (file.language === 'prisma' || file.path.toLowerCase().endsWith('.prisma')) {
      const prismaRegex = /^\s*model\s+([A-Z][a-zA-Z0-9_]*)\s*\{/gm;
      while ((m = prismaRegex.exec(file.content)) !== null) {
        const name = m[1];
        if (!seen.has(name.toLowerCase())) {
          seen.add(name.toLowerCase());
          models.push({ name, kind: 'Prisma Model', sourceFile: file.path });
        }
      }
    }
  }

  return models.slice(0, 20);
}

function extractEnvVarsFromFiles(files: ProjectFile[]): string[] {
  const vars = new Set<string>();

  for (const file of files) {
    if (file.path.toLowerCase().includes('.env') || file.language === 'env') {
      const envLineRegex = /^\s*([A-Z][A-Z0-9_]{1,48})\s*=/gm;
      let m: RegExpExecArray | null;
      while ((m = envLineRegex.exec(file.content)) !== null) {
        vars.add(m[1]);
      }
    }
    const processEnvRegex = /\bprocess\.env\.([A-Z][A-Z0-9_]{1,48})\b/g;
    let m: RegExpExecArray | null;
    while ((m = processEnvRegex.exec(file.content)) !== null) {
      vars.add(m[1]);
    }
  }

  return Array.from(vars).slice(0, 16);
}

function inferProjectTitle(files: ProjectFile[], fullText: string, isFullStack: boolean): string {
  const htmlFile = files.find((f) => f.language === 'html' || f.path.toLowerCase().endsWith('.html'));
  if (htmlFile) {
    const titleMatch = htmlFile.content.match(/<title>([^<]{1,60})<\/title>/i);
    if (titleMatch?.[1]?.trim()) return titleMatch[1].trim();
  }

  const headingMatch = fullText.match(/^#{1,3}\s+([^\n]{3,60})$/m);
  if (headingMatch?.[1]) {
    const cleaned = headingMatch[1].replace(/[`*]/g, '').trim();
    if (!isLikelyFilePath(cleaned)) return cleaned;
  }

  const h1Match = files
    .map((f) => f.content.match(/<h1[^>]*>([^<{]{2,50})<\/h1>/i)?.[1]?.trim())
    .find(Boolean);
  if (h1Match) return h1Match;

  if (isFullStack) return 'Full-Stack App';
  return files.length > 1 ? 'Website Project' : 'Web Preview';
}

export function slugifyProjectTitle(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || 'vellum-website';
}

export function extractWebsiteProjectFromText(
  messageId: string,
  text: string
): WebsiteProject | null {
  if (!text) return null;

  const fenceRegex = /```([^\n`]*)\n([\s\S]*?)(?:```|$)/g;
  const rawBlocks: {
    lang: string;
    explicitPath?: string;
    content: string;
  }[] = [];

  let match: RegExpExecArray | null;
  let lastEnd = 0;

  while ((match = fenceRegex.exec(text)) !== null) {
    const preceding = text.slice(lastEnd, match.index);
    lastEnd = match.index + match[0].length;

    const header = parseFenceHeader(match[1] || '');
    const content = (match[2] || '').replace(/\n$/, '');
    if (!content.trim()) continue;

    const explicitPath =
      header.explicitPath ||
      extractPathFromPrecedingContext(preceding) ||
      extractPathFromFirstLines(content);

    const effectiveLang =
      header.lang && header.lang !== 'text'
        ? header.lang
        : explicitPath
          ? inferLangFromPath(explicitPath)
          : 'text';

    if (!isFullStackCandidateBlock(effectiveLang, explicitPath, content)) {
      continue;
    }

    rawBlocks.push({
      lang: effectiveLang,
      explicitPath,
      content,
    });
  }

  if (rawBlocks.length === 0) return null;

  const hasHtml = rawBlocks.some(
    (b) =>
      b.lang === 'html' ||
      b.lang === 'htm' ||
      b.content.trim().toLowerCase().startsWith('<!doctype html') ||
      b.content.trim().toLowerCase().startsWith('<html')
  );
  const hasReactOrTsApp = rawBlocks.some(
    (b) =>
      (b.lang === 'tsx' || b.lang === 'jsx') &&
      (/export\s+default/.test(b.content) || /createRoot|ReactDOM/.test(b.content) || b.content.includes('</'))
  );
  const hasCoreWebOrServerCode = rawBlocks.some((b) =>
    ['html', 'htm', 'css', 'js', 'javascript', 'jsx', 'ts', 'typescript', 'tsx', 'py', 'python', 'sql', 'prisma'].includes(
      b.lang
    )
  );

  const isMultiFile = rawBlocks.length >= 2 && hasCoreWebOrServerCode;
  const isSinglePreviewableWeb =
    rawBlocks.length === 1 &&
    (hasHtml || hasReactOrTsApp) &&
    (rawBlocks[0].content.split('\n').length >= 6 || rawBlocks[0].content.trim().length >= 160);

  if (!isMultiFile && !isSinglePreviewableWeb) {
    return null;
  }

  const fileMap = new Map<string, ProjectFile>();
  const usedPaths = new Set<string>();

  rawBlocks.forEach((block, idx) => {
    const path = block.explicitPath || inferFallbackFilePath(block.lang, block.content, usedPaths, idx + 1);
    usedPaths.add(path);
    const { directory, name } = getDirectoryAndName(path);
    const normalizedLang = normalizeLanguage(block.lang, path);
    const layer = classifyProjectFileLayer(path, normalizedLang, block.content);

    fileMap.set(path, {
      path,
      name,
      directory,
      language: normalizedLang,
      content: block.content,
      lineCount: block.content.split('\n').length,
      layer,
    });
  });

  const unsortedFiles = Array.from(fileMap.values());
  const layerCounts: Record<ProjectLayer, number> = {
    frontend: 0,
    backend: 0,
    database: 0,
    config: 0,
  };
  for (const f of unsortedFiles) {
    layerCounts[f.layer || 'frontend'] += 1;
  }

  const files = unsortedFiles.sort((a, b) => {
    const scoreDiff = getFileSortScore(a) - getFileSortScore(b);
    if (scoreDiff !== 0) return scoreDiff;
    return a.path.localeCompare(b.path);
  });

  const entryHtmlFile =
    files.find((f) => f.path.toLowerCase() === 'index.html') ||
    files.find((f) => f.language === 'html');

  const hasTypeScript = files.some((f) => f.language === 'ts' || f.language === 'tsx');
  const hasReactTsx = files.some((f) => f.language === 'tsx' || f.language === 'jsx');
  const hasHtmlFile = Boolean(entryHtmlFile);
  const hasCssFile = files.some((f) => f.language === 'css' || f.language === 'scss');
  const hasJsFile = files.some((f) => f.language === 'js' || f.language === 'jsx');
  const hasBackend = layerCounts.backend > 0;
  const hasDatabase = layerCounts.database > 0;
  const isFullStack = hasBackend || hasDatabase;

  const apiRoutes = extractApiRoutesFromFiles(files);
  const dbModels = extractDbModelsFromFiles(files);
  const envVars = extractEnvVarsFromFiles(files);

  const stackLabels: string[] = [];
  if (hasReactTsx) stackLabels.push('React');
  if (files.some((f) => /\bexpress\b/i.test(f.content))) stackLabels.push('Express');
  else if (files.some((f) => /\bhono\b/i.test(f.content))) stackLabels.push('Hono');
  else if (files.some((f) => f.language === 'py')) stackLabels.push('FastAPI');

  if (files.some((f) => f.language === 'prisma' || /\bprisma\b/i.test(f.path))) stackLabels.push('Prisma');
  else if (files.some((f) => /\bdrizzle-orm\b|\bpgTable\b|\bsqliteTable\b/.test(f.content))) stackLabels.push('Drizzle');
  else if (hasDatabase) stackLabels.push('SQL');

  if (hasTypeScript) stackLabels.push('TypeScript');
  if (hasHtmlFile && stackLabels.length < 4) stackLabels.push('HTML');
  if (hasCssFile && stackLabels.length < 4) stackLabels.push('CSS');
  if (hasJsFile && !hasTypeScript && stackLabels.length < 4) stackLabels.push('JavaScript');

  const title = inferProjectTitle(files, text, isFullStack);
  const hasFrontendPreviewTarget =
    hasHtmlFile ||
    hasReactTsx ||
    files.some((f) => (f.layer || 'frontend') === 'frontend' && (f.language === 'ts' || f.language === 'js'));

  return {
    id: `${messageId}_project`,
    messageId,
    title,
    slug: slugifyProjectTitle(title),
    files,
    entryHtmlPath: entryHtmlFile?.path,
    hasTypeScript,
    hasReactTsx,
    isMultiFile: files.length > 1,
    isFullStack,
    previewable: hasFrontendPreviewTarget,
    stackLabels: stackLabels.slice(0, 4),
    layerCounts,
    apiRoutes,
    dbModels,
    envVars,
  };
}

function normalizeLanguage(lang: string, path: string): string {
  const lower = lang.toLowerCase();
  if (lower === 'typescript') return 'ts';
  if (lower === 'javascript' || lower === 'mjs' || lower === 'cjs') return 'js';
  if (lower === 'htm') return 'html';
  if (lower === 'python') return 'py';
  if (lower === 'dotenv') return 'env';
  if (lower === 'docker') return 'dockerfile';
  if (lower === 'text' && (path.includes('.') || /dockerfile|\.env/i.test(path))) {
    return inferLangFromPath(path);
  }
  return lower;
}

export function extractArtifactsFromText(messageId: string, text: string): ArtifactItem[] {
  if (!text) return [];

  const artifacts: ArtifactItem[] = [];
  const fenceRegex = /```([^\n`]*)\n([\s\S]*?)(?:```|$)/g;
  let match: RegExpExecArray | null;
  let index = 0;

  while ((match = fenceRegex.exec(text)) !== null) {
    const header = parseFenceHeader(match[1] || '');
    const rawLang = header.lang || 'text';
    const content = match[2] || '';

    // Only treat substantial code blocks (>= 6 lines or >= 160 chars) as Canvas artifacts
    const lineCount = content.split('\n').length;
    if (lineCount < 6 && content.trim().length < 160) {
      continue;
    }

    index += 1;
    const isHtmlLike =
      PREVIEWABLE_LANGS.has(rawLang) ||
      (rawLang === 'xml' && content.trim().startsWith('<svg')) ||
      content.trim().toLowerCase().startsWith('<!doctype html');

    const title = header.explicitPath || inferArtifactTitle(content, rawLang, index);

    artifacts.push({
      id: `${messageId}_art_${index}`,
      title,
      language: rawLang || 'text',
      content: content.replace(/\n$/, ''),
      previewable: isHtmlLike,
      filePath: header.explicitPath,
    });
  }

  return artifacts;
}

function inferArtifactTitle(content: string, lang: string, index: number): string {
  const titleMatch = content.match(/<title>([^<]{1,50})<\/title>/i);
  if (titleMatch?.[1]) {
    return titleMatch[1].trim();
  }

  const firstLine = content.split('\n')[0]?.trim() || '';
  const commentClean = firstLine
    .replace(/^(\/\/|#|<!--|--|\/\*+)\s*/, '')
    .replace(/(-->|\*+\/)$/, '')
    .trim();

  if (commentClean && commentClean.length <= 42 && !commentClean.startsWith('<') && !commentClean.includes('{')) {
    return commentClean;
  }

  const label = lang ? lang.toUpperCase() : 'Snippet';
  return `${label} Draft ${index}`;
}

export function getFileExtension(lang: string): string {
  return EXTENSION_MAP[lang.toLowerCase()] || 'txt';
}
