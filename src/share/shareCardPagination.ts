import {
  SHARE_CARD_ASSISTANT_LABEL_HEIGHT,
  SHARE_CARD_BODY_FONT_SIZE,
  SHARE_CARD_BODY_LINE_HEIGHT,
  SHARE_CARD_CODE_FONT_SIZE,
  SHARE_CARD_CODE_HEADER_HEIGHT,
  SHARE_CARD_CODE_LINE_HEIGHT,
  SHARE_CARD_CODE_PADDING,
  SHARE_CARD_CONTENT_WIDTH,
  SHARE_CARD_CONTINUATION_HINT_HEIGHT,
  SHARE_CARD_MESSAGE_GAP,
  SHARE_CARD_PAGE_CONTENT_HEIGHT,
  SHARE_CARD_TABLE_CELL_PADDING,
  SHARE_CARD_USER_PADDING_Y,
  SHARE_CARD_USER_TEXT_WIDTH,
} from './shareCardLayout';
import type {
  ShareCardMessage,
  ShareCardPage,
  ShareCardPageMessage,
} from './shareCardModel';

interface FenceState {
  marker: string;
  info: string;
}

interface Unit {
  kind: 'fence' | 'table' | 'line';
  lines: string[];
  fence?: FenceState;
}

interface LineChunk {
  lines: string[];
  height: number;
}

interface MessageFragment {
  message: ShareCardMessage;
  lines: string[];
  height: number;
}

const codePointLength = (value: string): number => Array.from(value).length;

const maxLines = (value: string, columns: number): number =>
  Math.max(1, Math.ceil(codePointLength(value) / Math.max(1, columns)));

const columnsFor = (width: number, font: number): number =>
  Math.max(1, Math.floor(width / font));

const bodyColumns = columnsFor(SHARE_CARD_CONTENT_WIDTH, SHARE_CARD_BODY_FONT_SIZE);
const codeColumns = columnsFor(
  SHARE_CARD_CONTENT_WIDTH - SHARE_CARD_CODE_PADDING * 2,
  SHARE_CARD_CODE_FONT_SIZE,
);
const userColumns = columnsFor(SHARE_CARD_USER_TEXT_WIDTH, SHARE_CARD_BODY_FONT_SIZE);

const ASSISTANT_FRAGMENT_CHROME =
  SHARE_CARD_ASSISTANT_LABEL_HEIGHT + SHARE_CARD_CONTINUATION_HINT_HEIGHT;
const USER_FRAGMENT_CHROME =
  SHARE_CARD_USER_PADDING_Y * 2 + SHARE_CARD_CONTINUATION_HINT_HEIGHT;

const FENCE_OPEN = /^\s*(`{3,}|~{3,})(.*)$/;
const HEADING = /^(#{1,6})\s+/;

const readFenceOpen = (line: string): FenceState | null => {
  const match = FENCE_OPEN.exec(line);
  if (!match) return null;
  return { marker: match[1], info: match[2] ?? '' };
};

const isFenceClose = (line: string, fence: FenceState): boolean => {
  const trimmed = line.trim();
  if (!trimmed.startsWith(fence.marker[0])) return false;
  const run = /^(`{3,}|~{3,})/.exec(trimmed)?.[1];
  if (!run || run[0] !== fence.marker[0] || run.length < fence.marker.length) {
    return false;
  }
  return trimmed.slice(run.length).trim() === '';
};

const splitTableCells = (line: string): string[] =>
  line
    .trim()
    .replace(/^\|/u, '')
    .replace(/(?<!\\)\|$/u, '')
    .split(/(?<!\\)\|/u)
    .map((cell) => cell.trim());

const isTableSeparator = (line: string): boolean => {
  const cells = splitTableCells(line);
  return cells.length > 0 && cells.every((cell) => /^:?-{1,}:?$/u.test(cell));
};

