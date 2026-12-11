import { transform } from 'sucrase';
import { ProjectFile, WebsiteProject } from '../types';
import { normalizeProjectPath } from './artifacts';

export interface BundleResult {
  html: string;
  warnings: string[];
  error?: {
    filePath: string;
    message: string;
  };
}

function toUtf8Base64(str: string): string {
  const bytes = new TextEncoder().encode(str);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

function resolveRelativePath(fromFilePath: string, specifier: string): string {
  if (specifier.startsWith('/')) {
    return normalizeProjectPath(specifier);
  }
  const fromParts = fromFilePath.split('/').slice(0, -1);
  const specParts = specifier.split('/');
  const stack = [...fromParts];

  for (const part of specParts) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (stack.length > 0) stack.pop();
    } else {
      stack.push(part);
    }
  }
  return stack.join('/');
}

function findMatchingProjectFile(
  fileMap: Map<string, ProjectFile>,
  fromFilePath: string,
  specifier: string
): ProjectFile | undefined {
  const base = resolveRelativePath(fromFilePath, specifier);
  const candidates = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}.js`,
    `${base}.jsx`,
    `${base}.json`,
    `${base}.css`,
    `${base}.svg`,
    `${base}/index.ts`,
    `${base}/index.tsx`,
    `${base}/index.js`,
    `${base}/index.jsx`,
  ];

  for (const candidate of candidates) {
    const hit = fileMap.get(candidate);
    if (hit) return hit;
  }

  // Also try case-insensitive match as fallback
  const lowerCandidates = new Set(candidates.map((c) => c.toLowerCase()));
  for (const [k, file] of fileMap.entries()) {
    if (lowerCandidates.has(k.toLowerCase())) return file;
  }
  return undefined;
}

function stripCssDirectivesForBrowser(css: string): {
  cleanedCss: string;
  usesTailwindDirective: boolean;
} {
  let usesTailwindDirective = false;
  const lines = css.split('\n').filter((line) => {
    const trimmed = line.trim();
    if (/^@import\s+["']tailwindcss["']\s*;?$/i.test(trimmed)) {
      usesTailwindDirective = true;
      return false;
    }
    if (/^@tailwind\s+(base|components|utilities|variants)\s*;?$/i.test(trimmed)) {
      usesTailwindDirective = true;
      return false;
    }
    return true;
  });
  return { cleanedCss: lines.join('\n'), usesTailwindDirective };
}

function escapeHtmlText(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const RUNTIME_ERROR_REPORTER_SCRIPT = `<script>
(function(){
  if (window.__vellumErrorReporterInstalled) return;
  window.__vellumErrorReporterInstalled = true;
  function showBanner(msg) {
    var existing = document.getElementById('__vellum_runtime_err');
    if (!existing) {
      existing = document.createElement('div');
      existing.id = '__vellum_runtime_err';
      existing.style.cssText = 'position:fixed;bottom:12px;left:12px;right:12px;z-index:999999;background:#1c1917;color:#fef2f2;border:1px solid #dc2626;padding:12px 14px;font-family:ui-monospace,monospace;font-size:12px;line-height:1.5;max-height:42vh;overflow:auto;box-shadow:0 12px 32px rgba(0,0,0,0.35);';
      var title = document.createElement('div');
      title.style.cssText = 'font-weight:700;color:#fca5a5;margin-bottom:4px;display:flex;justify-content:space-between;align-items:center;';
      title.textContent = 'Preview Runtime Notice';
      var closeBtn = document.createElement('button');
      closeBtn.textContent = 'Dismiss';
      closeBtn.style.cssText = 'background:transparent;border:1px solid rgba(255,255,255,0.25);color:#fff;padding:2px 8px;font-size:11px;cursor:pointer;';
      closeBtn.onclick = function(){ existing.remove(); };
      title.appendChild(closeBtn);
      existing.appendChild(title);
      var body = document.createElement('pre');
      body.style.cssText = 'margin:0;white-space:pre-wrap;word-break:break-word;';
      existing.appendChild(body);
      (document.body || document.documentElement).appendChild(existing);
    }
    var pre = existing.querySelector('pre');
    if (pre) pre.textContent = (pre.textContent ? pre.textContent + '\\n' : '') + msg;
  }
  window.addEventListener('error', function(e) {
    showBanner((e && e.message) ? e.message : String(e));
  });
  window.addEventListener('unhandledrejection', function(e) {
    var reason = e && e.reason ? (e.reason.message || String(e.reason)) : 'Unhandled promise rejection';
    showBanner(reason);
  });
})();
</script>`;

function buildFallbackErrorHtml(filePath: string, message: string): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Build Notice</title>
  <style>
    body {
      margin: 0;
      padding: 28px;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      background: #f7f6f0;
      color: #292524;
    }
    .box {
      max-width: 680px;
      margin: 0 auto;
      border: 1px solid rgba(185, 56, 10, 0.35);
      background: #fbfaf6;
      padding: 20px 24px;
    }
    .tag {
      font-family: ui-monospace, monospace;
      font-size: 12px;
      color: #b9380a;
      margin-bottom: 8px;
    }
    pre {
      margin: 12px 0 0;
      padding: 12px;
      background: rgba(41, 37, 36, 0.04);
      font-family: ui-monospace, monospace;
      font-size: 12px;
      overflow-x: auto;
      white-space: pre-wrap;
    }
  </style>
</head>
<body>
  <div class="box">
    <div class="tag">Compilation issue in ${escapeHtmlText(filePath)}</div>
    <div>Check the source tab to inspect or adjust the highlighted code.</div>
    <pre>${escapeHtmlText(message)}</pre>
  </div>
</body>
</html>`;
}

