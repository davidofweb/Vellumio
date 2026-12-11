import JSZip from 'jszip';
import { WebsiteProject } from '../types';

function detectImportedPackages(project: WebsiteProject): Set<string> {
  const pkgs = new Set<string>();
  const importRegex = /(?:from\s+|import\s*\(\s*|import\s+)['"]([^'"./][^'"]*)['"]/g;

  for (const file of project.files) {
    if (!['ts', 'tsx', 'js', 'jsx'].includes(file.language)) continue;
    let match: RegExpExecArray | null;
    while ((match = importRegex.exec(file.content)) !== null) {
      const spec = match[1];
      if (/^(https?:|data:|blob:)/.test(spec)) continue;
      const pkgName = spec.startsWith('@')
        ? spec.split('/').slice(0, 2).join('/')
        : spec.split('/')[0];
      if (pkgName) pkgs.add(pkgName);
    }
  }

  return pkgs;
}

function buildPackageJson(project: WebsiteProject): string {
  const detected = detectImportedPackages(project);
  const dependencies: Record<string, string> = {};

  if (project.hasReactTsx || detected.has('react')) {
    dependencies['react'] = '^19.0.0';
    dependencies['react-dom'] = '^19.0.0';
  }
  if (detected.has('lucide-react')) {
    dependencies['lucide-react'] = '^0.475.0';
  }
  if (detected.has('framer-motion')) {
    dependencies['framer-motion'] = '^11.15.0';
  }
  if (detected.has('clsx')) {
    dependencies['clsx'] = '^2.1.1';
  }
  if (detected.has('tailwind-merge')) {
    dependencies['tailwind-merge'] = '^2.6.0';
  }
  if (detected.has('express')) {
    dependencies['express'] = '^4.21.2';
  }
  if (detected.has('cors')) {
    dependencies['cors'] = '^2.8.5';
  }
  if (detected.has('dotenv')) {
    dependencies['dotenv'] = '^16.4.7';
  }
  if (detected.has('zod')) {
    dependencies['zod'] = '^3.24.0';
  }
  if (detected.has('hono')) {
    dependencies['hono'] = '^4.6.0';
  }
  if (detected.has('drizzle-orm')) {
    dependencies['drizzle-orm'] = '^0.38.0';
  }
  if (detected.has('pg')) {
    dependencies['pg'] = '^8.13.0';
  }

  for (const pkg of detected) {
    if (!dependencies[pkg] && pkg !== 'react-dom' && !pkg.startsWith('node:')) {
      dependencies[pkg] = 'latest';
    }
  }

  const devDependencies: Record<string, string> = {
    vite: '^6.0.0',
  };

  const serverEntry = project.files.find(
    (f) =>
      f.layer === 'backend' &&
      ['server.ts', 'server.js', 'src/server.ts', 'api/index.ts'].includes(f.path.toLowerCase())
  );

  if (project.hasTypeScript) {
    devDependencies['typescript'] = '^5.7.0';
    if (serverEntry) {
      devDependencies['tsx'] = '^4.19.0';
    }
  }
  if (detected.has('express')) {
    devDependencies['@types/express'] = '^5.0.0';
  }
  if (detected.has('cors')) {
    devDependencies['@types/cors'] = '^2.8.17';
  }
  if (project.hasReactTsx) {
    devDependencies['@vitejs/plugin-react'] = '^4.3.4';
    if (project.hasTypeScript) {
      devDependencies['@types/react'] = '^19.0.0';
      devDependencies['@types/react-dom'] = '^19.0.0';
    }
  }

  const scripts: Record<string, string> = {
    dev: serverEntry && project.hasTypeScript ? 'tsx watch ' + serverEntry.path : 'vite',
    'dev:client': 'vite',
    build: project.hasTypeScript ? 'tsc --noEmit && vite build' : 'vite build',
    preview: 'vite preview',
  };

  if (serverEntry) {
    scripts['start'] = serverEntry.path.endsWith('.ts')
      ? `tsx ${serverEntry.path}`
      : `node ${serverEntry.path}`;
  }

  const pkgJson = {
    name: project.slug,
    private: true,
    version: '1.0.0',
    type: 'module',
    scripts,
    ...(Object.keys(dependencies).length > 0 ? { dependencies } : {}),
    devDependencies,
  };

  return JSON.stringify(pkgJson, null, 2) + '\n';
}

function buildTsConfigJson(project: WebsiteProject): string {
  const config = {
    compilerOptions: {
      target: 'ES2022',
      useDefineForClassFields: true,
      lib: ['ES2022', 'DOM', 'DOM.Iterable'],
      module: 'ESNext',
      skipLibCheck: true,
      moduleResolution: 'bundler',
      allowImportingTsExtensions: true,
      isolatedModules: true,
      moduleDetection: 'force',
      noEmit: true,
      ...(project.hasReactTsx ? { jsx: 'react-jsx' } : {}),
      strict: true,
    },
    include: ['src', ...(project.isFullStack ? ['server.ts', 'api'] : [])],
  };

  return JSON.stringify(config, null, 2) + '\n';
}

function buildViteConfig(project: WebsiteProject): string {
  const proxyBlock = project.isFullStack
    ? `\n  server: {\n    proxy: {\n      '/api': 'http://localhost:3000',\n    },\n  },`
    : '';
  if (project.hasReactTsx) {
    return `import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],${proxyBlock}
});
`;
  }
  return `import { defineConfig } from 'vite';

export default defineConfig({${proxyBlock ? proxyBlock + '\n' : ''}});
`;
}

function buildFallbackIndexHtml(project: WebsiteProject): string {
  const entry =
    project.files.find((f) =>
      ['src/main.tsx', 'src/main.ts', 'src/index.tsx', 'src/index.ts'].includes(
        f.path.toLowerCase()
      )
    ) ||
    project.files.find(
      (f) => (f.layer || 'frontend') === 'frontend' && ['tsx', 'ts', 'jsx', 'js'].includes(f.language)
    );

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${project.title}</title>
  </head>
  <body>
    <div id="root"></div>
    ${entry ? `<script type="module" src="/${entry.path}"></script>` : ''}
  </body>
</html>
`;
}

function buildReadmeMd(project: WebsiteProject, usesViteTooling: boolean): string {
  const fileList = project.files.map((f) => `- \`${f.path}\`${f.layer ? ` (${f.layer})` : ''}`).join('\n');
  const stack = project.stackLabels.join(', ') || 'HTML / CSS / JS';

  return `# ${project.title}

Generated with Vellum ${project.isFullStack ? 'Full-Stack Studio' : 'Website Studio'} (${stack}).

## Project Files

${fileList}

## Local Development

${
  usesViteTooling
    ? `\`\`\`bash
npm install
${project.envVars && project.envVars.length > 0 ? 'cp .env.example .env\n' : ''}npm run dev
\`\`\`

To build for production:

\`\`\`bash
npm run build
\`\`\``
    : `Open \`index.html\` directly in your browser or serve the folder locally:

\`\`\`bash
npx serve .
\`\`\``
}

