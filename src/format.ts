import chalk from "chalk";
import type { SearchResult } from "./db";

export interface FormatOptions {
  showContent: boolean;
  maxContentLines: number;
  noColor: boolean;
}

const DEFAULT_FORMAT_OPTIONS: FormatOptions = {
  showContent: false,
  maxContentLines: 5,
  noColor: process.env.NO_COLOR !== undefined,
};

export function formatSearchResults(
  results: SearchResult[],
  options: Partial<FormatOptions> = {}
): string {
  const opts = { ...DEFAULT_FORMAT_OPTIONS, ...options };

  if (results.length === 0) {
    return chalk.yellow("No results found.");
  }

  const lines: string[] = [];

  for (const result of results) {
    const score = Math.round(result.score * 100);
    const scoreColor = score >= 70 ? chalk.green : score >= 50 ? chalk.yellow : chalk.red;

    // File path and line numbers
    const location = chalk.cyan(`${result.file_path}`) +
      chalk.dim(`:${result.line_start}-${result.line_end}`);

    // Score
    const scoreStr = scoreColor(`${score}%`);

    lines.push(`${location} ${chalk.dim("(")}${scoreStr}${chalk.dim(")")}`);

    // Content snippet
    if (opts.showContent) {
      const contentLines = result.content.split("\n");
      const displayLines = contentLines.slice(0, opts.maxContentLines);

      for (const line of displayLines) {
        const trimmed = line.length > 100 ? line.slice(0, 97) + "..." : line;
        lines.push(chalk.dim("  │ ") + trimmed);
      }

      if (contentLines.length > opts.maxContentLines) {
        lines.push(chalk.dim(`  │ ... (${contentLines.length - opts.maxContentLines} more lines)`));
      }

      lines.push(""); // Empty line between results
    }
  }

  return lines.join("\n");
}

export function formatJson(results: SearchResult[]): string {
  return JSON.stringify(
    results.map((r) => ({
      file: r.file_path,
      lines: { start: r.line_start, end: r.line_end },
      score: Math.round(r.score * 100) / 100,
      content: r.content,
    })),
    null,
    2
  );
}

export function formatStats(stats: {
  fileCount: number;
  chunkCount: number;
  backend?: string;
  model?: string;
  lastIndexed?: string;
}): string {
  const lines: string[] = [
    chalk.bold("vg index status"),
    "",
    `  ${chalk.dim("Files:")}      ${stats.fileCount}`,
    `  ${chalk.dim("Chunks:")}     ${stats.chunkCount}`,
  ];

  if (stats.backend) {
    lines.push(`  ${chalk.dim("Backend:")}    ${stats.backend}`);
  }

  if (stats.model) {
    lines.push(`  ${chalk.dim("Model:")}      ${stats.model}`);
  }

  if (stats.lastIndexed) {
    const date = new Date(stats.lastIndexed);
    lines.push(`  ${chalk.dim("Last sync:")}  ${date.toLocaleString()}`);
  }

  return lines.join("\n");
}

export function formatError(message: string): string {
  return chalk.red(`Error: ${message}`);
}

export function formatSuccess(message: string): string {
  return chalk.green(`✓ ${message}`);
}