const FULLSTACK_API_SANDBOX_SCRIPT = `<script>
(function(){
  if (window.__vellumApiBridgeInstalled || typeof window.fetch !== 'function') return;
  window.__vellumApiBridgeInstalled = true;
  var realFetch = window.fetch.bind(window);
  var store = {};
  function collectionFor(path) {
    var parts = path.replace(/^\\/api\\/?/, '').split('/').filter(Boolean);
    return parts[0] || 'items';
  }
  window.fetch = function(input, init) {
    var url = typeof input === 'string' ? input : (input && input.url) || '';
    if (!url.startsWith('/api/') && !url.startsWith('./api/')) {
      return realFetch(input, init);
    }
    var cleanPath = url.replace(/^\\./, '').split('?')[0];
    var method = ((init && init.method) || (typeof input !== 'string' && input && input.method) || 'GET').toUpperCase();
    var col = collectionFor(cleanPath);
    if (!store[col]) store[col] = [];
    var payload = null;
    if (init && typeof init.body === 'string') {
      try { payload = JSON.parse(init.body); } catch (_) { payload = { raw: init.body }; }
    }
    var responseBody;
    if (method === 'GET') {
      if (cleanPath === '/api/health') {
        responseBody = { ok: true, mode: 'preview-sandbox' };
      } else {
        responseBody = store[col];
      }
    } else if (method === 'POST') {
      var created = Object.assign({ id: Date.now().toString(36), createdAt: new Date().toISOString() }, payload || {});
      store[col].unshift(created);
      responseBody = created;
    } else if (method === 'PUT' || method === 'PATCH') {
      var idPart = cleanPath.split('/').pop();
      var updated = null;
      store[col] = store[col].map(function(item) {
        if (String(item.id) === String(idPart)) {
          updated = Object.assign({}, item, payload || {});
          return updated;
        }
        return item;
      });
      responseBody = updated || Object.assign({ id: idPart }, payload || {});
    } else if (method === 'DELETE') {
      var delId = cleanPath.split('/').pop();
      store[col] = store[col].filter(function(item) { return String(item.id) !== String(delId); });
      responseBody = { ok: true, deletedId: delId };
    } else {
      responseBody = { ok: true };
    }
    return Promise.resolve(new Response(JSON.stringify(responseBody), {
      status: method === 'POST' ? 201 : 200,
      headers: { 'Content-Type': 'application/json' }
    }));
  };
})();
</script>`;

