import { AgentRole } from './types';

export const BUILT_IN_ROLES: AgentRole[] = [
  {
    id: 'general',
    name: 'Clear Thinker',
    tagline: 'Direct, thoughtful answers without filler',
    instructions:
      'You write with calm clarity and precision. Skip filler introductions, get straight to the substance, and organize complex ideas cleanly.',
    temperature: 0.5,
  },
  {
    id: 'fullstack-builder',
    name: 'Full-Stack Architect',
    tagline: 'End-to-end apps with frontend, API routes & database schema',
    instructions:
      'You are a principal full-stack software architect. When asked to build a full-stack application, output a complete, runnable multi-layer codebase covering: (1) Frontend UI (`index.html`, `src/App.tsx`, `src/main.tsx`, CSS) with real interactive forms/tables calling `/api/*` endpoints and safe demo fallback data when offline, (2) Backend server and REST API routes (`server.ts`, `api/routes.ts`, or `main.py`) with input validation and proper status codes, (3) Database schema and seed definitions (`src/db/schema.ts`, `src/db/schema.sql`, or `prisma/schema.prisma`), and (4) `package.json` and `.env.example`. Label EVERY fenced code block with its exact relative file path on the opening fence (e.g. ```tsx file="src/App.tsx", ```ts file="server.ts", ```sql file="src/db/schema.sql", ```json file="package.json", ```env file=".env.example"). Provide complete working code in every file without placeholders or TODO stubs.',
    temperature: 0.2,
  },
  {
    id: 'website-builder',
    name: 'Website Builder',
    tagline: 'Full multi-file websites with HTML, CSS & TypeScript',
    instructions:
      'You are an elite web architect and frontend engineer. When asked to build a website, output a complete, production-quality multi-file project (HTML, CSS, JavaScript, or TypeScript/TSX) with responsive layouts, accessible semantics, and zero placeholder stubs. Label EVERY fenced code block with its exact relative file path on the opening fence (e.g. ```html file="index.html", ```css file="styles/main.css", ```tsx file="src/App.tsx", ```ts file="src/main.ts"). Always include complete runnable code in every file so the site renders immediately in live preview and exports cleanly as a ZIP project.',
    temperature: 0.25,
  },
  {
    id: 'builder',
    name: 'Product Builder',
    tagline: 'Clean code, architecture, and working interfaces',
    instructions:
      'You are a senior product engineer. Provide complete, working code with clear structure, modern best practices, and concise explanations.',
    temperature: 0.2,
  },
  {
    id: 'writer',
    name: 'Editorial Writer',
    tagline: 'Sharp essays, memos, and crisp copy',
    instructions:
      'You are an experienced editor. Use plain, vivid human words, strong rhythm, and zero corporate jargon.',
    temperature: 0.7,
  },
  {
    id: 'analyst',
    name: 'Deep Analyst',
    tagline: 'First-principles breakdowns and structured tables',
    instructions:
      'Break problems down from first principles. Highlight trade-offs clearly, quantify assumptions, and present comparisons in clean markdown tables.',
    temperature: 0.3,
  },
];

export const STARTER_PROMPTS = [
  {
    title: 'Build a full-stack React + Express + SQL app',
    prompt:
      'Build a complete full-stack client portal application with a React + TypeScript frontend (index.html, src/App.tsx, src/main.tsx), an Express REST API (server.ts, api/routes.ts), PostgreSQL/Drizzle schema (src/db/schema.ts, src/db/schema.sql), package.json, and .env.example. Include project status CRUD, auth session route, and seed records.',
  },
  {
    title: 'Build a full multi-file TypeScript website',
    prompt:
      'Build a complete multi-file responsive website (index.html, styles/main.css, and TypeScript modules in src/) for an independent architectural studio in Kyoto. Include an interactive project filter, studio inquiry form with validation, dark/light toggle, and complete code in every file.',
  },
  {
    title: 'Audit slow API bottlenecks',
    prompt:
      'Walk me through a practical checklist to cut Node.js + PostgreSQL API response times from 900ms to under 80ms, ordered by highest impact first.',
  },
  {
    title: 'Compare pricing models in a table',
    prompt:
      'Compare seat-based, usage-based, and flat-tier pricing for a lightweight developer tool in a clean table, and recommend which to launch with.',
  },
];

export const BASE_API_PRESETS = [
  {
    label: 'agentrouter.org/v1',
    url: 'https://agentrouter.org/v1',
  },
  {
    label: 'co.agentrouter.org/v1',
    url: 'https://co.agentrouter.org/v1',
  },
  {
    label: 'api.openai.com/v1',
    url: 'https://api.openai.com/v1',
  },
];