## Deployment

This archive includes \`vercel.json\` and \`netlify.toml\` so you can deploy directly by connecting the folder to Vercel or Netlify.
`;
}

function buildVercelJson(usesViteTooling: boolean): string {
  const config = usesViteTooling
    ? {
        buildCommand: 'npm run build',
        outputDirectory: 'dist',
        rewrites: [{ source: '/(.*)', destination: '/index.html' }],
      }
    : {
        rewrites: [{ source: '/(.*)', destination: '/index.html' }],
      };

  return JSON.stringify(config, null, 2) + '\n';
}

function buildNetlifyToml(usesViteTooling: boolean): string {
  if (usesViteTooling) {
    return `[build]
  command = "npm run build"
  publish = "dist"

[[redirects]]
  from = "/*"
  to = "/index.html"
  status = 200
`;
  }

  return `[build]
  publish = "."

[[redirects]]
  from = "/*"
  to = "/index.html"
  status = 200
`;
}

function ensureStaticAssetsLinkedInHtml(
  htmlContent: string,
  project: WebsiteProject
): string {
  let html = htmlContent;
  const cssFiles = project.files.filter((f) => f.language === 'css');
  const jsFiles = project.files.filter((f) => f.language === 'js');

  const missingCssLinks = cssFiles
    .filter((f) => !html.includes(f.name) && !html.includes(f.path))
    .map((f) => `  <link rel="stylesheet" href="./${f.path}" />`);

  if (missingCssLinks.length > 0) {
    if (/<\/head>/i.test(html)) {
      html = html.replace(/<\/head>/i, `${missingCssLinks.join('\n')}\n</head>`);
    } else {
      html = `${missingCssLinks.join('\n')}\n${html}`;
    }
  }

  const missingJsScripts = jsFiles
    .filter((f) => !html.includes(f.name) && !html.includes(f.path))
    .map((f) => {
      const isModule = /^\s*(?:import|export)\s+/m.test(f.content);
      return isModule
        ? `  <script type="module" src="./${f.path}"></script>`
        : `  <script src="./${f.path}" defer></script>`;
    });

  if (missingJsScripts.length > 0) {
    if (/<\/body>/i.test(html)) {
      html = html.replace(/<\/body>/i, `${missingJsScripts.join('\n')}\n</body>`);
    } else {
      html = `${html}\n${missingJsScripts.join('\n')}`;
    }
  }

  return html;
}