const isTableStart = (lines: readonly string[], index: number): boolean => {
  const line = lines[index];
  const next = lines[index + 1];
  return (
    line !== undefined &&
    next !== undefined &&
    line.includes('|') &&
    isTableSeparator(next)
  );
};

const tableColumnCount = (lines: readonly string[]): number =>
  lines.reduce((max, line) => Math.max(max, splitTableCells(line).length), 1);

/**
 * Group raw markdown lines into units that must not lose their opening context
 * when a page break lands inside them. Fenced code keeps its fence lines and
 * table runs keep their header row; everything else is line-addressable.
 */
const splitUnits = (lines: readonly string[]): Unit[] => {
  const units: Unit[] = [];
  let index = 0;

  while (index < lines.length) {
    const fence = readFenceOpen(lines[index]);
    if (fence) {
      let end = index + 1;
      while (end < lines.length && !isFenceClose(lines[end], fence)) end += 1;
      const sliceEnd = Math.min(lines.length, end + 1);
      units.push({ kind: 'fence', lines: lines.slice(index, sliceEnd), fence });
      index = sliceEnd;
      continue;
    }

    if (isTableStart(lines, index)) {
      let end = index + 2;
      while (
        end < lines.length &&
        lines[end].trim() !== '' &&
        lines[end].includes('|')
      ) {
        end += 1;
      }
      units.push({ kind: 'table', lines: lines.slice(index, end) });
      index = end;
      continue;
    }

    units.push({ kind: 'line', lines: [lines[index]] });
    index += 1;
  }

  return units;
};

const fenceInnerLines = (unit: Unit): string[] => {
  if (!unit.fence) return unit.lines;
  const hasClose =
    unit.lines.length > 1 &&
    isFenceClose(unit.lines[unit.lines.length - 1], unit.fence);
  return unit.lines.slice(1, hasClose ? unit.lines.length - 1 : unit.lines.length);
};

const headingMetrics = (
  trimmed: string,
): { font: number; lineHeight: number; margin: number } | null => {
  const match = HEADING.exec(trimmed);
  if (!match) return null;
  switch (match[1].length) {
    case 1:
      return { font: 26, lineHeight: 34, margin: 18 };
    case 2:
      return { font: 23, lineHeight: 30, margin: 16 };
    case 3:
      return { font: 20, lineHeight: 27, margin: 14 };
    default:
      return { font: SHARE_CARD_BODY_FONT_SIZE, lineHeight: 26, margin: 12 };
  }
};

const estimateCodeLine = (line: string): number =>
  maxLines(line, codeColumns) * SHARE_CARD_CODE_LINE_HEIGHT;

const estimateMarkdownLine = (line: string): number => {
  const trimmed = line.trim();
  if (!trimmed) return 8;
  if (/^([-*_])(?:\s*\1){2,}\s*$/u.test(trimmed)) return 18;

  const heading = headingMetrics(trimmed);
  if (heading) {
    return (
      maxLines(trimmed, columnsFor(SHARE_CARD_CONTENT_WIDTH, heading.font)) *
        heading.lineHeight +
      heading.margin
    );
  }

  if (/^>\s?/u.test(trimmed)) {
    return (
      maxLines(
        trimmed,
        columnsFor(SHARE_CARD_CONTENT_WIDTH - 22, SHARE_CARD_BODY_FONT_SIZE),
      ) *
        SHARE_CARD_BODY_LINE_HEIGHT +
      12
    );
  }

  if (/^(?:[-*+]|\d+[.)])\s+/u.test(trimmed)) {
    return (
      maxLines(
        trimmed,
        columnsFor(SHARE_CARD_CONTENT_WIDTH - 28, SHARE_CARD_BODY_FONT_SIZE),
      ) *
        SHARE_CARD_BODY_LINE_HEIGHT +
      8
    );
  }

  return (
    maxLines(trimmed, bodyColumns) * SHARE_CARD_BODY_LINE_HEIGHT + 6
  );
};

