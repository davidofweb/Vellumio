function truncateAtWord(text: string, maxLen: number): string {
  const clean = text.trim();
  if (clean.length <= maxLen) return clean;
  const slice = clean.slice(0, maxLen);
  const lastSpace = slice.lastIndexOf(' ');
  const cut = lastSpace >= Math.floor(maxLen * 0.5) ? slice.slice(0, lastSpace) : slice;
  return cut
    .replace(/\s+(?:and|or|the|a|an|for|of|in|on|to|with|about|from|into)$/i, '')
    .replace(/[,:;.\-–—\s]+$/, '');
}

function capitalizeFirst(text: string): string {
  if (!text) return text;
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function detectSubjectCategory(text: string): {
  prefix: string | null;
  fallback: string;
  stripVerbPattern?: RegExp;
} {
  if (
    /\b(fix|debug|error|exception|crash|broken|bug|failing|issue|not\s+working|doesn'?t\s+work|typeerror|syntaxerror)\b/i.test(
      text
    )
  ) {
    return {
      prefix: 'Fix',
      fallback: 'Bug Fix',
      stripVerbPattern: /^(?:fix|debug|solve|resolve|troubleshoot)\s+(?:the\s+|this\s+|my\s+|a\s+|an\s+)?/i,
    };
  }

  if (
    /\b(full[-\s]?stack|backend\s*\+\s*frontend|express\s*\+\s*(?:react|postgres|sqlite)|api\s+routes?\s*(?:and|&)\s*(?:database|schema)|saas\s+(?:app|portal|platform))\b/i.test(
      text
    )
  ) {
    return {
      prefix: 'App',
      fallback: 'Full-Stack App',
      stripVerbPattern:
        /^(?:build|create|make|design|generate|architect)\s+(?:(?:a|an|the|complete|full[-\s]?stack|end-to-end|production|modern|multi-file|new)\s+)*(?:full[-\s]?stack\s+)?(?:app(?:lication)?|platform|portal|system|service)?\s*(?:for\s+|with\s+|about\s+)?/i,
    };
  }

  if (
    /\b(website|web\s*app|landing\s*page|portfolio|html|css|dashboard|frontend|webpage|multi-file)\b/i.test(
      text
    )
  ) {
    return {
      prefix: 'Web',
      fallback: 'Website Build',
      stripVerbPattern:
        /^(?:build|create|make|design|generate|code)\s+(?:(?:a|an|the|complete|full|multi-file|responsive|modern|simple|clean|interactive|new)\s+)*(?:website|web\s*app|landing\s*page|portfolio|webpage|page|site)\s*(?:for\s+|about\s+|of\s+|with\s+)?/i,
    };
  }

  if (
    /\b(code|script|function|component|api|endpoint|sql|query|database|regex|algorithm|refactor|typescript|javascript|python|react|node\.?js|postgres(?:ql)?)\b/i.test(
      text
    )
  ) {
    return {
      prefix: 'Code',
      fallback: 'Code Task',
      stripVerbPattern:
        /^(?:write|create|build|implement|refactor|optimize|audit)\s+(?:a\s+|an\s+|the\s+)?/i,
    };
  }

  if (/\b(compare|comparison|versus|\bvs\.?\b|difference\s+between|trade-?offs?)\b/i.test(text)) {
    return {
      prefix: 'Compare',
      fallback: 'Comparison',
      stripVerbPattern:
        /^(?:compare|contrast)\s+(?:the\s+|difference\s+between\s+)?/i,
    };
  }

  if (/\b(summarize|summary|tldr|recap|audit|review|analyze|analysis|evaluate)\b/i.test(text)) {
    return {
      prefix: 'Summary',
      fallback: 'Summary',
      stripVerbPattern:
        /^(?:summarize|summarise|recap|audit|review|analyze|analyse|evaluate)\s+(?:the\s+|this\s+|a\s+|an\s+)?/i,
    };
  }

  if (/\btranslate\b/i.test(text)) {
    return {
      prefix: 'Translate',
      fallback: 'Translation',
      stripVerbPattern: /^translate\s+(?:the\s+|this\s+)?/i,
    };
  }

  if (/\b(memo|email|letter|essay|blog|copy|draft|write|compose|rewrite|rephrase)\b/i.test(text)) {
    return {
      prefix: 'Draft',
      fallback: 'Writing Draft',
      stripVerbPattern:
        /^(?:write|draft|compose|rewrite|rephrase)\s+(?:a\s+|an\s+|the\s+|me\s+(?:a\s+|an\s+)?)?(?:short\s+|clear\s+|one-page\s+)?/i,
    };
  }

  if (/\b(plan|roadmap|strategy|checklist|steps|guide|how\s+to|tutorial|workflow|schedule)\b/i.test(text)) {
    return {
      prefix: 'Plan',
      fallback: 'Action Plan',
      stripVerbPattern:
        /^(?:plan|create\s+a\s+plan\s+for|make\s+a\s+checklist\s+for|give\s+me\s+(?:a\s+)?)?/i,
    };
  }

  if (
    /^(?:what|why|how|when|where|which|who|is|are|can|does|do|should|will|would|could)\b/i.test(
      text
    ) ||
    text.endsWith('?')
  ) {
    return {
      prefix: 'Q',
      fallback: 'Question',
      stripVerbPattern:
        /^(?:what\s+(?:is|are)\s+(?:the\s+|a\s+|an\s+)?|why\s+(?:is|are|does|do)\s+|how\s+(?:do\s+i|to|does|can\s+i)\s+)/i,
    };
  }

  if (/\b(build|create|make|design|generate)\b/i.test(text)) {
    return {
      prefix: 'Build',
      fallback: 'New Build',
      stripVerbPattern: /^(?:build|create|make|design|generate)\s+(?:a\s+|an\s+|the\s+)?/i,
    };
  }

  return { prefix: null, fallback: 'Quick Note' };
}

export function buildSmartSubject(rawPrompt: string, attachmentName?: string): string {
  const normalized = (rawPrompt || '').replace(/\s+/g, ' ').trim();

  if (!normalized) {
    if (attachmentName && attachmentName.trim()) {
      return `File: ${truncateAtWord(attachmentName.trim(), 26)}`;
    }
    return 'New chat';
  }

  if (
    /^(?:hi+|hello+|hey+|yo+|sup|good\s+(?:morning|afternoon|evening)|how\s+are\s+you|what'?s\s+up|thanks?|thank\s+you|ok(?:ay)?|test(?:ing)?)[!?.~\s]*$/i.test(
      normalized
    )
  ) {
    return 'Quick Chat';
  }

  let topic = normalized
    .replace(/\([^)]{10,}\)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const fillerPatterns = [
    /^(?:hey|hi|hello)(?:\s+there|\s+vellum)?[,!.\s]+/i,
    /^(?:can|could|would|will)\s+you\s+(?:please\s+)?/i,
    /^(?:please\s+)?help\s+me\s+(?:to\s+)?/i,
    /^i\s+(?:want|need|would\s+like)\s+(?:you\s+)?to\s+/i,
    /^please\s+/i,
    /^(?:tell\s+me|explain(?:\s+to\s+me)?|walk\s+me\s+through|show\s+me|give\s+me)\s+(?:a\s+|an\s+|the\s+)?/i,
  ];

  for (let pass = 0; pass < 2; pass++) {
    for (const pattern of fillerPatterns) {
      topic = topic.replace(pattern, '').trim();
    }
  }

  const category = detectSubjectCategory(topic || normalized);

  if (category.stripVerbPattern) {
    const stripped = topic.replace(category.stripVerbPattern, '').trim();
    if (stripped.length >= 3) {
      topic = stripped;
    }
  }

  topic = topic
    .replace(/^[:\-–—,\s]+/, '')
    .replace(/^(?:about|regarding|for|on|to)\s+(?:a\s+|an\s+|the\s+)?/i, '')
    .replace(/^(?:a|an|the)\s+/i, '')
    .replace(/^[:\-–—,\s]+/, '')
    .replace(/[?!.:,;]+$/, '')
    .trim();

  if (!topic || topic.length < 2) {
    return category.fallback;
  }

  const maxTopicLen = category.prefix ? 28 : 34;
  const shortTopic = capitalizeFirst(truncateAtWord(topic, maxTopicLen));

  if (!shortTopic) {
    return category.fallback;
  }

  return category.prefix ? `${category.prefix}: ${shortTopic}` : shortTopic;
}