export function bundleWebsiteProjectForPreview(project: WebsiteProject): BundleResult {
  const warnings: string[] = [];
  const fileMap = new Map<string, ProjectFile>();
  for (const file of project.files) {
    fileMap.set(file.path, file);
  }

  const importMap: Record<string, string> = {
    react: 'https://esm.sh/react@19.0.0',
    'react/': 'https://esm.sh/react@19.0.0/',
    'react/jsx-runtime': 'https://esm.sh/react@19.0.0/jsx-runtime',
    'react-dom': 'https://esm.sh/react-dom@19.0.0',
    'react-dom/': 'https://esm.sh/react-dom@19.0.0/',
    'react-dom/client': 'https://esm.sh/react-dom@19.0.0/client',
    'lucide-react': 'https://esm.sh/lucide-react@0.475.0?external=react',
    'framer-motion': 'https://esm.sh/framer-motion@11.15.0?external=react,react-dom',
    clsx: 'https://esm.sh/clsx@2.1.1',
    'tailwind-merge': 'https://esm.sh/tailwind-merge@2.6.0',
  };

  const importedCssPaths = new Set<string>();
  const transpiledModuleCode = new Map<string, string>();
  let usesTailwind = false;

  // 1. Transpile frontend TS/TSX/JS/JSX and serialize frontend JSON/SVG modules
  for (const file of project.files) {
    if (file.layer === 'backend' || file.layer === 'database' || file.layer === 'config') {
      continue;
    }

    const lang = file.language.toLowerCase();

    if (lang === 'json') {
      const moduleJs = `export default ${file.content.trim() || '{}'};`;
      importMap[`@vellum/${file.path}`] = `data:text/javascript;base64,${toUtf8Base64(moduleJs)}`;
      continue;
    }

    if (lang === 'svg') {
      const svgUri = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(file.content)}`;
      const moduleJs = `export default ${JSON.stringify(svgUri)};`;
      importMap[`@vellum/${file.path}`] = `data:text/javascript;base64,${toUtf8Base64(moduleJs)}`;
      continue;
    }

    if (!['ts', 'tsx', 'js', 'jsx'].includes(lang)) {
      continue;
    }

    try {
      let source = file.content;

      // Ensure React is imported when classic JSX is compiled for tsx/jsx files
      const isJsxFile = lang === 'tsx' || lang === 'jsx';
      if (isJsxFile && !/\bimport\s+(?:React\b|\*\s+as\s+React\b|\{[^}]*\}\s+from\s+['"]react['"])/.test(source)) {
        source = `import React from "react";\n${source}`;
      } else if (isJsxFile && !/\bimport\s+(?:React\b|\*\s+as\s+React\b)/.test(source)) {
        source = `import React from "react";\n${source}`;
      }

      const transforms: ('typescript' | 'jsx')[] = [];
      if (lang === 'ts' || lang === 'tsx') transforms.push('typescript');
      if (lang === 'jsx' || lang === 'tsx') transforms.push('jsx');

      let compiled =
        transforms.length > 0
          ? transform(source, {
              transforms,
              jsxRuntime: 'classic',
              production: true,
              filePath: file.path,
            }).code
          : source;

      // Rewrite CSS side-effect imports (e.g. import './styles.css';)
      compiled = compiled.replace(
        /^\s*import\s+['"]([^'"]+\.(?:css|scss))['"]\s*;?\s*$/gm,
        (_full, spec: string) => {
          const cssMatch = findMatchingProjectFile(fileMap, file.path, spec);
          if (cssMatch) {
            importedCssPaths.add(cssMatch.path);
          }
          return `/* inlined stylesheet: ${spec} */`;
        }
      );

      // Rewrite relative JS/TS/JSON/SVG imports and register bare npm imports
      compiled = compiled.replace(
        /(\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(['"])([^'"]+)\2/g,
        (full, prefix: string, quote: string, spec: string) => {
          if (spec.startsWith('http://') || spec.startsWith('https://') || spec.startsWith('data:') || spec.startsWith('blob:')) {
            return full;
          }

          if (spec.startsWith('./') || spec.startsWith('../') || spec.startsWith('/')) {
            const matched = findMatchingProjectFile(fileMap, file.path, spec);
            if (matched) {
              if (matched.language === 'css' || matched.language === 'scss') {
                importedCssPaths.add(matched.path);
                return `${prefix}${quote}data:text/javascript;base64,${toUtf8Base64('export default {};')}${quote}`;
              }
              return `${prefix}${quote}@vellum/${matched.path}${quote}`;
            }
            warnings.push(`Unresolved local import "${spec}" in ${file.path}`);
            return full;
          }

          // Bare npm package specifier (e.g. "canvas-confetti" or "three")
          if (!importMap[spec]) {
            const rootPkg = spec.startsWith('@')
              ? spec.split('/').slice(0, 2).join('/')
              : spec.split('/')[0];
            if (!importMap[rootPkg]) {
              importMap[spec] = `https://esm.sh/${spec}?external=react,react-dom`;
            }
          }
          return full;
        }
      );

      transpiledModuleCode.set(file.path, compiled);
      importMap[`@vellum/${file.path}`] = `data:text/javascript;base64,${toUtf8Base64(compiled)}`;
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Syntax error while compiling script';
      return {
        html: buildFallbackErrorHtml(file.path, message),
        warnings,
        error: {
          filePath: file.path,
          message,
        },
      };
    }
  }

  // 2. Determine base HTML or synthesize host shell for TS/TSX-only apps
  const entryHtmlFile =
    project.entryHtmlPath ? fileMap.get(project.entryHtmlPath) : undefined;

  let html = entryHtmlFile?.content || '';
  const inlinedHtmlCssPaths = new Set<string>();
  const inlinedHtmlScriptPaths = new Set<string>();

  if (html) {
    const htmlBasePath = entryHtmlFile!.path;

    // Inline <link rel="stylesheet" href="..."> referencing local project files
    html = html.replace(
      /<link\b[^>]*rel=["']stylesheet["'][^>]*href=["']([^"']+)["'][^>]*\/?>/gi,
      (full, href: string) => {
        if (/^https?:\/\//i.test(href)) return full;
        const cssFile = findMatchingProjectFile(fileMap, htmlBasePath, href);
        if (!cssFile) return full;
        inlinedHtmlCssPaths.add(cssFile.path);
        const { cleanedCss, usesTailwindDirective } = stripCssDirectivesForBrowser(cssFile.content);
        if (usesTailwindDirective) usesTailwind = true;
        return `<style data-vellum-file="${escapeHtmlText(cssFile.path)}">\n${cleanedCss}\n</style>`;
      }
    );

    // Also handle href before rel attribute
    html = html.replace(
      /<link\b[^>]*href=["']([^"']+)["'][^>]*rel=["']stylesheet["'][^>]*\/?>/gi,
      (full, href: string) => {
        if (/^https?:\/\//i.test(href)) return full;
        const cssFile = findMatchingProjectFile(fileMap, htmlBasePath, href);
        if (!cssFile) return full;
        inlinedHtmlCssPaths.add(cssFile.path);
        const { cleanedCss, usesTailwindDirective } = stripCssDirectivesForBrowser(cssFile.content);
        if (usesTailwindDirective) usesTailwind = true;
        return `<style data-vellum-file="${escapeHtmlText(cssFile.path)}">\n${cleanedCss}\n</style>`;
      }
    );

    // Inline <img src="./assets/..."> for local SVG files
    html = html.replace(
      /(<img\b[^>]*\bsrc=)(["'])([^"']+\.svg)\2/gi,
      (full, prefix: string, quote: string, src: string) => {
        if (/^(https?:|data:|blob:)/i.test(src)) return full;
        const svgFile = findMatchingProjectFile(fileMap, htmlBasePath, src);
        if (!svgFile) return full;
        return `${prefix}${quote}data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgFile.content)}${quote}`;
      }
    );

    // Rewrite local <script ... src="..."></script>
    html = html.replace(
      /<script\b([^>]*)\bsrc=["']([^"']+)["']([^>]*)>\s*<\/script>/gi,
      (full, beforeAttrs: string, src: string, afterAttrs: string) => {
        if (/^(https?:|data:|blob:)/i.test(src)) return full;
        const scriptFile = findMatchingProjectFile(fileMap, htmlBasePath, src);
        if (!scriptFile) return full;

        inlinedHtmlScriptPaths.add(scriptFile.path);
        const attrsCombined = `${beforeAttrs} ${afterAttrs}`;
        const isExplicitModule = /type=["']module["']/i.test(attrsCombined);
        const compiledCode = transpiledModuleCode.get(scriptFile.path) || scriptFile.content;
        const hasEsmSyntax = /^\s*(?:import|export)\s+/m.test(compiledCode);

        if (isExplicitModule || hasEsmSyntax || scriptFile.language === 'tsx' || scriptFile.language === 'jsx') {
          return `<script type="module" data-vellum-entry="${escapeHtmlText(scriptFile.path)}">\nimport "@vellum/${scriptFile.path}";\n</script>`;
        }
        return `<script data-vellum-file="${escapeHtmlText(scriptFile.path)}">\n${compiledCode}\n</script>`;
      }
    );
  } else {
    // Synthesize clean HTML5 host for React/TSX or TS-only bundles
    const frontendFiles = project.files.filter((f) => (f.layer || 'frontend') === 'frontend');
    const mainEntry =
      frontendFiles.find((f) =>
        ['src/main.tsx', 'src/index.tsx', 'src/main.ts', 'src/index.ts', 'main.tsx', 'main.ts'].includes(
          f.path.toLowerCase()
        )
      ) ||
      frontendFiles.find((f) => /createRoot|ReactDOM\.render/i.test(f.content));

    const appEntry =
      frontendFiles.find((f) => ['src/app.tsx', 'src/app.jsx', 'app.tsx', 'app.jsx'].includes(f.path.toLowerCase())) ||
      frontendFiles.find((f) => f.language === 'tsx' || f.language === 'jsx') ||
      frontendFiles.find((f) => f.language === 'ts' || f.language === 'js');

    let mountScript = '';
    if (mainEntry) {
      inlinedHtmlScriptPaths.add(mainEntry.path);
      mountScript = `<script type="module">import "@vellum/${mainEntry.path}";</script>`;
    } else if (appEntry && (appEntry.language === 'tsx' || appEntry.language === 'jsx')) {
      inlinedHtmlScriptPaths.add(appEntry.path);
      mountScript = `<script type="module">
import React from "react";
import { createRoot } from "react-dom/client";
import * as AppModule from "@vellum/${appEntry.path}";

const Target = AppModule.default || AppModule.App || Object.values(AppModule).find((v) => typeof v === "function");
const rootEl = document.getElementById("root");
if (rootEl && Target) {
  createRoot(rootEl).render(React.createElement(Target));
}
</script>`;
    } else if (appEntry) {
      inlinedHtmlScriptPaths.add(appEntry.path);
      mountScript = `<script type="module">import "@vellum/${appEntry.path}";</script>`;
    }

    html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtmlText(project.title)}</title>
</head>
<body>
  <div id="root"></div>
  ${mountScript}
</body>
</html>`;
  }

  // 3. Inject any CSS files that were imported via JS/TS or not yet linked in HTML
  const extraStyles: string[] = [];
  for (const file of project.files) {
    if (file.language !== 'css' && file.language !== 'scss') continue;
    if (inlinedHtmlCssPaths.has(file.path)) continue;
    if (importedCssPaths.has(file.path) || !entryHtmlFile) {
      const { cleanedCss, usesTailwindDirective } = stripCssDirectivesForBrowser(file.content);
      if (usesTailwindDirective) usesTailwind = true;
      extraStyles.push(`<style data-vellum-file="${escapeHtmlText(file.path)}">\n${cleanedCss}\n</style>`);
    }
  }

  // Detect Tailwind utility class usage if no CSS file exists or Tailwind directives appeared
  const hasAnyCssFile = project.files.some((f) => f.language === 'css' || f.language === 'scss');
  const alreadyHasTailwindCdn = /cdn\.tailwindcss\.com|tailwindcss/i.test(html);
  const allMarkup = project.files.map((f) => f.content).join('\n');
  const looksLikeTailwindClasses =
    /(?:className|class)=["'][^"']*(?:\b(?:sm:|md:|lg:|bg-(?:slate|zinc|stone|neutral|emerald|amber|indigo|rose)-|text-(?:slate|zinc|stone|neutral)-|rounded-(?:lg|xl|2xl)|grid-cols-\d)\b)/.test(
      allMarkup
    );

  const tailwindScriptTag =
    !alreadyHasTailwindCdn && (usesTailwind || (!hasAnyCssFile && looksLikeTailwindClasses))
      ? `<script src="https://cdn.tailwindcss.com"></script>`
      : '';

  // 4. Inject importmap + extra styles + runtime error catcher into <head>
  const importMapTag = `<script type="importmap">\n${JSON.stringify({ imports: importMap }, null, 2)}\n</script>`;
  const headAdditions = [
    importMapTag,
    tailwindScriptTag,
    ...extraStyles,
    project.isFullStack ? FULLSTACK_API_SANDBOX_SCRIPT : '',
    RUNTIME_ERROR_REPORTER_SCRIPT,
  ]
    .filter(Boolean)
    .join('\n');

  if (/<head[^>]*>/i.test(html)) {
    html = html.replace(/<head([^>]*)>/i, `<head$1>\n${headAdditions}`);
  } else if (/<html[^>]*>/i.test(html)) {
    html = html.replace(/<html([^>]*)>/i, `<html$1>\n<head>\n${headAdditions}\n</head>`);
  } else {
    html = `<!doctype html><html><head>\n${headAdditions}\n</head><body>\n${html}\n</body></html>`;
  }

  // 5. If HTML exists, had no <script> referencing a JS/TS file, and there's an entry JS/TS file, auto-load it
  if (entryHtmlFile && inlinedHtmlScriptPaths.size === 0) {
    const frontendFiles = project.files.filter((f) => (f.layer || 'frontend') === 'frontend');
    const autoEntry =
      frontendFiles.find((f) =>
        ['src/main.tsx', 'src/main.ts', 'src/main.js', 'src/index.ts', 'src/index.js', 'main.ts', 'main.js', 'app.js'].includes(
          f.path.toLowerCase()
        )
      ) ||
      frontendFiles.find((f) => ['tsx', 'jsx', 'ts', 'js'].includes(f.language));

    if (autoEntry && !html.includes(`@vellum/${autoEntry.path}`)) {
      const autoTag = `<script type="module">\nimport "@vellum/${autoEntry.path}";\n</script>`;
      if (/<\/body>/i.test(html)) {
        html = html.replace(/<\/body>/i, `${autoTag}\n</body>`);
      } else {
        html += `\n${autoTag}`;
      }
    }
  }

  return {
    html,
    warnings,
  };
}