const tableCellColumns = (columns: number): number =>
  columnsFor(
    SHARE_CARD_CONTENT_WIDTH / columns - SHARE_CARD_TABLE_CELL_PADDING * 2 - 1,
    SHARE_CARD_BODY_FONT_SIZE,
  );

const tableCellHeight = (cell: string, columns: number): number =>
  maxLines(cell, tableCellColumns(columns)) * SHARE_CARD_BODY_LINE_HEIGHT +
  SHARE_CARD_TABLE_CELL_PADDING * 2;

const estimateTableRow = (line: string, columns: number): number =>
  Math.max(...splitTableCells(line).map(cell => tableCellHeight(cell, columns)));

/** Continue an oversized row in its original columns, never cut the pipe
 * delimiters out of a table row. */
const splitTableRow = (line: string, columns: number, maxHeight: number): string[] => {
  if (estimateTableRow(line, columns) <= maxHeight) return [line];
  const cells = splitTableCells(line);
  const chunks = cells.map(cell =>
    splitLongLine(
      cell, maxHeight, piece => tableCellHeight(piece, columns),
      cell.match(/\\\||[\s\S]/gu) ?? [],
    ),
  );
  const count = Math.max(...chunks.map(parts => parts.length));
  return Array.from({ length: count }, (_, index) =>
    '| ' + chunks.map(parts => parts[index] ?? '').join(' | ') + ' |',
  );
};

const estimateTableUnit = (unit: Unit): number => {
  const columns = tableColumnCount(unit.lines);
  const separator = unit.lines[1] && isTableSeparator(unit.lines[1]) ? 1 : -1;
  const rows = unit.lines.slice(separator === 1 ? 2 : 1);
  return (
    estimateTableRow(unit.lines[0] ?? '', columns) +
    (separator === 1 ? 14 : 0) +
    rows.reduce((total, row) => total + estimateTableRow(row, columns), 0)
  );
};

const estimateFenceUnit = (unit: Unit): number =>
  SHARE_CARD_CODE_HEADER_HEIGHT +
  SHARE_CARD_CODE_PADDING * 2 +
  fenceInnerLines(unit).reduce((total, line) => total + estimateCodeLine(line), 0);

const estimateUnit = (unit: Unit): number => {
  if (unit.kind === 'fence') return estimateFenceUnit(unit);
  if (unit.kind === 'table') return estimateTableUnit(unit);
  return estimateMarkdownLine(unit.lines[0] ?? '');
};

const estimateAssistantLines = (lines: readonly string[]): number =>
  splitUnits(lines).reduce((total, unit) => total + estimateUnit(unit), 0);

const estimateUserLines = (lines: readonly string[]): number =>
  lines.reduce(
    (total, line) =>
      total + maxLines(line, userColumns) * SHARE_CARD_BODY_LINE_HEIGHT,
    0,
  );

/** Split one over-long source line into pieces that each fit the budget. */
const splitLongLine = (
  line: string,
  maxHeight: number,
  estimate: (line: string) => number,
  characters = Array.from(line),
): string[] => {
  if (characters.length === 0) return [line];

  const pieces: string[] = [];
  let start = 0;
  while (start < characters.length) {
    let low = 1;
    let high = characters.length - start;
    let best = 1;
    while (low <= high) {
      const middle = Math.floor((low + high) / 2);
      const candidate = characters.slice(start, start + middle).join('');
      if (estimate(candidate) <= maxHeight) {
        best = middle;
        low = middle + 1;
      } else {
        high = middle - 1;
      }
    }
    pieces.push(characters.slice(start, start + best).join(''));
    start += best;
  }
  return pieces;
};