export function coerceArtifactToWebsiteProject(artifact: {
  id: string;
  title: string;
  language: string;
  content: string;
  filePath?: string;
}): WebsiteProject {
  const lang = artifact.language.toLowerCase();
  const slug = artifact.title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'vellum-website';

  const isHtml =
    lang === 'html' ||
    lang === 'htm' ||
    artifact.content.trim().toLowerCase().startsWith('<!doctype html') ||
    artifact.content.trim().toLowerCase().startsWith('<html');

  const path =
    artifact.filePath ||
    (isHtml
      ? 'index.html'
      : lang === 'css'
        ? 'styles/main.css'
        : lang === 'tsx' || lang === 'jsx'
          ? `src/App.${lang}`
          : lang === 'ts'
            ? 'src/main.ts'
            : lang === 'js'
              ? 'src/main.js'
              : lang === 'svg'
                ? 'assets/graphic.svg'
                : `src/file.${lang || 'txt'}`);

  const files = [
    {
      path,
      name: path.split('/').pop() || path,
      directory: path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '',
      language: isHtml ? 'html' : lang,
      content: artifact.content,
      lineCount: artifact.content.split('\n').length,
    },
  ];

  // If standalone HTML contains inline <style> or <script> blocks, also preserve index.html cleanly
  return {
    id: `${artifact.id}_project`,
    messageId: artifact.id,
    title: artifact.title,
    slug,
    files,
    entryHtmlPath: isHtml ? path : undefined,
    hasTypeScript: lang === 'ts' || lang === 'tsx',
    hasReactTsx: lang === 'tsx' || lang === 'jsx',
    isMultiFile: false,
    previewable: true,
    stackLabels: [isHtml ? 'HTML' : lang.toUpperCase()],
  };
}

export async function generateWebsiteProjectZipBlob(project: WebsiteProject): Promise<Blob> {
  const zip = new JSZip();
  const existingPaths = new Set(project.files.map((f) => f.path.toLowerCase()));

  const usesViteTooling =
    project.hasTypeScript ||
    project.hasReactTsx ||
    project.files.some((f) => f.path.startsWith('src/'));

  for (const file of project.files) {
    if (
      !usesViteTooling &&
      (file.path.toLowerCase() === 'index.html' || file.path === project.entryHtmlPath)
    ) {
      zip.file(file.path, ensureStaticAssetsLinkedInHtml(file.content, project));
    } else {
      zip.file(file.path, file.content);
    }
  }

  if (!existingPaths.has('index.html') && !project.entryHtmlPath) {
    const fallbackHtml = usesViteTooling
      ? buildFallbackIndexHtml(project)
      : ensureStaticAssetsLinkedInHtml(buildFallbackIndexHtml(project), project);
    zip.file('index.html', fallbackHtml);
  }

  if (usesViteTooling) {
    if (!existingPaths.has('package.json')) {
      zip.file('package.json', buildPackageJson(project));
    }
    if (project.hasTypeScript && !existingPaths.has('tsconfig.json')) {
      zip.file('tsconfig.json', buildTsConfigJson(project));
    }
    if (!existingPaths.has('vite.config.ts') && !existingPaths.has('vite.config.js')) {
      zip.file(project.hasTypeScript ? 'vite.config.ts' : 'vite.config.js', buildViteConfig(project));
    }
  }

  if (!existingPaths.has('.env.example') && project.envVars && project.envVars.length > 0) {
    zip.file(
      '.env.example',
      project.envVars.map((v) => `${v}=`).join('\n') + '\n'
    );
  }

  if (!existingPaths.has('readme.md')) {
    zip.file('README.md', buildReadmeMd(project, usesViteTooling));
  }

  if (!existingPaths.has('vercel.json')) {
    zip.file('vercel.json', buildVercelJson(usesViteTooling));
  }

  if (!existingPaths.has('netlify.toml')) {
    zip.file('netlify.toml', buildNetlifyToml(usesViteTooling));
  }

  return zip.generateAsync({
    type: 'blob',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });
}

export async function downloadWebsiteProjectZip(project: WebsiteProject): Promise<void> {
  const blob = await generateWebsiteProjectZipBlob(project);
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `${project.slug || 'vellum-website'}.zip`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}
