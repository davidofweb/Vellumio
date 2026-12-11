import {
  FullStackBackend,
  FullStackBlueprint,
  FullStackDatabase,
  FullStackFrontend,
  FullStackSpec,
} from '../types';

export const FRONTEND_STACK_OPTIONS: {
  id: FullStackFrontend;
  label: string;
  detail: string;
}[] = [
  { id: 'react-vite', label: 'React + Vite', detail: 'TypeScript + Tailwind UI' },
  { id: 'nextjs', label: 'Next.js App Router', detail: 'RSC + Client Components' },
  { id: 'vanilla-ts', label: 'HTML + TypeScript', detail: 'Zero-framework modules' },
];

export const BACKEND_STACK_OPTIONS: {
  id: FullStackBackend;
  label: string;
  detail: string;
}[] = [
  { id: 'express-ts', label: 'Express + TS', detail: 'Node REST API server' },
  { id: 'hono-ts', label: 'Hono + TS', detail: 'Edge-ready typed routes' },
  { id: 'fastapi-py', label: 'FastAPI (Python)', detail: 'Pydantic typed endpoints' },
];

export const DATABASE_STACK_OPTIONS: {
  id: FullStackDatabase;
  label: string;
  detail: string;
}[] = [
  { id: 'postgres-drizzle', label: 'PostgreSQL + Drizzle', detail: 'Typed SQL schema + pool' },
  { id: 'sqlite-drizzle', label: 'SQLite + Drizzle', detail: 'Local single-file SQL' },
  { id: 'prisma-postgres', label: 'Prisma + PostgreSQL', detail: 'Schema models + client' },
];

export const FULLSTACK_BLUEPRINTS: FullStackBlueprint[] = [
  {
    id: 'saas-workspace',
    title: 'SaaS Team & API Key Portal',
    summary: 'Workspaces, member roles, scoped API key generator, usage ledger, and login flow.',
    prompt:
      'Build a full-stack SaaS Team & API Key Portal where teams can sign in, create workspaces, invite members, generate/revoke scoped API keys, and inspect API usage logs with search and filtering.',
    frontend: 'react-vite',
    backend: 'express-ts',
    database: 'postgres-drizzle',
    includeAuth: true,
    includeSeedData: true,
    includeDocker: true,
  },
  {
    id: 'inventory-orders',
    title: 'Inventory & Order Ledger',
    summary: 'SKU catalog, stock thresholds, purchase orders, and live restock alerts.',
    prompt:
      'Build a full-stack Inventory & Order Ledger app with a SKU catalog, low-stock threshold alerts, order status workflow (Pending, Packed, Shipped), and stock adjustment audit logs.',
    frontend: 'react-vite',
    backend: 'express-ts',
    database: 'sqlite-drizzle',
    includeAuth: false,
    includeSeedData: true,
    includeDocker: false,
  },
  {
    id: 'booking-engine',
    title: 'Client Booking & Availability',
    summary: 'Service calendar, slot conflict checks, client reservations, and status updates.',
    prompt:
      'Build a full-stack Booking & Appointment Scheduler with configurable service durations, conflict-checked time slot booking, client reservation lookup, and confirmation/cancellation endpoints.',
    frontend: 'react-vite',
    backend: 'hono-ts',
    database: 'postgres-drizzle',
    includeAuth: true,
    includeSeedData: true,
    includeDocker: false,
  },
  {
    id: 'issue-tracker',
    title: 'Issue Tracker & Release Board',
    summary: 'Projects, triage statuses, priority filters, comments, and REST CRUD endpoints.',
    prompt:
      'Build a full-stack Issue Tracker & Release Board with project filtering, priority/status triage, issue detail drawer with threaded comments, and REST API endpoints backed by a relational schema.',
    frontend: 'react-vite',
    backend: 'express-ts',
    database: 'prisma-postgres',
    includeAuth: true,
    includeSeedData: true,
    includeDocker: true,
  },
];

const FRONTEND_LABELS: Record<FullStackFrontend, string> = {
  'react-vite': 'React 19 + TypeScript + Tailwind CSS (Vite SPA with index.html, src/main.tsx, src/App.tsx)',
  nextjs: 'Next.js App Router + TypeScript + Tailwind CSS (plus a preview-compatible src/App.tsx and index.html entry)',
  'vanilla-ts': 'Semantic HTML5 + CSS + modular TypeScript (index.html, styles/main.css, src/main.ts)',
};

const BACKEND_LABELS: Record<FullStackBackend, string> = {
  'express-ts': 'Express + TypeScript (server.ts and api/routes.ts with JSON validation and error handling)',
  'hono-ts': 'Hono + TypeScript (server.ts and api/routes.ts with typed handlers and CORS)',
  'fastapi-py': 'FastAPI + Python (backend/main.py, backend/models.py, backend/requirements.txt)',
};

const DATABASE_LABELS: Record<FullStackDatabase, string> = {
  'postgres-drizzle': 'PostgreSQL + Drizzle ORM (src/db/schema.ts, src/db/index.ts, and src/db/schema.sql)',
  'sqlite-drizzle': 'SQLite + Drizzle ORM (src/db/schema.ts, src/db/index.ts, and src/db/schema.sql)',
  'prisma-postgres': 'Prisma ORM + PostgreSQL (prisma/schema.prisma, src/db/client.ts, and src/db/seed.ts)',
};

export function composeFullStackPrompt(spec: FullStackSpec): string {
  const features: string[] = [];
  if (spec.includeAuth) {
    features.push('session/JWT authentication middleware and /api/auth routes (login, register, me)');
  }
  if (spec.includeSeedData) {
    features.push('realistic initial seed data in both the database seed and frontend offline fallback');
  }
  if (spec.includeDocker) {
    features.push('Dockerfile and docker-compose.yml for containerized local startup');
  }

  return [
    `Build a complete, runnable full-stack application for the following specification:`,
    ``,
    `Goal: ${spec.prompt.trim()}`,
    ``,
    `Selected Stack:`,
    `- Frontend: ${FRONTEND_LABELS[spec.frontend]}`,
    `- Backend: ${BACKEND_LABELS[spec.backend]}`,
    `- Database: ${DATABASE_LABELS[spec.database]}`,
    features.length > 0 ? `- Included Capabilities: ${features.join('; ')}` : null,
    ``,
    `Output Requirements:`,
    `1. Output every file as a separate fenced code block with its exact relative file path on the opening fence, e.g. \`\`\`tsx file="src/App.tsx", \`\`\`ts file="server.ts", \`\`\`sql file="src/db/schema.sql", \`\`\`json file="package.json", \`\`\`env file=".env.example".`,
    `2. Ensure the frontend calls the real \`/api/*\` endpoints AND gracefully handles sandbox/offline previews with initial seed state so the UI works immediately in live preview.`,
    `3. Include complete code in every file (no \`// TODO\` placeholders or omitted snippets), plus \`package.json\`, \`.env.example\`, and a concise \`README.md\` with run steps.`,
  ]
    .filter((line) => line !== null)
    .join('\n');
}