const packTextLines = (
  lines: readonly string[],
  maxHeight: number,
  estimate: (line: string) => number,
): LineChunk[] => {
  const chunks: LineChunk[] = [];
  let current: string[] = [];
  let height = 0;

  const flush = () => {
    if (current.length === 0) return;
    chunks.push({ lines: current, height });
    current = [];
    height = 0;
  };

  const pushLine = (line: string) => {
    let lineHeight = estimate(line);
    if (lineHeight <= maxHeight) {
      if (current.length > 0 && height + lineHeight > maxHeight) flush();
      current.push(line);
      height += lineHeight;
      return;
    }

    flush();
    for (const piece of splitLongLine(line, maxHeight, estimate)) {
      const pieceHeight = estimate(piece);
      if (current.length > 0 && height + pieceHeight > maxHeight) flush();
      current.push(piece);
      height += pieceHeight;
    }
  };

  lines.forEach(pushLine);
  flush();
  return chunks;
};

const splitOversizedUnit = (unit: Unit, maxHeight: number): LineChunk[] => {
  if (unit.kind === 'fence' && unit.fence) {
    const openLine = unit.lines[0] ?? unit.fence.marker;
    const lineBudget = Math.max(
      SHARE_CARD_CODE_LINE_HEIGHT,
      maxHeight - SHARE_CARD_CODE_HEADER_HEIGHT - SHARE_CARD_CODE_PADDING * 2,
    );
    const chunks = packTextLines(fenceInnerLines(unit), lineBudget, estimateCodeLine);
    if (chunks.length === 0) chunks.push({ lines: [], height: 0 });
    return chunks.map((chunk) => ({
      // Re-open the fence on every page so a split code block stays valid
      // markdown instead of degrading into plain paragraph text.
      lines: [openLine, ...chunk.lines, unit.fence?.marker ?? '```'],
      height:
        SHARE_CARD_CODE_HEADER_HEIGHT +
        SHARE_CARD_CODE_PADDING * 2 +
        chunk.height,
    }));
  }

  if (unit.kind === 'table') {
    const separatorIndex =
      unit.lines[1] && isTableSeparator(unit.lines[1]) ? 1 : -1;
    const header = unit.lines[0] ?? '';
    const separator = separatorIndex === 1 ? unit.lines[1] : null;
    const columns = tableColumnCount(unit.lines);
    const tableEstimate = (line: string) => estimateTableRow(line, columns);
    const headerHeight = tableEstimate(header) + (separator ? 14 : 0);
    const rowBudget = Math.max(
      SHARE_CARD_BODY_LINE_HEIGHT + 16,
      maxHeight - headerHeight,
    );
    const rows = unit.lines.slice(separator ? 2 : 1).flatMap(
      row => splitTableRow(row, columns, rowBudget),
    );
    const chunks = packTextLines(rows, rowBudget, tableEstimate);
    if (chunks.length === 0) chunks.push({ lines: [], height: 0 });
    return chunks.map((chunk) => ({
      // Repeat the header on every page so split tables stay tabular.
      lines: separator ? [header, separator, ...chunk.lines] : [header, ...chunk.lines],
      height: headerHeight + chunk.height,
    }));
  }

  return packTextLines(unit.lines, maxHeight, estimateMarkdownLine);
};

const packUnits = (units: readonly Unit[], maxHeight: number): LineChunk[] => {
  const chunks: LineChunk[] = [];
  let current: string[] = [];
  let height = 0;

  const flush = () => {
    if (current.length === 0) return;
    chunks.push({ lines: current, height });
    current = [];
    height = 0;
  };

  const add = (lines: readonly string[], chunkHeight: number) => {
    if (current.length > 0 && height + chunkHeight > maxHeight) flush();
    current.push(...lines);
    height += chunkHeight;
  };

  for (const unit of units) {
    const unitHeight = estimateUnit(unit);
    if (unitHeight <= maxHeight) {
      add(unit.lines, unitHeight);
      continue;
    }

    flush();
    for (const part of splitOversizedUnit(unit, maxHeight)) {
      add(part.lines, part.height);
    }
  }

  flush();
  return chunks;
};

