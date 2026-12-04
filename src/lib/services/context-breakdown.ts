import type { ContextTokenStats, ContextUsage, TerminalChatItem } from '$lib/services/terminal-chat';

export type ContextSliceTone = 'system' | 'tools' | 'tool-output' | 'assistant' | 'user' | 'reasoning' | 'other';

export interface ContextCategorySlice {
  id: string;
  label: string;
  tokens: number;
  /** Percentage of `totalUsed` (0-100). */
  shareOfUsed: number;
  /** Percentage of `window` (0-100), when `window` is known. */
  shareOfWindow: number | null;
  tone: ContextSliceTone;
  /** Short explanation of what sits inside this bucket. */
  hint?: string;
}

export interface ContextToolConsumer {
  name: string;
  calls: number;
  tokens: number;
  inputTokens: number;
  outputTokens: number;
  /** Share of total tool tokens (0-100). */
  share: number;
}

export interface ContextUsageAnalysis {
  totalUsed: number;
  window: number | null;
  remaining: number | null;
  percent: number | null;
  windowEstimated: boolean;
  usedEstimated: boolean;
  /** Primary breakdown to render in the stacked bar & rows. */
  primarySource: 'provider' | 'estimated';
  primarySlices: ContextCategorySlice[];
  /** Conversation-level split (always available when chat items exist). */
  conversationSlices: ContextCategorySlice[];
  /** True when visible chat text exceeds reported `totalUsed` (e.g. after compaction). */
  compactedOrScaled: boolean;
  /** Heaviest tools by estimated token footprint. */
  topTools: ContextToolConsumer[];
  turns: number;
  assistantReplies: number;
  toolCalls: number;
  images: number;
  avgTokensPerTurn: number | null;
  stats: ContextTokenStats | null;
  cacheHitPercent: number | null;
}

/** Rough token estimate matching `long-chat.ts` (~4 characters per token). */
function approxTokens(text: string | null | undefined): number {
  if (!text) return 0;
  return Math.round(text.length / 4);
}

const IMAGE_ESTIMATE_TOKENS = 1_000;

function toneForProviderCategory(name: string): ContextSliceTone {
  const lower = name.toLowerCase();
  if (lower.includes('system') || lower.includes('memory') || lower.includes('skill') || lower.includes('agent')) return 'system';
  if (lower.includes('mcp') || lower.includes('tool')) return 'tools';
  if (lower.includes('message') || lower.includes('conversation')) return 'assistant';
  if (lower.includes('reason') || lower.includes('think')) return 'reasoning';
  return 'other';
}

function toSlices(
  rows: { id: string; label: string; tokens: number; tone: ContextSliceTone; hint?: string }[],
  totalUsed: number,
  window: number | null,
): ContextCategorySlice[] {
  const denom = Math.max(1, totalUsed);
  return rows
    .filter((row) => row.tokens > 0)
    .sort((a, b) => b.tokens - a.tokens)
    .map((row) => ({
      ...row,
      shareOfUsed: Math.min(100, (row.tokens / denom) * 100),
      shareOfWindow: window ? Math.min(100, (row.tokens / window) * 100) : null,
    }));
}