const splitMessageIntoFragments = (
  message: ShareCardMessage,
  budget: number,
): MessageFragment[] => {
  const lines = message.content.split('\n');

  if (message.role === 'user') {
    const contentBudget = Math.max(1, budget - USER_FRAGMENT_CHROME);
    if (estimateUserLines(lines) <= contentBudget) {
      return [{ message, lines, height: USER_FRAGMENT_CHROME + estimateUserLines(lines) }];
    }
    return packTextLines(lines, contentBudget, (line) =>
      maxLines(line, userColumns) * SHARE_CARD_BODY_LINE_HEIGHT,
    ).map((chunk) => ({
      message,
      lines: chunk.lines,
      height: USER_FRAGMENT_CHROME + chunk.height,
    }));
  }

  const contentBudget = Math.max(1, budget - ASSISTANT_FRAGMENT_CHROME);
  const fullHeight = estimateAssistantLines(lines);
  if (fullHeight <= contentBudget) {
    return [
      {
        message,
        lines,
        height: ASSISTANT_FRAGMENT_CHROME + fullHeight,
      },
    ];
  }

  return packUnits(splitUnits(lines), contentBudget).map((chunk) => ({
    message,
    lines: chunk.lines,
    height: ASSISTANT_FRAGMENT_CHROME + chunk.height,
  }));
};

const mergePageFragments = (fragments: readonly MessageFragment[]): ShareCardPageMessage[] => {
  const messages: ShareCardPageMessage[] = [];
  for (const fragment of fragments) {
    const content = fragment.lines.join('\n');
    const previous = messages[messages.length - 1];
    if (previous && previous.id === fragment.message.id) {
      // Blocks split across an artificial fragment boundary stay one message
      // when the same page can hold both, so the reader never sees a
      // "continued" marker in the middle of a single page.
      previous.content = `${previous.content}\n${content}`;
      continue;
    }
    messages.push({
      id: fragment.message.id,
      role: fragment.message.role,
      content,
      continuedFromPrevious: false,
      continuesNext: false,
    });
  }
  return messages;
};

/**
 * Split the selected messages into page models without dropping content.
 * Splitting happens on source-line boundaries; fenced code and tables are
 * re-opened when they cross a page so every page stays valid markdown.
 */
export const paginateShareCardMessages = (
  messages: readonly ShareCardMessage[],
): ShareCardPage[] => {
  const budget = SHARE_CARD_PAGE_CONTENT_HEIGHT;
  const fragments = messages.flatMap((message) =>
    splitMessageIntoFragments(message, budget),
  );

  const pageFragments: MessageFragment[][] = [];
  let current: MessageFragment[] = [];
  let currentHeight = 0;

  const flush = () => {
    if (current.length === 0) return;
    pageFragments.push(current);
    current = [];
    currentHeight = 0;
  };

  for (const fragment of fragments) {
    const gap = current.length > 0 ? SHARE_CARD_MESSAGE_GAP : 0;
    if (current.length > 0 && currentHeight + gap + fragment.height > budget) {
      flush();
    }
    if (current.length > 0) currentHeight += SHARE_CARD_MESSAGE_GAP;
    current.push(fragment);
    currentHeight += fragment.height;
  }
  flush();

  if (pageFragments.length === 0) return [];

  const pages = pageFragments.map((fragmentsForPage) =>
    mergePageFragments(fragmentsForPage),
  );

  const firstPage = new Map<string, number>();
  const lastPage = new Map<string, number>();
  pages.forEach((page, index) => {
    for (const message of page) {
      if (!firstPage.has(message.id)) firstPage.set(message.id, index);
      lastPage.set(message.id, index);
    }
  });

  return pages.map((page, index) => ({
    part: index + 1,
    pageCount: pages.length,
    messages: page.map((message) => ({
      ...message,
      continuedFromPrevious: (firstPage.get(message.id) ?? index) < index,
      continuesNext: (lastPage.get(message.id) ?? index) > index,
    })),
  }));
};