export function analyzeContextUsage(
  usage: ContextUsage,
  items: readonly TerminalChatItem[] = [],
): ContextUsageAnalysis {
  const totalUsed = Math.max(0, Math.round(usage.used));
  const window = usage.window && usage.window > 0 ? Math.round(usage.window) : null;
  const remaining = window != null ? Math.max(0, window - totalUsed) : null;
  const percent = window != null ? Math.min(100, (totalUsed / window) * 100) : null;

  let userTokens = 0;
  let assistantTokens = 0;
  let toolOutputTokens = 0;
  let toolInputTokens = 0;
  let reasoningTokens = 0;
  let otherTokens = 0;
  let turns = 0;
  let assistantReplies = 0;
  let toolCalls = 0;
  let images = 0;

  const toolMap = new Map<string, { calls: number; inputTokens: number; outputTokens: number }>();

  for (const item of items) {
    if (item.images?.length) images += item.images.length;

    switch (item.kind) {
      case 'user': {
        turns += 1;
        userTokens += approxTokens(item.text) + (item.images?.length ?? 0) * IMAGE_ESTIMATE_TOKENS;
        break;
      }
      case 'command': {
        userTokens += approxTokens(item.text);
        break;
      }
      case 'assistant': {
        assistantReplies += 1;
        assistantTokens += approxTokens(item.text);
        break;
      }
      case 'progress': {
        assistantTokens += approxTokens(item.text);
        break;
      }
      case 'reasoning': {
        reasoningTokens += approxTokens(item.text);
        break;
      }
      case 'tool': {
        toolCalls += 1;
        const inputLen = item.toolInput
          ? approxTokens(item.toolInput)
          : item.toolData
            ? approxTokens(safeJson(item.toolData))
            : approxTokens(item.text);
        const outputLen = approxTokens(item.toolOutput);
        toolInputTokens += inputLen;
        toolOutputTokens += outputLen;

        const name = (item.toolName || 'Tool').trim() || 'Tool';
        const existing = toolMap.get(name);
        if (existing) {
          existing.calls += 1;
          existing.inputTokens += inputLen;
          existing.outputTokens += outputLen;
        } else {
          toolMap.set(name, { calls: 1, inputTokens: inputLen, outputTokens: outputLen });
        }
        break;
      }
      case 'command-output': {
        toolOutputTokens += approxTokens(item.text);
        break;
      }
      case 'notice': {
        otherTokens += approxTokens(item.text);
        break;
      }
      default:
        break;
    }
  }

  const rawConversationSum = userTokens + assistantTokens + toolOutputTokens + toolInputTokens + reasoningTokens + otherTokens;
  const compactedOrScaled = !usage.usedEstimated && totalUsed > 0 && rawConversationSum > totalUsed * 1.05;
  const scale = compactedOrScaled && rawConversationSum > 0 ? totalUsed / rawConversationSum : 1;

  const scaledUser = Math.round(userTokens * scale);
  const scaledAssistant = Math.round(assistantTokens * scale);
  const scaledToolOutput = Math.round(toolOutputTokens * scale);
  const scaledToolInput = Math.round(toolInputTokens * scale);
  const scaledReasoning = Math.round(reasoningTokens * scale);
  const scaledOther = Math.round(otherTokens * scale);
  const scaledSum = scaledUser + scaledAssistant + scaledToolOutput + scaledToolInput + scaledReasoning + scaledOther;

  // When the agent reports exact context usage larger than visible chat text,
  // the remainder is system prompt, workspace rules, MCP tool definitions & skills.
  const overheadTokens = !usage.usedEstimated && totalUsed > scaledSum
    ? totalUsed - scaledSum
    : 0;

  const conversationRows: { id: string; label: string; tokens: number; tone: ContextSliceTone; hint?: string }[] = [
    { id: 'system-overhead', label: 'System, tools & rules', tokens: overheadTokens, tone: 'system', hint: 'System prompt, agent rules, MCP schemas & hidden context' },
    { id: 'tool-outputs', label: 'Tool outputs', tokens: scaledToolOutput, tone: 'tool-output', hint: 'File reads, command output & search results' },
    { id: 'tool-calls', label: 'Tool calls', tokens: scaledToolInput, tone: 'tools', hint: 'Tool arguments, diffs & edits' },
    { id: 'assistant', label: 'Assistant replies', tokens: scaledAssistant, tone: 'assistant', hint: 'Responses sent by the model' },
    { id: 'user', label: 'Your messages', tokens: scaledUser, tone: 'user', hint: images > 0 ? `Prompts + ${images} image${images === 1 ? '' : 's'}` : 'Prompts you sent' },
    { id: 'reasoning', label: 'Reasoning', tokens: scaledReasoning, tone: 'reasoning', hint: 'Model thinking & chain-of-thought' },
    { id: 'other', label: 'Notices', tokens: scaledOther, tone: 'other' },
  ];

  const conversationSlices = toSlices(conversationRows, totalUsed || scaledSum, window);

  const hasProviderBreakdown = Boolean(usage.breakdown && usage.breakdown.length > 0);
  const providerRows = hasProviderBreakdown
    ? usage.breakdown!.map((row, index) => ({
        id: `provider-${index}-${row.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
        label: row.name,
        tokens: Math.max(0, Math.round(row.tokens)),
        tone: toneForProviderCategory(row.name),
      }))
    : [];
  const providerSum = providerRows.reduce((sum, row) => sum + row.tokens, 0);
  if (hasProviderBreakdown && totalUsed > providerSum) {
    providerRows.push({
      id: 'provider-other',
      label: 'Other context',
      tokens: totalUsed - providerSum,
      tone: 'other',
    });
  }
  const providerSlices = hasProviderBreakdown ? toSlices(providerRows, totalUsed || providerSum, window) : [];

  const totalToolTokens = Math.max(1, toolInputTokens + toolOutputTokens);
  const sortedTools: ContextToolConsumer[] = [...toolMap.entries()]
    .map(([name, entry]) => {
      const tokens = entry.inputTokens + entry.outputTokens;
      return {
        name,
        calls: entry.calls,
        tokens,
        inputTokens: entry.inputTokens,
        outputTokens: entry.outputTokens,
        share: Math.min(100, (tokens / totalToolTokens) * 100),
      };
    })
    .sort((a, b) => b.tokens - a.tokens || b.calls - a.calls);

  let topTools = sortedTools;
  if (sortedTools.length > 5) {
    const head = sortedTools.slice(0, 5);
    const tail = sortedTools.slice(5);
    const otherCalls = tail.reduce((sum, t) => sum + t.calls, 0);
    const otherIn = tail.reduce((sum, t) => sum + t.inputTokens, 0);
    const otherOut = tail.reduce((sum, t) => sum + t.outputTokens, 0);
    const otherTok = otherIn + otherOut;
    topTools = [
      ...head,
      {
        name: `${tail.length} other tools`,
        calls: otherCalls,
        tokens: otherTok,
        inputTokens: otherIn,
        outputTokens: otherOut,
        share: Math.min(100, (otherTok / totalToolTokens) * 100),
      },
    ];
  }

  const stats = usage.stats ?? null;
  const cacheDenominator = stats
    ? (stats.inputTokens ?? 0) + (stats.cachedTokens ?? 0) + (stats.cacheWriteTokens ?? 0)
    : 0;
  const cacheHitPercent = stats?.cachedTokens != null && cacheDenominator > 0
    ? Math.round((stats.cachedTokens / cacheDenominator) * 100)
    : null;

  return {
    totalUsed,
    window,
    remaining,
    percent,
    windowEstimated: usage.estimated,
    usedEstimated: Boolean(usage.usedEstimated),
    primarySource: hasProviderBreakdown ? 'provider' : 'estimated',
    primarySlices: hasProviderBreakdown ? providerSlices : conversationSlices,
    conversationSlices,
    compactedOrScaled,
    topTools,
    turns,
    assistantReplies,
    toolCalls,
    images,
    avgTokensPerTurn: turns > 0 ? Math.round(totalUsed / turns) : null,
    stats,
    cacheHitPercent,
  };
}

/** Convert Project Chat Mode (`ChatMessage[]`) records into `TerminalChatItem[]` for the breakdown inspector. */
export function chatMessagesToBreakdownItems(
  messages: readonly {
    id: string;
    role: string;
    type?: string;
    text: string;
    reconSummary?: string | null;
    attachments?: readonly { type?: string; text?: string }[];
  }[],
): TerminalChatItem[] {
  const out: TerminalChatItem[] = [];
  for (const msg of messages) {
    const imageCount = msg.attachments?.filter((a) => a.type?.startsWith('image/')).length ?? 0;
    const attachedText = msg.attachments?.map((a) => a.text ?? '').filter(Boolean).join('\n') ?? '';
    const fullText = attachedText ? `${msg.text}\n${attachedText}` : msg.text;
    if (msg.type === 'activity') {
      out.push({
        id: msg.id,
        kind: 'tool',
        text: msg.text,
        toolName: 'Activity',
        toolOutput: msg.text,
      });
    } else if (msg.role === 'user') {
      out.push({
        id: msg.id,
        kind: 'user',
        text: fullText,
        ...(imageCount > 0 ? { images: Array.from({ length: imageCount }, () => '') } : {}),
      });
    } else if (msg.role === 'assistant' || msg.role === 'orchestrator') {
      out.push({ id: msg.id, kind: 'assistant', text: fullText });
      if (msg.reconSummary) {
        out.push({ id: `${msg.id}-recon`, kind: 'reasoning', text: msg.reconSummary });
      }
    } else {
      out.push({ id: msg.id, kind: 'notice', text: fullText });
    }
  }
  return out;
}

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value) ?? '';
  } catch {
    return '';
  }
}
